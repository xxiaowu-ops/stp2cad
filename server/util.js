'use strict';
/*
 * util.js — 服务端通用工具：结构化日志 + traceId + 限流 + 请求体读取。
 * 对齐 /goal 工程健壮性红线：结构化日志(时间/级别/traceId)、用户入口限流、请求体上限。
 */
const crypto = require('crypto');

function traceId() {
  return crypto.randomBytes(6).toString('hex');
}

// 结构化 JSON 日志（非裸 console.error）：出事可按 traceId 10 分钟定位。
function log(level, fields) {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, ...fields });
  if (level === 'error') process.stderr.write(line + '\n');
  else process.stdout.write(line + '\n');
}

// 滑动窗口限流（进程内，单实例 MVP 适用）。用户入口(如 /api/render)必设防。
function createRateLimiter({ windowMs = 60_000, max = 30 } = {}) {
  const hits = new Map(); // key -> number[] (timestamps)
  return {
    check(key) {
      const now = Date.now();
      const arr = (hits.get(key) || []).filter((t) => now - t < windowMs);
      if (arr.length >= max) {
        const retryAfter = Math.ceil((windowMs - (now - arr[0])) / 1000);
        hits.set(key, arr);
        return { ok: false, retryAfter, remaining: 0 };
      }
      arr.push(now);
      hits.set(key, arr);
      return { ok: true, retryAfter: 0, remaining: max - arr.length };
    },
    // 定期清理空闲 key，防内存无界增长
    sweep() {
      const now = Date.now();
      for (const [k, arr] of hits) {
        const live = arr.filter((t) => now - t < windowMs);
        if (live.length) hits.set(k, live); else hits.delete(k);
      }
    },
    _size() { return hits.size; },
  };
}

// 读取请求体，超过 maxBytes 立即以 PAYLOAD_TOO_LARGE 拒绝并中止连接。
function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    let body = '';
    let size = 0;
    let done = false;
    req.on('data', (c) => {
      if (done) return; // 已判超量：忽略后续分片，不再累积（不强制 destroy，避免 RST 抢在 413 响应前）
      size += c.length;
      if (size > maxBytes) {
        done = true;
        const err = new Error(`payload too large (> ${maxBytes} bytes)`);
        err.code = 'PAYLOAD_TOO_LARGE';
        reject(err);
        return;
      }
      body += c;
    });
    req.on('end', () => { if (!done) { done = true; resolve(body); } });
    req.on('error', (e) => { if (!done) { done = true; reject(e); } });
  });
}

function clientIp(req) {
  const xf = req.headers['x-forwarded-for'];
  if (xf) return String(xf).split(',')[0].trim();
  return req.socket && req.socket.remoteAddress || 'unknown';
}

module.exports = { traceId, log, createRateLimiter, readBody, clientIp };
