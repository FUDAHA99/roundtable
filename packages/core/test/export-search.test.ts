import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { renderRoomMarkdown, roomExportFilename } from '../src/engine/export-markdown.js'
import type { RoomExtract } from '../src/engine/session.js'
import { BudgetSchema, type Persona, type Room } from '../src/engine/types.js'
import { EXTRACT_FILE, writeAtomic } from '../src/store.js'
import { DataDir } from '../src/store/data-dir.js'
import { searchCompanyHistory } from '../src/store/search-rooms.js'
import { TaskStore } from '../src/store/task-store.js'

test('roomExportFilename：清洗非法字符并追加 -纪要.md', () => {
  assert.equal(roomExportFilename({ title: 'Q4: 定价 / 增长? 评审*' }), 'Q4- 定价 - 增长- 评审-纪要.md')
  assert.equal(roomExportFilename({ title: '   ...   ' }), '讨论室-纪要.md')
})

test('renderRoomMarkdown：输出完整纪要、表格管道符转义及不含讨论记录模式', () => {
  const roster: Persona[] = [
    {
      id: 'p1',
      name: '老周',
      title: '技术负责人',
      department: 'engineering',
      responsibilities: ['架构'],
      concerns: ['稳定性'],
      style: '直接',
      authority: 'decide',
      createdAt: '2026-12-03T00:00:00.000Z',
      updatedAt: '2026-12-03T00:00:00.000Z',
    },
  ]
  const room: Room = {
    id: 'r1',
    title: '支付网关迁移评审',
    topic: '把旧版回调切到新 Webhook 签名校验',
    personaIds: ['p1'],
    moderatorPersonaId: 'p1',
    deciderPersonaId: 'p1',
    mode: 'moderator',
    budget: BudgetSchema.parse({}),
    status: 'ended',
    workspace: { path: '/srv/app', isGit: true },
    createdAt: '2026-12-03T01:00:00.000Z',
    updatedAt: '2026-12-03T02:00:00.000Z',
  }
  const extracts: RoomExtract[] = [
    {
      roomId: 'r1',
      turnId: 't1',
      sessionId: '2026-12-03-pay',
      summary: '确定本周双写灰度，保留回滚开关。',
      decisions: ['启用 HMAC-SHA256 验签', '旧接口保留 7 天观察期'],
      disagreements: [],
      open_questions: ['监控告警阈值定 0.5% 还是 1%？'],
      action_items: [
        {
          id: 'a1',
          title: '实现 A|B 双路验签中间件',
          description: '支持新旧签名头\n并记录监控指标',
          rationale: '平滑过渡',
          priority: 'high',
          owner_role: '技术负责人',
          ownerPersonaId: 'p1',
        },
      ],
      model: 'deepseek-chat',
      extracted_at: '2026-12-03T01:30:00.000Z',
    },
  ]

  const full = renderRoomMarkdown({
    companyName: '星海科技',
    room,
    roster,
    extracts,
    tasks: [
      {
        id: 'tk1',
        roomId: 'r1',
        title: '编写验签中间件',
        description: '',
        executor: 'claude',
        policy: 'sandbox',
        status: 'merged',
        inPlace: false,
        runs: [],
        result: {
          summary: '已通过全部 12 个用例',
          diffStat: { files: 2, insertions: 80, deletions: 5 },
          changedFiles: ['verify.ts'],
          exitCode: 0,
          durationMs: 2000,
        },
        createdAt: '2026-12-03T01:35:00.000Z',
        updatedAt: '2026-12-03T01:40:00.000Z',
      },
    ],
    messages: [
      {
        id: 'm1',
        roomId: 'r1',
        seq: 1,
        senderType: 'persona',
        senderId: 'p1',
        senderName: '老周',
        content: '建议先加灰度开关再切流量。',
        createdAt: '2026-12-03T01:10:00.000Z',
      },
    ],
    includeTranscript: true,
  })

  assert.match(full, /# 支付网关迁移评审 — 会议纪要/)
  assert.match(full, /\*\*老周 · 技术负责人\*\* \[技术\]（主持人 · 拍板人）/)
  assert.match(full, /启用 HMAC-SHA256 验签/)
  assert.match(full, /实现 A\\\|B 双路验签中间件/)
  assert.match(full, /已通过全部 12 个用例/)
  assert.match(full, /## 讨论记录/)
  assert.match(full, /建议先加灰度开关再切流量/)

  const brief = renderRoomMarkdown({
    room,
    roster,
    extracts,
    tasks: [],
    messages: [
      {
        id: 'm1',
        roomId: 'r1',
        seq: 1,
        senderType: 'persona',
        senderId: 'p1',
        senderName: '老周',
        content: '建议先加灰度开关再切流量。',
        createdAt: '2026-12-03T01:10:00.000Z',
      },
    ],
    includeTranscript: false,
  })
  assert.doesNotMatch(brief, /## 讨论记录/)
})

test('searchCompanyHistory：跨房间检索标题、会议决议、任务与发言记录', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rt-search-'))
  try {
    const data = new DataDir(root)
    await data.init()
    const tasks = new TaskStore(data)

    const roomA = await data.saveRoom({
      id: 'room-a',
      title: '海外版 Stripe 接入方案',
      topic: '支持美元与欧元订阅扣款',
      personaIds: [],
      mode: 'moderator',
      budget: BudgetSchema.parse({}),
      status: 'ended',
      createdAt: '2026-12-03T01:00:00.000Z',
      updatedAt: '2026-12-03T02:00:00.000Z',
    })
    const roomB = await data.saveRoom({
      id: 'room-b',
      title: '官网首屏改版',
      topic: '提升注册转化率',
      personaIds: [],
      mode: 'moderator',
      budget: BudgetSchema.parse({}),
      status: 'idle',
      createdAt: '2026-12-03T03:00:00.000Z',
      updatedAt: '2026-12-03T04:00:00.000Z',
    })

    const { sessionId, dir } = await data.createSession(roomA.id, roomA.title)
    const extract: RoomExtract = {
      roomId: roomA.id,
      turnId: 'turn-1',
      sessionId,
      summary: '确定采用 Checkout Hosted 页面快速上线。',
      decisions: ['第一阶段不自建卡号表单，直接走托管收银台'],
      disagreements: [],
      open_questions: [],
      action_items: [],
      model: 'test',
      extracted_at: '2026-12-03T02:10:00.000Z',
    }
    await writeAtomic(join(dir, EXTRACT_FILE), JSON.stringify(extract, null, 2))

    await data.appendMessage(roomB.id, {
      roomId: roomB.id,
      senderType: 'user',
      senderName: '你',
      content: '首屏主按钮文案改成「免费开启圆桌讨论」试试看',
    })

    await tasks.saveTask({
      id: 't-hero',
      roomId: roomB.id,
      title: '更新 Hero 组件按钮配色',
      description: '使用深海蓝主色强调 CTA',
      executor: 'claude',
      policy: 'sandbox',
      status: 'needs_review',
      inPlace: false,
      runs: [],
      createdAt: '2026-12-03T04:10:00.000Z',
      updatedAt: '2026-12-03T04:20:00.000Z',
    })

    assert.deepEqual(await searchCompanyHistory({ data, tasks, query: '   ' }), [])

    const stripeHits = await searchCompanyHistory({ data, tasks, query: 'stripe' })
    assert.equal(stripeHits.length, 1)
    assert.equal(stripeHits[0]!.kind, 'room')
    assert.equal(stripeHits[0]!.roomId, 'room-a')

    const decisionHits = await searchCompanyHistory({ data, tasks, query: '托管收银台' })
    assert.equal(decisionHits.length, 1)
    assert.equal(decisionHits[0]!.kind, 'decision')
    assert.equal(decisionHits[0]!.roomId, 'room-a')

    const msgHits = await searchCompanyHistory({ data, tasks, query: '免费开启圆桌讨论' })
    assert.equal(msgHits.length, 1)
    assert.equal(msgHits[0]!.kind, 'message')
    assert.ok(msgHits[0]!.messageId)

    const taskHits = await searchCompanyHistory({ data, tasks, query: '深海蓝' })
    assert.equal(taskHits.length, 1)
    assert.equal(taskHits[0]!.kind, 'task')
    assert.equal(taskHits[0]!.roomId, 'room-b')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
