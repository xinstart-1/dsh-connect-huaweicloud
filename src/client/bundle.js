/**
 * 浏览器半侧：果办 OfficeAce 的设置页。
 *
 * 职责：经宿主的两条路由读状态、发白名单动作，把账号池、登录相位与桌面端探测结果
 * 画出来；本文件不直接访问华为云，也不接触任何令牌。
 * 依赖：`ctx.slots`（回调晚执行）、`ctx.locale`（文案注册与绑定）、宿主提供的 `react`。
 * 不变量：只请求 STATUS_PATH 与 ACTION_PATH；轮询与登录探测都可取消；字段名以
 * `src/types.ts` 的 `StatusSnapshot` 为准，写错不会报错、只会静默显示空白。
 *
 * 版式按 WorkBuddy 桌面应用的设置窗口重排：页头（图标 + 标题 + 简介 + 下分隔线），
 * 其下每类设置是「一行小标题 + 一张圆角卡片」，卡片内每行左标签、右控件，行间 1px
 * 分隔线。布尔项用胶囊开关，列表项的勾选用勾选框。
 */

(function bootstrapHuaweicloudClient() {
  var BUNDLE_NAME = 'dsh-connect-huaweicloud';
  var PROVIDER_ID = 'officeace';
  var STATUS_PATH = '/plugins/dsh-connect-huaweicloud/status';
  var ACTION_PATH = '/plugins/dsh-connect-huaweicloud/action';
  /** 设置页与图标的公共 id：两者必须相等，宿主才会把图标放进这一节。 */
  var SECTION_ID = BUNDLE_NAME;
  /** 登录进行中的探测间隔；登录流程本身是秒级的。 */
  var LOGIN_POLL_MS = 1500;

  /**
   * 版式：左侧板块导航 + 右侧内容，取的是宿主设置窗口自己的切换视图（用户截图）。
   *
   * 骨架：
   *
   * - 页头占满整行（图标 + 标题 + 一句状态摘要），下方一条 1px 分隔线，不套卡片；
   * - 分隔线下面是两栏：左边一条竖排板块导航，右边只渲染当前板块；
   * - 导航是一块 10px 圆角的浅色底，选中项用 `bg-layer-1` 抬起来（明主题即纯白），
   *   未选中项只有文字；键盘 ← → ↑ ↓ / Home / End 可切换；
   * - 当前板块 = 一行标题 + 一张卡片；卡片 10px 圆角、1px 描边，底色比页面深一档；
   * - 卡片内每行「左标签、右控件」两端对齐，行间 1px 分隔线只在卡片内部；
   * - 布尔项是胶囊开关，列表项的「选哪些」仍是勾选框——两者语义不同，不混用。
   *
   * 取色只用别名词汇，不写字面色值。几处容易踩坑的地方记在这里：
   *
   * - 宿主明主题下 `bg-layer-1/2/3` **取值相同（都是纯白）**，拿 `bg-layer-2`
   *   当卡片底色会得到「白底白卡」，只剩描边。所以卡片与导航底色用
   *   `bg-multi-select`（明 #f5f6f7 / 暗 #2c2c2e），靠它把选中项衬出来。
   * - 开关滑块用 `switch-thumb`：它是壳层唯一为「滑块」准备的颜色，明主题白、
   *   暗主题灰，恰好与 `brand-primary`（明近黑 / 暗近白）的轨道互为正反色。
   * - 「已连接」的那个绿点用 `state-success-primary`，动作失败的提示用
   *   `state-error-primary`，都不自己调颜色。
   */

  var CSS = [
    '.dshc-root{display:flex;flex-direction:column;gap:18px;min-width:0;font-size:13px;line-height:18px;color:var(--dsw-alias-label-primary)}',
    '.dshc-root *{box-sizing:border-box}',

    /* 页头：图标 + 标题（含版本号）+ 状态摘要，底下一条分隔线。 */
    '.dshc-head{display:grid;grid-template-columns:auto minmax(0,1fr);column-gap:10px;row-gap:2px;align-items:center;padding-bottom:20px;border-bottom:1px solid var(--dsw-alias-border-l1)}',
    '.dshc-head-icon{grid-row:1;display:flex;align-items:center;justify-content:center;width:32px;height:32px;border-radius:9px;background:var(--dsw-alias-bg-multi-select);color:var(--dsw-alias-label-secondary)}',
    '.dshc-title{margin:0;font-size:17px;line-height:24px;font-weight:600;grid-row:1;min-width:0;display:flex;align-items:center;gap:8px}',
    '.dshc-version{font-size:11px;line-height:18px;font-weight:400;color:var(--dsw-alias-label-tertiary)}',
    '.dshc-desc{grid-column:1/-1;margin:6px 0 0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}',

    /* 单栏：顶部一行横向板块导航，下面当前板块的内容；窗口窄了导航自动折行。 */
    '.dshc-body{display:flex;flex-direction:column;gap:16px;min-width:0}',
    /* 导航是「下划线标签页」：文字等分铺满一行，选中项用品牌色下划线，线压在下边框上。 */
    '.dshc-nav{display:flex;flex-direction:row;flex-wrap:wrap;justify-content:space-between;gap:0 18px;padding:0 2px;border-bottom:1px solid var(--dsw-alias-border-l1)}',
    '.dshc-nav-item{display:flex;align-items:center;height:32px;padding:0 1px;border:0;border-bottom:2px solid transparent;margin-bottom:-1px;background:transparent;font:inherit;font-size:13px;line-height:18px;font-weight:400;color:var(--dsw-alias-label-secondary);text-align:center;cursor:pointer;white-space:nowrap;transition:color .12s ease,border-color .12s ease}',
    '.dshc-nav-item:hover{color:var(--dsw-alias-label-primary)}',
    '.dshc-nav-item[aria-selected="true"]{border-bottom-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-label-primary);font-weight:500}',
    '.dshc-nav-item:focus-visible{outline:2px solid var(--dsw-alias-link);outline-offset:1px}',
    '.dshc-pane{min-width:0;display:flex;flex-direction:column;gap:8px}',
    '.dshc-pane-title{margin:0;font-size:14px;line-height:20px;font-weight:600;color:var(--dsw-alias-label-primary)}',

    /* 动作结果：成功用次级文字，失败用状态红。 */
    '.dshc-notice{margin:0;font-size:12px;line-height:17px;color:var(--dsw-alias-label-secondary)}',
    '.dshc-notice[data-tone="warn"]{color:var(--dsw-alias-state-error-primary)}',

    /* 卡片：当前板块的行都装在这一张里。 */
    '.dshc-card{display:flex;flex-direction:column;min-width:0;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-multi-select);overflow:hidden}',
    /* 卡片内相邻两行之间画线；线在卡片内部，卡片外不出现。 */
    '.dshc-card>*+*{border-top:1px solid var(--dsw-alias-border-l1)}',

    /* 账号页里的分组：只加一行小标题，行与行之间的线由下面的规则补。 */
    '.dshc-group{display:flex;flex-direction:column;min-width:0}',
    '.dshc-group-title{padding:10px 14px 0;font-size:11px;line-height:17px;font-weight:500;color:var(--dsw-alias-label-tertiary)}',
    '.dshc-group .dshc-row+.dshc-row{border-top:1px solid var(--dsw-alias-border-l1)}',

    /* 模型目录：两列卡片，右上角勾选框决定它出不出现于 DSH 的选择器。 */
    '.dshc-card[data-layout="grid"]{padding:8px}',
    '.dshc-models{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}',
    '.dshc-model{position:relative;display:flex;flex-direction:column;gap:2px;min-width:0;padding:9px 11px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);font:inherit;text-align:left;cursor:pointer;transition:border-color .12s ease,background .12s ease}',
    '.dshc-model:hover:not(:disabled){border-color:var(--dsw-alias-brand-primary)}',
    '.dshc-model:disabled{opacity:.55;cursor:default}',
    '.dshc-model[data-enabled="false"] .dshc-model-name{color:var(--dsw-alias-label-tertiary);font-weight:400}',
    '.dshc-model[data-enabled="false"] .dshc-model-meta{color:var(--dsw-alias-label-tertiary)}',
    '.dshc-model:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
    '.dshc-model-name{padding-right:20px;font-size:13px;line-height:18px;font-weight:500;color:var(--dsw-alias-label-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.dshc-model-meta{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-variant-numeric:tabular-nums}',
    '.dshc-model-check{position:absolute;top:8px;right:8px;display:flex;align-items:center;justify-content:center;width:15px;height:15px;border:1px solid var(--dsw-alias-border-l3);border-radius:4px;color:var(--dsw-alias-bg-layer-1)}',
    '.dshc-model-check[data-checked="true"]{border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-brand-primary)}',

    /* 卡片里的行：左标签（可带说明）/ 右控件。 */
    '.dshc-row{display:flex;align-items:center;gap:10px;min-width:0;padding:12px 14px;min-height:48px}',
    '.dshc-row-copy{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1 1 auto}',
    '.dshc-row-label{font-size:13px;line-height:18px;font-weight:500;color:var(--dsw-alias-label-primary)}',
    '.dshc-row-hint{margin:0;font-size:12px;line-height:17px;color:var(--dsw-alias-label-tertiary)}',
    '.dshc-row-aside{display:flex;flex:none;align-items:center;gap:8px}',

    /* 状态点：绿点表示「连着」，灰点表示「没读到」。 */
    '.dshc-dot{display:inline-block;flex:none;width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-label-tertiary)}',
    '.dshc-dot[data-tone="ok"]{background:var(--dsw-alias-state-success-primary)}',

    /* 胶囊开关。 */
    '.dshc-switch{position:relative;flex:none;width:36px;height:20px;padding:0;border:0;border-radius:999px;background:var(--dsw-alias-border-l3);cursor:pointer;transition:background .16s ease}',
    '.dshc-switch::after{content:"";position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:var(--dsw-alias-switch-thumb);box-shadow:0 1px 2px var(--dsw-alias-border-l3);transition:transform .16s ease}',
    '.dshc-switch[data-on="true"]{background:var(--dsw-alias-brand-primary)}',
    '.dshc-switch[data-on="true"]::after{transform:translateX(16px)}',
    '.dshc-switch:disabled{opacity:.4;cursor:default}',
    '.dshc-switch:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}',

    /* 列表行（账号）：勾选框在左，名称与额度一行、状态一行，操作在右。 */
    '.dshc-check{flex:none;width:15px;height:15px;margin:0;accent-color:var(--dsw-alias-brand-primary);cursor:pointer}',
    '.dshc-check:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}',
    '.dshc-acct-head{display:flex;align-items:baseline;justify-content:space-between;gap:8px;min-width:0}',
    '.dshc-name{flex:1 1 auto;min-width:0;font-size:13px;line-height:18px;font-weight:500;color:var(--dsw-alias-label-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    /* 额度贴着名称右端，用小号等宽数字；它不是按钮，所以不抢操作的视觉位置。 */
    '.dshc-quota{flex:none;font-size:11px;line-height:17px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;white-space:nowrap}',
    '.dshc-meta{display:flex;flex-wrap:wrap;align-items:center;gap:6px;font-size:11px;line-height:17px;color:var(--dsw-alias-label-tertiary);min-width:0}',

    /* 提示与链接。 */
    '.dshc-warn{margin:0;font-size:12px;line-height:17px;color:var(--dsw-alias-label-secondary)}',
    '.dshc-link{color:var(--dsw-alias-link);word-break:break-all;font-size:12px}',

    /* 控件：尺寸沿用 WorkBuddy 的按钮，但收紧到卡片行内的高度。 */
    '.dshc-btn{appearance:none;font:inherit;font-size:12px;line-height:18px;min-height:28px;cursor:pointer;border:1px solid var(--dsw-alias-border-l2);border-radius:7px;background:transparent;color:var(--dsw-alias-label-secondary);font-weight:500;padding:4px 10px;white-space:nowrap}',
    '.dshc-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-1)}',
    '.dshc-btn:disabled{opacity:.4;cursor:default}',
    '.dshc-btn[data-tone="danger"]{border-color:transparent;font-weight:400;padding:4px 6px}',
    '.dshc-select{flex:none;font:inherit;font-size:12px;line-height:16px;padding:4px 8px;border-radius:7px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);cursor:pointer;max-width:15em}',
    '.dshc-btn:focus-visible,.dshc-select:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
    '.dshc-badge{display:inline-block;font-size:11px;line-height:17px;padding:0 6px;border-radius:5px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);white-space:nowrap}',
    '.dshc-badge[data-tone="ok"]{color:var(--dsw-alias-label-primary)}',
    '.dshc-badge[data-tone="warn"]{border:1px solid var(--dsw-alias-border-l2)}'
  ].join('');


  var zh = {
    navLabel: '果办 OfficeAce',
    title: '果办 OfficeAce',
    desc: '有客户端就自动读它的登录态；没有就在浏览器里登录一次。多个账号进一张池，可勾选、可切换、失败自动换号。',
    statusLine: '共 {count} 个账号 · 目录 {models} 个模型',

    sectionDesktop: '本机客户端',
    desktopLabel: '客户端状态',
    desktopDetected: '已检测到并读到登录态',
    desktopMissing: '未检测到',
    desktopReasonMissing: '没找到果办客户端的数据目录。可以点下面的「登录添加账号」用浏览器登录，不需要装客户端。',
    desktopReasonUnreadable: '检测到果办客户端，但读不到它的登录态。请在客户端里登录一次，或改用浏览器登录。',
    desktopReasonNoGateway: '果办客户端已登录，但还没接入模型。打开客户端点「模型 → 接入模型」，再回来点「同步本机客户端」。',
    syncLabel: '从客户端读账号',
    syncHint: '只读，不改客户端里的任何登录状态。',
    syncBtn: '同步本机客户端',

    sectionLogin: '登录',
    loginLabel: '浏览器登录',
    loginHint: '打开华为云授权页，登录完成后自动记录这个账号。不装客户端也能用。',
    loginAdd: '登录添加账号',
    loginSync: '同步本机客户端',
    loginCancel: '取消登录',
    loginPreparing: '正在准备登录…',
    loginAwaiting: '请在浏览器里完成华为云登录。没有自动打开？点下面的链接。',
    loginExchanging: '已拿到授权，正在换取凭据…',
    loginDone: '登录成功。',
    loginFailed: '登录失败：{message}',
    loginCancelled: '已取消登录。',
    loginOpenLink: '打开授权页',

    groupAccounts: '账号',
    accountsLabel: '账号列表',
    accountsHint: '勾选表示同意花这个账号的额度。没勾的账号不会被自动选中。',
    colPool: '进池',
    colAccount: '账号',
    colSource: '来源',
    colState: '状态',
    colQuota: '额度',
    colActions: '操作',
    sourceLogin: '浏览器登录',
    sourceImport: '读自客户端',
    sourceImportOauth: '客户端 + 接管续期',
    stateUsable: '可用',
    stateUnusable: '不可用',
    notRenewable: '过期需重登',
    hasGateway: '已接入模型',
    noGateway: '未接入模型',
    test: '测试',
    remove: '删除',
    removeConfirm: '删除这条账号记录？果办客户端里的登录不会受影响。',
    empty: '还没有账号。装过果办客户端就点「同步本机客户端」；没装就点「登录添加账号」。',

    sectionPool: '账号池',
    poolLabel: '启用账号池（失败自动换号）',
    poolHintOff: '关着时只用下面手动选定的那个账号，失败如实报错。',
    poolHintOn: '开着时由排序决定用哪个账号：可用优先 → 快过期先花 → 积分高。',
    poolActiveLabel: '当前使用',
    poolActiveUnknown: '（还没发出请求）',
    poolEmptyMembers: '池里一个账号都没勾。勾选才是「可以花它的额度」的同意。',
    selectLabel: '手动使用哪个账号',
    selectHint: '池关着时生效。',
    selectNone: '（未选定）',

    groupModels: '模型',
    modelsLabel: '可用模型',
    modelsHint: '勾选要出现在 DSH 模型选择器里的模型（已勾选 {checked} / {total}），至少保留一个。',
    modelsEmpty: '目录还是空的：先在「账号」里加一个账号，或去「账号 → 其它」点刷新。',
    modelContext: '上下文 {value}',
    modelOutput: '输出 {value}',
    modelVision: '支持图片',

    sectionOther: '其它',
    quotaLabel: '显示额度读数',
    quotaHint: '额度来自本机客户端控制面；没有客户端时不显示。',
    refreshLabel: '重新读取状态',
    refreshHint: '重新读客户端登录态与模型目录。',
    refresh: '刷新',
    working: '处理中…',

    quotaUnknown: '—',
    quotaValue: '{remaining} / {total}',
    quotaOnlyRemaining: '剩 {remaining}'
  };

  var en = {
    navLabel: 'OfficeAce',
    title: 'OfficeAce (果办)',
    desc: 'Uses the local desktop client when it is signed in; otherwise sign in once in the browser. Multiple accounts share one pool: selectable, switchable, automatic failover.',
    statusLine: '{count} account(s) · {models} model(s) in catalog',

    sectionDesktop: 'Local client',
    desktopLabel: 'Client status',
    desktopDetected: 'Detected, session read',
    desktopMissing: 'Not detected',
    desktopReasonMissing: 'No OfficeAce data directory found. Use "Sign in" below to add an account in the browser — no client needed.',
    desktopReasonUnreadable: 'OfficeAce client found, but its session could not be read. Sign in inside the client once, or use browser sign-in.',
    desktopReasonNoGateway: 'The client is signed in but has no model gateway yet. Open the client, choose Models → Connect model, then click "Sync client".',
    syncLabel: 'Read accounts from client',
    syncHint: 'Read-only. Nothing in the client is modified.',
    syncBtn: 'Sync client',

    sectionLogin: 'Sign in',
    loginLabel: 'Browser sign-in',
    loginHint: 'Opens the Huawei Cloud authorization page and records the account once you finish. Works without the client.',
    loginAdd: 'Sign in to add account',
    loginSync: 'Sync client',
    loginCancel: 'Cancel sign-in',
    loginPreparing: 'Preparing sign-in…',
    loginAwaiting: 'Finish signing in to Huawei Cloud in the browser. Not opened automatically? Use the link below.',
    loginExchanging: 'Authorization received, exchanging for credentials…',
    loginDone: 'Signed in.',
    loginFailed: 'Sign-in failed: {message}',
    loginCancelled: 'Sign-in cancelled.',
    loginOpenLink: 'Open authorization page',

    groupAccounts: 'Accounts',
    accountsLabel: 'Account list',
    accountsHint: 'Checking an account is the consent to spend its quota. Unchecked accounts are never picked automatically.',
    colPool: 'In pool',
    colAccount: 'Account',
    colSource: 'Source',
    colState: 'State',
    colQuota: 'Quota',
    colActions: 'Actions',
    sourceLogin: 'Browser sign-in',
    sourceImport: 'Read from client',
    sourceImportOauth: 'Client + adopted refresh',
    stateUsable: 'Usable',
    stateUnusable: 'Unusable',
    notRenewable: 'Re-sign-in required',
    hasGateway: 'Model gateway ready',
    noGateway: 'No model gateway',
    test: 'Test',
    remove: 'Remove',
    removeConfirm: 'Remove this account record? The sign-in inside the OfficeAce client is not affected.',
    empty: 'No accounts yet. If the OfficeAce client is installed, click "Sync client"; otherwise click "Sign in".',

    sectionPool: 'Account pool',
    poolLabel: 'Enable pool (automatic failover)',
    poolHintOff: 'While off, only the manually selected account below is used; failures are reported as-is.',
    poolHintOn: 'While on, ranking decides: usable first → expiring soon first → higher quota.',
    poolActiveLabel: 'Currently used',
    poolActiveUnknown: '(no request yet)',
    poolEmptyMembers: 'No account is checked. Checking is the consent to spend its quota.',
    selectLabel: 'Account to use',
    selectHint: 'Takes effect while the pool is off.',
    selectNone: '(none selected)',

    groupModels: 'Models',
    modelsLabel: 'Available models',
    modelsHint: 'Checked models appear in the DSH model picker ({checked}/{total} checked); keep at least one.',
    modelsEmpty: 'The catalog is still empty: add an account under Accounts, or reload from Accounts → Other.',
    modelContext: 'context {value}',
    modelOutput: 'output {value}',
    modelVision: 'images',

    sectionOther: 'Other',
    quotaLabel: 'Show quota',
    quotaHint: 'Quota comes from the local client control plane; hidden when no client is running.',
    refreshLabel: 'Reload status',
    refreshHint: 'Re-read the client session and the model catalog.',
    refresh: 'Refresh',
    working: 'Working…',

    quotaUnknown: '—',
    quotaValue: '{remaining} / {total}',
    quotaOnlyRemaining: 'remaining {remaining}'
  };

  var loader = globalThis.__ModuleLoader__;
  if (loader === undefined) return;

  loader.load({
    id: BUNDLE_NAME,
    factory: function factory(require) {
      var React = require('react');
      var h = React.createElement;

      /**
       * 注入一次样式表。
       *
       * 用 `data-plugin-css` 做幂等键而不是 `id`：宿主热重载会重跑 `apply`，
       * 有键就能就地替换文本，不会在 `<head>` 里叠出第二份声明。
       */
      function injectStyleOnce(key, css) {
        if (typeof document === 'undefined') return;
        var existing = document.querySelector('style[data-plugin-css="' + key + '"]');
        if (existing !== null) {
          existing.textContent = css;
          return;
        }
        var tag = document.createElement('style');
        tag.dataset.pluginCss = key;
        tag.textContent = css;
        document.head.appendChild(tag);
      }

      /** 数字读数：拿不到就给破折号，绝不把 `NaN` 印到界面上。 */
      function numberText(value) {
        if (value === undefined || value === null || typeof value !== 'number' || !isFinite(value)) return '—';
        return value.toLocaleString();
      }

      /** 剩余毫秒说成人话；`undefined` 表示没有 STS（只有网关凭据）。 */
      function remainingText(ms) {
        if (typeof ms !== 'number' || !isFinite(ms)) return '—';
        if (ms <= 0) return '0';
        if (ms >= 3600000) return Math.ceil(ms / 3600000) + 'h';
        if (ms >= 60000) return Math.ceil(ms / 60000) + 'm';
        return Math.ceil(ms / 1000) + 's';
      }

      /** 取状态里的账号数组；任何形状问题都退成空数组，不让整页白屏。 */
      function accountsOf(snapshot) {
        if (snapshot === undefined || snapshot === null) return [];
        return Array.isArray(snapshot.accounts) ? snapshot.accounts : [];
      }

      var snapshot = undefined;
      var inflight;
      var inflightController;
      var ticker;

      /** 读一次状态；并发的两次请求共享同一个 promise。 */
      function loadStatus() {
        if (inflight !== undefined) return inflight;
        var controller = typeof AbortController === 'function' ? new AbortController() : undefined;
        var options = { headers: { accept: 'application/json' } };
        if (controller !== undefined) options.signal = controller.signal;
        inflightController = controller;
        var promise = fetch(STATUS_PATH, options)
          .then(function (response) {
            if (!response.ok) return undefined;
            return response.json();
          })
          .then(function (document) {
            if (document !== undefined && document !== null) snapshot = document;
            return document;
          })
          .catch(function (error) {
            // 一次轮询失败不值得把界面清空：保留上一次的值，等下一轮自愈。
            if (error !== undefined && error !== null && error.name === 'AbortError') return undefined;
            return undefined;
          })
          .then(function (document) {
            inflight = undefined;
            inflightController = undefined;
            return document;
          });
        inflight = promise;
        return promise;
      }

      function abortInflight() {
        if (inflightController !== undefined) {
          try {
            inflightController.abort();
          } catch (error) {
            // 已经结束的请求 abort 会抛，忽略。
          }
          inflightController = undefined;
        }
        inflight = undefined;
      }

      /** 发一个白名单动作；返回值里的 `status` 就地铺进快照，界面立刻反映结果。 */
      function act(action, body, options) {
        var payload = { action: action };
        if (body !== undefined && body !== null && typeof body === 'object') {
          Object.keys(body).forEach(function (key) {
            payload[key] = body[key];
          });
        }
        var init = {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify(payload)
        };
        if (options !== undefined && options !== null && options.signal !== undefined) init.signal = options.signal;
        return fetch(ACTION_PATH, init)
          .then(function (response) {
            return response.json().then(
              function (result) {
                if (result !== null && typeof result === 'object') return result;
                return { ok: response.ok };
              },
              function () {
                return { ok: false, message: 'HTTP ' + response.status };
              }
            );
          })
          .then(function (result) {
            if (result !== undefined && result !== null && result.status !== undefined) {
              snapshot = result.status;
            }
            return result;
          })
          .catch(function (error) {
            return { ok: false, message: String((error && error.message) || error) };
          });
      }

      /** 按状态里的刷新间隔轮询；登录进行中时用更短的间隔。 */
      function startTicker(onTick) {
        stopTicker();
        var delay = 30000;
        if (snapshot !== undefined && typeof snapshot.pollIntervalMs === 'number') delay = snapshot.pollIntervalMs;
        if (snapshot !== undefined && snapshot.login !== undefined && isLoginActive(snapshot.login)) {
          delay = LOGIN_POLL_MS;
        }
        ticker = setTimeout(function () {
          ticker = undefined;
          onTick();
        }, delay);
      }

      function stopTicker() {
        if (ticker !== undefined) {
          clearTimeout(ticker);
          ticker = undefined;
        }
      }

      function isLoginActive(view) {
        if (view === undefined || view === null) return false;
        return view.phase === 'preparing' || view.phase === 'awaiting-user' || view.phase === 'exchanging';
      }

      /** 占位符替换：`{count}` → 值；缺值给破折号，不把 `undefined` 印出来。 */
      function format(text, values) {
        if (typeof text !== 'string') return '';
        if (values === undefined || values === null) return text;
        return text.replace(/\{(\w+)\}/g, function (match, key) {
          var value = values[key];
          if (value === undefined || value === null) return '—';
          return String(value);
        });
      }

      /** 额度读数：读不到就是不显示，绝不显示 0（会被读成「额度用完」）。 */
      function quotaText(quota, t) {
        if (quota === undefined || quota === null) return t('quotaUnknown');
        if (typeof quota.remaining === 'number' && typeof quota.total === 'number') {
          return format(t('quotaValue'), { remaining: numberText(quota.remaining), total: numberText(quota.total) });
        }
        if (typeof quota.remaining === 'number') {
          return format(t('quotaOnlyRemaining'), { remaining: numberText(quota.remaining) });
        }
        return t('quotaUnknown');
      }

      /** 账号名：优先展示名，其次 userName，最后 id 尾部。 */
      function accountName(account) {
        if (typeof account.label === 'string' && account.label !== '') return account.label;
        if (typeof account.userName === 'string' && account.userName !== '') return account.userName;
        return String(account.id || '').slice(-8);
      }

      /** 上下文档位缩成 1M / 131k：卡片一行放得下，也不失真。 */
      function compactCount(value) {
        if (typeof value !== 'number' || !isFinite(value) || value <= 0) return '—';
        if (value >= 1000000) return String(Math.round(value / 100000) / 10) + 'M';
        if (value >= 1000) return String(Math.round(value / 1000)) + 'k';
        return String(value);
      }

      /** 模型卡片副标题：上下文 · 输出 ·（支持图片时）图片。 */
      function modelMetaText(model, t) {
        var parts = [
          format(t('modelContext'), { value: compactCount(model.contextWindow) }),
          format(t('modelOutput'), { value: compactCount(model.maxTokens) })
        ];
        if (model.supportsImages === true) parts.push(t('modelVision'));
        return parts.join(' · ');
      }

      function sourceText(account, t) {
        if (account.origin === 'login') return t('sourceLogin');
        if (account.origin === 'import+oauth') return t('sourceImportOauth');
        return t('sourceImport');
      }

      /** 一行设置：左边标签（可带说明），右边控件。 */
      function Row(props) {
        return h('div', { className: 'dshc-row', title: props.title },
          props.lead !== undefined && props.lead !== null ? props.lead : null,
          h('div', { className: 'dshc-row-copy' },
            h('div', { className: 'dshc-row-label' }, props.label),
            props.hint !== undefined && props.hint !== null
              ? h('p', { className: 'dshc-row-hint' }, props.hint)
              : null
          ),
          props.aside !== undefined && props.aside !== null
            ? h('div', { className: 'dshc-row-aside' }, props.aside)
            : null
        );
      }

      /** 一组行：一条小标题 + 若干 `Row`/`NoteRow`；组内相邻行之间画线。 */
      function Group(props) {
        return h('div', { className: 'dshc-group' },
          h('div', { className: 'dshc-group-title' }, props.label),
          props.children
        );
      }

      /** 只有文字的一行：说明、提示、空态。 */
      function NoteRow(props) {
        var cls = props.tone === 'warn' ? 'dshc-warn' : 'dshc-row-hint';
        return h('div', { className: 'dshc-row' },
          h('div', { className: 'dshc-row-copy' },
            h('p', {
              className: cls,
              'aria-live': props.live === true ? 'polite' : undefined
            }, props.text)
          )
        );
      }

      /**
       * 开关行：胶囊滑块。
       *
       * 用 <button role="switch"> 而不是勾选框：勾选框表达「选哪些」（账号入池），
       * 开关表达「开/关」（启用池），两者语义不同，混用会让人以为在选条目。
       */
      function SwitchRow(props) {
        return h('div', { className: 'dshc-row' },
          h('div', { className: 'dshc-row-copy' },
            h('div', { className: 'dshc-row-label' }, props.label),
            props.hint !== undefined && props.hint !== null
              ? h('p', { className: 'dshc-row-hint' }, props.hint)
              : null
          ),
          h('div', { className: 'dshc-row-aside' },
            h('button', {
              type: 'button',
              className: 'dshc-switch',
              role: 'switch',
              'data-on': props.checked === true ? 'true' : 'false',
              'aria-checked': props.checked === true ? 'true' : 'false',
              'aria-label': props.label,
              disabled: props.disabled === true,
              onClick: function () { props.onChange(props.checked !== true); }
            })
          )
        );
      }

      /** 一条账号。
       *
       *  一行装下「勾选框 / 名称+来源状态 / 额度+操作」：宿主内容列固定约 564px，
       *  六列表格会塌成纵向堆叠，所以用这一行的三段式，而不是表格。
       */
      function AccountRow(props) {
        var account = props.account;
        var t = props.t;
        var busy = props.busy;

        var badges = [];
        badges.push(h('span', {
          key: 'state',
          className: 'dshc-badge',
          'data-tone': account.usable === true ? 'ok' : 'warn',
          title: account.reason || ''
        }, account.usable === true ? t('stateUsable') : t('stateUnusable')));
        if (account.hasGateway !== true) {
          badges.push(h('span', { key: 'gw', className: 'dshc-badge', 'data-tone': 'warn' }, t('noGateway')));
        }
        if (account.renewable !== true) {
          badges.push(h('span', { key: 'rn', className: 'dshc-badge' }, t('notRenewable')));
        }

        return h('div', { className: 'dshc-row' },
          h('input', {
            type: 'checkbox',
            className: 'dshc-check',
            checked: account.inPool === true,
            disabled: busy,
            'aria-label': t('colPool') + '：' + accountName(account),
            onChange: function (event) { props.onToggleMember(account.id, event.target.checked); }
          }),
          h('div', { className: 'dshc-row-copy' },
            h('div', { className: 'dshc-acct-head' },
              h('span', { className: 'dshc-name', title: account.id }, accountName(account)),
              h('span', { className: 'dshc-quota', title: t('colQuota') }, quotaText(account.quota, t))
            ),
            h('div', { className: 'dshc-meta' },
              h('span', null, sourceText(account, t)),
              account.stsRemainingMs !== undefined
                ? h('span', null, remainingText(account.stsRemainingMs))
                : null,
              badges
            )
          ),
          h('div', { className: 'dshc-row-aside' },
            h('button', {
              type: 'button',
              className: 'dshc-btn',
              disabled: busy,
              onClick: function () { props.onTest(account.id); }
            }, t('test')),
            h('button', {
              type: 'button',
              className: 'dshc-btn',
              'data-tone': 'danger',
              disabled: busy,
              onClick: function () { props.onRemove(account.id); }
            }, t('remove'))
          )
        );
      }

      /** 登录相位提示：只在有会话时显示。 */
      function LoginStatus(props) {
        var view = props.view;
        var t = props.t;
        if (view === undefined || view === null || view.phase === 'idle') return null;

        var active = isLoginActive(view);
        var text;
        if (view.phase === 'preparing') text = t('loginPreparing');
        else if (view.phase === 'awaiting-user') text = t('loginAwaiting');
        else if (view.phase === 'exchanging') text = t('loginExchanging');
        else if (view.phase === 'done') text = t('loginDone');
        else if (view.phase === 'cancelled') text = t('loginCancelled');
        else text = format(t('loginFailed'), { message: view.message || '—' });

        var cancelButton = active
          ? h('button', {
              type: 'button',
              className: 'dshc-btn',
              disabled: props.busy,
              onClick: props.onCancel
            }, t('loginCancel'))
          : null;

        var rows = [];
        rows.push(h('div', { key: 'phase', className: 'dshc-row' },
          h('div', { className: 'dshc-row-copy' },
            h('p', { className: 'dshc-row-hint', 'aria-live': 'polite' }, text)
          ),
          cancelButton !== null ? h('div', { className: 'dshc-row-aside' }, cancelButton) : null
        ));
        if (view.authorizeUrl !== undefined && active) {
          rows.push(h('div', { key: 'link', className: 'dshc-row' },
            h('div', { className: 'dshc-row-copy' },
              h('a', {
                className: 'dshc-link',
                href: view.authorizeUrl,
                target: '_blank',
                rel: 'noreferrer noopener'
              }, t('loginOpenLink'))
            )
          ));
        }
        return h(React.Fragment, null, rows);
      }

      /** 页头：图标 + 标题（含版本号）+ 一句简介；下方分隔线由 CSS 画。 */
      function PageHead(props) {
        var t = props.t;
        return h('div', { className: 'dshc-head' },
          h('span', { className: 'dshc-head-icon' }, h(SectionIcon, { size: 18 })),
          h('h2', { className: 'dshc-title' },
            t('title'),
            props.version !== undefined ? h('span', { className: 'dshc-version' }, 'v' + props.version) : null
          ),
          h('p', { className: 'dshc-desc' },
            props.desc !== undefined && props.desc !== null ? props.desc : t('desc')
          )
        );
      }

      /** 设置页整页。 */
      function SettingsSection(props) {
        var t = props.t;
        var [busy, setBusy] = React.useState(false);
        var [notice, setNotice] = React.useState(undefined);
        var [current, setCurrent] = React.useState(snapshot);
        var [, forceRender] = React.useState(0);
        // 预览脚本会用 initialTab 指定要截图的板块；宿主只注入 t，这里默认第一块。
        var [activeTab, setActiveTab] = React.useState(
          props.initialTab === 'models' ? 'models' : 'accounts'
        );

        React.useEffect(function () {
          var cancelled = false;
          function tick() {
            if (cancelled) return;
            void loadStatus().then(function () {
              if (cancelled) return;
              setCurrent(snapshot);
              startTicker(tick);
            });
          }
          tick();
          return function () {
            cancelled = true;
            stopTicker();
          };
        }, []);

        React.useEffect(function () {
          setCurrent(snapshot);
        });

        var view = current === undefined || current === null ? undefined : current;
        var accounts = accountsOf(view);
        var login = view === undefined ? undefined : view.login;
        var poolEnabled = view !== undefined && view.poolEnabled === true;
        var selectedId = view === undefined ? undefined : view.selectedId;
        var activeId = view === undefined ? undefined : view.activeId;

        /* 模型目录：宿主的数组不可信（热重载期间可能还停在旧形状），逐条挑出 id 合法的。 */
        var models = [];
        if (view !== undefined && Array.isArray(view.models)) {
          view.models.forEach(function (model) {
            if (model !== null && typeof model === 'object' && typeof model.id === 'string' && model.id !== '') {
              models.push(model);
            }
          });
        }
        // 目录每条的 `enabled` 就是「勾选表」里的状态；缺字段时按勾上处理，别把老快照读成全关。

        /** 统一处理动作：置忙、发请求、落提示、刷新。 */
        function run(action, body, successText) {
          setBusy(true);
          setNotice(undefined);
          return act(action, body)
            .then(function (result) {
              setCurrent(snapshot);
              forceRender(function (value) { return value + 1; });
              if (result !== undefined && result !== null && result.message !== undefined) {
                setNotice({ ok: result.ok === true, text: result.message });
              } else if (successText !== undefined) {
                setNotice({ ok: true, text: successText });
              }
              return result;
            })
            .then(function (result) {
              setBusy(false);
              return result;
            }, function (error) {
              setBusy(false);
              setNotice({ ok: false, text: String((error && error.message) || error) });
              return undefined;
            });
        }

        function toggleMember(id, checked) {
          var next = [];
          accounts.forEach(function (account) {
            if (account.id === id ? checked : account.inPool === true) next.push(account.id);
          });
          void run('members', { accountIds: next });
        }

        function removeAccount(id) {
          if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
            if (!window.confirm(t('removeConfirm'))) return;
          }
          void run('remove-account', { accountId: id });
        }

        function testAccount(id) {
          void run('test-account', { accountId: id });
        }

        var detected = view !== undefined && view.desktopDetected === true;

        var reasonHint;
        if (view !== undefined && view.desktopDetected !== true && view.desktopReason !== undefined) {
          if (view.desktopReason === 'desktop-missing') reasonHint = t('desktopReasonMissing');
          else if (view.desktopReason === 'desktop-unreadable') reasonHint = t('desktopReasonUnreadable');
          else if (view.desktopReason === 'desktop-no-gateway') reasonHint = t('desktopReasonNoGateway');
        }

        var activeName = '—';
        if (activeId !== undefined) {
          accounts.forEach(function (account) {
            if (account.id === activeId) activeName = accountName(account);
          });
        }

        var poolEmpty = poolEnabled && accounts.length > 0 && accounts.every(function (a) { return a.inPool !== true; });

        /* 板块：导航项与右侧内容同源，避免两处各写一份标签。 */
        var tabs = [
          { id: 'accounts', label: t('groupAccounts') },
          { id: 'models', label: t('groupModels') }
        ];
        var activeTabIndex = 0;
        tabs.forEach(function (tab, index) {
          if (tab.id === activeTab) activeTabIndex = index;
        });
        var activeLabel = tabs[activeTabIndex].label;

        /** 板块导航的键盘操作：↑↓/←→ 切换，Home/End 到首尾，焦点跟着走。 */
        function onNavKeyDown(event) {
          var nextIndex = -1;
          if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
            nextIndex = (activeTabIndex + 1) % tabs.length;
          } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
            nextIndex = (activeTabIndex - 1 + tabs.length) % tabs.length;
          } else if (event.key === 'Home') {
            nextIndex = 0;
          } else if (event.key === 'End') {
            nextIndex = tabs.length - 1;
          }
          if (nextIndex === -1) return;
          event.preventDefault();
          setActiveTab(tabs[nextIndex].id);
          if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
            var node = document.getElementById('dshc-tab-' + tabs[nextIndex].id);
            if (node !== null && typeof node.focus === 'function') node.focus();
          }
        }

        /* 动作结果跟着「刚点按钮的那个板块」走，所以提示放在内容栏里而不是页顶。 */
        var paneNotice = notice !== undefined
          ? h('p', {
              className: 'dshc-notice',
              'data-tone': notice.ok === true ? 'ok' : 'warn',
              'aria-live': 'polite'
            }, notice.text)
          : null;

        var paneRows;
        if (activeTab === 'models') {
          /* 模型页：勾选表。勾上的才发给 DSH，选择器里就只出现这些。 */
          var checkedCount = 0;
          models.forEach(function (model) { if (model.enabled !== false) checkedCount += 1; });
          paneRows = [
            h(NoteRow, {
              key: 'hint',
              text: format(t('modelsHint'), { checked: checkedCount, total: models.length })
            })
          ];
          if (models.length === 0) {
            paneRows.push(h(NoteRow, { key: 'empty', text: t('modelsEmpty') }));
          } else {
            paneRows.push(h('div', {
              key: 'grid',
              className: 'dshc-card',
              'data-layout': 'grid',
              role: 'group',
              'aria-label': t('modelsLabel')
            },
              h('div', { className: 'dshc-models' },
                models.map(function (model) {
                  var enabled = model.enabled !== false;
                  var name = typeof model.name === 'string' && model.name !== '' ? model.name : model.id;
                  return h('button', {
                    key: model.id,
                    type: 'button',
                    role: 'checkbox',
                    className: 'dshc-model',
                    'data-enabled': enabled ? 'true' : 'false',
                    'aria-checked': enabled ? 'true' : 'false',
                    title: model.id,
                    disabled: busy,
                    onClick: function () {
                      void run('toggle-model', { modelId: model.id, enabled: !enabled });
                    }
                  },
                    h('span', { className: 'dshc-model-name' }, name),
                    h('span', { className: 'dshc-model-meta' }, modelMetaText(model, t)),
                    h('span', {
                      className: 'dshc-model-check',
                      'data-checked': enabled ? 'true' : 'false',
                      'aria-hidden': 'true'
                    },
                      enabled
                        ? h('svg', { width: 10, height: 10, viewBox: '0 0 16 16', fill: 'none' },
                            h('path', {
                              d: 'M3.2 8.5l3.1 3.1 6.5-7',
                              stroke: 'currentColor',
                              strokeWidth: 1.8,
                              strokeLinecap: 'round',
                              strokeLinejoin: 'round'
                            })
                          )
                        : null
                    )
                  );
                })
              )
            ));
          }
        } else {
          /* 账号页：客户端 / 登录 / 账号 / 池 / 其它五组收进同一张卡，组标题当分隔。 */
          var accountGroups = [];
          accountGroups.push(h(Group, { key: 'desktop', label: t('sectionDesktop') },
            h(Row, {
              key: 'status',
              label: t('desktopLabel'),
              lead: h('span', {
                className: 'dshc-dot',
                'data-tone': detected ? 'ok' : 'idle',
                'aria-hidden': 'true'
              }),
              hint: detected ? t('desktopDetected') : t('desktopMissing'),
              aside: h('button', {
                type: 'button',
                className: 'dshc-btn',
                disabled: busy,
                onClick: function () { void run('sync-desktop', {}); }
              }, t('syncBtn'))
            }),
            reasonHint !== undefined ? h(NoteRow, { key: 'reason', tone: 'warn', text: reasonHint }) : null
          ));

          accountGroups.push(h(Group, { key: 'login', label: t('sectionLogin') },
            h(Row, {
              key: 'login',
              label: t('loginLabel'),
              hint: t('loginHint'),
              aside: h('button', {
                type: 'button',
                className: 'dshc-btn',
                disabled: busy || isLoginActive(login),
                onClick: function () { void run('login-start', {}); }
              }, busy ? t('working') : t('loginAdd'))
            }),
            h(LoginStatus, {
              key: 'status',
              view: login,
              t: t,
              busy: busy,
              onCancel: function () { void run('login-cancel', {}); }
            })
          ));

          accountGroups.push(h(Group, { key: 'accounts', label: t('accountsLabel') },
            h(NoteRow, { key: 'hint', text: t('accountsHint') }),
            accounts.length === 0
              ? h(NoteRow, { key: 'empty', text: t('empty') })
              : accounts.map(function (account) {
                  return h(AccountRow, {
                    key: account.id,
                    account: account,
                    t: t,
                    busy: busy,
                    onToggleMember: toggleMember,
                    onTest: testAccount,
                    onRemove: removeAccount
                  });
                })
          ));

          accountGroups.push(h(Group, { key: 'pool', label: t('sectionPool') },
            h(SwitchRow, {
              key: 'switch',
              label: t('poolLabel'),
              hint: poolEnabled ? t('poolHintOn') : t('poolHintOff'),
              checked: poolEnabled,
              disabled: busy,
              onChange: function (next) { void run('settings', { poolEnabled: next }); }
            }),
            poolEnabled
              ? h(Row, {
                  key: 'active',
                  label: t('poolActiveLabel'),
                  hint: activeId !== undefined ? activeName : t('poolActiveUnknown')
                })
              : null,
            poolEnabled
              ? null
              : h(Row, {
                  key: 'select',
                  label: t('selectLabel'),
                  hint: t('selectHint'),
                  aside: h('select', {
                    className: 'dshc-select',
                    value: selectedId === undefined ? '' : selectedId,
                    disabled: busy,
                    'aria-label': t('selectLabel'),
                    onChange: function (event) {
                      var value = event.target.value;
                      if (value === '') return;
                      void run('switch-account', { accountId: value });
                    }
                  },
                    h('option', { value: '' }, t('selectNone')),
                    accounts.map(function (account) {
                      return h('option', { key: account.id, value: account.id }, accountName(account));
                    })
                  )
                }),
            poolEmpty ? h(NoteRow, { key: 'empty', tone: 'warn', text: t('poolEmptyMembers') }) : null
          ));

          accountGroups.push(h(Group, { key: 'other', label: t('sectionOther') },
            h(Row, {
              key: 'refresh',
              label: t('refreshLabel'),
              hint: t('refreshHint'),
              aside: h('button', {
                type: 'button',
                className: 'dshc-btn',
                disabled: busy,
                onClick: function () { void run('refresh', {}); }
              }, t('refresh'))
            })
          ));

          paneRows = accountGroups;
        }

        return h('div', { className: 'dshc-root' },
          h(PageHead, {
            t: t,
            version: view !== undefined ? view.version : undefined,
            desc: format(t('statusLine'), {
              count: accounts.length,
              models: models.length
            })
          }),

          h('div', { className: 'dshc-body' },
            h('div', {
              className: 'dshc-nav',
              role: 'tablist',
              'aria-orientation': 'horizontal',
              onKeyDown: onNavKeyDown
            },
              tabs.map(function (tab, index) {
                var selected = index === activeTabIndex;
                return h('button', {
                  key: tab.id,
                  type: 'button',
                  role: 'tab',
                  id: 'dshc-tab-' + tab.id,
                  className: 'dshc-nav-item',
                  'aria-selected': selected ? 'true' : 'false',
                  'aria-controls': 'dshc-pane',
                  tabIndex: selected ? 0 : -1,
                  onClick: function () {
                    setNotice(undefined);
                    setActiveTab(tab.id);
                  }
                }, tab.label);
              })
            ),
            h('div', {
              className: 'dshc-pane',
              role: 'tabpanel',
              id: 'dshc-pane',
              'aria-labelledby': 'dshc-tab-' + activeTab
            },
              h('h3', { className: 'dshc-pane-title' }, activeLabel),
              paneNotice,
              h('div', { className: 'dshc-card' }, paneRows)
            )
          )
        );
      }

      /** 侧栏图标：一个极简的方框 + 圆点，跟随主题文字色。 */
      function SectionIcon(props) {
        var size = props !== undefined && typeof props.size === 'number' ? props.size : 16;
        return h('svg', {
          width: size,
          height: size,
          viewBox: '0 0 16 16',
          fill: 'none',
          'aria-hidden': 'true'
        },
          h('rect', {
            x: 1.5, y: 2.5, width: 13, height: 11, rx: 2,
            stroke: 'currentColor', strokeWidth: 1.3
          }),
          h('circle', { cx: 5.5, cy: 8, r: 1.4, fill: 'currentColor' }),
          h('path', {
            d: 'M8.5 6.6h4M8.5 9.4h3',
            stroke: 'currentColor', strokeWidth: 1.2, strokeLinecap: 'round'
          })
        );
      }

      /**
       * 插件模块本体：`inject` 声明依赖的服务，`apply` 在服务就绪时注册槽位。
       *
       * `t` 在 apply 里绑定后逐层以 props 传下去，而不是让每个组件自己去 `ctx.locale`：
       * 组件是纯函数，拿不到 ctx，自己找全局会退化成隐式依赖。
       */
      function apply(ctx) {
        var namespace = BUNDLE_NAME;
        injectStyleOnce(BUNDLE_NAME + '/client.css', CSS);
        ctx.effect(function () {
          return ctx.locale.register(namespace, { zh: zh, en: en });
        }, BUNDLE_NAME + ': locale');
        var t = ctx.locale.bind(namespace);

        /**
         * 注册一个槽位。
         *
         * 内层 try/catch 不可省：`ctx.slots.inject(name, cb)` 的回调是**晚执行**的
         * （等宿主声明那个槽位），抛出的异常会被重新抛到渲染器之外，外层 try 抓不到，
         * 结果就是整页空白而控制台只有一条与本插件无关的堆栈。
         */
        function injectSlot(name, register) {
          try {
            return ctx.slots.inject(name, function () {
              try {
                return register();
              } catch (error) {
                console.error('[dsh-connect-huaweicloud] 槽位注册失败（' + name + '，不影响模型路由）：', error);
                return undefined;
              }
            });
          } catch (error) {
            console.error('[dsh-connect-huaweicloud] 槽位注入失败（' + name + '，不影响模型路由）：', error);
            return undefined;
          }
        }

        injectSlot('settings.section', function () {
          return ctx.slots.register(
            {
              name: 'settings.section',
              id: SECTION_ID,
              order: 60,
              label: function () {
                return t('navLabel');
              },
              locale: namespace,
              inject: function () {
                return { t: t };
              }
            },
            SettingsSection
          );
        });

        injectSlot('settings.section.icon', function () {
          return ctx.slots.register(
            {
              name: 'settings.section.icon',
              id: SECTION_ID,
              locale: namespace
            },
            SectionIcon
          );
        });

        // 插件卸载/停用时不留下定时器与在途请求；快照也丢掉，换插件后不要看到旧读数。
        ctx.effect(function () {
          return function () {
            stopTicker();
            abortInflight();
            snapshot = undefined;
          };
        }, BUNDLE_NAME + ': store');
      }

      return {
        name: BUNDLE_NAME,
        inject: ['slots', 'locale'],
        apply: apply
      };
    }
  });
})();
