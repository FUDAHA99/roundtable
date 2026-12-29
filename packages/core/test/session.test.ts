import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { z } from 'zod'
import type { LlmClient } from '../src/llm.js'
import { buildRoomExtractSystem, extractTurn, listRoomExtracts, resolveOwner, turnToTranscript } from '../src/engine/session.js'
import { EXTRACT_SYSTEM, PRIORITY_GUIDE } from '../src/extract/extract.js'
import type { Message, Persona, Room, Turn } from '../src/engine/types.js'
import { DataDir } from '../src/store/data-dir.js'

const at = '2026-09-30T08:00:00.000Z'
const persona = (id: string, name: string, title: string): Persona => ({
  id,
  name,
  title,
  department: 'engineering',
  responsibilities: ['职责一'],
  concerns: [],
  style: '',
  authority: 'advise',
  createdAt: at,
  updatedAt: at,
})
const roster = [persona('pm', '林珊', '项目经理'), persona('backend', '老赵', '后端工程师'), persona('qa', '何静', '测试工程师')]
const personas = new Map(roster.map((p) => [p.id, p]))
const room: Room = {
  id: 'r1',
  title: '支付方案',
  topic: '幂等',
  personaIds: roster.map((p) => p.id),
  moderatorPersonaId: 'pm',
  mode: 'round_robin',
  budget: { maxSteps: 24, maxStepsPerPersona: 6, rounds: 1, contextChars: 24_000 },
  status: 'ended',
  createdAt: at,
  updatedAt: at,
}
const msg = (over: Partial<Message>): Message => ({
  id: 'm',
  roomId: 'r1',
  turnId: 't1',
  seq: 1,
  senderType: 'persona',
  senderName: 'x',
  content: 'c',
  createdAt: at,
  ...over,
})

test('turnToTranscript：发言人写成称呼·职位，用户是你，收敛陈述加标签，失败步与摘要不进记录', () => {
  const t = turnToTranscript(
    room,
    [
      msg({ senderId: 'backend', senderName: '老赵', content: '建议唯一约束' }),
      msg({ senderType: 'user', senderName: '你', content: '预算一万' }),
      msg({ senderType: 'system', senderName: '系统', content: '（老赵 本步失败：x）', kind: 'failed_step' }),
      msg({ senderType: 'system', senderName: '系统', content: '上一轮摘要', kind: 'digest' }),
      msg({ senderType: 'moderator', senderId: 'pm', senderName: '林珊', content: '预算多少？', kind: 'moderator_question' }),
      msg({ senderId: 'pm', senderName: '林珊', content: '## 决议\n- 做', kind: 'convergence' }),
    ],
    personas,
  )
  assert.equal(t.title, '支付方案')
  assert.deepEqual(
    t.messages.map((m) => [m.speaker, m.role]),
    [
      ['老赵·后端工程师', 'agent'],
      ['你', 'human'],
      ['林珊·项目经理', 'moderator'],
      ['林珊·项目经理', 'agent'],
    ],
  )
  assert.match(t.messages[3].text, /^【收敛陈述】\n## 决议/)
})

test('resolveOwner：职位全等 > 职位包含 > 称呼 > 兜底', () => {
  assert.equal(resolveOwner('后端工程师', roster)?.id, 'backend')
  assert.equal(resolveOwner('后端', roster)?.id, 'backend')
  assert.equal(resolveOwner('测试', roster)?.id, 'qa')
  assert.equal(resolveOwner('林珊', roster)?.id, 'pm')
  assert.equal(resolveOwner('市场', roster, roster[0])?.id, 'pm')
  assert.equal(resolveOwner('', roster, roster[0])?.id, 'pm')
  assert.equal(resolveOwner('市场', roster), undefined)
})

function fakeLlm(reply: unknown, capture: { system?: string; user?: string } = {}): LlmClient {
  return {
    async chatJson<T>(schema: z.ZodType<T>, system: string, user: string): Promise<T> {
      capture.system = system
      capture.user = user
      return schema.parse(reply)
    },
    async chatText() {
      throw new Error('no')
    },
    async chatStream() {
      throw new Error('no')
    },
    async ping() {},
  }
}

test('extractTurn：写 transcript.md 与 extract.json，行动项归到岗位，Turn 记下 sessionId，提示词含阵容表', async () => {
  const data = new DataDir(await mkdtemp(join(tmpdir(), 'rt-session-')), { now: () => new Date(at), warn: () => {} })
  await data.init()
  await data.saveRoom(room)
  const turn: Turn = {
    id: 't1',
    roomId: 'r1',
    startedAt: at,
    endedAt: at,
    endReason: 'converged',
    steps: 2,
    moderatorCalls: 0,
    tokens: 100,
  }
  await data.saveTurn(turn)
  await data.appendMessage('r1', {
    roomId: 'r1',
    turnId: 't1',
    senderType: 'persona',
    senderId: 'backend',
    senderName: '老赵',
    content: '以 out_trade_no 做唯一约束',
  })
  await data.appendMessage('r1', {
    roomId: 'r1',
    turnId: 't1',
    senderType: 'persona',
    senderId: 'pm',
    senderName: '林珊',
    content: '## 决议\n- 幂等',
    kind: 'convergence',
  })
  const capture: { system?: string; user?: string } = {}
  const llm = fakeLlm(
    {
      summary: '总结',
      decisions: ['幂等'],
      disagreements: [],
      open_questions: ['返回什么错误码'],
      action_items: [
        { title: '实现幂等回调', description: '背景…', rationale: '讨论定的', owner_role: '后端工程师', priority: 'high' },
        { title: '写发布公告', description: '…', rationale: '…', owner_role: '市场', priority: 'low' },
      ],
    },
    capture,
  )
  const r = await extractTurn({ data, llm, room, turn, roster, model: 'fake-model', now: () => new Date(at) })
  assert.match(r.sessionId, /^2026-09-30-支付方案$/)
  assert.deepEqual(
    r.extract.action_items.map((a) => [a.id, a.ownerPersonaId]),
    [
      ['a1', 'backend'],
      ['a2', 'pm'],
    ],
    '不认识的岗位兜底到主持人',
  )
  assert.equal(r.extract.model, 'fake-model')
  assert.equal(r.extract.turnId, 't1')
  assert.match(capture.system!, /在座岗位[\s\S]*后端工程师/)
  assert.match(capture.user!, /老赵·后端工程师：以 out_trade_no/)
  assert.match(await readFile(join(r.dir, 'transcript.md'), 'utf8'), /^# 支付方案\n\n## 老赵·后端工程师/)
  const onDisk = JSON.parse(await readFile(join(r.dir, 'extract.json'), 'utf8'))
  assert.equal(onDisk.action_items[0].ownerPersonaId, 'backend')
  assert.equal((await data.getTurn('r1', 't1'))?.sessionId, r.sessionId)
  const list = await listRoomExtracts(data, 'r1')
  assert.equal(list.length, 1)
  assert.equal(list[0].sessionId, r.sessionId)
})

test('extractTurn：本轮没有岗位发言时抛错，不建会话目录', async () => {
  const data = new DataDir(await mkdtemp(join(tmpdir(), 'rt-session-')), { now: () => new Date(at), warn: () => {} })
  await data.init()
  await data.saveRoom(room)
  const turn: Turn = { id: 't1', roomId: 'r1', startedAt: at, steps: 0, moderatorCalls: 0, tokens: 0 }
  await data.appendMessage('r1', { roomId: 'r1', turnId: 't1', senderType: 'user', senderName: '你', content: '只有我说话' })
  await assert.rejects(extractTurn({ data, llm: fakeLlm({}), room, turn, roster, model: 'm' }), /没有岗位发言/)
  assert.deepEqual(await listRoomExtracts(data, 'r1'), [])
})

test('提取提示词给出优先级分档标准，不再只写 high / medium / low', () => {
  const system = buildRoomExtractSystem([])
  assert.ok(system.includes(PRIORITY_GUIDE))
  assert.ok(EXTRACT_SYSTEM.includes(PRIORITY_GUIDE))
  assert.match(PRIORITY_GUIDE, /不要全标 high/)
  assert.match(PRIORITY_GUIDE, /至少要有一条不是 high/)
})

test('turnToTranscript：客人发言按发言人原名记为 human；提取提示词要求客人的要求不能直接成为决定', () => {
  const t = turnToTranscript(
    room,
    [
      msg({ senderType: 'guest', senderName: '客户·张三', content: '下周上线' }),
      msg({ senderId: 'backend', senderName: '老赵', content: '下周来不及' }),
    ],
    personas,
  )
  assert.deepEqual(
    t.messages.map((m) => [m.speaker, m.role]),
    [
      ['客户·张三', 'human'],
      ['老赵·后端工程师', 'agent'],
    ],
  )
  assert.match(buildRoomExtractSystem(roster), /客户·…[\s\S]*不能直接记成 decisions/)
})
