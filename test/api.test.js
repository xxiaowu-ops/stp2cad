'use strict';
// API/集成层 TDD：真实 http + 真实 SQLite（内存），不 mock 后端与数据层。
// 覆盖甜路径 + 苦路径（非法JSON/空内容/超量/超限/未知id/格式错/混合成败）。
const { test } = require('node:test');
const assert = require('node:assert');
const { buildShaftStep } = require('./fixtures/genStep');
const { startApp, request, goldenStep } = require('./helpers');

// —— 极简 XML 良构校验（零依赖）：标签配平 + 无游离 '<' ——
function isWellFormedXml(s) {
  const stack = [];
  const re = /<(\/?)([A-Za-z][\w:-]*)((?:[^<>"]|"[^"]*")*?)(\/?)>/g;
  let last = 0, m;
  while ((m = re.exec(s)) !== null) {
    const between = s.slice(last, m.index);
    if (between.includes('<')) return false; // 游离 '<'
    last = re.lastIndex;
    const closing = m[1] === '/';
    const selfClose = m[4] === '/';
    const name = m[2];
    if (closing) {
      if (stack.pop() !== name) return false;
    } else if (!selfClose) {
      stack.push(name);
    }
  }
  return stack.length === 0 && !s.slice(last).includes('<');
}

test('P0-1 GET /api/health → 200 {ok:true}', async () => {
  const s = await startApp();
  try {
    const r = await request(s.base, 'GET', '/api/health');
    assert.strictEqual(r.status, 200);
    const j = JSON.parse(r.body);
    assert.strictEqual(j.ok, true);
    assert.strictEqual(typeof j.jobs, 'number');
  } finally { s.close(); }
});

test('P0-4 POST /api/render 黄金件 → 200 ok:true 且返回 id/scale/meta/svg', async () => {
  const s = await startApp();
  try {
    const r = await request(s.base, 'POST', '/api/render', { files: [{ name: '黄金台阶轴.stp', content: goldenStep(buildShaftStep) }] });
    assert.strictEqual(r.status, 200);
    const j = JSON.parse(r.body);
    assert.strictEqual(j.jobs[0].ok, true);
    assert.match(j.jobs[0].id, /^[0-9a-f]{16}$/);
    assert.strictEqual(j.jobs[0].scale, '2:1');
    assert.deepStrictEqual(j.jobs[0].meta.bbox, [20, 20, 30]);
    assert.ok(j.jobs[0].svg.startsWith('<svg'));
  } finally { s.close(); }
});

test('P0-5 GET /api/export/:id?format=svg → 200 合法XML 且与渲染一致', async () => {
  const s = await startApp();
  try {
    const rr = await request(s.base, 'POST', '/api/render', { files: [{ name: 'g.stp', content: goldenStep(buildShaftStep) }] });
    const j = JSON.parse(rr.body); const id = j.jobs[0].id;
    const ex = await request(s.base, 'GET', `/api/export/${id}?format=svg`);
    assert.strictEqual(ex.status, 200);
    assert.match(ex.headers['content-type'], /image\/svg\+xml/);
    assert.ok(isWellFormedXml(ex.body), 'SVG 应为良构 XML');
    assert.strictEqual(ex.body, j.jobs[0].svg, '导出 svg 应与渲染返回一致');
  } finally { s.close(); }
});

test('P0-11 GET /api/export/:id?format=dxf → 200 DXF 分层', async () => {
  const s = await startApp();
  try {
    const rr = await request(s.base, 'POST', '/api/render', { files: [{ name: 'g.stp', content: goldenStep(buildShaftStep) }] });
    const id = JSON.parse(rr.body).jobs[0].id;
    const dx = await request(s.base, 'GET', `/api/export/${id}?format=dxf`);
    assert.strictEqual(dx.status, 200);
    assert.match(dx.headers['content-type'], /application\/dxf/);
    assert.ok(dx.body.includes('SECTION') && dx.body.includes('ENTITIES'), 'DXF 应含 SECTION/ENTITIES');
    assert.ok(/OUTLINE|HIDDEN|CENTER|DIM|TEXT/.test(dx.body), 'DXF 应含分层名');
  } finally { s.close(); }
});

test('P0-7 非法 JSON → 400', async () => {
  const s = await startApp();
  try {
    const r = await request(s.base, 'POST', '/api/render', 'not-a-json');
    assert.strictEqual(r.status, 400);
    assert.match(JSON.parse(r.body).error, /invalid JSON/);
  } finally { s.close(); }
});

test('P0-8 空文件数组 → 400', async () => {
  const s = await startApp();
  try {
    const r = await request(s.base, 'POST', '/api/render', { files: [] });
    assert.strictEqual(r.status, 400);
    assert.match(JSON.parse(r.body).error, /没有文件|no files/);
  } finally { s.close(); }
});

test('P0-9/P1-3 混合成败隔离：空内容失败、其余成功，HTTP 恒200', async () => {
  const s = await startApp();
  try {
    const r = await request(s.base, 'POST', '/api/render', { files: [
      { name: 'empty.stp', content: '' },
      { name: 'good.stp', content: goldenStep(buildShaftStep) },
    ] });
    assert.strictEqual(r.status, 200);
    const j = JSON.parse(r.body);
    assert.strictEqual(j.jobs.length, 2);
    assert.strictEqual(j.jobs[0].ok, false);
    assert.match(j.jobs[0].error, /空内容|empty/);
    assert.strictEqual(j.jobs[1].ok, true);
  } finally { s.close(); }
});

test('P0-10 导出不存在 id → 404', async () => {
  const s = await startApp();
  try {
    const r = await request(s.base, 'GET', '/api/export/deadbeefdeadbeef?format=svg');
    assert.strictEqual(r.status, 404);
  } finally { s.close(); }
});

test('P1-1 文件数 > 20 → 400', async () => {
  const s = await startApp();
  try {
    const files = Array.from({ length: 21 }, (_, i) => ({ name: `f${i}.stp`, content: 'x' }));
    const r = await request(s.base, 'POST', '/api/render', { files });
    assert.strictEqual(r.status, 400);
    assert.match(JSON.parse(r.body).error, /20/);
  } finally { s.close(); }
});

test('P1-2 请求体超上限 → 413', async () => {
  const s = await startApp({ maxBytes: 300 });
  try {
    const big = { files: [{ name: 'x.stp', content: 'A'.repeat(1000) }] };
    const r = await request(s.base, 'POST', '/api/render', big);
    assert.strictEqual(r.status, 413);
  } finally { s.close(); }
});

test('P1-4 GET /api/jobs 分页：limit/offset 生效、不含大字段', async () => {
  const s = await startApp();
  try {
    for (let i = 0; i < 3; i++) {
      await request(s.base, 'POST', '/api/render', { files: [{ name: `p${i}.stp`, content: goldenStep(buildShaftStep) }] });
    }
    const p1 = JSON.parse((await request(s.base, 'GET', '/api/jobs?limit=2&offset=0')).body);
    const p2 = JSON.parse((await request(s.base, 'GET', '/api/jobs?limit=2&offset=2')).body);
    assert.strictEqual(p1.total, 3);
    assert.strictEqual(p1.jobs.length, 2);
    assert.strictEqual(p2.jobs.length, 1);
    // 无大字段
    assert.ok(!('svg' in p1.jobs[0]) && !('dxf' in p1.jobs[0]), 'jobs 列表不返回 svg/dxf');
    // 分页不重叠
    const ids = new Set([...p1.jobs, ...p2.jobs].map((j) => j.id));
    assert.strictEqual(ids.size, 3, '三条不重复');
  } finally { s.close(); }
});

test('P1-5 /api/render 超限 → 429', async () => {
  const s = await startApp({ renderMax: 2, renderWindowMs: 60_000 });
  try {
    const r1 = await request(s.base, 'POST', '/api/render', { files: [] }); // 计一次(400)
    const r2 = await request(s.base, 'POST', '/api/render', { files: [] });
    const r3 = await request(s.base, 'POST', '/api/render', { files: [] });
    assert.strictEqual(r1.status, 400);
    assert.strictEqual(r2.status, 400);
    assert.strictEqual(r3.status, 429);
    assert.ok(r3.headers['retry-after'], '含 Retry-After 头');
  } finally { s.close(); }
});

test('P1-6 format 非 svg/dxf → 400', async () => {
  const s = await startApp();
  try {
    const rr = await request(s.base, 'POST', '/api/render', { files: [{ name: 'g.stp', content: goldenStep(buildShaftStep) }] });
    const id = JSON.parse(rr.body).jobs[0].id;
    const r = await request(s.base, 'GET', `/api/export/${id}?format=png`);
    assert.strictEqual(r.status, 400);
  } finally { s.close(); }
});

test('P1-7 GET /api/export-all zip → 200 application/zip 含 N 条', async () => {
  const s = await startApp();
  try {
    const a = JSON.parse((await request(s.base, 'POST', '/api/render', { files: [{ name: 'a.stp', content: goldenStep(buildShaftStep) }] })).body).jobs[0].id;
    const b = JSON.parse((await request(s.base, 'POST', '/api/render', { files: [{ name: 'b.stp', content: goldenStep(buildShaftStep) }] })).body).jobs[0].id;
    const z = await request(s.base, 'GET', `/api/export-all?format=svg&ids=${a},${b}`);
    assert.strictEqual(z.status, 200);
    assert.match(z.headers['content-type'], /application\/zip/);
    // 统计本地文件头 PK\x03\x04 出现次数 = 条目数
    let count = 0;
    for (let i = 0; i + 3 < z.buffer.length; i++) {
      if (z.buffer[i] === 0x50 && z.buffer[i + 1] === 0x4b && z.buffer[i + 2] === 0x03 && z.buffer[i + 3] === 0x04) count++;
    }
    assert.strictEqual(count, 2, `ZIP 应含 2 条目，实得 ${count}`);
  } finally { s.close(); }
});

test('P1-8 结构化访问日志含 traceId/method/path/status/ms', async () => {
  const s = await startApp();
  const orig = process.stdout.write.bind(process.stdout);
  const lines = [];
  process.stdout.write = (chunk, enc, cb) => { try { lines.push(String(chunk)); } catch (_) {} return orig(chunk, enc, cb); };
  try {
    await request(s.base, 'GET', '/api/health');
    await new Promise((r) => setTimeout(r, 60)); // 等 finish 事件落日志
    process.stdout.write = orig;
    const logLine = lines.map((l) => l.trim()).filter((l) => l.startsWith('{') && l.includes('/api/health'))
      .map((l) => { try { return JSON.parse(l); } catch (_) { return null; } }).filter(Boolean)
      .find((o) => o.path === '/api/health' && o.method === 'GET');
    assert.ok(logLine, '应有 /api/health 的结构化访问日志');
    assert.ok(logLine.traceId && logLine.method === 'GET' && logLine.path === '/api/health', 'traceId/method/path 齐');
    assert.strictEqual(logLine.status, 200);
    assert.strictEqual(typeof logLine.ms, 'number');
  } finally { process.stdout.write = orig; s.close(); }
});

test('P1-10 同 id 连续两次导出幂等一致', async () => {
  const s = await startApp();
  try {
    const id = JSON.parse((await request(s.base, 'POST', '/api/render', { files: [{ name: 'g.stp', content: goldenStep(buildShaftStep) }] })).body).jobs[0].id;
    const e1 = await request(s.base, 'GET', `/api/export/${id}?format=svg`);
    const e2 = await request(s.base, 'GET', `/api/export/${id}?format=svg`);
    assert.strictEqual(e1.body, e2.body);
  } finally { s.close(); }
});
