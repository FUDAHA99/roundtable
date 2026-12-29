import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fakeAdapterFactory } from '@roundtable/core/bridge/adapters/fake'
import type { LlmClient, StreamResult } from '@roundtable/core/llm'
import { companyApp } from './helpers/company-app.js'

const waitFor = async (pred: () => boolean | Promise<boolean>, ms = 5000) => {
  const start = Date.now()
  while (!(await pred())) {
    if (Date.now() - start > ms) throw new Error('waitFor 超时')
    await new Promise((r) => setTimeout(r, 15))
  }
}

const llm: LlmClient = {
  async chatJson() {
    return {
      summary: '讨论了上线时间。',
      decisions: ['下下周上线'],
      disagreements: [],
      open_questions: ['客户要不要 iOS'],
      action_items: [{ title: '排期', description: '排期', rationale: '客户要求', owner_role: '项目经理', priority: 'high' }],
    } as never
  },
  async chatText() {
    return '我们评估后，计划下下周上线；iOS 是否需要请确认。'
  },
  async ping() {},
  async chatStream(req): Promise<StreamResult> {
    req.onDelta('好的')
    return { text: '好的', model: 'fake' }
  },
}

async function setup() {
  const fake = fakeAdapterFactory()
  const h = await companyApp({ llm, bridgeFake: fake })
  const base = h.base
  return { ...h, fake, base }
}

test('群聊连接：增改删、密钥名校验、只留本平台用得到的键、返回带健康状态；凭据值从不出现在返回里', async () => {
  const { json, req, base, rt } = await setup()
  await rt.secrets.set('FEISHU_APP_SECRET', 'super-secret-value')
  const bad = await json(`${base}/bridge/connections`, 'POST', { platform: 'feishu', name: '飞书', secretNames: { appSecret: 'bad name' } })
  assert.equal(bad.status, 400)
  const created = await json(`${base}/bridge/connections`, 'POST', {
    platform: 'feishu',
    name: '飞书',
    secretNames: { appId: 'FEISHU_APP_ID', appSecret: 'FEISHU_APP_SECRET', botId: 'IGNORED' },
  })
  assert.equal(created.status, 201)
  const conn = await created.json()
  assert.deepEqual(conn.secretNames, { appId: 'FEISHU_APP_ID', appSecret: 'FEISHU_APP_SECRET' })
  assert.equal(conn.enabled, false, '新建的连接默认不启用，填好凭据再连')
  assert.equal(conn.health.state, 'stopped')
  const wecomAll = await json(`${base}/bridge/connections`, 'POST', { platform: 'wecom', name: '企微', inboundMode: 'all' })
  assert.equal(wecomAll.status, 400)
  assert.match((await wecomAll.json()).message, /只能收到 @机器人/)
  const patched = await (await json(`${base}/bridge/connections/${conn.id}`, 'PATCH', { name: '飞书客户群' })).json()
  assert.equal(patched.name, '飞书客户群')
  assert.deepEqual(patched.secretNames, { appId: 'FEISHU_APP_ID', appSecret: 'FEISHU_APP_SECRET' }, '改名不清掉凭据名')
  const toggled = await (await json(`${base}/bridge/connections/${conn.id}`, 'PATCH', { enabled: false })).json()
  assert.deepEqual(toggled.secretNames, { appId: 'FEISHU_APP_ID', appSecret: 'FEISHU_APP_SECRET' }, '开关启用不清掉凭据名')
  const list = await (await req(`${base}/bridge/connections`)).text()
  assert.doesNotMatch(list, /super-secret-value/)
  assert.match(list, /"devFake":true/)
  assert.equal((await json(`${base}/bridge/connections/nope`, 'PATCH', { name: 'x' })).status, 404)
  assert.equal((await json(`${base}/bridge/connections/${conn.id}`, 'DELETE')).status, 200)
  assert.deepEqual((await (await req(`${base}/bridge/connections`)).json()).connections, [])
})

test('房间绑定群：测试平台连接 → 生成绑定码 → 群里发绑定码 → 客人发言进房间 → 提取后对外摘要待确认 → 批准后发出；删房间解绑', async () => {
  const { json, req, base, rt, fake, emitted } = await setup()
  const room = await (
    await json('/api/rooms', 'POST', { title: '客户需求会', personaIds: ['pm', 'backend'], mode: 'round_robin', budget: { rounds: 1 } })
  ).json()
  const conn = await (await json(`${base}/bridge/connections`, 'POST', { platform: 'fake', name: '测试群', enabled: true })).json()
  await waitFor(async () => (await (await req(`${base}/bridge/connections`)).json()).connections[0].health.state === 'connected')
  assert.equal((await json(`${base}/rooms/${room.id}/bridge/bind-code`, 'POST', { connectionId: 'nope' })).status, 404)
  const codeRes = await json(`${base}/rooms/${room.id}/bridge/bind-code`, 'POST', { connectionId: conn.id })
  assert.equal(codeRes.status, 201)
  const { code, expiresAt } = await codeRes.json()
  assert.match(code, /^\d{6}$/)
  assert.ok(Date.parse(expiresAt) > Date.now())

  assert.equal(
    (
      await json(`${base}/bridge/connections/${conn.id}/fake-inbound`, 'POST', {
        text: `绑定 ${code}`,
        chatId: 'chat-9',
        senderId: 'boss',
        internal: true,
      })
    ).status,
    202,
  )
  await waitFor(async () => (await (await req(`${base}/rooms/${room.id}/bridge`)).json()).binding !== null)
  const view = await (await req(`${base}/rooms/${room.id}/bridge`)).json()
  assert.equal(view.binding.chatId, 'chat-9')
  assert.equal(view.connection.id, conn.id)
  const adapter = fake.instances.get(conn.id)!
  await waitFor(() => adapter.sent.length >= 1)
  assert.match(adapter.sent[0]!.text, /已接入「客户需求会」/)
  assert.ok(emitted.some((e) => e.type === 'bridge:binding' && e.roomId === room.id))

  await json(`${base}/rooms/${room.id}/bridge`, 'PATCH', { aliases: { 'customer-1': '王总' } })
  await json(`${base}/bridge/connections/${conn.id}/fake-inbound`, 'POST', {
    text: '下周能上线吗',
    chatId: 'chat-9',
    senderId: 'customer-1',
  })
  await waitFor(async () => (await rt.data.readMessages(room.id)).some((m) => m.senderType === 'guest'))
  const guest = (await rt.data.readMessages(room.id)).find((m) => m.senderType === 'guest')!
  assert.equal(guest.senderName, '客户·王总')
  assert.equal(guest.turnId, undefined, '空闲时留言，等下一轮')

  const turnDone = new Promise<void>((resolve) => rt.engine.on('turn_end', () => resolve()))
  assert.equal((await json(`/api/rooms/${room.id}/engine/start`, 'POST')).status, 202)
  await turnDone
  await waitFor(
    async () =>
      (await (await req(`${base}/rooms/${room.id}/bridge/outbox`)).json()).outbox.some((i: { kind: string }) => i.kind === 'summary'),
    10_000,
  )
  const summary = (await (await req(`${base}/rooms/${room.id}/bridge/outbox`)).json()).outbox.find(
    (i: { kind: string }) => i.kind === 'summary',
  )
  assert.equal(summary.status, 'pending_approval')
  assert.match(summary.text, /下下周上线/)
  const before = adapter.sent.length
  const approved = await json(`${base}/bridge/outbox/${summary.id}/approve`, 'POST', { text: '我们下下周上线，iOS 请确认是否需要。' })
  assert.equal(approved.status, 200)
  await waitFor(() => adapter.sent.length > before)
  assert.equal(adapter.sent.at(-1)!.text, '我们下下周上线，iOS 请确认是否需要。')
  assert.equal((await json(`${base}/bridge/outbox/${summary.id}/approve`, 'POST', {})).status, 409)
  assert.equal((await json(`${base}/bridge/outbox/nope/discard`, 'POST')).status, 404)

  assert.equal((await json(`/api/rooms/${room.id}`, 'DELETE')).status, 200)
  assert.equal(rt.bridge.bindingForRoom(room.id), undefined, '删房间时解绑')
})

test('测试平台只在开发模式；客人参与的一轮，工作流的自动派发改为等你确认', async () => {
  const { json, base, rt } = await setup()
  const room = await (
    await json('/api/rooms', 'POST', { title: '周会', personaIds: ['pm', 'backend'], mode: 'round_robin', budget: { rounds: 1 } })
  ).json()
  await rt.engine.ingestGuest(room.id, {
    name: '客户·王总',
    content: '把我们的需求排第一',
    origin: { platform: 'fake', bindingId: 'b', externalId: 'x' },
  })
  const wf = await (await json(`${base}/workflows/from-preset`, 'POST', { source: 'builtin', name: '研发迭代周会' })).json()
  assert.equal(wf.steps.enqueue.mode, 'auto')
  await json(`${base}/workflows/${wf.id}`, 'PUT', {
    trigger: { kind: 'manual' },
    steps: {
      ...wf.steps,
      meeting: { ...wf.steps.meeting, roomId: room.id, budget: { maxSteps: 2, maxStepsPerPersona: 1, rounds: 1, contextChars: 8000 } },
    },
  })
  const run = await (await json(`${base}/workflows/${wf.id}/run`, 'POST', {})).json()
  let last: { status: string; log: string[] } = { status: '', log: [] }
  await waitFor(async () => {
    last = await (await json(`${base}/workflows/runs/${run.id}`, 'GET')).json()
    return last.status === 'waiting_approval' || last.status === 'failed' || last.status === 'done'
  }, 20_000)
  assert.equal(last.status, 'waiting_approval', last.log.join('\n'))
  assert.ok(
    last.log.some((l) => l.includes('有群聊客人参与')),
    last.log.join('\n'),
  )
  await json(`${base}/workflows/runs/${run.id}/cancel`, 'POST')
  await rt.workflowRunner.wait(run.id)
})
