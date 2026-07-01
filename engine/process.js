'use strict';
/*
 * process.js — rules-based machining PROCESS / MATERIAL / TOLERANCE advisor.
 * Produces reviewable suggestions (工艺路线 / 材料 / 公差 / 表面粗糙度 / 估重)
 * from the analysed profile. These are starting-point recommendations to be
 * confirmed against the actual assembly/function — not mandatory values.
 */

const { MATERIALS } = require('./cam.js');
const r2 = (x) => Math.round(x * 100) / 100;

// general tolerance (ISO 2768-m / GB-T 1804-m) for linear sizes
function gtol(size) {
  const a = Math.abs(size);
  if (a <= 6) return 0.1;
  if (a <= 30) return 0.2;
  if (a <= 120) return 0.3;
  if (a <= 400) return 0.5;
  return 0.8;
}

// suggest a diameter tolerance grade by role (heuristic)
function diaTol(d, role) {
  // returns {grade, plus, minus, note}
  if (role === 'bore') return { grade: 'H8', note: '内孔(配合面建议 H7/H8)', val: '+0.022/0' };
  if (role === 'fit') return { grade: 'h7', note: '配合轴颈(建议 h7)', val: '0/-0.015' };
  if (role === 'collar') return { grade: 'h9', note: '台阶/法兰外圆', val: '0/-0.036' };
  return { grade: 'IT11', note: '一般外圆(非配合)', val: `±${gtol(d)}` };
}

function buildProcessPlan(geom, vb, profile, opts) {
  const matId = (opts && opts.material) || 's45c';
  const mat = MATERIALS[matId] || MATERIALS.s45c;
  const L = profile.L;
  const stockDia = (opts && opts.stockDia) || Math.ceil(profile.maxOD + 2.4);
  const stockLen = Math.ceil(L + 3);

  // estimate mass from the OD envelope (minus bore), volume of stepped cylinders
  let vol = 0; // mm^3
  for (const s of profile.segments) {
    const r = s.dia / 2, h = s.z1 - s.z0;
    vol += Math.PI * r * r * h;
  }
  if (profile.bore) vol -= Math.PI * (profile.bore.dia / 2) ** 2 * profile.bore.depth;
  const massG = r2((vol / 1000) * mat.density); // cm^3 * g/cm^3

  // classify diameters (skip hex-prep stock diameters — those become the hex flats)
  const isHexPrep = (s) => profile.prisms.some((p) =>
    Math.abs(s.dia - p.acrossCorners) < 0.06 &&
    Math.min(s.z1, p.z1) - Math.max(s.z0, p.z0) > 0.5);
  const dias = [];
  const seen = new Set();
  for (const s of profile.segments) {
    if (isHexPrep(s)) continue;
    const key = s.dia.toFixed(2);
    if (seen.has(key)) continue; seen.add(key);
    let role = 'plain';
    if (Math.abs(s.dia - profile.maxOD) < 1e-3) role = 'collar';
    else if (s.dia === Math.min(...profile.segments.map((x) => x.dia))) role = 'plain';
    // a mid shaft that is not the largest and spans a long length -> likely a fit journal
    const span = profile.segments.filter((x) => x.dia.toFixed(2) === key).reduce((a, x) => a + (x.z1 - x.z0), 0);
    if (role === 'plain' && span >= 8 && s.dia < profile.maxOD) role = 'fit';
    dias.push({ dia: s.dia, role, span: r2(span), tol: diaTol(s.dia, role) });
  }

  // process route
  const route = [];
  route.push({ no: 'OP00', name: '下料', detail: `棒料 ⌀${stockDia} × ${stockLen} mm (${mat.name})`, machine: '锯床' });
  const op10 = ['车端面见光'];
  if (profile.bore && profile.bore.fromEnd === 0) op10.push(`中心钻定心 + 钻孔 ⌀${profile.bore.dia} 深 ${profile.bore.depth}`);
  op10.push('粗车→精车 自由端各台阶外圆 (留磨/精车余量)');
  route.push({ no: 'OP10', name: '车 (一次装夹)', detail: op10.join('; '), machine: '新代数控车' });
  const op20 = [`车另一端面, 保总长 ${L}`];
  if (profile.bore && profile.bore.fromEnd === 1) op20.push(`钻孔 ⌀${profile.bore.dia} 深 ${profile.bore.depth}`);
  op20.push('粗车→精车 余下外圆台阶');
  route.push({ no: 'OP20', name: '车 (调头装夹)', detail: op20.join('; '), machine: '新代数控车' });
  profile.prisms.forEach((p, i) => {
    route.push({ no: `OP3${i}`, name: '铣六方', detail: `四轴分度铣六方, 对边 ${p.acrossFlats} (毛坯 ⌀${p.acrossCorners})`, machine: '三菱加工中心(4轴)' });
  });
  route.push({ no: 'OP40', name: '钳工去毛刺', detail: '锐边倒钝 C0.2~0.3, 去毛刺', machine: '钳工' });
  route.push({ no: 'OP50', name: '检验', detail: '卡尺/千分尺/螺纹规/必要时三坐标 全尺寸检验', machine: '质检' });

  // tolerance table
  const tolRows = [];
  tolRows.push({ item: `总长 ${L}`, tol: `±${gtol(L)}`, note: '一般长度 ISO2768-m' });
  for (const d of dias) {
    tolRows.push({ item: `⌀${d.dia}`, tol: d.tol.val, note: `${d.tol.grade} — ${d.tol.note}` });
  }
  if (profile.bore) tolRows.push({ item: `内孔 ⌀${profile.bore.dia}×${profile.bore.depth}`, tol: '+0.022/0 (H8)', note: '钻孔后建议铰孔达 H8' });
  for (const p of profile.prisms) {
    tolRows.push({ item: `六方对边 ${p.acrossFlats}`, tol: '0/-0.10', note: '扳手对边, 建议下偏差 (便于装配)' });
  }

  const finish = [
    { surf: '一般外圆 (车)', ra: 'Ra 3.2' },
    { surf: '配合轴颈 (精车)', ra: 'Ra 1.6' },
    { surf: '端面', ra: 'Ra 3.2' },
    { surf: '内孔 (钻/铰)', ra: 'Ra 3.2 / 铰 1.6' },
    { surf: '六方铣面', ra: 'Ra 3.2' },
  ];

  // material alternatives note
  const alts = Object.entries(MATERIALS).filter(([k]) => k !== matId).map(([k, v]) => v.name);

  return {
    part: (opts && opts.partName) || profile.productName || geom.productName || '零件',
    material: { id: matId, name: mat.name, density: mat.density, alternatives: alts },
    stock: { dia: stockDia, len: stockLen },
    massG,
    generalTol: 'ISO 2768-m (GB/T 1804-m) 中等级',
    route, tolRows, finish, dias,
  };
}

module.exports = { buildProcessPlan, gtol };
