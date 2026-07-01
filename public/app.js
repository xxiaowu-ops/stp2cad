'use strict';
const MAX = 20;
let queue = [];      // {name, size, content, status}
let jobs = [];       // server results with id

const $ = (s) => document.querySelector(s);
const drop = $('#drop'), picker = $('#picker');
const fileList = $('#fileList'), countEl = $('#count');
const genBtn = $('#genBtn'), clearBtn = $('#clearBtn');
const results = $('#results'), batch = $('#batch');

function toast(msg, isErr) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast show' + (isErr ? ' err' : '');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { t.className = 'toast' + (isErr ? ' err' : ''); }, 2600);
}
function fmtSize(b) {
  if (b < 1024) return b + ' B';
  if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
  return (b / 1024 / 1024).toFixed(2) + ' MB';
}

/* ---------- file intake ---------- */
function addFiles(list) {
  const incoming = [...list].filter((f) => /\.(stp|step)$/i.test(f.name));
  if (!incoming.length) { toast('请选择 .stp 或 .step 文件', true); return; }
  for (const f of incoming) {
    if (queue.length >= MAX) { toast(`最多 ${MAX} 个文件`, true); break; }
    if (queue.some((q) => q.name === f.name && q.size === f.size)) continue;
    const item = { name: f.name, size: f.size, content: null, status: 'reading' };
    queue.push(item);
    const reader = new FileReader();
    reader.onload = () => { item.content = reader.result; item.status = 'queued'; renderFileList(); };
    reader.onerror = () => { item.status = 'fail'; renderFileList(); };
    reader.readAsText(f);
  }
  renderFileList();
}
function removeFile(i) { queue.splice(i, 1); renderFileList(); }

function renderFileList() {
  if (!queue.length) {
    fileList.innerHTML = '';
    countEl.textContent = '尚未选择文件';
    genBtn.disabled = true; clearBtn.disabled = true;
    return;
  }
  fileList.innerHTML = '<div class="files">' + queue.map((q, i) => {
    const st = q.status === 'queued' ? '<span class="st queued">就绪</span>'
      : q.status === 'fail' ? '<span class="st fail">读取失败</span>'
      : '<span class="st queued">读取中</span>';
    return `<div class="file"><span class="nm">${esc(q.name)}</span>
      <span class="sz">${fmtSize(q.size)}</span>${st}
      <span class="x" data-i="${i}" title="移除">✕</span></div>`;
  }).join('') + '</div>';
  fileList.querySelectorAll('.x').forEach((el) => el.onclick = () => removeFile(+el.dataset.i));
  const ready = queue.filter((q) => q.status === 'queued').length;
  countEl.innerHTML = `已选 <b>${queue.length}</b> / ${MAX} · 就绪 <b>${ready}</b>`;
  genBtn.disabled = ready === 0;
  clearBtn.disabled = false;
}
function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

/* ---------- generate ---------- */
async function generate() {
  const files = queue.filter((q) => q.status === 'queued' && q.content)
    .map((q) => ({ name: q.name, content: q.content }));
  if (!files.length) return;
  setBusy(true);
  try {
    const resp = await fetch('/api/render', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ files }),
    });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error || '生成失败');
    jobs = data.jobs || [];
    renderResults();
    const ok = jobs.filter((j) => j.ok).length;
    const bad = jobs.length - ok;
    toast(`生成完成：${ok} 张图纸${bad ? `，${bad} 个失败` : ''}`, bad > 0 && ok === 0);
    results.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (err) {
    toast(err.message || '生成失败', true);
  } finally {
    setBusy(false);
  }
}
function setBusy(b) {
  genBtn.disabled = b || queue.filter((q) => q.status === 'queued').length === 0;
  $('#genIco').innerHTML = b ? '<span class="sp"></span>' : '⏵';
  $('#genTxt').textContent = b ? '生成中…' : '生成工程图';
}

/* ---------- results gallery ---------- */
function renderResults() {
  if (!jobs.length) {
    results.innerHTML = '<div class="empty">生成的图纸会显示在这里 · Generated drawings appear here</div>';
    batch.style.display = 'none';
    return;
  }
  const cards = jobs.map((j, i) => {
    if (!j.ok) {
      return `<div class="card fail"><div class="pv">⚠ ${esc(j.name)}<br>${esc(j.error || '解析失败')}</div></div>`;
    }
    const m = j.meta || {};
    const bb = m.bbox ? `${m.bbox[0]}×${m.bbox[1]}×${m.bbox[2]}` : '—';
    return `<div class="card" data-i="${i}">
      <div class="pv"><div class="sheet">${j.svg}</div></div>
      <div class="meta">
        <div class="row1"><span class="pn">${esc(j.name)}</span><span class="scale">${esc(j.scale)}</span></div>
        <div class="dimrow">
          <span>包络 <b>${bb}</b> mm</span>
          <span>单位 <b>${esc(m.unit || 'mm')}</b></span>
          <span>圆柱面 <b>${m.cylinders ?? '—'}</b></span>
        </div>
      </div>
      <div class="exports">
        <button class="exp" data-act="cam" data-i="${i}" style="border-color:var(--signal);color:var(--signal)">⚙ 工艺·编程</button>
        <button class="exp" data-act="svg" data-i="${i}">SVG</button>
        <button class="exp" data-act="dxf" data-i="${i}">DXF</button>
        <button class="exp" data-act="png" data-i="${i}">PNG</button>
        <button class="exp" data-act="pdf" data-i="${i}">PDF</button>
      </div>
    </div>`;
  }).join('');
  results.innerHTML = `<div class="gallery">${cards}</div>`;
  results.querySelectorAll('.exp').forEach((b) => b.onclick = () => doExport(b));
  batch.style.display = jobs.some((j) => j.ok) ? 'flex' : 'none';
}

async function doExport(btn) {
  const i = +btn.dataset.i, act = btn.dataset.act, j = jobs[i];
  if (!j || !j.ok) return;
  if (act === 'cam') { if (window.openCamPanel) window.openCamPanel(j); return; }
  btn.classList.add('busy');
  try {
    if (act === 'svg' || act === 'dxf') {
      window.location.href = `/api/export/${j.id}?format=${act}`;
    } else if (act === 'png') {
      const blob = await svgToRaster(j.svg, 'image/png', 2.5);
      download(blob, `${j.name}.png`);
    } else if (act === 'pdf') {
      const { bytes, w, h } = await svgToJpegBytes(j.svg, 2.2);
      const pdf = buildPdf(bytes, w, h);
      download(new Blob([pdf], { type: 'application/pdf' }), `${j.name}.pdf`);
    }
  } catch (err) {
    toast('导出失败：' + (err.message || err), true);
  } finally {
    setTimeout(() => btn.classList.remove('busy'), 400);
  }
}

/* ---------- client-side raster + pdf ---------- */
function loadSvg(svgText) {
  return new Promise((res, rej) => {
    const blob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => { res({ img, url }); };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('SVG 渲染失败')); };
    img.src = url;
  });
}
function svgDims(svgText) {
  const mw = svgText.match(/width="([\d.]+)"/), mh = svgText.match(/height="([\d.]+)"/);
  return { w: mw ? +mw[1] : 1000, h: mh ? +mh[1] : 700 };
}
async function rasterCanvas(svgText, scale) {
  const { w, h } = svgDims(svgText);
  const { img, url } = await loadSvg(svgText);
  const cv = document.createElement('canvas');
  cv.width = Math.round(w * scale); cv.height = Math.round(h * scale);
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, cv.width, cv.height);
  ctx.drawImage(img, 0, 0, cv.width, cv.height);
  URL.revokeObjectURL(url);
  return cv;
}
async function svgToRaster(svgText, mime, scale) {
  const cv = await rasterCanvas(svgText, scale);
  return await new Promise((r) => cv.toBlob(r, mime, 0.95));
}
async function svgToJpegBytes(svgText, scale) {
  const cv = await rasterCanvas(svgText, scale);
  const dataURL = cv.toDataURL('image/jpeg', 0.95);
  const b64 = dataURL.split(',')[1];
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { bytes, w: cv.width, h: cv.height };
}

// Build a one-page PDF embedding a JPEG (DCTDecode). Page sized to image aspect (A-landscape fit).
function buildPdf(jpegBytes, iw, ih) {
  const PAGE_W = 842, mar = 24;                 // A3-ish landscape points
  const availW = PAGE_W - mar * 2;
  const dispW = availW, dispH = availW * ih / iw;
  const PAGE_H = dispH + mar * 2;
  const x = mar, y = mar;

  const enc = (s) => { const a = new Uint8Array(s.length); for (let i = 0; i < s.length; i++)a[i] = s.charCodeAt(i); return a; };
  const parts = []; let len = 0;
  const offsets = [];
  const push = (u8) => { parts.push(u8); len += u8.length; };
  const pushStr = (s) => push(enc(s));

  pushStr('%PDF-1.4\n');
  const obj = (n, body) => { offsets[n] = len; pushStr(`${n} 0 obj\n${body}\nendobj\n`); };

  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  obj(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W.toFixed(2)} ${PAGE_H.toFixed(2)}] `
    + `/Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`);
  // image xobject
  offsets[4] = len;
  pushStr(`4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${iw} /Height ${ih} `
    + `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.length} >>\nstream\n`);
  push(jpegBytes);
  pushStr('\nendstream\nendobj\n');
  // content: place image
  const content = `q\n${dispW.toFixed(2)} 0 0 ${dispH.toFixed(2)} ${x.toFixed(2)} ${y.toFixed(2)} cm\n/Im0 Do\nQ\n`;
  obj(5, `<< /Length ${content.length} >>\nstream\n${content}endstream`);

  const xrefStart = len;
  const n = 6;
  let xref = `xref\n0 ${n}\n0000000000 65535 f \n`;
  for (let i = 1; i < n; i++) xref += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
  pushStr(xref);
  pushStr(`trailer\n<< /Size ${n} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`);

  const out = new Uint8Array(len); let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click();
  a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1500);
}

// Build a multi-page PDF, one JPEG image per page (each page sized to its image).
function buildPdfMulti(pages) {
  const enc = (s) => { const a = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i); return a; };
  const parts = []; let len = 0; const offsets = [];
  const push = (u8) => { parts.push(u8); len += u8.length; };
  const pushStr = (s) => push(enc(s));
  pushStr('%PDF-1.4\n');
  const setObj = (n) => { offsets[n] = len; };
  const PAGE_W = 842, mar = 24;
  // object numbering: 1=catalog,2=pages, then per page: pageObj, imgObj, contentObj
  const nPages = pages.length;
  const pageIds = [], imgIds = [], contIds = [];
  let next = 3;
  for (let i = 0; i < nPages; i++) { pageIds.push(next++); imgIds.push(next++); contIds.push(next++); }
  const totalObjs = next; // count = next-1 objects, indices 1..next-1

  setObj(1); pushStr('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  setObj(2); pushStr(`2 0 obj\n<< /Type /Pages /Kids [${pageIds.map((p) => p + ' 0 R').join(' ')}] /Count ${nPages} >>\nendobj\n`);
  for (let i = 0; i < nPages; i++) {
    const { bytes, w, h } = pages[i];
    const availW = PAGE_W - mar * 2;
    const dispW = availW, dispH = availW * h / w;
    const PAGE_H = dispH + mar * 2;
    setObj(pageIds[i]);
    pushStr(`${pageIds[i]} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W.toFixed(2)} ${PAGE_H.toFixed(2)}] `
      + `/Resources << /XObject << /Im0 ${imgIds[i]} 0 R >> >> /Contents ${contIds[i]} 0 R >>\nendobj\n`);
    setObj(imgIds[i]);
    pushStr(`${imgIds[i]} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} `
      + `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${bytes.length} >>\nstream\n`);
    push(bytes); pushStr('\nendstream\nendobj\n');
    const content = `q\n${dispW.toFixed(2)} 0 0 ${dispH.toFixed(2)} ${mar.toFixed(2)} ${mar.toFixed(2)} cm\n/Im0 Do\nQ\n`;
    setObj(contIds[i]);
    pushStr(`${contIds[i]} 0 obj\n<< /Length ${content.length} >>\nstream\n${content}endstream\nendobj\n`);
  }
  const xrefStart = len;
  let xref = `xref\n0 ${totalObjs}\n0000000000 65535 f \n`;
  for (let i = 1; i < totalObjs; i++) xref += String(offsets[i] || 0).padStart(10, '0') + ' 00000 n \n';
  pushStr(xref);
  pushStr(`trailer\n<< /Size ${totalObjs} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`);
  const out = new Uint8Array(len); let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// shared with cam.js
window.__cad = { svgToJpegBytes, rasterCanvas, download, toast, esc, buildPdfMulti, svgDims };

/* ---------- batch ---------- */
function batchExport(fmt) {
  const ids = jobs.filter((j) => j.ok).map((j) => j.id);
  if (!ids.length) return;
  window.location.href = `/api/export-all?format=${fmt}&ids=${ids.join(',')}`;
}

/* ---------- wiring ---------- */
drop.onclick = () => picker.click();
drop.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); picker.click(); } };
picker.onchange = () => { addFiles(picker.files); picker.value = ''; };
['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', (e) => { if (e.dataTransfer && e.dataTransfer.files) addFiles(e.dataTransfer.files); });
genBtn.onclick = generate;
clearBtn.onclick = () => { queue = []; renderFileList(); };
$('#zipSvg').onclick = () => batchExport('svg');
$('#zipDxf').onclick = () => batchExport('dxf');
