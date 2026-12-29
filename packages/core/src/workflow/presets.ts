import type { WorkflowPreset } from './types.js'

export const WORKFLOW_PRESETS: WorkflowPreset[] = [
  {
    name: '研发迭代周会',
    description: '每周一讨论研发迭代，high 自动派发，其余待确认，手动审阅。',
    trigger: { kind: 'schedule', cron: '0 9 * * 1', timezone: 'Asia/Shanghai' },
    steps: {
      meeting: {
        templateId: 'dev_squad',
        topicTemplate: '{{company}} {{date}} 研发迭代周会。上次摘要：{{lastDigest}}。本次输入：{{input}}。明确优先级与验收标准。',
      },
      extract: { enabled: true },
      enqueue: { mode: 'auto', autoFilter: { priorities: ['high'] } },
      review: { mode: 'manual' },
      digest: { enabled: true },
    },
    enabled: true,
  },
  {
    name: '用户问题复盘',
    description: '手动复盘用户问题，所有行动项待确认，手动审阅。',
    trigger: { kind: 'manual' },
    steps: {
      meeting: {
        templateId: 'incident_review',
        topicTemplate: '{{company}} {{date}} 用户问题复盘：{{input}}。结合上次摘要 {{lastDigest}}，还原影响、根因与回归行动。',
      },
      extract: { enabled: true },
      enqueue: { mode: 'confirm' },
      review: { mode: 'manual' },
      digest: { enabled: true },
    },
    enabled: true,
  },
  {
    name: '上线前检查',
    description: '手动检查上线准备，只产出人工待办。',
    trigger: { kind: 'manual' },
    steps: {
      meeting: {
        templateId: 'release_check',
        topicTemplate:
          '{{company}} {{date}} 上线前检查：{{input}}。参考 {{lastDigest}}，核对质量、回滚、合规与客服准备；只产出人工待办，所有行动项的 executor 必须为 human。',
      },
      extract: { enabled: true },
      enqueue: { mode: 'confirm', autoFilter: { executors: ['human'] } },
      review: { mode: 'manual' },
      digest: { enabled: true },
    },
    enabled: true,
  },
]
