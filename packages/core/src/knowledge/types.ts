// 知识库的数据类型（v0.2 设计第 7 节）：来源、块记录、命中、引用。纯类型与 zod，不依赖其他模块。
import { z } from 'zod'

const IsoDate = z.string().min(1)

export const KnowledgeSourceKindSchema = z.enum(['folder', 'url', 'text', 'meetings'])
export type KnowledgeSourceKind = z.infer<typeof KnowledgeSourceKindSchema>

/** 每家公司自动有一个"过往会议"来源，不可删 */
export const MEETINGS_SOURCE_ID = 'meetings'

/** 文件夹来源默认只收人写给人看的东西；代码 agent 自己会读 */
export const DEFAULT_INCLUDE = ['**/*.md', '**/*.mdx', '**/*.txt', '**/README*']
export const DEFAULT_EXCLUDE = ['**/node_modules/**', '**/.git/**', '**/dist/**', '**/build/**', '**/.roundtable/**']

export const FolderConfigSchema = z.object({
  path: z.string().min(1, '文件夹路径不能为空'),
  include: z.array(z.string().min(1)).default(DEFAULT_INCLUDE),
  exclude: z.array(z.string().min(1)).default(DEFAULT_EXCLUDE),
})
export const UrlConfigSchema = z.object({
  href: z.string().url('网址不合法'),
  fetchedAt: IsoDate.optional(),
  etag: z.string().optional(),
})
export const TextConfigSchema = z.object({
  content: z.string().max(1_000_000, '文本最多 1 MB'),
})

export const KnowledgeSourceSchema = z.object({
  id: z.string().min(1),
  kind: KnowledgeSourceKindSchema,
  name: z.string().trim().min(1, '名称不能为空').max(120),
  folder: FolderConfigSchema.optional(),
  url: UrlConfigSchema.optional(),
  text: TextConfigSchema.optional(),
  enabled: z.boolean().default(true),
  lastIndexedAt: IsoDate.optional(),
  chunkCount: z.number().int().min(0).default(0),
  /** 上次索引的错误（拿不到网址、目录不存在…），成功后清掉 */
  error: z.string().optional(),
  createdAt: IsoDate,
  updatedAt: IsoDate,
})
export type KnowledgeSource = z.infer<typeof KnowledgeSourceSchema>

/** 给界面的视图：多一个"正在索引" */
export type KnowledgeSourceView = KnowledgeSource & { indexing: boolean; deleted?: true }

function requireKindField(v: { kind: string; folder?: unknown; url?: unknown; text?: unknown }, ctx: z.RefinementCtx): void {
  const need = v.kind === 'folder' ? 'folder' : v.kind === 'url' ? 'url' : v.kind === 'text' ? 'text' : undefined
  if (need && !(v as Record<string, unknown>)[need])
    ctx.addIssue({ code: 'custom', path: [need], message: `${v.kind} 类型的来源必须提供 ${need} 字段` })
}

export const KnowledgeSourceInputSchema = z
  .object({
    kind: z.enum(['folder', 'url', 'text']),
    name: z.string().trim().min(1, '名称不能为空').max(120),
    folder: FolderConfigSchema.optional(),
    url: z.object({ href: z.string().url('网址不合法') }).optional(),
    text: TextConfigSchema.optional(),
    enabled: z.boolean().optional(),
  })
  .superRefine(requireKindField)
export type KnowledgeSourceInput = z.infer<typeof KnowledgeSourceInputSchema>

export const KnowledgeSourcePatchSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  enabled: z.boolean().optional(),
  folder: FolderConfigSchema.optional(),
  url: z.object({ href: z.string().url('网址不合法') }).optional(),
  text: TextConfigSchema.optional(),
})
export type KnowledgeSourcePatch = z.infer<typeof KnowledgeSourcePatchSchema>

/** 索引里的一块：id 形如 `<sourceId>::<docId>#<n>` */
export type ChunkRecord = {
  id: string
  sourceId: string
  /** 来源内的文档标识：文件夹里的相对路径、网址、文本来源的 'text'、会议的 `<roomId>/<sessionId>` */
  docId: string
  headingPath: string[]
  startLine: number
  endLine: number
  text: string
}

export type KnowledgeHit = ChunkRecord & { sourceName: string; score: number }

/** 消息与任务上记录的引用 */
export const KnowledgeRefSchema = z.object({
  chunkId: z.string().min(1),
  sourceId: z.string().min(1),
  sourceName: z.string(),
  heading: z.string(),
})
export type KnowledgeRef = z.infer<typeof KnowledgeRefSchema>

export type KnowledgeStatus = {
  chunkCount: number
  indexing: string[]
  lastIndexedAt?: string
  embeddings: boolean
}

export type KnowledgeErrorCode = 'source_not_found' | 'builtin_source' | 'invalid_input' | 'chunk_not_found'

export class KnowledgeError extends Error {
  constructor(
    readonly code: KnowledgeErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'KnowledgeError'
  }
}

/** 块 id 的拼装与拆解 */
export function chunkDocKey(sourceId: string, docId: string): string {
  return `${sourceId}::${docId}`
}
export function sourceIdOfChunk(chunkId: string): string {
  const i = chunkId.indexOf('::')
  return i < 0 ? chunkId : chunkId.slice(0, i)
}
