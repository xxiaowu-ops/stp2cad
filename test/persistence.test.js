'use strict';
// 持久化 TDD：证明作业落盘、进程/实例重启后仍可导出（非内存易失）。
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { buildShaftStep } = require('./fixtures/genStep');
const { openStore } = require('../server/store');
const { startApp, request, goldenStep } = require('./helpers');

test('P0-6 渲染后关闭实例、以同一 DB 新建实例仍可导出（落盘证明）', async () => {
  const dbPath = path.join(os.tmpdir(), `stp2cad-test-${process.pid}-${Date.now()}.db`);
  let id;
  // 实例 A：渲染并落盘
  {
    const store = openStore(dbPath);
    const s = await startApp({ store });
    try {
      const rr = await request(s.base, 'POST', '/api/render', { files: [{ name: 'g.stp', content: goldenStep(buildShaftStep) }] });
      id = JSON.parse(rr.body).jobs[0].id;
      assert.ok(id, '拿到作业 id');
    } finally {
      s.close();   // 关 app
      store.close(); // 关 DB 连接
    }
  }
  // 实例 B：全新 store + app，仅共享同一 DB 文件
  {
    const store2 = openStore(dbPath);
    const s2 = await startApp({ store: store2 });
    try {
      const ex = await request(s2.base, 'GET', `/api/export/${id}?format=svg`);
      assert.strictEqual(ex.status, 200, '重启后仍可导出');
      assert.ok(ex.body.startsWith('<svg'), '返回真实图纸');
      const jobs = JSON.parse((await request(s2.base, 'GET', '/api/jobs')).body);
      assert.ok(jobs.total >= 1, '作业计数从磁盘恢复');
    } finally {
      s2.close(); store2.close();
    }
  }
  // 清理临时 DB
  try { fs.unlinkSync(dbPath); } catch (_) {}
});
