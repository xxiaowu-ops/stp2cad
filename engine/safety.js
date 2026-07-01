'use strict';
/*
 * safety.js — verifies a CONCRETE collision invariant on the neutral op-list:
 *
 *   TURNING : every rapid (G0) move stays clear of the raw-stock envelope —
 *             i.e. at each point it is axially clear of the face (Z >= +clr),
 *             OR radially outside the stock OD (X >= stockDia),
 *             OR on-centre inside an already-drilled bore (X <= bore dia).
 *             Cutting engagement happens only on feed (G1) moves.
 *
 *   MILLING : every rapid stays above the stock corner radius (Z safe) or is
 *             axially clear of the prism band; plunges (Z-down feeds) occur in
 *             air (axially off the band), never straight into solid stock.
 *
 * This is a rapid-collision invariant check, NOT a full kinematic machine
 * simulation. It catches the classic "G0 through material" mistake. Real
 * verification still requires dry-run / single-block / machine simulation.
 */

const EPS = 1e-6;

function checkTurning(op, profile, stockDia) {
  const issues = [];
  const clr = op.clr != null ? op.clr : 2.0;
  const bore = profile.bore && profile.bore.dia ? profile.bore.dia + 0.5 : 0;
  const L = profile.L || 60;
  // remaining-material diameter as a function of z, binned. Turning to dia D over a
  // z-range leaves a cylinder of dia D, so remaining(z) = min(stock, all cuts at z).
  const BIN = 0.25, ZMIN = -(L + 5), NB = Math.ceil((clr + 5 - ZMIN) / BIN);
  const remain = new Array(NB).fill(stockDia);
  const idx = (z) => Math.max(0, Math.min(NB - 1, Math.round((z - ZMIN) / BIN)));
  const remAt = (z) => remain[idx(z)];

  let cur = { x: op.park ? op.park.x : stockDia + 20, z: op.park ? op.park.z : clr + 10 };
  let drilled = false;

  const safePt = (x, z) =>
    z >= -EPS ? true :                              // at/beyond the free face plane (no material)
    x >= remAt(z) - 1e-3 ? true :                   // radially outside remaining material
    (bore && x <= bore + EPS && drilled) ? true     // on-centre inside an existing bore
    : false;

  for (const m of op.moves) {
    if (m.t === 'rapid') {
      const N = 24;
      let bad = null;
      for (let i = 0; i <= N; i++) {
        const x = cur.x + (m.x - cur.x) * i / N;
        const z = cur.z + (m.z - cur.z) * i / N;
        if (!safePt(x, z)) { bad = { x, z }; break; }
      }
      if (bad) issues.push(`OP ${op.setup}: 快速移动(G0) 经过实体 @X${bad.x.toFixed(2)} Z${bad.z.toFixed(2)}`);
      cur = { x: m.x, z: m.z };
    } else if (m.t === 'feed') {
      if (m.drill) { drilled = true; }
      else if (Math.abs(m.z - cur.z) > 1e-3 && Math.abs(m.x - cur.x) < 0.05) {
        // OD turning cut at ~constant diameter -> reduce remaining over the swept z
        const D = m.x, za = Math.min(m.z, cur.z), zb = Math.max(m.z, cur.z);
        for (let z = za; z <= zb + EPS; z += BIN) { const k = idx(z); if (D < remain[k]) remain[k] = D; }
      }
      cur = { x: m.x, z: m.z };
    }
  }
  return issues;
}

function checkMilling(op, profile) {
  const issues = [];
  const b = op.band;
  if (!b) return issues;
  const zSafe = b.Rcorner + 1.0; // anything at/above this Z is clear of the round stock
  let cur = null;
  for (const m of op.moves) {
    if (m.t === 'rapid3') {
      if (cur) {
        const N = 16;
        for (let i = 0; i <= N; i++) {
          const x = cur.x + (m.x - cur.x) * i / N;
          const z = cur.z + (m.z - cur.z) * i / N;
          const axiallyClear = x < b.z0 - EPS || x > b.z1 + EPS;
          if (!(z >= zSafe - EPS || axiallyClear)) {
            issues.push(`OP ${op.setup}: 快速移动(G0) 可能进入毛坯 @X${x.toFixed(2)} Z${z.toFixed(2)}`);
            break;
          }
        }
      }
      cur = { x: m.x, y: m.y, z: m.z };
    } else if (m.t === 'feed3') {
      // a downward (plunge) feed must start axially clear of the band (in air)
      if (cur && m.z < cur.z - EPS) {
        const axiallyClear = cur.x < b.z0 - EPS || cur.x > b.z1 + EPS;
        if (!axiallyClear && m.z < b.flatDist - EPS) {
          issues.push(`OP ${op.setup}: 下刀(Z-) 非空切进入实体 @X${cur.x.toFixed(2)}`);
        }
      }
      cur = { x: m.x, y: m.y, z: m.z };
    } else if (m.t === 'rapidA') {
      // rotation: require tool to be clear (we only know Z); if below safe, flag
      if (cur && cur.z < zSafe - EPS && !(cur.x < b.z0 - EPS || cur.x > b.z1 + EPS)) {
        issues.push(`OP ${op.setup}: A 轴分度时刀具未抬到安全高度`);
      }
    }
  }
  return issues;
}

function checkMillTurnHex(hex, profile) {
  const issues = [];
  const L = profile.L;
  const localDia = (pz) => { let d = 0; for (const s of profile.segments) { if (pz >= s.z0 - 1e-6 && pz <= s.z1 + 1e-6) d = Math.max(d, s.dia); } return d; };
  for (const su of hex.setups) {
    const toPart = su.fromZ0End ? (Z) => -Z : (Z) => Z + L;
    for (const h of su.hex) {
      let cur = null;
      for (const m of h.moves) {
        if (m.t === 'mrapid') {
          // rapid safe if radially clear (X >= local material dia) or off the part
          const pz = toPart(m.z); const ld = (pz < -0.5 || pz > L + 0.5) ? 0 : localDia(pz);
          if (!(m.x >= ld - 1e-3 || ld === 0)) issues.push(`${su.label} 铣六方: 快速移动 X 可能切入实体 @X${m.x.toFixed(2)} Z${m.z.toFixed(2)}`);
          cur = m;
        } else if (m.t === 'mfeed') {
          // radial in-feed (X down at const Z) must occur in air: local part dia <= target X
          if (cur && Math.abs(m.z - cur.z) < 1e-3 && m.x < cur.x - 1e-3) {
            const pz = toPart(m.z); const ld = (pz < -0.5 || pz > L + 0.5) ? 0 : localDia(pz);
            if (ld > m.x + 1e-3) issues.push(`${su.label} 铣六方: 径向下刀非空切 @X${m.x.toFixed(2)} Z${m.z.toFixed(2)} (该处料 ⌀${ld})`);
          }
          cur = m;
        }
      }
    }
  }
  return issues;
}

function checkAll(turn, mill, profile, stockDia, hex) {
  const turning = [];
  for (const op of (turn ? turn.ops : [])) turning.push(...checkTurning(op, profile, stockDia));
  const milling = [];
  for (const op of (mill ? mill.ops : [])) milling.push(...checkMilling(op, profile));
  if (hex) milling.push(...checkMillTurnHex(hex, profile));
  return {
    pass: turning.length === 0 && milling.length === 0,
    turning, milling,
    summary: turning.length === 0 && milling.length === 0
      ? '快速移动碰撞不变量检查通过 (G0 未穿过毛坯; 车削/铣削下刀均为空切)。仍需上机空跑/单段复核。'
      : '检测到潜在干涉, 请复核下列项目。',
  };
}

module.exports = { checkTurning, checkMilling, checkMillTurnHex, checkAll };
