import assert from 'node:assert/strict'
import { test } from 'node:test'
import { companyApp } from './helpers/company-app.js'

test('overview：初始空公司返回零值；汇总待回答/待审阅任务、暂停房间、待确认工作流与运行中状态', async () => {
  const { req, json, base, rt } = await companyApp()

  const empty = await (await req(`${base}/overview`)).json()
  assert.deepEqual(empty.counts, { rooms: 0, runningRooms: 0, pendingInbox: 0, runningTasks: 0, workflows: 0 })
  assert.deepEqual(empty.inbox, [])

  const templates = (await (await req(`${base}/templates`)).json()).templates as Array<{ id: string }>
  const room = await (
    await json(`${base}/rooms`, 'POST', {
      title: 'Q4 定价讨论',
      topic: '年付折扣方案',
      templateId: templates[0]!.id,
    })
  ).json()

  const pausedRoom = await rt.data.updateRoom(room.id, (r) => ({ ...r, status: 'paused' }))
  const t0 = Date.parse(pausedRoom.updatedAt)
  const iso = (offsetSec: number) => new Date(t0 + offsetSec * 1000).toISOString()

  await rt.tasks.saveTask({
    id: 'task-review-1',
    roomId: room.id,
    title: '更新定价页组件',
    description: '增加年付切换',
    executor: 'claude',
    policy: 'sandbox',
    status: 'needs_review',
    inPlace: false,
    runs: ['run-1'],
    result: {
      summary: '已完成年付价格切换',
      diffStat: { files: 2, insertions: 35, deletions: 4 },
      changedFiles: ['Pricing.tsx', 'Pricing.css'],
      exitCode: 0,
      durationMs: 1200,
    },
    createdAt: iso(10),
    updatedAt: iso(30),
  })

  await rt.tasks.saveTask({
    id: 'task-input-1',
    roomId: room.id,
    title: '配置 Stripe 价格 ID',
    description: '',
    executor: 'codex',
    policy: 'sandbox',
    status: 'needs_input',
    inPlace: false,
    runs: ['run-2'],
    result: {
      questions: '请提供年付版 Stripe Price ID',
      summary: '',
      diffStat: { files: 0, insertions: 0, deletions: 0 },
      changedFiles: [],
      exitCode: 0,
      durationMs: 500,
    },
    createdAt: iso(20),
    updatedAt: iso(60),
  })

  await rt.tasks.saveTask({
    id: 'task-running-1',
    roomId: room.id,
    title: '补齐单元测试',
    description: '',
    executor: 'claude',
    policy: 'sandbox',
    status: 'running',
    inPlace: false,
    runs: [],
    createdAt: iso(30),
    updatedAt: iso(90),
  })

  await rt.workflows.saveRun({
    id: 'wfrun-1',
    workflowId: 'wf-1',
    workflowName: '研发迭代周会',
    startedAt: iso(120),
    status: 'waiting_approval',
    phase: 'enqueue',
    roomId: room.id,
    taskIds: [],
    log: [],
  })

  const overview = await (await req(`${base}/overview`)).json()
  assert.equal(overview.counts.rooms, 1)
  assert.equal(overview.counts.pendingInbox, 4)
  assert.equal(overview.counts.runningTasks, 1)
  assert.deepEqual(
    overview.inbox.map((i: { kind: string }) => i.kind),
    ['workflow_approval', 'task_input', 'task_review', 'room_paused'],
  )
  assert.equal(overview.active.tasks[0]?.id, 'task-running-1')
  assert.equal(overview.studio?.featuredRoom?.id, room.id)
  assert.equal(overview.studio?.desks.length, 3)
  assert.equal(overview.pipeline?.coding.length, 1)
  assert.equal(overview.pipeline?.reviewing.length, 1)
  assert.equal(overview.pipeline?.deciding.length, 3)
})
