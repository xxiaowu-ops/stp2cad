'use strict';
const { defineConfig, devices } = require('@playwright/test');

// E2E（P2）：拉起真实零依赖服务（内存 SQLite 隔离），chromium 无头跑上传→出图→导出流程。
module.exports = defineConfig({
  testDir: './e2e',
  timeout: 30000,
  expect: { timeout: 8000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:3210',
    headless: true,
    trace: 'off',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'node server/index.js',
    port: 3210,
    reuseExistingServer: false,
    timeout: 20000,
    env: { PORT: '3210', STP2CAD_DB: ':memory:' },
  },
});
