import assert from 'node:assert/strict'
import test from 'node:test'
import { ApiError } from '../src/api/client'
import { describeError } from '../src/api/errors'
import type { BridgeConnection, ChatBinding, OutboxItem } from '../src/api/types'
import { useBridgeStore } from '../src/stores/bridge'
import { useCompanyStore } from '../src/stores/company'

const at = '2026-10-04T08:00:00.000Z'
const connection: BridgeConnection = {
  id: 'c1',
  name: '测试',
  platform: 'fake',
  secretNames: {},
  inboundMode: 'mention',
  enabled: true,
  createdAt: at,
  updatedAt: at,
  health: { state: 'stopped', since: at },
}
const binding: ChatBinding = {
  id: 'b1',
  roomId: 'r1',
  connectionId: 'c1',
  chatId: 'chat1',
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
const item: OutboxItem = {
  id: 'o1',
  roomId: 'r1',
  bindingId: 'b1',
  kind: 'summary',
  text: '原文',
  status: 'pending_approval',
  attempts: 0,
  sentChunks: 0,
  createdAt: at,
  updatedAt: at,
}
const store = () => useBridgeStore.getState()
test.beforeEach(() => {
  store().reset()
  useCompanyStore.setState({ currentId: 'company-a' })
})
test.afterEach(() => store().reset())

test('健康事件可先于连接，连接事件无 health 时保留健康，房间同步更新且隔离公司', () => {
  store().applyEvents([
    { type: 'bridge:health', connectionId: 'c1', health: { state: 'connected', since: at } },
    { type: 'bridge:connection', connection },
    { type: 'bridge:binding', roomId: 'r1', binding },
  ])
  assert.equal(store().connections[0].health.state, 'connected')
  assert.equal(store().rooms.r1.connection?.health.state, 'connected')
  store().applyEvents([{ type: 'bridge:health', companyId: 'other', connectionId: 'c1', health: { state: 'failed', since: at } }])
  assert.equal(store().connections[0].health.state, 'connected')
  store().applyEvents([{ type: 'bridge:health', connectionId: 'c1', health: { state: 'kicked', since: at, detail: '已被顶替' } }])
  assert.equal(store().rooms.r1.connection?.health.state, 'kicked')
})

test('绑定、解绑、入站和外发状态合并，不重复或倒退，其他房间隔离', () => {
  store().applyEvents([
    { type: 'bridge:binding', roomId: 'r1', binding },
    { type: 'bridge:outbox', roomId: 'r1', item },
    { type: 'bridge:inbound', roomId: 'r1', bindingId: 'b1', messageId: 'm1', state: 'queued', name: '客户·王总' },
  ])
  const sent = { ...item, status: 'sent', updatedAt: '2026-10-04T08:01:00.000Z' }
  store().applyEvents([
    { type: 'bridge:outbox', roomId: 'r1', item: sent },
    { type: 'bridge:outbox', roomId: 'r1', item },
    { type: 'bridge:outbox', roomId: 'r2', item: sent },
  ])
  assert.equal(store().rooms.r1.outbox.length, 1)
  assert.equal(store().rooms.r1.outbox[0].status, 'sent')
  assert.equal(store().rooms.r1.inbound?.name, '客户·王总')
  assert.equal(store().rooms.r2, undefined)
  store().applyEvents([{ type: 'bridge:binding', roomId: 'r1' }])
  assert.equal(store().rooms.r1.binding, null)
})

test('HTTP 连接快照保留并发健康更新和删除', async (t) => {
  store().applyEvents([{ type: 'bridge:connection', connection }])
  let respond!: (value: Response) => void
  t.mock.method(
    globalThis,
    'fetch',
    () =>
      new Promise<Response>((resolve) => {
        respond = resolve
      }),
  )
  const pending = store().load()
  store().applyEvents([
    { type: 'bridge:connection', removedId: 'c1' },
    { type: 'bridge:health', connectionId: 'c2', health: { state: 'connected', since: at } },
  ])
  respond(Response.json({ connections: [connection, { ...connection, id: 'c2' }], devFake: true }))
  await pending
  assert.deepEqual(
    store().connections.map((c) => c.id),
    ['c2'],
  )
  assert.equal(store().connections[0].health.state, 'connected')
  assert.equal(store().devFake, true)
})

test('解绑事件同时作废该绑定的待确认与排队项，保留历史', () => {
  store().applyEvents([
    { type: 'bridge:binding', roomId: 'r1', binding },
    ...[item, { ...item, id: 'queued', status: 'queued' }, { ...item, id: 'sent', status: 'sent' }].map((item) => ({
      type: 'bridge:outbox',
      roomId: 'r1',
      item,
    })),
  ])
  store().applyEvents([{ type: 'bridge:binding', roomId: 'r1' }])
  assert.deepEqual(
    store()
      .rooms.r1.outbox.map((item) => item.status)
      .sort(),
    ['discarded', 'discarded', 'sent'],
  )
})

test('房间快照不能覆盖并发解绑或同毫秒外发状态', async (t) => {
  let respond!: (value: Response) => void
  t.mock.method(
    globalThis,
    'fetch',
    () =>
      new Promise<Response>((resolve) => {
        respond = resolve
      }),
  )
  const pending = store().loadRoom('r1')
  store().applyEvents([
    { type: 'bridge:binding', roomId: 'r1' },
    { type: 'bridge:outbox', roomId: 'r1', item: { ...item, status: 'sent' } },
  ])
  respond(Response.json({ binding, connection, outbox: [item] }))
  await pending
  assert.equal(store().rooms.r1.binding, null)
  assert.equal(store().rooms.r1.outbox[0].status, 'sent')
})

test('approve 发送编辑文本，HTTP 响应不回退同毫秒 WS 状态', async (t) => {
  t.mock.method(globalThis, 'fetch', (path: string, init: RequestInit) => {
    assert.equal(path, '/api/companies/company-a/bridge/outbox/o1/approve')
    assert.equal(init.method, 'POST')
    assert.deepEqual(JSON.parse(String(init.body)), { text: '确认后的文本' })
    store().applyEvents([{ type: 'bridge:outbox', roomId: 'r1', item: { ...item, text: '确认后的文本', status: 'sent' } }])
    return Promise.resolve(Response.json({ item: { ...item, status: 'queued' } }))
  })
  await store().outboxAction(item, 'approve', '确认后的文本')
  assert.equal(store().rooms.r1.outbox[0].status, 'sent')
  assert.equal(store().rooms.r1.outbox[0].text, '确认后的文本')
})

test('切公司重置全部数据，拒绝迟到的 HTTP 和其他公司的事件', async (t) => {
  let respond!: (value: Response) => void
  t.mock.method(
    globalThis,
    'fetch',
    () =>
      new Promise<Response>((resolve) => {
        respond = resolve
      }),
  )
  store().applyEvents([
    { type: 'bridge:connection', connection },
    { type: 'bridge:binding', roomId: 'r1', binding },
  ])
  const pending = store().load()
  useCompanyStore.getState().select('company-b')
  respond(Response.json({ connections: [connection], devFake: true }))
  await pending
  assert.deepEqual(store().connections, [])
  assert.deepEqual(store().rooms, {})
  assert.equal(store().devFake, false)
  assert.equal(store().loading, false)
})

test('绑定码、策略、恢复、解绑和失败重试使用对应接口', async (t) => {
  const paths: string[] = []
  t.mock.method(globalThis, 'fetch', (path: string, init?: RequestInit) => {
    paths.push(`${init?.method ?? 'GET'} ${path}`)
    if (path.endsWith('/bind-code')) {
      assert.deepEqual(JSON.parse(String(init?.body)), { connectionId: 'c1' })
      return Promise.resolve(Response.json({ code: '123456', expiresAt: at }))
    }
    if (path.endsWith('/retry')) return Promise.resolve(Response.json({ item: { ...item, status: 'queued' } }))
    if (init?.method === 'PATCH') assert.deepEqual(JSON.parse(String(init.body)), { approval: 'auto' })
    return Promise.resolve(
      Response.json(
        init?.method === 'DELETE' ? { ok: true } : init?.method ? { binding } : { binding: null, connection: null, outbox: [] },
      ),
    )
  })
  await store().bindCode('r1', 'c1')
  assert.equal(store().rooms.r1.code?.code, '123456')
  await store().updateBinding('r1', { approval: 'auto' })
  assert.equal(store().rooms.r1.binding?.id, 'b1')
  await store().restore('r1')
  await store().outboxAction(item, 'retry')
  await store().unbind('r1')
  assert.equal(store().rooms.r1.binding, null)
  assert.ok(paths.some((p) => p.endsWith('/bridge/restore')))
  assert.ok(paths.some((p) => p === 'DELETE /api/companies/company-a/rooms/r1/bridge'))
})

test('错误描述保留后端修复原因，store 统一输出中文错误', async (t) => {
  assert.equal(describeError(new ApiError(409, 'bridge_conflict', '这个群已绑定其他房间')), '群聊配置冲突：这个群已绑定其他房间')
  assert.equal(describeError(new ApiError(400, 'bridge_invalid', '请先启用连接')), '群聊配置无效：请先启用连接')
  t.mock.method(globalThis, 'fetch', () => Promise.reject(new TypeError('Failed to fetch')))
  await store().load()
  assert.equal(store().error, '连不上后端，请确认应用在运行')
  await assert.rejects(store().connect('c1'), /连不上后端/)
})
