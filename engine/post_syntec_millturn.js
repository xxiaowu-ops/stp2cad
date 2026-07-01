'use strict';
/*
 * post_syntec_millturn.js — SYNTEC (新代) 车铣复合 post: ONE program per setup that
 * does the TURNING then the hex milling with C-axis index + AXIAL live tool.
 *
 * X is DIAMETRAL throughout (same as the turning side) to avoid a mid-program
 * radius/diameter mode switch. Machine-specific items (live-tool spindle M-code &
 * S address, C-axis / milling-mode enable, driven-tool offset, plane) are emitted
 * as clearly-marked CONFIRM placeholders — they differ per machine builder.
 */

const f3 = (x) => (Math.round(x * 1000) / 1000).toFixed(3);

function header(meta, opLabel) {
  return [
    '%',
    `O${meta.onum} (${meta.part} ${opLabel})`,
    '(=============================================)',
    '( SYNTEC 车铣复合 MILL-TURN (C 轴 + 轴向动力刀)  )',
    `( 零件 PART : ${meta.part}                     )`,
    `( 材料 MATL : ${meta.material}                 )`,
    `( 棒料 STOCK: D${f3(meta.stockDia)} mm          )`,
    '( X 全程为直径值 DIAMETRAL; 单位 mm (G21)        )',
    '(---------------------------------------------)',
    '( !! 机台专属代码需按手册确认 / CONFIRM !!       )',
    '( · 动力刀正反转 M 代码 + 转速 S 地址            )',
    '( · C 轴/铣削模式 启用 与 退出 代码              )',
    '( · 动力刀刀号/刀补 (示例 T0303)                )',
    '( · 铣削 X 为直径或半径模式 (本程序按直径)       )',
    '( · 对刀/工件零点 G54 / 毛坯 / 夹持             )',
    '( · 空运行 + 单段 试跑确认无干涉再切削           )',
    '( 保守草案, 不保证绝对无撞刀, 需复核            )',
    '(=============================================)',
    'G21 G40 G18 G98 G54 M9',
  ];
}

function emitTurning(op, lines) {
  let curF = null, spindleOn = false;
  for (const m of op.moves) {
    switch (m.t) {
      case 'comment': lines.push(`(${m.s})`); break;
      case 'tool':
        lines.push(''); lines.push(`(--- 车刀 TOOL T${m.comp}${m.comp} : ${m.s} ---)`);
        lines.push(`T${m.comp}${m.comp}`);
        lines.push(`G0 X${f3(op.park.x)} Z${f3(op.park.z)} (-> 安全换刀点)`);
        break;
      case 'spindle':
        if (m.dir === 'stop') { lines.push('M5'); lines.push('M9'); spindleOn = false; }
        else { lines.push(`G97 S${Math.round(m.rpm)} ${m.dir === 'CCW' ? 'M4' : 'M3'}`); if (!spindleOn) { lines.push('M8'); spindleOn = true; } }
        break;
      case 'rapid': lines.push(`G0 X${f3(m.x)} Z${f3(m.z)}`); break;
      case 'feed': {
        const fpm = Math.max(1, Math.round(m.f));
        if (fpm !== curF) { curF = fpm; lines.push(`G1 X${f3(m.x)} Z${f3(m.z)} F${fpm}`); }
        else lines.push(`G1 X${f3(m.x)} Z${f3(m.z)}`);
        break;
      }
    }
  }
}

function emitMilling(hexList, park, lines) {
  if (!hexList.length) return;
  lines.push('');
  lines.push('( =========== 铣六方 / C 轴 + 轴向动力刀 =========== )');
  lines.push('M5  (车主轴停)');
  lines.push('M??? (启用 C 轴 / 铣削模式 — 依机台手册)        <CONFIRM>');
  lines.push('G28 H0.  (C 轴回零 — 视机台/可改 G0 C0)');
  let curF = null;
  for (const hx of hexList) {
    for (const m of hx.moves) {
      switch (m.t) {
        case 'comment': lines.push(`(${m.s})`); break;
        case 'mtool':
          lines.push(`(--- 动力刀 TOOL T${m.comp}${m.comp} : ${m.s} ---)`);
          lines.push(`T${m.comp}${m.comp}`);
          lines.push(`G0 X${f3(park.x)} Z${f3(park.z)} (-> 安全点)`);
          break;
        case 'mspindle':
          if (m.dir === 'stop') lines.push('M??? (动力刀停 — 依机台手册)        <CONFIRM>');
          else lines.push(`M??? S${Math.round(m.rpm)} (动力刀正转+转速 — 依机台手册)  <CONFIRM>`);
          break;
        case 'mrapid': lines.push(`G0 X${f3(m.x)} Z${f3(m.z)} C${f3(m.c)}`); curF = null; break;
        case 'mfeed': {
          const fpm = Math.max(1, Math.round(m.f));
          if (fpm !== curF) { curF = fpm; lines.push(`G1 X${f3(m.x)} Z${f3(m.z)} C${f3(m.c)} F${fpm}`); }
          else lines.push(`G1 X${f3(m.x)} Z${f3(m.z)} C${f3(m.c)}`);
          break;
        }
      }
    }
  }
  lines.push('M??? (退出铣削/C 轴模式 — 依机台手册)           <CONFIRM>');
}

function post(turn, hex, meta) {
  const blocks = [];
  turn.ops.forEach((op, i) => {
    const onum = String(meta.onumBase + i * 10).padStart(4, '0');
    const lines = header({ ...meta, onum }, op.setup);
    lines.push(`(setup ${op.setup}: 夹持已加工端 / 自由端面 = Z0)`);
    emitTurning(op, lines);
    const hexList = (hex.setups[i] && hex.setups[i].hex) || [];
    emitMilling(hexList, op.park, lines);
    lines.push('');
    lines.push(`G0 X${f3(op.park.x)} Z${f3(op.park.z)}`);
    lines.push('M5'); lines.push('M9'); lines.push('M30'); lines.push('%');
    blocks.push(lines.join('\n'));
  });
  return blocks.join('\n\n');
}

module.exports = { post };
