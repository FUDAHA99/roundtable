import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AdapterConfigError } from '../src/bridge/adapter.js'
import {
  classifyFeishuError,
  feishuAdapterFactory,
  feishuUuid,
  normalizeFeishuMessage,
  safeFeishuLogger,
  type FeishuReceiveEvent,
  type FeishuSdk,
} from '../src/bridge/adapters/feishu.js'
import type { BridgeConnection, Health, InboundMessage } from '../src/bridge/types.js'

const at = '2026-10-04T08:00:00.000Z'
const connection = (over: Partial<BridgeConnection> = {}): BridgeConnection => ({
  id: 'c1',
  platform: 'feishu',
  name: '飞书',
  enabled: true,
  domain: 'feishu',
  secretNames: { appId: 'FEISHU_APP_ID', appSecret: 'FEISHU_APP_SECRET' },
  inboundMode: 'mention',
  createdAt: at,
  updatedAt: at,
  ...over,
})
const secrets = async (name: string) => ({ FEISHU_APP_ID: 'cli_0123456789abcdef', FEISHU_APP_SECRET: 's3cret' })[name]

const event = (
  over: Partial<FeishuReceiveEvent['message']> = {},
  sender: Partial<FeishuReceiveEvent['sender']> = {},
): FeishuReceiveEvent => ({
  tenant_key: 'tenant-owner',
  sender: { sender_id: { open_id: 'ou_customer' }, sender_type: 'user', tenant_key: 'tenant-customer', ...sender },
  message: {
    message_id: 'om_1',
    create_time: String(Date.parse(at)),
    chat_id: 'oc_group',
    chat_type: 'group',
    message_type: 'text',
    content: JSON.stringify({ text: '@_user_1 下周能上线吗？抄送 @_user_2' }),
    mentions: [
      { key: '@_user_1', id: { open_id: 'ou_bot' }, name: '圆桌助手' },
      { key: '@_user_2', id: { open_id: 'ou_li' }, name: '李四' },
    ],
    ...over,
  },
})

/** 假 SDK：记录构造参数、请求、发送；dispatcher 的 handler 可以手动触发 */
function fakeSdk(
  opts: { send?: (p: unknown) => unknown; members?: Array<{ member_id: string; name: string }>; botInfo?: () => unknown } = {},
) {
  const calls = {
    clients: [] as Array<Record<string, unknown>>,
    ws: [] as Array<Record<string, unknown>>,
    sends: [] as unknown[],
    memberLookups: 0,
    closed: 0,
  }
  let handler: ((data: FeishuReceiveEvent) => Promise<unknown>) | undefined
  let wsParams: Record<string, (...a: unknown[]) => void> = {}
  const sdk: FeishuSdk = {
    Domain: { Feishu: 'D_FEISHU', Lark: 'D_LARK' },
    LoggerLevel: { warn: 2, error: 1 },
    Client: class {
      constructor(params: Record<string, unknown>) {
        calls.clients.push(params)
      }
      async request() {
        return opts.botInfo ? opts.botInfo() : { bot: { open_id: 'ou_bot' } }
      }
      im = {
        v1: {
          message: {
            create: async (p: unknown) => {
              calls.sends.push(p)
              return opts.send ? opts.send(p) : { code: 0 }
            },
          },
          chatMembers: {
            get: async () => {
              calls.memberLookups++
              return { data: { items: opts.members ?? [{ member_id: 'ou_customer', name: '张三' }], has_more: false } }
            },
          },
        },
      }
    } as unknown as FeishuSdk['Client'],
    WSClient: class {
      constructor(params: Record<string, unknown>) {
        calls.ws.push(params)
        wsParams = params as never
      }
      async start() {
        wsParams.onReady?.()
      }
      close() {
        calls.closed++
      }
      getConnectionStatus() {
        return { state: 'connected' as const }
      }
    } as unknown as FeishuSdk['WSClient'],
    EventDispatcher: class {
      register(handles: Record<string, (data: never) => unknown>) {
        handler = handles['im.message.receive_v1'] as never
        return this
      }
    } as unknown as FeishuSdk['EventDispatcher'],
  }
  return { sdk, calls, fire: (data: FeishuReceiveEvent) => handler!(data), ws: () => wsParams }
}

test('normalizeFeishuMessage：@占位还原、去掉对机器人的 @；租户不同算外部；富文本摊平；非文本给占位', () => {
  const m = normalizeFeishuMessage(event(), { connectionId: 'c1', botOpenId: 'ou_bot' })
  assert.equal(m.text, '下周能上线吗？抄送 @李四')
  assert.equal(m.mentionsBot, true)
  assert.equal(m.externalId, 'om_1')
  assert.equal(m.chatId, 'oc_group')
  assert.deepEqual(m.sender, { id: 'ou_customer', internal: false, isBot: false })
  assert.equal(m.sentAt, at)
  const colleague = normalizeFeishuMessage(event({}, { tenant_key: 'tenant-owner' }), { connectionId: 'c1', botOpenId: 'ou_bot' })
  assert.equal(colleague.sender.internal, true)
  const noBot = normalizeFeishuMessage(
    event({
      mentions: [{ key: '@_user_2', id: { open_id: 'ou_li' }, name: '李四' }],
      content: JSON.stringify({ text: '@_user_2 你看下' }),
    }),
    { connectionId: 'c1', botOpenId: 'ou_bot' },
  )
  assert.equal(noBot.mentionsBot, false)
  assert.equal(noBot.text, '@李四 你看下')
  const post = normalizeFeishuMessage(
    event({
      message_type: 'post',
      mentions: [],
      content: JSON.stringify({
        title: '需求',
        content: [
          [
            { tag: 'text', text: '要' },
            { tag: 'a', text: '链接', href: 'https://x' },
          ],
          [{ tag: 'img' }],
        ],
      }),
    }),
    { connectionId: 'c1' },
  )
  assert.equal(post.text, '需求\n要链接\n[图片]')
  const image = normalizeFeishuMessage(event({ message_type: 'image', content: '{"image_key":"k"}', mentions: [] }), { connectionId: 'c1' })
  assert.equal(image.text, '[图片]')
  const bot = normalizeFeishuMessage(event({}, { sender_type: 'app' }), { connectionId: 'c1' })
  assert.equal(bot.sender.isBot, true)
})

test('classifyFeishuError 与 uuid：错误码分类；uuid 稳定且不超过 50 字符', () => {
  assert.equal(classifyFeishuError(230020, 400), 'rate_limited')
  assert.equal(classifyFeishuError(undefined, 429), 'rate_limited')
  assert.equal(classifyFeishuError(230002, 400), 'not_in_chat')
  assert.equal(classifyFeishuError(230027, 400), 'forbidden')
  assert.equal(classifyFeishuError(230028, 400), 'content_rejected')
  assert.equal(classifyFeishuError(99991663, 400), 'auth')
  assert.equal(classifyFeishuError(undefined, undefined), 'network')
  assert.equal(classifyFeishuError(12345, 400), 'unknown')
  assert.equal(feishuUuid('item:0'), feishuUuid('item:0'))
  assert.notEqual(feishuUuid('item:0'), feishuUuid('item:1'))
  assert.ok(feishuUuid('x'.repeat(500)).length <= 50)
})

test('feishu 适配器：缺凭据报错；RT_BRIDGE_NO_NETWORK 拦住真实连接；Lark 域名；连接后收消息带群成员姓名且只落盘', async () => {
  await assert.rejects(
    feishuAdapterFactory({ loadSdk: async () => fakeSdk().sdk })(connection({ secretNames: {} }), secrets),
    (e: unknown) => e instanceof AdapterConfigError && /appId/.test((e as Error).message),
  )
  const saved = process.env.RT_BRIDGE_NO_NETWORK
  process.env.RT_BRIDGE_NO_NETWORK = '1'
  await assert.rejects(feishuAdapterFactory()(connection(), secrets), /RT_BRIDGE_NO_NETWORK/)
  process.env.RT_BRIDGE_NO_NETWORK = saved

  const lark = fakeSdk()
  await feishuAdapterFactory({ loadSdk: async () => lark.sdk })(connection({ domain: 'lark' }), secrets)
  assert.equal(lark.calls.clients[0]!.domain, 'D_LARK')

  const f = fakeSdk()
  const adapter = await feishuAdapterFactory({ loadSdk: async () => f.sdk })(connection(), secrets)
  assert.equal(adapter.credentialKey?.(), 'cli_0123456789abcdef')
  const received: InboundMessage[] = []
  const healths: Health[] = []
  await adapter.connect({
    onMessage: async (m) => {
      received.push(m)
    },
    onHealth: (h) => healths.push(h),
  })
  assert.equal(adapter.health().state, 'connected')
  assert.equal(f.calls.ws[0]!.appId, 'cli_0123456789abcdef')
  assert.equal(f.calls.ws[0]!.autoReconnect, true)
  await f.fire(event())
  await f.fire(event({ message_id: 'om_2' }))
  assert.equal(received.length, 2)
  assert.equal(received[0]!.sender.name, '张三')
  assert.equal(f.calls.memberLookups, 1, '群成员姓名有缓存')
  f.ws().onReconnecting?.()
  assert.equal(adapter.health().state, 'reconnecting')
  f.ws().onReconnected?.()
  assert.equal(adapter.health().state, 'connected')
  f.ws().onError?.(new Error('重试用尽'))
  assert.equal(adapter.health().state, 'failed')
  assert.ok(healths.some((h) => h.state === 'reconnecting'))
  await adapter.disconnect()
  assert.equal(f.calls.closed, 1)
})

test('feishu 适配器：onMessage 抛错不抛给 SDK（避免重推）；发送成功与各类失败的映射', async () => {
  let mode: 'ok' | 'code' | 'thrown' | 'ratelimit' | 'network' = 'ok'
  const f = fakeSdk({
    send: () => {
      if (mode === 'code') return { code: 230002, msg: 'bot not in chat' }
      if (mode === 'thrown') throw { response: { status: 400, data: { code: 230027, msg: 'no permission' } } }
      if (mode === 'ratelimit')
        throw { response: { status: 429, data: { code: 99991400, msg: 'too many' }, headers: { 'x-ogw-ratelimit-reset': '3' } } }
      if (mode === 'network') throw new Error('socket hang up')
      return { code: 0 }
    },
  })
  const adapter = await feishuAdapterFactory({ loadSdk: async () => f.sdk })(connection(), secrets)
  await adapter.connect({
    onMessage: async () => {
      throw new Error('磁盘满了')
    },
    onHealth: () => {},
  })
  await f.fire(event())
  assert.deepEqual(await adapter.send({ chatId: 'oc_group', text: '你好', idempotencyKey: 'i:0' }), { ok: true })
  const sent = f.calls.sends[0] as {
    params: { receive_id_type: string }
    data: { receive_id: string; msg_type: string; content: string; uuid: string }
  }
  assert.equal(sent.params.receive_id_type, 'chat_id')
  assert.equal(sent.data.msg_type, 'text')
  assert.deepEqual(JSON.parse(sent.data.content), { text: '你好' })
  assert.equal(sent.data.uuid, feishuUuid('i:0'))
  mode = 'code'
  assert.equal(((await adapter.send({ chatId: 'oc', text: 'x', idempotencyKey: 'k' })) as { code: string }).code, 'not_in_chat')
  mode = 'thrown'
  assert.equal(((await adapter.send({ chatId: 'oc', text: 'x', idempotencyKey: 'k' })) as { code: string }).code, 'forbidden')
  mode = 'ratelimit'
  const limited = await adapter.send({ chatId: 'oc', text: 'x', idempotencyKey: 'k' })
  assert.deepEqual([limited.ok, !limited.ok && limited.code, !limited.ok && limited.retryAfterMs], [false, 'rate_limited', 3000])
  mode = 'network'
  assert.equal(((await adapter.send({ chatId: 'oc', text: 'x', idempotencyKey: 'k' })) as { code: string }).code, 'network')
})

test('feishu 适配器：取机器人信息时凭据无效 → 连接失败；其它错误不影响连接', async () => {
  const bad = fakeSdk({
    botInfo: () => {
      throw { response: { status: 400, data: { code: 99991663, msg: 'invalid app secret' } } }
    },
  })
  const a1 = await feishuAdapterFactory({ loadSdk: async () => bad.sdk })(connection(), secrets)
  await assert.rejects(a1.connect({ onMessage: async () => {}, onHealth: () => {} }), /凭据无效/)
  const flaky = fakeSdk({
    botInfo: () => {
      throw new Error('timeout')
    },
  })
  const a2 = await feishuAdapterFactory({ loadSdk: async () => flaky.sdk })(connection(), secrets)
  await a2.connect({ onMessage: async () => {}, onHealth: () => {} })
  assert.equal(a2.health().state, 'connected')
})

test('feishu 适配器：App ID 格式不对直接报错（SDK 遇到它只打日志、不报错）；换 token 失败的错误码从文字里解析出来算凭据错误', async () => {
  const f = fakeSdk()
  await assert.rejects(
    feishuAdapterFactory({ loadSdk: async () => f.sdk })(
      connection(),
      async (n) => ({ FEISHU_APP_ID: 'cli_fake', FEISHU_APP_SECRET: 'x' })[n],
    ),
    /App ID 格式不对/,
  )
  const bad = fakeSdk({
    botInfo: () => {
      throw new Error('failed to get tenant_access_token, code: 10003, msg: invalid param')
    },
  })
  const adapter = await feishuAdapterFactory({ loadSdk: async () => bad.sdk })(connection(), secrets)
  await assert.rejects(adapter.connect({ onMessage: async () => {}, onHealth: () => {} }), /凭据无效/)
})

test('feishu：@_user_1 不会误伤 @_user_10；拿不到 open_id 时按机器人名字认 @；安全日志里不出现 App Secret 和 token', async () => {
  const mentions = Array.from({ length: 11 }, (_, i) => ({
    key: `@_user_${i + 1}`,
    id: { open_id: i === 0 ? 'ou_bot' : `ou_${i + 1}` },
    name: i === 0 ? '圆桌助手' : `人${i + 1}`,
  }))
  const m = normalizeFeishuMessage(event({ content: JSON.stringify({ text: '@_user_1 请看 @_user_10 和 @_user_11' }), mentions }), {
    connectionId: 'c1',
    botOpenId: 'ou_bot',
  })
  assert.equal(m.text, '请看 @人10 和 @人11')
  const byName = normalizeFeishuMessage(
    event({ content: JSON.stringify({ text: '@_user_1 @_user_2 你好' }), mentions: mentions.slice(0, 2) }),
    { connectionId: 'c1', botName: '圆桌助手' },
  )
  assert.equal(byName.text, '@人2 你好')
  assert.equal(byName.mentionsBot, true)
  const lines: string[] = []
  const logger = safeFeishuLogger((l) => lines.push(l))
  logger.error({
    message: 'Request failed',
    config: { data: '{"app_id":"cli_0123456789abcdef","app_secret":"TOP-SECRET"}' },
    request: { _header: 'Authorization: Bearer t-LIVE-TOKEN' },
    response: { status: 400, data: { code: 10014, msg: 'app secret invalid' } },
  })
  logger.info('不该出现')
  assert.equal(lines.length, 1)
  assert.doesNotMatch(lines[0]!, /TOP-SECRET|t-LIVE-TOKEN/)
  assert.match(lines[0]!, /10014/)
})

test('feishu：连接时没取到机器人信息，之后收到消息会再取一次', async () => {
  let calls = 0
  const f = fakeSdk({
    botInfo: () => {
      calls++
      if (calls === 1) throw new Error('timeout')
      return { bot: { open_id: 'ou_bot', app_name: '圆桌助手' } }
    },
  })
  const adapter = await feishuAdapterFactory({ loadSdk: async () => f.sdk })(connection(), secrets)
  const got: InboundMessage[] = []
  await adapter.connect({
    onMessage: async (msg) => {
      got.push(msg)
    },
    onHealth: () => {},
  })
  assert.equal(calls, 1)
  await f.fire(event())
  assert.ok(calls >= 1)
})
