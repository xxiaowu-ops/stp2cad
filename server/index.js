// STP -> 2D CAD drawing service. Pure Node built-ins (no external deps).
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { parseStep } = require('../engine/stepParser');
const { renderSVG } = require('../engine/drawing');
const { toDXF } = require('../engine/dxf');
const { buildZip } = require('./zip');
const cam = require('../engine/cam');
const { buildProcessPlan } = require('../engine/process');
const postSyntec = require('../engine/post_syntec');
const postSyntecMT = require('../engine/post_syntec_millturn');
const postMitsubishi = require('../engine/post_mitsubishi');
const safety = require('../engine/safety');
const { openStore } = require('./store');
const { traceId, log, createRateLimiter, readBody, clientIp } = require('./util');

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, '..', 'public');
const MAX_FILES = 20;
const MAX_BYTES = 40 * 1024 * 1024;       // 40MB total request cap
const RENDER_WINDOW_MS = +(process.env.RENDER_WINDOW_MS || 60_000);
const RENDER_MAX = +(process.env.RENDER_MAX || 30); // 每 IP 每窗口最多渲染请求数
const JOBS_PAGE_MAX = 100;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

function send(res, code, body, headers = {}) {
  res.writeHead(code, headers);
  res.end(body);
}
function sendJSON(res, code, obj) {
  send(res, code, JSON.stringify(obj), { 'Content-Type': 'application/json; charset=utf-8' });
}

function safeName(n) {
  return String(n || 'part').replace(/[^\w.\-一-鿿]+/g, '_').replace(/\.(stp|step)$/i, '');
}

function renderOne(name, content) {
  const geom = parseStep(content);
  const r = renderSVG(geom, { title: geom.productName || safeName(name) });
  const dxf = toDXF(geom);
  const meta = {
    unit: geom.unit,
    bbox: geom.bbox.size.map((x) => +x.toFixed(3)),
    edges: geom.edges.length,
    faces: geom.faces.length,
    cylinders: (r.vb.cyls || []).length,
    scale: r.scale,
  };
  return { svg: r.svg, dxf, scale: r.scale, meta, geom, vb: r.vb };
}

// ---------------- factory (testable) ----------------
function createApp(store, opts = {}) {
  if (!store) throw new Error('createApp: store is required'); // 配置缺失即抛，不静默兜底
  const maxBytes = opts.maxBytes ?? MAX_BYTES;
  const renderMax = opts.renderMax ?? RENDER_MAX;
  const renderWindowMs = opts.renderWindowMs ?? RENDER_WINDOW_MS;
  const renderLimiter = createRateLimiter({ windowMs: renderWindowMs, max: renderMax });
  const sweep = setInterval(() => renderLimiter.sweep(), renderWindowMs);
  if (sweep.unref) sweep.unref();

  function handleRender(req, res, body, ctx) {
    let data;
    try { data = JSON.parse(body); } catch (e) { return sendJSON(res, 400, { error: 'invalid JSON' }); }
    const files = Array.isArray(data.files) ? data.files : [];
    if (!files.length) return sendJSON(res, 400, { error: '没有文件 / no files' });
    if (files.length > MAX_FILES) return sendJSON(res, 400, { error: `最多 ${MAX_FILES} 个文件 / max ${MAX_FILES} files` });

    const jobs = [];
    for (const f of files) {
      const name = safeName(f && f.name);
      try {
        if (!f || !f.content || typeof f.content !== 'string') throw new Error('空内容 / empty content');
        const out = renderOne(f.name, f.content);
        const id = crypto.randomBytes(8).toString('hex');
        store.put({ id, name, svg: out.svg, dxf: out.dxf, scale: out.scale, meta: out.meta, geom: out.geom, vb: out.vb });
        jobs.push({ id, name, ok: true, scale: out.scale, meta: out.meta, svg: out.svg });
      } catch (err) {
        // 单文件失败隔离：记录但不 crash、不影响其他文件
        log('warn', { traceId: ctx.traceId, msg: 'render_file_failed', file: name, err: String(err && err.message || err) });
        jobs.push({ name, ok: false, error: String(err && err.message || err) });
      }
    }
    sendJSON(res, 200, { jobs });
  }

  function handleJobs(req, res, url) {
    let limit = parseInt(url.searchParams.get('limit'), 10);
    let offset = parseInt(url.searchParams.get('offset'), 10);
    if (!Number.isFinite(limit) || limit <= 0) limit = 20;
    if (limit > JOBS_PAGE_MAX) limit = JOBS_PAGE_MAX;      // 强制分页上限，禁全量
    if (!Number.isFinite(offset) || offset < 0) offset = 0;
    const items = store.list(limit, offset);
    sendJSON(res, 200, { total: store.count(), limit, offset, jobs: items });
  }

  function handleExport(req, res, url) {
    const id = url.pathname.split('/').pop();
    const fmt = (url.searchParams.get('format') || 'svg').toLowerCase();
    const job = store.get(id);
    if (!job) return sendJSON(res, 404, { error: 'not found (请重新生成 / re-generate)' });
    if (fmt === 'svg') {
      return send(res, 200, job.svg, {
        'Content-Type': 'image/svg+xml',
        'Content-Disposition': `attachment; filename="${encodeURIComponent(job.name)}.svg"`,
      });
    }
    if (fmt === 'dxf') {
      return send(res, 200, job.dxf, {
        'Content-Type': 'application/dxf',
        'Content-Disposition': `attachment; filename="${encodeURIComponent(job.name)}.dxf"`,
      });
    }
    return sendJSON(res, 400, { error: 'format must be svg|dxf (png/pdf 由前端导出)' });
  }

  function handleExportAll(req, res, url) {
    const fmt = (url.searchParams.get('format') || 'svg').toLowerCase();
    const ids = (url.searchParams.get('ids') || '').split(',').filter(Boolean);
    const list = ids.map((id) => store.get(id)).filter(Boolean);
    if (!list.length) return sendJSON(res, 404, { error: 'no jobs' });
    const ext = fmt === 'dxf' ? 'dxf' : 'svg';
    const seen = {};
    const entries = list.map((j) => {
      let nm = j.name; if (seen[nm]) nm = `${nm}_${seen[nm]++}`; else seen[nm] = 1;
      return { name: `${nm}.${ext}`, data: ext === 'dxf' ? j.dxf : j.svg };
    });
    const zip = buildZip(entries);
    send(res, 200, zip, {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="drawings_${ext}.zip"`,
    });
  }

  // ---------------- CAM / process (非 MVP，保留可用) ----------------
  function camOpts(job, url) {
    const q = url.searchParams;
    const profile = cam.deriveProfile(job.vb);
    const material = q.get('material') || 's45c';
    const stockDia = +(q.get('stock') || 0) || Math.ceil(profile.maxOD + 2.4);
    const clearance = +(q.get('clearance') || 0) || 2.0;
    return { profile, material, stockDia, clearance };
  }
  function buildCam(job, url) {
    const { profile, material, stockDia, clearance } = camOpts(job, url);
    const turn = cam.planTurning(profile, { material, stockDia, clearance, doc: 1.0, finishAllow: 0.3, maxRpm: 3000 });
    const mill = cam.planMilling(profile, { material, clearance, millTool: 6, maxRpm: 6000 });
    const hex = cam.planMillTurnHex(profile, turn, { material, clearance, millTool: 6, maxRpm: 6000 });
    const matName = (cam.MATERIALS[material] || cam.MATERIALS.s45c).name;
    const lathe = postSyntec.post(turn, { part: job.name, material: matName, stockDia, onumBase: 10 });
    const millCode = postMitsubishi.post(mill, { part: job.name, material: matName, onumBase: 1010 });
    const millturn = postSyntecMT.post(turn, hex, { part: job.name, material: matName, stockDia, onumBase: 10 });
    return { profile, material, matName, stockDia, clearance, turn, mill, hex, lathe, millCode, millturn };
  }
  function camCode(c, machine) {
    if (machine === 'mill') return { gcode: c.millCode, ops: c.mill.ops, safety: safety.checkAll(null, c.mill, c.profile, c.stockDia) };
    if (machine === 'lathe') return { gcode: c.lathe, ops: c.turn.ops, safety: safety.checkAll(c.turn, null, c.profile, c.stockDia) };
    return { gcode: c.millturn, ops: c.turn.ops, safety: safety.checkAll(c.turn, null, c.profile, c.stockDia, c.hex) };
  }
  function handleProcess(req, res, url) {
    const id = url.pathname.split('/').pop();
    const job = store.get(id);
    if (!job) return sendJSON(res, 404, { error: 'not found (请重新生成)' });
    const { profile, material, stockDia } = camOpts(job, url);
    const plan = buildProcessPlan(job.geom, job.vb, profile, { material, stockDia, partName: job.name });
    sendJSON(res, 200, { ok: true, plan, profile });
  }
  function handleCam(req, res, url) {
    const id = url.pathname.split('/').pop();
    const job = store.get(id);
    if (!job) return sendJSON(res, 404, { error: 'not found (请重新生成)' });
    const machine = (url.searchParams.get('machine') || 'millturn').toLowerCase();
    const c = buildCam(job, url);
    const r = camCode(c, machine);
    sendJSON(res, 200, {
      ok: true, machine, material: c.material, materialName: c.matName,
      stockDia: c.stockDia, clearance: c.clearance, split: c.turn.split,
      safety: r.safety, profile: c.profile, gcode: r.gcode, ops: r.ops,
    });
  }
  function handleGcode(req, res, url) {
    const id = url.pathname.split('/').pop();
    const job = store.get(id);
    if (!job) return sendJSON(res, 404, { error: 'not found' });
    const machine = (url.searchParams.get('machine') || 'millturn').toLowerCase();
    const c = buildCam(job, url);
    const code = camCode(c, machine).gcode;
    const tag = machine === 'mill' ? '三菱铣' : machine === 'lathe' ? '新代车' : '新代车铣复合';
    send(res, 200, code, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Disposition': `attachment; filename="${encodeURIComponent(job.name + '_' + tag)}.nc"`,
    });
  }

  function serveStatic(req, res, url) {
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    const fp = path.join(PUBLIC, path.normalize(p).replace(/^(\.\.[/\\])+/, ''));
    if (!fp.startsWith(PUBLIC)) return send(res, 403, 'forbidden');
    fs.readFile(fp, (err, buf) => {
      if (err) return send(res, 404, 'Not found');
      send(res, 200, buf, { 'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream' });
    });
  }

  const server = http.createServer((req, res) => {
    const ctx = { traceId: traceId(), t0: Date.now() };
    res.setHeader('X-Trace-Id', ctx.traceId);
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    // 每请求结构化访问日志
    res.on('finish', () => {
      log('info', {
        traceId: ctx.traceId, method: req.method, path: url.pathname,
        status: res.statusCode, ms: Date.now() - ctx.t0, ip: clientIp(req),
      });
    });

    try {
      if (req.method === 'POST' && url.pathname === '/api/render') {
        // 用户入口限流：超阈值 429
        const rl = renderLimiter.check(clientIp(req));
        if (!rl.ok) {
          res.setHeader('Retry-After', String(rl.retryAfter));
          return sendJSON(res, 429, { error: `请求过于频繁 / rate limited, retry after ${rl.retryAfter}s` });
        }
        readBody(req, maxBytes).then(
          (body) => { try { handleRender(req, res, body, ctx); } catch (e) { fail(res, ctx, e); } },
          (err) => {
            if (err && err.code === 'PAYLOAD_TOO_LARGE') {
              // Connection: close —— 客户端可能仍在上传，发完 413 后关闭连接
              return send(res, 413, JSON.stringify({ error: `请求过大 / payload too large (> ${maxBytes} bytes)` }),
                { 'Content-Type': 'application/json; charset=utf-8', 'Connection': 'close' });
            }
            fail(res, ctx, err);
          }
        );
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/jobs') return handleJobs(req, res, url);
      if (req.method === 'GET' && url.pathname.startsWith('/api/export-all')) return handleExportAll(req, res, url);
      if (req.method === 'GET' && url.pathname.startsWith('/api/export/')) return handleExport(req, res, url);
      if (req.method === 'GET' && url.pathname.startsWith('/api/process/')) return handleProcess(req, res, url);
      if (req.method === 'GET' && url.pathname.startsWith('/api/cam/')) return handleCam(req, res, url);
      if (req.method === 'GET' && url.pathname.startsWith('/api/gcode/')) return handleGcode(req, res, url);
      if (req.method === 'GET' && url.pathname === '/api/health') return sendJSON(res, 200, { ok: true, jobs: store.count() });
      if (req.method === 'GET') return serveStatic(req, res, url);
      send(res, 405, 'method not allowed');
    } catch (e) {
      fail(res, ctx, e);
    }
  });

  function fail(res, ctx, e) {
    log('error', { traceId: ctx.traceId, msg: 'request_failed', err: String(e && e.stack || e) });
    if (!res.headersSent) sendJSON(res, 500, { error: 'internal error', traceId: ctx.traceId });
  }

  return server;
}

module.exports = { createApp, renderOne, safeName };

// ---------------- entrypoint ----------------
if (require.main === module) {
  const store = openStore();
  const server = createApp(store);
  server.listen(PORT, () => {
    log('info', { level: 'info', msg: 'server_start', url: `http://localhost:${PORT}` });
    console.log(`STP→2D CAD server running at http://localhost:${PORT}`);
  });
  process.on('SIGINT', () => { store.close(); process.exit(0); });
  process.on('SIGTERM', () => { store.close(); process.exit(0); });
}
