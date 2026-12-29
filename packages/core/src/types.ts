import { z } from 'zod'

// ---------- 讨论记录 ----------
export const TranscriptMessageSchema = z.object({
  speaker: z.string(),
  role: z.enum(['human', 'agent', 'moderator']),
  text: z.string(),
  at: z.string().optional(),
})
export const TranscriptSchema = z.object({
  source: z.enum(['qunica', 'file']),
  title: z.string(),
  messages: z.array(TranscriptMessageSchema),
})
export type TranscriptMessage = z.infer<typeof TranscriptMessageSchema>
export type Transcript = z.infer<typeof TranscriptSchema>

// ---------- 提取结果 ----------
export const ActionItemSchema = z.object({
  id: z.string(),
  title: z.string().min(1),
  description: z.string(),
  rationale: z.string(),
  suggested_role: z.string(),
  priority: z.enum(['high', 'medium', 'low']),
})
export type ActionItem = z.infer<typeof ActionItemSchema>

export const ExtractSchema = z.object({
  summary: z.string(),
  decisions: z.array(z.string()),
  disagreements: z.array(z.string()),
  open_questions: z.array(z.string()),
  action_items: z.array(ActionItemSchema),
  model: z.string(),
  extracted_at: z.string(),
})
export type Extract = z.infer<typeof ExtractSchema>

/** 模型只需返回这部分；id / model / extracted_at 由程序补齐 */
export const ExtractLlmSchema = ExtractSchema.omit({ model: true, extracted_at: true }).extend({
  action_items: z.array(ActionItemSchema.omit({ id: true })),
})
export type ExtractLlm = z.infer<typeof ExtractLlmSchema>

// ---------- issues.json ----------
export const IssueItemSchema = z.object({
  id: z.string(),
  title: z.string(),
  status: z.enum(['proposed', 'created', 'skipped', 'failed']),
  assignee: z.string().optional(),
  /** 失败时停在哪一步；续做从这一步开始 */
  step: z.enum(['create', 'assign', 'todo']).optional(),
  multica: z.object({ issueId: z.string(), key: z.string() }).optional(),
  error: z.string().optional(),
  /** sync 的游标；zod 会丢掉未声明的键，新字段必须写在这里才能落盘 */
  cursor: z
    .object({
      lastCommentAt: z.string().optional(),
      /** created_at 恰好等于 lastCommentAt 的评论 id：同一秒内的多条评论靠它去重而不是丢弃 */
      lastCommentIds: z.array(z.string()).optional(),
      lastRunId: z.string().optional(),
      lastRunSeq: z.number().optional(),
      /** 上次同步时 multica 里的状态；摘要据此显示"旧 → 新"，并把只有状态变了的 issue 算作有变化 */
      lastStatus: z.string().optional(),
    })
    .optional(),
  createdAt: z.string().optional(),
})
export const IssueStateSchema = z.object({
  items: z.array(IssueItemSchema),
  lastSyncAt: z.string().optional(),
})
export type IssueItem = z.infer<typeof IssueItemSchema>
export type IssueState = z.infer<typeof IssueStateSchema>
