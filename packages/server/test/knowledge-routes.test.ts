import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { companyApp } from './helpers/company-app.js'

const DOC = '# 登录\n\n## 超时\n登录接口在弱网下超时是因为网关等待上游 30 秒。\n\n# 支付\n\n## 回调\n支付回调要做幂等。'

test('知识库接口：来源 CRUD、后台索引、检索、状态、取块、事件带 companyId；内置来源不可删；旧公司看不到', async () => {
  const fetchImpl = (async () =>
    new Response('<h1>发布流程</h1><p>发布前跑全部测试。</p>', { headers: { 'content-type': 'text/html' } })) as unknown as typeof fetch
  const { req, json, base, rt, emitted, cid } = await companyApp({ fetchImpl })

  const initial = await (await req(`${base}/knowledge/sources`)).json()
  assert.equal(initial.sources.length, 1)
  assert.equal(initial.sources[0].id, 'meetings')

  const created = await json(`${base}/knowledge/sources`, 'POST', { kind: 'text', name: '手册', text: { content: DOC } })
  assert.equal(created.status, 201)
  const src = await created.json()
  assert.equal(src.indexing, true)
  await rt.knowledge.idle()

  const after = await (await req(`${base}/knowledge/sources/${src.id}`)).json()
  assert.equal(after.indexing, false)
  assert.ok(after.chunkCount >= 1)
  assert.ok(after.lastIndexedAt)

  const status = await (await req(`${base}/knowledge/status`)).json()
  assert.equal(status.chunkCount, after.chunkCount)
  assert.deepEqual(status.indexing, [])
  assert.equal(status.embeddings, false)

  const search = await (await req(`${base}/knowledge/search?q=${encodeURIComponent('登录超时')}&limit=3`)).json()
  assert.ok(search.hits.length >= 1)
  assert.equal(search.hits[0].sourceName, '手册')
  assert.ok(search.hits[0].chunkId.startsWith(`${src.id}::text#`))
  assert.equal((await req(`${base}/knowledge/search`)).status, 400)

  const chunk = await (await req(`${base}/knowledge/chunks/${encodeURIComponent(search.hits[0].chunkId)}`)).json()
  assert.equal(chunk.sourceName, '手册')
  assert.match(chunk.chunk.text, /超时/)
  assert.equal((await req(`${base}/knowledge/chunks/nope`)).status, 404)

  const folder = await mkdtemp(join(tmpdir(), 'rt-kb-route-'))
  await writeFile(join(folder, 'guide.md'), '# 指南\n\n先装 Node。')
  const f = await (await json(`${base}/knowledge/sources`, 'POST', { kind: 'folder', name: '文档', folder: { path: folder } })).json()
  const u = await (
    await json(`${base}/knowledge/sources`, 'POST', { kind: 'url', name: '发布页', url: { href: 'https://example.test/release' } })
  ).json()
  await rt.knowledge.idle()
  assert.equal((await (await req(`${base}/knowledge/sources/${f.id}`)).json()).chunkCount, 1)
  assert.ok((await (await req(`${base}/knowledge/sources/${u.id}`)).json()).url.fetchedAt)

  const renamed = await (await json(`${base}/knowledge/sources/${src.id}`, 'PUT', { name: '产品手册', enabled: false })).json()
  assert.equal(renamed.name, '产品手册')
  assert.equal(renamed.chunkCount, 0)
  assert.equal((await (await req(`${base}/knowledge/search?q=${encodeURIComponent('登录超时')}`)).json()).hits.length, 0)

  assert.equal((await json(`${base}/knowledge/sources/${src.id}/reindex`, 'POST')).status, 202)
  assert.equal((await json(`${base}/knowledge/reindex`, 'POST')).status, 202)
  await rt.knowledge.idle()

  const badKind = await json(`${base}/knowledge/sources`, 'POST', { kind: 'url', name: '缺字段' })
  assert.equal(badKind.status, 400)
  assert.equal((await badKind.json()).code, 'invalid_input')
  const builtin = await json(`${base}/knowledge/sources/meetings`, 'DELETE')
  assert.equal(builtin.status, 409)
  assert.equal((await builtin.json()).code, 'builtin_source')
  assert.equal((await req(`${base}/knowledge/sources/nope`)).status, 404)

  assert.deepEqual(await (await json(`${base}/knowledge/sources/${src.id}`, 'DELETE')).json(), { ok: true })
  assert.equal((await req(`${base}/knowledge/sources/${src.id}`)).status, 404)

  const events = emitted.filter((e) => e.type === 'knowledge:source')
  assert.ok(events.length >= 4)
  assert.ok(events.every((e) => e.companyId === cid && e.roomId === undefined))
  assert.ok(
    events.some(
      (e) => (e.source as { id: string; deleted?: boolean }).id === src.id && (e.source as { deleted?: boolean }).deleted === true,
    ),
  )

  const other = await (await json('/api/companies', 'POST', { name: '别家' })).json()
  const otherSources = await (await req(`/api/companies/${other.id}/knowledge/sources`)).json()
  assert.deepEqual(
    otherSources.sources.map((s: { id: string }) => s.id),
    ['meetings'],
    '别家公司只有自己的内置来源',
  )
})
