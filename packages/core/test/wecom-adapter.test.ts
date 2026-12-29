import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { setImmediate } from 'node:timers/promises'
import { AdapterConfigError } from '../src/bridge/adapter.js'
import type { AdapterSink, SendErrorCode } from '../src/bridge/adapter.js'
import { wecomAdapterFactory } from '../src/bridge/adapters/wecom.js'
import type { WecomSdk } from '../src/bridge/adapters/wecom.js'
import { BridgeConnectionSchema, InboundMessageSchema } from '../src/bridge/types.js'
import type { Health, InboundMessage } from '../src/bridge/types.js'

type Client = InstanceType<WecomSdk['WSClient']>
type ReplyFrame = Parameters<Client['reply']>[0]
type Markdown = Parameters<Client['sendMessage']>[1]
const at = '2026-10-04T08:00:00.000Z'
const DAY_MS = 24 * 60 * 60 * 1000
const connection = BridgeConnectionSchema.parse({
  id: 'w1',
  platform: 'wecom',
  name: '企微测试',
  createdAt: at,
  updatedAt: at,
  secretNames: { botId: 'WECOM_BOT_ID', botSecret: 'WECOM_BOT_SECRET' },
})
const resolveSecret = async (name: string) => ({ WECOM_BOT_ID: 'bot-1', WECOM_BOT_SECRET: 'secret-1' })[name]
const outbound = { chatId: 'group-1', text: '讨论结论', idempotencyKey: 'outbox:0' }

class FakeClient extends EventEmitter {
  connectCount = 0
  disconnectCount = 0
  replies: Array<{ frame: ReplyFrame; body: Markdown }> = []
  sends: Array<{ chatId: string; body: Markdown }> = []
  result: { errcode?: number; errmsg?: string } = { errcode: 0, errmsg: 'ok' }
  failure?: unknown
  connectFailure?: Error

  constructor(readonly options: ConstructorParameters<WecomSdk['WSClient']>[0]) {
    super()
  }
  connect() {
    this.connectCount++
    if (this.connectFailure) throw this.connectFailure
    return this
  }
  disconnect() {
    this.disconnectCount++
    this.emit('disconnected', 'manual close')
  }
  async reply(frame: ReplyFrame, body: Markdown) {
    this.replies.push({ frame, body })
    if (this.failure !== undefined) throw this.failure
    return this.result
  }
  async sendMessage(chatId: string, body: Markdown) {
    this.sends.push({ chatId, body })
    if (this.failure !== undefined) throw this.failure
    return this.result
  }
  // 测试直接取得处理函数的 Promise；真实 EventEmitter 不会等待它，也没有入站 ack。
  async receive(event: string, frame: unknown) {
    await Promise.all(this.listeners(event).map((listener) => listener(frame)))
  }
}

function frame(over: Record<string, unknown> = {}) {
  return {
    cmd: 'aibot_msg_callback',
    headers: { req_id: 'req-1' },
    body: {
      msgid: 'msg-1',
      aibotid: 'bot-1',
      chatid: 'group-1',
      chattype: 'group',
      from: { userid: 'user-1' },
      msgtype: 'text',
      text: { content: '@圆桌 你好 @同事' },
      ...over,
    },
  }
}

async function setup(onMessage?: AdapterSink['onMessage']) {
  const created: FakeClient[] = []
  const clock = { time: Date.parse(at) }
  const received: InboundMessage[] = []
  const health: Health[] = []
  const sink: AdapterSink = {
    onMessage:
      onMessage ??
      (async (message) => {
        received.push(message)
      }),
    onHealth: (h) => {
      health.push(h)
    },
  }
  const loadSdk = async (): Promise<WecomSdk> => ({
    WSClient: class extends FakeClient {
      constructor(options: ConstructorParameters<WecomSdk['WSClient']>[0]) {
        super(options)
        created.push(this)
      }
    },
  })
  const adapter = await wecomAdapterFactory({ loadSdk, now: () => new Date(clock.time) })(connection, resolveSecret)
  return { client: created[0]!, clock, received, health, sink, adapter }
}

test('缺失凭据先报 AdapterConfigError，包含逻辑键和密钥名，不加载 SDK', async () => {
  let loaded = false
  const factory = wecomAdapterFactory({
    loadSdk: async () => {
      loaded = true
      return { WSClient: FakeClient }
    },
  })
  await assert.rejects(
    factory(connection, async () => undefined),
    (error: unknown) => {
      assert.ok(error instanceof AdapterConfigError)
      for (const key of ['botId', 'botSecret', 'WECOM_BOT_ID', 'WECOM_BOT_SECRET']) assert.ok(error.message.includes(key))
      return true
    },
  )
  await assert.rejects(factory({ ...connection, secretNames: {} }, resolveSecret), /botId.*botSecret/)
  assert.equal(loaded, false)
})

test('连接参数、凭据标识、限额，以及认证后才 connected、重连恢复、主动停止', async () => {
  const { adapter, client, sink, health, clock } = await setup()
  assert.equal(adapter.health().state, 'stopped')
  assert.equal(adapter.credentialKey?.(), 'bot-1')
  assert.equal(adapter.listMembers, undefined)
  assert.deepEqual(adapter.limits, { maxBytes: 16000, minIntervalMs: 3000, perMinute: 20, perHour: 600 })
  const { logger, ...options } = client.options as { logger?: { debug(m: string): void; error(m: string): void } } & Record<string, unknown>
  assert.deepEqual(options, { botId: 'bot-1', secret: 'secret-1', maxReconnectAttempts: -1 })
  // SDK 的 debug 日志会带客户消息原文：必须被丢掉
  assert.equal(typeof logger?.debug, 'function')
  assert.doesNotThrow(() => logger!.debug('[server -> plugin] body={"text":"客户原文"}'))
  await adapter.connect(sink)
  client.emit('connected')
  assert.equal(adapter.health().state, 'connecting')
  clock.time += 1000
  client.emit('authenticated')
  assert.equal(adapter.health().state, 'connected')
  assert.equal(adapter.health().since, new Date(clock.time).toISOString())
  client.emit('disconnected', 'socket closed')
  assert.equal(adapter.health().state, 'failed')
  client.emit('reconnecting', 1)
  client.emit('connected')
  assert.equal(adapter.health().state, 'reconnecting')
  client.emit('authenticated')
  assert.equal(adapter.health().state, 'connected')
  client.emit('error', new Error('network unreachable'))
  assert.equal(adapter.health().state, 'failed')
  await adapter.disconnect()
  const count = health.length
  client.emit('authenticated')
  client.emit('reconnecting', 1)
  client.emit('error', new Error('late error'))
  assert.equal(adapter.health().state, 'stopped')
  assert.equal(health.length, count)
  await adapter.connect(sink)
  client.emit('authenticated')
  assert.equal(adapter.health().state, 'connected')
  assert.equal(client.connectCount, 2)
  assert.equal(client.listenerCount('message.text'), 1)
})

test('认证失败保留 auth_failed，直到认证恢复；识别 SDK 的重试耗尽错误', async () => {
  const { adapter, client, sink } = await setup()
  await adapter.connect(sink)
  client.emit('error', new Error('Authentication failed: invalid secret (code: 40001)'))
  for (const event of ['disconnected', 'reconnecting', 'connected']) client.emit(event, 'retry')
  assert.equal(adapter.health().state, 'auth_failed')
  assert.match(adapter.health().detail!, /invalid secret/)
  client.emit('authenticated')
  assert.equal(adapter.health().state, 'connected')
  client.emit('error', Object.assign(new Error('Max auth failure attempts exceeded (5)'), { code: 'WS_AUTH_FAILURE_EXHAUSTED' }))
  assert.equal(adapter.health().state, 'auth_failed')
})

test('被顶替之后保持 kicked，不重连、不接收入站、不再上报 connected', async () => {
  const { adapter, client, sink, health, received } = await setup()
  await adapter.connect(sink)
  client.emit('authenticated')
  client.emit('event.disconnected_event', { headers: { req_id: 'kick' }, body: { event: { eventtype: 'disconnected_event' } } })
  assert.equal(adapter.health().state, 'kicked')
  assert.equal(adapter.health().detail, '已被另一处连接顶替（同一个机器人只能有一个长连接）')
  const count = health.length
  // SDK 自行停止；模拟它随后通知断开，以及迟到的生命周期事件。
  client.emit('disconnected', 'New connection established, server disconnected this connection')
  client.emit('reconnecting', 1)
  client.emit('connected')
  client.emit('authenticated')
  client.emit('error', new Error('late error'))
  await adapter.connect(sink)
  await client.receive('message.text', frame())
  assert.equal(adapter.health().state, 'kicked')
  assert.equal(health.length, count)
  assert.equal(client.connectCount, 1)
  assert.equal(received.length, 0)
  assert.equal((await adapter.send(outbound)).ok, false)
  assert.equal(client.sends.length, 0)
})

test('群聊 text：msgid、chatid、内部成员、开头 @、原始回调帧和收到时间', async () => {
  const { adapter, client, sink, received } = await setup()
  await adapter.connect(sink)
  const callback = frame({ create_time: Date.parse(at) / 1000 - 10 })
  await client.receive('message.text', callback)
  assert.deepEqual(InboundMessageSchema.parse(received[0]), {
    platform: 'wecom',
    connectionId: 'w1',
    externalId: 'msg-1',
    chatId: 'group-1',
    chatType: 'group',
    sender: { id: 'user-1', internal: true, isBot: false },
    text: '你好 @同事',
    mentionsBot: true,
    sentAt: '2026-10-04T07:59:50.000Z',
    replyRef: { frame: callback, receivedAt: at },
  })
  assert.equal(adapter.health().lastEventAt, at)
  await client.receive('message.text', frame({ text: { content: '保留正文 @同事' } }))
  assert.equal(received[1].text, '保留正文 @同事')
  await client.receive('message.text', frame({ text: { content: '@圆桌\u2005你好' } }))
  assert.equal(received[2].text, '你好', '也识别提及后面的 Unicode 空白')
  for (const content of ['@贾维斯绑定 601442', '@贾维斯，绑定绑定 601442', '@贾维斯：绑定 601442', '@贾维斯 绑定 601442']) {
    await client.receive('message.text', frame({ text: { content } }))
    assert.equal(received.at(-1)!.text, '绑定 601442', `@机器人 和绑定指令连写也能认：${content}`)
  }
  await client.receive('message.text', frame({ text: { content: '@贾维斯 @张三已绑定 123456' } }))
  assert.equal(received.at(-1)!.text, '@张三已绑定 123456', '只有开头的 @机器人 能和关键词连写，别人的 @ 不拆')
})

test('mixed 按原顺序拼文字和图片；单聊忽略 chatid，使用 userid；媒体占位', async () => {
  const { adapter, client, sink, received } = await setup()
  await adapter.connect(sink)
  await client.receive(
    'message.mixed',
    frame({
      msgtype: 'mixed',
      mixed: {
        msg_item: [
          { msgtype: 'text', text: { content: '@未知机器人 看这张' } },
          { msgtype: 'image', image: { url: 'https://unused.invalid/image' } },
          { msgtype: 'text', text: { content: '请确认' } },
        ],
      },
    }),
  )
  assert.equal(received[0].text, '看这张[图片]请确认')
  await client.receive('message.text', frame({ chattype: 'single', text: { content: '单聊内容' } }))
  assert.equal(received[1].chatId, 'user-1')
  assert.equal(received[1].chatType, 'p2p')
  assert.equal(received[1].mentionsBot, true)
  assert.equal(received[1].sentAt, at)
  for (const [msgtype, expected] of Object.entries({ image: '[图片]', voice: '[语音]', file: '[文件]', video: '[视频]' })) {
    await client.receive(`message.${msgtype}`, frame({ chattype: 'single', chatid: undefined, msgtype }))
    assert.equal(received.at(-1)!.text, expected)
    assert.equal(received.at(-1)!.chatId, 'user-1')
  }
})

test('等待 onMessage 完成才更新处理时间；处理异常被记录，EventEmitter 不出现未处理拒绝', async (t) => {
  let release!: () => void
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  let fail = false
  const { adapter, client, sink } = await setup(async () => {
    if (fail) throw new Error('落盘失败')
    await pending
  })
  const log = t.mock.method(console, 'warn', () => {})
  await adapter.connect(sink)
  let done = false
  const processing = client.receive('message.text', frame()).then(() => {
    done = true
  })
  await setImmediate()
  assert.equal(done, false)
  assert.equal(adapter.health().lastEventAt, undefined)
  assert.equal(client.replies.length + client.sends.length, 0, '不把业务回复冒充入站 ack')
  release()
  await processing
  assert.equal(adapter.health().lastEventAt, at)
  fail = true
  client.emit('message.text', frame())
  await setImmediate()
  assert.equal(log.mock.calls.length, 1)
  assert.match(String(log.mock.calls[0].arguments[0]), /落盘失败/)
  fail = false
  await client.receive('message.text', frame())
  assert.equal(log.mock.calls.length, 1)
})

test('24 小时内 reply，恰好到期及之后 sendMessage；replyRef 支持落盘往返', async () => {
  const { adapter, client, sink, clock, received } = await setup()
  await adapter.connect(sink)
  await client.receive('message.text', frame())
  const replyRef = JSON.parse(JSON.stringify(received[0].replyRef))
  clock.time += DAY_MS - 1
  assert.deepEqual(await adapter.send({ ...outbound, replyRef }), { ok: true })
  assert.deepEqual(client.replies[0].frame, frame())
  assert.equal(client.sends.length, 0)
  clock.time++
  assert.deepEqual(await adapter.send({ ...outbound, replyRef }), { ok: true })
  clock.time++
  await adapter.send({ ...outbound, replyRef })
  await adapter.send(outbound)
  assert.equal(client.replies.length, 1)
  assert.equal(client.sends.length, 3)
  assert.deepEqual(client.sends[0], { chatId: 'group-1', body: { msgtype: 'markdown', markdown: { content: '讨论结论' } } })
})

test('无效、缺失或未来的 replyRef 回退主动发送；文本按 markdown 原样发出，不加反斜杠转义', async () => {
  const { adapter, client, sink } = await setup()
  await adapter.connect(sink)
  for (const replyRef of [
    null,
    {},
    { frame: frame(), receivedAt: 'bad' },
    { frame: {}, receivedAt: at },
    { frame: frame(), receivedAt: '2099-01-01' },
  ]) {
    await adapter.send({ ...outbound, replyRef })
  }
  assert.equal(client.sends.length, 5)
  assert.equal(client.replies.length, 0)
  const text = '# 标题\n* 条目\n  > 引用\n1. 项目\n- 条目\n```code\n正文 a*b # 号\n\\# 已转义'
  await adapter.send({ ...outbound, text })
  assert.equal(client.sends.at(-1)!.body.markdown.content, text)
})

test('发送错误：resolve 与 reject 回执都保留原码，频控、不在群、权限、长度、认证和未知', async () => {
  const { adapter, client, sink } = await setup()
  await adapter.connect(sink)
  const cases: Array<[number, string, SendErrorCode]> = [
    [45009, 'api freq out of limit', 'rate_limited'],
    [40050, 'chatid not found', 'not_in_chat'],
    [48002, 'no permission', 'forbidden'],
    [45002, 'content too long', 'too_long'],
    [40014, 'invalid token', 'auth'],
    [999999, 'unrecognized failure', 'unknown'],
    // 未确认机器人专属编号，不编造码表；只测试错误说明明确时的分类。
    [-12345, 'bot is not in the group', 'not_in_chat'],
    [-12345, 'user has not sent a message to bot', 'not_in_chat'],
    [-12345, 'out of visibility scope', 'forbidden'],
    [-12345, 'network timeout', 'network'],
  ]
  for (const [errcode, errmsg, code] of cases) {
    for (const rejected of [false, true]) {
      client.result = { errcode, errmsg }
      client.failure = rejected ? { headers: { req_id: 'send-1' }, errcode, errmsg } : undefined
      assert.deepEqual(await adapter.send(outbound), {
        ok: false,
        code,
        message: errmsg,
        platformCode: errcode,
        ...(code === 'rate_limited' ? { retryAfterMs: 60000 } : {}),
      })
    }
  }
})

test('reply 失败同样映射；网络异常和超时为 network，未知异常保守处理', async () => {
  const { adapter, client, sink, received } = await setup()
  await adapter.connect(sink)
  await client.receive('message.text', frame())
  for (const failure of [
    new Error('Reply ack timeout (5000ms) for reqId: req-1'),
    new Error('WebSocket not connected, unable to send data'),
    Object.assign(new Error('broken pipe'), { code: 'ECONNRESET' }),
  ]) {
    client.failure = failure
    assert.deepEqual(await adapter.send({ ...outbound, replyRef: received[0].replyRef }), {
      ok: false,
      code: 'network',
      message: failure.message,
    })
  }
  client.failure = { errcode: 45009, errmsg: 'api freq out of limit' }
  const result = await adapter.send({ ...outbound, replyRef: received[0].replyRef })
  assert.equal(result.ok ? 'ok' : result.code, 'rate_limited')
  client.failure = new Error('unexpected internal failure')
  assert.deepEqual(await adapter.send(outbound), { ok: false, code: 'unknown', message: 'unexpected internal failure' })
  client.failure = undefined
  client.result = {}
  assert.equal((await adapter.send(outbound)).ok, false, '缺失成功码不能误报发送成功')
})

test('同步连接异常更新 health 并清理连接', async () => {
  const { adapter, client, sink } = await setup()
  client.connectFailure = new Error('connection failed')
  await assert.rejects(adapter.connect(sink), /connection failed/)
  assert.equal(adapter.health().state, 'failed')
  assert.equal(client.disconnectCount, 1)
})

test('RT_BRIDGE_NO_NETWORK 阻止默认 SDK，显式注入假 SDK 仍可工作', async () => {
  const before = process.env.RT_BRIDGE_NO_NETWORK
  process.env.RT_BRIDGE_NO_NETWORK = '1'
  try {
    await assert.rejects(wecomAdapterFactory()(connection, resolveSecret), /RT_BRIDGE_NO_NETWORK/)
    const { adapter, client, sink } = await setup()
    await adapter.connect(sink)
    assert.equal(client.connectCount, 1)
  } finally {
    if (before === undefined) delete process.env.RT_BRIDGE_NO_NETWORK
    else process.env.RT_BRIDGE_NO_NETWORK = before
  }
})
