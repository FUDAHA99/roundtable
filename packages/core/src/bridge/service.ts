// 群聊桥服务：每家公司一个，跟公司运行时一起启停。
//   入站：适配器 → 去重落盘（inbox）→ 单线程按顺序处理：绑定码 / 客人发言进房间 / 空闲时排队或自动开会 / 回执
//   外发：引擎消息与提取结果 → 外发策略 → outbox（待确认 / 排队）→ 按群排队、节流、分片 → 适配器发送
// 约定：
//   - 后台任务（入站处理、外发泵）出错只记日志并稍后重试，绝不让异常冒到进程层面。
//   - 绑定记录按字段合并写入（读最新再改），不把 await 之前拿到的整条记录写回去。
//   - 连接按代次串行化：每次 connect / disconnect 都让更早的在途连接作废，作废的适配器立刻断开、释放凭据。
import { randomInt, randomUUID } from 'node:crypto'
import type { EngineEventType, EngineHandler } from '../engine/events.js'
import type { Message, MessageOrigin, Room, Turn } from '../engine/types.js'
import type { RoomExtract } from '../engine/session.js'
import { BINDING_BREAKING_ERRORS, type AdapterFactory, type AdapterSink, type ChatAdapter } from './adapter.js'
import {
  ACK_INTERVAL_MS,
  FALLBACK_SUMMARY,
  ackText,
  bindingNotice,
  buildExternalSummaryPrompt,
  clampExternalSummary,
  guestDisplayName,
  parseBindCommand,
  unboundChatHint,
  splitForPlatform,
} from './outbound.js'
import { CONTROL_HELP_TEXT, parseControlBindCommand, parseControlCommand, type ControlCommand } from './remote-control.js'
import type { BridgeStore } from './store.js'
import {
  PLATFORM_LABELS,
  type BridgeConnection,
  type ChatBinding,
  type Health,
  type InboundMessage,
  type OutboxItem,
  type OutboxKind,
  type Platform,
} from './types.js'

export type BridgeEngine = {
  ingestGuest(roomId: string, input: { name: string; content: string; origin: MessageOrigin }): Promise<Message>
  interject(roomId: string, text: string): Promise<Message>
  isRunning(roomId: string): boolean
  on<T extends EngineEventType>(type: T, handler: EngineHandler<T>): () => void
}

export type BridgeEvent =
  | { type: 'bridge:health'; connectionId: string; health: Health }
  | { type: 'bridge:connection'; connection?: BridgeConnection; removedId?: string }
  | { type: 'bridge:binding'; roomId: string; binding?: ChatBinding }
  | {
      type: 'bridge:inbound'
      roomId: string
      bindingId: string
      messageId: string
      state: 'joined' | 'queued' | 'started' | 'owner'
      name: string
    }
  | { type: 'bridge:outbox'; roomId: string; item: OutboxItem }

export type BridgeDeps = {
  store: BridgeStore
  engine: BridgeEngine
  getRoom(roomId: string): Promise<Room | undefined>
  readTurnMessages(roomId: string, turnId: string): Promise<Message[]>
  /** 读一轮的记录；给了才能判断"这一轮是不是绑定之前开的"（之前的内部会议不对外发摘要） */
  getTurn?(roomId: string, turnId: string): Promise<Turn | undefined>
  adapters: Partial<Record<Platform, AdapterFactory>>
  resolveSecret(name: string): Promise<string | undefined>
  /** 生成对外摘要；不给时用兜底文案 */
  chatText?(system: string, user: string): Promise<string>
  /** 开一轮（服务端提供：等讨论真正开始才返回 ok，带"没配模型就不开"等检查）；房间空闲且绑定设为自动开会时用 */
  startTurn?(roomId: string): Promise<{ ok: true } | { ok: false; reason: string }>
  /** 执行主人发出的远程控场指令（v0.9 D 包） */
  executeControl?(cmd: ControlCommand, ctx: { roomId?: string; platformLabel: string }): Promise<string>
  emit(event: BridgeEvent): void
  log?(line: string): void
  now?(): Date
  newId?(): string
  /** 测试用：限流 / 失败后多久重试 */
  retryDelayMs?: number
  /** 测试用：live 模式合并窗口 */
  liveWindowMs?: number
}

export class BridgeError extends Error {
  constructor(
    readonly code: 'not_found' | 'conflict' | 'invalid',
    message: string,
  ) {
    super(message)
    this.name = 'BridgeError'
  }
}

/** 同一进程里已启用的凭据（飞书 app_id / 企微 bot_id）→ 占用者；防止两家公司启用同一个应用而自己跟自己分流或互踢 */
const activeCredentials = new Map<string, string>()

const BIND_CODE_TTL_MS = 10 * 60 * 1000
/** 没绑定的聊天：同一个聊天多久提示一次怎么绑定；所有聊天合计每小时最多提示几次 */
const UNBOUND_HINT_INTERVAL_MS = 24 * 60 * 60 * 1000
const UNBOUND_HINTS_PER_HOUR = 20
/** 提示没发成后，同一个聊天隔多久再试（企业微信回执超时时消息可能其实已经发出去了，不能每条都重发） */
const UNBOUND_HINT_RETRY_MS = 10 * 60 * 1000
const MAX_SEND_ATTEMPTS = 3
const LIVE_WINDOW_MS = 30_000
/** 后台任务出错后多久再试 */
const BACKGROUND_RETRY_MS = 5_000

type BindCode = { code: string; roomId: string; connectionId: string; expiresAt: number }
type ControlBindCode = { code: string; connectionId: string; expiresAt: number }
type BindingPatch = Partial<Omit<ChatBinding, 'id' | 'createdAt'>>

function localDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export class BridgeService {
  private readonly adapters = new Map<string, ChatAdapter>()
  /** 每条连接当前占用的凭据键（断开时按这个释放，不依赖连接还在不在） */
  private readonly credentialOf = new Map<string, string>()
  /** 连接代次：每次 connect / disconnect 加一，在途的旧连接据此作废 */
  private readonly generation = new Map<string, number>()
  private readonly healthById = new Map<string, Health>()
  /** 上次因为收到消息而推送健康状态的时间（限流用） */
  private readonly healthEmittedAt = new Map<string, number>()
  private readonly codes = new Map<string, BindCode>()
  private readonly controlCodes = new Map<string, ControlBindCode>()
  /** 没绑定的聊天上次提示的时间（连接 id:聊天 id）与最近一小时内所有提示的时间 */
  private readonly unboundHintAt = new Map<string, number>()
  private unboundHints: number[] = []
  /** 提示连续没发成的次数（发成后清零），用来逐次加长重试间隔 */
  private readonly unboundHintFails = new Map<string, number>()
  private readonly liveBuffers = new Map<string, { lines: string[]; turnId?: string; timer?: NodeJS.Timeout }>()
  private readonly timers = new Set<NodeJS.Timeout>()
  /** 外发：按群的节奏与退避 */
  private readonly lastSentAt = new Map<string, number>()
  private readonly sentLog = new Map<string, number[]>()
  private readonly chatPausedUntil = new Map<string, number>()
  private readonly itemRetryAt = new Map<string, number>()
  /** 已丢弃 / 解绑的外发项：发送中途也要停 */
  private readonly cancelled = new Set<string>()
  private readonly owner = randomUUID()
  private connections: BridgeConnection[] = []
  private bindings: ChatBinding[] = []
  private unsubscribe: Array<() => void> = []
  private drainTask?: Promise<void>
  private drainAgain = false
  private pumpTask?: Promise<void>
  private pumpAgain = false
  private wakeTimer?: { at: number; timer: NodeJS.Timeout }
  private stopped = true

  constructor(private readonly deps: BridgeDeps) {}

  private now(): Date {
    return this.deps.now?.() ?? new Date()
  }

  private newId(): string {
    return this.deps.newId?.() ?? randomUUID()
  }

  private log(line: string): void {
    this.deps.log?.(`[群聊桥] ${line}`)
  }

  private later(ms: number, fn: () => void): void {
    if (this.stopped) return
    const timer = setTimeout(
      () => {
        this.timers.delete(timer)
        if (!this.stopped) fn()
      },
      Math.max(0, ms),
    )
    timer.unref?.()
    this.timers.add(timer)
  }

  // ---------- 启停 ----------

  /** 不阻塞：连接在后台建立，失败只影响健康状态 */
  async start(): Promise<void> {
    this.stopped = false
    this.connections = await this.deps.store.listConnections()
    this.bindings = await this.deps.store.listBindings()
    this.unsubscribe.push(
      this.deps.engine.on(
        'message',
        (e) => void this.onEngineMessage(e.roomId, e.message).catch((err) => this.log(`外发失败：${(err as Error).message}`)),
      ),
    )
    this.unsubscribe.push(this.deps.engine.on('turn_end', (e) => this.flushLive(e.roomId)))
    for (const connection of this.connections) {
      if (connection.enabled)
        void this.connect(connection.id).catch((err) => this.log(`连接 ${connection.name} 失败：${(err as Error).message}`))
    }
    this.kickDrain()
    this.kickPump()
  }

  /** 停下：不再接新消息，等在途的入站处理和外发结束，再断开所有连接 */
  async stop(): Promise<void> {
    this.stopped = true
    for (const off of this.unsubscribe.splice(0)) off()
    for (const timer of this.timers) clearTimeout(timer)
    this.timers.clear()
    if (this.wakeTimer) clearTimeout(this.wakeTimer.timer)
    this.wakeTimer = undefined
    for (const buffer of this.liveBuffers.values()) if (buffer.timer) clearTimeout(buffer.timer)
    this.liveBuffers.clear()
    const settledTasks = await Promise.allSettled([this.drainTask, this.pumpTask])
    for (const r of settledTasks) {
      if (r.status === 'rejected') {
        this.log(`停止群聊桥后台任务时出错：${(r.reason as Error)?.message ?? String(r.reason)}`)
      }
    }
    const ids = new Set([...this.adapters.keys(), ...this.generation.keys()])
    const settledDisconnects = await Promise.allSettled([...ids].map((id) => this.disconnect(id)))
    for (const r of settledDisconnects) {
      if (r.status === 'rejected') {
        this.log(`停止群聊桥断开连接时出错：${(r.reason as Error)?.message ?? String(r.reason)}`)
      }
    }
  }

  // ---------- 连接 ----------

  listConnections(): BridgeConnection[] {
    return [...this.connections]
  }

  health(connectionId: string): Health {
    return this.healthById.get(connectionId) ?? { state: 'stopped', since: this.now().toISOString() }
  }

  private setHealth(connectionId: string, health: Health): void {
    this.healthById.set(connectionId, health)
    this.deps.emit({ type: 'bridge:health', connectionId, health })
    if (health.state === 'connected') this.kickPump()
  }

  async createConnection(input: {
    platform: Platform
    name: string
    domain?: 'feishu' | 'lark'
    secretNames?: Record<string, string>
    inboundMode?: 'mention' | 'all'
    remoteControl?: boolean
    enabled?: boolean
  }): Promise<BridgeConnection> {
    if (input.platform === 'wecom' && input.inboundMode === 'all')
      throw new BridgeError('invalid', '企业微信智能机器人在群里只能收到 @机器人 的消息')
    const at = this.now().toISOString()
    const connection: BridgeConnection = {
      id: this.newId(),
      platform: input.platform,
      name: input.name.trim(),
      enabled: input.enabled ?? false,
      domain: input.platform === 'feishu' ? (input.domain ?? 'feishu') : undefined,
      secretNames: input.secretNames ?? {},
      inboundMode: input.inboundMode ?? 'mention',
      remoteControl: input.remoteControl ?? false,
      createdAt: at,
      updatedAt: at,
    }
    this.connections = await this.deps.store.updateConnections((list) => [...list, connection])
    this.deps.emit({ type: 'bridge:connection', connection })
    if (connection.enabled)
      void this.connect(connection.id).catch((err) => this.log(`连接 ${connection.name} 失败：${(err as Error).message}`))
    return connection
  }

  /** 只改传了的字段；值为 undefined 的键视为没传（不会把凭据名等清空） */
  async updateConnection(
    id: string,
    patch: Partial<Pick<BridgeConnection, 'name' | 'domain' | 'secretNames' | 'inboundMode' | 'remoteControl' | 'enabled'>>,
  ): Promise<BridgeConnection> {
    const current = this.mustConnection(id)
    const given = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) as typeof patch
    if (current.platform === 'wecom' && given.inboundMode === 'all')
      throw new BridgeError('invalid', '企业微信智能机器人在群里只能收到 @机器人 的消息')
    const next: BridgeConnection = { ...current, ...given, name: (given.name ?? current.name).trim(), updatedAt: this.now().toISOString() }
    this.connections = await this.deps.store.updateConnections((list) => list.map((c) => (c.id === id ? next : c)))
    this.deps.emit({ type: 'bridge:connection', connection: next })
    if (given.inboundMode && given.inboundMode !== current.inboundMode) {
      for (const binding of this.bindings.filter((b) => b.connectionId === id)) await this.sendSettingsNotice(binding, next.inboundMode)
    }
    const credentialsChanged = given.secretNames !== undefined || given.domain !== undefined
    if (given.enabled === false || (credentialsChanged && this.adapters.has(id))) await this.disconnect(id)
    if (next.enabled && (given.enabled === true || credentialsChanged))
      void this.connect(id).catch((err) => this.log(`连接 ${next.name} 失败：${(err as Error).message}`))
    return next
  }

  async deleteConnection(id: string): Promise<void> {
    this.mustConnection(id)
    await this.disconnect(id)
    // 逐个解绑：待发的外发项一并作废
    for (const binding of this.bindings.filter((b) => b.connectionId === id)) await this.unbind(binding.roomId)
    this.connections = await this.deps.store.updateConnections((list) => list.filter((c) => c.id !== id))
    this.healthById.delete(id)
    this.generation.delete(id)
    this.deps.emit({ type: 'bridge:connection', removedId: id })
  }

  private mustConnection(id: string): BridgeConnection {
    const connection = this.connections.find((c) => c.id === id)
    if (!connection) throw new BridgeError('not_found', '没有这个群聊连接')
    return connection
  }

  private bump(id: string): number {
    const gen = (this.generation.get(id) ?? 0) + 1
    this.generation.set(id, gen)
    return gen
  }

  private releaseCredential(id: string): void {
    const credential = this.credentialOf.get(id)
    if (credential && activeCredentials.get(credential) === `${this.owner}:${id}`) activeCredentials.delete(credential)
    this.credentialOf.delete(id)
  }

  /** 建立连接（向导里"连接"按钮也走这里：飞书要先连上才能在控制台保存长连接订阅） */
  async connect(id: string): Promise<Health> {
    const connection = this.mustConnection(id)
    await this.disconnect(id)
    const gen = this.bump(id)
    const stale = () => this.stopped || this.generation.get(id) !== gen || !this.connections.some((c) => c.id === id)
    const factory = this.deps.adapters[connection.platform]
    if (!factory) {
      const health: Health = { state: 'failed', since: this.now().toISOString(), detail: `这个版本不支持${connection.platform}` }
      this.setHealth(id, health)
      return health
    }
    this.setHealth(id, { state: 'connecting', since: this.now().toISOString() })
    let adapter: ChatAdapter
    try {
      adapter = await factory(connection, this.deps.resolveSecret)
    } catch (e) {
      if (stale()) return this.health(id)
      const health: Health = { state: 'auth_failed', since: this.now().toISOString(), detail: (e as Error).message }
      this.setHealth(id, health)
      return health
    }
    if (stale()) return this.health(id)
    const key = adapter.credentialKey?.()
    const credential = key ? `${connection.platform}:${key}` : undefined
    const holder = credential ? activeCredentials.get(credential) : undefined
    if (credential && holder && holder !== `${this.owner}:${id}`) {
      const health: Health = {
        state: 'failed',
        since: this.now().toISOString(),
        detail: '同一个应用 / 机器人已在本机的另一条连接上启用；同一凭据只能在一处使用',
      }
      this.setHealth(id, health)
      return health
    }
    if (credential) {
      activeCredentials.set(credential, `${this.owner}:${id}`)
      this.credentialOf.set(id, credential)
    }
    this.adapters.set(id, adapter)
    const current = () => this.adapters.get(id) === adapter && this.generation.get(id) === gen
    const sink: AdapterSink = {
      onMessage: async (message) => {
        // 作废的适配器（被新连接替换、已停用、已删除）收到的消息不要
        if (!current() || this.stopped) return
        if (await this.deps.store.acceptInbound({ ...message, connectionId: id })) this.kickDrain()
        const h = this.healthById.get(id)
        if (h) {
          const next = { ...h, lastEventAt: this.now().toISOString() }
          this.healthById.set(id, next)
          const last = this.healthEmittedAt.get(id) ?? 0
          if (Date.now() - last >= 10_000) {
            this.healthEmittedAt.set(id, Date.now())
            this.deps.emit({ type: 'bridge:health', connectionId: id, health: next })
          }
        }
      },
      onHealth: (health) => {
        if (current()) this.setHealth(id, health)
      },
    }
    try {
      await adapter.connect(sink)
    } catch (e) {
      if (this.adapters.get(id) === adapter) this.adapters.delete(id)
      this.releaseCredential(id)
      await adapter.disconnect().catch((err: unknown) => this.log(`连接失败清理时出错：${(err as Error).message}`))
      if (stale()) return this.health(id)
      const message = (e as Error).message
      const health: Health = {
        state: /auth|secret|凭据|token|app_?id|401|403/i.test(message) ? 'auth_failed' : 'failed',
        since: this.now().toISOString(),
        detail: message,
      }
      this.setHealth(id, health)
      return health
    }
    if (stale()) {
      // 连接期间被停用 / 删除 / 停机 / 又发起了新连接：这个适配器作废
      if (this.adapters.get(id) === adapter) {
        this.adapters.delete(id)
        this.releaseCredential(id)
      }
      await adapter.disconnect().catch((err: unknown) => this.log(`清理过期连接时出错：${(err as Error).message}`))
      return this.health(id)
    }
    const health = adapter.health()
    this.setHealth(id, health)
    return health
  }

  /** 断开并让在途的连接作废 */
  async disconnect(id: string): Promise<void> {
    this.bump(id)
    const adapter = this.adapters.get(id)
    this.adapters.delete(id)
    this.releaseCredential(id)
    if (adapter) await adapter.disconnect().catch((e) => this.log(`断开时出错：${(e as Error).message}`))
    if (adapter || (this.healthById.get(id)?.state ?? 'stopped') !== 'stopped')
      this.setHealth(id, { state: 'stopped', since: this.now().toISOString(), lastEventAt: this.healthById.get(id)?.lastEventAt })
  }

  /** 测试平台专用：模拟群里来一条消息（开发与截图用） */
  async injectFake(connectionId: string, message: Partial<InboundMessage> & { text: string }): Promise<void> {
    const adapter = this.adapters.get(connectionId) as
      (ChatAdapter & { inject?: (m: Partial<InboundMessage> & { text: string }) => Promise<void> }) | undefined
    if (!adapter?.inject) throw new BridgeError('invalid', '只有已连接的测试平台连接能模拟消息')
    await adapter.inject(message)
  }

  // ---------- 绑定 ----------

  bindingForRoom(roomId: string): ChatBinding | undefined {
    return this.bindings.find((b) => b.roomId === roomId)
  }

  /** 按字段合并写入：在存储的最新记录上改，返回改后的记录；绑定已不存在时返回 undefined */
  private async patchBinding(id: string, patch: BindingPatch | ((current: ChatBinding) => BindingPatch)): Promise<ChatBinding | undefined> {
    let result: ChatBinding | undefined
    this.bindings = await this.deps.store.updateBindings((list) =>
      list.map((b) => {
        if (b.id !== id) return b
        const p = typeof patch === 'function' ? patch(b) : patch
        result = { ...b, ...p, updatedAt: this.now().toISOString() }
        return result
      }),
    )
    if (result) this.deps.emit({ type: 'bridge:binding', roomId: result.roomId, binding: result })
    return result
  }

  /** 生成 6 位控场私聊绑定码：10 分钟有效，主人私聊机器人发「绑定控场 123456」完成绑定 */
  createControlBindCode(connectionId: string): { code: string; expiresAt: string } {
    const connection = this.mustConnection(connectionId)
    if (!connection.enabled) throw new BridgeError('conflict', '先启用这条群聊连接再绑定控场私聊')
    for (const [code, entry] of this.controlCodes) {
      if (entry.connectionId === connectionId || entry.expiresAt < this.now().getTime()) {
        this.controlCodes.delete(code)
      }
    }
    let code: string
    do code = String(randomInt(0, 1_000_000)).padStart(6, '0')
    while (this.controlCodes.has(code) || this.codes.has(code))
    const expiresAt = this.now().getTime() + BIND_CODE_TTL_MS
    this.controlCodes.set(code, { code, connectionId, expiresAt })
    return { code, expiresAt: new Date(expiresAt).toISOString() }
  }

  async unbindControlChat(connectionId: string): Promise<BridgeConnection> {
    const current = this.mustConnection(connectionId)
    const next: BridgeConnection = { ...current, controlChat: undefined, updatedAt: this.now().toISOString() }
    this.connections = await this.deps.store.updateConnections((list) => list.map((c) => (c.id === connectionId ? next : c)))
    this.deps.emit({ type: 'bridge:connection', connection: next })
    return next
  }

  /** 向所有已启用远程控场且绑定了控场私聊的连接推送待办通知（不往外部业务群发） */
  async pushControlNotice(text: string): Promise<number> {
    if (this.stopped || !text.trim()) return 0
    let sentCount = 0
    for (const conn of this.connections) {
      if (!conn.enabled || !conn.remoteControl || !conn.controlChat) continue
      const ok = await this.sendDirect(conn.id, conn.controlChat.chatId, text, undefined)
      if (ok) sentCount += 1
    }
    return sentCount
  }

  /** 生成 6 位绑定码：10 分钟有效，用一次就失效。群里 @机器人 发「绑定 123456」完成绑定 */
  async createBindCode(roomId: string, connectionId: string): Promise<{ code: string; expiresAt: string }> {
    const connection = this.mustConnection(connectionId)
    if (!connection.enabled) throw new BridgeError('conflict', '这条群聊连接还没启用')
    if (!(await this.deps.getRoom(roomId))) throw new BridgeError('not_found', '没有这个房间')
    if (this.bindingForRoom(roomId)) throw new BridgeError('conflict', '这个房间已经绑定了一个群，先解绑再换')
    for (const [code, entry] of this.codes) if (entry.roomId === roomId || entry.expiresAt < this.now().getTime()) this.codes.delete(code)
    let code: string
    do code = String(randomInt(0, 1_000_000)).padStart(6, '0')
    while (this.codes.has(code))
    const expiresAt = this.now().getTime() + BIND_CODE_TTL_MS
    this.codes.set(code, { code, roomId, connectionId, expiresAt })
    return { code, expiresAt: new Date(expiresAt).toISOString() }
  }

  async updateBinding(
    roomId: string,
    patch: Partial<Pick<ChatBinding, 'forward' | 'approval' | 'idle' | 'autoStartPerDay' | 'aliases' | 'ownerUserIds' | 'chatName'>>,
  ): Promise<ChatBinding> {
    const current = this.bindingForRoom(roomId)
    if (!current) throw new BridgeError('not_found', '这个房间没有绑定群聊')
    const given = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) as BindingPatch
    const next = await this.patchBinding(current.id, given)
    if (!next) throw new BridgeError('not_found', '这个房间没有绑定群聊')
    // 离开直播模式：已缓冲、还没发的岗位发言作废，不再自动外发
    if (next.forward !== 'live') this.dropLive(roomId)
    // 绑定时告诉过群里「结论由负责人确认后再发」：外发方式变了要重新说明
    if (next.forward !== current.forward || next.approval !== current.approval) await this.sendSettingsNotice(next)
    return next
  }

  /** 绑定坏了（机器人被移出群等）后主人处理好了，手动恢复 */
  async restoreBinding(roomId: string): Promise<ChatBinding> {
    const current = this.bindingForRoom(roomId)
    if (!current) throw new BridgeError('not_found', '这个房间没有绑定群聊')
    const next = await this.patchBinding(current.id, { status: 'active', lastError: undefined })
    if (!next) throw new BridgeError('not_found', '这个房间没有绑定群聊')
    this.kickPump()
    return next
  }

  async unbind(roomId: string): Promise<void> {
    const current = this.bindingForRoom(roomId)
    if (!current) return
    this.dropLive(roomId)
    this.bindings = await this.deps.store.updateBindings((list) => list.filter((b) => b.id !== current.id))
    for (const item of await this.deps.store.listOutbox()) {
      if (item.bindingId === current.id && (item.status === 'queued' || item.status === 'pending_approval' || item.status === 'failed')) {
        this.cancelled.add(item.id)
        await this.deps.store.putOutbox({ ...item, status: 'discarded', error: '已解绑', updatedAt: this.now().toISOString() })
      }
    }
    this.deps.emit({ type: 'bridge:binding', roomId })
  }

  // ---------- 入站 ----------

  private kickDrain(): void {
    if (this.stopped) return
    if (this.drainTask) {
      this.drainAgain = true
      return
    }
    this.drainTask = this.drain()
      .catch((e) => {
        this.log(`处理群消息时出错，${BACKGROUND_RETRY_MS / 1000} 秒后重试：${(e as Error).message}`)
        this.later(this.deps.retryDelayMs ?? BACKGROUND_RETRY_MS, () => this.kickDrain())
      })
      .finally(() => {
        this.drainTask = undefined
      })
  }

  /** 单线程按 inbox 顺序处理；处理中又有新消息就再跑一遍 */
  private async drain(): Promise<void> {
    do {
      this.drainAgain = false
      for (const record of await this.deps.store.pendingInbox()) {
        if (this.stopped) return
        if (record.message) {
          try {
            await this.handleInbound(record.message)
          } catch (e) {
            this.log(`处理群消息失败：${(e as Error).message}`)
          }
        }
        await this.deps.store.advanceInbox(record.index)
      }
    } while (this.drainAgain && !this.stopped)
  }

  private async handleInbound(message: InboundMessage): Promise<void> {
    if (message.sender.isBot) return
    const connection = this.connections.find((c) => c.id === message.connectionId)
    if (!connection) return
    const ctrlBindCode = parseControlBindCommand(message.text)
    if (ctrlBindCode) return this.bindControlByCode(connection, message, ctrlBindCode)
    const code = parseBindCommand(message.text)
    if (code) return this.bindByCode(connection, message, code)

    // 已绑定的主人控场私聊通道
    if (connection.controlChat && message.chatId === connection.controlChat.chatId) {
      if (message.sender.id !== connection.controlChat.ownerUserId) return
      if (!connection.remoteControl) {
        await this.sendDirect(
          connection.id,
          message.chatId,
          '远程控场当前已关闭，请在圆桌「群聊连接」页开启远程控场开关。',
          message.replyRef,
        )
        return
      }
      const cmd = parseControlCommand(message.text)
      if (!cmd) {
        await this.sendDirect(connection.id, message.chatId, CONTROL_HELP_TEXT, message.replyRef)
        return
      }
      if (!this.deps.executeControl) return
      const replyText = await this.deps.executeControl(cmd, { platformLabel: PLATFORM_LABELS[connection.platform] })
      await this.sendDirect(connection.id, message.chatId, replyText, message.replyRef)
      return
    }

    const binding = this.bindings.find((b) => b.connectionId === connection.id && b.chatId === message.chatId)
    if (!binding) return this.hintUnbound(connection, message)
    if (connection.inboundMode === 'mention' && !message.mentionsBot) return
    const text = message.text.trim()
    if (!text) return
    const room = await this.deps.getRoom(binding.roomId)
    if (!room || this.stopped) return

    if (binding.ownerUserIds.includes(message.sender.id)) {
      // 本人在已绑定群内发送控场指令（仅在开启远程控场时生效；非指令照常作为会议插话）
      if (connection.remoteControl && this.deps.executeControl) {
        const cmd = parseControlCommand(text)
        if (cmd) {
          const replyText = await this.deps.executeControl(cmd, { roomId: room.id, platformLabel: PLATFORM_LABELS[connection.platform] })
          await this.sendDirect(connection.id, message.chatId, replyText, message.replyRef)
          return
        }
      }
      const msg = await this.deps.engine.interject(room.id, text)
      this.deps.emit({ type: 'bridge:inbound', roomId: room.id, bindingId: binding.id, messageId: msg.id, state: 'owner', name: '你' })
      return
    }

    // 显示名：字母在存储的最新记录上分配，避免和主人同时改别名时互相覆盖
    let name = guestDisplayName(binding, message.sender).name
    const latest = await this.patchBinding(binding.id, (b) => {
      const resolved = guestDisplayName(b, message.sender)
      name = resolved.name
      return resolved.letters ? { letters: resolved.letters } : {}
    })
    if (!latest || this.stopped) return
    const msg = await this.deps.engine.ingestGuest(room.id, {
      name,
      content: text,
      origin: {
        platform: connection.platform,
        bindingId: binding.id,
        externalId: message.externalId,
        externalUserId: message.sender.id,
        internal: message.sender.internal,
      },
    })
    let state: 'joined' | 'queued' | 'started' = msg.turnId ? 'joined' : 'queued'
    if (state === 'queued' && latest.idle === 'auto_start' && this.deps.startTurn && !this.stopped) {
      const fresh = await this.deps.getRoom(room.id)
      const day = localDay(this.now())
      const used = latest.autoStarts?.day === day ? latest.autoStarts.count : 0
      if (
        fresh &&
        (fresh.status === 'idle' || fresh.status === 'ended') &&
        !this.deps.engine.isRunning(room.id) &&
        used < latest.autoStartPerDay &&
        !this.stopped
      ) {
        const started = await this.deps.startTurn(room.id)
        if (started.ok) {
          state = 'started'
          await this.patchBinding(binding.id, (b) => {
            const count = b.autoStarts?.day === day ? b.autoStarts.count : 0
            return { autoStarts: { day, count: count + 1 } }
          })
        } else {
          this.log(`没能自动开会：${started.reason}`)
        }
      }
    }
    this.deps.emit({ type: 'bridge:inbound', roomId: room.id, bindingId: binding.id, messageId: msg.id, state, name })
    if (!this.stopped) await this.maybeAck(binding.id, state, message.replyRef)
  }

  private async maybeAck(bindingId: string, state: 'joined' | 'queued' | 'started', replyRef: unknown): Promise<void> {
    const nowMs = this.now().getTime()
    let due = false
    const binding = await this.patchBinding(bindingId, (b) => {
      const last = b.lastAckAt ? Date.parse(b.lastAckAt) : 0
      due = nowMs - last >= ACK_INTERVAL_MS
      return due ? { lastAckAt: new Date(nowMs).toISOString() } : {}
    })
    if (!binding || !due) return
    await this.enqueue(binding, 'ack', ackText(state), { replyRef, approval: 'auto' })
  }

  private async bindControlByCode(connection: BridgeConnection, message: InboundMessage, code: string): Promise<void> {
    const reply = (text: string) => this.sendDirect(connection.id, message.chatId, text, message.replyRef)
    if (message.chatType !== 'p2p') {
      await reply('控场通道会推送内部工位提问与审批事项，请在与机器人的「私聊」中发送「绑定控场 六位码」，不要发在群聊里。')
      return
    }
    const entry = this.controlCodes.get(code)
    if (!entry || entry.connectionId !== connection.id || entry.expiresAt < this.now().getTime()) {
      if (entry && entry.expiresAt < this.now().getTime()) this.controlCodes.delete(code)
      await reply('控场绑定码无效或已过期，请在圆桌「群聊连接」页重新生成。')
      return
    }
    this.controlCodes.delete(code)
    const boundAt = this.now().toISOString()
    const next: BridgeConnection = {
      ...connection,
      remoteControl: true,
      controlChat: { chatId: message.chatId, ownerUserId: message.sender.id, boundAt },
      updatedAt: boundAt,
    }
    this.connections = await this.deps.store.updateConnections((list) => list.map((c) => (c.id === connection.id ? next : c)))
    this.deps.emit({ type: 'bridge:connection', connection: next })
    await reply(`✓ 已绑定圆桌远程控场私聊，并自动开启远程控场。\n\n${CONTROL_HELP_TEXT}`)
  }

  private async bindByCode(connection: BridgeConnection, message: InboundMessage, code: string): Promise<void> {
    const entry = this.codes.get(code)
    const reply = (text: string) => this.sendDirect(connection.id, message.chatId, text, message.replyRef)
    if (!entry || entry.connectionId !== connection.id || entry.expiresAt < this.now().getTime()) {
      if (entry && entry.expiresAt < this.now().getTime()) this.codes.delete(code)
      await reply('绑定码无效或已过期，请在圆桌的房间里重新生成。')
      return
    }
    this.codes.delete(code)
    const existing = this.bindings.find((b) => b.connectionId === connection.id && b.chatId === message.chatId)
    if (existing) {
      const room = await this.deps.getRoom(existing.roomId)
      await reply(
        existing.roomId === entry.roomId
          ? '这个群已经绑定到这个房间了。'
          : `这个群已经绑定了房间「${room?.title ?? existing.roomId}」，先在那个房间解绑再换。`,
      )
      return
    }
    const room = await this.deps.getRoom(entry.roomId)
    if (!room || this.bindingForRoom(entry.roomId)) {
      await reply('这个房间已经不能绑定了，请在圆桌里重新生成绑定码。')
      return
    }
    const at = this.now().toISOString()
    const binding: ChatBinding = {
      id: this.newId(),
      connectionId: connection.id,
      chatId: message.chatId,
      roomId: room.id,
      forward: 'digest',
      approval: 'required',
      idle: 'queue',
      autoStartPerDay: 3,
      aliases: {},
      ownerUserIds: [],
      letters: {},
      status: 'active',
      createdAt: at,
      updatedAt: at,
    }
    this.bindings = await this.deps.store.updateBindings((list) => [...list, binding])
    this.deps.emit({ type: 'bridge:binding', roomId: room.id, binding })
    await this.enqueue(
      binding,
      'notice',
      bindingNotice({ roomTitle: room.title, approval: binding.approval, forward: binding.forward, inboundMode: connection.inboundMode }),
      { replyRef: message.replyRef, approval: 'auto' },
    )
  }

  /**
   * 没绑定房间的聊天里有人找机器人（私聊，或群里 @机器人）：回一句怎么绑定，免得对方以为机器人坏了。
   * 同一个聊天 24 小时内只提示一次，所有聊天合计每小时最多 20 次，防止被刷。
   */
  private async hintUnbound(connection: BridgeConnection, message: InboundMessage): Promise<void> {
    if (message.chatType === 'group' && !message.mentionsBot) return
    if (!this.adapters.has(connection.id)) return
    const nowMs = this.now().getTime()
    const key = `${connection.id}:${message.chatId}`
    const last = this.unboundHintAt.get(key)
    // 记录的时间在「现在」之后说明时钟往回调过：当作过期，不让提示长时间静音
    if (last !== undefined && last <= nowMs && nowMs - last < UNBOUND_HINT_INTERVAL_MS) return
    this.unboundHints = this.unboundHints.filter((t) => t <= nowMs && nowMs - t < 60 * 60 * 1000)
    if (this.unboundHints.length >= UNBOUND_HINTS_PER_HOUR) return
    if (this.unboundHintAt.size > 500) {
      for (const [k, t] of this.unboundHintAt) {
        if (k === key || (t <= nowMs && nowMs - t < UNBOUND_HINT_INTERVAL_MS)) continue
        this.unboundHintAt.delete(k)
        this.unboundHintFails.delete(k)
      }
    }
    // 每次尝试都算进每小时上限；发成了 24 小时内不再提示。没发成（重连中、限流、回执超时）过一会儿再试，
    // 连续失败的聊天越等越久（10、20、40 分钟……最多 24 小时），几个一直发不出去的聊天占不满每小时的额度
    this.unboundHints.push(nowMs)
    const sent = await this.sendDirect(connection.id, message.chatId, unboundChatHint(message.chatType), message.replyRef)
    if (sent) {
      this.unboundHintFails.delete(key)
      this.unboundHintAt.set(key, nowMs)
    } else {
      const fails = (this.unboundHintFails.get(key) ?? 0) + 1
      this.unboundHintFails.set(key, fails)
      const wait = Math.min(UNBOUND_HINT_RETRY_MS * 2 ** (fails - 1), UNBOUND_HINT_INTERVAL_MS)
      this.unboundHintAt.set(key, nowMs - UNBOUND_HINT_INTERVAL_MS + wait)
    }
  }

  /** 外发方式或收消息范围变了：在群里发一条更新后的说明（自动发出） */
  private async sendSettingsNotice(binding: ChatBinding, inboundMode?: 'mention' | 'all'): Promise<void> {
    const room = await this.deps.getRoom(binding.roomId)
    const mode = inboundMode ?? this.connections.find((c) => c.id === binding.connectionId)?.inboundMode
    await this.enqueue(
      binding,
      'notice',
      bindingNotice({
        roomTitle: room?.title ?? '',
        approval: binding.approval,
        forward: binding.forward,
        inboundMode: mode,
        updated: true,
      }),
      { approval: 'auto' },
    )
  }

  /** 不经过 outbox 的一次性回复（绑定码出错等，群还没绑定） */
  private async sendDirect(connectionId: string, chatId: string, text: string, replyRef: unknown): Promise<boolean> {
    const adapter = this.adapters.get(connectionId)
    if (!adapter) return false
    const result = await adapter
      .send({ chatId, text, idempotencyKey: this.newId(), replyRef })
      .catch((e) => ({ ok: false as const, code: 'network' as const, message: (e as Error).message }))
    if (!result.ok) this.log(`回复失败：${result.message}`)
    return result.ok
  }

  // ---------- 外发 ----------

  async listOutbox(roomId: string): Promise<OutboxItem[]> {
    return (await this.deps.store.listOutbox())
      .filter((item) => item.roomId === roomId)
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))
  }

  private async enqueue(
    binding: ChatBinding,
    kind: OutboxKind,
    text: string,
    opts: { replyRef?: unknown; approval?: ChatBinding['approval']; turnId?: string } = {},
  ): Promise<OutboxItem> {
    const at = this.now().toISOString()
    const approval = opts.approval ?? binding.approval
    const item = await this.deps.store.putOutbox({
      id: this.newId(),
      bindingId: binding.id,
      roomId: binding.roomId,
      kind,
      text,
      status: approval === 'required' ? 'pending_approval' : 'queued',
      turnId: opts.turnId,
      attempts: 0,
      sentChunks: 0,
      replyRef: opts.replyRef,
      createdAt: at,
      updatedAt: at,
    })
    this.deps.emit({ type: 'bridge:outbox', roomId: item.roomId, item })
    if (item.status === 'queued') this.kickPump()
    return item
  }

  async approve(id: string, text?: string): Promise<OutboxItem> {
    const item = await this.deps.store.getOutbox(id)
    if (!item) throw new BridgeError('not_found', '没有这条待发消息')
    if (item.status !== 'pending_approval') throw new BridgeError('conflict', '这条消息不在待确认状态')
    const edited = text?.trim()
    const next = await this.deps.store.putOutbox({
      ...item,
      text: edited || item.text,
      status: 'queued',
      updatedAt: this.now().toISOString(),
    })
    this.deps.emit({ type: 'bridge:outbox', roomId: next.roomId, item: next })
    this.kickPump()
    return next
  }

  async discard(id: string): Promise<OutboxItem> {
    const item = await this.deps.store.getOutbox(id)
    if (!item) throw new BridgeError('not_found', '没有这条待发消息')
    if (item.status === 'sent' || item.status === 'discarded') throw new BridgeError('conflict', '这条消息已经发出或丢弃了')
    this.cancelled.add(id)
    const next = await this.deps.store.putOutbox({ ...item, status: 'discarded', updatedAt: this.now().toISOString() })
    this.deps.emit({ type: 'bridge:outbox', roomId: next.roomId, item: next })
    return next
  }

  /** 发送失败的消息再试一次 */
  async retry(id: string): Promise<OutboxItem> {
    const item = await this.deps.store.getOutbox(id)
    if (!item) throw new BridgeError('not_found', '没有这条待发消息')
    if (item.status !== 'failed') throw new BridgeError('conflict', '只有发送失败的消息能重试')
    this.itemRetryAt.delete(id)
    const next = await this.deps.store.putOutbox({
      ...item,
      status: 'queued',
      attempts: 0,
      error: undefined,
      updatedAt: this.now().toISOString(),
    })
    this.deps.emit({ type: 'bridge:outbox', roomId: next.roomId, item: next })
    this.kickPump()
    return next
  }

  private async onEngineMessage(roomId: string, message: Message): Promise<void> {
    const binding = this.bindingForRoom(roomId)
    if (!binding || this.stopped) return
    if (binding.forward === 'convergence' && message.kind === 'convergence') {
      if (await this.hasOutboundFor(binding.id, message.turnId, 'convergence')) return
      await this.enqueue(binding, 'convergence', message.content, { turnId: message.turnId })
      return
    }
    if (binding.forward === 'live' && message.senderType === 'persona' && !message.kind) {
      const buffer = this.liveBuffers.get(roomId) ?? { lines: [] }
      buffer.lines.push(`${message.senderName}：${message.content}`)
      buffer.turnId = message.turnId
      if (!buffer.timer) {
        buffer.timer = setTimeout(() => this.flushLive(roomId), this.deps.liveWindowMs ?? LIVE_WINDOW_MS)
        buffer.timer.unref?.()
      }
      this.liveBuffers.set(roomId, buffer)
    }
  }

  private dropLive(roomId: string): void {
    const buffer = this.liveBuffers.get(roomId)
    if (buffer?.timer) clearTimeout(buffer.timer)
    this.liveBuffers.delete(roomId)
  }

  private flushLive(roomId: string): void {
    const buffer = this.liveBuffers.get(roomId)
    if (!buffer) return
    this.dropLive(roomId)
    const binding = this.bindingForRoom(roomId)
    // 只在仍是直播模式时发：主人中途切走直播，缓冲里的内部发言一律作废
    if (!binding || binding.forward !== 'live' || buffer.lines.length === 0 || this.stopped) return
    void this.enqueue(binding, 'live', buffer.lines.join('\n\n'), { turnId: buffer.turnId, approval: 'auto' }).catch((e) =>
      this.log(`外发失败：${(e as Error).message}`),
    )
  }

  private async hasOutboundFor(bindingId: string, turnId: string | undefined, kind: OutboxKind): Promise<boolean> {
    if (!turnId) return false
    return (await this.deps.store.listOutbox()).some((item) => item.bindingId === bindingId && item.turnId === turnId && item.kind === kind)
  }

  /**
   * 提取完成后生成对外摘要（forward = digest）；默认待主人确认。
   * 同一轮只生成一次（手动重新提取不会再发一遍）；绑定之前开的轮次（内部会议）不对外发。
   */
  async onExtracted(
    roomId: string,
    extract: Pick<RoomExtract, 'turnId' | 'summary' | 'decisions' | 'open_questions'>,
  ): Promise<OutboxItem | undefined> {
    const binding = this.bindingForRoom(roomId)
    if (!binding || binding.forward !== 'digest' || this.stopped) return undefined
    if (await this.hasOutboundFor(binding.id, extract.turnId, 'summary')) return undefined
    const turn = await this.deps.getTurn?.(roomId, extract.turnId).catch((err: unknown) => {
      this.log(`读取轮次 ${extract.turnId} 失败：${(err as Error).message}`)
      return undefined
    })
    if (turn && turn.startedAt < binding.createdAt) return undefined
    const room = await this.deps.getRoom(roomId)
    const guestLines = (await this.deps.readTurnMessages(roomId, extract.turnId).catch(() => []))
      .filter((m) => m.senderType === 'guest')
      .map((m) => `${m.senderName}：${m.content.replace(/\s+/g, ' ')}`)
    let text = FALLBACK_SUMMARY
    if (this.deps.chatText) {
      try {
        const prompt = buildExternalSummaryPrompt({
          roomTitle: room?.title ?? '',
          summary: extract.summary,
          decisions: extract.decisions,
          openQuestions: extract.open_questions,
          guestLines,
        })
        text = clampExternalSummary(await this.deps.chatText(prompt.system, prompt.user)) || FALLBACK_SUMMARY
      } catch (e) {
        this.log(`生成对外摘要失败，用兜底文案：${(e as Error).message}`)
      }
    }
    if (this.stopped || !this.bindingForRoom(roomId)) return undefined
    return this.enqueue(binding, 'summary', text, { turnId: extract.turnId })
  }

  private kickPump(): void {
    if (this.stopped) return
    if (this.pumpTask) {
      this.pumpAgain = true
      return
    }
    this.pumpTask = this.pump()
      .catch((e) => {
        this.log(`发送群消息时出错，${BACKGROUND_RETRY_MS / 1000} 秒后重试：${(e as Error).message}`)
        this.wakeAt(Date.now() + (this.deps.retryDelayMs ?? BACKGROUND_RETRY_MS))
      })
      .finally(() => {
        this.pumpTask = undefined
      })
  }

  /** 只保留一个唤醒定时器，指向最早该重试的时间（节奏与退避用真实时间，不用可注入的时钟） */
  private wakeAt(at: number): void {
    if (this.stopped) return
    if (this.wakeTimer && this.wakeTimer.at <= at) return
    if (this.wakeTimer) clearTimeout(this.wakeTimer.timer)
    const timer = setTimeout(
      () => {
        this.wakeTimer = undefined
        this.kickPump()
      },
      Math.max(0, at - Date.now()),
    )
    timer.unref?.()
    this.wakeTimer = { at, timer }
  }

  private chatKey(binding: ChatBinding): string {
    return `${binding.connectionId}:${binding.chatId}`
  }

  /**
   * 按创建顺序发送排队的外发项。同一个群：两条之间至少隔 minIntervalMs，遵守每分钟 / 每小时上限；
   * 某条在等重试或群被限流时，这个群后面的消息也先不发（保证顺序，不让分片中间插进别的消息）。
   */
  private async pump(): Promise<void> {
    do {
      this.pumpAgain = false
      const queued = (await this.deps.store.listOutbox())
        .filter((item) => item.status === 'queued')
        .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))
      const blocked = new Set<string>()
      for (const item of queued) {
        if (this.stopped) return
        if (this.cancelled.has(item.id)) continue
        const binding = this.bindings.find((b) => b.id === item.bindingId)
        if (!binding) {
          await this.finish(item, { status: 'failed', error: '群绑定已不存在' })
          continue
        }
        const key = this.chatKey(binding)
        if (blocked.has(key)) continue
        const nowMs = Date.now()
        const retryAt = this.itemRetryAt.get(item.id) ?? 0
        const pausedUntil = this.chatPausedUntil.get(key) ?? 0
        if (retryAt > nowMs || pausedUntil > nowMs) {
          blocked.add(key)
          this.wakeAt(Math.max(retryAt, pausedUntil))
          continue
        }
        const outcome = await this.sendItem(item, binding)
        if (outcome !== 'done') blocked.add(key)
      }
    } while (this.pumpAgain && !this.stopped)
  }

  /** 每分钟 / 每小时上限：到了就返回需要等到的时间 */
  private quotaWait(key: string, limits: ChatAdapter['limits'], nowMs: number): number {
    const log = (this.sentLog.get(key) ?? []).filter((t) => nowMs - t < 3_600_000)
    this.sentLog.set(key, log)
    let until = 0
    if (limits.perHour && log.length >= limits.perHour) until = Math.max(until, log[log.length - limits.perHour]! + 3_600_000)
    const lastMinute = log.filter((t) => nowMs - t < 60_000)
    if (limits.perMinute && lastMinute.length >= limits.perMinute)
      until = Math.max(until, lastMinute[lastMinute.length - limits.perMinute]! + 60_000)
    return until > nowMs ? until : 0
  }

  private async sendItem(item: OutboxItem, binding: ChatBinding): Promise<'done' | 'skipped' | 'paused'> {
    if (binding.status === 'broken') return 'skipped'
    const adapter = this.adapters.get(binding.connectionId)
    if (!adapter || adapter.health().state !== 'connected') return 'skipped'
    const key = this.chatKey(binding)
    const chunks = splitForPlatform(item.text, adapter.limits.maxBytes)
    let sent = item.sentChunks
    const stillMine = () => !this.stopped && !this.cancelled.has(item.id) && this.adapters.get(binding.connectionId) === adapter
    for (let i = sent; i < chunks.length; i++) {
      const pace = (this.lastSentAt.get(key) ?? 0) + adapter.limits.minIntervalMs - Date.now()
      if (pace > 0) await new Promise((r) => setTimeout(r, pace).unref?.())
      const quota = this.quotaWait(key, adapter.limits, Date.now())
      if (quota) {
        this.chatPausedUntil.set(key, quota)
        this.wakeAt(quota)
        await this.finish(item, { sentChunks: sent })
        return 'paused'
      }
      if (!stillMine()) {
        if (!this.cancelled.has(item.id)) await this.finish(item, { sentChunks: sent })
        return 'paused'
      }
      const result = await adapter
        .send({ chatId: binding.chatId, text: chunks[i]!, idempotencyKey: `${item.id}:${i}`, replyRef: item.replyRef })
        .catch((e) => ({ ok: false as const, code: 'network' as const, message: (e as Error).message }))
      const sentAt = Date.now()
      this.lastSentAt.set(key, sentAt)
      if (result.ok) {
        sent = i + 1
        const list = this.sentLog.get(key)
        if (list) list.push(sentAt)
        else this.sentLog.set(key, [sentAt])
        continue
      }
      if (result.code === 'rate_limited') {
        const until = sentAt + (result.retryAfterMs ?? this.deps.retryDelayMs ?? 10_000)
        this.chatPausedUntil.set(key, until)
        this.wakeAt(until)
        await this.finish(item, { sentChunks: sent })
        return 'paused'
      }
      if (BINDING_BREAKING_ERRORS.has(result.code)) {
        await this.finish(item, { status: 'failed', sentChunks: sent, error: result.message })
        await this.patchBinding(binding.id, { status: 'broken', lastError: result.message })
        return 'paused'
      }
      const attempts = item.attempts + 1
      if (attempts >= MAX_SEND_ATTEMPTS) {
        this.itemRetryAt.delete(item.id)
        await this.finish(item, { status: 'failed', attempts, sentChunks: sent, error: result.message })
        return 'done'
      }
      const retryAt = sentAt + (this.deps.retryDelayMs ?? 30_000)
      this.itemRetryAt.set(item.id, retryAt)
      this.wakeAt(retryAt)
      await this.finish(item, { attempts, sentChunks: sent, error: result.message })
      return 'paused'
    }
    this.itemRetryAt.delete(item.id)
    await this.finish(item, { status: 'sent', sentChunks: sent, error: undefined })
    return 'done'
  }

  /** 只在最新状态仍是 queued 时写入：丢弃 / 解绑之后不会被发送结果写回 queued 或 sent */
  private async finish(item: OutboxItem, patch: Partial<OutboxItem>): Promise<void> {
    const latest = await this.deps.store.getOutbox(item.id)
    if (!latest || latest.status !== 'queued' || this.cancelled.has(item.id)) return
    const next = await this.deps.store.putOutbox({ ...latest, ...patch, updatedAt: this.now().toISOString() })
    this.deps.emit({ type: 'bridge:outbox', roomId: next.roomId, item: next })
  }
}
