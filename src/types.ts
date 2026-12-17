/**
 * 全插件共享类型的唯一归属地。
 *
 * 并行开发时每个模块都依赖这里的形状：凭据（`StoredAccount`）、池候选
 * （`PoolCandidate`）、状态快照（`StatusSnapshot`）。改这里的字段等于改模块间契约，
 * 必须同时改 `test/contract.test.ts` 里钉住的形状。
 *
 * @module dsh-connect-huaweicloud/types
 */

/**
 * 一条账号凭据。
 *
 * 两种来源共用一个形状：`origin` 说明它是**读来的**还是**登来的**，二者能续期与否
 * 完全不同——`import` 的 STS 用的是客户端自己那把 DPoP 私钥，本插件拿不到，
 * 所以过期后只能让用户重新同步或重新登录。
 */
export interface StoredAccount {
  /** 稳定 id：`acc_<sha256(身份) 前 16 位>`，见 `credentials/vault.ts`。 */
  readonly id: string;
  /** 账号身份串（优先 userId，其次 userName）；同一身份永远算出同一个 id。 */
  readonly accountKey: string;
  /** 展示名。 */
  readonly label: string;
  /** 上游 userId；读不到时为空串。 */
  readonly userId: string;
  /** 上游 userName；读不到时为空串。 */
  readonly userName: string;

  /** 这份凭据从哪来。 */
  readonly origin: 'login' | 'import' | 'import+oauth';
  /** STS 凭据：登录得到的那份。缺它就只能用 `gateway` 直接推理。 */
  readonly sts?: StsCredential;
  /** 模型网关凭据：Basic(appKey:appSecret)，不随 STS 过期。 */
  readonly gateway?: GatewayCredential;

  readonly savedAtMs: number;
  /** 上一次成功同步/登录的时间；卡片显示用。 */
  readonly syncedAtMs: number;
  /** 上一次同步失败的分类原因；非空表示这条记录可能是坏的。 */
  readonly syncError?: string;
}

/** 华为云 STS 凭据；`dpopPrivateJwk` 丢失等于 refresh_token 作废。 */
export interface StsCredential {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly securityToken: string;
  readonly projectId: string;
  /** ISO 8601；解析不出来时为空串。 */
  readonly expiresAt: string;
  /** 一次性：每续一次上游就换一个新的，必须立刻落盘。 */
  readonly refreshToken: string;
  /** 与 refresh_token 绑定的 DPoP 私钥（JWK）。 */
  readonly dpopPrivateJwk: DpopJwk;
  readonly domainId: string;
  /** 登录者的展示名（refresh_token user_profile 的 user_name）；没有时缺省。 */
  readonly userName?: string;
}

/** P-256 私钥的 JWK 形态；只落自己的仓库，不进日志。 */
export interface DpopJwk {
  readonly kty: string;
  readonly crv: string;
  readonly x: string;
  readonly y: string;
  readonly d: string;
}

/** 模型网关凭据。`base` 已带 scheme 与 `/v2` 后缀。 */
export interface GatewayCredential {
  readonly base: string;
  readonly appKey: string;
  readonly appSecret: string;
  /** 云端另发的 MaaS key；有则一并带上，没有也不影响。 */
  readonly maasApiKey?: string;
}

/**
 * 池挑选用的一个候选。
 *
 * 纯数据：`host/pool.ts` 只读它、不读磁盘、不发请求，因此可以脱离 IO 单测。
 */
export interface PoolCandidate {
  readonly id: string;
  /** 用户是否把它勾进池。空勾选名单合法的含义是「一个都没勾」，不是「全勾」。 */
  readonly inPool: boolean;
  /** 此刻能不能拿它发请求（令牌未过期、不在冷却、上次探测不是硬失败）。 */
  readonly usable: boolean;
  /** 不可用的分类原因，直接给界面显示。 */
  readonly reason?: string;
  /** 剩余积分；`undefined` 表示**读不到**，不是 0。 */
  readonly credits?: number;
  /** 最近到期的那份额度；`undefined` 表示没有到期额度。 */
  readonly nearestExpiryMs?: number;
  /** 凭据自身的到期时间，用于「凭据新」这一排序键。 */
  readonly expiresAtMs?: number;
}

/** 一次池挑选的结果。`id` 为 `undefined` 表示池里一个可用账号都没有。 */
export interface PoolChoice {
  readonly id?: string;
  /** 为什么没挑到/只挑到它；给日志与界面用。 */
  readonly reason: string;
}

/** 账号的可用性判定。 */
export interface Usability {
  readonly usable: boolean;
  readonly reason?: string;
}

/** 今天的每日签到明细（云端订阅响应的 bonus_skus）。 */
export interface CheckinTodayView {
  readonly name: string;
  readonly points: number;
  /** 领取时刻（ISO）；客户端转成本地时间显示。 */
  readonly claimedAt?: string;
}

/** 账号额度读数（只读，不写上游）。 */
export interface QuotaReading {
  /** 总积分；读不到时 `undefined`。 */
  readonly total?: number;
  readonly used?: number;
  readonly remaining?: number;
  /** 套餐名。 */
  readonly plan?: string;
  /**
   * 最近一份**还有余额**的额度什么时候到期（毫秒）。
   *
   * 账号池的「快过期先花」就靠它：过期作废的积分是纯损失，先花临期的那一份。
   * `undefined` 表示读不到 / 没有会过期的额度（trial 那种），此时不参与临期比较。
   */
  readonly nearestExpiryMs?: number;
  /** 今天的每日签到明细；云端响应里没有今天的条目时缺省。 */
  readonly checkinToday?: CheckinTodayView;
  readonly readAtMs: number;
  /** 读取失败的原因；非空表示这次读数无效。 */
  readonly error?: string;
}

/** 卡片里一行账号的展示数据。**不含任何令牌**。 */
export interface AccountView {
  readonly id: string;
  readonly label: string;
  readonly userName: string;
  readonly origin: StoredAccount['origin'];
  /** 有 STS 就能续期；`import` 来的没有这把私钥。 */
  readonly renewable: boolean;
  readonly hasGateway: boolean;
  /** STS 还剩多少毫秒过期；没有 STS 时为 `undefined`。 */
  readonly stsRemainingMs?: number;
  readonly inPool: boolean;
  readonly usable: boolean;
  readonly reason?: string;
  readonly quota?: QuotaReading;
  /** 今天的每日签到明细（来自额度读数）；弹窗展示用。 */
  readonly checkinToday?: CheckinTodayView;
  readonly syncedAtMs: number;
  readonly syncError?: string;
}

/** 登录会话的相位。`done` 之后不再变化。 */
export type LoginPhase =
  | 'idle'
  | 'preparing'
  | 'awaiting-user'
  | 'exchanging'
  | 'fetching-gateway'
  | 'done'
  | 'failed'
  | 'cancelled';

/** 一次进行中的登录。 */
export interface LoginSessionView {
  readonly phase: LoginPhase;
  /** 浏览器要打开的地址；`preparing` 阶段还没有。 */
  readonly authorizeUrl?: string;
  /** 走的是哪条回调路线：云端取码还是本机回环。 */
  readonly route?: 'cloud' | 'loopback';
  /** 失败时的人话原因。 */
  readonly message?: string;
  /** 失败分类码，界面据此给建议。 */
  readonly errorCode?: LoginErrorCode;
  /** 这次登录是「换账号」模式：打开浏览器前先清掉华为云 SSO 会话。 */
  readonly switchAccount?: boolean;
  readonly startedAtMs: number;
}

/** 登录失败的闭集原因码；文案由界面决定，不靠字符串匹配。 */
export type LoginErrorCode =
  | 'state-register-failed'
  | 'authorize-failed'
  | 'code-timeout'
  | 'token-exchange-failed'
  | 'gateway-unavailable'
  | 'cancelled'
  | 'unknown';

/** 目录里一个模型的展示数据。字段与上游 `GatewayModel` 同形，但这里是界面的契约。 */
export interface ModelView {
  readonly id: string;
  /** 展示名；上游不给人类可读名时等于 `id`。 */
  readonly name: string;
  /** 果办目录里的人类可读名（`DeepSeek-V4.1-Flash-1017`）。 */
  readonly displayName?: string;
  /**
   * 上下文窗口（token）。果办目录给了就用它的（`1M` / `198K`），没给才用本地兜底值
   * —— 兜底值只用于 DSH 侧预算。
   */
  readonly contextWindow: number;
  readonly maxTokens: number;
  readonly supportsImages: boolean;
  /** 果办目录的 `isReasoning`：为 true 时 DSH 的思考档位选择器才会出现。 */
  readonly supportsReasoning?: boolean;
  /** 消费倍率（本机控制面）；界面把它并在名字后面（`·0.18x`）。 */
  readonly coefficient?: number;
  /** 用户是否勾选了它：只有勾上的才会出现在 DSH 的模型选择器里。 */
  readonly enabled: boolean;
  /** 果办档位（Auto/快速/均衡/极致）：窗口跟着具体模型走，界面不给它单独的数字框。 */
  readonly gear?: boolean;
  /** 用户手改的上下文窗口；缺省表示这个模型跟上游读数走。 */
  readonly contextWindowOverride?: number;
  /** 覆盖生效时上游/果办原本给的窗口；界面显示「默认 …」用。 */
  readonly contextWindowDefault?: number;
  /** 上游原始声明：这个模型能不能收图（`supportsImageInput`）；缺省 = 上游没声明。 */
  readonly upstreamSupportsImageInput?: boolean;
  /** 上游原始声明：这个模型是否允许关闭思考；缺省 = 上游没声明。 */
  readonly upstreamSupportsDisableReasoning?: boolean;
  /** 生效值：卡片「图片」勾选框是否勾上。 */
  readonly imageSelected: boolean;
  /** 生效值：卡片「可关闭思考」勾选框是否勾上。 */
  readonly offSelected: boolean;
}

/** 一个账号今天的签到状态（输入框积分弹窗用）。 */
export interface CheckinAccountState {
  readonly outcome: 'claimed' | 'done' | 'failed';
  readonly message: string;
  readonly credit?: number;
}

/** 今天的签到汇总（按账号）；宿主内存里只留当天的记录。 */
export interface CheckinView {
  readonly day: string;
  readonly accounts: Readonly<Record<string, CheckinAccountState>>;
}

/** 宿主返回给浏览器半侧的状态快照。 */
export interface StatusSnapshot {
  readonly version: string;
  readonly accounts: readonly AccountView[];
  /** 池总开关；关着时永远用手动选定的账号。 */
  readonly poolEnabled: boolean;
  /** 手动选定的账号 id；池开着时它只是「没有可用账号时的兜底」。 */
  readonly selectedId?: string;
  /** 本轮请求实际在用的账号 id（池开着时可能与 `selectedId` 不同）。 */
  readonly activeId?: string;
  readonly login?: LoginSessionView;
  /** 本机是否检测到果办客户端；决定卡片显示「自动读账号」还是「登录添加」。 */
  readonly desktopDetected: boolean;
  /** 桌面端探测不到时的人话原因。 */
  readonly desktopReason?: string;
  /** 今天的自动签到状态（按账号）；弹窗用，旧宿主没有这个字段。 */
  readonly checkin?: CheckinView;
  /** 目录里的全部模型（勾选状态见每条的 `enabled`）；模型只来自上游，取不到就是空数组。 */
  readonly models: readonly ModelView[];
  /**
   * 宿主能力标记（如 `toggle-model`）。旧宿主的快照没有这个字段，浏览器半边据此
   * 提示「DSH 进程还停在旧版，请整进程重启」—— 否则新界面的动作会被 400 静默拒掉。
   */
  readonly features?: readonly string[];
}

/** 动作入口的白名单联合；路由层据此拒绝任意调用。 */
export type HostAction =
  | 'refresh'
  | 'sync-desktop'
  | 'login-start'
  | 'login-status'
  | 'login-cancel'
  | 'switch-account'
  | 'remove-account'
  | 'members'
  | 'settings'
  | 'toggle-model'
  | 'set-context-window'
  | 'set-model-capability'
  | 'test-account';

/** 动作的统一返回形状。 */
export interface ActionResult {
  readonly ok: boolean;
  readonly message?: string;
  readonly status?: StatusSnapshot;
}
