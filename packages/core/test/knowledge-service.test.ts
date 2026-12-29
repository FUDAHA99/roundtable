import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { RoomExtract } from '../src/engine/session.js'
import { KnowledgeService, renderMeetingDoc, type KnowledgeEvent } from '../src/knowledge/service.js'
import { KnowledgeError, MEETINGS_SOURCE_ID } from '../src/knowledge/types.js'
import { DataDir } from '../src/store/data-dir.js'
import { EXTRACT_FILE, writeAtomic } from '../src/store.js'

async function setup(
  opts: { fetchImpl?: typeof fetch; embedder?: () => { model: string; embed(t: string[]): Promise<number[][]> } | undefined } = {},
) {
  const companyDir = await mkdtemp(join(tmpdir(), 'rt-kb-'))
  const data = new DataDir(companyDir, { warn: () => {} })
  await data.init()
  const events: KnowledgeEvent[] = []
  let tick = 0
  const make = () =>
    new KnowledgeService({
      companyDir,
      data,
      fetchImpl: opts.fetchImpl,
      embedder: opts.embedder,
      now: () => new Date(Date.UTC(2026, 8, 30, 12, 0, tick++)),
      newId: () => `s${++tick}`,
      onEvent: (e) => events.push(e),
    })
  const kb = make()
  await kb.init()
  return { companyDir, data, kb, events, make }
}

const DOC = `# 登录

## 超时
登录接口在弱网下超时是因为网关等待上游 30 秒。建议客户端 10 秒重试一次。

## 密码
密码规则：至少 8 位，含数字。

# 支付

## 回调
支付回调要做幂等，按订单号去重。`

test('文本来源：新建即后台索引，可检索，检索结果带来源名与标题路径；停用后清空块，删除后 404', async () => {
  const { kb, events } = await setup()
  assert.deepEqual(
    kb.listSources().map((s) => s.id),
    [MEETINGS_SOURCE_ID],
    '内置的过往会议来源',
  )
  const created = await kb.createSource({ kind: 'text', name: '产品说明', text: { content: DOC } })
  assert.equal(created.indexing, true)
  await kb.idle()
  const src = kb.getSource(created.id)!
  assert.equal(src.indexing, false)
  assert.ok(src.chunkCount >= 1)
  assert.equal(src.error, undefined)
  assert.ok(src.lastIndexedAt)

  const hits = await kb.search('登录超时')
  assert.ok(hits.length > 0)
  assert.equal(hits[0].sourceName, '产品说明')
  assert.match(hits[0].text, /超时/)
  assert.ok(hits[0].headingPath.includes('登录') || hits[0].text.includes('登录'))

  const chunk = kb.getChunk(hits[0].id)
  assert.equal(chunk?.sourceName, '产品说明')
  assert.equal(kb.status().chunkCount, src.chunkCount)
  assert.deepEqual(kb.status().indexing, [])

  await kb.updateSource(created.id, { enabled: false })
  assert.equal(kb.getSource(created.id)?.chunkCount, 0)
  assert.deepEqual(await kb.search('登录超时'), [])

  await kb.updateSource(created.id, { enabled: true })
  await kb.idle()
  assert.ok((await kb.search('登录超时')).length > 0, '重新启用后重建索引')

  await kb.deleteSource(created.id)
  assert.equal(kb.getSource(created.id), undefined)
  assert.deepEqual(await kb.search('登录超时'), [])
  assert.ok(events.some((e) => e.source.id === created.id && e.source.deleted === true))
  await assert.rejects(kb.deleteSource(MEETINGS_SOURCE_ID), (e: KnowledgeError) => e.code === 'builtin_source')
  await assert.rejects(kb.updateSource('nope', { name: 'x' }), (e: KnowledgeError) => e.code === 'source_not_found')
  await assert.rejects(kb.createSource({ kind: 'url', name: '缺字段' }), (e: KnowledgeError) => e.code === 'invalid_input')
})

test('文件夹与网址来源：索引、错误记录、内容改动触发重建；重启后从盘上恢复', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'rt-kb-docs-'))
  await mkdir(join(folder, 'node_modules', 'x'), { recursive: true })
  await writeFile(join(folder, 'install.md'), '# 安装\n\n先装 Node 22，再运行 npm install。')
  await writeFile(join(folder, 'node_modules', 'x', 'README.md'), '# 不该进索引\n卡车')
  const fetchImpl = (async (url: string | URL | Request) =>
    String(url).includes('bad')
      ? new Response('x', { status: 500 })
      : new Response('<h1>发布流程</h1><p>发布前跑全部测试。</p>', { headers: { 'content-type': 'text/html' } })) as unknown as typeof fetch
  const { kb, make, companyDir } = await setup({ fetchImpl })

  const f = await kb.createSource({ kind: 'folder', name: '文档', folder: { path: folder } })
  const u = await kb.createSource({ kind: 'url', name: '发布页', url: { href: 'https://example.test/release' } })
  const bad = await kb.createSource({ kind: 'url', name: '坏链接', url: { href: 'https://example.test/bad' } })
  await kb.idle()
  assert.ok((await kb.search('安装 Node')).some((h) => h.sourceId === f.id))
  assert.equal((await kb.search('卡车')).length, 0, 'node_modules 被剪掉')
  assert.ok((await kb.search('发布 测试')).some((h) => h.sourceId === u.id))
  assert.ok(kb.getSource(u.id)?.url?.fetchedAt)
  assert.match(kb.getSource(bad.id)?.error ?? '', /HTTP 500/)
  assert.equal(kb.getSource(bad.id)?.chunkCount, 0)

  await kb.updateSource(f.id, { folder: { path: join(folder, 'nope'), include: ['*.md'], exclude: [] } })
  await kb.idle()
  assert.match(kb.getSource(f.id)?.error ?? '', /不存在/)
  assert.equal(kb.getSource(f.id)?.chunkCount, 0, '重建失败时旧块已清掉')

  // 重启：来源、块、索引都从盘上恢复
  assert.ok((await stat(join(companyDir, 'knowledge', 'index.json'))).isFile())
  const kb2 = make()
  await kb2.init()
  assert.equal(kb2.listSources().length, 4)
  assert.ok((await kb2.search('发布 测试')).some((h) => h.sourceId === u.id))
  assert.equal(kb2.status().embeddings, false)
})

test('过往会议：提取结果追加为文档并可检索；重建来源时从会话目录读回', async () => {
  const { kb, data } = await setup()
  const room = await data.saveRoom({
    id: 'r1',
    title: '支付方案讨论',
    topic: '支付回调怎么做',
    personaIds: [],
    mode: 'round_robin',
    budget: { maxSteps: 24, maxStepsPerPersona: 6, rounds: 2, contextChars: 24000 },
    status: 'ended',
    createdAt: '2026-09-30T00:00:00Z',
    updatedAt: '2026-09-30T00:00:00Z',
  })
  const { sessionId, dir } = await data.createSession(room.id, room.title)
  const extract: RoomExtract = {
    roomId: room.id,
    turnId: 't1',
    sessionId,
    summary: '讨论了支付回调的幂等方案。',
    decisions: ['回调按订单号去重'],
    disagreements: [],
    open_questions: ['是否要重试队列'],
    action_items: [
      {
        id: 'a1',
        title: '实现回调幂等',
        description: '按订单号去重并记录',
        rationale: '避免重复入账',
        owner_role: '后端工程师',
        priority: 'high',
      },
    ],
    model: 'fake',
    extracted_at: '2026-09-30T12:00:00.000Z',
  }
  await writeAtomic(join(dir, EXTRACT_FILE), JSON.stringify(extract))

  await kb.appendMeeting(room, extract)
  const hits = await kb.search('回调 幂等')
  assert.ok(hits.length > 0)
  assert.equal(hits[0].sourceId, MEETINGS_SOURCE_ID)
  assert.equal(hits[0].sourceName, '过往会议')
  assert.equal(hits[0].docId, `${room.id}/${sessionId}`)
  const before = kb.getSource(MEETINGS_SOURCE_ID)!.chunkCount
  assert.ok(before > 0)

  await kb.appendMeeting(room, { ...extract, summary: '改了摘要' })
  assert.equal(kb.getSource(MEETINGS_SOURCE_ID)!.chunkCount, before, '同一场会替换而非累加')

  await kb.reindex(MEETINGS_SOURCE_ID)
  assert.ok((await kb.search('回调 幂等')).length > 0, '从会话目录重建后仍可检索')
  const doc = renderMeetingDoc(room, extract)
  assert.match(doc, /^# 支付方案讨论（2026-09-30）/)
  assert.match(doc, /## 行动项\n- 实现回调幂等（后端工程师，high）/)
})

test('retrieve：按预算装入命中、产出引用；可选向量融合', async () => {
  const embed = async (texts: string[]) => texts.map((t) => [t.includes('支付') ? 1 : 0, t.includes('登录') ? 1 : 0, 0.1])
  const { kb } = await setup({ embedder: () => ({ model: 'fake-embed', embed }) })
  await kb.createSource({ kind: 'text', name: '手册', text: { content: DOC } })
  await kb.idle()
  assert.equal(kb.status().embeddings, true)
  const r = await kb.retrieve('支付回调', { limit: 3, maxChars: 400 })
  assert.match(r.text, /^相关资料/)
  assert.match(r.text, /\[1\] 手册 › /)
  assert.ok(r.refs.length >= 1 && r.refs.length <= 3)
  assert.equal(r.refs[0].sourceName, '手册')
  assert.ok(r.refs.every((x) => x.chunkId.startsWith(`${r.refs[0].sourceId}::text#`)))
  assert.ok([...r.text].length <= 400 + 50)
  assert.deepEqual(await kb.retrieve('   ').then((x) => x.refs), [])

  const chunksFile = JSON.parse(await readFile(join(kb['store'].dir, 'chunks.json'), 'utf8')) as { chunks: unknown[] }
  assert.ok(chunksFile.chunks.length > 0)
  assert.ok((await stat(join(kb['store'].dir, 'vectors.bin'))).isFile())
})
