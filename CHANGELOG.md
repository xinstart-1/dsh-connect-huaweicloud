# 变更记录

## 0.2.1 — 2026-12-14

修「扫码登录完一个账号，再登录第二个，弹出来还是第一个账号的授权页」。

### 修复

- 根因是华为云 IAM 的 SSO 会话存在浏览器 Cookie（`IAMIdentity` + CAS 票据）里：只要它还活着，
  `authui/v1/oauth2/authorize` 就不问账号，直接给上一次登录的那个人签一张新授权码。
  插件原来每次都直接打开授权页，所以第二个账号永远登不进去。
- 现在「登录添加账号」在**已有账号时自动按换账号走**：先绕一跳 IAM 自己的登出链
  `id1.cloud.huawei.com/AMW/logout?service=<authui/logout?service=<登录页>>`（IAM 前端
  `logout()` 用的就是这条），会话清掉后再回到同一套 PKCE 参数，`state` 与 `redirect_uri` 不变。
  实测该链逐跳 302，最终停在登录页（HTTP 200）。
- 第一个账号（账号列表为空）仍走原来的直连登录页，不会白白清掉用户已经登录的会话。
  登录进行中的提示会区分「请在浏览器里完成登录」与「已退出上一个账号，请登录要添加的那个」。

## 0.2.0 — 2026-12-14

兼容 DSH 0.3.0-rc.2（当前桌面版），并合入 0.0.26~0.0.40 的功能改动。

### 兼容

- 开发依赖全部升到 0.3.0-rc.2：dsh-llm / dsh-llm-pi-ai / dsh-client-* 为 0.3.0-rc.2，
  @earendil-works/pi-ai 1.9.0，cordis 4.2.0，schemastery 3.20.0。
  在 0.3.0-rc.2 上 tsc 零错误、gate 全绿。
- dsh.client.inject 补 @deepseek-ai/dsh-client-ui-settings（settings.section 槽位的声明方）。
- engines.dsh 维持 >=0.2.1-rc.1 <0.4.0-0：0.3.0-rc.2 在范围内，旧版 0.2.x 也照旧可用。
- 逐条核对了 v0.2.2-rc.1 → v0.3.0-rc.2 的升级指南：pi-ai 1.8/1.9 的目录与请求默认值变更
  只影响 pi-ai 内置目录模型；本插件用 createProvider 自建目录、显式声明 thinkingLevelMap，
  不读内置目录，无需迁移。React 19 的移除项（defaultProps / findDOMNode / 字符串 ref）
  在本插件浏览器半边里均未使用。

### 修复

- scripts/smoke-client.mjs 的槽位断言过期：输入框旁的积分读数新增了第三个槽位
  conversation.input.right（id 为 dsh-connect-huaweicloud-credits），旧断言要求「恰好 2 个槽位、
  且 id 必须等于包名」，把这项新功能判成失败。改为断言 3 个槽位，并把 id 校验限定在
  settings.* 槽位（设置页与图标必须同 id 才能挂进同一节）。

### 功能（0.0.26 ~ 0.0.40）

- 每日签到：订阅面 POST /v1/subscription/bonus/claim，V11 签名、幂等；登录与 STS 续期后触发，
  另有 10 分钟一次的跨天巡检。
- 云端额度通道：果办客户端没开也能读到积分（src/host/cloud-quota.ts）。
- 输入框旁常驻积分读数（果办 · N积分），按会话模型做 provider 门控。
- 目录改读果办客户端的 /api/maas-models，倍率贴进模型名。
- 思考档位压到上游真有的三档：Off / Medium / High。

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
