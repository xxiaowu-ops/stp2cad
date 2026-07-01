'use strict';
// 引擎层 TDD：解析 + 三视图 + 自动标注（不 mock，直接跑真实引擎）
// 断言值可从夹具输入常量独立核验（段径 10/7、通孔 3、z 站 0/12/30）。
const { test } = require('node:test');
const assert = require('node:assert');
const { buildShaftStep } = require('./fixtures/genStep');
const { parseStep } = require('../engine/stepParser');
const { renderSVG, buildViews, autoDimension } = require('../engine/drawing');
const { goldenStep } = require('./helpers');

test('P0-2 解析黄金夹具：单位=mm、包围盒=[20,20,30]、圆柱半径集={10,7,3}', () => {
  const geom = parseStep(goldenStep(buildShaftStep));
  assert.strictEqual(geom.unit, 'mm');
  assert.deepStrictEqual(geom.bbox.size.map((x) => +x.toFixed(3)), [20, 20, 30]);
  const vb = buildViews(geom);
  const radii = vb.cyls.map((c) => c.r).sort((a, b) => a - b);
  assert.deepStrictEqual(radii, [3, 7, 10]);
});

test('P0-3 黄金件尺寸：总长30 / 链12·18 / ⌀20·⌀14 / 内孔⌀6 / 比例2:1', () => {
  const geom = parseStep(goldenStep(buildShaftStep));
  const vb = buildViews(geom);
  const dims = autoDimension(geom, vb);

  const overall = dims.front.find((d) => d.overall);
  assert.ok(overall, '存在总长标注');
  assert.ok(Math.abs(overall.b - 30) < 1e-6, `总长应为30，实得${overall.b}`);

  const chain = dims.front.filter((d) => d.kind === 'lin-h' && d.level === 1).map((d) => d.text);
  assert.ok(chain.includes('12'), `长度链应含12，实得${JSON.stringify(chain)}`);
  assert.ok(chain.includes('18'), `长度链应含18，实得${JSON.stringify(chain)}`);

  const dia = dims.front.filter((d) => d.kind === 'dia-leader').map((d) => d.text);
  assert.ok(dia.includes('⌀20'), `外径应含⌀20，实得${JSON.stringify(dia)}`);
  assert.ok(dia.includes('⌀14'), `外径应含⌀14，实得${JSON.stringify(dia)}`);

  const bore = dims.left.find((d) => d.kind === 'dia-label' && d.bore);
  assert.ok(bore, '存在内孔标注');
  assert.strictEqual(bore.text, '⌀6');

  const r = renderSVG(geom, { title: '黄金台阶轴' });
  assert.strictEqual(r.scale, '2:1');
});

test('P0-3b 渲染 SVG 为合法结构（含 svg 根、标题栏、第一角符号相关元素）', () => {
  const geom = parseStep(goldenStep(buildShaftStep));
  const r = renderSVG(geom, { title: '黄金台阶轴' });
  assert.ok(r.svg.startsWith('<svg'), 'svg 根开头');
  assert.ok(r.svg.trimEnd().endsWith('</svg>'), 'svg 闭合');
  assert.ok(r.svg.includes('主视图') && r.svg.includes('左视图') && r.svg.includes('俯视图'), '三视图标签齐');
  assert.ok(r.svg.includes('第一角'), '含第一角投影标识');
  assert.ok(r.svg.includes('标题') || r.svg.includes('图样名称'), '含标题栏');
});

test('P1-9 inch 单位识别并 ×25.4 换算到 mm', () => {
  const step = buildShaftStep({ name: 'inchpart', units: 'inch', segments: [{ r: 0.5, z0: 0, z1: 1 }], bore: null });
  const geom = parseStep(step);
  assert.strictEqual(geom.unit, 'mm'); // 归一化后统一 mm
  assert.ok(Math.abs(geom.bbox.size[2] - 25.4) < 1e-3, `1inch 轴向应=25.4mm，实得${geom.bbox.size[2]}`);
});
