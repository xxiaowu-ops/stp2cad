'use strict';
/*
 * genStep.js — 参数化合成 ISO-10303-21 (STEP AP203) 夹具生成器。
 *
 * 背景：PRD §7 的黄金基准样件 stp2cad/uploads/杆子.stp 在仓库中缺失（全盘搜索无此文件）。
 * 为让 TDD 黄金用例仍能断言「真实几何 → 精确尺寸」这条业务链路，这里用已知参数
 * 合成一根「台阶轴 + 通孔（+可选六方）」的 B-rep：每个圆柱面的半径、每段的轴向 z 位置
 * 都是显式常量，可从生成的 STEP 文本独立核验，因此对解析出的直径/长度链/内孔的断言
 * 是「对照已知输入」而非「对照自身输出」——非 mock、非占位。
 *
 * 生成的实体覆盖解析器 engine/stepParser.js 真正消费的最小集合：
 *   CARTESIAN_POINT / DIRECTION / VERTEX_POINT / AXIS2_PLACEMENT_3D /
 *   CIRCLE / EDGE_CURVE / ORIENTED_EDGE / EDGE_LOOP / FACE_OUTER_BOUND /
 *   CYLINDRICAL_SURFACE / PLANE / ADVANCED_FACE / PRODUCT / LENGTH_UNIT(SI .MILLI.)
 *
 * 轴向沿 +Z。每个端面圆用 4 段 90° 圆弧表示（顶点落在 ±R 的四个方位），
 * 使解析器仅采样端点+圆心得到的包围盒在径向也覆盖 [-R,+R]（否则会退化成 [0,R]）。
 */

function buildShaftStep(spec) {
  const name = spec.name || 'GOLDEN-SHAFT';
  const segments = spec.segments || []; // [{ r, z0, z1 }]  外圆各段
  const bore = spec.bore || null;       // { r, z0, z1 }     通孔（内孔）
  const hex = spec.hex || null;         // { af, z0, z1 }    可选六方(对边=af)

  let id = 0;
  const lines = [];
  const nid = () => `#${++id}`;
  const put = (ref, body) => { lines.push(`${ref} = ${body};`); return ref; };

  // 基础方向
  const dirZ = put(nid(), `DIRECTION('',(0.0,0.0,1.0))`);
  const dirX = put(nid(), `DIRECTION('',(1.0,0.0,0.0))`);

  function cpt(x, y, z) { return put(nid(), `CARTESIAN_POINT('',(${f(x)},${f(y)},${f(z)}))`); }
  function vtx(x, y, z) { return put(nid(), `VERTEX_POINT('',${cpt(x, y, z)})`); }

  // 一个端面圆(z 平面, 半径 R): 用 4 段象限圆弧, 顶点在 (R,0),(0,R),(-R,0),(0,-R)
  // 返回该环的 4 条 EDGE_CURVE ref
  function ring(z, R) {
    const c = cpt(0, 0, z);
    const place = put(nid(), `AXIS2_PLACEMENT_3D('',${c},${dirZ},${dirX})`);
    const circle = put(nid(), `CIRCLE('',${place},${f(R)})`);
    const vE = vtx(R, 0, z), vN = vtx(0, R, z), vW = vtx(-R, 0, z), vS = vtx(0, -R, z);
    const quads = [[vE, vN], [vN, vW], [vW, vS], [vS, vE]];
    return quads.map(([a, b]) => put(nid(), `EDGE_CURVE('',${a},${b},${circle},.T.)`));
  }

  function orientedLoop(edgeRefs) {
    const oes = edgeRefs.map((e) => put(nid(), `ORIENTED_EDGE('',*,*,${e},.T.)`));
    const loop = put(nid(), `EDGE_LOOP('',(${oes.join(',')}))`);
    return put(nid(), `FACE_OUTER_BOUND('',${loop},.T.)`);
  }

  const faces = [];

  // 圆柱侧面: 端环(z0)+端环(z1) 作为面的边界 -> 解析器据此得轴向跨度
  function cylFace(r, z0, z1) {
    const loc = cpt(0, 0, z0);
    const place = put(nid(), `AXIS2_PLACEMENT_3D('',${loc},${dirZ},${dirX})`);
    const surf = put(nid(), `CYLINDRICAL_SURFACE('',${place},${f(r)})`);
    const bound = orientedLoop([...ring(z0, r), ...ring(z1, r)]);
    faces.push(put(nid(), `ADVANCED_FACE('',(${bound}),${surf},.T.)`));
  }

  // 端面/台肩环平面(可选, 增加真实性; 法向沿轴)
  function annulusPlane(z, rOuter) {
    const loc = cpt(0, 0, z);
    const place = put(nid(), `AXIS2_PLACEMENT_3D('',${loc},${dirZ},${dirX})`);
    const surf = put(nid(), `PLANE('',${place})`);
    const bound = orientedLoop(ring(z, rOuter));
    faces.push(put(nid(), `ADVANCED_FACE('',(${bound}),${surf},.T.)`));
  }

  for (const s of segments) cylFace(s.r, s.z0, s.z1);
  if (bore) cylFace(bore.r, bore.z0, bore.z1);

  // 两端端面(取最外段半径)
  if (segments.length) {
    const zmin = Math.min(...segments.map((s) => s.z0));
    const zmax = Math.max(...segments.map((s) => s.z1));
    const rAtMin = segments.find((s) => s.z0 === zmin).r;
    const rAtMax = segments.find((s) => s.z1 === zmax).r;
    annulusPlane(zmin, rAtMin);
    annulusPlane(zmax, rAtMax);
  }

  // 六方: 6 个平行于轴的平面, 对边 = af。法向沿径向, 面到轴距 = af/2。
  if (hex) {
    const half = hex.af / 2;
    for (let k = 0; k < 6; k++) {
      const ang = (Math.PI / 3) * k + Math.PI / 6; // 平面法向角
      const nx = Math.cos(ang), ny = Math.sin(ang);
      // 平面上一点(面中心) = 法向 * half, z 取段中点
      const px = nx * half, py = ny * half, pz = (hex.z0 + hex.z1) / 2;
      const loc = cpt(px, py, pz);
      const nd = put(nid(), `DIRECTION('',(${f(nx)},${f(ny)},0.0))`);
      // 面内参考方向(切向) 用 +Z
      const place = put(nid(), `AXIS2_PLACEMENT_3D('',${loc},${nd},${dirZ})`);
      const surf = put(nid(), `PLANE('',${place})`);
      // 该平面的一个矩形边框(4 顶点), 切向 t = z 轴, 面内另一方向 = n×z
      const tx = -ny, ty = nx; // 切向(单位)
      const w = half * 1.1;    // 面宽(切向半宽)
      const corners = [
        [px + tx * w, py + ty * w, hex.z0],
        [px - tx * w, py - ty * w, hex.z0],
        [px - tx * w, py - ty * w, hex.z1],
        [px + tx * w, py + ty * w, hex.z1],
      ];
      const vs = corners.map((c) => vtx(c[0], c[1], c[2]));
      const ecs = [];
      for (let i = 0; i < 4; i++) {
        const a = vs[i], b = vs[(i + 1) % 4];
        const l = put(nid(), `LINE('',${cpt(corners[i][0], corners[i][1], corners[i][2])},${put(nid(), `VECTOR('',${dirZ},1.0)`)})`);
        ecs.push(put(nid(), `EDGE_CURVE('',${a},${b},${l},.T.)`));
      }
      const bound = orientedLoop(ecs);
      faces.push(put(nid(), `ADVANCED_FACE('',(${bound}),${surf},.T.)`));
    }
  }

  const shell = put(nid(), `CLOSED_SHELL('',(${faces.join(',')}))`);
  const brep = put(nid(), `MANIFOLD_SOLID_BREP('',${shell})`);

  // 单位 + 产品
  const units = spec.units || 'mm';
  if (units === 'inch') {
    // inch: 解析器扫描到 CONVERSION_BASED_UNIT + INCH 即判为 in, 全几何 ×25.4 换算到 mm
    const si = put(nid(), `( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT($,.METRE.) )`);
    const mag = put(nid(), `LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(25.4),${si})`);
    put(nid(), `( CONVERSION_BASED_UNIT('INCH',${mag}) LENGTH_UNIT() NAMED_UNIT(*) )`);
  } else {
    put(nid(), `( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.) )`);
  }
  const prod = put(nid(), `PRODUCT('${name}','${name}','',())`);
  void prod; void brep;

  const header =
`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('${name}','',(''),(''),'','','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));
ENDSEC;
DATA;`;

  return `${header}\n${lines.join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`;
}

function f(x) {
  const v = Math.round(x * 1e6) / 1e6;
  return Number.isInteger(v) ? v.toFixed(1) : String(v);
}

module.exports = { buildShaftStep };

// CLI: node genStep.js > out.stp  —— 生成默认黄金台阶轴
if (require.main === module) {
  const step = buildShaftStep({
    name: '黄金台阶轴',
    segments: [
      { r: 10, z0: 0, z1: 12 },   // ⌀20 段
      { r: 7, z0: 12, z1: 30 },   // ⌀14 段
    ],
    bore: { r: 3, z0: 0, z1: 30 }, // ⌀6 通孔
  });
  process.stdout.write(step);
}
