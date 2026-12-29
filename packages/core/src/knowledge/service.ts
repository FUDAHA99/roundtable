// 一家公司的知识库服务（v0.2 设计第 7 节）：来源 CRUD、后台索引（串行队列）、检索、给提示词的注入、"过往会议"内置来源。
// 内存里持有 BM25 索引与块记录，每次索引结束整体落盘；启动时从盘上恢复，恢复不了就从块记录重建。
import { z } from 'zod'
import { listRoomExtracts, type RoomExtract } from '../engine/session.js'
import type { Room } from '../engine/types.js'
import type { DataDir } from '../store/data-dir.js'
import { Bm25Index, type SearchHit } from './bm25.js'
import { chunkDocument, chunkMarkdown } from './chunk.js'
import { rrf } from './fuse.js'
import { loadFolderDocs, loadUrlDoc, type LoadedDoc, type LoadLimits } from './loaders.js'
import { formatRetrieval, type Retrieval } from './retrieve.js'
import { KnowledgeStore } from './store.js'
import {
  chunkDocKey,
  KnowledgeError,
  KnowledgeSourceInputSchema,
  KnowledgeSourcePatchSchema,
  MEETINGS_SOURCE_ID,
  type ChunkRecord,
  type KnowledgeHit,
  type KnowledgeSource,
  type KnowledgeSourceView,
  type KnowledgeStatus,
} from './types.js'
import { VectorIndex, type Embedder } from './vectors.js'

export type KnowledgeEvent = { type: 'source'; source: KnowledgeSourceView }

export type KnowledgeServiceDeps = {
  /** 公司目录（knowledge/ 建在它下面） */
  companyDir: string
  /** 读房间与会话，用于"过往会议"来源 */
  data: DataDir
  fetchImpl?: typeof fetch
  /** 每次索引 / 检索时取一次；返回 undefined 表示只用 BM25 */
  embedder?: () => Promise<Embedder | undefined> | Embedder | undefined
  limits?: Partial<LoadLimits>
  now?: () => Date
  newId?: () => string
  log?: (m: string) => void
  onEvent?: (e: KnowledgeEvent) => void
}

const EMBED_BATCH = 64

export class KnowledgeService {
  private readonly store: KnowledgeStore
  private readonly now: () => Date
  private readonly newId: () => string
  private readonly log: (m: string) => void
  private sources: KnowledgeSource[] = []
  private readonly chunks = new Map<string, ChunkRecord>()
  private bm25 = new Bm25Index()
  private vectors: VectorIndex | undefined
  private readonly indexing = new Set<string>()
  private chain: Promise<unknown> = Promise.resolve()
  private ready = false

  constructor(private readonly deps: KnowledgeServiceDeps) {
    this.now = deps.now ?? (() => new Date())
    this.newId = deps.newId ?? (() => Math.random().toString(36).slice(2, 12))
    this.log = deps.log ?? (() => {})
    this.store = new KnowledgeStore(deps.companyDir, { warn: this.log })
  }

  // ---------- 启动 ----------

  async init(): Promise<void> {
    if (this.ready) return
    this.sources = await this.store.loadSources()
    if (!this.sources.some((s) => s.id === MEETINGS_SOURCE_ID)) {
      const stamp = this.now().toISOString()
      this.sources.unshift({
        id: MEETINGS_SOURCE_ID,
        kind: 'meetings',
        name: '过往会议',
        enabled: true,
        chunkCount: 0,
        createdAt: stamp,
        updatedAt: stamp,
      })
      await this.store.saveSources(this.sources)
    }
    for (const c of await this.store.loadChunks()) this.chunks.set(c.id, c)
    const index = await this.store.loadIndex()
    if (index) {
      try {
        this.bm25 = Bm25Index.fromJSON(index)
      } catch (e) {
        this.log(`BM25 索引读取失败，从块记录重建：${(e as Error).message}`)
        this.rebuildBm25()
      }
    } else if (this.chunks.size > 0) this.rebuildBm25()
    const vectors = await this.store.loadVectors()
    if (vectors) this.vectors = VectorIndex.deserialize(vectors.meta, vectors.data)
    this.ready = true
  }

  private rebuildBm25(): void {
    this.bm25 = new Bm25Index()
    for (const c of this.chunks.values()) this.bm25.add({ id: c.id, text: indexText(c) })
  }

  // ---------- 来源 ----------

  private view(s: KnowledgeSource): KnowledgeSourceView {
    return { ...s, indexing: this.indexing.has(s.id) }
  }

  listSources(): KnowledgeSourceView[] {
    return [...this.sources]
      .sort((a, b) =>
        a.id === MEETINGS_SOURCE_ID
          ? -1
          : b.id === MEETINGS_SOURCE_ID
            ? 1
            : a.createdAt < b.createdAt
              ? -1
              : a.createdAt > b.createdAt
                ? 1
                : 0,
      )
      .map((s) => this.view(s))
  }

  getSource(id: string): KnowledgeSourceView | undefined {
    const s = this.sources.find((x) => x.id === id)
    return s ? this.view(s) : undefined
  }

  private mustSource(id: string): KnowledgeSource {
    const s = this.sources.find((x) => x.id === id)
    if (!s) throw new KnowledgeError('source_not_found', '没有这个知识来源')
    return s
  }

  private emit(source: KnowledgeSource, extra: { deleted?: true } = {}): void {
    this.deps.onEvent?.({ type: 'source', source: { ...this.view(source), ...extra } })
  }

  /** 新建来源并在后台开始索引 */
  async createSource(input: unknown): Promise<KnowledgeSourceView> {
    const r = KnowledgeSourceInputSchema.safeParse(input)
    if (!r.success) throw new KnowledgeError('invalid_input', z.prettifyError(r.error))
    const stamp = this.now().toISOString()
    const source: KnowledgeSource = {
      id: this.newId(),
      kind: r.data.kind,
      name: r.data.name,
      folder: r.data.folder,
      url: r.data.url,
      text: r.data.text,
      enabled: r.data.enabled ?? true,
      chunkCount: 0,
      createdAt: stamp,
      updatedAt: stamp,
    }
    this.sources.push(source)
    await this.store.saveSources(this.sources)
    if (source.enabled) this.schedule(source.id)
    this.emit(source)
    return this.view(source)
  }

  async updateSource(id: string, patch: unknown): Promise<KnowledgeSourceView> {
    const source = this.mustSource(id)
    const r = KnowledgeSourcePatchSchema.safeParse(patch)
    if (!r.success) throw new KnowledgeError('invalid_input', z.prettifyError(r.error))
    const p = r.data
    if (source.kind === MEETINGS_SOURCE_ID && (p.folder || p.url || p.text))
      throw new KnowledgeError('invalid_input', '"过往会议"来源的内容由系统维护，只能改名或启停')
    const contentField = source.kind === 'folder' ? 'folder' : source.kind === 'url' ? 'url' : source.kind === 'text' ? 'text' : undefined
    const contentChanged = !!contentField && p[contentField] !== undefined
    const wasEnabled = source.enabled
    if (p.name !== undefined) source.name = p.name
    if (p.enabled !== undefined) source.enabled = p.enabled
    if (contentField === 'folder' && p.folder) source.folder = p.folder
    if (contentField === 'url' && p.url) source.url = { href: p.url.href }
    if (contentField === 'text' && p.text) source.text = p.text
    source.updatedAt = this.now().toISOString()
    if (!source.enabled) {
      this.removeChunks((c) => c.sourceId === id)
      source.chunkCount = 0
      await this.persist()
    } else {
      await this.store.saveSources(this.sources)
      if (contentChanged || !wasEnabled) this.schedule(id)
    }
    this.emit(source)
    return this.view(source)
  }

  async deleteSource(id: string): Promise<void> {
    const source = this.mustSource(id)
    if (source.id === MEETINGS_SOURCE_ID) throw new KnowledgeError('builtin_source', '"过往会议"是内置来源，不能删除，可以停用')
    this.sources = this.sources.filter((s) => s.id !== id)
    this.removeChunks((c) => c.sourceId === id)
    await this.persist()
    this.emit(source, { deleted: true })
  }

  // ---------- 索引 ----------

  /** 重建某个来源，或全部启用的来源；返回的 promise 在这批索引完成后兑现 */
  reindex(id?: string): Promise<void> {
    if (id) {
      this.mustSource(id)
      return this.schedule(id)
    }
    const all = this.sources.filter((s) => s.enabled).map((s) => this.schedule(s.id))
    return Promise.all(all).then(() => undefined)
  }

  private schedule(id: string): Promise<void> {
    const source = this.sources.find((s) => s.id === id)
    if (!source) return Promise.resolve()
    if (!this.indexing.has(id)) {
      this.indexing.add(id)
      this.emit(source)
    }
    const step = this.chain.then(() => this.indexOne(id))
    this.chain = step.then(
      () => undefined,
      () => undefined,
    )
    return step
  }

  private async indexOne(id: string): Promise<void> {
    const source = this.sources.find((s) => s.id === id)
    if (!source) {
      this.indexing.delete(id)
      return
    }
    try {
      const docs = await this.loadDocs(source)
      this.removeChunks((c) => c.sourceId === id)
      const records: ChunkRecord[] = []
      for (const doc of docs) {
        for (const ch of chunkDocument(doc.text, { sourceId: chunkDocKey(id, doc.docId), docId: doc.docId })) {
          records.push({
            id: ch.id,
            sourceId: id,
            docId: doc.docId,
            headingPath: ch.headingPath,
            startLine: ch.startLine,
            endLine: ch.endLine,
            text: ch.text,
          })
        }
      }
      this.addChunks(records)
      await this.embedChunks(records)
      const stamp = this.now().toISOString()
      source.chunkCount = records.length
      source.lastIndexedAt = stamp
      source.updatedAt = stamp
      source.error = undefined
      if (source.kind === 'url' && source.url) source.url = { ...source.url, fetchedAt: stamp }
      await this.persist()
      this.log(`知识来源「${source.name}」索引完成：${docs.length} 篇、${records.length} 块`)
    } catch (e) {
      // 失败就清掉这个来源的旧块：内容配置改了却还留着旧资料会误导发言；用户修好后再重建
      this.removeChunks((c) => c.sourceId === id)
      source.chunkCount = 0
      source.error = (e as Error).message
      source.updatedAt = this.now().toISOString()
      await this.persist().catch((err: unknown) => this.log(`知识来源「${source.name}」保存索引失败状态出错：${(err as Error).message}`))
      this.log(`知识来源「${source.name}」索引失败：${source.error}`)
    } finally {
      this.indexing.delete(id)
      this.emit(source)
    }
  }

  private async loadDocs(source: KnowledgeSource): Promise<LoadedDoc[]> {
    switch (source.kind) {
      case 'folder':
        if (!source.folder) throw new Error('缺少文件夹配置')
        return loadFolderDocs(source.folder, { limits: this.deps.limits, warn: this.log })
      case 'url':
        if (!source.url) throw new Error('缺少网址配置')
        return [await loadUrlDoc(source.url.href, { fetchImpl: this.deps.fetchImpl, limits: this.deps.limits })]
      case 'text':
        return [{ docId: 'text', text: source.text?.content ?? '' }]
      case 'meetings':
        return this.meetingDocs()
    }
  }

  private async meetingDocs(): Promise<LoadedDoc[]> {
    const docs: LoadedDoc[] = []
    for (const room of await this.deps.data.listRooms()) {
      for (const extract of await listRoomExtracts(this.deps.data, room.id)) {
        docs.push({ docId: meetingDocId(room.id, extract.sessionId), text: renderMeetingDoc(room, extract) })
      }
    }
    return docs
  }

  /** 一轮提取完成后追加（或替换）这场会的文档；不重建整个来源 */
  appendMeeting(room: Pick<Room, 'id' | 'title' | 'topic'>, extract: RoomExtract): Promise<void> {
    const source = this.sources.find((s) => s.id === MEETINGS_SOURCE_ID)
    if (!source || !source.enabled) return Promise.resolve()
    const docId = meetingDocId(room.id, extract.sessionId)
    const step = this.chain.then(async () => {
      const prefix = `${chunkDocKey(MEETINGS_SOURCE_ID, docId)}#`
      this.removeChunks((c) => c.id.startsWith(prefix))
      const records = chunkMarkdown(renderMeetingDoc(room, extract), { sourceId: chunkDocKey(MEETINGS_SOURCE_ID, docId) }).map((ch) => ({
        id: ch.id,
        sourceId: MEETINGS_SOURCE_ID,
        docId,
        headingPath: ch.headingPath,
        startLine: ch.startLine,
        endLine: ch.endLine,
        text: ch.text,
      }))
      this.addChunks(records)
      await this.embedChunks(records).catch((e: Error) => this.log(`会议向量化失败：${e.message}`))
      const stamp = this.now().toISOString()
      source.chunkCount = [...this.chunks.values()].filter((c) => c.sourceId === MEETINGS_SOURCE_ID).length
      source.lastIndexedAt = stamp
      source.updatedAt = stamp
      await this.persist()
      this.emit(source)
    })
    this.chain = step.catch((e: Error) => this.log(`追加会议到知识库失败：${e.message}`))
    return step
  }

  private addChunks(records: ChunkRecord[]): void {
    for (const rec of records) {
      this.chunks.set(rec.id, rec)
      this.bm25.add({ id: rec.id, text: indexText(rec) })
    }
  }

  private removeChunks(pred: (c: ChunkRecord) => boolean): void {
    for (const c of [...this.chunks.values()]) {
      if (!pred(c)) continue
      this.chunks.delete(c.id)
      this.bm25.remove(c.id)
      this.vectors?.remove(c.id)
    }
  }

  private async resolveEmbedder(): Promise<Embedder | undefined> {
    const e = this.deps.embedder
    if (!e) return undefined
    return e()
  }

  private async embedChunks(records: ChunkRecord[]): Promise<void> {
    const embedder = await this.resolveEmbedder()
    if (!embedder) {
      this.vectors = undefined
      return
    }
    if (!this.vectors || this.vectors.model !== embedder.model) this.vectors = new VectorIndex(embedder.model)
    for (let i = 0; i < records.length; i += EMBED_BATCH) {
      const batch = records.slice(i, i + EMBED_BATCH)
      const vecs = await embedder.embed(batch.map((r) => indexText(r)))
      batch.forEach((r, j) => this.vectors!.add(r.id, vecs[j]!))
    }
  }

  private async persist(): Promise<void> {
    await this.store.saveChunks([...this.chunks.values()])
    await this.store.saveIndex(this.bm25.toJSON())
    await this.store.saveSources(this.sources)
    if (this.vectors && this.vectors.size > 0) {
      const { meta, data } = this.vectors.serialize()
      await this.store.saveVectors(meta, data)
    }
  }

  /** 等排队中的索引全部结束（测试与关闭时用） */
  async idle(): Promise<void> {
    await this.chain
  }

  // ---------- 检索 ----------

  async search(query: string, limit = 10): Promise<KnowledgeHit[]> {
    if (!query.trim() || limit <= 0) return []
    const enabled = new Set(this.sources.filter((s) => s.enabled).map((s) => s.id))
    const names = new Map(this.sources.map((s) => [s.id, s.name]))
    const pool = Math.max(limit * 3, 20)
    let ranked: SearchHit[] = this.bm25.search(query, pool)
    if (this.vectors && this.vectors.size > 0) {
      try {
        const embedder = await this.resolveEmbedder()
        if (embedder && embedder.model === this.vectors.model) {
          const [q] = await embedder.embed([query])
          if (q) ranked = rrf([ranked, this.vectors.search(q, pool)])
        }
      } catch (e) {
        this.log(`向量检索失败，只用 BM25：${(e as Error).message}`)
      }
    }
    const out: KnowledgeHit[] = []
    for (const hit of ranked) {
      const c = this.chunks.get(hit.id)
      if (!c || !enabled.has(c.sourceId)) continue
      out.push({ ...c, sourceName: names.get(c.sourceId) ?? c.sourceId, score: hit.score })
      if (out.length >= limit) break
    }
    return out
  }

  /** 给提示词用：命中排成一段文字 + 引用列表 */
  async retrieve(query: string, opts: { limit?: number; maxChars?: number; title?: string } = {}): Promise<Retrieval> {
    const hits = await this.search(query, opts.limit ?? 6)
    return formatRetrieval(hits, { maxChars: opts.maxChars ?? 2000, title: opts.title })
  }

  getChunk(chunkId: string): { chunk: ChunkRecord; sourceName: string } | undefined {
    const chunk = this.chunks.get(chunkId)
    if (!chunk) return undefined
    return { chunk, sourceName: this.sources.find((s) => s.id === chunk.sourceId)?.name ?? chunk.sourceId }
  }

  status(): KnowledgeStatus {
    const stamps = this.sources
      .map((s) => s.lastIndexedAt)
      .filter((x): x is string => !!x)
      .sort()
    return {
      chunkCount: this.chunks.size,
      indexing: [...this.indexing],
      lastIndexedAt: stamps.at(-1),
      embeddings: !!this.vectors && this.vectors.size > 0,
    }
  }
}

/** 标题路径也参与索引：查询词经常就是标题里的词 */
function indexText(c: ChunkRecord): string {
  return c.headingPath.length > 0 ? `${c.headingPath.join(' ')}\n${c.text}` : c.text
}

export function meetingDocId(roomId: string, sessionId: string): string {
  return `${roomId}/${sessionId}`
}

/** 一场会的提取结果 → 知识库文档 */
export function renderMeetingDoc(room: Pick<Room, 'title' | 'topic'>, extract: RoomExtract): string {
  const date = extract.extracted_at.slice(0, 10)
  const list = (items: string[]) => (items.length > 0 ? items.map((x) => `- ${x}`).join('\n') : '无')
  const actions =
    extract.action_items.length > 0
      ? extract.action_items.map((a) => `- ${a.title}（${a.owner_role || '未指定'}，${a.priority}）：${a.description}`).join('\n')
      : '无'
  return [
    `# ${room.title}（${date}）`,
    room.topic.trim() ? `议题：${room.topic.trim()}` : '',
    `## 摘要\n${extract.summary}`,
    `## 决议\n${list(extract.decisions)}`,
    `## 分歧\n${list(extract.disagreements)}`,
    `## 待定\n${list(extract.open_questions)}`,
    `## 行动项\n${actions}`,
  ]
    .filter((s) => s.length > 0)
    .join('\n\n')
}
