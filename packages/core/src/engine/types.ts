// 讨论引擎的数据类型（设计文档第 5 节）。全部用 zod 定义，落盘前解析，读回来也解析，坏数据在边界上报中文错误。
import { z } from 'zod'
import { DEFAULT_BUDGET, DEPARTMENT_LABELS, type Department } from '../constants.js'
import { KnowledgeRefSchema } from '../knowledge/types.js'

export const DepartmentSchema = z.enum([
  'management',
  'product',
  'engineering',
  'design',
  'quality',
  'growth',
  'operations',
  'finance_legal',
  'external',
])
export { DEFAULT_BUDGET, DEPARTMENT_LABELS, type Department }

export const AuthoritySchema = z.enum(['decide', 'advise', 'execute'])
export type Authority = z.infer<typeof AuthoritySchema>

/** 归他的行动项默认谁做：claude / codex / opencode / human，或插件执行者 id（v0.2 起开放为字符串） */
export const ExecutorChoiceSchema = z.string().min(1)
export type ExecutorChoice = z.infer<typeof ExecutorChoiceSchema>

const IsoDate = z.string().min(1)

export const PersonaSchema = z.object({
  id: z.string().min(1),
  /** 称呼，如"老周" */
  name: z.string().min(1, '称呼不能为空'),
  /** 职位，如"技术负责人" */
  title: z.string().min(1, '职位不能为空'),
  department: DepartmentSchema,
  /** 职责，3–5 条 */
  responsibilities: z.array(z.string().min(1)).default([]),
  /** 开会时盯着什么 */
  concerns: z.array(z.string().min(1)).default([]),
  /** 发言风格一句话 */
  style: z.string().default(''),
  authority: AuthoritySchema.default('advise'),
  /** 归他的行动项默认谁做 */
  defaultExecutor: ExecutorChoiceSchema.optional(),
  /** 整体覆盖生成的系统提示词 */
  systemPrompt: z.string().optional(),
  model: z.string().optional(),
  temperature: z.number().min(0).max(2).optional(),
  createdAt: IsoDate,
  updatedAt: IsoDate,
})
export type Persona = z.infer<typeof PersonaSchema>

export const RoomModeSchema = z.enum(['moderator', 'round_robin'])
export type RoomMode = z.infer<typeof RoomModeSchema>

export const BudgetSchema = z.object({
  /** 本轮最多多少步（含主持人决策） */
  maxSteps: z.number().int().min(1).max(500).default(DEFAULT_BUDGET.maxSteps),
  /** 每个岗位最多说几次 */
  maxStepsPerPersona: z.number().int().min(1).max(100).default(DEFAULT_BUDGET.maxStepsPerPersona),
  /** 轮转模式跑几轮 */
  rounds: z.number().int().min(1).max(20).default(DEFAULT_BUDGET.rounds),
  /** 本轮 token 上限，不填不限 */
  maxTokens: z.number().int().min(1000).optional(),
  /** 组装上下文时历史最多多少字 */
  contextChars: z.number().int().min(2000).max(400_000).default(DEFAULT_BUDGET.contextChars),
})
export type Budget = z.infer<typeof BudgetSchema>

export const TeamTemplateSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1, '模板名不能为空'),
  description: z.string().default(''),
  personaIds: z.array(z.string().min(1)).min(1, '阵容至少一个岗位'),
  moderatorPersonaId: z.string().min(1).optional(),
  deciderPersonaId: z.string().min(1).optional(),
  mode: RoomModeSchema.default('moderator'),
  budget: BudgetSchema.prefault({}),
  /** 预置模板由应用维护；用户存的模板 builtin=false */
  builtin: z.boolean().default(false),
  createdAt: IsoDate,
  updatedAt: IsoDate,
})
export type TeamTemplate = z.infer<typeof TeamTemplateSchema>

export const RoomStatusSchema = z.enum(['idle', 'running', 'paused', 'converging', 'extracting', 'ended'])
export type RoomStatus = z.infer<typeof RoomStatusSchema>

export const WorkspaceSchema = z.object({
  path: z.string().min(1),
  isGit: z.boolean(),
  /** 工位完成后在隔离 worktree 自动/手动执行的质检命令（v1.2） */
  verifyCommand: z.string().trim().max(500).optional(),
  /** 是否在编码工位执行完成后自动运行 verifyCommand 并在失败时触发自愈修复（v1.2） */
  autoVerify: z.boolean().optional(),
})
export type Workspace = z.infer<typeof WorkspaceSchema>

export const RoomForkMetaSchema = z.object({
  roomId: z.string().min(1),
  roomTitle: z.string().min(1),
  upToTurnId: z.string().min(1).optional(),
  upToSeq: z.number().int().min(0),
})
export type RoomForkMeta = z.infer<typeof RoomForkMetaSchema>

export const RoomSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1, '房间标题不能为空'),
  /** 议题：这场会议要讨论什么 */
  topic: z.string().default(''),
  personaIds: z.array(z.string().min(1)).default([]),
  moderatorPersonaId: z.string().min(1).optional(),
  deciderPersonaId: z.string().min(1).optional(),
  mode: RoomModeSchema.default('moderator'),
  budget: BudgetSchema.prefault({}),
  status: RoomStatusSchema.default('idle'),
  workspace: WorkspaceSchema.optional(),
  /** 当前进行中的 Turn；idle / ended 时为空 */
  currentTurnId: z.string().optional(),
  /** 若该房间是从另一间讨论室的某个历史节点分叉克隆而来，记录溯源信息（v1.3） */
  forkedFrom: RoomForkMetaSchema.optional(),
  createdAt: IsoDate,
  updatedAt: IsoDate,
})
export type Room = z.infer<typeof RoomSchema>

/** guest：群聊桥带进来的外部发言人（客户、同事），v0.3 */
export const SenderTypeSchema = z.enum(['user', 'persona', 'moderator', 'system', 'guest'])
export type SenderType = z.infer<typeof SenderTypeSchema>

export const MessageKindSchema = z.enum(['digest', 'convergence', 'failed_step', 'moderator_question'])

/** 消息从哪个外部群聊来（群聊桥，v0.3）；externalId 是平台消息 id，用于去重与追溯 */
export const MessageOriginSchema = z.object({
  platform: z.string().min(1),
  bindingId: z.string().min(1),
  externalId: z.string().min(1),
  externalUserId: z.string().optional(),
  /** 发送者是主人企业内的成员（飞书同租户 / 企微成员），不是外部客户 */
  internal: z.boolean().optional(),
})
export type MessageOrigin = z.infer<typeof MessageOriginSchema>

export const ALLOWED_IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/webp'] as const
export type AllowedImageMime = (typeof ALLOWED_IMAGE_MIMES)[number]
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024
export const MAX_ATTACHMENTS_PER_MESSAGE = 4

export const MessageAttachmentSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/, '附件 ID 含非法字符'),
  name: z.string().trim().min(1, '文件名不能为空').max(200),
  mime: z.enum(ALLOWED_IMAGE_MIMES),
  size: z.number().int().min(1).max(MAX_ATTACHMENT_BYTES, '单张图片不能超过 5 MB'),
})
export type MessageAttachment = z.infer<typeof MessageAttachmentSchema>

export const ToolCallTraceSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  label: z.string().optional(),
  argsSummary: z.string().default(''),
  resultPreview: z.string().default(''),
  durationMs: z.number().int().min(0).default(0),
  ok: z.boolean().default(true),
})
export type ToolCallTrace = z.infer<typeof ToolCallTraceSchema>

export const MessageSchema = z.object({
  id: z.string().min(1),
  roomId: z.string().min(1),
  turnId: z.string().min(1).optional(),
  /** 房间内单调递增，从 1 开始 */
  seq: z.number().int().min(1),
  senderType: SenderTypeSchema,
  senderId: z.string().optional(),
  senderName: z.string().min(1),
  content: z.string(),
  createdAt: IsoDate,
  model: z.string().optional(),
  usage: z.object({ prompt: z.number().int().min(0), completion: z.number().int().min(0) }).optional(),
  kind: MessageKindSchema.optional(),
  /** 发言时注入的知识库资料（v0.2） */
  refs: z.array(KnowledgeRefSchema).optional(),
  /** 群聊桥带进来的消息的来源（v0.3） */
  origin: MessageOriginSchema.optional(),
  /** 截图与图片附件（v0.9） */
  attachments: z.array(MessageAttachmentSchema).max(MAX_ATTACHMENTS_PER_MESSAGE, '每条消息最多附带 4 张图片').optional(),
  /** 讨论期只读工具与 MCP 调用轨迹（v1.1） */
  toolCalls: z.array(ToolCallTraceSchema).optional(),
})
export type Message = z.infer<typeof MessageSchema>

/** 追加消息时调用方给的字段：seq / id / createdAt 由存储层补 */
export const NewMessageSchema = MessageSchema.omit({ id: true, seq: true, createdAt: true }).extend({
  id: z.string().min(1).optional(),
  createdAt: IsoDate.optional(),
})
export type NewMessage = z.infer<typeof NewMessageSchema>

/** 一轮内的滚动摘要（前情提要），rooms/<id>/summaries/<turnId>.json */
export const TurnSummarySchema = z.object({
  roomId: z.string().min(1),
  turnId: z.string().min(1),
  upToSeq: z.number().int().min(1),
  text: z.string(),
  updatedAt: IsoDate,
  model: z.string().optional(),
})
export type TurnSummary = z.infer<typeof TurnSummarySchema>

export const CompanyBudgetGuardSchema = z.object({
  /** 每日总 Token 硬熔断上限（0 表示不限制，v1.3） */
  dailyTokenLimit: z.number().int().min(0).default(0),
  /** 软告警百分比阈值（50..99，默认 80%） */
  warnThresholdPercent: z.number().int().min(50).max(99).default(80),
  /** 达到每日硬上限时是否允许创始人在界面手动强制放行（定时工作流与群聊自动触发始终硬熔断） */
  allowManualOverride: z.boolean().default(true),
})
export type CompanyBudgetGuard = z.infer<typeof CompanyBudgetGuardSchema>

/** 公司级设置（companies/<id>/settings.json） */
export const CompanySettingsSchema = z.object({
  memory: z
    .object({
      /** 岗位备忘：每轮提炼并在开会时注入；默认开 */
      personaNotes: z.boolean().default(true),
    })
    .prefault({}),
  budget: CompanyBudgetGuardSchema.prefault({}),
})
export type CompanySettings = z.infer<typeof CompanySettingsSchema>

export const TurnEndReasonSchema = z.enum(['converged', 'budget', 'user_stop', 'error'])
export type TurnEndReason = z.infer<typeof TurnEndReasonSchema>

export const TurnSchema = z.object({
  id: z.string().min(1),
  roomId: z.string().min(1),
  startedAt: IsoDate,
  endedAt: IsoDate.optional(),
  endReason: TurnEndReasonSchema.optional(),
  /** 已执行的步数（含主持人决策） */
  steps: z.number().int().min(0).default(0),
  /** 主持人决策次数 */
  moderatorCalls: z.number().int().min(0).default(0),
  tokens: z.number().int().min(0).default(0),
  /** 收敛后提取产物所在的会话目录名 */
  sessionId: z.string().optional(),
})
export type Turn = z.infer<typeof TurnSchema>
