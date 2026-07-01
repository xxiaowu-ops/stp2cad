'use strict';
/*
 * stepParser.js
 * A focused ISO-10303-21 (STEP AP203/AP214) parser that extracts the B-rep
 * geometry needed to build 2D engineering drawings:
 *   - CARTESIAN_POINT, DIRECTION, VECTOR
 *   - VERTEX_POINT
 *   - LINE, CIRCLE  (edge geometry)
 *   - EDGE_CURVE, ORIENTED_EDGE, EDGE_LOOP
 *   - PLANE, CYLINDRICAL_SURFACE, ADVANCED_FACE
 *   - the solid (MANIFOLD_SOLID_BREP / CLOSED_SHELL)
 *   - length unit (mm / inch / m)
 *
 * It returns a normalised geometry model: a list of 3D edges (segments + arcs),
 * faces with their surface kind, the model unit, and the bounding box.
 */

function parseStep(text) {
  // Normalise line endings, isolate DATA section
  const dataIdx = text.indexOf('DATA;');
  const headerPart = text.slice(0, dataIdx < 0 ? text.length : dataIdx);
  const body = dataIdx < 0 ? text : text.slice(dataIdx + 5);

  // Tokenise records: "#123 = NAME(....);"  (handles newlines inside args)
  const records = new Map();
  // Strip comments /* ... */
  const clean = body.replace(/\/\*[\s\S]*?\*\//g, '');
  const re = /#(\d+)\s*=\s*([\s\S]*?);/g;
  let m;
  while ((m = re.exec(clean)) !== null) {
    const id = parseInt(m[1], 10);
    const raw = m[2].trim();
    records.set(id, raw);
  }

  // Split a record string "NAME(args)" or grouped "(A()B()C())"
  function splitRecord(raw) {
    raw = raw.trim();
    if (raw.startsWith('(')) {
      // grouped/complex entity: a list of NAME(...) pieces
      const inner = raw.slice(1, raw.length - 1);
      return { name: '__COMPLEX__', args: inner, complex: parseComplex(inner) };
    }
    const p = raw.indexOf('(');
    const name = raw.slice(0, p).trim();
    const args = raw.slice(p + 1, raw.lastIndexOf(')'));
    return { name, args, complex: null };
  }

  function parseComplex(inner) {
    // returns map name -> args for each sub-entity
    const out = {};
    let depth = 0, i = 0, start = 0, name = '';
    while (i < inner.length) {
      const c = inner[i];
      if (c === '(') {
        if (depth === 0) {
          name = inner.slice(start, i).trim();
        }
        depth++;
      } else if (c === ')') {
        depth--;
        if (depth === 0) {
          out[name] = inner.slice(inner.indexOf('(', start) + 1, i);
          start = i + 1;
        }
      }
      i++;
    }
    return out;
  }

  // Split args on top-level commas
  function splitArgs(s) {
    const out = [];
    let depth = 0, start = 0, inStr = false;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === "'") inStr = !inStr;
      else if (!inStr && c === '(') depth++;
      else if (!inStr && c === ')') depth--;
      else if (!inStr && c === ',' && depth === 0) {
        out.push(s.slice(start, i).trim());
        start = i + 1;
      }
    }
    out.push(s.slice(start).trim());
    return out;
  }

  const refOf = (s) => (s && s[0] === '#') ? parseInt(s.slice(1), 10) : null;
  const numOf = (s) => {
    const t = s.replace(/E/gi, 'e');
    const v = parseFloat(t);
    return Number.isFinite(v) ? v : null;
  };

  // memoised getters
  const cache = new Map();
  function get(id) {
    if (id == null) return null;
    if (cache.has(id)) return cache.get(id);
    const raw = records.get(id);
    if (!raw) return null;
    const rec = splitRecord(raw);
    cache.set(id, rec);
    return rec;
  }

  function point(id) {
    const r = get(id); if (!r) return null;
    if (r.name !== 'CARTESIAN_POINT') return null;
    const a = splitArgs(r.args);
    const coords = splitArgs(a[1].replace(/^\(|\)$/g, '')).map(numOf);
    return coords;
  }
  function direction(id) {
    const r = get(id); if (!r) return null;
    const a = splitArgs(r.args);
    return splitArgs(a[1].replace(/^\(|\)$/g, '')).map(numOf);
  }
  function vertexPoint(id) {
    const r = get(id); if (!r) return null;
    const a = splitArgs(r.args);
    return point(refOf(a[1]));
  }
  function axis2placement3d(id) {
    const r = get(id); if (!r) return null;
    const a = splitArgs(r.args);
    const loc = point(refOf(a[1]));
    const axis = a[2] && a[2] !== '$' ? direction(refOf(a[2])) : [0, 0, 1];
    const refd = a[3] && a[3] !== '$' ? direction(refOf(a[3])) : [1, 0, 0];
    return { loc, axis, refd };
  }

  // ---- units ----
  // inch(CONVERSION_BASED_UNIT/INCH) 优先判定: inch 文件通常也含 SI 基准单位(metre),
  // 若先撞 SI 就 break 会漏掉 inch(旧缺陷)。故先全量扫 inch, 命中即定; 否则再判 SI。
  let unit = 'mm', unitScale = 1, sawInch = false;
  for (const [, raw] of records) {
    if (/CONVERSION_BASED_UNIT/.test(raw) && /INCH/i.test(raw)) { unit = 'in'; unitScale = 25.4; sawInch = true; break; }
  }
  if (!sawInch) {
    for (const [, raw] of records) {
      if (/LENGTH_UNIT/.test(raw) && /SI_UNIT/.test(raw)) {
        if (/\.MILLI\./.test(raw)) { unit = 'mm'; unitScale = 1; }
        else if (/METRE/.test(raw)) { unit = 'm'; unitScale = 1000; }
        break;
      }
    }
  }

  // ---- product name ----
  let productName = '';
  for (const [, raw] of records) {
    const r = splitRecord(raw);
    if (r.name === 'PRODUCT') {
      const a = splitArgs(r.args);
      productName = (a[1] || a[0] || '').replace(/'/g, '').trim();
      if (productName) break;
    }
  }

  // ---- gather edges via EDGE_CURVE ----
  const edges = [];      // {type:'line'|'arc', p1,p2, center?,radius?,axis?,refd?, start?,end?}
  const faces = [];      // {kind:'plane'|'cylinder', edges:[indices], normal?, axisPt?, axisDir?, radius?}

  function curveOfEdge(edgeId) {
    const r = get(edgeId); if (!r || r.name !== 'EDGE_CURVE') return null;
    const a = splitArgs(r.args);
    const v1 = vertexPoint(refOf(a[1]));
    const v2 = vertexPoint(refOf(a[2]));
    const geomId = refOf(a[3]);
    const g = get(geomId);
    if (!g) return null;
    if (g.name === 'LINE') {
      return { type: 'line', p1: v1, p2: v2 };
    }
    if (g.name === 'CIRCLE') {
      const ga = splitArgs(g.args);
      const place = axis2placement3d(refOf(ga[1]));
      const radius = numOf(ga[2]);
      return {
        type: 'arc',
        p1: v1, p2: v2,
        center: place.loc, axis: place.axis, refd: place.refd, radius,
      };
    }
    // ellipse / bspline -> approximate as line between endpoints
    return { type: 'line', p1: v1, p2: v2 };
  }

  // Walk faces to also classify surfaces (for hidden-line heuristic later)
  for (const [id, raw] of records) {
    const r = splitRecord(raw);
    if (r.name === 'ADVANCED_FACE') {
      const a = splitArgs(r.args);
      const boundRefs = splitArgs(a[1].replace(/^\(|\)$/g, '')).map(refOf);
      const surfId = refOf(a[2]);
      const surf = get(surfId);
      let kind = 'other', surfInfo = {};
      if (surf) {
        if (surf.name === 'PLANE') {
          const sa = splitArgs(surf.args);
          const pl = axis2placement3d(refOf(sa[1]));
          kind = 'plane';
          surfInfo = { point: pl.loc, normal: pl.axis };
        } else if (surf.name === 'CYLINDRICAL_SURFACE') {
          const sa = splitArgs(surf.args);
          const pl = axis2placement3d(refOf(sa[1]));
          kind = 'cylinder';
          surfInfo = { axisPt: pl.loc, axisDir: pl.axis, radius: numOf(sa[2]) };
        }
      }
      const faceEdgeObjs = [];
      for (const bId of boundRefs) {
        const b = get(bId);
        if (!b) continue;
        const ba = splitArgs(b.args);
        const loopId = refOf(ba[1]);
        const loop = get(loopId);
        if (!loop || loop.name !== 'EDGE_LOOP') continue;
        const la = splitArgs(loop.args);
        const oriented = splitArgs(la[1].replace(/^\(|\)$/g, '')).map(refOf);
        for (const oeId of oriented) {
          const oe = get(oeId);
          if (!oe || oe.name !== 'ORIENTED_EDGE') continue;
          const oa = splitArgs(oe.args);
          const ecId = refOf(oa[3]);
          const c = curveOfEdge(ecId);
          if (c && c.p1 && c.p2) {
            edges.push(c);
            faceEdgeObjs.push(c); // store the object reference, not an index
          }
        }
      }
      faces.push({ kind, ...surfInfo, edges: faceEdgeObjs });
    }
  }

  // Deduplicate identical edges (shared between two faces)
  const key = (e) => {
    const r = (p) => p.map((v) => v.toFixed(4)).join(',');
    const a = r(e.p1), b = r(e.p2);
    const ab = a < b ? a + '|' + b : b + '|' + a;
    return e.type + ':' + ab + ':' + (e.radius ? e.radius.toFixed(4) : '');
  };
  const seen = new Set();
  const uniqEdges = [];
  for (const e of edges) {
    const k = key(e);
    if (seen.has(k)) continue;
    seen.add(k);
    uniqEdges.push(e);
  }

  // bounding box (scaled to mm)
  const allPts = [];
  for (const e of uniqEdges) { allPts.push(e.p1, e.p2); if (e.center) allPts.push(e.center); }
  const bbox = bounding(allPts.filter(Boolean));

  // Scale everything to mm
  const sc = unitScale;
  if (sc !== 1) {
    for (const e of edges) {
      e.p1 = e.p1.map((v) => v * sc);
      e.p2 = e.p2.map((v) => v * sc);
      if (e.center) e.center = e.center.map((v) => v * sc);
      if (e.radius) e.radius *= sc;
    }
    for (const f of faces) {
      if (f.point) f.point = f.point.map((v) => v * sc);
      if (f.axisPt) f.axisPt = f.axisPt.map((v) => v * sc);
      if (f.radius) f.radius *= sc;
    }
    for (const k of ['min', 'max']) bbox[k] = bbox[k].map((v) => v * sc);
    bbox.size = bbox.size.map((v) => v * sc);
  }

  return {
    unit: 'mm',
    productName,
    edges: uniqEdges,
    faces,
    bbox,
    stats: { nEdges: uniqEdges.length, nFaces: faces.length },
  };
}

function bounding(pts) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const p of pts) {
    for (let i = 0; i < 3; i++) {
      if (p[i] < min[i]) min[i] = p[i];
      if (p[i] > max[i]) max[i] = p[i];
    }
  }
  return { min, max, size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]] };
}

module.exports = { parseStep };
