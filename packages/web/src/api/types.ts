import { executorLabels, getExecutorLabel, type ExecutorId } from '../executors'
export { executorLabels, getExecutorLabel, type ExecutorId }

export type Company = { id: string; name: string; slug: string; createdAt: string; updatedAt: string }
export type Platform = 'feishu' | 'wecom' | 'telegram' | 'fake'
export const PLATFORM_LABELS: Record<Platform, string> = { feishu: '飞书', wecom: '企业微信', telegram: 'Telegram', fake: '测试平台' }
export const CONNECTION_SECRET_KEYS: Record<Platform, readonly string[]> = { feishu: ['appId', 'appSecret'], wecom: ['botId', 'botSecret'], telegram: ['botToken'], fake: [] }
export type Health = { state: 'stopped' | 'connecting' | 'connected' | 'reconnecting' | 'kicked' | 'auth_failed' | 'failed'; since: string; lastEventAt?: string; detail?: string }
export type BridgeConnection = {
  id: string; platform: Platform; name: string; enabled: boolean; domain?: 'feishu' | 'lark'
  secretNames: Record<string, string>; inboundMode: 'mention' | 'all'
  remoteControl?: boolean
  controlChat?: { chatId: string; ownerUserId: string; boundAt: string }
  createdAt: string; updatedAt: string; health: Health
}
export type ChatBinding = {
  id: string; connectionId: string; chatId: string; chatName?: string; roomId: string
  forward: 'digest' | 'convergence' | 'live'; approval: 'required' | 'auto'; idle: 'queue' | 'auto_start'
  autoStartPerDay: number; autoStarts?: { day: string; count: number }; aliases: Record<string, string>; ownerUserIds: string[]
  letters: Record<string, string>; status: 'active' | 'broken'; lastError?: string; lastAckAt?: string; createdAt: string; updatedAt: string
}
export type OutboxItem = {
  id: string; bindingId: string; roomId: string; kind: 'ack' | 'notice' | 'summary' | 'convergence' | 'live'; text: string
  status: 'pending_approval' | 'queued' | 'sent' | 'failed' | 'discarded'; turnId?: string; attempts: number
  error?: string; sentChunks: number; replyRef?: unknown; createdAt: string; updatedAt: string
}
export type CompanyBudgetGuard = {
  dailyTokenLimit: number
  warnThresholdPercent: number
  allowManualOverride: boolean
}
export type CompanySettings = {
  memory: { personaNotes: boolean }
  budget: CompanyBudgetGuard
}
export type TurnSummary = { roomId: string; turnId: string; upToSeq: number; text: string; updatedAt: string; model?: string }
export type KnowledgeSourceKind = 'folder' | 'url' | 'text' | 'meetings'
export type KnowledgeSource = {
  id: string
  kind: KnowledgeSourceKind
  name: string
  folder?: { path: string; include: string[]; exclude: string[] }
  url?: { href: string; fetchedAt?: string }
  text?: { content: string }
  enabled: boolean
  indexing: boolean
  lastIndexedAt?: string
  chunkCount: number
  error?: string
  createdAt: string
  updatedAt: string
}
export type KnowledgeHit = { chunkId: string; sourceId: string; sourceName: string; headingPath: string[]; startLine: number; endLine: number; text: string; score: number }
export type KnowledgeStatus = { chunkCount: number; indexing: string[]; lastIndexedAt?: string; embeddings: boolean }
export type KnowledgeRef = { chunkId: string; sourceId: string; sourceName: string; heading: string }
export type Department = 'management' | 'product' | 'engineering' | 'design' | 'quality' | 'growth' | 'operations' | 'finance_legal' | 'external'
export type RoomMode = 'moderator' | 'round_robin'
export type Budget = { maxSteps: number; maxStepsPerPersona: number; rounds: number; maxTokens?: number; contextChars: number }
export type WebhookFilter = 'any' | 'github_issue_opened'
export type WorkflowTrigger =
  | { kind: 'manual' }
  | { kind: 'schedule'; cron: string; timezone: string }
  | { kind: 'webhook'; token?: string; filter: WebhookFilter }
export type WorkflowSteps = {
  meeting: { templateId: string; topicTemplate: string; mode?: RoomMode; budget?: Budget; workspacePath?: string; roomId?: string }
  extract: { enabled: true }
  enqueue: { mode: 'confirm' | 'auto'; autoFilter?: { priorities?: ('high' | 'medium' | 'low')[]; executors?: string[]; maxTasks?: number }; secrets?: string[] }
  review: { mode: 'manual' | 'auto_merge_sandbox'; autoMergeWhen?: { exitCode0: true; maxFiles?: number; requireTestsCommand?: string } }
  notify?: { channelId: string; on: ('waiting_approval' | 'waiting_input' | 'done' | 'failed')[] }
  digest: { enabled: boolean; startNextTurn?: boolean }
}
export type Workflow = { id: string; companyId: string; name: string; description: string; trigger: WorkflowTrigger; steps: WorkflowSteps; enabled: boolean; createdAt: string; updatedAt: string }
export type WorkflowRunStatus = 'running' | 'waiting_approval' | 'waiting_input' | 'done' | 'failed' | 'cancelled'
export type WorkflowPhase = 'meeting' | 'extract' | 'enqueue' | 'tasks' | 'review' | 'digest' | 'done'
export type WorkflowRun = { id: string; workflowId: string; workflowName: string; startedAt: string; endedAt?: string; status: WorkflowRunStatus; phase: WorkflowPhase; roomId: string; turnId?: string; sessionId?: string; taskIds: string[]; input?: string; error?: string; log: string[] }
export type Persona = {
  id: string
  name: string
  title: string
  department: Department
  responsibilities: string[]
  concerns: string[]
  style: string
  authority: 'decide' | 'advise' | 'execute'
  defaultExecutor?: ExecutorId | 'builtin' | 'human'
  systemPrompt?: string
  model?: string
  temperature?: number
  createdAt: string
  updatedAt: string
}
export type TeamTemplate = {
  id: string
  name: string
  description: string
  personaIds: string[]
  moderatorPersonaId?: string
  deciderPersonaId?: string
  mode: RoomMode
  budget: Budget
  builtin: boolean
  createdAt: string
  updatedAt: string
}
export type RoomStatus = 'idle' | 'running' | 'paused' | 'converging' | 'extracting' | 'ended'
export type RoomForkMeta = {
  roomId: string
  roomTitle: string
  upToTurnId?: string
  upToSeq: number
}
export type Room = Omit<TeamTemplate, 'name' | 'description' | 'builtin'> & {
  title: string
  topic: string
  status: RoomStatus
  workspace?: { path: string; isGit: boolean; verifyCommand?: string; autoVerify?: boolean }
  currentTurnId?: string
  forkedFrom?: RoomForkMeta
}
export type MessageAttachment = {
  id: string
  name: string
  mime: 'image/png' | 'image/jpeg' | 'image/webp'
  size: number
}
export type ToolCallTrace = {
  id: string
  name: string
  label?: string
  argsSummary: string
  resultPreview: string
  durationMs: number
  ok: boolean
}
export type Message = {
  refs?: KnowledgeRef[]
  attachments?: MessageAttachment[]
  toolCalls?: ToolCallTrace[]
  id: string
  roomId: string
  turnId?: string
  seq: number
  senderType: 'user' | 'persona' | 'moderator' | 'system' | 'guest'
  origin?: { platform: Platform; bindingId: string; externalId: string; externalUserId: string; internal?: boolean }
  senderId?: string
  senderName: string
  content: string
  createdAt: string
  model?: string
  usage?: { prompt: number; completion: number }
  kind?: 'digest' | 'convergence' | 'failed_step' | 'moderator_question'
}
export type Turn = {
  id: string
  roomId: string
  startedAt: string
  endedAt?: string
  endReason?: 'converged' | 'budget' | 'user_stop' | 'error'
  steps: number
  moderatorCalls: number
  tokens: number
  sessionId?: string
}
export type RoomActionItem = {
  id: string
  title: string
  description: string
  rationale: string
  owner_role: string
  priority: 'high' | 'medium' | 'low'
  ownerPersonaId?: string
  target_files?: string[]
  depends_on?: string[]
}
export type RoomExtract = {
  roomId: string
  turnId: string
  sessionId: string
  summary: string
  decisions: string[]
  disagreements: string[]
  open_questions: string[]
  action_items: RoomActionItem[]
  model: string
  extracted_at: string
}
export type TaskStatus = 'queued' | 'running' | 'needs_input' | 'needs_review' | 'merged' | 'discarded' | 'failed' | 'cancelled' | 'todo' | 'done'
export type TaskVerification = {
  ok: boolean
  command: string
  exitCode: number | null
  durationMs: number
  timedOut: boolean
  truncated?: boolean
  output: string
  ranAt: string
  attempts: number
}
export type TaskAiReviewConcern = {
  file?: string
  severity: 'high' | 'medium' | 'low'
  comment: string
}
export type TaskAiReview = {
  verdict: 'approve' | 'concern' | 'reject'
  reviewerName: string
  reviewerTitle: string
  reviewerPersonaId?: string
  summary: string
  highlights: string[]
  concerns: TaskAiReviewConcern[]
  reviewedAt: string
  model?: string
}
export type TaskDeliverable = {
  path: string
  relativePath?: string
  content: string
  archivedSourceId?: string
}
export type TaskResult = {
  questions?: string
  summary: string
  diffStat: { files: number; insertions: number; deletions: number }
  changedFiles: string[]
  exitCode: number | null
  durationMs: number
  tokens?: number
  error?: string
  verification?: TaskVerification
  aiReview?: TaskAiReview
  deliverable?: TaskDeliverable
}
export type TaskDraft = {
  secrets?: string[]
  sessionId?: string
  sourceItemId?: string
  title: string
  description?: string
  acceptance?: string
  ownerPersonaId?: string
  executor: ExecutorId | 'builtin' | 'human'
  model?: string
  policy?: 'sandbox' | 'full'
  dependsOn?: string[]
  targetFiles?: string[]
}
export type Task = TaskDraft & {
  refs?: KnowledgeRef[]
  id: string
  roomId: string
  description: string
  policy: 'sandbox' | 'full'
  status: TaskStatus
  branch?: string
  worktreePath?: string
  inPlace: boolean
  runs: string[]
  result?: TaskResult
  createdAt: string
  updatedAt: string
  startedAt?: string
  finishedAt?: string
  mergeSha?: string
  prUrl?: string
  prNumber?: number
  discardTag?: string
}
export type BatchMergeResponse = {
  merged: Array<{ task: Task; sha: string }>
  skippedBlocked: Array<{ taskId: string; title: string; reason: string }>
  stoppedOnError?: { taskId: string; title: string; code: string; message: string; conflictFiles?: string[] }
}
export type CreateTaskPrResponse = {
  task: Task
  pushed: boolean
  branch: string
  baseBranch: string
  prUrl?: string
  prNumber?: number
  compareUrl?: string
  createdVia: 'github_api' | 'gh_cli' | 'compare_url' | 'push_only'
}
export type TaskDiff = {
  files: { status: string; path: string }[]
  patch: string
  stat: { files: number; insertions: number; deletions: number }
  truncated: boolean
}
export type TaskMergeCheck = {
  inPlace: boolean
  supported: boolean
  clean: boolean | null
  conflictFiles: string[]
  dirtyWorkspace: boolean
  overlaps: Array<{ taskId: string; title: string; status: TaskStatus; files: string[] }>
}
export type RunEvent = {
  seq: number
  at: string
  type: 'text' | 'tool_use' | 'tool_result' | 'result' | 'error' | 'raw'
  text?: string
  tool?: string
  input?: string
  output?: string
  partial?: boolean
}
export type Run = {
  id: string
  taskId: string
  executor: Task['executor']
  command: string
  startedAt: string
  finishedAt?: string
  exitCode?: number | null
  agentSessionId?: string
  eventCount: number
}
export const departmentLabels: Record<Department, string> = {
  management: '管理', product: '产品', engineering: '技术', design: '设计', quality: '质量',
  growth: '增长', operations: '运营', finance_legal: '财务法务', external: '外部',
}
export const authorityLabels = { decide: '拍板', advise: '建议', execute: '执行' }
export const statusLabels: Record<RoomStatus, string> = {
  idle: '未开始', running: '讨论中', paused: '已暂停', converging: '收敛中', extracting: '提取中', ended: '已结束',
}
export const defaultBudget: Budget = { maxSteps: 24, maxStepsPerPersona: 6, rounds: 2, contextChars: 24000 }

export function personaColor(id: string): string {
  const colors = ['#B45309', '#1F7A54', '#2B5B9E', '#734F96', '#A64452', '#2D6E7E']
  let hash = 0
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return colors[hash % colors.length]!
}

export type SecretMeta = { name: string; updatedAt: string }
export type McpTransport = 'stdio' | 'http'
export type McpProbedTool = { name: string; description?: string }
export type McpServer = {
  id: string
  name: string
  transport?: McpTransport
  command: string
  args: string[]
  url?: string
  headers?: Record<string, string>
  /** 值可用 "$secret:NAME" 引用公司密钥。 */
  env: Record<string, string>
  enabled: boolean
  allowInDiscussion?: boolean
  allowedDiscussionTools?: string[]
  source?: { kind: 'builtin' } | { kind: 'plugin'; pluginId: string }
  createdAt: string
  updatedAt: string
}

export type ExecutorInfo = {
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

export type PluginInstallSource =
  | { kind: 'local' }
  | { kind: 'bundled'; id: string }
  | { kind: 'git'; source: string; url: string; subdir?: string }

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

export type PluginView = {
  id: string; name: string; version: string; author?: string; description: string
  enabled: boolean; installedAt: string
  installSource?: PluginInstallSource
  provides: {
    executors: Array<{ id: string; name: string; command: string }>
    mcpServers: Array<{ id: string; name: string }>
    personaPacks: Array<{ id: string; name: string; personas: number; templates: number }>
    workflowPresets: string[]
    knowledgePresets: Array<{ kind: 'folder' | 'url' | 'text'; name: string }>
    notifiers: Array<{ id: string; name: string; type: 'webhook' | 'feishu' | 'wecom' }>
  }
  secretRefs: string[]
}

export type PresetCatalog = {
  personaPacks: Array<{ source: string; id: string; name: string; description: string; personas: number; templates: number }>
  workflowPresets: Array<{ source: string; name: string; description: string; trigger: 'manual' | 'schedule' | 'webhook' }>
  knowledgePresets: Array<{ source: string; index: number; kind: 'folder' | 'url' | 'text'; name: string }>
}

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

export type TaskStepKind = 'read' | 'edit' | 'command' | 'search' | 'mcp' | 'other'
export type TaskStepItem = {
  seq: number
  kind: TaskStepKind
  label: string
  detail: string
  at: string
}
export type TaskLiveProgress = {
  toolCalls: number
  touchedFiles: string[]
  lastActivity?: string
  steps: TaskStepItem[]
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
    tasks: Array<{ id: string; roomId: string; roomTitle: string; title: string; executor: string; status: 'queued' | 'running'; updatedAt: string }>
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

export type SearchHit = {
  id: string
  kind: 'room' | 'decision' | 'task' | 'message'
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
