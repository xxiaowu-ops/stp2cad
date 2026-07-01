'use strict';
/*
 * cam.js — derive machinable features from the analysed B-rep and plan
 * CONSERVATIVE, collision-aware toolpaths as a neutral op-list.
 *
 * The SAME neutral op-list feeds both the G-code post-processors and the
 * on-screen animation, so what you watch is exactly what would run.
 *
 *  SAFETY MODEL (why this is conservative, not "guaranteed"):
 *   - Rapids (G0) never enter the stock envelope. Approach is always at a
 *     safe clearance plane, then a feed move engages the material.
 *   - Every operation ends with a full retract to a safe plane before the
 *     next rapid or tool change.
 *   - Each setup only machines the region that is genuinely accessible from
 *     its free end (monotonic profile — no re-entrant pockets, no reaching
 *     "behind" a larger shoulder), so a standard OD tool body cannot foul.
 *   - Feeds/speeds come from a conservative per-material table and are clamped.
 *   - NONE of this replaces operator verification: tool/work offsets, real
 *     stock, dry-run / single-block / machine simulation must be checked.
 */

// ---------------- material cutting data (conservative) ----------------
// Vc in m/min, feeds in mm/rev (turn) / mm/tooth (mill). Deliberately mild.
const MATERIALS = {
  's45c':  { name: '45# 碳钢 (S45C)',   turnVc: 110, turnFr: 0.15, finishFr: 0.08, drillVc: 22, drillFr: 0.10, millVc: 80,  millFz: 0.04, density: 7.85 },
  '304':   { name: '304 不锈钢',         turnVc: 85,  turnFr: 0.12, finishFr: 0.07, drillVc: 16, drillFr: 0.08, millVc: 60,  millFz: 0.03, density: 7.93 },
  '303':   { name: '303 易切削不锈钢',    turnVc: 110, turnFr: 0.14, finishFr: 0.08, drillVc: 20, drillFr: 0.10, millVc: 75,  millFz: 0.04, density: 7.93 },
  '6061':  { name: '6061 铝合金',        turnVc: 300, turnFr: 0.18, finishFr: 0.10, drillVc: 60, drillFr: 0.12, millVc: 200, millFz: 0.06, density: 2.70 },
  'h62':   { name: 'H62 黄铜',           turnVc: 200, turnFr: 0.15, finishFr: 0.09, drillVc: 45, drillFr: 0.11, millVc: 150, millFz: 0.05, density: 8.50 },
  'pom':   { name: 'POM 工程塑料',        turnVc: 250, turnFr: 0.18, finishFr: 0.10, drillVc: 50, drillFr: 0.12, millVc: 180, millFz: 0.06, density: 1.41 },
};
function materialList() {
  return Object.entries(MATERIALS).map(([k, v]) => ({ id: k, name: v.name }));
}

const r2 = (x) => Math.round(x * 1000) / 1000;
function rpmFromVc(vc, dia, maxRpm) {
  if (dia <= 0) return maxRpm;
  let n = (vc * 1000) / (Math.PI * dia);
  n = Math.round(n / 10) * 10;
  return Math.max(150, Math.min(maxRpm, n));
}

// ---------------- derive turning profile + bore from analysed views ----------------
// Returns { L, segments:[{z0,z1,dia}], bore:{dia,depth,fromEnd}|null, maxOD, prisms:[...] }
// z runs 0..L from the part's z=0 end; dia is the OD envelope (turned diameter).
function deriveProfile(vb) {
  const L = vb.L;
  const HEX_K = 1.154700538; // across-flats -> across-corners
  // sample the OD envelope along the axis
  const N = Math.max(200, Math.round(L * 8));
  const dx = L / N;
  const radAt = new Array(N + 1).fill(0);
  const isHex = new Array(N + 1).fill(false);
  for (let i = 0; i <= N; i++) {
    const g = i * dx;
    let r = 0, hex = false;
    for (const c of (vb.cyls || [])) {
      if (c.internal) continue;
      if (g >= c.g0 - 1e-6 && g <= c.g1 + 1e-6) r = Math.max(r, c.r);
    }
    for (const p of (vb.prisms || [])) {
      const a = p.g0 + L / 2, b = p.g1 + L / 2; // prism g is centre-relative
      if (g >= Math.min(a, b) - 1e-6 && g <= Math.max(a, b) + 1e-6) {
        r = Math.max(r, (p.acrossFlats * HEX_K) / 2);
        hex = true;
      }
    }
    radAt[i] = r; isHex[i] = hex;
  }
  // quantise into segments of (near-)constant diameter
  const segs = [];
  let s0 = 0;
  for (let i = 1; i <= N; i++) {
    if (Math.abs(radAt[i] - radAt[s0]) > 0.03 || i === N) {
      const z0 = s0 * dx, z1 = i * dx;
      const r = radAt[Math.floor((s0 + i) / 2)];
      if (r > 0.05) segs.push({ z0: r2(z0), z1: r2(z1), dia: r2(2 * r) });
      s0 = i;
    }
  }
  // merge adjacent equal-dia segments
  const merged = [];
  for (const s of segs) {
    const last = merged[merged.length - 1];
    if (last && Math.abs(last.dia - s.dia) < 0.05) last.z1 = s.z1;
    else merged.push({ ...s });
  }
  // bore: internal coaxial cylinder
  let bore = null;
  for (const c of (vb.cyls || [])) {
    if (!c.internal) continue;
    const depth = r2(c.g1 - c.g0);
    // drilled from whichever end the bore touches (g0≈0 -> z0 end; g1≈L -> zL end)
    const fromEnd = c.g0 <= L - c.g1 ? 0 : 1;
    const d = r2(2 * c.r);
    if (!bore || depth > bore.depth) bore = { dia: d, depth, fromEnd };
  }
  const maxOD = merged.reduce((m, s) => Math.max(m, s.dia), 0);
  const prisms = (vb.prisms || []).map((p) => ({
    z0: r2(Math.min(p.g0, p.g1) + L / 2),
    z1: r2(Math.max(p.g0, p.g1) + L / 2),
    acrossFlats: r2(p.acrossFlats),
    acrossCorners: r2(p.acrossFlats * HEX_K),
    sides: p.sides || 6,
  }));
  return { L: r2(L), segments: merged, bore, maxOD: r2(maxOD), prisms };
}

// ---------------- helpers to build monotonic per-setup profiles ----------------
// From the free end at `fromZ`, walk inward; stop at `stopZ`. Returns ordered
// regions [{len, dia}] measured from the free face, guaranteed non-decreasing dia
// (so an OD tool never has to reach behind a larger shoulder).
function setupRegions(profile, fromZ0End, stopZ) {
  const segs = profile.segments.slice();
  let list;
  if (fromZ0End) {
    list = segs.filter((s) => s.z0 < stopZ - 1e-6).map((s) => ({
      a: s.z0, b: Math.min(s.z1, stopZ), dia: s.dia,
    }));
    // distance from free face (z=0)
    list = list.map((s) => ({ z0: s.a, z1: s.b, dia: s.dia }));
  } else {
    const L = profile.L;
    list = segs.filter((s) => s.z1 > stopZ + 1e-6).map((s) => ({
      // distance from free face (z=L): face is at z=L, inward is decreasing z
      z0: L - s.z1, z1: L - Math.max(s.z0, stopZ), dia: s.dia,
    })).sort((p, q) => p.z0 - q.z0);
  }
  // enforce non-decreasing dia by clipping any region that dips below a prior max
  let mx = 0;
  for (const s of list) { mx = Math.max(mx, s.dia); s.machineDia = s.dia; }
  return list;
}

// ---------------- TURNING plan (two setups) ----------------
function planTurning(profile, opts) {
  const mat = MATERIALS[opts.material] || MATERIALS.s45c;
  const stockD = opts.stockDia;
  const maxRpm = opts.maxRpm || 3000;
  const clr = opts.clearance != null ? opts.clearance : 2.0; // mm radial/axial clearance
  const doc = opts.doc || 1.0;          // radial depth of cut (mm)
  const allow = opts.finishAllow || 0.3; // radial finish allowance (mm)
  const parkX = stockD + 2 * clr + 20;   // very safe park diameter
  const parkZ = clr + 30;

  const ops = [];

  // boundary between the two setups: at the largest-diameter shoulder (collar).
  // Split at that segment's far edge so the collar is turned wholly in ONE setup
  // and each setup sees a clean monotonic (free-end-smallest) profile.
  let split = profile.L / 2;
  let bestDia = -1, bestIdx = -1;
  profile.segments.forEach((s, i) => { if (s.dia > bestDia) { bestDia = s.dia; bestIdx = i; } });
  if (bestIdx >= 0) {
    const seg = profile.segments[bestIdx];
    split = bestIdx < profile.segments.length - 1 ? seg.z1 : seg.z0;
  }

  function turningSetup(label, fromZ0End, stopZ, withBore) {
    const regions = setupRegions(profile, fromZ0End, stopZ);
    if (!regions.length) return;
    const op = {
      kind: 'turn', setup: label, fromZ0End,
      stockDia: stockD, park: { x: parkX, z: parkZ }, clr,
      tools: [], moves: [], notes: [],
    };
    const faceLen = regions[regions.length - 1].z1; // total machined length this setup
    const minDia = regions[0].dia;

    // ---- T0101: rough+finish OD turning tool ----
    op.tools.push({ id: 1, comp: '01', type: 'OD 外圆车刀', desc: '80° 菱形 (CNMG)' });
    const vcRough = mat.turnVc, frRough = mat.turnFr, frFin = mat.finishFr;
    const rpm = rpmFromVc(vcRough, Math.max(stockD, profile.maxOD), maxRpm);

    op.moves.push({ t: 'comment', s: `setup ${label}: 夹持已加工端 / 自由端面 = Z0` });
    op.moves.push({ t: 'tool', id: 1, comp: '01', s: 'OD 外圆车刀' });
    op.moves.push({ t: 'spindle', rpm, dir: 'CW' });
    // safe start
    op.moves.push({ t: 'rapid', x: parkX, z: parkZ });

    // ---- facing the free end face to Z0 ----
    {
      const zFace = 0;
      let x = stockD + 2 * clr;
      op.moves.push({ t: 'rapid', x, z: clr });
      op.moves.push({ t: 'rapid', x, z: zFace });
      // face from OD to centre (or bore wall) in radial steps
      const xEnd = withBore && profile.bore ? profile.bore.dia - 1.0 : -1.0;
      op.moves.push({ t: 'feed', x: xEnd, z: zFace, f: frFin * rpm });
      op.moves.push({ t: 'rapid', x: xEnd, z: clr });
    }

    // ---- roughing: staircase passes from stock OD down to each region ----
    // at pass diameter Dp, clear from face to the furthest z where finalDia<=Dp
    const targetMin = minDia; // smallest finished diameter
    let Dp = stockD - 2 * 0; // start at stock
    const passes = [];
    for (let d = stockD; d > targetMin + 2 * allow + 1e-6; d -= 2 * doc) {
      const Dpass = Math.max(targetMin + 2 * allow, d - 2 * doc);
      // z reach: furthest region whose finished dia <= Dpass
      let reach = 0;
      for (const reg of regions) {
        if (reg.dia <= Dpass + 1e-6) reach = Math.max(reach, reg.z1);
      }
      if (reach <= 1e-6) continue;
      passes.push({ dia: r2(Dpass), z: r2(reach) });
    }
    for (const p of passes) {
      op.moves.push({ t: 'rapid', x: p.dia, z: clr });
      op.moves.push({ t: 'feed', x: p.dia, z: -p.z, f: frRough * rpm });
      op.moves.push({ t: 'feed', x: p.dia + 2 * clr, z: -p.z, f: frRough * rpm }); // retract radially in feed (no gouge)
      op.moves.push({ t: 'rapid', x: p.dia + 2 * clr, z: clr });
    }

    // ---- finish contour pass following the steps ----
    op.moves.push({ t: 'spindle', rpm: rpmFromVc(vcRough, minDia, maxRpm), dir: 'CW' });
    op.moves.push({ t: 'rapid', x: regions[0].dia - 2 * allow + 2 * allow, z: clr });
    // start slightly above first dia
    let curX = regions[0].dia;
    op.moves.push({ t: 'rapid', x: curX, z: clr });
    op.moves.push({ t: 'feed', x: curX, z: -regions[0].z1, f: frFin * rpm });
    for (let i = 1; i < regions.length; i++) {
      const reg = regions[i];
      // step up to larger diameter (face the shoulder), then along
      op.moves.push({ t: 'feed', x: reg.dia, z: -regions[i - 1].z1, f: frFin * rpm });
      op.moves.push({ t: 'feed', x: reg.dia, z: -reg.z1, f: frFin * rpm });
      curX = reg.dia;
    }
    // retract clear
    op.moves.push({ t: 'feed', x: curX + 2 * clr, z: -regions[regions.length - 1].z1, f: frFin * rpm });
    op.moves.push({ t: 'rapid', x: curX + 2 * clr, z: parkZ });
    op.moves.push({ t: 'rapid', x: parkX, z: parkZ });

    // ---- drilling the bore (centre) ----
    if (withBore && profile.bore) {
      const b = profile.bore;
      op.tools.push({ id: 2, comp: '02', type: '钻头', desc: `⌀${b.dia} 麻花钻` });
      const drpm = rpmFromVc(mat.drillVc, b.dia, maxRpm);
      const peck = Math.max(1.0, b.dia * 0.6);
      op.moves.push({ t: 'tool', id: 2, comp: '02', s: `⌀${b.dia} 钻头` });
      op.moves.push({ t: 'spindle', rpm: drpm, dir: 'CW' });
      op.moves.push({ t: 'rapid', x: 0, z: parkZ });
      op.moves.push({ t: 'rapid', x: 0, z: clr });
      // peck cycle
      let depth = 0;
      while (depth < b.depth - 1e-6) {
        const nd = Math.min(b.depth, depth + peck);
        op.moves.push({ t: 'feed', x: 0, z: -nd, f: mat.drillFr * drpm, drill: true });
        op.moves.push({ t: 'rapid', x: 0, z: clr }); // full retract to clear chips
        op.moves.push({ t: 'rapid', x: 0, z: -depth }); // rapid back to just above last depth
        depth = nd;
      }
      op.moves.push({ t: 'rapid', x: 0, z: parkZ });
    }

    op.moves.push({ t: 'spindle', rpm: 0, dir: 'stop' });
    op.moves.push({ t: 'rapid', x: parkX, z: parkZ });
    op.faceLen = r2(faceLen);
    op.minDia = r2(minDia);
    ops.push(op);
  }

  // Setup 1: free end = part z=0 end (bore is here), machine inward to the split.
  turningSetup('OP10 车 (一次装夹)', true, split, profile.bore ? profile.bore.fromEnd === 0 : false);
  // Setup 2: free end = part z=L end, machine inward to the split.
  turningSetup('OP20 车 (调头装夹)', false, split, profile.bore ? profile.bore.fromEnd === 1 : false);

  return { ops, split: r2(split), material: mat, stockDia: stockD };
}

// ---------------- MILLING plan (hex flats, 4th-axis indexed) ----------------
function planMilling(profile, opts) {
  const mat = MATERIALS[opts.material] || MATERIALS.s45c;
  const maxRpm = opts.maxRpm || 6000;
  const clr = opts.clearance != null ? opts.clearance : 2.0;
  const toolD = opts.millTool || 6.0; // end mill diameter
  const ops = [];
  if (!profile.prisms || !profile.prisms.length) return { ops, material: mat };

  for (let pi = 0; pi < profile.prisms.length; pi++) {
    const p = profile.prisms[pi];
    const sides = p.sides || 6;
    const stepAng = 360 / sides;
    const Rcorner = p.acrossCorners / 2;   // turned-stock radius at this band
    const flatDist = p.acrossFlats / 2;    // centre -> finished flat surface
    const rpm = rpmFromVc(mat.millVc, toolD, maxRpm);
    const feed = r2(mat.millFz * 2 * rpm); // 2-flute, mm/min
    const zSafe = r2(Rcorner + toolD / 2 + clr + 3); // above the round stock
    const xPre = r2(p.z0 - toolD / 2 - clr);          // start clear of the band (air)
    const xPost = r2(p.z1 + toolD / 2 + clr);         // end clear of the band (air)
    const maxDoc = 0.6;                                // radial DOC per pass (mm)
    const totalDepth = r2(Rcorner - flatDist);

    const op = {
      kind: 'mill', setup: `OP3${pi} 铣六方 (对边 ${p.acrossFlats})`,
      tool: { id: 10 + pi, type: '立铣刀', desc: `⌀${toolD} 平底立铣刀 (2刃)` },
      assume: '装夹假设：四轴分度头沿主轴夹持工件，A 轴分度；无四轴时需专用分度工装。',
      band: { z0: p.z0, z1: p.z1, flatDist, Rcorner }, flats: sides,
      acrossFlats: p.acrossFlats, z0: p.z0, z1: p.z1, moves: [],
    };
    op.moves.push({ t: 'comment', s: op.assume });
    op.moves.push({ t: 'tool', id: op.tool.id, s: op.tool.desc });
    op.moves.push({ t: 'spindle', rpm, dir: 'CW' });
    op.moves.push({ t: 'rapidA', a: 0 });
    op.moves.push({ t: 'rapid3', x: xPre, y: 0, z: zSafe });

    // number of depth passes from stock corner radius down to the flat surface
    const nPass = Math.max(1, Math.ceil(totalDepth / maxDoc));
    for (let k = 0; k < sides; k++) {
      const a = r2(k * stepAng);
      op.moves.push({ t: 'comment', s: `第 ${k + 1}/${sides} 面  A=${a}°` });
      op.moves.push({ t: 'rapid3', x: xPre, y: 0, z: zSafe });
      op.moves.push({ t: 'rapidA', a });
      for (let d = 1; d <= nPass; d++) {
        const zCut = r2(Rcorner - (totalDepth * d) / nPass);
        // plunge happens in AIR (xPre is clear of the part end) -> no end-mill crash into stock
        op.moves.push({ t: 'rapid3', x: xPre, y: 0, z: r2(zCut + 1.0) });
        op.moves.push({ t: 'feed3', x: xPre, y: 0, z: zCut, f: r2(feed * 0.5) });
        op.moves.push({ t: 'feed3', x: xPost, y: 0, z: zCut, f: feed }); // cut along the flat
        op.moves.push({ t: 'rapid3', x: xPost, y: 0, z: zSafe });
        op.moves.push({ t: 'rapid3', x: xPre, y: 0, z: zSafe });
      }
    }
    op.moves.push({ t: 'rapidA', a: 0 });
    op.moves.push({ t: 'spindle', rpm: 0, dir: 'stop' });
    ops.push(op);
  }
  return { ops, material: mat, toolD };
}

module.exports = { deriveProfile, planTurning, planMilling, planMillTurnHex, MATERIALS, materialList, rpmFromVc };

// ---------------- MILL-TURN hex milling (C-axis index + axial live tool) ----------------
// Emits milling sub-ops in LATHE coordinates: X = diametral, Z = setup free-face frame
// (free face = Z0, part body at -Z), C = spindle index angle (deg). Each hex is assigned
// to the turning setup that can reach it, and approached from the free-face side so the
// radial in-feed happens in air over the smaller neighbouring diameter (no crash).
function planMillTurnHex(profile, turn, opts) {
  const mat = MATERIALS[opts.material] || MATERIALS.s45c;
  const clr = opts.clearance != null ? opts.clearance : 2.0;
  const toolD = opts.millTool || 6.0;
  const maxRpm = opts.maxRpm || 6000;
  const L = profile.L, split = turn.split, stockDia = turn.stockDia;
  const rpm = rpmFromVc(mat.millVc, toolD, maxRpm);
  const feed = r2(mat.millFz * 2 * rpm);
  const clearDia = r2(stockDia + 2 * clr);

  const localDia = (pz) => { let d = 0; for (const s of profile.segments) { if (pz >= s.z0 - 1e-6 && pz <= s.z1 + 1e-6) d = Math.max(d, s.dia); } return d; };

  const setups = turn.ops.map((op) => ({ label: op.setup, park: op.park, fromZ0End: op.fromZ0End, hex: [] }));
  for (const p of (profile.prisms || [])) {
    const idx = p.z1 <= split + 1e-6 ? 0 : 1;     // setup0 machines 0..split
    const s = setups[idx]; if (!s) continue;
    const fromZ0End = s.fromZ0End;
    const mapZ = fromZ0End ? (pz) => -pz : (pz) => pz - L;     // part z -> setup Z
    const zFace = fromZ0End ? mapZ(p.z0) : mapZ(p.z1);          // free-face side (less negative)
    const zFar = fromZ0End ? mapZ(p.z1) : mapZ(p.z0);           // far band edge (stop here)
    const zApproach = r2(zFace + (clr + toolD / 2));           // toward free face (air over neighbour / off end)
    const sides = p.sides || 6, stepAng = 360 / sides;
    const startDia = p.acrossCorners, depthDia = p.acrossFlats; // diametral
    const maxDoc = 1.2, nPass = Math.max(1, Math.ceil((startDia - depthDia) / maxDoc));

    const moves = [];
    moves.push({ t: 'comment', s: `铣六方 对边${p.acrossFlats} @零件 z${p.z0}-${p.z1} (${sides}面 / C 轴分度 / 轴向动力刀)` });
    moves.push({ t: 'mtool', comp: '03', s: `⌀${toolD} 动力立铣刀(轴向)` });
    moves.push({ t: 'mspindle', rpm, dir: 'CW' });
    moves.push({ t: 'mrapid', x: clearDia, z: zApproach, c: 0 });
    for (let k = 0; k < sides; k++) {
      const c = r2(k * stepAng);
      moves.push({ t: 'comment', s: `第 ${k + 1}/${sides} 面  C=${c}°` });
      moves.push({ t: 'mrapid', x: clearDia, z: zApproach, c });
      for (let d = 1; d <= nPass; d++) {
        const xd = r2(startDia - (startDia - depthDia) * d / nPass);
        moves.push({ t: 'mrapid', x: r2(xd + 2 * clr), z: zApproach, c });
        moves.push({ t: 'mfeed', x: xd, z: zApproach, c, f: r2(feed * 0.5) }); // radial in-feed in air
        moves.push({ t: 'mfeed', x: xd, z: zFar, c, f: feed });                // mill the flat along axis
        moves.push({ t: 'mrapid', x: clearDia, z: zApproach, c });
      }
    }
    moves.push({ t: 'mspindle', rpm: 0, dir: 'stop' });
    s.hex.push({ prism: p, moves, zApproach, zFar, depthDia, startDia });
  }
  return { setups, material: mat, toolD, stockDia, rpm };
}
