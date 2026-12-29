// 企微智能机器人长连接：只负责协议转换，去重、分片和节流由桥服务处理。
import { AdapterConfigError, resolveConnectionSecrets } from '../adapter.js'
import { parseBindCommand } from '../outbound.js'
import { parseControlBindCommand } from '../remote-control.js'
import type { AdapterFactory, AdapterSink, ChatAdapter, OutboundMessage, SendErrorCode, SendResult } from '../adapter.js'
import { CONNECTION_SECRET_KEYS } from '../types.js'
import type { BridgeConnection, Health, InboundMessage } from '../types.js'

type MessageType = 'text' | 'mixed' | 'image' | 'voice' | 'file' | 'video'
type Frame = {
  headers: { req_id: string }
  body?: {
    msgid: string
    chatid?: string
    chattype: 'single' | 'group'
    from: { userid: string }
    create_time?: number
    msgtype: string
    text?: { content: string }
    mixed?: { msg_item: Array<{ msgtype: 'text' | 'image'; text?: { content: string } }> }
  }
}
type Markdown = { msgtype: 'markdown'; markdown: { content: string } }
type Receipt = { errcode?: number; errmsg?: string }
type WecomClientLike = {
  on(event: `message.${MessageType}`, handler: (frame: Frame) => void): unknown
  on(event: 'connected' | 'authenticated' | 'event.disconnected_event', handler: () => void): unknown
  on(event: 'disconnected', handler: (reason: string) => void): unknown
  on(event: 'reconnecting', handler: (attempt: number) => void): unknown
  on(event: 'error', handler: (error: Error) => void): unknown
  connect(): unknown
  disconnect(): void
  reply(frame: { headers: { req_id: string } }, body: Markdown): Promise<Receipt>
  sendMessage(chatid: string, body: Markdown): Promise<Receipt>
}
export type WecomSdk = {
  WSClient: new (options: {
    botId: string
    secret: string
    maxReconnectAttempts: number
    logger?: { debug(m: string): void; info(m: string): void; warn(m: string): void; error(m: string): void }
  }) => WecomClientLike
}
type ReplyRef = { frame: Frame; receivedAt: string }

const DAY_MS = 24 * 60 * 60 * 1000
const placeholders: Record<string, string> = { image: '[图片]', voice: '[语音]', file: '[文件]', video: '[视频]' }

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (error && typeof error === 'object' && 'errmsg' in error && typeof error.errmsg === 'string') return error.errmsg
  return '企业微信发送失败'
}

function isAuthError(error: unknown): boolean {
  return (
    /^(Authentication failed:|Max auth failure attempts exceeded)/i.test(errorMessage(error)) ||
    (error instanceof Error && 'code' in error && error.code === 'WS_AUTH_FAILURE_EXHAUSTED')
  )
}

function sendError(error: unknown): SendResult {
  const message = errorMessage(error)
  const platformCode =
    error && typeof error === 'object' && 'errcode' in error && typeof error.errcode === 'number' ? error.errcode : undefined
  // 通用错误码语义参考 https://developer.work.weixin.qq.com/document/path/90313。
  // SDK 没有机器人专属码表；不能确认的专属码不猜编号，仅在 errmsg 明确时分类，否则 unknown。
  const codes: Record<number, SendErrorCode> = {
    45009: 'rate_limited',
    45033: 'rate_limited',
    40050: 'not_in_chat',
    48001: 'forbidden',
    48002: 'forbidden',
    60011: 'forbidden',
    45002: 'too_long',
    40001: 'auth',
    40014: 'auth',
    42001: 'auth',
  }
  let code: SendErrorCode = platformCode === undefined ? 'unknown' : (codes[platformCode] ?? 'unknown')
  if (code === 'unknown') {
    if (/rate.?limit|too many requests|(?:api )?freq(?:uency)? .*limit|频率超限|频率限制|发送过于频繁/i.test(message)) code = 'rate_limited'
    else if (
      /(?:chat|conversation)(?:id)? (?:does not exist|not found)|(?:bot|robot) (?:is )?not in (?:the )?(?:chat|group)|user has not (?:sent|messaged)|会话不存在|机器人不在群|用户未.*(?:发过|发送).*消息/i.test(
        message,
      )
    )
      code = 'not_in_chat'
    else if (/permission denied|no permission|not authorized|out of.*(?:scope|visibility)|无权限|可见范围/i.test(message))
      code = 'forbidden'
    else if (/(?:content|message).*(?:too long|too large|exceed.*(?:size|length))|内容过长|消息内容.*超过限制/i.test(message))
      code = 'too_long'
    else if (isAuthError(error) || /invalid (?:token|secret|bot.?id)|authentication (?:failed|required)|认证失败|凭据失效/i.test(message))
      code = 'auth'
    else if (
      /timeout|timed out|network|WebSocket.*(?:not connected|closed)|socket hang up|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN/i.test(
        message,
      ) ||
      (error instanceof Error && 'code' in error && /^(ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN)$/.test(String(error.code)))
    )
      code = 'network'
  }
  // 1.0.7 的回执没有退避时长字段，使用一分钟保守退避。
  return {
    ok: false,
    code,
    message,
    ...(platformCode === undefined ? {} : { platformCode }),
    ...(code === 'rate_limited' ? { retryAfterMs: 60_000 } : {}),
  }
}

function recentReply(value: unknown, now: Date): ReplyRef | undefined {
  if (!value || typeof value !== 'object') return
  const ref = value as Partial<ReplyRef>
  if (typeof ref.receivedAt !== 'string' || typeof ref.frame?.headers?.req_id !== 'string' || !ref.frame.headers.req_id) return
  const age = now.getTime() - Date.parse(ref.receivedAt)
  if (age >= 0 && age < DAY_MS) return ref as ReplyRef
}

class WecomAdapter implements ChatAdapter {
  readonly platform = 'wecom' as const
  readonly limits = { maxBytes: 16000, minIntervalMs: 3000, perMinute: 20, perHour: 600 }
  private sink?: AdapterSink
  private state: Health
  private active = false
  private kicked = false
  private readonly p2pReplies = new Map<string, ReplyRef>()

  constructor(
    private connection: BridgeConnection,
    private botId: string,
    private client: WecomClientLike,
    private now: () => Date,
  ) {
    this.state = { state: 'stopped', since: now().toISOString() }
    client.on('connected', () => {
      if (this.active && !this.kicked && this.state.state !== 'auth_failed' && this.state.state !== 'reconnecting')
        this.setHealth('connecting')
    })
    client.on('authenticated', () => {
      if (this.active && !this.kicked) this.setHealth('connected')
    })
    client.on('reconnecting', () => {
      if (this.active && !this.kicked && this.state.state !== 'auth_failed') this.setHealth('reconnecting')
    })
    client.on('disconnected', (reason) => {
      if (this.active && !this.kicked && this.state.state !== 'auth_failed') this.setHealth('failed', reason)
    })
    client.on('error', (error) => {
      if (this.active && !this.kicked) this.setHealth(isAuthError(error) ? 'auth_failed' : 'failed', errorMessage(error))
    })
    client.on('event.disconnected_event', () => {
      if (!this.active || this.kicked) return
      this.kicked = true
      // 1.0.7 在本事件之后自行停止心跳、清队列、关闭 socket 并禁止重连。
      // 保留终止标志，防止随后 disconnected 或迟到 authenticated 覆盖 kicked。
      this.setHealth('kicked', '已被另一处连接顶替（同一个机器人只能有一个长连接）')
    })
    for (const type of ['text', 'mixed', 'image', 'voice', 'file', 'video'] as const) {
      client.on(`message.${type}`, (frame) => this.receive(frame))
    }
  }

  async connect(sink: AdapterSink): Promise<void> {
    if (this.kicked || this.active) return
    this.sink = sink
    this.active = true
    this.setHealth('connecting')
    try {
      this.client.connect()
    } catch (error) {
      this.active = false
      this.setHealth(isAuthError(error) ? 'auth_failed' : 'failed', errorMessage(error))
      this.client.disconnect()
      throw error
    }
  }

  async disconnect(): Promise<void> {
    this.active = false
    this.client.disconnect()
    this.setHealth('stopped')
    this.sink = undefined
  }

  health(): Health {
    return this.state
  }
  credentialKey(): string {
    return this.botId
  }

  private setHealth(state: Health['state'], detail?: string): void {
    this.state = {
      state,
      since: this.state.state === state ? this.state.since : this.now().toISOString(),
      lastEventAt: this.state.lastEventAt,
      ...(detail ? { detail } : {}),
    }
    this.sink?.onHealth(this.state)
  }

  private async receive(frame: Frame): Promise<void> {
    const sink = this.sink
    if (!sink || !this.active || this.kicked) return
    try {
      // SDK 在 JSON.parse 前删除 U+0000–0008、000B–001F；保留 TAB/LF，
      // 若它们在字符串中未转义，解析仍会失败，只记 SDK 日志，不向此处分发。
      // SDK 的 EventEmitter 不等待 Promise，也没有入站确认 API；不能承诺失败重推。
      const body = frame.body!
      const receivedAt = this.now().toISOString()
      const text =
        body.msgtype === 'mixed'
          ? (body.mixed?.msg_item ?? []).map((item) => (item.msgtype === 'image' ? '[图片]' : (item.text?.content ?? ''))).join('')
          : body.msgtype === 'text'
            ? (body.text?.content ?? '')
            : (placeholders[body.msgtype] ?? '')
      const replyRef: ReplyRef = { frame, receivedAt }
      if (body.chattype === 'single') {
        this.p2pReplies.set(body.from.userid, replyRef)
      }
      const message: InboundMessage = {
        platform: this.platform,
        connectionId: this.connection.id,
        externalId: body.msgid,
        chatId: body.chattype === 'group' ? body.chatid! : body.from.userid,
        chatType: body.chattype === 'group' ? 'group' : 'p2p',
        // SDK 的 from 只有 userid，没有机器人标记或昵称。
        sender: { id: body.from.userid, internal: true, isBot: false },
        // 去掉开头的 @机器人。SDK 不给机器人名字，只能去到第一个空白为止，「@贾维斯绑定 601442」这种连写会把关键词一起去掉，
        // 所以绑定指令用原文认出来后换成规范写法
        text: bindCommandOr(text, text.replace(/^@[^\s@]+(?:[^\S\r\n]+|(?=\r?\n|$))/, '')),
        mentionsBot: true,
        sentAt: body.create_time === undefined ? receivedAt : new Date(body.create_time * 1000).toISOString(),
        replyRef,
      }
      await sink.onMessage(message)
      if (this.sink === sink && this.active && !this.kicked) {
        this.state = { ...this.state, lastEventAt: receivedAt }
      }
    } catch (error) {
      console.warn(`[bridge:wecom] 入站消息处理失败：${errorMessage(error)}`)
    }
  }

  async send(message: OutboundMessage): Promise<SendResult> {
    if (!this.active || this.kicked) return { ok: false, code: 'network', message: '企业微信连接未就绪或已断开' }
    // 主动推送不支持纯 text（以 1.0.7 的 d.ts 为准），按 markdown 发。不做反斜杠转义：企微 markdown 是精简子集，
    // 是否支持反斜杠转义没有确认，转义了客户可能看到「1\.」这样的字面字符；岗位发言本来就是 Markdown
    const body: Markdown = { msgtype: 'markdown', markdown: { content: message.text } }
    const ref = recentReply(message.replyRef, this.now()) ?? recentReply(this.p2pReplies.get(message.chatId), this.now())
    // SDK 没有外发幂等键参数；不能把 idempotencyKey 塞入 req_id，回复必须透传原帧。
    try {
      const result = ref ? await this.client.reply(ref.frame, body) : await this.client.sendMessage(message.chatId, body)
      return result.errcode === 0 ? { ok: true } : sendError(result)
    } catch (error) {
      // 非零 errcode 在 1.0.7 中 reject 原始回执帧，网络错误则 reject Error。
      return sendError(error)
    }
  }
}

/** 给 SDK 的日志：丢掉 debug / info（SDK 会在 debug 里把每条客户消息原文和 userid 打出来），警告和错误只记第一行文字 */
export function quietWecomLogger(log: (line: string) => void) {
  const write = (message: string) => log(`企业微信 SDK：${String(message).split('\n')[0]!.slice(0, 300)}`)
  return { debug: () => {}, info: () => {}, warn: write, error: write }
}

export function wecomAdapterFactory(
  opts: { loadSdk?: () => Promise<WecomSdk>; now?: () => Date; log?: (line: string) => void } = {},
): AdapterFactory {
  return async (connection, resolveSecret) => {
    if (process.env.RT_BRIDGE_NO_NETWORK === '1' && !opts.loadSdk)
      throw new AdapterConfigError('RT_BRIDGE_NO_NETWORK=1：禁止加载真实企业微信 SDK')
    const { botId, botSecret } = await resolveConnectionSecrets(connection, CONNECTION_SECRET_KEYS.wecom, resolveSecret)
    const sdk = await (opts.loadSdk ? opts.loadSdk() : import('@wecom/aibot-node-sdk'))
    // 心跳不覆盖 SDK 默认的 30 秒；认证失败重试次数也保留 SDK 默认值。
    const client = new sdk.WSClient({
      botId,
      secret: botSecret,
      maxReconnectAttempts: -1,
      logger: quietWecomLogger(opts.log ?? (() => {})),
    })
    return new WecomAdapter(connection, botId, client, opts.now ?? (() => new Date()))
  }
}

/** 原文是绑定指令就给规范写法「绑定 123456」或「绑定控场 123456」，否则用去掉 @机器人 后的正文 */
function bindCommandOr(raw: string, stripped: string): string {
  const ctrl = parseControlBindCommand(raw, { gluedMention: true })
  if (ctrl) return `绑定控场 ${ctrl}`
  // 企业微信只推 @机器人 的消息，原文开头就是 @机器人，可以认名字和关键词连写
  const code = parseBindCommand(raw, { gluedMention: true })
  return code ? `绑定 ${code}` : stripped
}
