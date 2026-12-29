// 前后端同构的零依赖纯常量与枚举字典（不引入 zod 或 node:*，确保前端按需打包零体积膨胀）。

export type Platform = 'feishu' | 'wecom' | 'telegram' | 'fake'

export const PLATFORM_LABELS: Record<Platform, string> = {
  feishu: '飞书',
  wecom: '企业微信',
  telegram: 'Telegram',
  fake: '测试平台',
}

/** 平台凭据只存公司密钥名（$secret 的名字），不存值 */
export const CONNECTION_SECRET_KEYS: Record<Platform, readonly string[]> = {
  feishu: ['appId', 'appSecret'],
  wecom: ['botId', 'botSecret'],
  telegram: ['botToken'],
  fake: [],
}

export type Department =
  'management' | 'product' | 'engineering' | 'design' | 'quality' | 'growth' | 'operations' | 'finance_legal' | 'external'

export const DEPARTMENT_LABELS: Record<Department, string> = {
  management: '管理',
  product: '产品',
  engineering: '技术',
  design: '设计',
  quality: '质量',
  growth: '增长',
  operations: '运营',
  finance_legal: '财务法务',
  external: '外部',
}

export const DEFAULT_BUDGET = {
  maxSteps: 24,
  maxStepsPerPersona: 6,
  rounds: 2,
  contextChars: 24_000,
} as const

export type ExecutorCliId = 'claude' | 'codex' | 'opencode' | 'gemini' | 'qwen' | 'cursor' | 'copilot' | 'aider'

export const BUILTIN_EXECUTOR_IDS: readonly ExecutorCliId[] = [
  'claude',
  'codex',
  'opencode',
  'gemini',
  'qwen',
  'cursor',
  'copilot',
  'aider',
]

export function isBuiltinExecutorId(id: string): id is ExecutorCliId {
  return (BUILTIN_EXECUTOR_IDS as readonly string[]).includes(id)
}

export { classifyToolEvent, summarizeRunEvents, type TaskLiveProgress, type TaskStepItem, type TaskStepKind } from './executor/progress.js'
