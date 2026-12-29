// settings.json：应用配置。密码只存哈希；API 密钥不在这里（见 secrets.ts）。
// zod v4：嵌套对象的缺省用 .prefault({})，缺省值会经过内层各字段的 default 再解析出来。
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'

export const ExecutorIdSchema = z.enum(['claude', 'codex', 'opencode', 'gemini', 'qwen', 'cursor', 'copilot', 'aider'])

const AuthSchema = z.object({
  /** scrypt 哈希，格式见 auth.ts；没设密码时缺省 */
  passwordHash: z.string().optional(),
})

const LlmSchema = z.object({
  baseUrl: z.string().default(''),
  defaultModel: z.string().default(''),
  /** 可选看图模型（配置后，含截图附件的讨论会向支持看图的岗位发送 image_url；留空则仅发送文字占位） */
  visionModel: z.string().default(''),
  models: z.array(z.string()).default([]),
})

const ExecutorEntrySchema = z.object({
  enabled: z.boolean(),
  path: z.string().default('auto'),
})

const ExecutorsSchema = z.object({
  default: ExecutorIdSchema.default('claude'),
  claude: ExecutorEntrySchema.prefault({ enabled: true }),
  codex: ExecutorEntrySchema.prefault({ enabled: true }),
  opencode: ExecutorEntrySchema.prefault({ enabled: false }),
  gemini: ExecutorEntrySchema.prefault({ enabled: false }),
  qwen: ExecutorEntrySchema.prefault({ enabled: false }),
  cursor: ExecutorEntrySchema.prefault({ enabled: false }),
  copilot: ExecutorEntrySchema.prefault({ enabled: false }),
  aider: ExecutorEntrySchema.prefault({ enabled: false }),
})

const ExecutionSchema = z.object({
  defaultPolicy: z.enum(['sandbox', 'full']).default('sandbox'),
  allowFull: z.boolean().default(true),
  timeoutMinutes: z.number().int().min(1).max(600).default(30),
  keepDiscardedDays: z.number().int().min(0).max(365).default(30),
  /** 每个房间最多同时并行运行几个 Git Worktree 工位（1..4） */
  maxParallel: z.number().int().min(1).max(4).default(2),
  /** 工作区配置了自动质检命令且未通过时，最多自动将报错喂回原工位自愈修复几轮（0..3，v1.2） */
  autoVerifyMaxRetries: z.number().int().min(0).max(3).default(1),
  /** 编码工位完成后是否自动邀请圆桌岗位做 AI Diff 交叉预审（v1.2） */
  autoAiReview: z.boolean().default(true),
})

const EmbeddingsSchema = z.object({
  enabled: z.boolean().default(false),
  /** 空则沿用 llm.baseUrl */
  baseUrl: z.string().default(''),
  model: z.string().default(''),
})
const KnowledgeSettingsSchema = z.object({
  embeddings: EmbeddingsSchema.prefault({}),
})

const UiSchema = z.object({
  theme: z.enum(['system', 'light', 'dark']).default('system'),
  locale: z.literal('zh-CN').default('zh-CN'),
})

const DesktopSettingsSchema = z.object({
  /** 桌面版点击窗口关闭按钮时隐藏到系统托盘继续运行工作流与群聊桥 */
  closeToTray: z.boolean().default(true),
  /** 遇到主持人提问、任务待回答/待审阅、审批等待时发送系统/浏览器通知 */
  notifications: z.boolean().default(true),
})

const UpdatesSchema = z.object({
  /** 启动后自动检查一次新版本（只读取发行信息，不自动下载） */
  autoCheck: z.boolean().default(true),
})

export const SettingsSchema = z.object({
  auth: AuthSchema.prefault({}),
  llm: LlmSchema.prefault({}),
  executors: ExecutorsSchema.prefault({}),
  execution: ExecutionSchema.prefault({}),
  ui: UiSchema.prefault({}),
  knowledge: KnowledgeSettingsSchema.prefault({}),
  desktop: DesktopSettingsSchema.prefault({}),
  updates: UpdatesSchema.prefault({}),
})

export type Settings = z.infer<typeof SettingsSchema>

/** PUT /api/settings 的请求体：各段都可省略、段内字段都可省略；auth 不能改；llm.apiKey 只写不读 */
export const SettingsPutSchema = z.object({
  llm: LlmSchema.partial().extend({ apiKey: z.string().optional() }).optional(),
  // 更新不能沿用 prefault：只改一家时，不得把其它已启用的执行者重置为默认值。
  executors: z
    .object({
      default: ExecutorIdSchema.optional(),
      claude: ExecutorEntrySchema.optional(),
      codex: ExecutorEntrySchema.optional(),
      opencode: ExecutorEntrySchema.optional(),
      gemini: ExecutorEntrySchema.optional(),
      qwen: ExecutorEntrySchema.optional(),
      cursor: ExecutorEntrySchema.optional(),
      copilot: ExecutorEntrySchema.optional(),
      aider: ExecutorEntrySchema.optional(),
    })
    .optional(),
  execution: ExecutionSchema.partial().optional(),
  ui: UiSchema.partial().optional(),
  knowledge: z.object({ embeddings: EmbeddingsSchema.partial().optional() }).optional(),
  desktop: DesktopSettingsSchema.partial().optional(),
  updates: UpdatesSchema.partial().optional(),
})
export type SettingsPut = z.infer<typeof SettingsPutSchema>

export function defaultSettings(): Settings {
  return SettingsSchema.parse({})
}

export class SettingsStore {
  private readonly file: string
  private cache: Settings | undefined

  constructor(readonly dataDir: string) {
    this.file = join(dataDir, 'settings.json')
  }

  /** 同步读取已加载的内存快照（供桌面窗口 close 事件同步判断是否最小化到托盘） */
  peek(): Settings | undefined {
    return this.cache
  }

  async load(): Promise<Settings> {
    if (this.cache) return this.cache
    let raw: unknown = {}
    try {
      raw = JSON.parse(await readFile(this.file, 'utf8'))
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    }
    const r = SettingsSchema.safeParse(raw)
    if (!r.success) throw new Error(`settings.json 不合法：\n${z.prettifyError(r.error)}`)
    this.cache = r.data
    return r.data
  }

  async save(next: Settings): Promise<Settings> {
    const parsed = SettingsSchema.parse(next)
    await mkdir(dirname(this.file), { recursive: true })
    const tmp = `${this.file}.${process.pid}.tmp`
    await writeFile(tmp, JSON.stringify(parsed, null, 2) + '\n', 'utf8')
    await rename(tmp, this.file)
    this.cache = parsed
    return parsed
  }

  async update(fn: (current: Settings) => Settings): Promise<Settings> {
    return this.save(fn(await this.load()))
  }

  /** 给客户端看的视图：去掉密码哈希，只告诉它有没有设 */
  static publicView(s: Settings): Omit<Settings, 'auth'> & { auth: { passwordSet: boolean } } {
    const { auth, ...rest } = s
    return { ...rest, auth: { passwordSet: !!auth.passwordHash } }
  }
}
