import { useCompanyStore } from '../src/stores/company'
import assert from 'node:assert/strict'
import test from 'node:test'
import { defaultBudget, type Room } from '../src/api/types'
import { useRoundtableStore } from '../src/stores/roundtable'

useCompanyStore.setState({ currentId: 'company-a' })

const room = (id: string, status: Room['status'] = 'idle'): Room => ({
  id,
  title: id,
  topic: '',
  personaIds: [],
  mode: 'moderator',
  budget: defaultBudget,
  status,
  createdAt: '2026-09-30T00:00:00Z',
  updatedAt: '2026-09-30T00:00:00Z',
})

test('加载房间列表期间的状态和删除保留，其他历史房间仍然显示', async () => {
  const originalFetch = globalThis.fetch
  let respond!: (response: Response) => void
  globalThis.fetch = () =>
    new Promise((resolve) => {
      respond = resolve
    })
  useRoundtableStore.setState({ rooms: [room('deleted')] })
  try {
    const pending = useRoundtableStore.getState().loadRooms()
    useRoundtableStore.getState().upsertRoom(room('live', 'running'))
    useRoundtableStore.getState().removeRoom('deleted')
    respond(Response.json({ rooms: [room('live'), room('history'), room('deleted')] }))
    await pending
    const rooms = useRoundtableStore.getState().rooms
    assert.equal(rooms.find((item) => item.id === 'live')?.status, 'running')
    assert.ok(rooms.some((item) => item.id === 'history'))
    assert.ok(!rooms.some((item) => item.id === 'deleted'))
  } finally {
    globalThis.fetch = originalFetch
    useRoundtableStore.setState({ rooms: [] })
  }
})

test('较早的房间列表响应不能覆盖较新的列表', async () => {
  const originalFetch = globalThis.fetch
  const responses: ((response: Response) => void)[] = []
  globalThis.fetch = () => new Promise((resolve) => responses.push(resolve))
  try {
    const first = useRoundtableStore.getState().loadRooms()
    const second = useRoundtableStore.getState().loadRooms()
    responses[1](Response.json({ rooms: [room('new')] }))
    await second
    responses[0](Response.json({ rooms: [room('old')] }))
    await first
    assert.deepEqual(
      useRoundtableStore.getState().rooms.map((item) => item.id),
      ['new'],
    )
  } finally {
    globalThis.fetch = originalFetch
    useRoundtableStore.setState({ rooms: [] })
  }
})
