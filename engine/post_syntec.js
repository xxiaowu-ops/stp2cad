'use strict';
/*
 * post_syntec.js — post-process neutral TURNING ops to SYNTEC (新代) lathe G-code.
 *
 * Output style: ISO G-code, diametral X programming, G98 feed-per-minute,
 * G97 constant rpm, work offset G54, tool+offset Txxoo. Syntec controllers
 * accept this Fanuc-compatible dialect.
 *
 * Every program carries an explicit SAFETY/verification header. Rapids never
 * enter stock (paths come from the collision-aware planner); each tool change
 * happens at the safe park position.
 */

const f3 = (x) => (Math.round(x * 1000) / 1000).toFixed(3);

function header(meta, opLabel) {
  const L = [];
  L.push('%');
  L.push(`O${meta.onum} (${meta.part} ${opLabel})`);
  L.push('(=============================================)');
  L.push('( SYNTEC LATHE / 新代车床                      )');
  L.push(`( 零件 PART : ${meta.part}                     )`);
  L.push(`( 材料 MATL : ${meta.material}                 )`);
  L.push(`( 棒料 STOCK: D${f3(meta.stockDia)} mm          )`);
  L.push('( 单位 UNIT : mm  (G21)                         )');
  L.push('(---------------------------------------------)');
  L.push('( !! 上机前必须确认 / VERIFY BEFORE RUN !!      )');
  L.push('( 1. 对刀: 各刀号刀补 (T__/几何+磨耗)           )');
  L.push('( 2. 工件零点 G54 (Z0=自由端面, X0=主轴中心)    )');
  L.push('( 3. 棒料伸出长度 / 夹持牢固                    )');
  L.push('( 4. 单节(单段)+空运行 试跑, 确认无干涉再切削   )');
  L.push('( 本程序为保守草案, 不保证绝对无撞刀, 需复核    )');
  L.push('(=============================================)');
  L.push('G21 G40 G99 G18');
  L.push('G98');           // feed per minute
  L.push('G54');
  L.push('M9');
  return L;
}

function post(turn, meta) {
  // one combined file with both setups, each as its own O-number block
  const out = [];
  const blocks = [];
  turn.ops.forEach((op, i) => {
    const onum = String(meta.onumBase + i * 10).padStart(4, '0');
    const lines = header({ ...meta, onum }, op.setup);
    let curF = null;
    let spindleOn = false;

    for (const m of op.moves) {
      switch (m.t) {
        case 'comment':
          lines.push(`(${m.s})`);
          break;
        case 'tool':
          lines.push('');
          lines.push(`(--- TOOL T${m.comp}${m.comp} : ${m.s} ---)`);
          lines.push(`T${m.comp}${m.comp}`);
          lines.push('G0 X' + f3(op.park.x) + ' Z' + f3(op.park.z) + ' (-> 安全换刀点)');
          break;
        case 'spindle':
          if (m.dir === 'stop') { lines.push('M5'); lines.push('M9'); spindleOn = false; }
          else { lines.push(`G97 S${Math.round(m.rpm)} ${m.dir === 'CCW' ? 'M4' : 'M3'}`); if (!spindleOn) { lines.push('M8 (冷却液 ON)'); spindleOn = true; } }
          break;
        case 'rapid':
          lines.push(`G0 X${f3(m.x)} Z${f3(m.z)}`);
          break;
        case 'feed': {
          const fpm = Math.max(1, Math.round(m.f));
          if (fpm !== curF) { curF = fpm; lines.push(`G1 X${f3(m.x)} Z${f3(m.z)} F${fpm}`); }
          else lines.push(`G1 X${f3(m.x)} Z${f3(m.z)}`);
          break;
        }
      }
    }
    lines.push('');
    lines.push('G0 X' + f3(op.park.x) + ' Z' + f3(op.park.z));
    lines.push('M5');
    lines.push('M9');
    lines.push('M30');
    lines.push('%');
    blocks.push(lines.join('\n'));
  });
  return blocks.join('\n\n');
}

module.exports = { post };
