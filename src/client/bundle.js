/**
 * 浏览器半侧：果办 OfficeAce 的设置页 + 输入框旁的积分读数。
 *
 * 职责：经宿主的两条路由读状态、发白名单动作，把账号池、登录相位与桌面端探测结果
 * 画出来；另外在输入框右侧、模型选择器前面挂一个 `果办 · N积分` 的常驻读数。
 * 本文件不直接访问华为云，也不接触任何令牌。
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
   * 版式：照 WorkBuddy 插件设置页的样子重排（用户给的那张截图）。
   *
   * 骨架（自上而下，单栏）：
   *
   * - 页头是一块 12px 圆角浅底：28px 图标 + 15/600 标题（版本号做成小胶囊），
   *   下面 12px 说明一行、状态摘要一行（摘要前面一个小圆点）；
   * - 页头下面是一条**粘顶**的下划线标签栏：13/600，选中项 2px 品牌色下划线；
   * - 标签下面是若干「节」：14/600 标题 + 12px 说明（可选）+ 右侧动作（可选），
   *   标题下面跟一张列表：10px 圆角、1px 描边，行间 1px 分隔；
   * - 行是 44px 高的「左标签（可带说明）、右控件」，行内按钮用小号；
   * - 布尔项是胶囊开关，列表项的「选哪些」仍是勾选框——语义不同，不混用；
   * - 动作结果是一条浅色提示条（失败换红描边），跟着当前板块走。
   *
   * 取色只用别名词汇，不写字面色值。几处容易踩坑的地方记在这里：
   *
   * - 宿主明主题下 `bg-layer-1/2/3` **取值相同（都是纯白）**，拿 `bg-layer-2`
   *   当列表底色会得到「白底白框」，只剩描边；所以胶囊标签、图标底用
   *   `bg-multi-select`（明 #f5f6f7 / 暗 #2c2c2e）来拉开层次。
   * - 标签栏是 sticky 的，底色必须实心且与页面同色（`bg-layer-1`），否则列表
   *   滚下去时从缝隙里透出来；`top:-1px` 是因为它自己还有 1px 下边框。
   * - 开关滑块用 `switch-thumb`：它是壳层唯一为「滑块」准备的颜色，明主题白、
   *   暗主题灰，恰好与 `brand-primary`（明近黑 / 暗近白）的轨道互为正反色。
   * - 「已连接」的那个绿点用 `state-success-primary`，动作失败的提示用
   *   `state-error-primary`，都不自己调颜色。
   */

  var CSS = [
    /* 版式参照 WorkBuddy 的设置页：一页三段 ——
       · 页头：28px 图标 + 15/600 标题（版本号做成小胶囊）+ 12px 说明 + 状态摘要；
       · 一条粘顶的下划线标签栏，选中项 2px 品牌色下划线（滚动时贴住顶部）；
       · 每节「14/600 标题 + 12px 说明」下面跟一张圆角描边列表，行与行之间 1px 分隔，
         行高 44px，标签在左、控件在右，行内按钮用小号。
       宽度不写死：宿主设置内容列会变，行内控件一律 flex 右对齐，窄了只会换到下一行。 */
    '.dshc-root{display:flex;flex-direction:column;gap:14px;min-width:0;font-size:13px;line-height:18px;color:var(--dsw-alias-label-primary)}',
    '.dshc-root *{box-sizing:border-box}',

    /* 页头：图标 + 标题 + 版本号，下面一行说明、一行状态摘要。
       不套卡片——WorkBuddy 的页头就是纯文字，明主题下套白卡等于白底白卡，只剩虚边。 */
    '.dshc-head{display:grid;grid-template-columns:auto minmax(0,1fr);column-gap:12px;row-gap:2px;align-items:center;padding:0}',
    '.dshc-head-icon{grid-row:1;display:flex;align-items:center;justify-content:center;width:32px;height:32px;border-radius:8px;background:var(--dsw-alias-bg-multi-select);color:var(--dsw-alias-label-secondary)}',
    '.dshc-title{margin:0;display:flex;align-items:center;gap:8px;min-width:0;font-size:15px;line-height:22px;font-weight:600}',
    '.dshc-version{padding:0 7px;border-radius:999px;background:var(--dsw-alias-bg-multi-select);color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:17px;font-weight:500}',
    '.dshc-desc{grid-column:1/-1;margin:1px 0 0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}',
    '.dshc-status{grid-column:1/-1;display:flex;align-items:center;gap:6px;margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}',
    '.dshc-dot{display:inline-block;flex:none;width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-label-tertiary)}',
    '.dshc-dot[data-tone="ok"]{background:var(--dsw-alias-state-success-primary)}',

    /* 标签栏：粘在滚动容器顶上；底色必须实心，否则列表会从缝隙里透出来。 */
    '.dshc-tabs{position:sticky;top:-1px;z-index:2;display:flex;gap:4px;margin:2px 0 0;border-bottom:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1)}',
    '.dshc-tab{appearance:none;font:inherit;cursor:pointer;border:0;background:transparent;padding:9px 14px;margin-bottom:-1px;border-bottom:2px solid transparent;color:var(--dsw-alias-label-tertiary);font-size:13px;font-weight:600;line-height:20px;white-space:nowrap;transition:color .15s ease,border-color .15s ease}',
    '.dshc-tab:hover{color:var(--dsw-alias-label-primary)}',
    '.dshc-tab[aria-selected="true"]{color:var(--dsw-alias-label-primary);border-bottom-color:var(--dsw-alias-brand-primary)}',
    '.dshc-tab:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',

    '.dshc-panel{display:flex;flex-direction:column;gap:18px;min-width:0}',

    /* 一节：标题行（可带说明与右侧动作）+ 一张列表。 */
    '.dshc-section{display:flex;flex-direction:column;gap:8px;min-width:0}',
    '.dshc-section-head{display:flex;flex-direction:column;gap:2px;min-width:0}',
    '.dshc-section-title-row{display:flex;align-items:center;gap:8px;min-width:0}',
    '.dshc-section-title{margin:0;min-width:0;font-size:14px;line-height:20px;font-weight:600;color:var(--dsw-alias-label-primary)}',
    '.dshc-section-hint{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}',
    '.dshc-section-aside{display:flex;align-items:center;gap:6px;margin-left:auto;flex:none}',
    '.dshc-section-count{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;white-space:nowrap}',
    '.dshc-list{display:flex;flex-direction:column;min-width:0;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1);overflow:hidden}',
    '.dshc-list>*+*{border-top:1px solid var(--dsw-alias-border-l2)}',
    /* 列表里直接放的说明行（空态说明、警告）没有行的内边距，这里补上。 */
    '.dshc-list>.dshc-row-hint,.dshc-list>.dshc-warn{padding:10px 12px}',

    /* 一行：左标签（可带说明），右控件。 */
    '.dshc-row{display:flex;align-items:center;gap:10px;min-width:0;padding:10px 12px;min-height:44px}',
    '.dshc-row-copy{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1 1 auto}',
    '.dshc-row-label{font-size:13px;line-height:18px;font-weight:500;color:var(--dsw-alias-label-primary)}',
    '.dshc-row-hint{margin:0;font-size:12px;line-height:17px;color:var(--dsw-alias-label-tertiary)}',
    '.dshc-row-aside{display:flex;flex:none;align-items:center;gap:8px}',

    /* 空态：一句说明 + 可选动作。 */
    '.dshc-empty{display:flex;flex-direction:column;align-items:flex-start;gap:10px;padding:14px 12px}',
    '.dshc-empty-text{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}',

    /* 动作结果：一条浅色提示条；失败换成红色描边。 */
    '.dshc-banner{display:flex;align-items:center;gap:8px;margin:0;padding:8px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1);font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}',
    '.dshc-banner[data-tone="warn"]{border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}',

    /* 账号行：勾选框 / 名称 + 来源状态 / 额度 + 操作。 */
    '.dshc-acct-head{display:flex;align-items:baseline;gap:8px;min-width:0}',
    '.dshc-name{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px;line-height:18px;font-weight:500;color:var(--dsw-alias-label-primary)}',
    '.dshc-quota{flex:none;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;white-space:nowrap}',
    '.dshc-meta{display:flex;flex-wrap:wrap;align-items:center;gap:6px;min-width:0;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}',

    /* 模型行：两行卡（照 WorkBuddy）——上行「勾选框 + 名字 + 能力控件」，下行「id + 上下文 + 推理」。 */
    '.dshc-model{display:flex;flex-direction:column;gap:5px;padding:10px 12px;min-width:0}',
    '.dshc-model[data-enabled="false"]{opacity:.62}',
    '.dshc-model[data-enabled="false"] .dshc-model-name{font-weight:400;color:var(--dsw-alias-label-secondary)}',
    '.dshc-model-head{display:flex;align-items:center;gap:8px;min-width:0}',
    '.dshc-model-copy{display:flex;flex-direction:column;gap:1px;min-width:0;flex:1 1 auto}',
    '.dshc-model-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px;line-height:18px;font-weight:500;color:var(--dsw-alias-label-primary)}',
    '.dshc-model-id{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}',
    '.dshc-model-state{flex:none;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}',
    '.dshc-model-controls{display:flex;flex:none;align-items:center;gap:10px;margin-left:auto}',
    '.dshc-model-details{display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;padding-left:23px;min-width:0;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}',
    '.dshc-model-details .dshc-model-id{overflow:visible;text-overflow:clip}',
    /* 能力勾选（图片 / 可关闭思考）：紧凑的行内复选，不用整行开关（语义是「选哪些能力」）。 */
    '.dshc-cap{display:inline-flex;align-items:center;gap:4px;flex:none;font-size:12px;line-height:16px;color:var(--dsw-alias-label-secondary);white-space:nowrap;cursor:pointer}',
    '.dshc-cap input{flex:none;width:13px;height:13px;margin:0;accent-color:var(--dsw-alias-brand-primary);cursor:pointer}',
    '.dshc-cap input:disabled{cursor:default}',
    '.dshc-cap[data-blocked="true"]{opacity:.55}',
    '.dshc-model-flag{margin-left:2px}',
    /* 上下文窗口下拉：上行右侧那枚小选择框，宽度只够放 `500K`。 */
    '.dshc-model-window{display:flex;flex:none;align-items:center;gap:6px}',
    '.dshc-select[data-size="window"]{max-width:none;width:6.5em;text-align:center;font-variant-numeric:tabular-nums}',

    /* 勾选框：原生控件，只统一尺寸与主色。 */
    '.dshc-check{flex:none;width:15px;height:15px;margin:0;accent-color:var(--dsw-alias-brand-primary);cursor:pointer}',
    '.dshc-check:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}',
    '.dshc-check:disabled{cursor:default}',

    /* 胶囊开关。 */
    '.dshc-switch{position:relative;flex:none;width:36px;height:20px;padding:0;border:0;border-radius:999px;background:var(--dsw-alias-border-l3);cursor:pointer;transition:background .16s ease}',
    '.dshc-switch::after{content:"";position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:var(--dsw-alias-switch-thumb);box-shadow:0 1px 2px var(--dsw-alias-border-l3);transition:transform .16s ease}',
    '.dshc-switch[data-on="true"]{background:var(--dsw-alias-brand-primary)}',
    '.dshc-switch[data-on="true"]::after{transform:translateX(16px)}',
    '.dshc-switch:disabled{opacity:.4;cursor:default}',
    '.dshc-switch:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}',

    /* 按钮沿用 WorkBuddy 的 .dsm-btn 尺寸；行内控件用 sm 小号，不撑高行。 */
    '.dshc-btn{appearance:none;font:inherit;cursor:pointer;white-space:nowrap;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);padding:4px 12px;font-size:13px;line-height:20px;font-weight:500;transition:color .15s ease,border-color .15s ease,background .15s ease}',
    '.dshc-btn:hover:not(:disabled){color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-label-dimmed);background:var(--dsw-alias-interactive-bg-hover)}',
    '.dshc-btn:disabled{opacity:.45;cursor:default}',
    '.dshc-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
    '.dshc-btn[data-size="sm"]{padding:2px 10px;font-size:12px;line-height:18px}',
    '.dshc-btn[data-tone="danger"]{border-color:transparent;font-weight:400;color:var(--dsw-alias-label-tertiary)}',
    '.dshc-btn[data-tone="danger"]:hover:not(:disabled){color:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary);background:transparent}',
    '.dshc-select{flex:none;max-width:16em;font:inherit;font-size:12px;line-height:16px;padding:5px 8px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-primary);cursor:pointer}',
    '.dshc-select:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',

    /* 标签：列表里的短状态，做成小胶囊。 */
    '.dshc-badge{display:inline-flex;align-items:center;padding:0 7px;border-radius:999px;background:var(--dsw-alias-bg-multi-select);color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px;white-space:nowrap}',
    '.dshc-badge[data-tone="ok"]{color:var(--dsw-alias-state-success-primary)}',
    '.dshc-badge[data-tone="warn"]{color:var(--dsw-alias-state-warn-primary)}',

    /* 说明与链接（登录链接、旧宿主提示）。 */
    '.dshc-warn{margin:0;font-size:12px;line-height:17px;color:var(--dsw-alias-label-secondary)}',
    '.dshc-link{color:var(--dsw-alias-link);word-break:break-all;font-size:12px}',

    /* 输入框这行、模型选择器紧前方的积分读数（照 WorkBuddy 的 composer credits）：
       普通输入行文字，无边无底，悬停才显底色；12px 三级文字色，数字表格对齐。
       WorkBuddy 的原版注释：读数是次要信息，不许和旁边可点的控件一样大声。 */
    '.dshc-credits{display:inline-flex;align-items:center;min-width:0}',
    '.dshc-credits-btn{appearance:none;display:inline-flex;align-items:center;align-self:stretch;min-width:0;max-width:220px;padding:2px 6px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:12px;font-weight:400;line-height:18px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-variant-numeric:tabular-nums}',
    '.dshc-credits-btn:hover{background:var(--dsw-alias-interactive-bg-hover)}',
    '.dshc-credits-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
    '.dshc-credits-btn[data-open="true"]{background:var(--dsw-alias-interactive-bg-hover)}',

    /* 积分明细弹层（照 WorkBuddy 的 composer credits panel）：fixed 定位挂在触发
       文字下方（贴近底边时翻到上方），内容是每个账号的积分与今日签到状态。 */
    '.dshc-credits-panel{position:fixed;z-index:1200;min-width:280px;max-width:360px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1);box-shadow:0 8px 24px var(--dsw-alias-border-l3);font-size:12px;line-height:18px;color:var(--dsw-alias-label-primary);display:flex;flex-direction:column;gap:8px}',
    '.dshc-credits-panel-title{font-weight:600;font-size:12px;line-height:18px}',
    '.dshc-credits-list{display:flex;flex-direction:column}',
    '.dshc-credits-row{display:flex;align-items:baseline;gap:8px;padding:6px 0;border-top:1px solid var(--dsw-alias-border-l2)}',
    '.dshc-credits-row:first-child{border-top:0}',
    '.dshc-credits-name{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.dshc-credits-num{flex:none;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-secondary)}',
    '.dshc-credits-checkin{flex:none;max-width:150px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}',
    '.dshc-credits-checkin[data-tone="claimed"]{color:var(--dsw-alias-state-success-primary)}',
    '.dshc-credits-checkin[data-tone="failed"]{color:var(--dsw-alias-state-error-primary)}',
    '.dshc-credits-hint{margin:0;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}'
  ].join('');


  var zh = {
    navLabel: '果办 OfficeAce',
    title: '果办 OfficeAce',
    desc: '有客户端就自动读它的登录态；没有就在浏览器里登录一次。多个账号进一张池，可勾选、可切换、失败自动换号。',
    statusLine: '共 {count} 个账号 · 目录 {models} 个模型',
    accountsCount: '已选 {selected} / {total} 个账号进池',
    selectAll: '全选',
    selectNoneAction: '全不选',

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
    loginSwitch: '换账号登录',
    loginSwitchHint: '先退出当前华为云会话，再打开授权页——不加这一步，浏览器会直接复用上一个账号。',
    loginSync: '同步本机客户端',
    loginCancel: '取消登录',
    loginPreparing: '正在准备登录…',
    loginAwaiting: '请在浏览器里完成华为云登录。没有自动打开？点下面的链接。',
    loginSwitchAwaiting: '已退出上一个华为云账号，请在浏览器里登录要添加的那个账号。',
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
    modelsRefresh: '刷新模型',
    modelsRefreshing: '正在刷新模型…',
    modelStateOn: '已启用',
    modelStateOff: '已停用',
    modelRate: '倍率 {value}（来自本机客户端控制面）',
    modelReasoning: '深度思考',
    modelsEmpty: '目录还是空的：模型只从果办上游 /models 取——先确认「账号」里有可用账号，再点右上角「刷新模型」重试。',
    modelWindowHint: '上下文窗口：越大越吃积分。选原生 = 用果办给的完整窗口。',
    modelWindowDefault: '果办原本给的是 {value}',
    modelWindowReset: '恢复',
    modelWindowAria: '{name} 的上下文窗口（token）',
    modelWindowRange: '上下文窗口要在 4096 ~ 2000000 之间（token）。',
    capImage: '图片',
    capOff: '可关闭思考',
    capImageAria: '{name}：允许发送图片',
    capOffAria: '{name}：提供「关」思考档位',
    capImageYes: '上游声明这个模型支持图片输入',
    capImageNo: '上游声明这个模型不支持图片输入',
    capImageUnknown: '上游没声明这个模型是否支持图片输入（默认不勾）',
    capOffYes: '上游声明这个模型允许关闭思考',
    capOffNo: '上游声明这个模型不允许关闭思考',
    capOffUnknown: '上游没声明这个模型是否允许关闭思考',
    hostStale: 'DSH 里还跑着旧版宿主（v{version}），页面已是新版：勾选这类新动作会被它拒绝。完全退出 DSH（含托盘图标）再启动一次即可。',

    sectionOther: '其它',
    quotaLabel: '显示额度读数',
    quotaHint: '额度来自本机客户端控制面；没有客户端时不显示。',
    refreshLabel: '重新读取状态',
    refreshHint: '重新读客户端登录态与模型目录。',
    refresh: '刷新',
    working: '处理中…',

    quotaUnknown: '—',
    quotaValue: '{remaining} / {total}',
    quotaOnlyRemaining: '剩 {remaining}',

    creditsPill: '果办 · {total}',
    creditsPillTitle: '果办剩余积分（点开看明细）',
    checkinBadge: '已签到 +{points}',
    checkinMissed: '未签到',
    expiryHint: '额度到期后作废；账号池会优先花最快过期的这一份。',
    expiryDays: '{days} 天后到期',
    expiryToday: '今天到期',
    expiryExpired: '已到期',
    panelTitle: '果办 · 积分明细',
    panelEmpty: '还没有账号：先在「设置 → 果办 OfficeAce」登录或同步。',
    checkinNone: '今日未签到',
    panelHint: '每天自动签到一次（幂等，不会多领）；明细见 设置 → 果办 OfficeAce。'
  };

  var en = {
    navLabel: 'OfficeAce',
    title: 'OfficeAce (果办)',
    desc: 'Uses the local desktop client when it is signed in; otherwise sign in once in the browser. Multiple accounts share one pool: selectable, switchable, automatic failover.',
    statusLine: '{count} account(s) · {models} model(s) in catalog',
    accountsCount: '{selected} / {total} account(s) in the pool',
    selectAll: 'Select all',
    selectNoneAction: 'Select none',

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
    loginSwitch: 'Sign in to another account',
    loginSwitchHint: 'Signs out of the current Huawei Cloud session first; without that the browser reuses the last account.',
    loginSync: 'Sync client',
    loginCancel: 'Cancel sign-in',
    loginPreparing: 'Preparing sign-in…',
    loginAwaiting: 'Finish signing in to Huawei Cloud in the browser. Not opened automatically? Use the link below.',
    loginSwitchAwaiting: 'Signed out of the previous Huawei Cloud account. Sign in with the one you want to add.',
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
    modelsRefresh: 'Refresh models',
    modelsRefreshing: 'Refreshing models…',
    modelStateOn: 'Enabled',
    modelStateOff: 'Disabled',
    modelRate: 'rate {value} (from the local client control plane)',
    modelReasoning: 'reasoning',
    modelsEmpty: 'The catalog is empty: models come only from the upstream /models call — make sure Accounts has a usable account, then press "Refresh models" to retry.',
    modelWindowHint: 'Context window: larger windows cost more credits. Native = the full window OfficeAce reports.',
    modelWindowDefault: 'OfficeAce reports {value}',
    modelWindowReset: 'Reset',
    modelWindowAria: 'Context window of {name} in tokens',
    modelWindowRange: 'Context window must be between 4096 and 2000000 tokens.',
    capImage: 'Image',
    capOff: 'Can disable',
    capImageAria: '{name}: accept image input',
    capOffAria: '{name}: offer the “off” thinking level',
    capImageYes: 'Upstream declares this model accepts image input',
    capImageNo: 'Upstream declares this model does not accept image input',
    capImageUnknown: 'Upstream does not declare image input for this model (unchecked by default)',
    capOffYes: 'Upstream declares this model allows disabling thinking',
    capOffNo: 'Upstream declares this model does not allow disabling thinking',
    capOffUnknown: 'Upstream does not declare whether thinking can be disabled',
    hostStale: 'DSH is still running an old host (v{version}) while the page is new, so new actions like checking models get rejected. Quit DSH completely (tray included) and start it again.',

    sectionOther: 'Other',
    quotaLabel: 'Show quota',
    quotaHint: 'Quota comes from the local client control plane; hidden when no client is running.',
    refreshLabel: 'Reload status',
    refreshHint: 'Re-read the client session and the model catalog.',
    refresh: 'Refresh',
    working: 'Working…',

    quotaUnknown: '—',
    quotaValue: '{remaining} / {total}',
    quotaOnlyRemaining: 'remaining {remaining}',

    creditsPill: 'OfficeAce · {total}',
    creditsPillTitle: 'Remaining OfficeAce points (click for details)',
    checkinBadge: 'Checked in +{points}',
    checkinMissed: 'Not checked in',
    expiryHint: 'Credits expire; the pool spends the soonest-expiring credits first.',
    expiryDays: 'expires in {days}d',
    expiryToday: 'expires today',
    expiryExpired: 'expired',
    panelTitle: 'OfficeAce · Credits',
    panelEmpty: 'No accounts yet: sign in or sync in Settings → OfficeAce.',
    checkinNone: 'Not checked in today',
    panelHint: 'Checked in automatically once a day; see Settings → OfficeAce for details.'
  };

  var loader = globalThis.__ModuleLoader__;
  if (loader === undefined) return;

  loader.load({
    id: BUNDLE_NAME,
    factory: function factory(require) {
      var React = require('react');
      var h = React.createElement;
      // portal 用：固定定位会被带 transform 的祖先劫持成局部坐标，挂到 body 才是视口坐标。
      var ReactDOM;
      try {
        ReactDOM = require('react-dom');
      } catch (error) {
        ReactDOM = undefined;
      }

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

      /**
       * 积分读数：只显示整数。
       *
       * 果办控制面回的是小数（`3707.578594285714`），印在输入框旁边太长也太吵；
       * 用户要的就是「还剩三万多分」这个量级。向下取整而不是四舍五入 —— 0.9 分也是
       * 「不到 1 分」，四舍五入成 1 会让人以为还有一整分可用。
       */
      function creditsText(value) {
        if (value === undefined || value === null || typeof value !== 'number' || !isFinite(value)) return '—';
        return Math.floor(value).toLocaleString();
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

      /** 客户端记的窗口档位：200K / 500K / 原生。与果办客户端自己的下拉一致。 */
      var WINDOW_TIERS = [
        { value: 200000, label: '200K' },
        { value: 500000, label: '500K' }
      ];

      /** 这条模型当前生效的窗口（覆盖优先，其次上游读数）。 */
      function effectiveWindow(model) {
        if (typeof model.contextWindow === 'number' && isFinite(model.contextWindow) && model.contextWindow > 0) {
          return model.contextWindow;
        }
        return 0;
      }

      /**
       * 下拉里给哪几档。
       *
       * 照果办客户端：只有比 200K 大的模型才给 200K，只有比 500K 大的才给 500K，
       * 最后一项永远是模型自己的原生窗口 —— 给一档比原生还大的只会让上游拒绝。
       */
      function windowChoices(model) {
        var current = effectiveWindow(model);
        var native = typeof model.contextWindowDefault === 'number' && model.contextWindowDefault > 0
          ? model.contextWindowDefault
          : current;
        if (native <= 0) return [];
        var choices = [];
        WINDOW_TIERS.forEach(function (tier) {
          if (native > tier.value) choices.push({ value: tier.value, label: tier.label });
        });
        choices.push({ value: native, label: compactWindow(native) });
        /* 手改过的值不在上面任何一档里时也要能显示：否则下拉会静默跳到第一档，
           用户看到的「已选 200K」和他实际存的 600K 对不上。 */
        var known = choices.some(function (choice) { return choice.value === current; });
        if (!known && current > 0) choices.push({ value: current, label: compactWindow(current) });
        return choices;
      }

      /** 上下文窗口压成 `1M` / `198K`；没有读数返回 undefined（不写「未知」占位）。 */
      function compactWindow(tokens) {
        if (typeof tokens !== 'number' || !isFinite(tokens) || tokens <= 0) return undefined;
        if (tokens >= 1048576) return String(Number((tokens / 1048576).toFixed(1))) + 'M';
        if (tokens >= 1024) return String(Math.round(tokens / 1024)) + 'K';
        return String(tokens);
      }

      /**
       * 额度到期徽标：只有 7 天内到期才提醒（再远就不是「快过期」）。
       *
       * 读不到到期时间就不显示 —— 池里那两个排序键靠的正是它，没有读数时不该编一句话。
       */
      function expiryBadge(quota, t) {
        if (quota === undefined || quota === null) return undefined;
        var at = quota.nearestExpiryMs;
        if (typeof at !== 'number' || !isFinite(at)) return undefined;
        var days = (at - Date.now()) / 86400000;
        if (days > 7) return undefined;
        var tone = days <= 3 ? 'warn' : undefined;
        if (days <= 0) return { text: t('expiryExpired'), tone: 'warn' };
        if (days < 1) return { text: t('expiryToday'), tone: 'warn' };
        return { text: format(t('expiryDays'), { days: String(Math.round(days)) }), tone: tone };
      }

      /** 账号名：优先展示名，其次 userName，最后 id 尾部。 */
      function accountName(account) {
        if (typeof account.label === 'string' && account.label !== '') return account.label;
        if (typeof account.userName === 'string' && account.userName !== '') return account.userName;
        return String(account.id || '').slice(-8);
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

      /** 一节：标题（14/600）+ 可选说明 + 可选右侧动作，下面跟一张列表。
       *
       *  说明与动作放在标题行里，和列表本身分开：列表只装「可操作的条目」，
       *  这样行与行之间的分隔线才只出现在条目之间。
       */
      function Section(props) {
        return h('section', { className: 'dshc-section' },
          h('div', { className: 'dshc-section-head' },
            h('div', { className: 'dshc-section-title-row' },
              h('h3', { className: 'dshc-section-title' }, props.label),
              props.aside !== undefined && props.aside !== null
                ? h('div', { className: 'dshc-section-aside' }, props.aside)
                : null
            ),
            props.hint !== undefined && props.hint !== null
              ? h('p', { className: 'dshc-section-hint' }, props.hint)
              : null
          ),
          h('div', { className: 'dshc-list' }, props.children)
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
       *  一行装下「勾选框 / 名称+来源状态 / 额度+操作」：宿主内容列约 700px，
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
        // 额度到期提醒：池的「快过期先花」就是看这个，界面必须让人看得到凭什么先花它。
        var expiry = expiryBadge(account.quota, t);
        if (expiry !== undefined) {
          badges.push(h('span', {
            key: 'exp',
            className: 'dshc-badge',
            'data-tone': expiry.tone,
            title: t('expiryHint')
          }, expiry.text));
        }

        // 每日签到：云端有今天的条目就是「已签到 +N」，否则标「未签到」（照 WorkBuddy 的签到列）。
        if (account.checkinToday !== undefined && account.checkinToday !== null) {
          badges.push(h('span', {
            key: 'ck',
            className: 'dshc-badge',
            'data-tone': 'ok',
            title: account.checkinToday.claimedAt === undefined ? '' : String(account.checkinToday.claimedAt)
          }, format(t('checkinBadge'), { points: String(account.checkinToday.points) })));
        } else {
          badges.push(h('span', { key: 'ck', className: 'dshc-badge' }, t('checkinMissed')));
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
        else if (view.phase === 'awaiting-user') text = view.switchAccount === true ? t('loginSwitchAwaiting') : t('loginAwaiting');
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

      /** 页头：28px 图标 + 标题（版本号做成小胶囊）+ 说明 + 状态摘要。 */
      function PageHead(props) {
        var t = props.t;
        return h('header', { className: 'dshc-head' },
          h('span', { className: 'dshc-head-icon' }, h(SectionIcon, { size: 18 })),
          h('h2', { className: 'dshc-title' },
            t('title'),
            props.version !== undefined ? h('span', { className: 'dshc-version' }, 'v' + props.version) : null
          ),
          h('p', { className: 'dshc-desc' }, props.desc !== undefined && props.desc !== null ? props.desc : t('desc')),
          h('p', { className: 'dshc-status' },
            h('span', {
              className: 'dshc-dot',
              'data-tone': props.ok === true ? 'ok' : 'idle',
              'aria-hidden': 'true'
            }),
            h('span', null, props.statusLine)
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

        /** 全选 / 全不选：一次把整份成员表发过去，别逐条发几十个请求。 */
        function setMembers(checked) {
          void run('members', {
            accountIds: checked ? accounts.map(function (account) { return account.id; }) : []
          });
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

        var selectedCount = 0;
        accounts.forEach(function (account) { if (account.inPool === true) selectedCount += 1; });

        /* 板块：导航项与右侧内容同源，避免两处各写一份标签。 */
        var tabs = [
          { id: 'accounts', label: t('groupAccounts') },
          { id: 'models', label: t('groupModels') }
        ];
        var activeTabIndex = 0;
        tabs.forEach(function (tab, index) {
          if (tab.id === activeTab) activeTabIndex = index;
        });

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
              className: 'dshc-banner',
              'data-tone': notice.ok === true ? 'ok' : 'warn',
              'aria-live': 'polite'
            }, notice.text)
          : null;

        /**
         * 宿主能力握手：新版快照带 `features`，旧宿主没有这个字段 —— 它的动作白名单里
         * 没有 `toggle-model`，点了只会收到「未知动作」。这不是页面 bug，是 DSH 进程
         * 还停在旧宿主上：整进程退出再启动才会加载新代码。
         */
        var hostFeatures = view !== undefined && Array.isArray(view.features) ? view.features : [];
        var hostStale = view !== undefined && hostFeatures.indexOf('toggle-model') === -1;
        var staleRow = hostStale
          ? h('p', {
              key: 'stale',
              className: 'dshc-banner',
              'data-tone': 'warn'
            }, format(t('hostStale'), { version: view.version === undefined ? '—' : view.version }))
          : null;

        var paneRows;
        if (activeTab === 'models') {
          /* 模型页：一张勾选表。勾上的才发给 DSH，选择器里就只出现这些。 */
          var checkedCount = 0;
          models.forEach(function (model) { if (model.enabled !== false) checkedCount += 1; });
          var modelRows = models.map(function (model) {
            var enabled = model.enabled !== false;
            var displayName = typeof model.displayName === 'string' && model.displayName !== ''
              ? model.displayName
              : (typeof model.name === 'string' && model.name !== '' ? model.name : model.id);
            var isGear = model.gear === true;
            /* 倍率来自本机控制面（`coefficient`）；缺失就是没有读数，不占位也不显示 0。 */
            var coefficient = typeof model.coefficient === 'number' && isFinite(model.coefficient) && model.coefficient > 0
              ? model.coefficient
              : undefined;
            var label = coefficient === undefined
              ? displayName
              : displayName + ' ·' + String(Number(coefficient.toFixed(2))) + 'x';
            /* 第二行：上游 id + 上游给的上下文窗口 + 是否支持深度思考（没有读数就不写）。 */
            var meta = [model.id];
            var context = compactWindow(model.contextWindow);
            if (context !== undefined) meta.push(context);
            if (model.supportsReasoning === true) meta.push(t('modelReasoning'));
            /* 能力勾选：照 WorkBuddy 的「图片 / 可关闭思考」两个行内复选框。 */
            var upstreamImage = model.upstreamSupportsImageInput;
            var upstreamOff = model.upstreamSupportsDisableReasoning;
            var imageChecked = model.imageSelected === true;
            var offChecked = model.offSelected === true;
            var imageHint = upstreamImage === true ? t('capImageYes')
              : upstreamImage === false ? t('capImageNo') : t('capImageUnknown');
            var offHint = upstreamOff === true ? t('capOffYes')
              : upstreamOff === false ? t('capOffNo') : t('capOffUnknown');
            return h('div', {
              key: model.id,
              className: 'dshc-model',
              'data-enabled': enabled ? 'true' : 'false'
            },
              h('div', { className: 'dshc-model-head' },
                h('input', {
                  type: 'checkbox',
                  className: 'dshc-check',
                  checked: enabled,
                  disabled: busy || hostStale,
                  'aria-label': label,
                  onChange: function () {
                    void run('toggle-model', { modelId: model.id, enabled: !enabled });
                  }
                }),
                h('span', { className: 'dshc-model-copy' },
                  h('span', { className: 'dshc-model-name', title: model.id }, label)
                ),
                h('span', { className: 'dshc-model-state' }, enabled ? t('modelStateOn') : t('modelStateOff')),
                isGear ? null : h('div', { className: 'dshc-model-controls' },
                  /* 图片 */
                  h('label', {
                    className: 'dshc-cap',
                    title: imageHint,
                    'data-cap': 'image'
                  },
                    h('input', {
                      type: 'checkbox',
                      checked: imageChecked,
                      disabled: busy || hostStale,
                      'aria-label': format(t('capImageAria'), { name: displayName }),
                      onChange: function () {
                        void run('set-model-capability', { modelId: model.id, capability: 'image', selected: !imageChecked });
                      }
                    }),
                    h('span', null, t('capImage'))
                  ),
                  /* 可关闭思考 */
                  h('label', {
                    className: 'dshc-cap',
                    title: offHint,
                    'data-cap': 'off'
                  },
                    h('input', {
                      type: 'checkbox',
                      checked: offChecked,
                      disabled: busy || hostStale,
                      'aria-label': format(t('capOffAria'), { name: displayName }),
                      onChange: function () {
                        void run('set-model-capability', { modelId: model.id, capability: 'off', selected: !offChecked });
                      }
                    }),
                    h('span', null, t('capOff'))
                  ),
                  /* 上下文窗口：照果办客户端的做法给固定几档（200K / 500K / 原生）。 */
                  h('span', { className: 'dshc-model-window' },
                    h('select', {
                      className: 'dshc-select',
                      'data-size': 'window',
                      value: String(effectiveWindow(model)),
                      disabled: busy || hostStale,
                      'aria-label': format(t('modelWindowAria'), { name: displayName }),
                      title: model.contextWindowOverride === undefined
                        ? t('modelWindowHint')
                        : format(t('modelWindowDefault'), { value: compactWindow(model.contextWindowDefault) }),
                      onChange: function (event) {
                        var picked = Number(event.target.value);
                        if (!isFinite(picked) || picked <= 0) return;
                        if (picked === model.contextWindow) return;
                        var native = typeof model.contextWindowDefault === 'number' ? model.contextWindowDefault : picked;
                        var next = picked === native && model.contextWindowOverride !== undefined ? null : picked;
                        void run('set-context-window', { modelId: model.id, contextWindow: next });
                      }
                    },
                      windowChoices(model).map(function (choice) {
                        return h('option', { key: String(choice.value), value: String(choice.value) }, choice.label);
                      })
                    ),
                    model.contextWindowOverride === undefined
                      ? null
                      : h('button', {
                          type: 'button',
                          className: 'dshc-btn',
                          'data-size': 'sm',
                          disabled: busy,
                          title: format(t('modelWindowDefault'), { value: compactWindow(model.contextWindowDefault) }),
                          onClick: function () {
                            void run('set-context-window', { modelId: model.id, contextWindow: null });
                          }
                        }, t('modelWindowReset'))
                  )
                )
              ),
              h('div', { className: 'dshc-model-details' },
                h('span', { className: 'dshc-model-id' }, meta.join(' · '))
              )
            );
          });
          var modelList = models.length === 0
            ? h('div', { className: 'dshc-empty' },
                h('p', { className: 'dshc-empty-text' }, t('modelsEmpty')),
                h('button', {
                  type: 'button',
                  className: 'dshc-btn',
                  'data-size': 'sm',
                  disabled: busy,
                  onClick: function () { void run('refresh', {}); }
                }, t('refresh'))
              )
            : modelRows;
          paneRows = [
            h(Section, {
              key: 'models',
              label: t('modelsLabel'),
              hint: format(t('modelsHint'), { checked: checkedCount, total: models.length }),
              // 照 WorkBuddy 的模型板块：标题行右侧一枚「刷新模型」，按下即重拉上游目录。
              aside: h('button', {
                type: 'button',
                className: 'dshc-btn',
                disabled: busy,
                onClick: function () { void run('refresh', {}); }
              }, busy ? t('modelsRefreshing') : t('modelsRefresh'))
            }, modelList)
          ];
        } else {
          /* 账号页：五节 —— 本机客户端 / 登录 / 账号 / 账号池 / 其它。
             每节自带列表，节与节之间只隔 18px；不再用「小标题 + 同一张卡」那种糊在一起的写法。 */
          var accountGroups = [];
          accountGroups.push(h(Section, { key: 'desktop', label: t('sectionDesktop') },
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

          accountGroups.push(h(Section, { key: 'login', label: t('sectionLogin') },
            h(Row, {
              key: 'login',
              label: t('loginLabel'),
              hint: accounts.length === 0 ? t('loginHint') : t('loginSwitchHint'),
              aside: h('button', {
                type: 'button',
                className: 'dshc-btn',
                disabled: busy || isLoginActive(login),
                // 已经有账号时默认按「换账号」走：华为云 SSO 会话还在，不先登出的话
                // 授权页会直接复用上一个账号，用户看到的永远是同一个人。
                onClick: function () { void run('login-start', { switchAccount: accounts.length > 0 }); }
              }, busy ? t('working') : accounts.length === 0 ? t('loginAdd') : t('loginSwitch'))
            }),
            h(LoginStatus, {
              key: 'status',
              view: login,
              t: t,
              busy: busy,
              onCancel: function () { void run('login-cancel', {}); }
            })
          ));

          accountGroups.push(h(Section, {
            key: 'accounts',
            label: t('accountsLabel'),
            hint: t('accountsHint'),
            aside: accounts.length === 0
              ? null
              : h(React.Fragment, null,
                  h('span', { className: 'dshc-section-count' }, format(t('accountsCount'), {
                    selected: selectedCount,
                    total: accounts.length
                  })),
                  h('button', {
                    type: 'button',
                    className: 'dshc-btn',
                    'data-size': 'sm',
                    disabled: busy,
                    onClick: function () { setMembers(true); }
                  }, t('selectAll')),
                  h('button', {
                    type: 'button',
                    className: 'dshc-btn',
                    'data-size': 'sm',
                    disabled: busy,
                    onClick: function () { setMembers(false); }
                  }, t('selectNoneAction'))
                )
          },
            accounts.length === 0
              ? h('div', { key: 'empty', className: 'dshc-empty' },
                  h('p', { className: 'dshc-empty-text' }, t('empty')),
                  h('button', {
                    type: 'button',
                    className: 'dshc-btn',
                    'data-size': 'sm',
                    disabled: busy,
                    onClick: function () { void run('sync-desktop', {}); }
                  }, t('syncBtn'))
                )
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

          accountGroups.push(h(Section, { key: 'pool', label: t('sectionPool') },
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

          accountGroups.push(h(Section, { key: 'other', label: t('sectionOther') },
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

        if (staleRow !== null) paneRows = [staleRow].concat(paneRows);

        return h('div', { className: 'dshc-root' },
          h(PageHead, {
            t: t,
            version: view !== undefined ? view.version : undefined,
            statusLine: format(t('statusLine'), {
              count: accounts.length,
              models: models.length
            }),
            ok: accounts.some(function (account) { return account.usable === true; })
          }),

          h('div', {
            className: 'dshc-tabs',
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
                className: 'dshc-tab',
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
            className: 'dshc-panel',
            role: 'tabpanel',
            id: 'dshc-pane',
            'aria-labelledby': 'dshc-tab-' + activeTab
          },
            paneNotice,
            staleRow,
            paneRows
          )
        );
      }

      /**
       * 输入框右侧、模型选择器紧前面的积分读数（`conversation.input.right`）。
       *
       * 为什么是 `input.right` 而不是 `input.left`：宿主把 `input.right` 渲染在模型选择器
       * **紧前面**，读数回答的正是「这次对话花的是哪份积分」，贴着模型才读得顺；
       * `input.left` 贴着权限控件，会把读数和用户要点的下拉挤在一起。
       *
       * 数字取「本轮实际在用的账号」（`activeId`，池换号后跟着变），没有再退手动选定的；
       * 两者都没有读数时整块不渲染 —— 读不到就不显示，不印 `0`（会被读成额度用完）。
       */
      var CREDITS_POLL_MS = 60000;

      /** 状态里当前生效账号的剩余积分；读不到返回 `undefined`。 */
      function creditsOf(view) {
        if (view === undefined || view === null) return undefined;
        var accounts = accountsOf(view);
        var preferred = view.activeId !== undefined ? view.activeId : view.selectedId;
        var chosen;
        accounts.forEach(function (account) {
          if (chosen !== undefined) return;
          if (account !== null && typeof account === 'object' && account.id === preferred) chosen = account;
        });
        if (chosen === undefined) {
          // 池还没挑人（或快照来自旧宿主）时退回第一条读得到额度的账号。
          accounts.forEach(function (account) {
            if (chosen !== undefined) return;
            if (account === null || typeof account !== 'object') return;
            if (account.quota !== undefined && account.quota !== null && typeof account.quota.remaining === 'number') {
              chosen = account;
            }
          });
        }
        var quota = chosen === undefined ? undefined : chosen.quota;
        if (quota === undefined || quota === null) return undefined;
        if (typeof quota.remaining !== 'number' || !isFinite(quota.remaining)) return undefined;
        return quota.remaining;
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
       * 自己带一条轮询：设置页与这里各管各的定时器。
       *
       * 共用 `startTicker`/`stopTicker` 会出真 bug —— 设置页一卸载就把常驻的读数停掉，
       * 而读数恰好在设置页关掉之后才最常被看见。
       */
      function useCreditsReading() {
        var state = React.useState(snapshot);
        var setCurrent = state[1];
        React.useEffect(function () {
          var cancelled = false;
          var timer;
          function tick() {
            if (cancelled) return;
            void loadStatus().then(function () {
              if (cancelled) return;
              setCurrent(snapshot);
              timer = setTimeout(tick, CREDITS_POLL_MS);
            });
          }
          tick();
          return function () {
            cancelled = true;
            if (timer !== undefined) clearTimeout(timer);
          };
        }, []);
        return state[0];
      }

      /** 积分明细弹层：账号 / 剩余积分 / 今日签到，一行一个账号。数据来自状态快照，
       *  与读数共用同一次轮询（useCreditsReading），不自开第二个定时器。 */
      function CreditsPanel(props) {
        var t = props.t;
        var view = props.view;
        var checkin = view !== undefined && view !== null && view.checkin !== undefined ? view.checkin : undefined;
        return h('div', { className: 'dshc-credits-panel', 'data-dshc-credits-panel': '1', style: props.style },
          h('div', { className: 'dshc-credits-panel-title' }, t('panelTitle')),
          accountsOf(view).length === 0
            ? h('p', { className: 'dshc-credits-hint' }, t('panelEmpty'))
            : h('div', { className: 'dshc-credits-list' },
                accountsOf(view).map(function (account) {
                  var quota = account.quota;
                  var state = checkin !== undefined && checkin.accounts !== undefined && checkin.accounts !== null
                    ? checkin.accounts[account.id]
                    : undefined;
                  /* 签到明细以云端为准：订阅响应里今天的 daily-checkin 条目比「我们自己
                     有没有签过」更真——客户端签了、别的入口签了，这里都显示。 */
                  var today = account.checkinToday;
                  var tone = today !== undefined && today !== null
                    ? 'claimed'
                    : state === undefined ? 'none' : state.outcome;
                  var text;
                  if (today !== undefined && today !== null) {
                    var at = '';
                    if (typeof today.claimedAt === 'string' && today.claimedAt !== '') {
                      var when = new Date(today.claimedAt);
                      if (!isNaN(when.getTime())) {
                        at = ' · ' + String(when.getHours()).padStart(2, '0') + ':' + String(when.getMinutes()).padStart(2, '0');
                      }
                    }
                    text = (today.name !== '' ? today.name : '每日签到') + ' +' + String(today.points) + at;
                  } else if (state !== undefined) {
                    text = state.message;
                  } else {
                    text = t('checkinNone');
                  }
                  return h('div', { key: account.id, className: 'dshc-credits-row' },
                    h('span', { className: 'dshc-credits-name', title: account.id }, account.label),
                    h('span', { className: 'dshc-credits-num' }, quota !== undefined && quota !== null && typeof quota.remaining === 'number' ? creditsText(quota.remaining) : '—'),
                    h('span', { className: 'dshc-credits-checkin', 'data-tone': tone }, text)
                  );
                })
              ),
          h('p', { className: 'dshc-credits-hint' }, t('panelHint'))
        );
      }

      function ComposerCredits(props) {
        var t = props.t;
        var view = useCreditsReading();
        var credits = creditsOf(view);
        var openState = React.useState(false);
        var open = openState[0];
        var setOpen = openState[1];
        var rectState = React.useState(undefined);
        var rect = rectState[0];
        var setRect = rectState[1];

        // 开着的时候：点面板/触发文字以外的地方关，Esc 也关。
        React.useEffect(function () {
          if (!open) return undefined;
          var onDown = function (event) {
            var target = event.target;
            var hit = target !== undefined && target !== null && typeof target.closest === 'function'
              ? target.closest('[data-dshc-credits-panel],[data-dshc-credits-pill]')
              : null;
            if (hit !== null) return;
            setOpen(false);
          };
          var onKey = function (event) {
            if (event.key === 'Escape') setOpen(false);
          };
          document.addEventListener('mousedown', onDown);
          document.addEventListener('keydown', onKey);
          return function () {
            document.removeEventListener('mousedown', onDown);
            document.removeEventListener('keydown', onKey);
          };
        }, [open]);

        if (credits === undefined) return null;
        return h('span', { className: 'dshc-credits', 'data-officeace-credits': true },
          h('span', {
            className: 'dshc-credits-btn',
            title: t('creditsPillTitle'),
            'data-dshc-credits-pill': '1',
            'data-open': open ? 'true' : 'false',
            onClick: function (event) {
              var node = event.currentTarget;
              if (node !== undefined && node !== null && typeof node.getBoundingClientRect === 'function') {
                var box = node.getBoundingClientRect();
                var flip = box.bottom + 280 > window.innerHeight;
                setRect({
                  left: box.left,
                  top: flip ? undefined : box.bottom + 6,
                  bottom: flip ? window.innerHeight - box.top + 6 : undefined
                });
              }
              setOpen(!open);
            }
          },
            format(t('creditsPill'), { total: creditsText(credits) })
          ),
          open && view !== undefined
            ? (function () {
                var panel = h(CreditsPanel, {
                  t: t,
                  view: view,
                  style: rect === undefined ? {} : { left: rect.left, top: rect.top, bottom: rect.bottom }
                });
                if (ReactDOM !== undefined && typeof ReactDOM.createPortal === 'function') {
                  return ReactDOM.createPortal(panel, document.body);
                }
                return panel;
              })()
            : null
        );
      }

      /**
       * 读数的门控：照 WorkBuddy 的 `ComposerCreditsGate`，严格正向——
       * 只有**确定**本会话的模型来自果办（`providerOf(props) === PROVIDER_ID`）时才画。
       *
       * 以前的规则是「投影读不到 = 我不知道 = 照旧显示」，而**新会话还没选模型**时
       * 宿主根本不投 `modelSelection`：于是同一个输入框里几家连接器的余额（果办 /
       * WPS灵犀 / 小浣熊 …）全堆在一排。读不到不是「不确定」，是「这一格还没有值」，
       * 所以这里连异常都不放行——读抛了就当不是我的。
       */
      function ComposerCreditsGate(props) {
        if (providerOf(props) !== PROVIDER_ID) return null;
        return h(ComposerCredits, props);
      }

      /**
       * 从宿主投影读「本会话当前用的是哪家 provider」。
       *
       * `next` 优先于 `lastUsed`：已经选了但还没发出去的选择，仍是输入框上显示的那个
       * （外壳的 ModelDirectory.syncInputs 也是这个优先级）。
       * 没给 API / 没值 / 读抛异常，一律 undefined（= 不知道，就不画）。
       */
      function providerOf(props) {
        if (props === undefined || props === null) return undefined;
        if (typeof props.useProjection !== 'function') return undefined;
        var projection;
        try {
          projection = props.useProjection('modelSelection');
        } catch (error) {
          return undefined;
        }
        if (projection === undefined || projection === null) return undefined;
        var next = projection.next === undefined || projection.next === null ? projection.lastUsed : projection.next;
        if (next === undefined || next === null) return undefined;
        return typeof next.provider === 'string' && next.provider !== '' ? next.provider : undefined;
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

        // 输入框这行、模型选择器紧前方的积分读数（`果办 · 3,707`）——照 WorkBuddy 的
        // composer credits：挂 `conversation.input.right`（order 4），组件内部按
        // `modelSelection` 投影做 provider 门控；这是输入框上唯一一处积分读数。
        injectSlot('conversation.input.right', function () {
          return ctx.slots.register(
            {
              name: 'conversation.input.right',
              id: BUNDLE_NAME + '-credits',
              order: 4,
              locale: namespace,
              inject: function () {
                return { t: t };
              }
            },
            ComposerCreditsGate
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
