'use strict';
const http = require('http');
const { openStore } = require('../server/store');
const { createApp } = require('../server/index');

// 启动一个测试用 app（默认内存 DB，端口 0 由系统分配），不 mock 后端/数据层。
function startApp(opts = {}) {
  const store = opts.store || openStore(':memory:');
  const app = createApp(store, opts);
  return new Promise((resolve) => {
    app.listen(0, () => {
      const port = app.address().port;
      resolve({ app, store, port, base: `http://127.0.0.1:${port}`,
        close() { try { app.close(); } catch (_) {} try { if (!opts.store) store.close(); } catch (_) {} } });
    });
  });
}

function request(base, method, path, body, extra = {}) {
  return new Promise((resolve, reject) => {
    let data = null;
    if (body !== undefined && body !== null) {
      data = Buffer.isBuffer(body) ? body
        : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    }
    const headers = Object.assign({}, extra.headers);
    if (data) {
      headers['Content-Type'] = headers['Content-Type'] || 'application/json';
      headers['Content-Length'] = data.length;
    }
    const r = http.request(base + path, { method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        resolve({ status: res.statusCode, headers: res.headers, body: buf.toString('utf8'), buffer: buf });
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

function goldenStep(buildShaftStep) {
  return buildShaftStep({
    name: '黄金台阶轴',
    segments: [{ r: 10, z0: 0, z1: 12 }, { r: 7, z0: 12, z1: 30 }],
    bore: { r: 3, z0: 0, z1: 30 },
  });
}

module.exports = { startApp, request, goldenStep };
