import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { extractMentionedPersonas, nextMentionedPersona } from '../src/engine/mentions.js'
import { RoomEngine } from '../src/engine/room-engine.js'
import { BudgetSchema, type Persona } from '../src/engine/types.js'
import type { LlmClient } from '../src/llm.js'
import { DataDir } from '../src/store/data-dir.js'

const ROSTER: Persona[] = [
  {
    id: 'p1',
    name: '陈总',
    title: '产品负责人',
    department: 'product',
    responsibilities: [],
    concerns: [],
    style: '',
    authority: 'decide',
    createdAt: '2026-12-04T00:00:00.000Z',
    updatedAt: '2026-12-04T00:00:00.000Z',
  },
  {
    id: 'p2',
    name: 'Alex',
    title: '前端工程师',
    department: 'engineering',
    responsibilities: [],
    concerns: [],
    style: '',
    authority: 'execute',
    createdAt: '2026-12-04T00:00:00.000Z',
    updatedAt: '2026-12-04T00:00:00.000Z',
  },
  {
    id: 'p3',
    name: '老周',
    title: '系统架构师',
    department: 'engineering',
    responsibilities: [],
    concerns: [],
    style: '',
    authority: 'advise',
    createdAt: '2026-12-04T00:00:00.000Z',
    updatedAt: '2026-12-04T00:00:00.000Z',
  },
]

test('extractMentionedPersonas：支持称呼/职位/全角＠/紧贴中文，排除代码块与邮箱地址', () => {
  const hit1 = extractMentionedPersonas(
    '@老周帮我看下索引，另外 ＠前端工程师 也评估下接口，`@陈总` 和 ```ts\n// @陈总\n``` 不算，邮箱 dev@Alex.com 和 @Alexander 也不算',
    ROSTER,
  )
  assert.deepEqual(
    hit1.map((p) => p.id),
    ['p3', 'p2'],
  )

  const hit2 = extractMentionedPersonas('请 @Alex 和 @老周 再确认一下 @老周', ROSTER)
  assert.deepEqual(
    hit2.map((p) => p.id),
    ['p2', 'p3'],
  )
})

test('nextMentionedPersona：按点名顺序逐个返回未回应岗位，全部回应或超步数上限后返回 undefined', () => {
  const baseMsg = {
    id: 'u1',
    roomId: 'r1',
    seq: 1,
    senderType: 'user' as const,
    senderName: '你',
    content: '@老周 @陈总 你们先表态',
    createdAt: '2026-12-04T01:00:00.000Z',
  }

  assert.equal(nextMentionedPersona({ history: [baseMsg], roster: ROSTER, spoken: new Map(), maxStepsPerPersona: 3 })?.id, 'p3')

  const afterFirst = [
    baseMsg,
    {
      id: 'm2',
      roomId: 'r1',
      seq: 2,
      senderType: 'persona' as const,
      senderId: 'p3',
      senderName: '老周',
      content: '后端没问题',
      createdAt: '2026-12-04T01:01:00.000Z',
    },
  ]
  assert.equal(nextMentionedPersona({ history: afterFirst, roster: ROSTER, spoken: new Map([['p3', 1]]), maxStepsPerPersona: 3 })?.id, 'p1')

  // 若 p1 已达到 maxStepsPerPersona 上限，则跳过并返回 undefined
  assert.equal(
    nextMentionedPersona({
      history: afterFirst,
      roster: ROSTER,
      spoken: new Map([
        ['p3', 1],
        ['p1', 3],
      ]),
      maxStepsPerPersona: 3,
    }),
    undefined,
  )
})

test('RoomEngine 集成：用户在开场留言 @老周 时，固定轮转模式下老周优先第一步发言，随后恢复轮转顺序', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rt-mention-engine-'))
  try {
    const data = new DataDir(root)
    await data.init()
    for (const p of ROSTER) await data.savePersona(p)

    const room = await data.saveRoom({
      id: 'room-rr',
      title: '数据库拆分评审',
      topic: '评估读写分离风险',
      personaIds: ['p1', 'p2', 'p3'],
      deciderPersonaId: 'p1',
      mode: 'round_robin',
      budget: BudgetSchema.parse({ rounds: 1, maxSteps: 10, maxStepsPerPersona: 4 }),
      status: 'idle',
      createdAt: '2026-12-04T00:00:00.000Z',
      updatedAt: '2026-12-04T00:00:00.000Z',
    })

    const receivedInstructions: Array<{ personaName: string; instruction?: string }> = []
    const fakeLlm: LlmClient = {
      async chatJson() {
        throw new Error('unexpected')
      },
      async chatText() {
        return ''
      },
      async chatStream({ system, onDelta }) {
        const text = `回应（${system.slice(0, 20)}）`
        onDelta?.(text)
        return { text, model: 'mock-model', usage: { prompt: 10, completion: 5 } }
      },
      async ping() {},
    }

    const engine = new RoomEngine({
      data,
      llm: fakeLlm,
      rollingSummary: false,
      prompts: {
        persona: (persona, _ctx, opts) => {
          receivedInstructions.push({ personaName: persona.name, instruction: opts.instruction })
          return `${persona.name}`
        },
        convergence: (speaker) => `收敛:${speaker.name}`,
        history: (msgs) => msgs.map((m) => `${m.senderName}: ${m.content}`).join('\n'),
      },
    })

    await engine.interject(room.id, '@老周 请先从架构视角评估一下')
    const turn = await engine.start(room.id)
    assert.equal(turn.endReason, 'converged')

    // 原本轮转顺序为 陈总 -> Alex -> 老周（共 3 步：rounds=1 * 3 人 = 3 步）
    // 因开场 @老周，第一步由老周优先发言且携带点名指令，随后按轮转索引继续跑满本轮预算
    assert.equal(receivedInstructions[0]!.personaName, '老周')
    assert.match(receivedInstructions[0]!.instruction ?? '', /@点名/)
    assert.equal(receivedInstructions.length, 3)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
