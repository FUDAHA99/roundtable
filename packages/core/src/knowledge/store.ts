// 知识库落盘（一家公司一份，位于公司目录的 knowledge/ 下）：
//   sources.json   来源列表
//   chunks.json    块记录（id → 文本与位置），检索命中后取正文用
//   index.json     BM25 倒排索引（Bm25Index.toJSON）
//   vectors.json + vectors.bin   可选的向量索引
// 全部整文件原子重写；坏文件视为空并告警，重建索引即可恢复。
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { writeAtomic } from '../store.js'
import type { SerializedIndex } from './bm25.js'
import { KnowledgeSourceSchema, type ChunkRecord, type KnowledgeSource } from './types.js'

const SourcesFile = z.object({ sources: z.array(KnowledgeSourceSchema) })
const ChunksFile = z.object({
  chunks: z.array(
    z.object({
      id: z.string(),
      sourceId: z.string(),
      docId: z.string(),
      headingPath: z.array(z.string()),
      startLine: z.number().int(),
      endLine: z.number().int(),
      text: z.string(),
    }),
  ),
})

export type SerializedVectors = { version: 1; model: string; dims: number; ids: string[] }

export class KnowledgeStore {
  readonly dir: string
  private readonly warn: (m: string) => void

  constructor(companyDir: string, opts: { warn?: (m: string) => void } = {}) {
    this.dir = join(companyDir, 'knowledge')
    this.warn = opts.warn ?? (() => {})
  }

  private async readJson<T>(name: string, schema: z.ZodType<T>): Promise<T | undefined> {
    try {
      const raw: unknown = JSON.parse(await readFile(join(this.dir, name), 'utf8'))
      const r = schema.safeParse(raw)
      if (r.success) return r.data
      this.warn(`knowledge/${name} 不合法，按空处理：${z.prettifyError(r.error).split('\n')[0]}`)
      return undefined
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') this.warn(`knowledge/${name} 读取失败，按空处理：${(e as Error).message}`)
      return undefined
    }
  }

  private async writeJson(name: string, value: unknown): Promise<void> {
    await mkdir(this.dir, { recursive: true })
    await writeAtomic(join(this.dir, name), JSON.stringify(value) + '\n')
  }

  async loadSources(): Promise<KnowledgeSource[]> {
    return (await this.readJson('sources.json', SourcesFile))?.sources ?? []
  }
  saveSources(sources: KnowledgeSource[]): Promise<void> {
    return this.writeJson('sources.json', { sources })
  }

  async loadChunks(): Promise<ChunkRecord[]> {
    return (await this.readJson('chunks.json', ChunksFile))?.chunks ?? []
  }
  saveChunks(chunks: ChunkRecord[]): Promise<void> {
    return this.writeJson('chunks.json', { chunks })
  }

  async loadIndex(): Promise<SerializedIndex | undefined> {
    return this.readJson(
      'index.json',
      z.custom<SerializedIndex>((v) => !!v && typeof v === 'object' && (v as { version?: unknown }).version === 1),
    )
  }
  saveIndex(index: SerializedIndex): Promise<void> {
    return this.writeJson('index.json', index)
  }

  /** 向量：元信息 JSON + 紧挨着的 Float32 二进制 */
  async loadVectors(): Promise<{ meta: SerializedVectors; data: Float32Array } | undefined> {
    const meta = await this.readJson(
      'vectors.json',
      z.custom<SerializedVectors>((v) => !!v && typeof v === 'object' && (v as { version?: unknown }).version === 1),
    )
    if (!meta) return undefined
    try {
      const buf = await readFile(join(this.dir, 'vectors.bin'))
      const data = new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength))
      if (data.length !== meta.dims * meta.ids.length) {
        this.warn('knowledge/vectors.bin 大小与元信息不符，按空处理')
        return undefined
      }
      return { meta, data }
    } catch {
      return undefined
    }
  }
  async saveVectors(meta: SerializedVectors, data: Float32Array): Promise<void> {
    await mkdir(this.dir, { recursive: true })
    await writeFile(join(this.dir, 'vectors.bin'), Buffer.from(data.buffer, data.byteOffset, data.byteLength))
    await this.writeJson('vectors.json', meta)
  }
}
