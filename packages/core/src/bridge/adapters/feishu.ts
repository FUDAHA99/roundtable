// 飞书适配器：企业自建应用 + 机器人 + 长连接（WSClient，出站 WSS，不需要公网地址）。
// 依据：docs/superpowers/specs/2026-10-04-roundtable-im-bridge-design.md 1.1 节；SDK @larksuiteoapi/node-sdk 1.74.0 的类型定义。
// - 事件处理须 3 秒内完成且不抛错，否则飞书按 15s/5m/1h/6h 重推：这里只把消息交给 sink（去重 + 落盘）就返回。
// - 长连接是集群模式：同一应用多处连接时每条事件随机投给一处（服务层拦住同进程重复启用，跨机器只能靠提示）。
import { createHash } from 'node:crypto'
import {
  AdapterConfigError,
  resolveConnectionSecrets,
  type AdapterFactory,
  type AdapterSink,
  type ChatAdapter,
  type OutboundMessage,
  type SendErrorCode,
  type SendResult,
} from '../adapter.js'
import { CONNECTION_SECRET_KEYS, type BridgeConnection, type Health, type InboundMessage } from '../types.js'

/** 只声明用到的 SDK 部分，测试里注入假的 */
export type FeishuSdk = {
  Domain: { Feishu: unknown; Lark: unknown }
  LoggerLevel: { warn: unknown; error: unknown }
  Client: new (params: Record<string, unknown>) => FeishuClientLike
  WSClient: new (params: Record<string, unknown>) => FeishuWsLike
  EventDispatcher: new (params: Record<string, unknown>) => { register(handles: Record<string, (data: never) => unknown>): unknown }
}
export type FeishuClientLike = {
  request(params: { method: string; url: string; params?: Record<string, unknown>; data?: unknown }): Promise<unknown>
  im: {
    v1: {
      message: {
        create(params: {
          params: { receive_id_type: string }
          data: { receive_id: string; msg_type: string; content: string; uuid?: string }
        }): Promise<unknown>
      }
      chatMembers: {
        get(params: {
          path: { chat_id: string }
          params: { member_id_type: string; page_size?: number; page_token?: string }
        }): Promise<unknown>
      }
    }
  }
}
export type FeishuWsLike = {
  start(params: { eventDispatcher: unknown }): Promise<void>
  close(params?: { force?: boolean }): void
  getConnectionStatus?(): { state: 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'failed' }
}

export type FeishuReceiveEvent = {
  tenant_key?: string
  sender: { sender_id?: { open_id?: string; union_id?: string; user_id?: string }; sender_type: string; tenant_key?: string }
  message: {
    message_id: string
    create_time: string
    chat_id: string
    chat_type: string
    message_type: string
    content: string
    mentions?: Array<{ key: string; id: { open_id?: string }; name: string; tenant_key?: string }>
  }
}

const NAME_CACHE_MS = 5 * 60 * 1000
/** SDK 只接受这种格式的 App ID；格式不对时它只打一行日志就放弃，不报错也不回调，所以这里先拦 */
export const FEISHU_APP_ID_RE = /^cli_[0-9a-fA-F]{16}$/
/** 长连接迟迟没建立时给出的提示时机（SDK 的 start() 不等连接建立就返回，失败重试期间也不回调） */
const CONNECT_HINT_MS = 20_000
const NAME_LOOKUP_TIMEOUT_MS = 1200

/** 飞书错误码 → 发送错误分类（文档：im/v1/messages create、频控说明） */
export function classifyFeishuError(code: number | undefined, httpStatus: number | undefined): SendErrorCode {
  if (httpStatus === 429 || code === 99991400 || code === 230020) return 'rate_limited'
  if (code === 230002) return 'not_in_chat'
  if (code === 230027 || code === 99991672 || code === 230006) return 'forbidden'
  if (code === 230035) return 'muted'
  if (code === 230028) return 'content_rejected'
  if (code === 230025) return 'too_long'
  if (code === 99991663 || code === 99991664 || code === 99991661 || code === 10003 || code === 10014) return 'auth'
  if (httpStatus === undefined && code === undefined) return 'network'
  return 'unknown'
}

/** 飞书 uuid 去重键 ≤ 50 字符：对幂等键取哈希 */
export function feishuUuid(key: string): string {
  return createHash('sha256').update(key).digest('hex').slice(0, 40)
}

type PostElement = { tag?: string; text?: string; user_name?: string; user_id?: string; href?: string }

/** 富文本（post）摊平成纯文本 */
function flattenPost(content: unknown): string {
  const body = content as { title?: string; content?: PostElement[][]; zh_cn?: { title?: string; content?: PostElement[][] } }
  const root = body.content ? body : (body.zh_cn ?? body)
  const lines: string[] = []
  if (root.title) lines.push(root.title)
  for (const paragraph of root.content ?? []) {
    lines.push(
      paragraph
        .map((el) => {
          if (el.tag === 'text' || el.tag === 'md') return el.text ?? ''
          if (el.tag === 'a') return el.text ?? el.href ?? ''
          if (el.tag === 'at') return el.user_id?.startsWith('@_user_') ? el.user_id : el.user_name ? `@${el.user_name}` : ''
          if (el.tag === 'img') return '[图片]'
          if (el.tag === 'media') return '[视频]'
          if (el.tag === 'emotion') return ''
          return el.text ?? ''
        })
        .join(''),
    )
  }
  return lines.join('\n').trim()
}

const PLACEHOLDERS: Record<string, string> = {
  image: '[图片]',
  file: '[文件]',
  audio: '[语音]',
  media: '[视频]',
  sticker: '[表情]',
  share_chat: '[群名片]',
  share_user: '[个人名片]',
  location: '[位置]',
  merge_forward: '[合并转发的聊天记录]',
  interactive: '[卡片消息]',
}

/**
 * 把收到的事件归一化：@占位（@_user_N）还原成名字，去掉对机器人的 @；非文本给占位。
 * botOpenId 拿不到时：群里收到的消息只要带 @ 就当作 @了机器人（只开 @ 权限时飞书只推这种消息）。
 */
export function normalizeFeishuMessage(
  data: FeishuReceiveEvent,
  ctx: { connectionId: string; botOpenId?: string; botName?: string },
): Omit<InboundMessage, 'sender'> & { sender: Omit<InboundMessage['sender'], 'name'> } {
  const message = data.message
  const mentions = message.mentions ?? []
  // 认机器人：优先 open_id，其次机器人名字；两样都拿不到时（只开了 @ 权限，飞书只推 @机器人 的消息）才把任意 @ 当作 @机器人
  const isBotMention = (m: { id: { open_id?: string }; name: string }) =>
    ctx.botOpenId ? m.id.open_id === ctx.botOpenId : ctx.botName ? m.name === ctx.botName : true
  let text: string
  let parsed: unknown
  try {
    parsed = JSON.parse(message.content)
  } catch {
    parsed = undefined
  }
  if (message.message_type === 'text') text = String((parsed as { text?: string } | undefined)?.text ?? '')
  else if (message.message_type === 'post') text = flattenPost(parsed)
  else text = PLACEHOLDERS[message.message_type] ?? `[${message.message_type}]`
  // 一次性按完整占位键替换（@_user_1 不会误伤 @_user_10），对机器人的 @ 去掉，其他人还原成 @名字
  const byKey = new Map(mentions.map((m) => [m.key, m]))
  text = text.replace(/@_user_\d+/g, (key) => {
    const m = byKey.get(key)
    if (!m) return key
    return isBotMention(m) ? '' : `@${m.name}`
  })
  text = text.replace(/[ \t]{2,}/g, ' ').trim()
  const senderTenant = data.sender.tenant_key
  return {
    platform: 'feishu',
    connectionId: ctx.connectionId,
    externalId: message.message_id,
    chatId: message.chat_id,
    chatType: message.chat_type === 'p2p' ? 'p2p' : 'group',
    sender: {
      id: data.sender.sender_id?.open_id ?? data.sender.sender_id?.union_id ?? 'unknown',
      // 发送者租户与应用所在租户（事件头 tenant_key）相同 → 主人企业内成员。外部群里是否总是如此待真机确认（设计 V-F2）
      internal: senderTenant && data.tenant_key ? senderTenant === data.tenant_key : undefined,
      isBot: data.sender.sender_type !== 'user',
    },
    text,
    mentionsBot: message.chat_type === 'p2p' || mentions.some(isBotMention),
    sentAt: new Date(Number(message.create_time) || Date.now()).toISOString(),
  }
}

function errorDetails(e: unknown): { code?: number; msg: string; status?: number; resetMs?: number } {
  const err = e as {
    response?: { status?: number; data?: { code?: number; msg?: string }; headers?: Record<string, string> }
    code?: number | string
    msg?: string
    message?: string
  }
  const data = err.response?.data
  const reset = Number(err.response?.headers?.['x-ogw-ratelimit-reset'])
  const msg = data?.msg ?? err.msg ?? err.message ?? String(e)
  // SDK 换取 tenant_access_token 失败时抛的是普通 Error，错误码在文字里：「failed to get tenant_access_token, code: 10003, msg: invalid param」
  const inText = typeof msg === 'string' ? msg.match(/code:\s*(\d+)/) : null
  return {
    code: typeof data?.code === 'number' ? data.code : typeof err.code === 'number' ? err.code : inText ? Number(inText[1]) : undefined,
    msg,
    status: err.response?.status,
    resetMs: Number.isFinite(reset) && reset > 0 ? reset * 1000 : undefined,
  }
}

class FeishuAdapter implements ChatAdapter {
  readonly platform = 'feishu' as const
  /** 文本上限 150KB，v1 按 8KB 切；同一群 5 QPS 由群内所有机器人共享，这里每群至少隔 1 秒 */
  readonly limits = { maxBytes: 8000, minIntervalMs: 1000, perMinute: 50 }
  private ws?: FeishuWsLike
  private sink?: AdapterSink
  private state: Health = { state: 'stopped', since: new Date().toISOString() }
  private botOpenId?: string
  private botName?: string
  private botInfoAt = 0
  private botInfoTask?: Promise<void>
  private readonly names = new Map<string, { at: number; byId: Map<string, string> }>()

  constructor(
    private readonly connection: BridgeConnection,
    private readonly sdk: FeishuSdk,
    private readonly client: FeishuClientLike,
    private readonly appId: string,
    private readonly appSecret: string,
    private readonly log: (line: string) => void,
    private readonly sdkLogger: Record<string, (...args: unknown[]) => void> = {},
  ) {}

  credentialKey(): string {
    return this.appId
  }

  health(): Health {
    return this.state
  }

  private setHealth(state: Health['state'], detail?: string): void {
    this.state = { state, since: new Date().toISOString(), detail, lastEventAt: this.state.lastEventAt }
    this.sink?.onHealth(this.state)
  }

  async connect(sink: AdapterSink): Promise<void> {
    this.sink = sink
    this.setHealth('connecting')
    // 机器人自己的 open_id：用来认出"@机器人"、去掉对它的 @；凭据无效直接报错，其他失败之后自动重试
    await this.loadBotInfo(true)
    const domain = this.connection.domain === 'lark' ? this.sdk.Domain.Lark : this.sdk.Domain.Feishu
    const dispatcher = new this.sdk.EventDispatcher({ loggerLevel: this.sdk.LoggerLevel.warn, logger: this.sdkLogger })
    dispatcher.register({
      'im.message.receive_v1': async (data: FeishuReceiveEvent) => {
        // 只落盘不处理：resolve 之后 SDK 才向飞书确认
        try {
          if (!this.botOpenId) void this.loadBotInfo(false)
          const base = normalizeFeishuMessage(data, { connectionId: this.connection.id, botOpenId: this.botOpenId, botName: this.botName })
          const name = base.chatType === 'group' && !base.sender.isBot ? await this.memberName(base.chatId, base.sender.id) : undefined
          this.state = { ...this.state, lastEventAt: new Date().toISOString() }
          await this.sink?.onMessage({ ...base, sender: { ...base.sender, name } })
        } catch (e) {
          // 不抛给 SDK：抛错会让飞书重推，而落盘失败重推也解决不了
          this.log(`处理飞书消息失败：${(e as Error).message}`)
        }
      },
    })
    this.ws = new this.sdk.WSClient({
      appId: this.appId,
      appSecret: this.appSecret,
      domain,
      loggerLevel: this.sdk.LoggerLevel.warn,
      logger: this.sdkLogger,
      autoReconnect: true,
      onReady: () => {
        this.setHealth('connected')
        if (!this.botOpenId) void this.loadBotInfo(false)
      },
      onReconnecting: () => this.setHealth('reconnecting'),
      onReconnected: () => {
        this.setHealth('connected')
        if (!this.botOpenId) void this.loadBotInfo(false)
      },
      onError: (err: Error) => this.setHealth('failed', err.message),
    })
    await this.ws.start({ eventDispatcher: dispatcher })
    const status = this.ws.getConnectionStatus?.().state
    if (status === 'connected' && this.state.state !== 'connected') this.setHealth('connected')
    else if (status === 'failed') this.setHealth('failed', '飞书长连接建立失败')
    const ws = this.ws
    setTimeout(() => {
      if (this.ws === ws && (this.state.state === 'connecting' || this.state.state === 'reconnecting')) {
        this.setHealth(this.state.state, '还没连上飞书：检查网络，确认 App ID / App Secret 正确、应用已发布并开通了机器人能力')
      }
    }, CONNECT_HINT_MS).unref?.()
  }

  /** 取机器人 open_id 与名字；single-flight，失败后至少隔 60 秒再试。connect 时凭据无效要抛出 */
  private loadBotInfo(throwOnAuth: boolean): Promise<void> {
    if (this.botInfoTask) return this.botInfoTask
    if (!throwOnAuth && Date.now() - this.botInfoAt < 60_000) return Promise.resolve()
    this.botInfoAt = Date.now()
    this.botInfoTask = (async () => {
      try {
        const info = (await this.client.request({ method: 'GET', url: '/open-apis/bot/v3/info' })) as {
          bot?: { open_id?: string; app_name?: string }
        }
        if (!info.bot?.open_id) throw new Error('飞书没有返回机器人信息')
        this.botOpenId = info.bot.open_id
        this.botName = info.bot.app_name
      } catch (e) {
        const d = errorDetails(e)
        if (throwOnAuth && classifyFeishuError(d.code, d.status) === 'auth') throw new AdapterConfigError(`飞书凭据无效：${d.msg}`)
        this.log(`取机器人信息失败，稍后重试（不影响收消息）：${d.msg}`)
      }
    })().finally(() => {
      this.botInfoTask = undefined
    })
    return this.botInfoTask
  }

  async disconnect(): Promise<void> {
    this.ws?.close({ force: true })
    this.ws = undefined
    this.sink = undefined
    this.state = { state: 'stopped', since: new Date().toISOString() }
  }

  /** 群成员显示名（需 im:chat.members:read）；5 分钟缓存，查不到或超时返回 undefined */
  private async memberName(chatId: string, openId: string): Promise<string | undefined> {
    const cached = this.names.get(chatId)
    if (cached && cached.byId.has(openId)) return cached.byId.get(openId)
    if (cached && Date.now() - cached.at < (cached.byId.size > 0 ? 30_000 : NAME_CACHE_MS)) return undefined
    const lookup = this.listMembers(chatId).then((members) => {
      const byId = new Map(members.map((m) => [m.id, m.name]))
      this.names.set(chatId, { at: Date.now(), byId })
      return byId.get(openId)
    })
    const timeout = new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), NAME_LOOKUP_TIMEOUT_MS).unref?.())
    return Promise.race([
      lookup.catch((err: unknown) => {
        this.log(`查询飞书群成员姓名失败（${chatId}）：${errorDetails(err).msg}`)
        return undefined
      }),
      timeout,
    ])
  }

  async listMembers(chatId: string): Promise<Array<{ id: string; name: string; internal?: boolean }>> {
    const out: Array<{ id: string; name: string; internal?: boolean }> = []
    let pageToken: string | undefined
    for (let page = 0; page < 10; page++) {
      const res = (await this.client.im.v1.chatMembers.get({
        path: { chat_id: chatId },
        params: { member_id_type: 'open_id', page_size: 100, ...(pageToken ? { page_token: pageToken } : {}) },
      })) as {
        data?: { items?: Array<{ member_id?: string; name?: string }>; has_more?: boolean; page_token?: string }
      }
      for (const item of res.data?.items ?? []) if (item.member_id && item.name) out.push({ id: item.member_id, name: item.name })
      if (!res.data?.has_more || !res.data.page_token) break
      pageToken = res.data.page_token
    }
    return out
  }

  async send(message: OutboundMessage): Promise<SendResult> {
    try {
      const res = (await this.client.im.v1.message.create({
        params: { receive_id_type: 'chat_id' },
        data: {
          receive_id: message.chatId,
          msg_type: 'text',
          content: JSON.stringify({ text: message.text }),
          uuid: feishuUuid(message.idempotencyKey),
        },
      })) as { code?: number; msg?: string } | undefined
      if (res && typeof res.code === 'number' && res.code !== 0) {
        return {
          ok: false,
          code: classifyFeishuError(res.code, undefined),
          message: res.msg ?? `飞书错误 ${res.code}`,
          platformCode: res.code,
        }
      }
      return { ok: true }
    } catch (e) {
      const d = errorDetails(e)
      const code = classifyFeishuError(d.code, d.status)
      return {
        ok: false,
        code,
        message: d.code ? `${d.msg}（${d.code}）` : d.msg,
        platformCode: d.code,
        retryAfterMs: code === 'rate_limited' ? (d.resetMs ?? 2000) : undefined,
      }
    }
  }
}

/** 给 SDK 的日志：只记错误码和简短原因，绝不打印原始错误对象（里面有 App Secret 与 tenant_access_token） */
export function safeFeishuLogger(
  log: (line: string) => void,
): Record<'error' | 'warn' | 'info' | 'debug' | 'trace', (...args: unknown[]) => void> {
  const text = (args: unknown[]) =>
    args
      .map((a) => {
        if (typeof a === 'string') return a.length > 300 ? `${a.slice(0, 300)}…` : a
        if (a && typeof a === 'object') {
          const d = errorDetails(a)
          return d.code ? `${d.msg}（${d.code}）` : d.msg
        }
        return String(a)
      })
      .join(' ')
  const write = (...args: unknown[]) => log(`飞书 SDK：${text(args)}`)
  return { error: write, warn: write, info: () => {}, debug: () => {}, trace: () => {} }
}

export function feishuAdapterFactory(opts: { loadSdk?: () => Promise<FeishuSdk>; log?: (line: string) => void } = {}): AdapterFactory {
  return async (connection, resolveSecret) => {
    const { appId, appSecret } = await resolveConnectionSecrets(connection, CONNECTION_SECRET_KEYS.feishu, resolveSecret)
    if (!FEISHU_APP_ID_RE.test(appId!))
      throw new AdapterConfigError('飞书 App ID 格式不对：应以 cli_ 开头，后面 16 位字母数字（在开放平台「凭证与基础信息」里复制）')
    if (!opts.loadSdk && process.env.RT_BRIDGE_NO_NETWORK === '1')
      throw new AdapterConfigError('RT_BRIDGE_NO_NETWORK=1：测试环境不连真实的飞书')
    const sdk = opts.loadSdk ? await opts.loadSdk() : ((await import('@larksuiteoapi/node-sdk')) as unknown as FeishuSdk)
    const domain = connection.domain === 'lark' ? sdk.Domain.Lark : sdk.Domain.Feishu
    const logger = safeFeishuLogger(opts.log ?? (() => {}))
    const client = new sdk.Client({ appId: appId!, appSecret: appSecret!, domain, loggerLevel: sdk.LoggerLevel.warn, logger })
    return new FeishuAdapter(connection, sdk, client, appId!, appSecret!, opts.log ?? (() => {}), logger)
  }
}
