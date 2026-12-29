import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PRESET_TEMPLATES } from '../src/engine/presets.js'
import {
  WORKFLOW_PRESETS,
  WorkflowPresetSchema,
  WorkflowRunSchema,
  WorkflowRunStatusSchema,
  WorkflowSchema,
  WorkflowStepsSchema,
  WorkflowTriggerSchema,
} from '../src/workflow/index.js'

test('三个工作流预置通过 schema，使用真实团队模板与设计中的派发策略', () => {
  assert.deepEqual(
    WORKFLOW_PRESETS.map((preset) => preset.name),
    ['研发迭代周会', '用户问题复盘', '上线前检查'],
  )
  for (const preset of WORKFLOW_PRESETS) {
    assert.deepEqual(WorkflowPresetSchema.parse(preset), preset)
    assert.ok(PRESET_TEMPLATES.some((template) => template.id === preset.steps.meeting.templateId))
    assert.equal(preset.steps.review.mode, 'manual')
  }
  const [weekly, incident, release] = WORKFLOW_PRESETS
  assert.deepEqual(weekly.trigger, { kind: 'schedule', cron: '0 9 * * 1', timezone: 'Asia/Shanghai' })
  assert.equal(weekly.steps.enqueue.mode, 'auto')
  assert.deepEqual(weekly.steps.enqueue.autoFilter?.priorities, ['high'])
  assert.deepEqual(incident.trigger, { kind: 'manual' })
  assert.equal(incident.steps.enqueue.mode, 'confirm')
  assert.deepEqual(release.trigger, { kind: 'manual' })
  assert.equal(release.steps.enqueue.mode, 'confirm')
  assert.deepEqual(release.steps.enqueue.autoFilter?.executors, ['human'])
  assert.match(release.steps.meeting.topicTemplate, /executor 必须为 human/)
})

test('省略步骤对象与空对象都补齐缺省值，会议覆盖配置保持可选', () => {
  const meeting = { templateId: 'dev_squad', topicTemplate: '{{input}}' }
  const expected = {
    meeting,
    extract: { enabled: true },
    enqueue: { mode: 'confirm' },
    review: { mode: 'manual' },
    digest: { enabled: true },
  }
  assert.deepEqual(WorkflowStepsSchema.parse({ meeting }), expected)
  assert.deepEqual(WorkflowStepsSchema.parse({ meeting, extract: {}, enqueue: {}, review: {}, digest: {} }), expected)
  const preset = WorkflowPresetSchema.parse({ name: '示例', trigger: { kind: 'manual' }, steps: { meeting } })
  assert.equal(preset.description, '')
  assert.equal(preset.enabled, true)
  assert.equal(preset.steps.meeting.budget, undefined)
  const steps = WorkflowStepsSchema.parse({ meeting: { ...meeting, budget: {} }, digest: { enabled: false } })
  assert.equal(steps.meeting.budget?.maxSteps, 24)
  assert.equal(steps.digest.enabled, false)
  const workflow = WorkflowSchema.parse({ ...preset, id: 'weekly', companyId: 'default', createdAt: '2026-09-30', updatedAt: '2026-09-30' })
  assert.equal(workflow.id, 'weekly')
  assert.equal(WorkflowSchema.safeParse(preset).success, false)
})

test('cron 拒绝非字符串与空白，非空字符串的语法留给运行器', () => {
  for (const cron of [123, null, [], '', '   ']) {
    assert.equal(WorkflowTriggerSchema.safeParse({ kind: 'schedule', cron, timezone: 'Asia/Shanghai' }).success, false)
  }
  assert.equal(WorkflowTriggerSchema.safeParse({ kind: 'schedule', cron: 'later', timezone: 'Asia/Shanghai' }).success, true)
  assert.equal(WorkflowTriggerSchema.safeParse({ kind: 'schedule', cron: '* * * * *' }).success, false)
})

test('工作流运行记录支持六种状态，补齐任务和日志，拒绝未知状态', () => {
  const base = { id: 'run-1', workflowId: 'weekly', startedAt: '2026-09-30', roomId: 'room-1' }
  for (const status of ['running', 'waiting_approval', 'waiting_input', 'done', 'failed', 'cancelled']) {
    assert.equal(WorkflowRunStatusSchema.safeParse(status).success, true)
    assert.deepEqual(WorkflowRunSchema.parse({ ...base, status }), {
      ...base,
      status,
      workflowName: '',
      phase: 'meeting',
      taskIds: [],
      log: [],
    })
  }
  assert.equal(WorkflowRunSchema.safeParse({ ...base, status: 'unknown' }).success, false)
  const finished = {
    ...base,
    status: 'done',
    workflowName: '周会',
    phase: 'done',
    endedAt: '2026-10-01',
    turnId: 'turn-1',
    sessionId: 'session-1',
    taskIds: ['task-1'],
    log: ['完成'],
  }
  assert.deepEqual(WorkflowRunSchema.parse(finished), finished)
})

test('自动合并要求退出码为零，筛选限制为正整数，通知事件有限定', () => {
  const meeting = { templateId: 'dev_squad', topicTemplate: '示例' }
  for (const steps of [
    { meeting, extract: { enabled: false } },
    { meeting, review: { autoMergeWhen: { exitCode0: false } } },
    { meeting, enqueue: { autoFilter: { maxTasks: 0 } } },
    { meeting, enqueue: { autoFilter: { priorities: ['urgent'] } } },
    { meeting, review: { autoMergeWhen: { maxFiles: 1.5 } } },
    { meeting, notify: { channelId: 'ops', on: ['running'] } },
  ])
    assert.equal(WorkflowStepsSchema.safeParse(steps).success, false)
  const steps = WorkflowStepsSchema.parse({ meeting, review: { mode: 'auto_merge_sandbox', autoMergeWhen: {} } })
  assert.equal(steps.review.autoMergeWhen?.exitCode0, true)
})
