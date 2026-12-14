# 变更记录

## 0.1.0 — 2026-12-14

适配 DSH 0.3.0-rc.1，并补齐「浏览器半边」的装配自检。

### 兼容

- `engines.dsh` 从 `>=0.2.1-rc.1 <0.3.0-0` 放宽到 `>=0.2.1-rc.1 <0.4.0-0`。
  旧范围会让 0.3.0 的预检（`plugin-compatibility.ts`）直接把插件判为不兼容而拒绝加载——
  症状是「装上了但设置里没有这一页、模型选择器里也没有 officeace」。
- `@deepseek-ai/dsh-llm` / `dsh-llm-pi-ai` 的 peer 范围同步放宽到 `<0.4.0-0`。
- `REQUEST_IMAGE_BUDGETS` 补 `requestImageBudgetCount: 20`：0.3.0 把它从可选改成了
  `ResolvedPiAiProviderProfile` 的必填字段，缺了 typecheck 直接报 TS2741。
- 开发依赖升到 0.3.0-rc.1 全家桶（cordis 4.2.0 / schemastery 3.20.0 / pi-ai 1.9.0）。
- `dsh.client.inject` 补 `@deepseek-ai/dsh-client-ui-settings`：设置页的 `settings.section`
  槽位由它声明，0.3.0 把它拆成了独立包。

### 修复

- **Windows 上 4 项测试必红**：`src/client/bundle.js` 的静态检查按 `\n` 切行构造坏样本，
  `core.autocrlf=true` 检出成 CRLF 后 `source.replace('var CSS = [\n', …)` 匹配不到，
  「十六进制/rgb() 色值被抓住」两个用例直接判为样本构造失败。新增 `.gitattributes`
  （`* text=auto eol=lf`）并把工作区 55 个文本文件统一转成 LF。

### 新增

- `scripts/smoke-client.mjs`：在 Node 里用替身 `ctx` 跑一遍浏览器半边的 `apply()`，
  断言文案用对象重载注册、两个槽位都注册、组件是函数。静态检查挡不住「宿主 API 换了形状」，
  这个能。已进 `scripts/gate.mjs`。
- `pnpm-workspace.yaml`：`verifyDepsBeforeRun: false`。否则 `pnpm run typecheck` 会先跑一次
  install，而 install 因 `ERR_PNPM_IGNORED_BUILDS` 非 0 退出，导致**所有** npm script 都失败。

## 0.0.5 — 2026-11-XX

设置页对齐 workbuddy 版式；部署脚本堵住「client 已更新但版本号还是旧」的漏洞。
