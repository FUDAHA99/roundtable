// 执行器的数据类型（设计文档第 5 节）：任务、运行结果、统一事件流。
import { z } from 'zod'
import { KnowledgeRefSchema } from '../knowledge/types.js'

const IsoDate = z.string().min(1)

/** 执行者 id：内置 claude / codex / opencode，human 表示人工待办；插件提供的用 plugin:<pluginId>:<id>（v0.2 起开放为字符串） */
export const ExecutorKindSchema = z.string().min(1, '执行者不能为空')
export type ExecutorKind = z.infer<typeof ExecutorKindSchema>

export const PolicySchema = z.enum(['sandbox', 'full'])
export type Policy = z.infer<typeof PolicySchema>

export const TaskStatusSchema = z.enum([
  'queued', // 排队等执行
  'running', // 子进程在跑
  'needs_review', // 跑完了，等审阅
  'merged', // 已合并到主分支
  'discarded', // 已丢弃
  'failed', // 非 0 退出且无改动、超时、进程起不来
  'cancelled', // 用户取消
  'todo', // 人工待办
  'done', // 人工待办完成
  'needs_input', // agent 停下来提问，等用户回答（v0.2 求助协议）
])
export type TaskStatus = z.infer<typeof TaskStatusSchema>

export const TaskVerificationSchema = z.object({
  ok: z.boolean(),
  command: z.string(),
  exitCode: z.number().int().nullable(),
  durationMs: z.number().int().min(0),
  timedOut: z.boolean(),
  truncated: z.boolean().default(false),
  output: z.string().default(''),
  ranAt: IsoDate,
  /** 累计跑了几轮质检（含自愈修复后的复检，v1.2） */
  attempts: z.number().int().min(1).default(1),
})
export type TaskVerification = z.infer<typeof TaskVerificationSchema>

export const TaskAiReviewConcernSchema = z.object({
  file: z.string().optional(),
  severity: z.enum(['high', 'medium', 'low']).default('medium'),
  comment: z.string(),
})
export type TaskAiReviewConcern = z.infer<typeof TaskAiReviewConcernSchema>

export const TaskAiReviewSchema = z.object({
  verdict: z.enum(['approve', 'concern', 'reject']),
  reviewerName: z.string(),
  reviewerTitle: z.string(),
  reviewerPersonaId: z.string().optional(),
  summary: z.string(),
  highlights: z.array(z.string()).default([]),
  concerns: z.array(TaskAiReviewConcernSchema).default([]),
  reviewedAt: IsoDate,
  model: z.string().optional(),
})
export type TaskAiReview = z.infer<typeof TaskAiReviewSchema>

export const TaskDeliverableSchema = z.object({
  /** 交付文档绝对路径或相对工作区路径 */
  path: z.string(),
  relativePath: z.string().optional(),
  content: z.string(),
  archivedSourceId: z.string().optional(),
})
export type TaskDeliverable = z.infer<typeof TaskDeliverableSchema>

export const TaskResultSchema = z.object({
  /** agent 的最后一条消息 */
  summary: z.string().default(''),
  diffStat: z
    .object({ files: z.number().int().min(0), insertions: z.number().int().min(0), deletions: z.number().int().min(0) })
    .default({ files: 0, insertions: 0, deletions: 0 }),
  changedFiles: z.array(z.string()).default([]),
  exitCode: z.number().int().nullable(),
  durationMs: z.number().int().min(0),
  tokens: z.number().int().min(0).optional(),
  /** 失败 / 取消 / 超时的原因 */
  error: z.string().optional(),
  /** needs_input 时 agent 提出的问题原文 */
  questions: z.string().optional(),
  /** 最近一次自动或手动质检结果（v1.2） */
  verification: TaskVerificationSchema.optional(),
  /** 圆桌岗位 AI Diff 交叉预审意见（v1.2） */
  aiReview: TaskAiReviewSchema.optional(),
  /** 内置非研发岗位（builtin）产出的 Markdown 文档交付物（v1.2） */
  deliverable: TaskDeliverableSchema.optional(),
})
export type TaskResult = z.infer<typeof TaskResultSchema>

export const TaskSchema = z.object({
  id: z.string().min(1),
  roomId: z.string().min(1),
  /** 来自哪一轮提取（会话目录名）；手工新建的任务可以没有 */
  sessionId: z.string().optional(),
  /** 提取结果里的行动项 id（a1、a2…） */
  sourceItemId: z.string().optional(),
  title: z.string().min(1, '任务标题不能为空'),
  description: z.string().default(''),
  acceptance: z.string().optional(),
  /** 归属岗位 */
  ownerPersonaId: z.string().optional(),
  executor: ExecutorKindSchema,
  model: z.string().optional(),
  policy: PolicySchema.default('sandbox'),
  /** 运行时以环境变量注入的公司密钥名（v0.2） */
  secrets: z.array(z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/, '密钥名不合法')).optional(),
  status: TaskStatusSchema,
  /** worktree 分支与路径；原地执行时只有 worktreePath = 工作区本身 */
  branch: z.string().optional(),
  worktreePath: z.string().optional(),
  /** 是否在无 git 隔离的目录里原地执行 */
  inPlace: z.boolean().default(false),
  runs: z.array(z.string()).default([]),
  result: TaskResultSchema.optional(),
  /** 合并进主分支的 merge commit */
  mergeSha: z.string().optional(),
  /** 推送分支创建的 Pull Request / Merge Request 链接（v1.2） */
  prUrl: z.string().optional(),
  prNumber: z.number().int().positive().optional(),
  /** 丢弃时打的保留标签 */
  discardTag: z.string().optional(),
  /** 任务说明里注入的知识库资料（v0.2） */
  refs: z.array(KnowledgeRefSchema).optional(),
  /** 前置依赖任务 ID 列表（v1.1 DAG 接力编排：前置进入 needs_review / merged / done 后自动解锁启动） */
  dependsOn: z.array(z.string().min(1)).optional(),
  /** 拆单识别出的预计涉及工作区文件相对路径（v1.1 代码库感知拆单） */
  targetFiles: z.array(z.string().min(1)).optional(),
  createdAt: IsoDate,
  updatedAt: IsoDate,
  startedAt: IsoDate.optional(),
  finishedAt: IsoDate.optional(),
})
export type Task = z.infer<typeof TaskSchema>

/** 加入队列时调用方给的字段 */
export const TaskDraftSchema = z.object({
  sessionId: z.string().optional(),
  sourceItemId: z.string().optional(),
  title: z.string().min(1, '任务标题不能为空'),
  description: z.string().default(''),
  acceptance: z.string().optional(),
  ownerPersonaId: z.string().optional(),
  executor: ExecutorKindSchema,
  model: z.string().optional(),
  policy: PolicySchema.default('sandbox'),
  secrets: z.array(z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/, '密钥名不合法')).optional(),
  /** 可传同批行动项编号（如 "a1"）或已有任务 ID，入队时自动解析为真实任务 ID 并去环 */
  dependsOn: z.array(z.string().min(1)).optional(),
  targetFiles: z.array(z.string().min(1)).optional(),
})
export type TaskDraft = z.infer<typeof TaskDraftSchema>

/** 三家 CLI 的事件流解析成统一形状；解析不了的原文进 raw */
export const RunEventTypeSchema = z.enum(['text', 'tool_use', 'tool_result', 'result', 'error', 'raw'])
export const RunEventSchema = z.object({
  seq: z.number().int().min(1),
  at: IsoDate,
  type: RunEventTypeSchema,
  /** text / result / error 的正文，或 raw 的原始行 */
  text: z.string().optional(),
  /** tool_use 的工具名 */
  tool: z.string().optional(),
  /** tool_use 的输入（命令、文件路径等，已压成一行的摘要） */
  input: z.string().optional(),
  /** tool_result 的输出摘要 */
  output: z.string().optional(),
  /** 流式增量而非完整段 */
  partial: z.boolean().optional(),
})
export type RunEvent = z.infer<typeof RunEventSchema>

/** 适配器 parseLine 返回的是没有 seq / at 的事件，由运行器补 */
export type RunEventDraft = Omit<RunEvent, 'seq' | 'at'>

export const RunSchema = z.object({
  id: z.string().min(1),
  taskId: z.string().min(1),
  executor: ExecutorKindSchema,
  /** 实际 spawn 的命令（不含提示词），排障用 */
  command: z.string().default(''),
  startedAt: IsoDate,
  finishedAt: IsoDate.optional(),
  exitCode: z.number().int().nullable().optional(),
  /** 续跑时用的会话 id（claude session_id / codex thread_id / opencode sessionID） */
  agentSessionId: z.string().optional(),
  eventCount: z.number().int().min(0).default(0),
})
export type Run = z.infer<typeof RunSchema>
