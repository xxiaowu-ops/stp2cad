'use strict';
const { test, expect } = require('@playwright/test');
const path = require('path');
const fs = require('fs');

const GOLDEN = path.join(__dirname, '..', 'test', 'fixtures', 'golden.stp');
const GOLDEN_BUF = fs.readFileSync(GOLDEN);

// 损坏 STEP：CARTESIAN_POINT 缺坐标表 → parseStep 解析该面时抛错 → 该文件 ok:false（不影响同批成功件）
const BROKEN = `ISO-10303-21;
DATA;
#10=ADVANCED_FACE('',(#11),#12,.T.);
#11=FACE_OUTER_BOUND('',#13,.T.);
#12=PLANE('',#30);
#13=EDGE_LOOP('',(#14));
#14=ORIENTED_EDGE('',*,*,#15,.T.);
#15=EDGE_CURVE('',#16,#17,#18,.T.);
#16=VERTEX_POINT('',#19);
#17=VERTEX_POINT('',#20);
#18=LINE('',#19,#21);
#19=CARTESIAN_POINT('');
#20=CARTESIAN_POINT('',(1.,0.,0.));
#21=VECTOR('',#22,1.);
#22=DIRECTION('',(1.,0.,0.));
#30=AXIS2_PLACEMENT_3D('',#19,#22,#22);
ENDSEC;
END-ISO-10303-21;`;

// 屏蔽 Google Fonts（离线/加速），并收集未捕获页面错误
test.beforeEach(async ({ page }) => {
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
});

async function uploadAndGenerate(page, files) {
  await page.setInputFiles('#picker', files);
  await expect(page.locator('#genBtn')).toBeEnabled();   // FileReader 读完 → 就绪
  await page.click('#genBtn');
}

test('P2-1 打开 / → 无未捕获错误，页头第一角·mm 与上传区可见', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  await expect(page.locator('.tb-cell', { hasText: '第一角' })).toBeVisible();
  await expect(page.locator('.tb-cell', { hasText: 'mm' }).first()).toBeVisible();
  await expect(page.locator('#drop')).toBeVisible();
  expect(errors, '不应有未捕获页面错误').toEqual([]);
});

test('P2-2 上传黄金件并生成 → 结果卡含 SVG、比例 2:1、包络 20×20×30', async ({ page }) => {
  await page.goto('/');
  await uploadAndGenerate(page, GOLDEN);
  const card = page.locator('.card').first();
  await expect(card.locator('.sheet svg')).toBeVisible();
  await expect(card.locator('.scale')).toHaveText('2:1');
  await expect(card.locator('.dimrow')).toContainText('20×20×30');
});

test('P2-3 导出 SVG → 触发下载', async ({ page }) => {
  await page.goto('/');
  await uploadAndGenerate(page, GOLDEN);
  await expect(page.locator('.card .sheet svg')).toBeVisible();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.click('.exp[data-act="svg"]'),
  ]);
  expect(download.suggestedFilename()).toMatch(/\.svg$/);
});

test('P2-4 移动视口(≤560px) → 隐藏次要格、无横向溢出', async ({ page }) => {
  await page.setViewportSize({ width: 520, height: 840 });
  await page.goto('/');
  await expect(page.locator('.tb-cell.hideS').first()).toBeHidden();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  expect(overflow, '不应横向溢出').toBeFalsy();
});

test('P2-5 键盘可达拖放区 → a11y 属性齐全 + Enter 触发文件选择', async ({ page }) => {
  await page.goto('/');
  const drop = page.locator('#drop');
  // a11y 契约: 可聚焦按钮 + 无障碍标签
  await expect(drop).toHaveAttribute('role', 'button');
  await expect(drop).toHaveAttribute('tabindex', '0');
  await expect(drop).toHaveAttribute('aria-label', /.+/);
  // 埋点监听 picker.click（比 OS 级 filechooser 对话框在无头环境更稳定, 验证同一行为）
  await page.evaluate(() => {
    window.__pick = 0;
    document.getElementById('picker').addEventListener('click', () => { window.__pick++; });
  });
  await drop.focus();
  expect(await page.evaluate(() => document.activeElement && document.activeElement.id)).toBe('drop');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.__pick > 0, { timeout: 5000 });
  expect(await page.evaluate(() => window.__pick)).toBeGreaterThan(0);
});

test('P2-6 空态 → 结果区占位可见、批量条隐藏', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#results .empty')).toBeVisible();
  await expect(page.locator('#batch')).toBeHidden();
});

test('P2-7 混合上传 → 损坏件出失败卡，不影响成功卡', async ({ page }) => {
  await page.goto('/');
  await uploadAndGenerate(page, [
    { name: 'golden.stp', mimeType: 'application/step', buffer: GOLDEN_BUF },
    { name: 'broken.stp', mimeType: 'application/step', buffer: Buffer.from(BROKEN) },
  ]);
  await expect(page.locator('.card.fail')).toHaveCount(1);
  await expect(page.locator('.card:not(.fail)')).toHaveCount(1);
  await expect(page.locator('.card.fail')).toContainText('broken');
});
