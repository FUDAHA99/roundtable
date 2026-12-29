// 前后端共享的纯数据契约与同构 Schema / 常量入口（零 node:* 运行时依赖，供 @roundtable/core、@roundtable/server 与 @roundtable/web 共同消费）。
import { z } from 'zod'
import { ActionItemSchema, ExtractLlmSchema } from './types.js'
import type { BridgeConnection as StoredBridgeConnection, Health } from './bridge/types.js'
import type { RoomStatus } from './engine/types.js'
import type { TaskLiveProgress } from './executor/progress.js'
import type { Task, TaskDraftSchema, TaskStatus } from './executor/types.js'
import type { ChunkRecord } from './knowledge/types.js'

export {
  BUILTIN_EXECUTOR_IDS,
  CONNECTION_SECRET_KEYS,
  DEFAULT_BUDGET,
  DEPARTMENT_LABELS,
  PLATFORM_LABELS,
  isBuiltinExecutorId,
  type Department,
  type ExecutorCliId,
  type Platform,
} from './constants.js'

export {
  type BridgeConnection as StoredBridgeConnection,
  type ChatBinding,
  type ControlChat,
  type ForwardMode,
  type Health,
  type HealthState,
  type InboundMessage,
  type OutboxItem,
  type OutboxKind,
  type OutboxStatus,
} from './bridge/types.js'

export {
  AuthoritySchema,
  BudgetSchema,
  CompanyBudgetGuardSchema,
  CompanySettingsSchema,
  DepartmentSchema,
  MessageAttachmentSchema,
  MessageSchema,
  PersonaSchema,
  RoomForkMetaSchema,
  RoomModeSchema,
  RoomSchema,
  RoomStatusSchema,
  TeamTemplateSchema,
  ToolCallTraceSchema,
  TurnSchema,
  TurnSummarySchema,
  WorkspaceSchema,
  type AllowedImageMime,
  type Authority,
  type Budget,
  type CompanyBudgetGuard,
  type CompanySettings,
  type ExecutorChoice,
  type Message,
  type MessageAttachment,
  type MessageOrigin,
  type NewMessage,
  type Persona,
  type Room,
  type RoomForkMeta,
  type RoomMode,
  type RoomStatus,
  type SenderType,
  type TeamTemplate,
  type ToolCallTrace,
  type Turn,
  type TurnEndReason,
  type TurnSummary,
  type Workspace,
} from './engine/types.js'

export { classifyToolEvent, summarizeRunEvents, type TaskLiveProgress, type TaskStepItem, type TaskStepKind } from './executor/progress.js'

export {
  PolicySchema,
  RunEventSchema,
  RunSchema,
  TaskAiReviewConcernSchema,
  TaskAiReviewSchema,
  TaskDeliverableSchema,
  TaskDraftSchema,
  TaskResultSchema,
  TaskSchema,
  TaskStatusSchema,
  TaskVerificationSchema,
  type ExecutorKind,
  type Policy,
  type Run,
  type RunEvent,
  type RunEventDraft,
  type Task,
  type TaskAiReview,
  type TaskAiReviewConcern,
  type TaskDeliverable,
  type TaskDraft as ParsedTaskDraft,
  type TaskResult,
  type TaskStatus,
  type TaskVerification,
} from './executor/types.js'

export {
  KnowledgeRefSchema,
  KnowledgeSourceKindSchema,
  KnowledgeSourceSchema,
  MEETINGS_SOURCE_ID,
  type ChunkRecord,
  type KnowledgeErrorCode,
  type KnowledgeHit as CoreKnowledgeHit,
  type KnowledgeRef,
  type KnowledgeSource as StoredKnowledgeSource,
  type KnowledgeSourceInput,
  type KnowledgeSourceKind,
  type KnowledgeSourcePatch,
  type KnowledgeSourceView,
  type KnowledgeStatus,
} from './knowledge/types.js'

export {
  WebhookFilterSchema,
  WorkflowPhaseSchema,
  WorkflowPresetSchema,
  WorkflowRunSchema,
  WorkflowRunStatusSchema,
  WorkflowSchema,
  WorkflowStepsSchema,
  WorkflowTriggerSchema,
  type WebhookFilter,
  type Workflow,
  type WorkflowPhase,
  type WorkflowPreset,
  type WorkflowRun,
  type WorkflowRunStatus,
  type WorkflowSteps,
  type WorkflowTrigger,
} from './workflow/types.js'

export type ExecutorInfoView = {
  id: string
  name?: string
  source?: { kind: 'plugin'; pluginId: string }
  found: boolean
  path?: string
  version?: string
  loggedIn?: boolean
  /** 'local'：只检查了本地凭据线索（Gemini / Qwen），不代表真的登录成功 */
  loginProbe?: 'local'
  error?: string
}

// ---------- 公司实体 ----------
export const CompanySchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1, '公司名称不能为空').max(80, '公司名称最长 80 字'),
  /** 由名称生成的目录友好标识，仅展示与导出用；唯一性不保证 */
  slug: z.string().min(1),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
})
export type Company = z.infer<typeof CompanySchema>

// ---------- 会后提取结果 ----------
export const RoomActionItemLlmSchema = ActionItemSchema.omit({ id: true, suggested_role: true }).extend({
  owner_role: z.string().default(''),
  target_files: z.array(z.string()).optional(),
  depends_on: z.array(z.string()).optional(),
})
export const RoomExtractLlmSchema = ExtractLlmSchema.extend({ action_items: z.array(RoomActionItemLlmSchema) })

export const RoomActionItemSchema = RoomActionItemLlmSchema.extend({
  id: z.string(),
  ownerPersonaId: z.string().optional(),
})
export type RoomActionItem = z.infer<typeof RoomActionItemSchema>

export const RoomExtractSchema = z.object({
  roomId: z.string(),
  turnId: z.string(),
  sessionId: z.string(),
  summary: z.string(),
  decisions: z.array(z.string()),
  disagreements: z.array(z.string()),
  open_questions: z.array(z.string()),
  action_items: z.array(RoomActionItemSchema),
  model: z.string(),
  extracted_at: z.string(),
})
export type RoomExtract = z.infer<typeof RoomExtractSchema>

// ---------- 密钥与 MCP 清单 ----------
export type SecretMeta = { name: string; updatedAt: string }

export const McpSourceSchema = z.union([
  z.object({ kind: z.literal('builtin') }),
  z.object({ kind: z.literal('plugin'), pluginId: z.string().min(1) }),
])
export type McpSource = z.infer<typeof McpSourceSchema>

export const McpTransportSchema = z.enum(['stdio', 'http'])
export type McpTransport = z.infer<typeof McpTransportSchema>

export type McpProbedTool = { name: string; description?: string }

const McpEnvRecordSchema = z
  .record(z.string(), z.string())
  .refine(
    (env) => Object.keys(env).every((k) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k)),
    '环境变量名只能是字母、数字、下划线，且不能以数字开头',
  )

const McpHeadersRecordSchema = z
  .record(z.string(), z.string())
  .refine((headers) => Object.keys(headers).every((k) => /^[A-Za-z0-9-]+$/.test(k)), 'HTTP 请求头名称只能包含字母、数字和连字符')

function isValidMcpHttpUrl(raw: string | undefined): boolean {
  if (!raw) return false
  try {
    const u = new URL(raw)
    return u.protocol === 'http:' || u.protocol === 'https:'
  } catch {
    return false
  }
}

const McpServerBaseSchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1, '名称不能为空').max(80),
  /** 传输协议：stdio（本地子进程，默认）或 http（远程 Streamable HTTP / SSE 自动协商） */
  transport: McpTransportSchema.default('stdio'),
  command: z.string().trim().default(''),
  args: z.array(z.string()).default([]),
  /** 远程 MCP 地址（transport === 'http' 时必填，支持内嵌 $secret:NAME） */
  url: z.string().trim().optional(),
  /** 远程 MCP HTTP 请求头（支持 "Bearer $secret:TOKEN" 等密钥引用） */
  headers: McpHeadersRecordSchema.default({}),
  /** 值可以是 "$secret:NAME" 或含 "$secret:NAME"，启动时解出 */
  env: McpEnvRecordSchema.default({}),
  enabled: z.boolean().default(true),
  /** 是否允许圆桌讨论期的 AI 岗位直接调用该 MCP（默认 false，仅建议对无写副作用的只读查询类 MCP 开启） */
  allowInDiscussion: z.boolean().default(false),
  /** 讨论期单工具级只读白名单（v1.3）：undefined 允许全部，string[] 仅允许列表内工具 */
  allowedDiscussionTools: z.array(z.string().trim().min(1)).optional(),
  source: McpSourceSchema.optional(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
})

function validateMcpTransportFields(val: { transport?: McpTransport; command?: string; url?: string }, ctx: z.RefinementCtx): void {
  const transport = val.transport ?? 'stdio'
  if (transport === 'stdio') {
    if (!val.command || val.command.trim().length === 0) {
      ctx.addIssue({ code: 'custom', path: ['command'], message: '命令不能为空' })
    }
  } else if (transport === 'http') {
    const candidate = (val.url ?? '').replace(/\$secret:[A-Z][A-Z0-9_]*/g, 'placeholder')
    if (!val.url || !isValidMcpHttpUrl(candidate)) {
      ctx.addIssue({ code: 'custom', path: ['url'], message: '远程 MCP 须填写合法的 http:// 或 https:// 地址' })
    }
  }
}

export const McpServerSchema = McpServerBaseSchema.superRefine(validateMcpTransportFields)
export type McpServer = z.infer<typeof McpServerSchema>

export const McpServerInputSchema = McpServerBaseSchema.omit({
  id: true,
  createdAt: true,
  updatedAt: true,
  source: true,
}).superRefine(validateMcpTransportFields)

/** 修改用的 schema 不能带默认值：partial 后默认值仍会填进来，把没传的 args / env / headers 清空 */
export const McpServerPatchSchema = z.object({
  name: McpServerBaseSchema.shape.name.optional(),
  transport: McpTransportSchema.optional(),
  command: z.string().trim().optional(),
  args: z.array(z.string()).optional(),
  url: z.string().trim().nullable().optional(),
  headers: McpHeadersRecordSchema.optional(),
  env: McpEnvRecordSchema.optional(),
  enabled: z.boolean().optional(),
  allowInDiscussion: z.boolean().optional(),
  allowedDiscussionTools: z.array(z.string().trim().min(1)).nullable().optional(),
})

// ---------- 审阅、批量合并、创建 PR 与质检结果 ----------
export type DiffStat = { files: number; insertions: number; deletions: number }
export type DiffFile = { status: string; path: string }
export type TaskDiff = {
  files: DiffFile[]
  /** unified diff 全文（已暂存改动）；原地执行的任务没有 diff */
  patch: string
  stat: DiffStat
  /** 超过行数上限的 patch 会被截断并标记 */
  truncated: boolean
}

export type TaskOverlap = {
  taskId: string
  title: string
  status: TaskStatus
  files: string[]
}

export type TaskMergeCheck = {
  inPlace: boolean
  supported: boolean
  clean: boolean | null
  conflictFiles: string[]
  dirtyWorkspace: boolean
  overlaps: TaskOverlap[]
}

export type MergeOutcome = { task: Task; sha: string }

export type BatchMergeBlockedItem = {
  taskId: string
  title: string
  reason: string
}

export type BatchMergeOutcome = {
  merged: MergeOutcome[]
  skippedBlocked: BatchMergeBlockedItem[]
  stoppedOnError?: {
    taskId: string
    title: string
    code: string
    message: string
    conflictFiles?: string[]
  }
}

export type CreateTaskPrResult = {
  task: Task
  pushed: boolean
  branch: string
  baseBranch: string
  /** 正式创建的 PR 链接（若无 Token / gh CLI 则为空，此时使用 compareUrl 在浏览器一键打开建 PR 页） */
  prUrl?: string
  prNumber?: number
  compareUrl?: string
  createdVia: 'github_api' | 'gh_cli' | 'compare_url' | 'push_only'
}

export type TaskVerifyResult = {
  ok: boolean
  command: string
  exitCode: number | null
  durationMs: number
  timedOut: boolean
  truncated: boolean
  output: string
  ranAt: string
}

// ---------- 插件与预置目录 ----------
export const PluginInstallSourceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('local') }),
  z.object({ kind: z.literal('bundled'), id: z.string().min(1) }),
  z.object({ kind: z.literal('git'), source: z.string().min(1), url: z.string().min(1), subdir: z.string().optional() }),
])
export type PluginInstallSource = z.infer<typeof PluginInstallSourceSchema>

export type BundledPluginItem = {
  id: string
  name: string
  version: string
  author?: string
  description: string
  personas: number
  templates: number
  workflows: number
  installed: boolean
}

export type PluginSummary = {
  id: string
  name: string
  version: string
  author?: string
  description: string
  enabled: boolean
  installedAt: string
  provides: {
    executors: Array<{ id: string; name: string; command: string }>
    mcpServers: Array<{ id: string; name: string }>
    personaPacks: Array<{ id: string; name: string; personas: number; templates: number }>
    workflowPresets: string[]
    knowledgePresets: Array<{ kind: 'folder' | 'url' | 'text'; name: string }>
    notifiers: Array<{ id: string; name: string; type: 'webhook' | 'feishu' | 'wecom' }>
  }
}

export type PluginView = PluginSummary & {
  secretRefs: string[]
  installSource?: PluginInstallSource
}

export type PresetCatalogSummary = {
  personaPacks: Array<{ source: string; id: string; name: string; description: string; personas: number; templates: number }>
  workflowPresets: Array<{ source: string; name: string; description: string; trigger: 'manual' | 'schedule' | 'webhook' }>
  knowledgePresets: Array<{ source: string; index: number; kind: 'folder' | 'url' | 'text'; name: string }>
}

// ---------- 检索、工作区文件、用量账本与数字总部总览 ----------
export type SearchHitKind = 'room' | 'decision' | 'task' | 'message'
export type SearchHit = {
  id: string
  kind: SearchHitKind
  roomId: string
  roomTitle: string
  messageId?: string
  title: string
  snippet: string
  updatedAt: string
}

export type WorkspaceFileItem = {
  path: string
  size: number
}

export type DailyBudgetSummary = {
  todayTokens: number
  dailyTokenLimit: number
  warnThresholdPercent: number
  allowManualOverride: boolean
  status: 'unlimited' | 'ok' | 'warning' | 'exceeded'
}

export type CompanyUsageReport = {
  windowDays: number | null
  totals: {
    totalTokens: number
    todayTokens: number
    discussionTokens: number
    promptTokens: number
    completionTokens: number
    taskTokens: number
    speeches: number
    turns: number
    tasks: number
  }
  dailyBudget?: DailyBudgetSummary
  byModel: Array<{
    model: string
    calls: number
    promptTokens: number
    completionTokens: number
    totalTokens: number
  }>
  byPersona: Array<{
    personaId: string
    name: string
    title: string
    speeches: number
    totalTokens: number
  }>
  byExecutor: Array<{
    executor: string
    tasks: number
    totalTokens: number
    durationMs: number
  }>
  byRoom: Array<{
    roomId: string
    roomTitle: string
    turns: number
    speeches: number
    tasks: number
    totalTokens: number
    updatedAt: string
  }>
}

// ---------- HTTP API 视图组合契约 ----------
export type BridgeConnectionView = StoredBridgeConnection & { health: Health }
export type KnowledgeHitView = Omit<ChunkRecord, 'id' | 'docId'> & {
  chunkId: string
  docId?: string
  sourceName: string
  score: number
}
export type TaskDraftInput = z.input<typeof TaskDraftSchema>

export type OverviewInboxItem = {
  id: string
  kind: 'task_input' | 'task_review' | 'bridge_approval' | 'workflow_approval' | 'room_paused'
  title: string
  subtitle: string
  detail?: string
  roomId?: string
  roomTitle?: string
  taskId?: string
  updatedAt: string
}

export type OverviewDesk = {
  deskNumber: number
  roomTitle: string
  task: Task
  overlapFiles?: string[]
  liveProgress?: TaskLiveProgress
  waitingOnTitles?: string[]
}

export type OverviewStudioRoom = {
  id: string
  title: string
  status: RoomStatus
  topic: string
  personaIds: string[]
  moderatorPersonaId?: string
  deciderPersonaId?: string
  lastSpeakerId?: string
  seatQuotes: Record<string, string>
  updatedAt: string
}

export type CompanyOverview = {
  counts: {
    rooms: number
    runningRooms: number
    pendingInbox: number
    runningTasks: number
    workflows: number
  }
  inbox: OverviewInboxItem[]
  active: {
    rooms: Array<{ id: string; title: string; status: RoomStatus; topic: string; updatedAt: string }>
    tasks: Array<{
      id: string
      roomId: string
      roomTitle: string
      title: string
      executor: string
      status: 'queued' | 'running'
      updatedAt: string
    }>
  }
  recentExtracts: Array<{
    sessionId: string
    roomId: string
    roomTitle: string
    summary: string
    decisionsCount: number
    actionItemsCount: number
    extractedAt: string
  }>
  studio?: {
    featuredRoom: OverviewStudioRoom | null
    desks: OverviewDesk[]
  }
  pipeline?: {
    discussing: Array<{ id: string; title: string; status: RoomStatus; topic: string; personaIds: string[]; updatedAt: string }>
    deciding: OverviewInboxItem[]
    coding: OverviewDesk[]
    reviewing: OverviewDesk[]
  }
}
