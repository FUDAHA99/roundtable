// 工作流的数据模型；调度解析与执行护栏由运行器负责。
import { z } from 'zod'
import { BudgetSchema, ExecutorChoiceSchema, RoomModeSchema } from '../engine/types.js'
import { ActionItemSchema } from '../types.js'

export const WebhookFilterSchema = z.enum(['any', 'github_issue_opened'])
export type WebhookFilter = z.infer<typeof WebhookFilterSchema>

export const WorkflowTriggerSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('manual') }),
  z.object({ kind: z.literal('schedule'), cron: z.string().trim().min(1), timezone: z.string().min(1) }),
  z.object({
    kind: z.literal('webhook'),
    /** 公开触发令牌；新建或从预置创建时可省略，由 WorkflowStore 自动补齐 */
    token: z
      .string()
      .regex(/^[A-Za-z0-9_-]{16,128}$/, 'Webhook 令牌格式不合法')
      .optional(),
    filter: WebhookFilterSchema.default('any'),
  }),
])
export type WorkflowTrigger = z.infer<typeof WorkflowTriggerSchema>

export const WorkflowStepsSchema = z.object({
  meeting: z.object({
    templateId: z.string().min(1),
    /** 可用占位符：{{date}}、{{lastDigest}}、{{company}}、{{input}} */
    topicTemplate: z.string().min(1),
    mode: RoomModeSchema.optional(),
    budget: BudgetSchema.optional(),
    /** 新建房间时绑定的工作区（不给则只能产出人工待办） */
    workspacePath: z.string().min(1).optional(),
    /** 给了就复用这个房间开新一轮，而不是每次新建 */
    roomId: z.string().min(1).optional(),
  }),
  extract: z.object({ enabled: z.literal(true).default(true) }).prefault({}),
  enqueue: z
    .object({
      mode: z.enum(['confirm', 'auto']).default('confirm'),
      autoFilter: z
        .object({
          priorities: z.array(ActionItemSchema.shape.priority).optional(),
          executors: z.array(ExecutorChoiceSchema).optional(),
          maxTasks: z.number().int().min(1).optional(),
        })
        .optional(),
      secrets: z.array(z.string().min(1)).optional(),
    })
    .prefault({}),
  review: z
    .object({
      mode: z.enum(['manual', 'auto_merge_sandbox']).default('manual'),
      autoMergeWhen: z
        .object({
          exitCode0: z.literal(true).default(true),
          maxFiles: z.number().int().min(1).optional(),
          requireTestsCommand: z.string().min(1).optional(),
        })
        .optional(),
    })
    .prefault({}),
  notify: z
    .object({
      channelId: z.string().min(1),
      on: z.array(z.enum(['waiting_approval', 'waiting_input', 'done', 'failed'])),
    })
    .optional(),
  digest: z
    .object({
      enabled: z.boolean().default(true),
      startNextTurn: z.boolean().optional(),
    })
    .prefault({}),
})
export type WorkflowSteps = z.infer<typeof WorkflowStepsSchema>

export const WorkflowSchema = z.object({
  id: z.string().min(1),
  companyId: z.string().min(1),
  name: z.string().min(1),
  description: z.string().default(''),
  trigger: WorkflowTriggerSchema,
  steps: WorkflowStepsSchema,
  enabled: z.boolean().default(true),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
})
export type Workflow = z.infer<typeof WorkflowSchema>

export const WorkflowPresetSchema = WorkflowSchema.omit({ id: true, companyId: true, createdAt: true, updatedAt: true })
export type WorkflowPreset = z.infer<typeof WorkflowPresetSchema>

export const WorkflowRunStatusSchema = z.enum(['running', 'waiting_approval', 'waiting_input', 'done', 'failed', 'cancelled'])
export type WorkflowRunStatus = z.infer<typeof WorkflowRunStatusSchema>

/** 运行走到哪一步了：会议 → 提取 → 派发 → 等任务 → 审阅 → 摘要 → 完成 */
export const WorkflowPhaseSchema = z.enum(['meeting', 'extract', 'enqueue', 'tasks', 'review', 'digest', 'done'])
export type WorkflowPhase = z.infer<typeof WorkflowPhaseSchema>

export const WorkflowRunSchema = z.object({
  id: z.string().min(1),
  workflowId: z.string().min(1),
  /** 运行时的工作流名称快照 */
  workflowName: z.string().default(''),
  startedAt: z.string().min(1),
  endedAt: z.string().min(1).optional(),
  status: WorkflowRunStatusSchema,
  phase: WorkflowPhaseSchema.default('meeting'),
  roomId: z.string().min(1),
  turnId: z.string().min(1).optional(),
  sessionId: z.string().min(1).optional(),
  taskIds: z.array(z.string().min(1)).default([]),
  /** 手动运行时用户给的输入（{{input}}） */
  input: z.string().optional(),
  error: z.string().optional(),
  log: z.array(z.string()).default([]),
})
export type WorkflowRun = z.infer<typeof WorkflowRunSchema>
