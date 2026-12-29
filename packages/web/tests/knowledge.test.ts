import assert from 'node:assert/strict'
import test, { afterEach, beforeEach } from 'node:test'
import type { KnowledgeSource, KnowledgeStatus } from '../src/api/types'
import { useCompanyStore } from '../src/stores/company'
import { useKnowledgeStore } from '../src/stores/knowledge'

const originalFetch = globalThis.fetch
const store = () => useKnowledgeStore.getState()
const source = (id: string, patch: Partial<KnowledgeSource> = {}): KnowledgeSource => ({
  id,
  kind: 'text',
  name: id,
  text: { content: '资料' },
  enabled: true,
  indexing: false,
  chunkCount: 2,
  createdAt: '2026-09-30T00:00:00Z',
  updatedAt: '2026-09-30T00:00:00Z',
  ...patch,
})
const status: KnowledgeStatus = { chunkCount: 2, indexing: [], embeddings: false }
const event = (value: KnowledgeSource & { deleted?: boolean }) => ({ type: 'knowledge:source', companyId: 'company-a', source: value })

beforeEach(() => {
  useCompanyStore.setState({ currentId: 'company-a' })
  store().reset()
})
afterEach(() => {
  globalThis.fetch = originalFetch
  store().reset()
})

test('fromPreset 使用公司路径并合并返回的来源', async () => {
  const result = source('preset')
  store().applyEvents([event(source('existing'))])
  globalThis.fetch = async (path, init) => {
    assert.equal(path, '/api/companies/company-a/knowledge/sources/from-preset')
    assert.equal(init?.method, 'POST')
    assert.deepEqual(JSON.parse(String(init?.body)), { source: 'tools', index: 2 })
    return Response.json(result, { status: 201 })
  }
  assert.deepEqual(await store().fromPreset('tools', 2), result)
  assert.deepEqual(
    store().sources.map((item) => item.id),
    ['existing', 'preset'],
  )
})

test('fromPreset 不回填切换公司前的来源', async () => {
  let respond!: (response: Response) => void
  globalThis.fetch = () =>
    new Promise((resolve) => {
      respond = resolve
    })
  const pending = store().fromPreset('tools', 0)
  useCompanyStore.getState().select('company-b')
  respond(Response.json(source('preset'), { status: 201 }))
  await pending
  assert.deepEqual(store().sources, [])
})

test('load 合并来源和状态，内置会议排最前', async () => {
  const paths: string[] = []
  const sources = [source('text'), source('meetings', { kind: 'meetings' })]
  globalThis.fetch = async (path) => {
    paths.push(String(path))
    return Response.json(String(path).endsWith('/status') ? status : { sources })
  }
  await store().load()
  assert.deepEqual(paths.sort(), ['/api/companies/company-a/knowledge/sources', '/api/companies/company-a/knowledge/status'])
  assert.deepEqual(
    store().sources.map((item) => item.id),
    ['meetings', 'text'],
  )
  assert.deepEqual(store().status, status)
  assert.equal(store().loading, false)
  assert.equal(store().error, '')
})

test('applyEvents 插入新来源并更新索引统计', () => {
  useKnowledgeStore.setState({ status })
  store().applyEvents([event(source('a', { indexing: true }))])
  assert.equal(store().sources[0].id, 'a')
  assert.deepEqual(store().status?.indexing, ['a'])
  assert.equal(store().status?.chunkCount, 2)
})

test('applyEvents 仅接受不早于已有 updatedAt 的来源', () => {
  store().applyEvents([event(source('a')), event(source('a', { name: '新资料', updatedAt: '2026-09-30T01:00:00Z' })), event(source('a'))])
  assert.equal(store().sources.length, 1)
  assert.equal(store().sources[0].name, '新资料')
})

test('applyEvents 删除来源，迟到的旧事件不能恢复它', () => {
  store().applyEvents([
    event(source('a')),
    event({ ...source('a', { updatedAt: '2026-09-30T01:00:00Z' }), deleted: true }),
    event(source('a')),
  ])
  assert.deepEqual(store().sources, [])
})

test('applyEvents 忽略无关事件和其他公司的事件', () => {
  store().applyEvents([
    { type: 'engine:status', source: source('a') },
    { ...event(source('b')), companyId: 'company-b' },
  ])
  assert.deepEqual(store().sources, [])
})

test('search 编码检索词并带上 limit，默认 6 条', async () => {
  const paths: string[] = []
  const hits = [
    { chunkId: 'a', sourceId: 'b', sourceName: '资料', headingPath: ['标题'], startLine: 1, endLine: 2, text: '正文', score: 1.25 },
  ]
  globalThis.fetch = async (path) => {
    paths.push(String(path))
    return Response.json({ hits })
  }
  assert.deepEqual(await store().search('中文 &?#', 3), hits)
  await store().search('词')
  assert.deepEqual(paths, [
    `/api/companies/company-a/knowledge/search?q=${encodeURIComponent('中文 &?#')}&limit=3`,
    `/api/companies/company-a/knowledge/search?q=${encodeURIComponent('词')}&limit=6`,
  ])
})

test('remove 成功后从列表移除并更新统计', async () => {
  useKnowledgeStore.setState({ sources: [source('a/b')], status })
  globalThis.fetch = async (path, init) => {
    assert.equal(path, '/api/companies/company-a/knowledge/sources/a%2Fb')
    assert.equal(init?.method, 'DELETE')
    return Response.json({ ok: true })
  }
  await store().remove('a/b')
  assert.deepEqual(store().sources, [])
  assert.equal(store().status?.chunkCount, 0)
})

test('remove 失败不移除来源', async () => {
  useKnowledgeStore.setState({ sources: [source('meetings', { kind: 'meetings' })] })
  globalThis.fetch = async () => Response.json({ code: 'builtin_source' }, { status: 409 })
  await assert.rejects(store().remove('meetings'))
  assert.equal(store().sources.length, 1)
})

test('加载期间的索引事件和删除不被旧列表覆盖', async () => {
  let respond!: (response: Response) => void
  globalThis.fetch = async (path) =>
    String(path).endsWith('/status')
      ? Response.json(status)
      : new Promise((resolve) => {
          respond = resolve
        })
  const pending = store().load()
  store().applyEvents([
    event(source('a', { indexing: true, updatedAt: '2026-09-30T01:00:00Z' })),
    event({ ...source('deleted'), deleted: true }),
  ])
  respond(Response.json({ sources: [source('a'), source('history'), source('deleted')] }))
  await pending
  assert.deepEqual(
    store()
      .sources.map((item) => item.id)
      .sort(),
    ['a', 'history'],
  )
  assert.deepEqual(store().status?.indexing, ['a'])
})

test('切公司 reset 清空状态且阻止旧加载和修改回填', async () => {
  const responses: ((response: Response) => void)[] = []
  globalThis.fetch = () => new Promise((resolve) => responses.push(resolve))
  const pendingLoad = store().load()
  const pendingUpdate = store().update('a', { name: '旧公司' })
  useCompanyStore.getState().select('company-b')
  responses[0](Response.json({ sources: [source('a')] }))
  responses[1](Response.json(status))
  responses[2](Response.json(source('a')))
  await Promise.all([pendingLoad, pendingUpdate])
  assert.deepEqual(store().sources, [])
  assert.equal(store().status, null)
  assert.equal(store().loading, false)
  assert.equal(store().error, '')
})

test('load 失败显示错误并结束加载', async () => {
  globalThis.fetch = async () => Response.json({ message: '加载失败' }, { status: 500 })
  await store().load()
  assert.equal(store().error, '加载失败')
  assert.equal(store().loading, false)
})

test('create、update 与单个及全部重建遵循接口契约', async () => {
  const requests: { path: string; method?: string; body: unknown }[] = []
  globalThis.fetch = async (path, init) => {
    requests.push({ path: String(path), method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : null })
    return Response.json(String(path).endsWith('/reindex') ? { ok: true } : source('a/b'))
  }
  await store().create({ kind: 'text', name: '资料', text: { content: '正文' } })
  await store().update('a/b', { enabled: false })
  await store().reindex('a/b')
  await store().reindex()
  assert.deepEqual(requests, [
    { path: '/api/companies/company-a/knowledge/sources', method: 'POST', body: { kind: 'text', name: '资料', text: { content: '正文' } } },
    { path: '/api/companies/company-a/knowledge/sources/a%2Fb', method: 'PUT', body: { enabled: false } },
    { path: '/api/companies/company-a/knowledge/sources/a%2Fb/reindex', method: 'POST', body: null },
    { path: '/api/companies/company-a/knowledge/reindex', method: 'POST', body: null },
  ])
})
