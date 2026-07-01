'use strict';
/*
 * STP → 2D 工程图 命令行工具
 * 用法:
 *   node tools/convert.js <文件.stp> [--material 铝] [--name 名称] [--out 输出目录] [--no-pdf]
 * 输出: 同名 .svg + .dxf (+ .pdf, 若已装 @playwright/test 浏览器)
 */
const fs = require('fs');
const path = require('path');
const { parseStep } = require('../engine/stepParser');
const { renderSVG } = require('../engine/drawing');
const { toDXF } = require('../engine/dxf');

function opt(flag, def) { const i = process.argv.indexOf(flag); return i >= 0 ? process.argv[i + 1] : def; }

const src = process.argv[2];
if (!src || src.startsWith('--') || !fs.existsSync(src)) {
  console.error('用法: node tools/convert.js <文件.stp> [--material 铝] [--name 名称] [--out 目录] [--no-pdf]');
  process.exit(1);
}
const outDir = opt('--out', path.dirname(path.resolve(src)));
fs.mkdirSync(outDir, { recursive: true }); // 输出目录不存在则创建
const base = path.basename(src).replace(/\.(stp|step)$/i, '');
const material = opt('--material', '');
const name = opt('--name', base);

const content = fs.readFileSync(src, 'utf8');
const geom = parseStep(content);
const r = renderSVG(geom, { title: name, material, code: geom.productName || '' });
const dxf = toDXF(geom);

const svgPath = path.join(outDir, base + '.svg');
const dxfPath = path.join(outDir, base + '.dxf');
fs.writeFileSync(svgPath, r.svg);
fs.writeFileSync(dxfPath, dxf);
console.log('单位=' + geom.unit, '| 包围盒=' + geom.bbox.size.map((x) => +x.toFixed(2)).join('×'), '| 比例=' + r.scale);
console.log('✓ SVG:', svgPath);
console.log('✓ DXF:', dxfPath);

(async () => {
  if (process.argv.includes('--no-pdf')) return;
  let chromium;
  try { ({ chromium } = require('@playwright/test')); } catch { console.log('（跳过 PDF：未装 @playwright/test，可 npm i -D @playwright/test && npx playwright install chromium-headless-shell）'); return; }
  const pdfPath = path.join(outDir, base + '.pdf');
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>@page{size:A3 landscape;margin:0}html,body{margin:0;padding:0}svg{width:420mm;height:297mm;display:block}</style></head><body>${r.svg}</body></html>`;
  const b = await chromium.launch();
  const pg = await b.newPage();
  await pg.setContent(html, { waitUntil: 'load' });
  await pg.pdf({ path: pdfPath, width: '420mm', height: '297mm', printBackground: true, pageRanges: '1' });
  await b.close();
  console.log('✓ PDF:', pdfPath);
})().catch((e) => { console.error('PDF 生成失败:', e.message); });
