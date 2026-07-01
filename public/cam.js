'use strict';
/* cam.js — 工艺/材料/公差 + 编程(新代车/三菱铣) + 刀路动画 + PDF(图纸+工艺) */
(function () {
  const H = window.__cad;
  const $ = (s, r = document) => r.querySelector(s);
  const modal = $('#camModal');
  const paneProc = $('#paneProc'), paneProg = $('#paneProg'), panePdf = $('#panePdf');

  const MATERIALS = [
    ['s45c', '45# 碳钢 (S45C)'], ['304', '304 不锈钢'], ['303', '303 易切削不锈钢'],
    ['6061', '6061 铝合金'], ['h62', 'H62 黄铜'], ['pom', 'POM 工程塑料'],
  ];

  const state = { job: null, material: 's45c', stock: '', clearance: 2, machine: 'millturn', plan: null, cam: null, anim: null };

  function paramBar(idp) {
    const opts = MATERIALS.map(([v, n]) => `<option value="${v}" ${v === state.material ? 'selected' : ''}>${n}</option>`).join('');
    return `<div class="ctrls">
      <div class="fld"><label>材料 Material</label><select id="${idp}Mat">${opts}</select></div>
      <div class="fld"><label>棒料直径 Stock ⌀</label><input id="${idp}Stock" type="number" step="0.5" placeholder="自动" value="${state.stock}"></div>
      <div class="fld"><label>安全间隙 Clr (mm)</label><input id="${idp}Clr" type="number" step="0.5" value="${state.clearance}"></div>
      <div class="fld"><label>&nbsp;</label><button class="btn" id="${idp}Go" style="padding:9px 18px">⟳ 生成</button></div>
    </div>`;
  }
  function bindParams(idp, onGo) {
    const mat = $('#' + idp + 'Mat'), stk = $('#' + idp + 'Stock'), clr = $('#' + idp + 'Clr');
    const sync = () => { state.material = mat.value; state.stock = stk.value; state.clearance = clr.value; };
    mat.onchange = sync; stk.oninput = sync; clr.oninput = sync;
    $('#' + idp + 'Go').onclick = () => { sync(); onGo(); };
  }
  function qs() {
    let s = `material=${encodeURIComponent(state.material)}&clearance=${encodeURIComponent(state.clearance || 2)}`;
    if (state.stock) s += `&stock=${encodeURIComponent(state.stock)}`;
    return s;
  }

  /* ---------------- ① process / material / tolerance ---------------- */
  async function loadProc() {
    paneProc.innerHTML = paramBar('pc') + '<div class="empty" style="font-family:var(--mono)">读取中…</div>';
    bindParams('pc', loadProc);
    try {
      const r = await fetch(`/api/process/${state.job.id}?${qs()}`);
      const d = await r.json();
      if (!d.ok) throw new Error(d.error || '失败');
      state.plan = d.plan;
      renderProc(d.plan);
    } catch (e) { paneProc.innerHTML = paramBar('pc') + `<div class="safety bad">读取失败：${H.esc(e.message)}</div>`; bindParams('pc', loadProc); }
  }
  function renderProc(p) {
    const route = p.route.map((r) => `<tr><td><b>${r.no}</b></td><td>${H.esc(r.name)}</td><td>${H.esc(r.detail)}</td><td style="color:var(--muted)">${H.esc(r.machine)}</td></tr>`).join('');
    const tol = p.tolRows.map((t) => `<tr><td>${H.esc(t.item)}</td><td><b>${H.esc(t.tol)}</b></td><td style="color:var(--muted)">${H.esc(t.note)}</td></tr>`).join('');
    const fin = p.finish.map((f) => `<tr><td>${H.esc(f.surf)}</td><td><b>${H.esc(f.ra)}</b></td></tr>`).join('');
    paneProc.innerHTML = paramBar('pc') + `
      <div class="kpis">
        <div class="kpi"><div class="k">零件 Part</div><div class="v">${H.esc(p.part)}</div></div>
        <div class="kpi"><div class="k">材料 Matl</div><div class="v" style="font-size:13px">${H.esc(p.material.name)}</div></div>
        <div class="kpi"><div class="k">毛坯 Stock</div><div class="v">⌀${p.stock.dia}<small>×${p.stock.len}</small></div></div>
        <div class="kpi"><div class="k">估重 Mass</div><div class="v">${p.massG}<small>g</small></div></div>
        <div class="kpi"><div class="k">通用公差</div><div class="v" style="font-size:12px">${H.esc(p.generalTol)}</div></div>
      </div>
      <div class="h3">工艺路线 Process Route</div>
      <table class="grid"><tr><th>工序</th><th>名称</th><th>内容</th><th>设备</th></tr>${route}</table>
      <div class="h3">公差建议 Tolerances</div>
      <table class="grid"><tr><th>尺寸</th><th>公差</th><th>说明</th></tr>${tol}</table>
      <div class="h3">表面粗糙度 Surface Finish</div>
      <table class="grid"><tr><th>部位</th><th>Ra</th></tr>${fin}</table>
      <div class="warnbox"><b>说明：</b>以上工艺/公差/材料均为<b>基于几何特征的建议值</b>，需按实际装配功能、配合与图纸要求复核确认；配合面（H7/h7 等）请按实配公差。</div>`;
    bindParams('pc', loadProc);
  }

  /* ---------------- ② programming + simulation ---------------- */
  async function loadProg() {
    const seg = `<div class="ctrls" style="margin-bottom:10px"><div class="fld"><label>机台 Machine</label>
      <div class="seg"><button id="mMT" class="${state.machine === 'millturn' ? 'on' : ''}">车铣复合 · 新代</button><button id="mLathe" class="${state.machine === 'lathe' ? 'on' : ''}">车床 · 新代</button><button id="mMill" class="${state.machine === 'mill' ? 'on' : ''}">铣床 · 三菱(备用)</button></div></div></div>`;
    paneProg.innerHTML = seg + paramBar('pg') + '<div class="empty" style="font-family:var(--mono)">读取中…</div>';
    $('#mMT').onclick = () => { state.machine = 'millturn'; loadProg(); };
    $('#mLathe').onclick = () => { state.machine = 'lathe'; loadProg(); };
    $('#mMill').onclick = () => { state.machine = 'mill'; loadProg(); };
    bindParams('pg', loadProg);
    try {
      const r = await fetch(`/api/cam/${state.job.id}?machine=${state.machine}&${qs()}`);
      const d = await r.json();
      if (!d.ok) throw new Error(d.error || '失败');
      state.cam = d;
      renderProg(d, seg);
    } catch (e) { paneProg.innerHTML = seg + paramBar('pg') + `<div class="safety bad">生成失败：${H.esc(e.message)}</div>`; rebindProg(); }
  }
  function rebindProg() {
    $('#mMT').onclick = () => { state.machine = 'millturn'; loadProg(); };
    $('#mLathe').onclick = () => { state.machine = 'lathe'; loadProg(); };
    $('#mMill').onclick = () => { state.machine = 'mill'; loadProg(); };
    bindParams('pg', loadProg);
  }
  function renderProg(d, seg) {
    const sf = d.safety || { pass: false, turning: [], milling: [] };
    const issues = [...(sf.turning || []), ...(sf.milling || [])];
    const safeHtml = sf.pass
      ? `<div class="safety ok"><span class="bdg">PASS 通过</span><span>${H.esc(sf.summary || '快速移动碰撞不变量检查通过')}</span></div>`
      : `<div class="safety bad"><span class="bdg">CHECK 复核</span><span>${H.esc(sf.summary || '检测到潜在干涉')}</span></div>`;
    const issuesHtml = issues.length ? `<div class="safety bad" style="display:block"><b>需复核项：</b><ul>${issues.map((x) => `<li>${H.esc(x)}</li>`).join('')}</ul></div>` : '';
    const machTag = d.machine === 'mill' ? '三菱铣 (4轴)' : d.machine === 'lathe' ? '新代车 (仅车)' : '新代车铣复合 (车+C轴铣)';
    const mtNote = d.machine === 'millturn'
      ? `<div class="warnbox" style="border-left-color:var(--measure);background:rgba(52,200,212,.06)"><b style="color:var(--measure)">车铣复合：</b>车削与六方铣已合并在同一程序、各自装夹内（C 轴分度 + 轴向动力刀）。下方动画演示<b>车削</b>部分（主要去料/快移），六方铣紧随其后在程序中。程序里 <b>&lt;CONFIRM&gt;</b> 标记处为机台专属代码（动力刀 M 代码/转速地址、C 轴启用与退出、动力刀刀补、X 直径/半径模式），请按你机台手册替换确认。</div>`
      : '';
    paneProg.innerHTML = seg + paramBar('pg') + `
      <div class="kpis">
        <div class="kpi"><div class="k">机台</div><div class="v" style="font-size:13px">${machTag}</div></div>
        <div class="kpi"><div class="k">材料</div><div class="v" style="font-size:12px">${H.esc(d.materialName)}</div></div>
        <div class="kpi"><div class="k">毛坯 ⌀</div><div class="v">${d.stockDia}</div></div>
        <div class="kpi"><div class="k">工序数</div><div class="v">${d.ops.length}</div></div>
      </div>
      ${safeHtml}${issuesHtml}${mtNote}
      <div class="h3">刀路动画 Toolpath Simulation（本地预播）</div>
      <div class="simwrap"><canvas id="simCv"></canvas>
        <div class="simbar"><button class="ghost" id="simPlay" style="padding:7px 14px">▶ 播放</button>
          <span class="lab" id="simLab">就绪</span>
          <span class="lab" style="margin-left:auto">速度
            <select id="simSpeed" style="background:var(--panel);border:1px solid var(--line);color:var(--ink);border-radius:4px;padding:3px 6px;font-family:var(--mono);font-size:12px">
              <option value="1">1×</option><option value="2">2×</option><option value="0.5">0.5×</option></select></span></div>
      </div>
      <div class="h3">G 代码 G-code</div>
      <div style="display:flex;gap:8px;margin-bottom:6px;flex-wrap:wrap">
        <button class="btn" id="dlGcode" style="padding:9px 16px">⤓ 下载 .nc</button>
        <button class="ghost" id="cpGcode" style="padding:9px 14px">复制</button>
      </div>
      <pre class="gcode" id="gcodeBox">${hl(d.gcode)}</pre>
      <div class="warnbox"><b>风控提醒：</b>程序含安全退刀/空切下刀/保守转速进给，并已通过<b>快速移动碰撞不变量</b>自检；但这<b>不是完整运动学仿真</b>，无法保证绝对不撞刀。上机前请核对刀补、工件零点 G54、毛坯与夹持，并<b>空运行 + 单段</b>试切确认。</div>`;
    rebindProg();
    $('#dlGcode').onclick = () => { window.location.href = `/api/gcode/${state.job.id}?machine=${d.machine}&${qs()}`; };
    $('#cpGcode').onclick = () => { navigator.clipboard.writeText(d.gcode).then(() => H.toast('已复制 G 代码')); };
    const sim = new Sim($('#simCv'), d);
    state.anim = sim;
    $('#simPlay').onclick = () => sim.play(+($('#simSpeed').value || 1));
    sim.draw(0); // initial frame
  }
  function hl(code) {
    return H.esc(code).split('\n').map((ln) => {
      const t = ln.trimStart();
      if (t.startsWith('(') || t.startsWith('%')) return `<span class="cm">${ln}</span>`;
      return ln.replace(/\b(G\d+(?:\.\d+)?)\b/g, '<span class="gw">$1</span>').replace(/\b(M\d+|T\d+)\b/g, '<span class="mw">$1</span>');
    }).join('\n');
  }

  /* ---------------- toolpath simulator ---------------- */
  function Sim(canvas, cam) {
    this.cv = canvas; this.cam = cam; this.raf = 0;
    this.machine = cam.machine;
    canvas.width = this.machine === 'mill' ? 760 : 1000;
    canvas.height = this.machine === 'mill' ? 380 : 320;
    this.flatten();
  }
  Sim.prototype.flatten = function () {
    // build a flat list of motion segments across all ops: {kind:'rapid'|'feed'|'cut', from,to, op, label, drill}
    const segs = [];
    const profile = this.cam.profile;
    if (this.machine !== 'mill') {
      for (const op of this.cam.ops) {
        let cur = op.park ? { x: op.park.x, z: op.park.z } : { x: profile.maxOD + 10, z: 5 };
        let label = op.setup, tool = '';
        for (const m of op.moves) {
          if (m.t === 'comment') { label = op.setup; }
          else if (m.t === 'tool') { tool = m.s; }
          else if (m.t === 'spindle') { /* keep */ }
          else if (m.t === 'rapid' || m.t === 'feed') {
            segs.push({ kind: m.t, from: cur, to: { x: m.x, z: m.z }, op: op.setup, tool, drill: !!m.drill });
            cur = { x: m.x, z: m.z };
          }
        }
      }
      // axis ranges
      let zMin = 0, radMax = (this.cam.stockDia || 12) / 2;
      for (const s of segs) { zMin = Math.min(zMin, s.from.z, s.to.z); }
      this.zMin = zMin - 1; this.zMax = 4; this.radMax = radMax + 4; this.stockR = (this.cam.stockDia || 12) / 2;
    } else {
      // mill: cross-section forming. segments track A + axial cut passes.
      for (const op of this.cam.ops) {
        let A = 0, cur = null;
        for (const m of op.moves) {
          if (m.t === 'rapidA') { A = m.a; segs.push({ kind: 'rot', a: m.a, op: op.setup, band: op.band }); }
          else if (m.t === 'rapid3') { cur = { x: m.x, y: m.y, z: m.z }; }
          else if (m.t === 'feed3') {
            const isCut = cur && Math.abs(m.x - cur.x) > 1 && Math.abs(m.z - cur.z) < 0.01; // axial sweep = cutting the flat
            segs.push({ kind: isCut ? 'flatcut' : 'plunge', a: A, z: m.z, op: op.setup, band: op.band });
            cur = { x: m.x, y: m.y, z: m.z };
          }
        }
      }
    }
    this.segs = segs;
  };
  Sim.prototype.play = function (speed) {
    cancelAnimationFrame(this.raf);
    this.t0 = performance.now(); this.speed = speed || 1; this.done = false;
    const lab = document.getElementById('simLab');
    const total = this.machine === 'mill' ? 5200 : 6500;
    const dur = total / (this.speed || 1);
    const step = (now) => {
      let p = (now - this.t0) / dur;
      if (p >= 1) { p = 1; this.done = true; }
      this.draw(p);
      if (lab) lab.innerHTML = this.curLabel || '';
      if (!this.done) this.raf = requestAnimationFrame(step);
      else if (lab) lab.innerHTML = '<b style="color:var(--ok)">完成 ✓</b> ' + (this.curLabel || '');
    };
    this.raf = requestAnimationFrame(step);
  };
  Sim.prototype.draw = function (p) {
    if (this.machine === 'mill') this.drawMill(p); else this.drawLathe(p);
  };
  Sim.prototype.drawLathe = function (p) {
    const ctx = this.cv.getContext('2d'); const W = this.cv.width, Hh = this.cv.height;
    const m = 26, cy = Hh / 2;
    const sx = (W - 2 * m) / (this.zMax - this.zMin);
    const sr = (Hh / 2 - m) / this.radMax;
    const PX = (z) => m + (z - this.zMin) * sx;
    const PYt = (r) => cy - r * sr, PYb = (r) => cy + r * sr;
    ctx.clearRect(0, 0, W, Hh);
    // remaining material profile (binned by z)
    const NB = 240; const z0 = this.zMin, z1 = this.zMax; const bw = (z1 - z0) / NB;
    if (!this._rem || this._remKey !== this.cam.material + this.cam.stockDia) { this._rem = new Float32Array(NB).fill(this.stockR); this._remKey = this.cam.material + this.cam.stockDia; }
    const rem = this._rem;
    // determine how many segments to execute by progress p
    const nseg = this.segs.length; const upto = Math.floor(p * nseg); const frac = p * nseg - upto;
    // recompute removal from scratch up to current (stable)
    rem.fill(this.stockR);
    let drilled = 0, curLab = '';
    const apply = (s, f) => {
      // interpolated end point
      const ex = s.from.x + (s.to.x - s.from.x) * f, ez = s.from.z + (s.to.z - s.from.z) * f;
      if (s.kind === 'feed') {
        if (s.drill) { drilled = Math.max(drilled, Math.abs(ez)); }
        else if (Math.abs(s.to.z - s.from.z) > 0.05 && Math.abs(s.to.x - s.from.x) < 0.1) {
          const D = s.to.x; const za = Math.min(s.from.z, ez), zb = Math.max(s.from.z, ez);
          for (let i = 0; i < NB; i++) { const zz = z0 + (i + .5) * bw; if (zz >= za && zz <= zb && D / 2 < rem[i]) rem[i] = D / 2; }
        }
      }
      curLab = s.op + (s.tool ? ' · ' + s.tool : '');
      return { ex, ez, kind: s.kind, drill: s.drill };
    };
    let head = null;
    for (let i = 0; i < upto && i < nseg; i++) head = apply(this.segs[i], 1);
    if (upto < nseg) head = apply(this.segs[upto], frac);
    this.curLabel = curLab;
    // draw remaining stock silhouette
    ctx.beginPath();
    for (let i = 0; i < NB; i++) { const x = PX(z0 + (i + .5) * bw); const y = PYt(rem[i]); if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); }
    for (let i = NB - 1; i >= 0; i--) { const x = PX(z0 + (i + .5) * bw); ctx.lineTo(x, PYb(rem[i])); }
    ctx.closePath(); ctx.fillStyle = 'rgba(52,200,212,.16)'; ctx.fill(); ctx.strokeStyle = 'rgba(52,200,212,.7)'; ctx.lineWidth = 1.4; ctx.stroke();
    // bore (drilled) shown as a dark center slot
    if (drilled > 0 && this.cam.profile.bore) {
      const br = this.cam.profile.bore.dia / 2;
      ctx.fillStyle = 'rgba(21,23,27,.9)';
      ctx.fillRect(PX(-drilled), PYt(br), PX(0) - PX(-drilled), (PYb(br) - PYt(br)));
    }
    // centerline
    ctx.strokeStyle = 'rgba(138,147,160,.5)'; ctx.setLineDash([7, 5]); ctx.beginPath(); ctx.moveTo(m, cy); ctx.lineTo(W - m, cy); ctx.stroke(); ctx.setLineDash([]);
    // chuck hint (left)
    ctx.fillStyle = 'rgba(138,147,160,.25)'; ctx.fillRect(0, m, 9, Hh - 2 * m);
    // tool marker
    if (head) {
      const tz = PX(head.ez), tr = head.drill ? 0 : head.ex / 2;
      const ty = head.drill ? cy : PYt(tr) - 2;
      ctx.fillStyle = head.kind === 'feed' ? '#f0a838' : '#8a93a0';
      ctx.beginPath();
      if (head.drill) { ctx.moveTo(PX(head.ez), cy); ctx.lineTo(PX(head.ez) - 7, cy - 6); ctx.lineTo(PX(head.ez) - 7, cy + 6); }
      else { ctx.moveTo(tz, ty); ctx.lineTo(tz - 6, ty - 11); ctx.lineTo(tz + 6, ty - 11); }
      ctx.closePath(); ctx.fill();
    }
    // legend
    ctx.font = '11px IBM Plex Mono, monospace'; ctx.fillStyle = '#8a93a0';
    ctx.fillText('◄ 卡盘 chuck    自由端 Z0 ►', W - 210, Hh - 8);
  };
  Sim.prototype.drawMill = function (p) {
    const ctx = this.cv.getContext('2d'); const W = this.cv.width, Hh = this.cv.height;
    // pick the op (band) being formed based on progress across all segs
    const segs = this.segs; const nseg = segs.length; const upto = Math.floor(p * nseg);
    // find current band
    let band = null, curOp = '';
    for (let i = 0; i <= upto && i < nseg; i++) { if (segs[i].band) band = segs[i].band; curOp = segs[i].op; }
    if (!band) band = (this.cam.ops[0] && this.cam.ops[0].band) || { Rcorner: 4, flatDist: 3.4 };
    const cx = W / 2, cy = Hh / 2 + 6, R = Math.min(W, Hh) * 0.32;
    const scale = R / band.Rcorner;
    ctx.clearRect(0, 0, W, Hh);
    // stock circle
    ctx.beginPath(); ctx.arc(cx, cy, band.Rcorner * scale, 0, 7); ctx.strokeStyle = 'rgba(138,147,160,.5)'; ctx.lineWidth = 1.2; ctx.setLineDash([5, 5]); ctx.stroke(); ctx.setLineDash([]);
    // collect cut flats up to progress: each 'flatcut' at angle a (deg) -> flat normal pointing up (+Z) when A=a, i.e. the flat is at machine top; in cross-section we place flat at world angle = -a (rotating part). We draw chord perpendicular to direction (angle).
    const flats = [];
    let curA = 0;
    for (let i = 0; i <= upto && i < nseg; i++) {
      const s = segs[i]; if (s.kind === 'rot') curA = s.a; else if (s.kind === 'flatcut') flats.push(curA);
    }
    // hexagon fill (remaining solid) approximated by intersecting half-planes for each cut flat
    // draw remaining solid as the stock circle clipped by each flat (flat at distance flatDist along angle -a)
    ctx.save();
    ctx.beginPath(); ctx.arc(cx, cy, band.Rcorner * scale, 0, 7); ctx.clip();
    // start with full disc fill
    ctx.fillStyle = 'rgba(52,200,212,.15)'; ctx.fillRect(0, 0, W, Hh);
    ctx.restore();
    // overlay: cut away outside each flat (draw background-colored wedge beyond flat line)
    for (const a of flats) {
      const ang = (-a) * Math.PI / 180; // part rotation
      const nx = Math.sin(ang), ny = -Math.cos(ang); // flat faces 'up' direction in machine; map
      const fx = cx + nx * band.flatDist * scale, fy = cy + ny * band.flatDist * scale;
      // draw a big rectangle on the far side of the flat line to "remove" material there
      const tx = -ny, tyv = nx; // tangent
      const big = R * 3;
      ctx.beginPath();
      ctx.moveTo(fx + tx * big, fy + tyv * big);
      ctx.lineTo(fx - tx * big, fy - tyv * big);
      ctx.lineTo(fx - tx * big + nx * big, fy - tyv * big + ny * big);
      ctx.lineTo(fx + tx * big + nx * big, fy + tyv * big + ny * big);
      ctx.closePath();
      ctx.fillStyle = '#1c1f25'; ctx.fill();
      // flat edge line
      ctx.beginPath(); ctx.moveTo(fx + tx * big, fy + tyv * big); ctx.lineTo(fx - tx * big, fy - tyv * big);
      ctx.strokeStyle = 'rgba(52,200,212,.8)'; ctx.lineWidth = 1.4; ctx.stroke();
    }
    // current end mill (top), rotating indicator
    const toolR = (this.cam.toolD ? this.cam.toolD / 2 : 3) * scale;
    const ty = cy - band.Rcorner * scale - toolR - 6 + (p < 1 ? Math.max(0, (1 - (p * nseg - upto))) * 0 : 0);
    ctx.beginPath(); ctx.arc(cx, cy - band.Rcorner * scale - toolR - 4, toolR, 0, 7); ctx.fillStyle = 'rgba(240,168,56,.85)'; ctx.fill();
    ctx.strokeStyle = '#f0a838'; ctx.stroke();
    // labels
    ctx.font = '12px IBM Plex Mono, monospace'; ctx.fillStyle = '#8a93a0';
    ctx.fillText(`截面 cross-section · 对边 ${band.flat || band.acrossFlats || (band.flatDist * 2).toFixed(2)} · 已铣 ${flats.length} 面`, 14, 20);
    this.curLabel = curOp + ' · A=' + curA.toFixed(0) + '°';
    ctx.fillStyle = '#5a6270'; ctx.fillText('A 轴分度 4th-axis index', W - 190, Hh - 10);
  };

  /* ---------------- ③ PDF (drawing + process sheet) ---------------- */
  async function loadPdf() {
    panePdf.innerHTML = `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px">
      <button class="btn" id="pdfGen" style="padding:9px 16px">⟳ 生成 PDF（图纸 + 工艺单）</button>
      <button class="ghost" id="pdfDl" style="padding:9px 14px" disabled>⤓ 下载 PDF</button></div>
      <div class="warnbox">PDF 为<b>光栅(位图)版</b>，用于在线预览与打印；如需在 CAD 中继续编辑请使用<b>矢量的 DXF / SVG</b>。</div>
      <div id="pdfHost"><div class="empty" style="font-family:var(--mono)">点击上方按钮生成预览</div></div>`;
    $('#pdfGen').onclick = genPdf;
  }
  async function genPdf() {
    const host = $('#pdfHost'); host.innerHTML = '<div class="empty" style="font-family:var(--mono)">渲染中…（图纸 + 工艺单）</div>';
    try {
      // ensure process plan loaded
      if (!state.plan) { const r = await fetch(`/api/process/${state.job.id}?${qs()}`); const d = await r.json(); state.plan = d.plan; }
      // page 1: drawing
      const pg1 = await H.svgToJpegBytes(state.job.svg, 2.2);
      // page 2: process sheet rendered to canvas
      const pg2 = await renderProcessSheet(state.plan);
      const pdf = H.buildPdfMulti([pg1, pg2]);
      const blob = new Blob([pdf], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      host.innerHTML = `<div class="pdfwrap"><iframe src="${url}#toolbar=1"></iframe></div>`;
      const dl = $('#pdfDl'); dl.disabled = false; dl.onclick = () => H.download(blob, `${state.job.name}_图纸+工艺.pdf`);
      H.toast('PDF 已生成');
    } catch (e) { host.innerHTML = `<div class="safety bad">生成失败：${H.esc(e.message)}</div>`; }
  }
  function renderProcessSheet(p) {
    // draw an A4-portrait-ish process sheet on a white canvas; canvas renders CJK via browser fonts
    const W = 1190, Hh = 1684; const cv = document.createElement('canvas'); cv.width = W; cv.height = Hh;
    const c = cv.getContext('2d'); c.fillStyle = '#fff'; c.fillRect(0, 0, W, Hh);
    c.strokeStyle = '#222'; c.lineWidth = 2; c.strokeRect(24, 24, W - 48, Hh - 48);
    let y = 70;
    c.fillStyle = '#111'; c.font = 'bold 34px "Microsoft YaHei","PingFang SC",sans-serif';
    c.fillText('机械加工工艺卡 · Process Sheet', 48, y); y += 14;
    c.strokeStyle = '#888'; c.lineWidth = 1; c.beginPath(); c.moveTo(48, y); c.lineTo(W - 48, y); c.stroke(); y += 36;
    c.font = '20px "Microsoft YaHei","PingFang SC",sans-serif'; c.fillStyle = '#222';
    const info = [`零件 Part: ${p.part}`, `材料 Material: ${p.material.name}`, `毛坯 Stock: ⌀${p.stock.dia} × ${p.stock.len} mm`,
      `估重 Mass: ${p.massG} g`, `通用公差: ${p.generalTol}`];
    info.forEach((t) => { c.fillText(t, 48, y); y += 30; });
    y += 10;
    const section = (title) => { c.fillStyle = '#0a7'; c.font = 'bold 22px "Microsoft YaHei",sans-serif'; c.fillText(title, 48, y); y += 10; c.strokeStyle = '#0a7'; c.beginPath(); c.moveTo(48, y); c.lineTo(W - 48, y); c.stroke(); y += 28; c.fillStyle = '#222'; c.font = '18px "Microsoft YaHei",sans-serif'; };
    section('工艺路线 Process Route');
    p.route.forEach((r) => { c.fillStyle = '#111'; c.font = 'bold 18px "Microsoft YaHei",sans-serif'; c.fillText(`${r.no}  ${r.name}`, 56, y); c.fillStyle = '#555'; c.font = '15px "Microsoft YaHei",sans-serif'; c.fillText(`[${r.machine}]`, 360, y); y += 24; c.fillStyle = '#333'; c.font = '16px "Microsoft YaHei",sans-serif'; y = wrapDraw(c, r.detail, 72, y, W - 130, 22) + 14; });
    y += 8; section('公差建议 Tolerances');
    c.font = '17px "Microsoft YaHei",sans-serif';
    p.tolRows.forEach((t) => { c.fillStyle = '#111'; c.fillText(t.item, 56, y); c.fillStyle = '#06c'; c.font = 'bold 17px "IBM Plex Mono",monospace'; c.fillText(t.tol, 330, y); c.fillStyle = '#555'; c.font = '15px "Microsoft YaHei",sans-serif'; c.fillText(t.note, 470, y); c.font = '17px "Microsoft YaHei",sans-serif'; y += 26; });
    y += 8; section('表面粗糙度 Surface Finish');
    p.finish.forEach((f) => { c.fillStyle = '#111'; c.fillText(f.surf, 56, y); c.fillStyle = '#06c'; c.fillText(f.ra, 470, y); y += 26; });
    y += 16; c.fillStyle = '#a00'; c.font = '15px "Microsoft YaHei",sans-serif';
    wrapDraw(c, '※ 本工艺卡为基于几何特征的建议值，须按实际装配、配合与图纸要求复核后执行。', 48, y, W - 96, 22);
    // to jpeg bytes
    const dataURL = cv.toDataURL('image/jpeg', 0.92); const b64 = dataURL.split(',')[1]; const bin = atob(b64);
    const bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return { bytes, w: W, h: Hh };
  }
  function wrapDraw(c, text, x, y, maxW, lh) {
    const words = String(text).split(''); let line = '', yy = y;
    for (const ch of words) { if (c.measureText(line + ch).width > maxW) { c.fillText(line, x, yy); line = ch; yy += lh; } else line += ch; }
    if (line) { c.fillText(line, x, yy); }
    return yy;
  }

  /* ---------------- modal wiring ---------------- */
  function open(job) {
    state.job = job; state.plan = null; state.cam = null;
    $('#camPn').textContent = job.name; $('#camTag').textContent = 'CAM · 工艺与编程';
    switchTab('proc');
    modal.classList.add('show');
  }
  function close() { if (state.anim) cancelAnimationFrame(state.anim.raf); modal.classList.remove('show'); }
  function switchTab(name) {
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('on', t.dataset.pane === name));
    paneProc.classList.toggle('on', name === 'proc'); paneProg.classList.toggle('on', name === 'prog'); panePdf.classList.toggle('on', name === 'pdf');
    if (name === 'proc' && !state.plan) loadProc();
    else if (name === 'proc') renderProc(state.plan);
    else if (name === 'prog') loadProg();
    else if (name === 'pdf') loadPdf();
  }
  document.querySelectorAll('.tab').forEach((t) => t.onclick = () => switchTab(t.dataset.pane));
  $('#camClose').onclick = close;
  modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && modal.classList.contains('show')) close(); });

  window.openCamPanel = open;
})();
