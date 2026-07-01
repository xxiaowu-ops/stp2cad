'use strict';
/*
 * drawing.js — turns parsed B-rep geometry into a 2D engineering drawing.
 *
 *  buildViews(geom)        -> { front, top, left, axisMap, scaleHint, ... }
 *  autoDimension(geom,v)   -> dimension specs in model units (mm)
 *  renderSVG(geom, opts)   -> full drawing sheet as an SVG string
 *
 * Convention: first-angle projection (GB/ISO, used in China):
 *      [ 主视图 Front ]   [ 左视图 Left ]
 *      [ 俯视图 Top   ]
 * The longest bounding-box axis is laid horizontal in the front view.
 */

const V = {
  sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  len: (a) => Math.hypot(a[0], a[1], a[2]),
  unit: (a) => { const n = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / n, a[1] / n, a[2] / n]; },
  dist: (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]),
};

// Tessellate a line or arc edge into a 3D polyline.
function edgeToPolyline(e) {
  if (e.type === 'line') return [e.p1, e.p2];
  // arc / circle
  const C = e.center, A = V.unit(e.axis), X0 = V.unit(e.refd), Y0 = V.cross(A, X0);
  const r = e.radius;
  const ang = (P) => { const d = V.sub(P, C); return Math.atan2(V.dot(d, Y0), V.dot(d, X0)); };
  let a1 = ang(e.p1), a2 = ang(e.p2);
  const closed = V.dist(e.p1, e.p2) < 1e-6;
  if (closed) a2 = a1 + 2 * Math.PI;
  if (a2 <= a1) a2 += 2 * Math.PI;
  const steps = Math.max(10, Math.ceil((a2 - a1) / (Math.PI / 36)));
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const t = a1 + (a2 - a1) * i / steps;
    pts.push([
      C[0] + r * (Math.cos(t) * X0[0] + Math.sin(t) * Y0[0]),
      C[1] + r * (Math.cos(t) * X0[1] + Math.sin(t) * Y0[1]),
      C[2] + r * (Math.cos(t) * X0[2] + Math.sin(t) * Y0[2]),
    ]);
  }
  return pts;
}

// Decide axis mapping: L = longest, H = next, W = smallest.
function axisMapping(bbox) {
  const order = [0, 1, 2].sort((a, b) => bbox.size[b] - bbox.size[a]);
  const iL = order[0];
  // keep H as the larger of the remaining two so the front view is the broader silhouette
  const rem = [order[1], order[2]].sort((a, b) => bbox.size[b] - bbox.size[a]);
  const iH = rem[0], iW = rem[1];
  return { iL, iW, iH };
}

function buildViews(geom) {
  const { bbox } = geom;
  const map = axisMapping(bbox);
  const { iL, iW, iH } = map;
  const o = bbox.min; // origin offset so all coords start at 0
  const L = bbox.size[iL], W = bbox.size[iW], H = bbox.size[iH];

  // unit basis vectors for the three model axes
  const E = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  // view -> viewing direction (model axis we look ALONG)
  const viewDir = { front: E[iW], top: E[iH], left: E[iL] };

  // project a 3D point into the three views (origin shifted to bbox.min, +up math coords)
  const p2 = {
    front: (P) => [P[iL] - o[iL], P[iH] - o[iH]],
    top: (P) => [P[iL] - o[iL], P[iW] - o[iW]],
    left: (P) => [P[iW] - o[iW], P[iH] - o[iH]],
  };

  const views = {
    front: { polys: [], w: L, h: H },
    top: { polys: [], w: L, h: W },
    left: { polys: [], w: W, h: H },
  };

  // ---- analyse cylindrical faces: axis, radius, axial span ----
  const cyls = [];
  for (const f of geom.faces) {
    if (f.kind !== 'cylinder' || !f.radius || !f.axisDir || !f.axisPt) continue;
    const A = V.unit(f.axisDir), C = f.axisPt;
    let tmin = Infinity, tmax = -Infinity;
    for (const e of f.edges) {
      if (!e) continue;
      for (const P of edgeToPolyline(e)) { const t = V.dot(V.sub(P, C), A); tmin = Math.min(tmin, t); tmax = Math.max(tmax, t); }
    }
    if (!isFinite(tmin) || tmax - tmin < 1e-6) continue;
    // express span in a common axial coordinate: signed distance along +major axis
    cyls.push({ A, C, r: f.radius, tmin, tmax, inward: V.dot(A, [0, 0, 0]) }); // inward set below
  }
  // Merge cylinder faces that are the same physical cylinder (same radius + coaxial), in a
  // shared axial coordinate g = projection onto the dominant model axis.
  const gAxis = E[iL];
  function gspan(c) {
    // map this cylinder's [tmin,tmax] endpoints into global axis coordinate
    const P1 = c.C.map((v, k) => v + c.A[k] * c.tmin);
    const P2 = c.C.map((v, k) => v + c.A[k] * c.tmax);
    const g1 = V.dot(V.sub(P1, o), gAxis), g2 = V.dot(V.sub(P2, o), gAxis);
    return [Math.min(g1, g2), Math.max(g1, g2)];
  }
  for (const c of cyls) { const [a, b] = gspan(c); c.g0 = a; c.g1 = b; }

  // Robust hole test. A cylinder is INTERNAL (a bore/hole, drawn hidden) only if there is a
  // LARGER coaxial cylinder that radially encloses it AND genuinely overlaps it along the axis
  // over a significant length. Stacked shoulders (e.g. D9.6 then D8) merely TOUCH at one plane
  // (overlap length ~= 0) and must stay external. True bores are surrounded over their full run.
  function axisDist(c1, c2) {
    // perpendicular distance between the two (parallel) axis lines
    const d = V.sub(c2.C, c1.C);
    const along = V.dot(d, c1.A);
    const perp = V.sub(d, c1.A.map((x) => x * along));
    return Math.hypot(perp[0], perp[1], perp[2]);
  }
  const overlapLen = (a0, a1, b0, b1) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
  for (const c of cyls) {
    let internal = false;
    const clen = c.g1 - c.g0;
    for (const d of cyls) {
      if (d === c) continue;
      if (Math.abs(V.dot(c.A, d.A)) < 0.99) continue;        // axes must be ~parallel
      if (d.r <= c.r + 1e-6) continue;                       // need a strictly larger surrounder
      if (axisDist(c, d) > d.r - c.r + 0.2) continue;        // c must sit radially inside d
      const ov = overlapLen(c.g0, c.g1, d.g0, d.g1);
      if (ov > Math.max(0.3 * clen, 0.5)) { internal = true; break; }
    }
    c.internal = internal;
  }

  // ---- detect seam/generator straight edges lying on a cylinder (skip them; silhouettes replace) ----
  function isSeam(e) {
    if (e.type !== 'line') return false;
    const d = V.unit(V.sub(e.p2, e.p1));
    const mid = [(e.p1[0] + e.p2[0]) / 2, (e.p1[1] + e.p2[1]) / 2, (e.p1[2] + e.p2[2]) / 2];
    for (const c of cyls) {
      const par = Math.abs(Math.abs(V.dot(d, c.A)) - 1) < 1e-3;
      if (!par) continue;
      const dist = Math.hypot(...V.cross(V.sub(mid, c.C), c.A));
      if (Math.abs(dist - c.r) < 1e-3) return true;
    }
    return false;
  }

  // ---- real edges ----
  for (const e of geom.edges) {
    if (isSeam(e)) continue; // drop cylinder seams
    const poly = edgeToPolyline(e);
    for (const view of ['front', 'top', 'left']) {
      const pts2 = poly.map(p2[view]);
      views[view].polys.push({ pts: pts2, hidden: false, arc: e.type === 'arc' });
    }
  }

  // ---- generated cylinder silhouettes (outlines) ----
  for (const c of cyls) {
    for (const view of ['front', 'top', 'left']) {
      const vd = viewDir[view];
      const s = V.cross(vd, c.A);
      const sl = V.len(s);
      if (sl < 1e-6) continue; // looking down the axis -> circle, no silhouette generators
      const su = [s[0] / sl, s[1] / sl, s[2] / sl];
      for (const sign of [1, -1]) {
        const off = [su[0] * c.r * sign, su[1] * c.r * sign, su[2] * c.r * sign];
        const P1 = [c.C[0] + c.A[0] * c.tmin + off[0], c.C[1] + c.A[1] * c.tmin + off[1], c.C[2] + c.A[2] * c.tmin + off[2]];
        const P2 = [c.C[0] + c.A[0] * c.tmax + off[0], c.C[1] + c.A[1] * c.tmax + off[1], c.C[2] + c.A[2] * c.tmax + off[2]];
        const pts2 = [p2[view](P1), p2[view](P2)];
        views[view].polys.push({ pts: pts2, hidden: !!c.internal, gen: true });
      }
    }
  }

  // ---- detect prismatic (hex/polygon) sections: side planar faces grouped by axial band ----
  // axis line of the part: dominant model axis through bbox centre
  const axisPt = [
    (geom.bbox.min[0] + geom.bbox.max[0]) / 2,
    (geom.bbox.min[1] + geom.bbox.max[1]) / 2,
    (geom.bbox.min[2] + geom.bbox.max[2]) / 2,
  ];
  const axisDir = gAxis;
  const sideFaces = [];
  for (const f of geom.faces) {
    if (f.kind !== 'plane' || !f.normal) continue;
    if (Math.abs(V.dot(V.unit(f.normal), axisDir)) > 0.15) continue; // must be ~parallel to axis
    let g0 = Infinity, g1 = -Infinity; const pts = [];
    for (const e of f.edges) { if (!e) continue; for (const P of edgeToPolyline(e)) { const g = V.dot(V.sub(P, axisPt), axisDir); g0 = Math.min(g0, g); g1 = Math.max(g1, g); pts.push(P); } }
    if (!isFinite(g0) || !pts.length) continue;
    const rep = pts[0];
    const n = V.unit(f.normal);
    const dist = Math.abs(V.dot(V.sub(rep, axisPt), n)); // perpendicular distance axis->face plane
    sideFaces.push({ g0, g1, dist, n });
  }
  // group faces into axial bands (faces sharing an overlapping [g0,g1])
  const prisms = [];
  const used = new Array(sideFaces.length).fill(false);
  for (let i = 0; i < sideFaces.length; i++) {
    if (used[i]) continue;
    const grp = [sideFaces[i]]; used[i] = true;
    for (let j = i + 1; j < sideFaces.length; j++) {
      if (used[j]) continue;
      const a = grp[0], b = sideFaces[j];
      const ov = Math.min(a.g1, b.g1) - Math.max(a.g0, b.g0);
      if (ov > 0.5 * Math.min(a.g1 - a.g0, b.g1 - b.g0)) { grp.push(b); used[j] = true; }
    }
    if (grp.length < 3) continue; // need a polygonal cross-section (>=3 flats)
    // count distinct normal directions (faces); across-flats = 2*median face distance
    const dists = grp.map((f) => f.dist).sort((a, b) => a - b);
    const af = 2 * dists[Math.floor(dists.length / 2)];
    const g0 = Math.min(...grp.map((f) => f.g0));
    const g1 = Math.max(...grp.map((f) => f.g1));
    // 对边(across-flats)不可能大于零件横向包围盒 → 否则是把外壁平面误当棱柱, 丢弃避免假标注
    if (af > Math.max(W, H) * 1.02 || af < 0.5) continue;
    // count unique normals to guess polygon sides (faces may be duplicated front/back)
    const uniqN = [];
    for (const f of grp) { if (!uniqN.some((u) => Math.abs(V.dot(u, f.n)) > 0.98)) uniqN.push(f.n); }
    prisms.push({ g0, g1, acrossFlats: af, sides: uniqN.length * 2 >= 6 ? 6 : uniqN.length * 2, faceCount: grp.length });
  }

  return { views, map, L, W, H, cyls, prisms, productName: geom.productName };
}

// ---------- automatic dimensioning ----------
function autoDimension(geom, vb) {
  const { map, L, W, H } = vb;
  const { iL, iW, iH } = map;
  const o = geom.bbox.min;
  const uOf = (P) => P[iL] - o[iL];

  const dims = { front: [], left: [], top: [] };

  // 1) Overall length (front, below)
  dims.front.push({ kind: 'lin-h', a: 0, b: L, text: fmt(L), level: 2, overall: true });

  // 2) Axial shoulder positions -> chain dimensions (front, below, level 1)
  const levels = new Set();
  for (const e of geom.edges) {
    const poly = edgeToPolyline(e);
    for (const P of poly) levels.add(round(uOf(P), 2));
  }
  const sorted = [...levels].sort((a, b) => a - b).filter((x) => x >= -0.01 && x <= L + 0.01);
  // collapse near-duplicates
  const stations = [];
  for (const x of sorted) { if (!stations.length || x - stations[stations.length - 1] > 0.3) stations.push(x); }
  for (let i = 0; i < stations.length - 1; i++) {
    const seg = stations[i + 1] - stations[i];
    if (seg > 0.3) dims.front.push({ kind: 'lin-h', a: stations[i], b: stations[i + 1], text: fmt(seg), level: 1 });
  }

  // 3) Diameters — 同直径孔按"轴线"计数合并为 n×⌀d, 并精简次要小孔(靠近参考图的功能标注风格)
  const byR = new Map();
  for (const c of (vb.cyls || [])) {
    const r = round(c.r, 3);
    const cur = byR.get(r) || { g0: Infinity, g1: -Infinity, internal: c.internal, axes: new Set() };
    cur.g0 = Math.min(cur.g0, c.g0); cur.g1 = Math.max(cur.g1, c.g1);
    cur.internal = cur.internal && c.internal; // external if any face external
    // 唯一孔轴线 key: 轴向 + 垂足(轴线与过原点垂面的交点) → 统计"几个同径孔"
    const along = c.C[0] * c.A[0] + c.C[1] * c.A[1] + c.C[2] * c.A[2];
    const foot = [c.C[0] - c.A[0] * along, c.C[1] - c.A[1] * along, c.C[2] - c.A[2] * along];
    cur.axes.add(c.A.map((x) => Math.round(Math.abs(x) * 20)).join(',') + '|' + foot.map((x) => Math.round(x * 2)).join(','));
    byR.set(r, cur);
  }
  const radii = [...byR.keys()].sort((a, b) => b - a);
  let above = 0, boreSlot = 0;
  for (const r of radii) {
    const span = byR.get(r);
    const d = 2 * r, n = span.axes.size;
    // 精简: 又小(⌀<12)又单个的"外圆"多为圆角/次要特征 → 略去; 内孔(功能孔)与成组孔(n≥2)一律保留
    if (!span.internal && d < 12 && n < 2) continue;
    const text = (n > 1 ? n + '×⌀' : '⌀') + fmt(d);
    const uMid = (Math.max(0, span.g0) + Math.min(L, span.g1)) / 2;
    if (span.internal) {
      dims.left.push({ kind: 'dia-label', d, text, bore: true, slot: boreSlot++ });
    } else {
      dims.front.push({ kind: 'dia-leader', u: uMid, d, text, slot: above++ });
    }
  }

  // 3b) Prismatic (hex) across-flats — wrench size, key machining dimension
  for (const p of (vb.prisms || [])) {
    const uMid = (p.g0 + p.g1) / 2 + L / 2; // axis-centre coord -> u (from bbox min)
    const u = Math.max(0, Math.min(L, uMid));
    const sym = p.sides === 6 ? '对边' : '宽';
    dims.front.push({ kind: 'flat-leader', u, text: sym + fmt(p.acrossFlats), slot: above++ });
  }

  // 3c) Fillet / round radii (GB/T 4458.4: 整圆及大于半圆标 ⌀, 半圆及圆角标 R)
  //   - 整圆(p1≈p2) -> 直径范畴, 跳过; 开口圆弧 -> 圆角候选
  //   - 半径与某圆柱半径相同 -> 属回转体轮廓(端面圆/外圆), 跳过避免误标
  //   - 同半径只标一处; 以投影到主视图的圆心为标注锚点
  const cylR = new Set((vb.cyls || []).map((c) => round(c.r, 2)));
  const radSeen = new Set();
  let rslot = 0;
  for (const e of geom.edges) {
    if (e.type !== 'arc' || !e.radius || !e.center || !e.axis) continue;
    if (V.dist(e.p1, e.p2) < 1e-6) continue;            // 整圆 -> ⌀, 跳过
    const rr = round(e.radius, 2);
    if (rr < 0.05) continue;
    if (cylR.has(rr)) continue;                         // 回转轮廓半径, 跳过
    if (radSeen.has(rr)) continue;                      // 同半径只标一处
    const cx = e.center[iL] - o[iL], cy = e.center[iH] - o[iH];
    if (cx < -0.5 || cx > L + 0.5 || cy < -0.5 || cy > H + 0.5) continue; // 圆心不在主视图内
    radSeen.add(rr);
    dims.front.push({ kind: 'rad-leader', cx, cy, r: rr, text: 'R' + fmt(rr), slot: rslot++ });
  }

  // 4) End view overall (left view): across the two radial extents (covers hex flats/corners)
  dims.left.push({ kind: 'lin-h', a: 0, b: W, text: fmt(W), level: 1, view: 'left' });
  dims.left.push({ kind: 'lin-v', a: 0, b: H, text: fmt(H), level: 1, view: 'left' });

  return dims;
}

// ---------- formatting helpers ----------
function round(x, n) { const f = 10 ** n; return Math.round(x * f) / f; }
function fmt(x) {
  const r = round(x, 2);
  if (Math.abs(r - Math.round(r)) < 1e-9) return String(Math.round(r));
  return r.toFixed(2).replace(/0$/, '');
}

// ---------- scale selection ----------
const STD_SCALES = [
  [50, 1], [20, 1], [10, 1], [5, 1], [2, 1], [1, 1],
  [1, 2], [1, 2.5], [1, 5], [1, 10], [1, 20], [1, 50], [1, 100],
];
function pickScale(contentW, contentH, availW, availH) {
  for (const [n, d] of STD_SCALES) {
    const s = n / d;
    if (contentW * s <= availW && contentH * s <= availH) return { n, d, s };
  }
  const last = STD_SCALES[STD_SCALES.length - 1];
  return { n: last[0], d: last[1], s: last[0] / last[1] };
}

// ---------- SVG rendering (符合中国国标 GB/T 机械制图) ----------
// 落地标准:
//   GB/T 14689 图纸幅面和格式 — A3 横放(420×297), 装订边 a=25, 其余 c=5, 粗实线图框
//   GB/T 4457.4 图线          — 粗:细 = 2:1, 线宽取标准数系(粗 0.7 / 细 0.35)
//   GB/T 4458.4 尺寸注法       — 尺寸界线留间隙(1.2)并超出尺寸线(2), 实心箭头, 数字注于尺寸线上方
//   GB/T 10609.1 标题栏        — 180×56 标准标题栏(名称/代号/材料/比例/制图/审核/单位)
//   GB/T 14692 投影法          — 第一角投影识别符号(圆锥台: 梯形大端在左 + 右侧同心圆)
//   GB/T 14690 比例           — 标准比例数系(见 pickScale)
const SHEET = { W: 420, H: 297, a: 25, c: 5, ppmm: 2.4, dThick: 0.7 };

function renderSVG(geom, opts = {}) {
  const vb = buildViews(geom);
  const dims = autoDimension(geom, vb);
  const title = (opts.title || vb.productName || 'PART').toUpperCase();
  const { L, W, H } = vb;

  const PP = SHEET.ppmm;
  const X = (mm) => +(mm * PP).toFixed(2);      // 图纸 mm -> 像素
  const sheetW = X(SHEET.W), sheetH = X(SHEET.H);

  // ---- 图框 (GB/T 14689): 装订边 a=25(左), 其余 c=5 ----
  const fx0 = SHEET.a, fy0 = SHEET.c;
  const fx1 = SHEET.W - SHEET.c, fy1 = SHEET.H - SHEET.c;
  const innerW = fx1 - fx0, innerH = fy1 - fy0;

  // ---- 标题栏 (GB/T 10609.1): 180×56, 置于图框右下角 ----
  const TB_W = 180, TB_H = 56;
  const tbx0 = fx1 - TB_W, tby0 = fy1 - TB_H;

  // ---- 出图比例与布局 (GB/T 14690/14689): 视图间距用固定图纸尺寸(不随零件放大), 选最大标准比例, 整体居中铺满 ----
  const GAPp = 22;                               // 视图间固定图纸间距(mm), 容尺寸链/引线
  const nLead = dims.front.filter((d) => d.kind === 'dia-leader' || d.kind === 'flat-leader').length;
  const leaderHead = Math.min(Math.ceil(nLead / 2), 6) * 6 + 8; // 直径/对边引线分左右两列, 按半数堆叠预留
  const botMargin = 14, mLeft = 30, mRight = 26; // 下(链尺寸)/左(纵尺寸)/右(左视图 H 尺寸)余量
  const blkL = fx0 + mLeft, blkR = fx1 - mRight;
  const blkTop = fy0 + leaderHead, blkBot = tby0 - 6 - botMargin; // 三视图整体置于标题栏上方
  // 视图块 = (L+W)*s + GAPp  ×  (H+W)*s + GAPp; 求最大标准比例使其装入可用区
  const sc = pickScale(L + W, H + W, (blkR - blkL) - GAPp, (blkBot - blkTop) - GAPp);
  const s = sc.s;                               // 模型 mm -> 图纸 mm
  const drawW = (L + W) * s + GAPp, drawH = (H + W) * s + GAPp;

  // ---- 各视图原点(图纸 mm): 整体居中于可用区 ----
  const ox = blkL + Math.max(0, ((blkR - blkL) - drawW) / 2);
  const oy = blkTop + Math.max(0, ((blkBot - blkTop) - drawH) / 2);
  const frontOX = ox, frontOY = oy;
  const leftOX = ox + L * s + GAPp, leftOY = oy;
  const topOX = ox, topOY = oy + H * s + GAPp;

  // 视图内 (u,v)[mm, v 向上] -> 图纸 mm
  const A = {
    front: (p) => [frontOX + p[0] * s, frontOY + (H - p[1]) * s],
    left: (p) => [leftOX + p[0] * s, leftOY + (H - p[1]) * s],
    top: (p) => [topOX + p[0] * s, topOY + (W - p[1]) * s],
  };
  const xy = (P) => `${X(P[0])} ${X(P[1])}`;

  // ---- 图线 (GB/T 4457.4): 粗:细 = 2:1 ----
  const wThick = +(SHEET.dThick * PP).toFixed(2);        // 粗实线
  const wThin = +((SHEET.dThick / 2) * PP).toFixed(2);   // 细线
  const SOLID = `stroke="#111" stroke-width="${wThick}" fill="none" stroke-linecap="round" stroke-linejoin="round"`;          // 粗实线(可见轮廓)
  const HIDDEN = `stroke="#111" stroke-width="${wThin}" fill="none" stroke-dasharray="${X(4)} ${X(1.3)}"`;                    // 细虚线(不可见)
  const CENTER = `stroke="#c0182b" stroke-width="${wThin}" fill="none" stroke-dasharray="${X(8)} ${X(1.5)} ${X(1.5)} ${X(1.5)}"`; // 细点画线(中心线)
  const DIM = `stroke="#1450a0" stroke-width="${wThin}" fill="none"`;                                                          // 细实线(尺寸)
  const DIMTXT = `fill="#1450a0" font-size="${X(3.5)}"`;                                                                       // GB 字号 3.5
  const arrL = SHEET.dThick * 6;                          // 实心箭头长 ≈ 6d

  const out = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${sheetW}" height="${sheetH}" viewBox="0 0 ${sheetW} ${sheetH}" font-family="'FangSong','仿宋','SimSun','宋体',serif">`);
  out.push(`<rect width="${sheetW}" height="${sheetH}" fill="#ffffff"/>`);
  // 纸边(细线) + 图框(粗实线) — GB/T 14689
  out.push(`<rect x="${X(2)}" y="${X(2)}" width="${X(SHEET.W - 4)}" height="${X(SHEET.H - 4)}" fill="none" stroke="#111" stroke-width="${wThin}"/>`);
  out.push(`<rect x="${X(fx0)}" y="${X(fy0)}" width="${X(innerW)}" height="${X(innerH)}" fill="none" stroke="#111" stroke-width="${wThick}"/>`);

  // 实心箭头(GB/T 4458.4): 三角填充, 长 ≈ 6d
  out.push(`<defs>
    <marker id="arr" markerWidth="14" markerHeight="8" refX="${X(arrL)}" refY="3" orient="auto" markerUnits="userSpaceOnUse">
      <path d="M0,0.4 L${X(arrL)},3 L0,5.6 Z" fill="#1450a0"/>
    </marker>
    <marker id="arrR" markerWidth="14" markerHeight="8" refX="0" refY="3" orient="auto" markerUnits="userSpaceOnUse">
      <path d="M${X(arrL)},0.4 L0,3 L${X(arrL)},5.6 Z" fill="#1450a0"/>
    </marker>
  </defs>`);

  // ---- 各视图几何 (先画不可见虚线, 再画可见粗实线) ----
  for (const vn of ['front', 'left', 'top']) {
    const view = vb.views[vn];
    const ordered = [...view.polys].sort((a, b) => (a.hidden === b.hidden) ? 0 : a.hidden ? -1 : 1);
    for (const poly of ordered) {
      const d = poly.pts.map((p, i) => (i ? 'L' : 'M') + xy(A[vn](p))).join(' ');
      out.push(`<path d="${d}" ${poly.hidden ? HIDDEN : SOLID}/>`);
    }
  }

  // ---- 中心线(细点画线): 主视/俯视水平轴线; 左视十字 ----
  {
    const ext = 3; // 中心线超出轮廓(mm)
    let p1 = A.front([0, H / 2]), p2 = A.front([L, H / 2]);
    out.push(`<line x1="${X(p1[0] - ext)}" y1="${X(p1[1])}" x2="${X(p2[0] + ext)}" y2="${X(p2[1])}" ${CENTER}/>`);
    p1 = A.top([0, W / 2]); p2 = A.top([L, W / 2]);
    out.push(`<line x1="${X(p1[0] - ext)}" y1="${X(p1[1])}" x2="${X(p2[0] + ext)}" y2="${X(p2[1])}" ${CENTER}/>`);
    const c = A.left([W / 2, H / 2]);
    out.push(`<line x1="${X(A.left([0, H / 2])[0] - ext)}" y1="${X(c[1])}" x2="${X(A.left([W, H / 2])[0] + ext)}" y2="${X(c[1])}" ${CENTER}/>`);
    out.push(`<line x1="${X(c[0])}" y1="${X(A.left([W / 2, H])[1] - ext)}" x2="${X(c[0])}" y2="${X(A.left([W / 2, 0])[1] + ext)}" ${CENTER}/>`);
  }

  // ---- 视图名称 ----
  const labelStyle = `fill="#111" font-size="${X(4.5)}" font-weight="700"`;
  out.push(`<text x="${X(frontOX)}" y="${X(frontOY - 9)}" ${labelStyle}>主视图</text>`);
  out.push(`<text x="${X(leftOX)}" y="${X(leftOY - 9)}" ${labelStyle}>左视图</text>`);
  out.push(`<text x="${X(topOX)}" y="${X(topOY - 5)}" ${labelStyle}>俯视图</text>`);

  // ---- 水平线性尺寸 (GB/T 4458.4): 界线留间隙+超出, 数字注于尺寸线上方 ----
  const GAPm = 1.2, OVERm = 2; // 界线起点间隙 / 超出尺寸线(mm)
  function dimH(ox_, baseY, a, b, text, off) {
    const y = baseY + off;
    const ax = ox_ + a * s, bx = ox_ + b * s;
    out.push(`<line x1="${X(ax)}" y1="${X(baseY + GAPm)}" x2="${X(ax)}" y2="${X(y + OVERm)}" ${DIM}/>`);
    out.push(`<line x1="${X(bx)}" y1="${X(baseY + GAPm)}" x2="${X(bx)}" y2="${X(y + OVERm)}" ${DIM}/>`);
    out.push(`<line x1="${X(ax)}" y1="${X(y)}" x2="${X(bx)}" y2="${X(y)}" ${DIM} marker-start="url(#arrR)" marker-end="url(#arr)"/>`);
    out.push(`<text x="${X((ax + bx) / 2)}" y="${X(y - 1.2)}" text-anchor="middle" ${DIMTXT}>${text}</text>`);
  }
  const frontBase = frontOY + H * s;
  for (const d of dims.front) {
    if (d.kind !== 'lin-h') continue;
    // 过窄的链段(图纸 <7mm)标注会重叠糊成一团 → 略去其标注, 只保留可读段与总长
    if (d.level !== 2 && (d.b - d.a) * s < 7) continue;
    dimH(frontOX, frontBase, d.a, d.b, d.text, d.level === 2 ? 15 : 7);
  }

  // ---- 直径/对边引出标注 (主视图上方): 按特征位置分左右两列, 减少堆叠 ----
  {
    const dl = dims.front.filter((d) => d.kind === 'dia-leader' || d.kind === 'flat-leader')
      .slice().sort((a, b) => a.u - b.u);
    const mid = Math.ceil(dl.length / 2);
    const colLx = frontOX + L * s * 0.14;   // 左列 x
    const colRx = frontOX + L * s * 0.60;   // 右列 x
    dl.forEach((d, i) => {
      const left = i < mid;
      const colX = left ? colLx : colRx;
      const slot = left ? i : (i - mid);
      const ty = frontOY - 6 - slot * 5.5;
      const fx = frontOX + d.u * s;          // 特征 x
      // 引线: 特征上缘 → 斜引到该列标签行(箭头指特征)
      out.push(`<line x1="${X(fx)}" y1="${X(frontOY)}" x2="${X(colX)}" y2="${X(ty)}" ${DIM} marker-start="url(#arr)"/>`);
      out.push(`<text x="${X(colX + 1.5)}" y="${X(ty)}" ${DIMTXT}>${d.text}</text>`);
    });
  }

  // ---- 圆角半径 R 引出标注 (GB/T 4458.4): 尺寸线由圆心引出, 箭头指向圆弧 ----
  for (const d of dims.front) {
    if (d.kind !== 'rad-leader') continue;
    const c = A.front([d.cx, d.cy]);          // 圆心(图纸 mm)
    const rp = Math.max(2.5, d.r * s);        // 投影半径(近似), 至少 2.5mm 便于看清
    const k = Math.SQRT1_2;                    // 45° 右上方向
    const ex = c[0] + k * rp, ey = c[1] - k * rp; // 圆弧上的点(v 向上 -> 屏幕 y 减)
    out.push(`<line x1="${X(c[0])}" y1="${X(c[1])}" x2="${X(ex)}" y2="${X(ey)}" ${DIM} marker-end="url(#arr)"/>`);
    out.push(`<text x="${X(ex + 1.5)}" y="${X(ey - 1)}" ${DIMTXT}>${d.text}</text>`);
  }

  // ---- 左视图尺寸 (W 在下, H 在右, 内孔 ⌀ 引出) ----
  const leftBottom = leftOY + H * s, leftRight = leftOX + W * s;
  for (const d of dims.left) {
    if (d.kind === 'lin-h') {
      const y = leftBottom + 8;
      const ax = leftOX, bx = leftRight;
      out.push(`<line x1="${X(ax)}" y1="${X(leftBottom + GAPm)}" x2="${X(ax)}" y2="${X(y + OVERm)}" ${DIM}/>`);
      out.push(`<line x1="${X(bx)}" y1="${X(leftBottom + GAPm)}" x2="${X(bx)}" y2="${X(y + OVERm)}" ${DIM}/>`);
      out.push(`<line x1="${X(ax)}" y1="${X(y)}" x2="${X(bx)}" y2="${X(y)}" ${DIM} marker-start="url(#arrR)" marker-end="url(#arr)"/>`);
      out.push(`<text x="${X((ax + bx) / 2)}" y="${X(y - 1.2)}" text-anchor="middle" ${DIMTXT}>${d.text}</text>`);
    } else if (d.kind === 'lin-v') {
      const x = leftRight + 8;
      const ay = leftBottom, by = leftOY;
      out.push(`<line x1="${X(leftRight + GAPm)}" y1="${X(ay)}" x2="${X(x + OVERm)}" y2="${X(ay)}" ${DIM}/>`);
      out.push(`<line x1="${X(leftRight + GAPm)}" y1="${X(by)}" x2="${X(x + OVERm)}" y2="${X(by)}" ${DIM}/>`);
      out.push(`<line x1="${X(x)}" y1="${X(ay)}" x2="${X(x)}" y2="${X(by)}" ${DIM} marker-start="url(#arr)" marker-end="url(#arr)"/>`);
      const ty = X((ay + by) / 2), tx = X(x + 2.5);
      out.push(`<text x="${tx}" y="${ty}" ${DIMTXT} transform="rotate(90 ${tx} ${ty})" text-anchor="middle">${d.text}</text>`);
    } else if (d.kind === 'dia-label') {
      const c = A.left([W / 2, H / 2]);
      const k = d.slot || 0;
      const r = Math.max(3, ((d.d || 2) / 2) * s);
      const sx = c[0] - r * 0.7, sy = c[1] - r * 0.7;
      const ex = leftOX - 6, ey = leftOY - 3 - k * 5;
      out.push(`<line x1="${X(sx)}" y1="${X(sy)}" x2="${X(ex + 2)}" y2="${X(ey + 1)}" ${DIM}/>`);
      out.push(`<line x1="${X(ex + 2)}" y1="${X(ey + 1)}" x2="${X(ex + 18)}" y2="${X(ey + 1)}" ${DIM}/>`);
      out.push(`<text x="${X(ex + 3)}" y="${X(ey)}" ${DIMTXT}>${d.text}</text>`);
    }
  }

  // ---- 标题栏 (GB/T 10609.1, 180×56) ----
  const TX = (x) => X(tbx0 + x), TY = (y) => X(tby0 + y);
  const tline = (x1, y1, x2, y2) => out.push(`<line x1="${TX(x1)}" y1="${TY(y1)}" x2="${TX(x2)}" y2="${TY(y2)}" stroke="#111" stroke-width="${wThin}"/>`);
  const tlab = (x, y, t) => out.push(`<text x="${TX(x)}" y="${TY(y)}" fill="#555" font-size="${X(2.6)}">${esc(t)}</text>`);
  const tval = (x, y, t, sz) => out.push(`<text x="${TX(x)}" y="${TY(y)}" fill="#111" font-size="${X(sz || 3.5)}" font-weight="600">${esc(t)}</text>`);
  // 外框(粗实线)
  out.push(`<rect x="${TX(0)}" y="${TY(0)}" width="${X(TB_W)}" height="${X(TB_H)}" fill="none" stroke="#111" stroke-width="${wThick}"/>`);
  // 分格线(细线): 三大区 左(0..74) 中(74..128) 右(128..180)
  tline(74, 0, 74, 56); tline(128, 0, 128, 56);
  // 左区: 制图/审核 + 单位名称
  tline(0, 14, 74, 14); tline(0, 28, 74, 28);
  tline(18, 0, 18, 28); tline(46, 0, 46, 28);
  tlab(2, 9, '制图'); tlab(2, 23, '审核');
  tval(20, 9.5, opts.author || 'STP2CAD', 3); tval(20, 23.5, '', 3);
  tlab(48, 9, '日期'); tlab(48, 23, '日期');
  tval(2, 44, 'STP→2D CAD 自动出图', 3.4);
  // 中区: 图样名称 / 图样代号
  tline(74, 28, 128, 28);
  tlab(76, 8, '图样名称'); tval(76, 21, title, 5);
  tlab(76, 36, '图样代号'); tval(76, 49, (opts.code || title), 3.6);
  // 右区: 材料 / 比例 / 总长 / 投影符号
  tline(128, 14, 180, 14); tline(128, 28, 180, 28); tline(128, 42, 180, 42);
  tline(150, 0, 150, 42);
  tlab(130, 9, '材料'); tval(152, 9.5, opts.material || '—', 3.4);
  tlab(130, 23, '比例'); tval(152, 23.5, `${sc.n}:${sc.d}`, 3.4);
  tlab(130, 37, '总长'); tval(152, 37.5, fmt(L) + ' mm', 3.2);
  // 第一角投影识别符号 (GB/T 14692): 梯形(大端在左) + 右侧同心圆
  {
    const cy = 49, big = 7, small = 4;
    const tl = 133, tr = 146, ccx = 163;
    const pts = [[tl, cy - big / 2], [tr, cy - small / 2], [tr, cy + small / 2], [tl, cy + big / 2]];
    const dd = pts.map((p, i) => (i ? 'L' : 'M') + `${TX(p[0])} ${TY(p[1])}`).join(' ') + ' Z';
    out.push(`<path d="${dd}" fill="none" stroke="#111" stroke-width="${wThin}"/>`);
    out.push(`<circle cx="${TX(ccx)}" cy="${TY(cy)}" r="${X(big / 2)}" fill="none" stroke="#111" stroke-width="${wThin}"/>`);
    out.push(`<circle cx="${TX(ccx)}" cy="${TY(cy)}" r="${X(small / 2)}" fill="none" stroke="#111" stroke-width="${wThin}"/>`);
    out.push(`<line x1="${TX(tr)}" y1="${TY(cy)}" x2="${TX(ccx - big / 2 - 0.5)}" y2="${TY(cy)}" ${CENTER}/>`);
    tlab(129, 46, '第一角');
  }

  out.push('</svg>');
  return { svg: out.join('\n'), scale: `${sc.n}:${sc.d}`, dims, vb };
}

function esc(s) { return String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])); }

module.exports = { buildViews, autoDimension, renderSVG, edgeToPolyline };
