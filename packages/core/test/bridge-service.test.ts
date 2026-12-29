import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EngineEmitter } from '../src/engine/events.js'
import { RoomEngine, type PromptBuilders } from '../src/engine/room-engine.js'
import type { Message, Room, Turn } from '../src/engine/types.js'
import type { LlmClient } from '../src/llm.js'
import { DataDir } from '../src/store/data-dir.js'
import { fakeAdapterFactory } from '../src/bridge/adapters/fake.js'
import type { SendResult } from '../src/bridge/adapter.js'
import { splitForPlatform, guestDisplayName, parseBindCommand, unboundChatHint, utf8Bytes } from '../src/bridge/outbound.js'
import { BridgeService, type BridgeEngine, type BridgeEvent } from '../src/bridge/service.js'
import { BridgeStore } from '../src/bridge/store.js'
import type { ChatBinding } from '../src/bridge/types.js'

const at = '2026-10-04T08:00:00.000Z'

const stubLlm: LlmClient = {
  async chatJson() {
    throw new Error('no')
  },
  async chatText() {
    throw new Error('no')
  },
  async chatStream() {
    throw new Error('no')
  },
  async ping() {},
}
const prompts: PromptBuilders = { persona: () => '', convergence: () => '', history: () => '' }

const waitFor = async (pred: () => boolean | Promise<boolean>, ms = 5000) => {
  const start = Date.now()
  while (!(await pred())) {
    if (Date.now() - start > ms) throw new Error('waitFor 超时')
    await new Promise((r) => setTimeout(r, 10))
  }
}

async function setup(
  opts: {
    plan?: (m: unknown, i: number) => SendResult | Promise<SendResult>
    maxBytes?: number
    clock?: { t: number }
    startTurn?: (roomId: string) => Promise<{ ok: true } | { ok: false; reason: string }>
    chatText?: (s: string, u: string) => Promise<string>
    dir?: string
    credentialKey?: string
    wrapStore?: (store: BridgeStore) => BridgeStore
    factoryDelayMs?: number
    retryDelayMs?: number
    getTurn?: (roomId: string, turnId: string) => Promise<Turn | undefined>
  } = {},
) {
  const root = opts.dir ?? (await mkdtemp(join(tmpdir(), 'rt-bridge-')))
  const data = new DataDir(join(root, 'company'), { warn: () => {} })
  await data.init()
  const room: Room = {
    id: 'r1',
    title: '客户需求会',
    topic: '',
    personaIds: [],
    mode: 'round_robin',
    budget: { maxSteps: 24, maxStepsPerPersona: 6, rounds: 1, contextChars: 24_000 },
    status: 'idle',
    createdAt: at,
    updatedAt: at,
  }
  if (!(await data.getRoom('r1'))) await data.saveRoom(room)
  const engine = new RoomEngine({ data, llm: stubLlm, prompts, retryDelayMs: 0 })
  const emitter = new EngineEmitter()
  const bridgeEngine: BridgeEngine = {
    ingestGuest: (roomId, input) => engine.ingestGuest(roomId, input),
    interject: (roomId, text) => engine.interject(roomId, text),
    isRunning: (roomId) => engine.isRunning(roomId),
    on: (type, handler) => emitter.on(type, handler),
  }
  // 真实的 RoomEngine 必须能直接当 BridgeEngine 用（服务端就是这么接的）
  const asBridge: BridgeEngine = engine
  void asBridge
  const clock = opts.clock ?? { t: Date.parse(at) }
  const factory = fakeAdapterFactory({
    limits: { maxBytes: opts.maxBytes ?? 4000, minIntervalMs: 0 },
    plan: opts.plan as never,
    credentialKey: () => opts.credentialKey,
  })
  const events: BridgeEvent[] = []
  const rawStore = new BridgeStore(join(root, 'bridge'), { now: () => new Date(clock.t) })
  const store = opts.wrapStore ? opts.wrapStore(rawStore) : rawStore
  let n = 0
  const service = new BridgeService({
    store,
    engine: bridgeEngine,
    getRoom: (id) => data.getRoom(id),
    readTurnMessages: (roomId, turnId) => data.readTurnMessages(roomId, turnId),
    adapters: {
      fake: opts.factoryDelayMs
        ? async (c, r) => {
            await new Promise((res) => setTimeout(res, opts.factoryDelayMs))
            return factory(c, r)
          }
        : factory,
    },
    getTurn: opts.getTurn,
    resolveSecret: async () => undefined,
    chatText: opts.chatText,
    startTurn: opts.startTurn,
    emit: (e) => events.push(e),
    now: () => new Date(clock.t),
    newId: () => `id${++n}`,
    retryDelayMs: opts.retryDelayMs ?? 20,
    liveWindowMs: 60_000,
  })
  await service.start()
  return { root, data, engine, emitter, service, factory, events, clock, store }
}

async function connectAndBind(ctx: Awaited<ReturnType<typeof setup>>, chatId = 'chat-1'): Promise<ChatBinding> {
  const connection = await ctx.service.createConnection({ platform: 'fake', name: '测试群', enabled: true })
  await ctx.service.connect(connection.id)
  const { code } = await ctx.service.createBindCode('r1', connection.id)
  await ctx.factory.instances
    .get(connection.id)!
    .inject({ chatId, text: `绑定 ${code}`, sender: { id: 'staff', name: '主人', isBot: false, internal: true } })
  await waitFor(() => !!ctx.service.bindingForRoom('r1'))
  await waitFor(() => ctx.factory.instances.get(connection.id)!.sent.length >= 1)
  return ctx.service.bindingForRoom('r1')!
}

const fake = (ctx: Awaited<ReturnType<typeof setup>>) => [...ctx.factory.instances.values()][0]!
/** 等外发队列里排队的都发完（例如改外发方式后自动发的设置说明） */
const settle = (ctx: Awaited<ReturnType<typeof setup>>) =>
  waitFor(async () => (await ctx.store.listOutbox()).every((i) => i.status !== 'queued'))

test('outbound 纯函数：按字节分片不切断汉字和 emoji、带编号；绑定指令解析；客人显示名的别名、名字与稳定字母', () => {
  const text = `${'好'.repeat(30)}\n\n${'😀'.repeat(20)}\n\n${'a'.repeat(50)}`
  const parts = splitForPlatform(text, 60)
  assert.ok(parts.length > 1)
  for (const p of parts) assert.ok(utf8Bytes(p) <= 60, `分片超长：${utf8Bytes(p)}`)
  assert.equal(
    parts
      .map((p) => p.replace(/\n（\d+\/\d+）$/, ''))
      .join('')
      .replace(/\n/g, ''),
    text.replace(/\n/g, ''),
  )
  assert.match(parts[0]!, /（1\/\d+）$/)
  assert.deepEqual(splitForPlatform('短消息', 60), ['短消息'])
  assert.equal(parseBindCommand(' 绑定 123456 '), '123456')
  assert.equal(parseBindCommand('bind:654321'), '654321')
  assert.equal(parseBindCommand('绑定 12345'), undefined)
  const binding = { aliases: { u1: '王总' }, letters: {} } as unknown as ChatBinding
  assert.deepEqual(guestDisplayName(binding, { id: 'u1', isBot: false }), { name: '客户·王总' })
  assert.deepEqual(guestDisplayName(binding, { id: 'u2', name: '李四', internal: true, isBot: false }), { name: '同事·李四' })
  const first = guestDisplayName(binding, { id: 'u3', isBot: false })
  assert.deepEqual(first, { name: '客户A', letters: { u3: 'A' } })
  const second = guestDisplayName({ ...binding, letters: first.letters! }, { id: 'u4', isBot: false })
  assert.equal(second.name, '客户B')
})

test('绑定码：群里 @机器人 发「绑定 码」建立绑定并发说明；码只能用一次；过期无效；没绑定的群发言不进房间、只提示怎么绑定', async () => {
  const ctx = await setup()
  const binding = await connectAndBind(ctx)
  assert.equal(binding.chatId, 'chat-1')
  assert.equal(binding.forward, 'digest')
  assert.equal(binding.approval, 'required')
  const adapter = fake(ctx)
  assert.match(adapter.sent[0]!.text, /已接入「客户需求会」的讨论/)
  assert.match(adapter.sent[0]!.text, /模型服务商/)

  await adapter.inject({ chatId: 'chat-2', text: '我是别的群' })
  await adapter.inject({ chatId: 'chat-2', text: '绑定 000000' })
  await waitFor(() => adapter.sent.length >= 3)
  assert.equal(adapter.sent[1]!.text, unboundChatHint('group'))
  assert.match(adapter.sent[2]!.text, /绑定码无效或已过期/)
  assert.equal((await ctx.data.readMessages('r1')).filter((m) => m.senderType === 'guest').length, 0, '没绑定的群不进房间')

  await assert.rejects(ctx.service.createBindCode('r1', binding.connectionId), /已经绑定/)
  await ctx.service.unbind('r1')
  const { code } = await ctx.service.createBindCode('r1', binding.connectionId)
  ctx.clock.t += 11 * 60 * 1000
  await adapter.inject({ chatId: 'chat-3', text: `绑定 ${code}` })
  await waitFor(() => adapter.sent.length >= 4)
  assert.match(adapter.sent[3]!.text, /过期/)
  assert.equal(ctx.service.bindingForRoom('r1'), undefined)
  await ctx.service.stop()
})

test('客人发言：空闲时记为待处理留言并回执；10 分钟内不重复回执；同一平台消息只进一次；只收 @机器人；主人本人记为「你」', async () => {
  const ctx = await setup()
  const binding = await connectAndBind(ctx)
  const adapter = fake(ctx)
  await ctx.service.updateBinding('r1', { ownerUserIds: ['boss'], aliases: { 'customer-1': '王总' } })
  await adapter.inject({ externalId: 'e1', text: '下周能上线吗', sender: { id: 'customer-1', isBot: false } })
  await adapter.inject({ externalId: 'e1', text: '下周能上线吗', sender: { id: 'customer-1', isBot: false } })
  await adapter.inject({ externalId: 'e2', text: '没 @ 机器人的闲聊', mentionsBot: false })
  await adapter.inject({ externalId: 'e3', text: '我补充一下预算', sender: { id: 'boss', name: '主人', isBot: false, internal: true } })
  await adapter.inject({ externalId: 'e4', text: '还有一个问题', sender: { id: 'customer-2', isBot: false } })
  await waitFor(async () => (await ctx.data.readMessages('r1')).length >= 3)
  const msgs = await ctx.data.readMessages('r1')
  assert.deepEqual(
    msgs.map((m) => `${m.senderType}|${m.senderName}|${m.content}`),
    ['guest|客户·王总|下周能上线吗', 'user|你|我补充一下预算', 'guest|客户A|还有一个问题'],
  )
  assert.equal(msgs[0]!.turnId, undefined)
  assert.equal(msgs[0]!.origin?.externalId, 'e1')
  assert.equal(msgs[0]!.origin?.bindingId, binding.id)
  await waitFor(() => adapter.sent.length >= 2)
  await new Promise((r) => setTimeout(r, 50))
  const acks = adapter.sent.filter((m) => m.text.startsWith('收到'))
  assert.equal(acks.length, 1, '10 分钟内只回执一次')
  assert.match(acks[0]!.text, /稍后讨论/)
  assert.ok(ctx.events.some((e) => e.type === 'bridge:inbound' && e.state === 'queued'))
  assert.ok(ctx.events.some((e) => e.type === 'bridge:inbound' && e.state === 'owner'))
  assert.deepEqual(ctx.service.bindingForRoom('r1')!.letters, { 'customer-2': 'A' })
  await ctx.service.stop()
})

test('重启：已确认但没处理完的入站消息从游标接着处理，处理过的不重复', async () => {
  const ctx = await setup()
  await connectAndBind(ctx)
  const adapter = fake(ctx)
  await adapter.inject({ externalId: 'x1', text: '第一条' })
  await waitFor(async () => (await ctx.data.readMessages('r1')).length === 1)
  await ctx.service.stop()
  await ctx.store.acceptInbound({
    platform: 'fake',
    connectionId: [...ctx.factory.instances.keys()][0]!,
    externalId: 'x2',
    chatId: 'chat-1',
    chatType: 'group',
    sender: { id: 'c', isBot: false },
    text: '停机时落盘的',
    mentionsBot: true,
    sentAt: at,
  })
  assert.equal(
    await ctx.store.acceptInbound({
      platform: 'fake',
      connectionId: [...ctx.factory.instances.keys()][0]!,
      externalId: 'x1',
      chatId: 'chat-1',
      chatType: 'group',
      sender: { id: 'c', isBot: false },
      text: '重复',
      mentionsBot: true,
      sentAt: at,
    }),
    false,
  )
  const again = await setup({ dir: ctx.root })
  await waitFor(async () => (await again.data.readMessages('r1')).length === 2)
  assert.deepEqual(
    (await again.data.readMessages('r1')).map((m) => m.content),
    ['第一条', '停机时落盘的'],
  )
  await again.service.stop()
})

test('空闲自动开会：每天最多 autoStartPerDay 轮；开不成（没配模型）就排队', async () => {
  const started: string[] = []
  let ok = true
  const ctx = await setup({
    startTurn: async (roomId) => {
      started.push(roomId)
      return ok ? { ok: true } : { ok: false, reason: '没配模型' }
    },
  })
  await connectAndBind(ctx)
  await ctx.service.updateBinding('r1', { idle: 'auto_start', autoStartPerDay: 1 })
  const adapter = fake(ctx)
  await adapter.inject({ externalId: 'a1', text: '开个会吧' })
  await waitFor(() => started.length === 1)
  await adapter.inject({ externalId: 'a2', text: '再开一个' })
  await waitFor(() => ctx.events.filter((e) => e.type === 'bridge:inbound').length === 2)
  assert.equal(started.length, 1, '超过每日上限不再自动开')
  assert.deepEqual(
    ctx.events.filter((e) => e.type === 'bridge:inbound').map((e) => (e as { state: string }).state),
    ['started', 'queued'],
  )
  ctx.clock.t += 24 * 60 * 60 * 1000
  ok = false
  await adapter.inject({ externalId: 'a3', text: '第二天' })
  await waitFor(() => started.length === 2)
  await waitFor(() => ctx.events.filter((e) => e.type === 'bridge:inbound').length === 3)
  assert.equal((ctx.events.filter((e) => e.type === 'bridge:inbound').at(-1) as { state: string }).state, 'queued')
  await ctx.service.stop()
})

test('对外摘要：提取后生成待确认外发项，主人编辑后发出；丢弃的不发；模型失败用兜底文案', async () => {
  let fail = false
  const ctx = await setup({
    chatText: async (_s, user) => {
      if (fail) throw new Error('boom')
      return `我们的结论：${user.includes('下周能上线吗') ? '已看到客户问题' : ''}`
    },
  })
  const binding = await connectAndBind(ctx)
  const adapter = fake(ctx)
  await ctx.data.appendMessage('r1', { roomId: 'r1', turnId: 't1', senderType: 'guest', senderName: '客户·王总', content: '下周能上线吗' })
  const item = (await ctx.service.onExtracted('r1', {
    turnId: 't1',
    summary: '讨论了上线',
    decisions: ['下下周上线'],
    open_questions: [],
  }))!
  assert.equal(item.status, 'pending_approval')
  assert.equal(item.kind, 'summary')
  assert.match(item.text, /已看到客户问题/)
  const before = adapter.sent.length
  await ctx.service.approve(item.id, '  我们下下周上线。  ')
  await waitFor(() => adapter.sent.length === before + 1)
  assert.equal(adapter.sent.at(-1)!.text, '我们下下周上线。')
  await waitFor(async () => (await ctx.store.getOutbox(item.id))?.status === 'sent')
  await assert.rejects(ctx.service.approve(item.id), /不在待确认/)

  fail = true
  const fallback = (await ctx.service.onExtracted('r1', { turnId: 't2', summary: '', decisions: [], open_questions: [] }))!
  assert.match(fallback.text, /负责人整理后会回复/)
  await ctx.service.discard(fallback.id)
  await new Promise((r) => setTimeout(r, 50))
  assert.equal(adapter.sent.length, before + 1, '丢弃的不发')

  await ctx.service.updateBinding('r1', { approval: 'auto' })
  const auto = (await ctx.service.onExtracted('r1', { turnId: 't3', summary: '', decisions: [], open_questions: [] }))!
  assert.equal(auto.status, 'queued')
  await waitFor(() => adapter.sent.length === before + 2)
  assert.equal(binding.id, auto.bindingId)
  await ctx.service.stop()
})

test('发送：长消息按平台上限分片；限流后按 retryAfter 重试且不重发已发出的分片；绑定失效类错误把绑定标坏，恢复后继续', async () => {
  let calls = 0
  let mode: 'flaky' | 'ok' | 'kicked' = 'flaky'
  const ctx = await setup({
    maxBytes: 80,
    plan: () => {
      calls++
      if (mode === 'flaky' && calls === 3) return { ok: false, code: 'rate_limited', message: '429', retryAfterMs: 20 }
      if (mode === 'kicked') return { ok: false, code: 'not_in_chat', message: '机器人不在群里' }
      return { ok: true }
    },
  })
  await connectAndBind(ctx)
  const adapter = fake(ctx)
  await ctx.service.updateBinding('r1', { approval: 'auto' })
  const item = (await ctx.service.onExtracted('r1', { turnId: 't1', summary: '', decisions: [], open_questions: [] }))!
  void item
  const long = (await ctx.service.updateBinding('r1', { approval: 'auto' }),
  await ctx.service.onExtracted('r1', { turnId: 't2', summary: '', decisions: [], open_questions: [] }))!
  void long
  await waitFor(async () => (await ctx.service.listOutbox('r1')).every((i) => i.status === 'sent'))
  assert.equal(new Set(adapter.sent.map((m) => m.idempotencyKey)).size, adapter.sent.length, '没有重复发送同一分片')

  mode = 'kicked'
  const broken = (await ctx.service.onExtracted('r1', { turnId: 't4', summary: '', decisions: [], open_questions: [] }))!
  await waitFor(
    async () => (await ctx.store.getOutbox(broken.id))?.status === 'failed' && ctx.service.bindingForRoom('r1')?.status === 'broken',
  )
  assert.equal(ctx.service.bindingForRoom('r1')!.status, 'broken')
  assert.equal(ctx.service.bindingForRoom('r1')!.lastError, '机器人不在群里')
  mode = 'ok'
  await ctx.service.restoreBinding('r1')
  await ctx.service.retry(broken.id)
  await waitFor(async () => (await ctx.store.getOutbox(broken.id))?.status === 'sent')
  await ctx.service.stop()
})

test('分片：超过上限的外发项拆成多条，每条不超过 maxBytes', async () => {
  const ctx = await setup({ maxBytes: 60, chatText: async () => `${'结论'.repeat(40)}\n\n${'下一步'.repeat(20)}` })
  await connectAndBind(ctx)
  const adapter = fake(ctx)
  await ctx.service.updateBinding('r1', { approval: 'auto' })
  await settle(ctx)
  const before = adapter.sent.length
  const item = (await ctx.service.onExtracted('r1', { turnId: 't1', summary: '', decisions: [], open_questions: [] }))!
  await waitFor(async () => (await ctx.store.getOutbox(item.id))?.status === 'sent')
  const parts = adapter.sent.slice(before)
  assert.ok(parts.length > 2)
  for (const p of parts) assert.ok(utf8Bytes(p.text) <= 60)
  assert.deepEqual(
    parts.map((p) => p.idempotencyKey),
    parts.map((_, i) => `${item.id}:${i}`),
  )
  await ctx.service.stop()
})

test('同一凭据：两家公司启用同一个应用时，后连的那条报失败而不是互相分流', async () => {
  const a = await setup({ credentialKey: 'app-123' })
  const b = await setup({ credentialKey: 'app-123' })
  const ca = await a.service.createConnection({ platform: 'fake', name: 'A', enabled: false })
  const cb = await b.service.createConnection({ platform: 'fake', name: 'B', enabled: false })
  assert.equal((await a.service.connect(ca.id)).state, 'connected')
  const second = await b.service.connect(cb.id)
  assert.equal(second.state, 'failed')
  assert.match(second.detail ?? '', /只能在一处使用/)
  await a.service.disconnect(ca.id)
  assert.equal((await b.service.connect(cb.id)).state, 'connected', '先连的断开后可以接手')
  await a.service.stop()
  await b.service.stop()
})

test('转发模式：convergence 转收敛原文（待确认）；live 把岗位发言合并成一条在本轮结束时发出；客人和你的话不往回转', async () => {
  const ctx = await setup()
  await connectAndBind(ctx)
  const adapter = fake(ctx)
  const msg = (over: Partial<Message>): Message => ({
    id: 'm',
    roomId: 'r1',
    seq: 1,
    senderType: 'persona',
    senderName: '老赵',
    content: 'x',
    createdAt: at,
    turnId: 't1',
    ...over,
  })
  await ctx.service.updateBinding('r1', { forward: 'convergence' })
  ctx.emitter.emit({ type: 'message', roomId: 'r1', message: msg({ kind: 'convergence', content: '## 决议\n- 做' }) })
  await waitFor(async () => (await ctx.service.listOutbox('r1')).some((i) => i.kind === 'convergence'))
  assert.equal((await ctx.service.listOutbox('r1')).find((i) => i.kind === 'convergence')!.status, 'pending_approval')

  await ctx.service.updateBinding('r1', { forward: 'live' })
  await settle(ctx)
  const before = adapter.sent.length
  ctx.emitter.emit({ type: 'message', roomId: 'r1', message: msg({ content: '先做登录' }) })
  ctx.emitter.emit({ type: 'message', roomId: 'r1', message: msg({ senderName: '何静', content: '要补用例' }) })
  ctx.emitter.emit({ type: 'message', roomId: 'r1', message: msg({ senderType: 'guest', senderName: '客户·王总', content: '好' }) })
  ctx.emitter.emit({
    type: 'turn_end',
    roomId: 'r1',
    turn: { id: 't1', roomId: 'r1', startedAt: at, steps: 2, moderatorCalls: 0, tokens: 0 },
  })
  await waitFor(() => adapter.sent.length === before + 1)
  assert.equal(adapter.sent.at(-1)!.text, '老赵：先做登录\n\n何静：要补用例')
  await ctx.service.stop()
})

test('改连接名或启用状态不会清掉凭据名；连接中途被停用 / 并发连接时只留一个适配器，旧的立刻断开', async () => {
  const ctx = await setup({ factoryDelayMs: 30, credentialKey: 'cli_x' })
  const c = await ctx.service.createConnection({ platform: 'fake', name: 'A', secretNames: { appId: 'APP' } })
  const renamed = await ctx.service.updateConnection(c.id, { name: 'B', secretNames: undefined })
  assert.deepEqual(renamed.secretNames, { appId: 'APP' })
  await Promise.all([ctx.service.connect(c.id), ctx.service.connect(c.id)])
  const alive = () => [...ctx.factory.instances.values()].filter((a) => a.health().state === 'connected').length
  assert.equal(alive(), 1, '并发连接只留一个活着的适配器')
  await ctx.service.disconnect(c.id)
  assert.equal(alive(), 0)
  const pending = ctx.service.connect(c.id)
  await ctx.service.updateConnection(c.id, { enabled: false })
  await pending
  assert.equal(alive(), 0, '连接途中被停用：新适配器作废')
  await ctx.service.stop()
})

test('后台任务出错不让进程崩：入站游标写失败一次后自动重试，消息照样进房间且只进一次', async () => {
  let failOnce = true
  const ctx = await setup({
    wrapStore: (store) => {
      const original = store.advanceInbox.bind(store)
      store.advanceInbox = async (index: number) => {
        if (failOnce) {
          failOnce = false
          throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' })
        }
        return original(index)
      }
      return store
    },
  })
  await connectAndBind(ctx)
  await fake(ctx).inject({ externalId: 'z1', text: '还在吗' })
  await waitFor(async () => (await ctx.data.readMessages('r1')).some((m) => m.content === '还在吗'))
  await new Promise((r) => setTimeout(r, 120))
  assert.ok(!failOnce, '确实遇到过一次写失败')
  assert.equal((await ctx.data.readMessages('r1')).filter((m) => m.content === '还在吗').length, 1, '重试后不重复进房间')
  await ctx.service.stop()
})

test('丢弃发送中的消息：剩下的分片不再发，状态保持已丢弃', async () => {
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  let calls = 0
  const ctx = await setup({
    maxBytes: 60,
    chatText: async () => `${'甲'.repeat(30)}\n\n${'乙'.repeat(30)}\n\n${'丙'.repeat(30)}`,
    plan: async () => {
      calls++
      if (calls === 2) await gate
      return { ok: true }
    },
  })
  await connectAndBind(ctx)
  const adapter = fake(ctx)
  await ctx.service.updateBinding('r1', { approval: 'auto' })
  const item = (await ctx.service.onExtracted('r1', { turnId: 't1', summary: '', decisions: [], open_questions: [] }))!
  await waitFor(() => calls === 2)
  await ctx.service.discard(item.id)
  release()
  await new Promise((r) => setTimeout(r, 80))
  const sentForItem = adapter.sent.filter((m) => m.idempotencyKey.startsWith(item.id)).length
  assert.ok(sentForItem <= 1, `丢弃后不再发后续分片，实际发了 ${sentForItem} 片`)
  assert.equal((await ctx.store.getOutbox(item.id))?.status, 'discarded')
  await ctx.service.stop()
})

test('直播模式中途切走：缓冲里的岗位发言不再外发', async () => {
  const ctx = await setup()
  await connectAndBind(ctx)
  const adapter = fake(ctx)
  await ctx.service.updateBinding('r1', { forward: 'live' })
  const before = adapter.sent.length
  ctx.emitter.emit({
    type: 'message',
    roomId: 'r1',
    message: {
      id: 'p1',
      roomId: 'r1',
      seq: 1,
      senderType: 'persona',
      senderName: '老赵',
      content: '成本是 3 万',
      createdAt: at,
      turnId: 't1',
    },
  })
  await ctx.service.updateBinding('r1', { forward: 'digest' })
  ctx.emitter.emit({
    type: 'turn_end',
    roomId: 'r1',
    turn: { id: 't1', roomId: 'r1', startedAt: at, steps: 1, moderatorCalls: 0, tokens: 0 },
  })
  await new Promise((r) => setTimeout(r, 60))
  void before
  assert.ok(!adapter.sent.some((m) => m.text.includes('成本是 3 万')), '缓冲里的内部发言没有外发')
  assert.ok(!(await ctx.service.listOutbox('r1')).some((i) => i.kind === 'live'))
  assert.ok(
    adapter.sent.some((m) => m.text.includes('群聊设置已更新')),
    '切换外发方式后群里收到更新说明',
  )
  await ctx.service.stop()
})

test('对外摘要：同一轮只生成一次；绑定之前开的轮次（内部会议）不生成', async () => {
  const turns: Record<string, string> = { old: '2026-10-01T00:00:00.000Z', fresh: '2099-01-01T00:00:00.000Z' }
  const ctx = await setup({
    getTurn: async (_r, id) =>
      turns[id] ? { id, roomId: 'r1', startedAt: turns[id]!, steps: 0, moderatorCalls: 0, tokens: 0 } : undefined,
  })
  await connectAndBind(ctx)
  assert.equal(
    await ctx.service.onExtracted('r1', { turnId: 'old', summary: '', decisions: [], open_questions: [] }),
    undefined,
    '绑定前的内部会议不外发',
  )
  assert.ok(await ctx.service.onExtracted('r1', { turnId: 'fresh', summary: '', decisions: [], open_questions: [] }))
  assert.equal(
    await ctx.service.onExtracted('r1', { turnId: 'fresh', summary: '', decisions: [], open_questions: [] }),
    undefined,
    '重新提取不再生成',
  )
  await ctx.service.stop()
})

test('发送失败后的重试间隔不会被别的消息提前耗尽；失败的那条挡住同群后面的消息，保证顺序', async () => {
  let fail = false
  const ctx = await setup({ retryDelayMs: 400, plan: () => (fail ? { ok: false, code: 'network', message: '断网' } : { ok: true }) })
  await connectAndBind(ctx)
  const adapter = fake(ctx)
  await ctx.service.updateBinding('r1', { approval: 'auto' })
  fail = true
  const first = (await ctx.service.onExtracted('r1', { turnId: 't1', summary: '', decisions: [], open_questions: [] }))!
  await waitFor(async () => (await ctx.store.getOutbox(first.id))?.attempts === 1)
  const second = (await ctx.service.onExtracted('r1', { turnId: 't2', summary: '', decisions: [], open_questions: [] }))!
  await new Promise((r) => setTimeout(r, 5))
  assert.equal((await ctx.store.getOutbox(first.id))?.attempts, 1, '还没到重试时间，不能再试')
  assert.equal((await ctx.store.getOutbox(second.id))?.status, 'queued', '后面的消息等前一条')
  fail = false
  await waitFor(async () => (await ctx.store.getOutbox(second.id))?.status === 'sent')
  const order = adapter.sent.map((m) => m.idempotencyKey.split(':')[0])
  assert.ok(order.indexOf(first.id) < order.indexOf(second.id), '先失败的那条先发')
  await ctx.service.stop()
})

test('停机：等在途的入站处理结束，停机之后不会再自动开会', async () => {
  let started = 0
  let releaseRoom!: () => void
  const slow = new Promise<void>((r) => (releaseRoom = r))
  const ctx = await setup({
    startTurn: async () => {
      started++
      return { ok: true }
    },
  })
  await connectAndBind(ctx)
  await ctx.service.updateBinding('r1', { idle: 'auto_start' })
  const originalIngest = ctx.engine.ingestGuest.bind(ctx.engine)
  ctx.engine.ingestGuest = async (roomId, input) => {
    await slow
    return originalIngest(roomId, input)
  }
  await fake(ctx).inject({ externalId: 's1', text: '开会' })
  await new Promise((r) => setTimeout(r, 30))
  const stopping = ctx.service.stop()
  releaseRoom()
  await stopping
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(started, 0, '停机后不再开会')
})

test('绑定指令前后带 @某人也能认；同一个人一旦分到字母就一直沿用（除非主人设了别名）', () => {
  assert.equal(parseBindCommand('@圆桌助手 绑定 123456'), '123456')
  assert.equal(parseBindCommand('绑定 123456 @圆桌助手'), '123456')
  assert.equal(parseBindCommand('@a @b bind 654321'), '654321')
  const binding = { aliases: {}, letters: { u9: 'C' } } as unknown as ChatBinding
  assert.equal(guestDisplayName(binding, { id: 'u9', name: '李四', isBot: false }).name, '客户C', '先分到的字母沿用，不突然变成名字')
  assert.equal(guestDisplayName({ ...binding, aliases: { u9: '李总' } }, { id: 'u9', name: '李四', isBot: false }).name, '客户·李总')
})

test('入站游标超出文件行数（清空整理到一半中断）时从头处理，不丢新消息', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rt-bridge-cursor-'))
  const store = new BridgeStore(join(root, 'bridge'))
  await store.acceptInbound({
    platform: 'fake',
    connectionId: 'c',
    externalId: 'n1',
    chatId: 'x',
    chatType: 'group',
    sender: { id: 'u', isBot: false },
    text: '新消息',
    mentionsBot: true,
    sentAt: at,
  })
  const { writeFile } = await import('node:fs/promises')
  await writeFile(join(root, 'bridge', 'inbox.cursor'), '600')
  const pending = await store.pendingInbox()
  assert.deepEqual(
    pending.map((r) => r.message?.text),
    ['新消息'],
  )
})

test('绑定指令手打的常见写法也能认：全角数字、前后标点、绑定码、关键词打重；长文本和夹在句子里的不算', () => {
  assert.equal(parseBindCommand('@贾维斯，绑定绑定 601442'), '601442')
  assert.equal(parseBindCommand('，绑定 601442'), '601442')
  assert.equal(parseBindCommand('绑定码：６０１４４２'), '601442')
  assert.equal(parseBindCommand('绑定：601442。'), '601442')
  assert.equal(parseBindCommand('BIND 601442!'), '601442')
  assert.equal(parseBindCommand('绑定601442'), '601442')
  assert.equal(parseBindCommand('绑定 6014423'), undefined)
  assert.equal(parseBindCommand('请帮我绑定 601442 这个群'), undefined)
  assert.equal(parseBindCommand('绑定 601442 谢谢'), undefined)
  assert.equal(parseBindCommand(`绑定${' '.repeat(5000)}x`), undefined)
  const started = Date.now()
  assert.equal(parseBindCommand(`@a${'，'.repeat(100)}绑定 12345x`), undefined)
  assert.equal(parseBindCommand(`绑定${'  :'.repeat(30)} 1234567`), undefined)
  // 一串 @ 和分隔符：旧写法会指数回溯（119 个字符就能卡死进程），现在每个都应在毫秒级返回
  for (const input of [
    '@a，'.repeat(38) + '绑定 1x',
    '绑定 123456' + '@a'.repeat(54) + ' b',
    '@，'.repeat(59) + 'x',
    '@张三、'.repeat(29) + '看一下',
    '绑定 123456' + '@a@，'.repeat(27) + 'x',
    '@'.repeat(119) + 'x',
    '@a'.repeat(52) + '绑定 123456x',
  ]) {
    assert.ok(input.length <= 120)
    assert.equal(parseBindCommand(input), undefined)
  }
  assert.ok(Date.now() - started < 200, '病态输入不能卡住')
  assert.equal(parseBindCommand('@贾维斯绑定 601442'), undefined, '名字和关键词连写默认不认：群里「@张三已绑定 123456」是普通消息')
  assert.equal(parseBindCommand('@贾维斯绑定 601442', { gluedMention: true }), '601442')
  for (const input of ['@张三已绑定 123456', '@张三解绑定 654321', '@张三设备绑定 100234。'])
    assert.equal(parseBindCommand(input), undefined, input)
  assert.equal(parseBindCommand('绑定 601442~'), '601442')
  assert.equal(parseBindCommand('绑定 601442？'), '601442')
  assert.equal(parseBindCommand('绑定 601442@机器人 @张三'), '601442')
  // 名字里带标点 / 括号的 @ 也认（企业微信不去掉句末的 @机器人；飞书把别人的 @ 还原成 @名字）
  for (const input of [
    '绑定 123456 @Roundtable-Bot',
    '绑定 123456 @圆桌·助手',
    '@felix.fu 绑定 123456',
    '@张三(产品) 绑定 123456',
    '@bot_01 绑定 123456',
    '@Mr.Wang @圆桌助手 绑定 123456',
    '@_all 绑定 123456',
    '绑定 123456 @AI助手（测试）',
    '绑定 123456😀',
  ]) {
    assert.equal(parseBindCommand(input), '123456', input)
  }
  // 名字里本来就有「bind / 绑定」、全角＠、表情变体符和零宽字符
  for (const input of [
    '@Robinder 绑定 601442',
    '@圆桌绑定助手 绑定 601442',
    '@RoundtableBindBot 绑定 601442',
    '＠贾维斯 绑定 601442',
    '绑定 601442 ❤️',
    '绑定 601442 👨\u200d💻',
    '绑定 601442\u200b',
    '\u200b绑定 601442',
  ]) {
    assert.equal(parseBindCommand(input), '601442', input)
  }
  for (const input of [
    '@张三 你看 绑定 601442',
    '绑定 601442 @张三 帮忙看下',
    '订单 601442 已绑定',
    '我想绑定 601442',
    '绑定 601442？好吗',
  ]) {
    assert.equal(parseBindCommand(input), undefined, input)
  }
})

test('没绑定的聊天：提示没发出去（限流、断线、回执超时）过一会儿再试，连续失败越等越久；时钟往回调不会长时间静音', async () => {
  let calls = 0
  const failing = new Set([1, 3, 4, 5])
  const ctx = await setup({ plan: () => (failing.has(++calls) ? { ok: false, code: 'network', message: '网络抖了一下' } : { ok: true }) })
  const connection = await ctx.service.createConnection({ platform: 'fake', name: '测试群', enabled: true })
  await ctx.service.connect(connection.id)
  const adapter = ctx.factory.instances.get(connection.id)!
  const say = async (chatId: string, text: string) => {
    await adapter.inject({ chatId, chatType: 'p2p', text })
    await new Promise((r) => setTimeout(r, 30))
  }
  await say('dm-1', '在吗')
  await say('dm-1', '在吗？')
  assert.equal(calls, 1, '没发成之后 10 分钟内不再试')
  ctx.clock.t += 10 * 60 * 1000
  await say('dm-1', '？？')
  assert.equal(calls, 2, '10 分钟后再试，这次发成了')
  await say('dm-1', '还在吗')
  assert.equal(calls, 2, '发成之后 24 小时内不再提示')
  ctx.clock.t -= 3 * 60 * 60 * 1000
  await say('dm-1', '时钟往回调了')
  assert.equal(calls, 3, '记录在「现在」之后的时间当作过期，不会静音几个小时')

  // 另一个聊天连续失败：10 分钟、20 分钟……逐次加长
  await say('dm-2', '一')
  assert.equal(calls, 4)
  ctx.clock.t += 10 * 60 * 1000
  await say('dm-2', '二')
  assert.equal(calls, 5, '第一次失败后等 10 分钟')
  ctx.clock.t += 10 * 60 * 1000
  await say('dm-2', '三')
  assert.equal(calls, 5, '连续失败两次后要等 20 分钟')
  ctx.clock.t += 10 * 60 * 1000
  await say('dm-2', '四')
  assert.equal(calls, 6)
  assert.equal(adapter.sent.length, 2)
  await ctx.service.stop()
})

test('没绑定的聊天：私聊和群里 @机器人 各提示一次怎么绑定，24 小时内不重复；群里没 @ 的不理；全局每小时最多 20 次', async () => {
  const ctx = await setup()
  const connection = await ctx.service.createConnection({ platform: 'fake', name: '测试群', enabled: true })
  await ctx.service.connect(connection.id)
  const adapter = ctx.factory.instances.get(connection.id)!
  await adapter.inject({ chatId: 'dm-1', chatType: 'p2p', text: '？？' })
  await adapter.inject({ chatId: 'dm-1', chatType: 'p2p', text: '在吗' })
  await adapter.inject({ chatId: 'g-1', text: '大家好', mentionsBot: false })
  await adapter.inject({ chatId: 'g-1', text: '机器人在吗' })
  await waitFor(() => adapter.sent.length >= 2)
  await new Promise((r) => setTimeout(r, 50))
  assert.deepEqual(
    adapter.sent.map((m) => `${m.chatId}|${m.text}`),
    [`dm-1|${unboundChatHint('p2p')}`, `g-1|${unboundChatHint('group')}`],
  )
  assert.match(adapter.sent[0]!.text, /在这里发送「绑定 六位码」/)
  assert.match(adapter.sent[1]!.text, /@我/)
  assert.equal((await ctx.data.readMessages('r1')).length, 0, '没绑定的聊天不进任何房间')

  ctx.clock.t += 24 * 60 * 60 * 1000
  await adapter.inject({ chatId: 'dm-1', chatType: 'p2p', text: '还是不行' })
  await waitFor(() => adapter.sent.length >= 3)
  assert.equal(adapter.sent[2]!.chatId, 'dm-1', '过了 24 小时再提示一次')

  ctx.clock.t += 2 * 60 * 60 * 1000
  for (let i = 0; i < 25; i++) await adapter.inject({ chatId: `spam-${i}`, chatType: 'p2p', text: 'hi' })
  await waitFor(() => adapter.sent.length >= 23)
  await new Promise((r) => setTimeout(r, 50))
  assert.equal(adapter.sent.length, 23, '一小时内最多提示 20 次')
  await ctx.service.stop()
})
