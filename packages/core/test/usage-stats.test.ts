import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { BudgetSchema } from '../src/engine/types.js'
import { DataDir } from '../src/store/data-dir.js'
import { TaskStore } from '../src/store/task-store.js'
import { computeCompanyUsage } from '../src/store/usage-stats.js'

test('computeCompanyUsage：按模型、岗位、执行者与房间聚合 Token，并支持时间窗口过滤', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rt-usage-'))
  try {
    const data = new DataDir(root)
    await data.init()
    const tasks = new TaskStore(data)

    await data.savePersona({
      id: 'p1',
      name: '老周',
      title: '架构师',
      department: 'engineering',
      responsibilities: [],
      concerns: [],
      style: '',
      authority: 'decide',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    })

    const room = await data.saveRoom({
      id: 'room-1',
      title: '多租户计费设计',
      topic: '按量计费方案',
      personaIds: ['p1'],
      mode: 'moderator',
      budget: BudgetSchema.parse({}),
      status: 'ended',
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-12-04T10:00:00.000Z',
    })

    // 40 天前的旧发言
    await data.appendMessage(room.id, {
      roomId: room.id,
      senderType: 'persona',
      senderId: 'p1',
      senderName: '老周',
      content: '旧发言',
      model: 'deepseek-chat',
      usage: { prompt: 1000, completion: 500 },
      createdAt: '2026-10-15T10:00:00.000Z',
    })

    // 今天的发言
    await data.appendMessage(room.id, {
      roomId: room.id,
      senderType: 'persona',
      senderId: 'p1',
      senderName: '老周',
      content: '建议按天聚合账单明细',
      model: 'qwen-max',
      usage: { prompt: 400, completion: 200 },
      createdAt: '2026-12-04T09:00:00.000Z',
    })

    await tasks.saveTask({
      id: 't1',
      roomId: room.id,
      title: '实现账单聚合 SQL',
      description: '',
      executor: 'claude',
      model: 'claude-sonnet-4',
      policy: 'sandbox',
      status: 'merged',
      inPlace: false,
      runs: ['r1'],
      result: {
        summary: 'done',
        diffStat: { files: 1, insertions: 20, deletions: 0 },
        changedFiles: ['billing.sql'],
        exitCode: 0,
        durationMs: 4500,
        tokens: 800,
      },
      createdAt: '2026-12-04T09:30:00.000Z',
      updatedAt: '2026-12-04T09:40:00.000Z',
    })

    const now = () => new Date('2026-12-04T12:00:00.000Z')

    const all = await computeCompanyUsage({ data, tasks, now })
    assert.equal(all.totals.discussionTokens, 2100)
    assert.equal(all.totals.taskTokens, 800)
    assert.equal(all.totals.totalTokens, 2900)
    assert.equal(all.byModel.length, 3)
    assert.equal(all.byModel[0]!.model, 'deepseek-chat')
    assert.equal(all.byPersona[0]!.totalTokens, 2100)
    assert.equal(all.byExecutor[0]!.executor, 'claude')
    assert.equal(all.byRoom[0]!.totalTokens, 2900)

    const last7d = await computeCompanyUsage({ data, tasks, days: 7, now })
    assert.equal(last7d.windowDays, 7)
    assert.equal(last7d.totals.discussionTokens, 600)
    assert.equal(last7d.totals.taskTokens, 800)
    assert.equal(last7d.totals.totalTokens, 1400)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
