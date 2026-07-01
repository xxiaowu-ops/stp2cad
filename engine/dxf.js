// Minimal AutoCAD R12 DXF writer for the generated three-view drawing.
// Emits real 1:1 (mm) geometry on layered LINE/ARC/TEXT entities so the file
// opens directly in any CAD/CAM package for machining.
const { buildViews, autoDimension } = require('./drawing');

function g(code, val) { return code + '\n' + val + '\n'; }

function layerTable() {
  // name, color, linetype
  const layers = [
    ['OUTLINE', 7, 'CONTINUOUS'],
    ['HIDDEN', 8, 'DASHED'],
    ['CENTER', 1, 'CENTER'],
    ['DIM', 5, 'CONTINUOUS'],
    ['TEXT', 3, 'CONTINUOUS'],
  ];
  let s = g(0, 'TABLE') + g(2, 'LAYER') + g(70, layers.length);
  for (const [name, color, lt] of layers) {
    s += g(0, 'LAYER') + g(2, name) + g(70, 0) + g(62, color) + g(6, lt);
  }
  s += g(0, 'ENDTAB');
  return s;
}

function ltypeTable() {
  let s = g(0, 'TABLE') + g(2, 'LTYPE') + g(70, 3);
  // CONTINUOUS
  s += g(0, 'LTYPE') + g(2, 'CONTINUOUS') + g(70, 0) + g(3, 'Solid line') + g(72, 65) + g(73, 0) + g(40, 0);
  // DASHED  (pattern: dash 1.2, gap -0.6)
  s += g(0, 'LTYPE') + g(2, 'DASHED') + g(70, 0) + g(3, '__ __ __') + g(72, 65) + g(73, 2) + g(40, 1.8) + g(49, 1.2) + g(49, -0.6);
  // CENTER (long dash, dot)
  s += g(0, 'LTYPE') + g(2, 'CENTER') + g(70, 0) + g(3, '____ _ ____') + g(72, 65) + g(73, 4) + g(40, 3.6) + g(49, 2.4) + g(49, -0.6) + g(49, 0.3) + g(49, -0.6);
  s += g(0, 'ENDTAB');
  return s;
}

function line(x1, y1, x2, y2, layer) {
  return g(0, 'LINE') + g(8, layer) +
    g(10, x1.toFixed(4)) + g(20, y1.toFixed(4)) + g(30, 0) +
    g(11, x2.toFixed(4)) + g(21, y2.toFixed(4)) + g(31, 0);
}
function text(x, y, h, str, layer, align) {
  let s = g(0, 'TEXT') + g(8, layer) + g(10, x.toFixed(4)) + g(20, y.toFixed(4)) + g(30, 0) + g(40, h.toFixed(3)) + g(1, str);
  if (align === 'center') s += g(72, 1) + g(11, x.toFixed(4)) + g(21, y.toFixed(4)) + g(31, 0);
  return s;
}

function toDXF(geom, opts = {}) {
  const vb = buildViews(geom);
  const dims = autoDimension(geom, vb);
  const { L, W, H } = vb;
  const gap = Math.max(L, W, H) * 0.55 + 14;

  // layout offsets (mm, DXF Y up). first-angle: front TL, left to right, top below.
  const off = {
    front: [0, 0],
    left: [L + gap, 0],
    top: [0, -(W + gap)],
  };
  const ents = [];

  // ---- geometry: all three views ----
  for (const view of ['front', 'left', 'top']) {
    const [ox, oy] = off[view];
    for (const poly of vb.views[view].polys) {
      const layer = poly.hidden ? 'HIDDEN' : 'OUTLINE';
      const p = poly.pts;
      for (let i = 0; i < p.length - 1; i++) {
        ents.push(line(ox + p[i][0], oy + p[i][1], ox + p[i + 1][0], oy + p[i + 1][1], layer));
      }
    }
    // centre line through the axis (horizontal through mid-height for front/top, cross for left)
    if (view === 'front') ents.push(line(ox - 3, oy + H / 2, ox + L + 3, oy + H / 2, 'CENTER'));
    if (view === 'top') ents.push(line(ox - 3, oy + W / 2, ox + L + 3, oy + W / 2, 'CENTER'));
    if (view === 'left') {
      ents.push(line(ox - 3, oy + H / 2, ox + W + 3, oy + H / 2, 'CENTER'));
      ents.push(line(ox + W / 2, oy - 3, ox + W / 2, oy + H + 3, 'CENTER'));
    }
  }

  // ---- dimensions as DIM lines + TEXT (front view) ----
  const th = Math.max(L, W, H) * 0.035 + 0.6; // text height in mm
  const [fx, fy] = off.front;
  // chain + overall (below front)
  for (const d of dims.front) {
    if (d.kind === 'lin-h') {
      const yoff = d.level === 2 ? -8 : -4.5;
      const y = fy + yoff;
      ents.push(line(fx + d.a, fy - 0.5, fx + d.a, y - 1, 'DIM'));
      ents.push(line(fx + d.b, fy - 0.5, fx + d.b, y - 1, 'DIM'));
      ents.push(line(fx + d.a, y, fx + d.b, y, 'DIM'));
      ents.push(text((fx + d.a + fx + d.b) / 2, y + 0.4, th, d.text, 'TEXT', 'center'));
    } else if (d.kind === 'dia-leader' || d.kind === 'flat-leader') {
      const x = fx + d.u, yt = fy + H + 3 + d.slot * (th + 1.5);
      ents.push(line(x, fy + H, x, yt, 'DIM'));
      ents.push(text(x + 0.6, yt, th, d.text, 'TEXT'));
    }
  }
  // left view overall + bore label
  const [lx, ly] = off.left;
  for (const d of dims.left) {
    if (d.kind === 'lin-h') {
      const y = ly - 4.5;
      ents.push(line(lx, ly - 0.5, lx, y - 1, 'DIM'));
      ents.push(line(lx + W, ly - 0.5, lx + W, y - 1, 'DIM'));
      ents.push(line(lx, y, lx + W, y, 'DIM'));
      ents.push(text(lx + W / 2, y + 0.4, th, d.text, 'TEXT', 'center'));
    } else if (d.kind === 'lin-v') {
      const x = lx + W + 4.5;
      ents.push(line(lx + W + 0.5, ly, x + 1, ly, 'DIM'));
      ents.push(line(lx + W + 0.5, ly + H, x + 1, ly + H, 'DIM'));
      ents.push(line(x, ly, x, ly + H, 'DIM'));
      ents.push(text(x + 0.6, ly + H / 2, th, d.text, 'TEXT'));
    } else if (d.kind === 'dia-label') {
      ents.push(text(lx + W / 2 + 1, ly + H / 2, th, d.text, 'TEXT'));
    }
  }

  // ---- assemble ----
  let body = '';
  body += g(0, 'SECTION') + g(2, 'HEADER') +
    g(9, '$ACADVER') + g(1, 'AC1009') +
    g(9, '$INSUNITS') + g(70, 4) + // millimeters
    g(0, 'ENDSEC');
  body += g(0, 'SECTION') + g(2, 'TABLES') + ltypeTable() + layerTable() + g(0, 'ENDSEC');
  body += g(0, 'SECTION') + g(2, 'ENTITIES') + ents.join('') + g(0, 'ENDSEC');
  body += g(0, 'EOF');
  return body;
}

module.exports = { toDXF };
