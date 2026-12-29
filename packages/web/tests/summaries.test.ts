import assert from 'node:assert/strict'
import test, { afterEach, beforeEach } from 'node:test'
import { defaultBudget, type Room, type TurnSummary } from '../src/api/types'
import { useCompanyStore } from '../src/stores/company'
import { useRoundtableStore } from '../src/stores/roundtable'
import { useSummariesStore } from '../src/stores/summaries'

const originalFetch = globalThis.fetch
const store = () => useSummariesStore.getState()
const room: Room = {
  id: 'room/a',
  title: '会议',
  topic: '',
  personaIds: [],
  mode: 'moderator',
  budget: defaultBudget,
  status: 'running',
  currentTurnId: 'turn-a',
  createdAt: '',
  updatedAt: '',
}
const summary = (patch: Partial<TurnSummary> = {}): TurnSummary => ({
  roomId: room.id,
  turnId: 'turn-a',
  upToSeq: 8,
  text: '## 已定\n- 方案\n## 未定\n- 日期',
  updatedAt: '2026-09-30T08:00:00Z',
  ...patch,
})
const event = (value: TurnSummary) => ({
  type: 'engine:summary',
  companyId: 'company-a',
  roomId: value.roomId,
  turnId: value.turnId,
  summary: value,
})
beforeEach(() => {
  useCompanyStore.setState({ currentId: 'company-a' })
  useRoundtableStore.setState({ rooms: [room, { ...room, id: 'room-b' }] })
  store().reset()
})
afterEach(() => {
  globalThis.fetch = originalFetch
  store().reset()
  useRoundtableStore.getState().reset()
})

test('engine:summary 更新当前轮，其他房间、公司和轮次不会影响当前房间', () => {
  store().applyEvents([event(summary())])
  store().applyEvents([
    event(summary({ roomId: 'room-b', text: '另一间房' })),
    event(summary({ turnId: 'old-turn', text: '旧轮' })),
    { ...event(summary({ text: '另一家公司' })), companyId: 'company-b' },
  ])
  assert.deepEqual(store().rooms[room.id], summary())
  assert.equal(store().rooms['room-b']?.text, '另一间房')
  const updated = summary({ upToSeq: 12, text: '更新', updatedAt: '2026-09-30T09:00:00Z' })
  store().applyEvents([event(updated), event(summary())])
  assert.deepEqual(store().rooms[room.id], updated)
})

test('GET summaries 编码公司房间路径，并按 currentTurnId 选择而非取最后一条', async () => {
  globalThis.fetch = async (path) => {
    assert.equal(String(path), '/api/companies/company-a/rooms/room%2Fa/summaries')
    return Response.json({ summaries: [summary(), summary({ turnId: 'other', updatedAt: '2026-09-30T10:00:00Z' })] })
  }
  await store().load(room.id)
  assert.deepEqual(store().rooms[room.id], summary())
  useRoundtableStore.setState({ rooms: [{ ...room, currentTurnId: 'new-turn' }] })
  await store().load(room.id)
  assert.equal(store().rooms[room.id], undefined)
})

test('请求期间收到的 WS 提要不会被旧 HTTP 或空结果覆盖', async () => {
  for (const summaries of [[summary()], []]) {
    let resolve!: (response: Response) => void
    globalThis.fetch = () =>
      new Promise((done) => {
        resolve = done
      })
    const pending = store().load(room.id)
    const newer = summary({ upToSeq: 12, updatedAt: '2026-09-30T09:00:00Z' })
    store().applyEvents([event(newer)])
    resolve(Response.json({ summaries }))
    await pending
    assert.deepEqual(store().rooms[room.id], newer)
  }
})

test('切轮与切公司期间的旧 HTTP 响应被忽略', async () => {
  let resolve!: (response: Response) => void
  globalThis.fetch = () =>
    new Promise((done) => {
      resolve = done
    })
  const pending = store().load(room.id)
  useRoundtableStore.setState({ rooms: [{ ...room, currentTurnId: 'new-turn' }] })
  resolve(Response.json({ summaries: [summary()] }))
  await pending
  assert.equal(store().rooms[room.id], undefined)
  const oldCompany = store().load(room.id)
  useCompanyStore.getState().select('company-b')
  resolve(Response.json({ summaries: [summary({ turnId: 'new-turn' })] }))
  await oldCompany
  assert.deepEqual(store().rooms, {})
})
