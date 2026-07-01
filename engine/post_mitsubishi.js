'use strict';
/*
 * post_mitsubishi.js — post-process neutral MILLING ops to MITSUBISHI (三菱
 * Meldas / M70-M800) machining-centre G-code with a 4th (A) axis.
 *
 * Output style: ISO G-code, G54 work offset, G43 tool-length comp, G94 feed
 * per minute, G90 absolute. Mitsubishi accepts this Fanuc-compatible dialect.
 *
 * Machine axes (horizontal 4th-axis indexer assumed):
 *   X = along the part axis,  Y = lateral (0 = centred),
 *   Z = vertical depth,       A = rotary about the part axis.
 */

const f3 = (x) => (Math.round(x * 1000) / 1000).toFixed(3);

function header(meta, opLabel) {
  const L = [];
  L.push('%');
  L.push(`O${meta.onum} (${meta.part} ${opLabel})`);
  L.push('(=============================================)');
  L.push('( MITSUBISHI MILL / 三菱加工中心 (4-AXIS)       )');
  L.push(`( 零件 PART : ${meta.part}                     )`);
  L.push(`( 材料 MATL : ${meta.material}                 )`);
  L.push('( 单位 UNIT : mm  (G21)                         )');
  L.push('(---------------------------------------------)');
  L.push('( 装夹: 四轴分度头沿主轴夹持; A 轴分度铣六方     )');
  L.push('( !! 上机前必须确认 / VERIFY BEFORE RUN !!      )');
  L.push('( 1. 刀长 H 补 / 刀径 D 补                       )');
  L.push('( 2. G54: X0=工件端面(零件 z0 端), Y0/Z0=回转中心)');
  L.push('( 3. A 轴回零, 分度头夹紧                        )');
  L.push('( 4. 单段+空运行 试跑, 确认无干涉再切削          )');
  L.push('( 保守草案, 不保证绝对无撞刀, 需复核            )');
  L.push('(=============================================)');
  L.push('G21 G17 G40 G49 G80 G90');
  L.push('G94');
  L.push('G54');
  return L;
}

function post(mill, meta) {
  const blocks = [];
  mill.ops.forEach((op, i) => {
    const onum = String(meta.onumBase + i * 10).padStart(4, '0');
    const lines = header({ ...meta, onum }, op.setup);
    let curF = null;
    for (const m of op.moves) {
      switch (m.t) {
        case 'comment':
          lines.push(`(${m.s})`);
          break;
        case 'tool':
          lines.push('');
          lines.push(`(--- TOOL T${String(m.id).padStart(2, '0')} : ${m.s} ---)`);
          lines.push(`T${String(m.id).padStart(2, '0')} M6`);
          lines.push(`G43 H${String(m.id).padStart(2, '0')} Z50.0 (刀长补 + 抬刀)`);
          break;
        case 'spindle':
          if (m.dir === 'stop') { lines.push('M5'); lines.push('M9'); }
          else { lines.push(`S${Math.round(m.rpm)} ${m.dir === 'CCW' ? 'M4' : 'M3'}`); lines.push('M8 (冷却液 ON)'); }
          break;
        case 'rapidA':
          lines.push(`G0 A${f3(m.a)}`);
          break;
        case 'rapid3':
          lines.push(`G0 X${f3(m.x)} Y${f3(m.y)} Z${f3(m.z)}`);
          break;
        case 'feed3': {
          const fpm = Math.max(1, Math.round(m.f));
          if (fpm !== curF) { curF = fpm; lines.push(`G1 X${f3(m.x)} Y${f3(m.y)} Z${f3(m.z)} F${fpm}`); }
          else lines.push(`G1 X${f3(m.x)} Y${f3(m.y)} Z${f3(m.z)}`);
          break;
        }
      }
    }
    lines.push('');
    lines.push('G0 Z50.0');
    lines.push('G0 A0.0');
    lines.push('M5');
    lines.push('M9');
    lines.push('M30');
    lines.push('%');
    blocks.push(lines.join('\n'));
  });
  return blocks.join('\n\n');
}

module.exports = { post };
