/**
 * 果办（OfficeAce）侧全部远端地址、路径与时间常量的唯一归属地。
 *
 * 三个域不能混，混了会得到「签名正确但 404」这种最难查的错：
 * CLAW 域（登录/权限校验）、STS 域（换 token）、模型网关（推理，运行时从凭据取）。
 * 本机桌面端还有两条完全不同的凭据入口：Windows 凭据管理器的分块 provider-state、
 * 以及 routing_state 下的 models.json（APIG APP 认证）。两者都能拿到网关凭据，
 * 优先级与字段差异见 `credentials/probe.ts`。
 *
 * @module dsh-connect-huaweicloud/constants
 */

/** provider 路由键；同时是 pi-ai collection 的 key。 */
export const PROVIDER = 'officeace';

/** 插件版本号（卡片与日志显示）。与 `package.json` 的 `version` 一致，由 gate 校验。 */
export const VERSION = '0.2.1';

/** 设置页命名空间。 */
export const SETTINGS_NS = 'officeace';

/** 模型选择器里的分组名。 */
export const DISPLAY_NAME = '果办 OfficeAce';

/** 登录与权限校验域。注意它**不是**推理域，也不是订阅面。 */
export const CLAW_BASE = 'https://agentarts.cn-southwest-2.myhuaweicloud.com';

/** 云端登记登录 state。 */
export const STATE_PATH = '/v1/claw/auth/state';

/** 轮询取授权码。 */
export const CODE_PATH = '/v1/claw/auth/code';

/** 权限校验：下发模型的 appKey/appSecret 与网关主机名。 */
export const PERMISSION_PATH = '/v1/claw/client-permission-validate';

/** 「接入模型」背后的端点：账号缺 model_info 时补一次。 */
export const SUBSCRIPTION_CLAW_PATH = '/v1/claw/client-subscription';

/** 华为云 STS token 交换（登录与续期共用）。 */
export const STS_TOKEN_URL = 'https://sts.cn-north-4.myhuaweicloud.com/v1/oauth2/tokens';

/**
 * 果办**云端**订阅面：读积分不依赖桌面客户端。
 *
 * 与 `CLAW_BASE`（登录/权限域）是不同的主机，别混。签名走 V11-HMAC-SHA256，
 * 见 `auth/sign.ts` 的 `signHuaweiV11()`。
 */
export const OA_SUBSCRIPTION_URL = 'https://officeace.cn-southwest-2.huaweicloud-agentarts.com/v1/subscription';

/** 每日签到（每日签到有礼 100 积分）：订阅面上再走一段 `/bonus/claim`，V11 签名，幂等。 */
export const BONUS_CLAIM_URL = OA_SUBSCRIPTION_URL + '/bonus/claim';

/** 自动签到的后台巡检间隔：跨天 10 分钟内就能把当天的签到领了，不必等一次对话。 */
export const CHECKIN_TICK_MS = 10 * 60 * 1000;

/** 华为云 IAM 基址。 */
export const AUTH_BASE = 'https://auth.huaweicloud.com';

/** 真正的 OAuth 授权端点；果办的登录页用 `service=` 把这一整条塞进去。 */
export const AUTHORIZE_PATH = '/authui/v1/oauth2/authorize';

/** 果办用的登录页（含 `service` 参数的外层）。 */
export const LOGIN_PAGE = AUTH_BASE + '/authui/login.html';

/**
 * 华为云统一身份（CAS）的登出端点。
 *
 * 换账号**必须**先清掉它：IAM 的 SSO 会话存在浏览器 Cookie 里，只要它还活着，
 * `authorize` 页就不会问账号，直接拿上一次登录的那个人签一张新授权码 —— 表现就是
 * 「点了登录另一个账号，弹出来还是上一个账号的授权页」。
 * 这是 IAM 前端自己 `logout()` 用的入口（app.bundle.js 里拼的就是这条链）。
 */
export const CAS_LOGOUT_URL = 'https://id1.cloud.huawei.com/AMW/logout';

/** authui 登出端点：CAS 登出后回到这里，再由它带着 `service` 跳回授权页。 */
export const AUTHUI_LOGOUT_URL = AUTH_BASE + '/authui/logout';

/** 果办的 PKCE public client（无 secret）。 */
export const CLIENT_ID = 'pdp5_for_agentarts';

/**
 * 云端回调地址（路线 B）。
 *
 * 授权码由云端接住，插件轮询 `CODE_PATH` 取回来 —— 不需要本机端口，
 * 因此不受防火墙与端口占用影响。这是首选路线。
 */
export const CLOUD_REDIRECT_URI = CLAW_BASE + '/v1/claw/auth/callback';

/**
 * 本机回环回调路径（路线 A）。
 *
 * 路线 B 的 state 登记失败时回落到这里：本机起服务器接住 `?code=`。
 * 实测两个 client_id 都接受 `http://127.0.0.1:<port>/...` 形式的 redirect。
 */
export const LOOPBACK_REDIRECT_PATH = '/oauth/callback';

/** 模型网关兜底基址：凭据里没给 `model_api_url_base` 时用它。 */
export const OFFICIAL_MAAS_BASE = 'https://api.modelarts-maas.com';

/** 模型网关的路径前缀：云端下发的主机名不带它，必须补。 */
export const MAAS_PATH_PREFIX = '/v2';

/** 本机控制面（额度/套餐）的已知端口，按顺序试。 */
export const LOCAL_CONTROL_PORTS = [3004, 3003] as const;

/** 本机控制面提供的模型消费倍率表。 */
export const LOCAL_MODEL_RATES_PATH = '/api/subscription/model-token-rates';

/**
 * 果办**客户端模型选择器**用的那份清单（Auto / 快速 / 均衡 / 极致 + 具体模型）。
 *
 * 客户端自己的下拉框就是读这个接口：`list[]` 每条带 `model` / `displayName` / `enabled`，
 * 选择器再拿 `model-token-rates` 按模型名把倍率贴上去。用户要求「以果办客户端展示的
 * 模型为准」，所以这就是我们目录的口径。
 *
 * 注意别跟 `/api/maas-studio-models` 搞混：那个是「可订阅模型广场」，条数、成员都不一样。
 */
export const CLIENT_MODELS_PATH = '/api/maas-models';

/**
 * 模型能力读数（上下文窗口 / 是否支持深度思考）。
 *
 * `/api/maas-models` 不给这两项，只有模型广场那个接口给；所以两张表都读：
 * 一张决定**显示谁**（`CLIENT_MODELS_PATH`），一张补**能力读数**（本路径）。
 */
export const STUDIO_MODELS_PATH = '/api/maas-studio-models';

/** 桌面端用户目录名（`$HOME` 下）。 */
export const OFFICE_CLAW_DIRNAME = '.office-claw';

/** 本机控制面的会话 cookie 文件。 */
export const SESSION_COOKIE_FILENAME = 'session.cookie';

/** `session.cookie` 的编码标记行；命中才走 DPAPI 解密。 */
export const SESSION_COOKIE_MARKER = 'OC-DPAPI-1';

/** 本机控制面请求时用的 cookie 名。写错（oc_session / oc_pt / auth）一律 401。 */
export const SESSION_COOKIE_NAME = 'oc_sid';

/** Windows 凭据管理器里果办凭据的目标名前缀。 */
export const WINCRED_PREFIX = 'OfficeAce/auth-sessions';

/** 凭据管理器里的 provider 段名。 */
export const WINCRED_PROVIDER = 'huawei-oauth';

/**
 * `models.json` 的相对路径（相对家目录）。
 *
 * 这条是 APIG「APP 认证」形态的凭据，与凭据管理器那条是**两代**不同的实现；
 * 两种都读，谁先读到可用的就用谁。
 */
export const ROUTING_STATE_SEGMENTS = [
  '.office-claw',
  '.jiuwenclaw',
  'config',
  'routing_state',
  'users',
] as const;

/** 自己的凭据仓库目录名（`$DSH_HOME` 下，与 `raccoon-vault` 同级）。 */
export const VAULT_DIRNAME = 'officeace-vault';

/** 插件状态文件名（界面开关，不走 settings）。 */
export const STATE_FILENAME = 'dsh-connect-huaweicloud-state.json';

/** 状态路由；浏览器半侧硬编码同一串，`scripts/check-client.mjs` 会校验。 */
export const STATUS_PATH = '/plugins/dsh-connect-huaweicloud/status';

/** 动作路由；同上。 */
export const ACTION_PATH = '/plugins/dsh-connect-huaweicloud/action';

/** 单次上游请求超时。 */
export const REQUEST_TIMEOUT_MS = 45_000;

/** SSE 空闲超时：这么久没有新帧就认为流断了。 */
export const STREAM_IDLE_TIMEOUT_MS = 180_000;

/**
 * 果办单次响应的输出上限。
 *
 * 实测硬限：`max_tokens` 超过 131072 会在**流内**回 `ModelArts.81001`——此时 HTTP
 * 已经 200、无法重放，那一轮直接废掉。所以必须在发请求**之前**钳制。
 */
export const MAX_OUTPUT_TOKENS = 131_072;

/**
 * 上下文窗口的兜底值：果办 `/models` 不返回窗口，若某行也没带 `context_length` 之类
 * 的字段，就按这个数报给 DSH（`pi-ai` 的 Model 必须有值）；界面不拿它当上游读数展示。
 */
export const CONTEXT_WINDOW = 1_000_000;

/**
 * 果办的四个「档位模型」：Auto / 快速 / 均衡 / 极致。
 *
 * 果办把档位当成**模型选择**摆在选择器最前面，落到网关上再翻成具体模型 + 思考参数
 * （来源：桌面端 `@openjiuwen/relay-shared` 的 `MODEL_GEAR_*` 表）。这里原样照抄，
 * 包括「档位 → 具体模型池」与「档位 → 思考参数」两段：池内取首个即主选。
 *
 * 为什么不在插件里另发明一套强度值：档位的语义（关思考 / 开思考 + medium / high）
 * 是上游的产品事实，改它等于让同一句话在两个界面上有不同含义。
 */
export interface ModelGear {
  /** 档位关键字，同时也是发给我们的模型 id（如 `fast`）。 */
  readonly id: string;
  /** 选择器里显示的名字（果办原文）。 */
  readonly label: string;
  /** 档位落到网关上的具体模型 id（池首）。 */
  readonly concrete: string;
  /** 是否开思考；`fast` 关、其余开。 */
  readonly thinking: boolean;
  /** 开思考时的强度；`auto` 不指定。 */
  readonly reasoningEffort?: 'medium' | 'high';
  /** 选择器里那行说明：一句话讲清这一档和别的档差在哪。 */
  readonly note: string;
}

/** 四个档位，顺序与果办选择器一致（Auto 居首）。 */
export const MODEL_GEARS: readonly ModelGear[] = [
  { id: 'auto', label: 'Auto', concrete: 'deepseek-v4.1-flash', thinking: true, note: '自动选模型 · 思考交给上游' },
  { id: 'fast', label: '快速', concrete: 'deepseek-v4.1-flash', thinking: false, note: '关思考 · 先出字' },
  { id: 'balanced', label: '均衡', concrete: 'deepseek-v4.1-flash', thinking: true, reasoningEffort: 'medium', note: '开思考 · 中强度' },
  { id: 'extreme', label: '极致', concrete: 'glm-5.3', thinking: true, reasoningEffort: 'high', note: '开思考 · 高强度' },
];

/** 档位关键字 → 档位定义；非档位返回 undefined。 */
export function gearOf(id: string): ModelGear | undefined {
  const key = id.trim().toLowerCase();
  return MODEL_GEARS.find((gear) => gear.id === key);
}

/** 提前多久续期 STS（权限约 1 小时，留足余量）。 */
export const REFRESH_LEAD_MS = 10 * 60 * 1000;

/** 登录会话超时。授权码本身 5 分钟有效，留出换 token 与补 model_info 的余量。 */
export const LOGIN_TIMEOUT_MS = 10 * 60 * 1000;

/** 轮询授权码的间隔。服务端 2 秒粒度，比它还快没有意义。 */
export const CODE_POLL_INTERVAL_MS = 2_000;

/** 模型目录缓存时长。 */
export const CATALOG_TTL_MS = 10 * 60 * 1000;

/** 倍率是运营级事件，20 分钟足够，避免反复请求本机控制面。 */
export const MODEL_RATES_TTL_MS = 20 * 60 * 1000;

/** 上下文窗口与推理能力是模型级事实，30 分钟读一次就够。 */
export const STUDIO_MODELS_TTL_MS = 30 * 60 * 1000;

/**
 * 积分读数的缓存时长：要短。
 *
 * 卡片轮询与输入框旁读数共用这一份缓存，花掉积分后用户马上就想看到数字变了；
 * 而这次请求本机、几十毫秒就回，5 秒一次完全不心疼。
 */
export const CREDITS_TTL_MS = 5_000;

/**
 * 最近一次额度读数的新鲜窗口。
 *
 * 宿主状态快照按需刷新，缓存过期时不会主动去读本机控制面（那是轮询的活）；读数只要在
 * 这个窗口内就照样贴进状态，免得界面因为「刚从缓存里取」而整块消失。
 */
export const QUOTA_FRESH_MS = 10 * 60 * 1000;

/** 图片请求预算，与 `dsh-llm-pi-ai` 的默认值一致。 */
export const REQUEST_IMAGE_BUDGETS = {
  // 0.3.0 起 `ResolvedPiAiProviderProfile` 要求这一项（旧版本由默认值补齐）。
  // 20 是 `DEFAULT_REQUEST_IMAGE_BUDGET_COUNT`：每 20 张图片重新分配一次总量预算。
  requestImageBudgetCount: 20,
  maxRequestImageBytes: 20_971_520,
  requestImagePixelBudget: 4_194_304,
  requestImageMaxBytes: 1_048_576,
  maxRequestImages: 8,
  imageOffloadCountQuantum: 4,
} as const;
