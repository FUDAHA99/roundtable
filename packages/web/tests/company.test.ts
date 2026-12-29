import assert from 'node:assert/strict'
import test, { beforeEach, afterEach } from 'node:test'
import type { Company } from '../src/api/types'
import { companyPath, useCompanyStore } from '../src/stores/company'
import { useRoundtableStore } from '../src/stores/roundtable'
import { useDiscussionMessages } from '../src/stores/discussion'
import { emptyRoomTasks, useTasksStore } from '../src/stores/tasks'

const company = (id: string): Company => ({ id, name: id, slug: id, createdAt: '2026-09-30T00:00:00Z', updatedAt: '2026-09-30T00:00:00Z' })
const originalFetch = globalThis.fetch
const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
beforeEach(() => {
  const values = new Map<string, string>()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value)
      },
      removeItem: (key: string) => {
        values.delete(key)
      },
      clear: () => values.clear(),
      key: (index: number) => [...values.keys()][index] ?? null,
      get length() {
        return values.size
      },
    },
  })
  useCompanyStore.setState({ companies: [], currentId: null, loaded: false })
  useRoundtableStore.getState().reset()
  useTasksStore.getState().reset()
  useDiscussionMessages.setState({ rooms: {}, focus: null })
})
afterEach(() => {
  globalThis.fetch = originalFetch
  if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage)
  else Reflect.deleteProperty(globalThis, 'localStorage')
})

for (const saved of ['b', null, 'missing']) {
  test(`加载公司列表：保存的选择为 ${saved}`, async () => {
    useCompanyStore.setState({ currentId: 'b' })
    if (saved) localStorage.setItem('rt.companyId', saved)
    globalThis.fetch = async (path) => {
      assert.equal(path, '/api/companies')
      return Response.json({ companies: [company('a'), company('b')] })
    }
    await useCompanyStore.getState().load()
    assert.equal(useCompanyStore.getState().currentId, saved === 'b' ? 'b' : 'a')
    assert.equal(useCompanyStore.getState().loaded, true)
  })
}

test('空列表清空选择，接口前缀报错', async () => {
  localStorage.setItem('rt.companyId', 'missing')
  globalThis.fetch = async () => Response.json({ companies: [] })
  await useCompanyStore.getState().load()
  assert.equal(useCompanyStore.getState().currentId, null)
  assert.throws(companyPath, { message: '尚未选择公司' })
})

test('切换写入存储并清空三个公司缓存', () => {
  // 这里只检查清空行为，缓存条目的内容不参与操作。
  useRoundtableStore.setState({ rooms: [{ id: 'r' }] as never, personas: [{ id: 'p' }] as never, templates: [{ id: 't' }] as never })
  useDiscussionMessages.setState({ rooms: { r: [] }, focus: { roomId: 'r', messageId: 'm', bottom: false } })
  useTasksStore.setState({ rooms: { r: emptyRoomTasks }, reviewDiff: { t: undefined } })
  useCompanyStore.getState().select('b')
  assert.equal(localStorage.getItem('rt.companyId'), 'b')
  const { rooms, personas, templates } = useRoundtableStore.getState()
  assert.deepEqual({ rooms, personas, templates }, { rooms: [], personas: [], templates: [] })
  assert.deepEqual(useDiscussionMessages.getState().rooms, {})
  assert.equal(useDiscussionMessages.getState().focus, null)
  assert.deepEqual(useTasksStore.getState().rooms, {})
  assert.deepEqual(useTasksStore.getState().reviewDiff, {})
})

test('删除当前公司切换到剩下的第一家，并发送确认名称', async () => {
  useCompanyStore.setState({ companies: [company('a'), company('b'), company('c')], currentId: 'b' })
  globalThis.fetch = async (path, init) => {
    assert.equal(path, '/api/companies/b')
    assert.equal(init?.method, 'DELETE')
    assert.deepEqual(JSON.parse(init?.body as string), { confirmName: 'b' })
    return new Response(null, { status: 204 })
  }
  await useCompanyStore.getState().remove('b', 'b')
  assert.equal(useCompanyStore.getState().currentId, 'a')
  assert.deepEqual(
    useCompanyStore.getState().companies.map((item) => item.id),
    ['a', 'c'],
  )
})

test('前缀编码公司 ID，存储不可用仍可切换', () => {
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    get() {
      throw new Error('不可用')
    },
  })
  useCompanyStore.getState().select('公司/a b')
  assert.equal(companyPath(), `/api/companies/${encodeURIComponent('公司/a b')}`)
})

test('新建自动选择，重命名更新列表，删除其他公司保持选择', async () => {
  useCompanyStore.setState({ companies: [company('a')], currentId: 'a' })
  globalThis.fetch = async (path, init) => {
    if (init?.method === 'POST') {
      assert.equal(path, '/api/companies')
      assert.deepEqual(JSON.parse(init.body as string), { name: 'b' })
      return Response.json(company('b'), { status: 201 })
    }
    if (init?.method === 'PUT') {
      assert.equal(path, '/api/companies/b')
      assert.deepEqual(JSON.parse(init.body as string), { name: '新名称' })
      return Response.json({ ...company('b'), name: '新名称' })
    }
    return new Response(null, { status: 204 })
  }
  await useCompanyStore.getState().create('b')
  assert.equal(useCompanyStore.getState().currentId, 'b')
  await useCompanyStore.getState().rename('b', '新名称')
  assert.equal(useCompanyStore.getState().companies[1].name, '新名称')
  await useCompanyStore.getState().remove('a', 'a')
  assert.equal(useCompanyStore.getState().currentId, 'b')
})

test('切换后旧公司列表和任务事件响应不能回填缓存', async () => {
  useCompanyStore.getState().select('a')
  const responses: ((response: Response) => void)[] = []
  globalThis.fetch = () => new Promise((resolve) => responses.push(resolve))
  const roomLoad = useRoundtableStore.getState().loadRooms()
  const taskLoad = useTasksStore.getState().loadEvents('r', 't', 'run')
  useCompanyStore.getState().select('b')
  responses[0](Response.json({ rooms: [{ id: 'old' }] }))
  responses[1](Response.json({ events: [{ seq: 1 }] }))
  await Promise.all([roomLoad, taskLoad])
  assert.deepEqual(useRoundtableStore.getState().rooms, [])
  assert.deepEqual(useTasksStore.getState().rooms, {})
})
