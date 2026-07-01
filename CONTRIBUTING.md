# 贡献指南 / Contributing

感谢参与 **stp2cad**（STP → 2D 国标工程图 & CAM 生成器）。本项目零第三方运行时依赖（Playwright 仅 devDependency），Node ≥ 22.5。

## 提 issue

- **提需求**：Issues → New issue → 「提需求」，填类型 / 想要什么 / 为什么。
- **报 bug**：选「报bug」，**务必附复现步骤 + 运行环境**（OS / Node 版本 / 网页还是 CLI），最好带输入 STP 文件。
- 不支持空白 issue，请走模板。

## 提 PR 的流程

1. 从 `master` 开分支，命名：`feat/xxx`（新功能）/ `fix/xxx`（修 bug）/ `docs/xxx`（文档）/ `refactor/xxx`。
2. 本地先跑绿测试再提：
   ```bash
   npm test        # node:test 单元/集成/持久化（21）
   npm run e2e      # Playwright E2E（7，需先 npx playwright install chromium）
   ```
3. 提 PR，按模板填**改动描述 / 关联 issue / 自检清单 / 测试证据**四件套。
4. **CI 全绿 + 至少 1 人评审通过**才可合并（见 `仓库协作设置指引.md`）。

## 代码红线（评审会卡）

- 禁 mock / 硬编码占位 / 静默兜底 / `TODO` 假实现；后端与数据层数据必须真实。
- 语义层（配置/凭据/身份）缺值即 `throw`，不兜底跑通。
- 改产物（引擎/接口/前端）须同步文档（README / stp2cad-prd/output 规格）。
- 复杂零件自动标注可能不全——改标注逻辑须附出图截图对比。

## 本地起步

```bash
node server/index.js            # 网页版 http://localhost:3000
node tools/convert.js x.stp     # 命令行出 SVG+DXF+PDF
```
