'use strict';
/*
 * store.js — 作业持久化（node:sqlite 内置，零第三方依赖）。
 *
 * 背景：PRD §4 原定 MVP 作业存内存 Map（重启即失），持久化留阶段三。
 * 本次 /goal 要求真实持久化、禁内存 mock；按冲突优先级（当前用户指令 > 技术方案/PRD）
 * 提前引入持久化，但用 Node 内置 node:sqlite（v22.5+），不破坏 PRD「零依赖」约束。
 *
 * 落盘后：进程重启仍可 GET /api/export/:id 导出（崩溃恢复）。
 */
const { DatabaseSync } = require('node:sqlite');
const fs = require('fs');
const path = require('path');

function defaultDbPath() {
  // 配置优先 env；缺失时用仓库内 data/ 目录（非静默错值，仅默认落盘位置）
  return process.env.STP2CAD_DB || path.join(__dirname, '..', 'data', 'stp2cad.db');
}

function openStore(dbPath = defaultDbPath()) {
  if (dbPath !== ':memory:') {
    const dir = path.dirname(dbPath);
    fs.mkdirSync(dir, { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE IF NOT EXISTS jobs (
      id         TEXT PRIMARY KEY,
      name       TEXT NOT NULL,
      scale      TEXT,
      meta_json  TEXT,
      svg        TEXT,
      dxf        TEXT,
      geom_json  TEXT,
      vb_json    TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_jobs_created ON jobs(created_at DESC);
  `);

  const stmtInsert = db.prepare(
    `INSERT INTO jobs (id,name,scale,meta_json,svg,dxf,geom_json,vb_json,created_at)
     VALUES (?,?,?,?,?,?,?,?,?)`
  );
  const stmtGet = db.prepare(`SELECT * FROM jobs WHERE id = ?`);
  // 列表分页：不返回大字段(svg/dxf/geom/vb)，避免全量传输
  const stmtList = db.prepare(
    `SELECT id,name,scale,meta_json,created_at FROM jobs
     ORDER BY created_at DESC LIMIT ? OFFSET ?`
  );
  const stmtCount = db.prepare(`SELECT COUNT(*) AS n FROM jobs`);

  function rowToJob(r) {
    if (!r) return null;
    return {
      id: r.id,
      name: r.name,
      scale: r.scale,
      meta: r.meta_json ? JSON.parse(r.meta_json) : null,
      svg: r.svg,
      dxf: r.dxf,
      geom: r.geom_json ? JSON.parse(r.geom_json) : null,
      vb: r.vb_json ? JSON.parse(r.vb_json) : null,
      created_at: r.created_at,
    };
  }

  return {
    put(job) {
      if (!job || !job.id || !job.name) throw new Error('store.put: job.id/name required');
      stmtInsert.run(
        job.id, job.name, job.scale ?? null,
        JSON.stringify(job.meta ?? null), job.svg ?? null, job.dxf ?? null,
        JSON.stringify(job.geom ?? null), JSON.stringify(job.vb ?? null),
        Date.now()
      );
    },
    get(id) {
      if (!id) return null;
      return rowToJob(stmtGet.get(id));
    },
    list(limit, offset) {
      return stmtList.all(limit, offset).map((r) => ({
        id: r.id, name: r.name, scale: r.scale,
        meta: r.meta_json ? JSON.parse(r.meta_json) : null,
        created_at: r.created_at,
      }));
    },
    count() { return stmtCount.get().n; },
    close() { db.close(); },
  };
}

module.exports = { openStore, defaultDbPath };
