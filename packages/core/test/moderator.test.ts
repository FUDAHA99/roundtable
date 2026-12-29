import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { z } from 'zod'
import type { LlmClient, StreamRequest, StreamResult } from '../src/llm.js'
import { trailingRun, type ModeratorDecision } from '../src/engine/moderator.js'
import { RoomEngine, type PromptBuilders } from '../src/engine/room-engine.js'
import type { Message, Persona, Room } from '../src/engine/types.js'
import { DataDir } from '../src/store/data-dir.js'

const at = '2026-09-30T08:00:00.000Z'

/** 假 LLM：chatJson 按剧本给主持人决策，chatStream 给岗位发言 */
function fakeLlm(decisions: Array<ModeratorDecision | Error>) {
  const jsonCalls: Array<{ system: string; user: string }> = []
  const streams: StreamRequest[] = []
  let speakN = 0
  const llm: LlmClient = {
    async chatJson<T>(schema: z.ZodType<T>, system: string, user: string): Promise<T> {
      jsonCalls.push({ system, user })
      const next = decisions.shift()
      if (!next) throw new Error('剧本用完了')
      if (next instanceof Error) throw next
      return schema.parse(next)
    },
    async chatText() {
      throw new Error('no')
    },
    async ping() {},
    async chatStream(req): Promise<StreamResult> {
      streams.push(req)
      const text = `发言${speakN++}`
      req.onDelta(text)
      return { text, model: 'fake' }
    },
  }
  return { llm, jsonCalls, streams }
}

const prompts: PromptBuilders = {
  persona: (p, _c, o) => `SYS[${p.name}|${o.instruction ?? ''}]`,
  convergence: (p) => `CONV[${p.name}]`,
  history: (msgs) => msgs.map((m) => `[${m.senderName}]：${m.content}`).join('\n'),
  moderator: (m, _c, o) => `MOD[${m.name}|left=${o.stepsLeft}|decider=${o.hasDecider}]`,
}

const persona = (id: string, name: string, over: Partial<Persona> = {}): Persona => ({
  id,
  name,
  title: over.title ?? '工程师',
  department: 'engineering',
  responsibilities: [],
  concerns: [],
  style: '',
  authority: 'advise',
  createdAt: at,
  updatedAt: at,
  ...over,
})

async function setup(decisions: Array<ModeratorDecision | Error>, roomOver: Partial<Room> = {}) {
  const dir = new DataDir(await mkdtemp(join(tmpdir(), 'rt-mod-')), { now: () => new Date(at), warn: () => {} })
  await dir.init()
  for (const p of [
    persona('mod', '林珊', { title: '项目经理' }),
    persona('a', '甲'),
    persona('b', '乙'),
    persona('boss', '方总', { title: 'CEO', authority: 'decide' }),
  ])
    await dir.savePersona(p)
  await dir.saveRoom({
    id: 'r1',
    title: '会',
    topic: '议题',
    personaIds: ['mod', 'a', 'b', 'boss'],
    moderatorPersonaId: 'mod',
    deciderPersonaId: 'boss',
    mode: 'moderator',
    budget: { maxSteps: 24, maxStepsPerPersona: 6, rounds: 2, contextChars: 24_000 },
    status: 'idle',
    createdAt: at,
    updatedAt: at,
    ...roomOver,
  })
  const fake = fakeLlm(decisions)
  const engine = new RoomEngine({ data: dir, llm: fake.llm, prompts, retryDelayMs: 0, now: () => new Date(at) })
  const errors: string[] = []
  engine.on('error', (e) => errors.push(e.error))
  return { dir, engine, errors, ...fake }
}

test('trailingRun：统计历史末尾同一岗位连续发言数，用户或系统消息打断', () => {
  const m = (senderType: Message['senderType'], senderId: string | undefined, kind?: Message['kind']): Message => ({
    id: 'x',
    roomId: 'r',
    seq: 1,
    senderType,
    senderId,
    senderName: 'n',
    content: 'c',
    createdAt: at,
    kind,
  })
  assert.deepEqual(trailingRun([]), { personaId: undefined, count: 0 })
  assert.deepEqual(trailingRun([m('persona', 'a'), m('persona', 'a')]), { personaId: 'a', count: 2 })
  assert.deepEqual(trailingRun([m('persona', 'a'), m('persona', 'b')]), { personaId: 'b', count: 1 })
  assert.deepEqual(trailingRun([m('persona', 'a'), m('user', undefined), m('persona', 'a')]), { personaId: 'a', count: 1 })
  assert.deepEqual(trailingRun([m('persona', 'a'), m('moderator', 'mod', 'moderator_question')]), { personaId: 'a', count: 1 })
})

test('主持人依次点人、点拍板人表态、收敛；主持人调用计入 moderatorCalls，拍板人写收敛陈述', async () => {
  const { dir, engine, streams, jsonCalls } = await setup([
    { action: 'speak', personaId: 'a', instruction: '先说现状', reason: 'r1' },
    { action: 'speak', personaId: 'b', reason: 'r2' },
    { action: 'ask_decider', reason: '分歧充分' },
    { action: 'converge', reason: '有共识了' },
  ])
  const turn = await engine.start('r1')
  assert.equal(turn.endReason, 'converged')
  assert.equal(turn.steps, 3)
  assert.equal(turn.moderatorCalls, 4)
  const msgs = await dir.readMessages('r1')
  assert.deepEqual(
    msgs.map((m) => `${m.senderName}${m.kind ? ':' + m.kind : ''}`),
    ['甲', '乙', '方总', '方总:convergence'],
  )
  assert.match(streams[0].system, /先说现状/, '主持人的引导进了岗位提示词')
  assert.match(streams[2].system, /请你表态/, 'ask_decider 默认引导')
  assert.match(jsonCalls[0].system, /^MOD\[林珊\|left=24\|decider=true\]/)
  assert.match(jsonCalls[0].user, /讨论刚开始/)
  assert.match(jsonCalls[1].user, /\[甲\]：发言0/)
})

test('护栏：无效人选重试一次并附上可选 id；仍无效则轮转补位；选主持人自己也无效', async () => {
  const { dir, engine, jsonCalls } = await setup([
    { action: 'speak', personaId: 'nope', reason: '' },
    { action: 'speak', personaId: 'mod', reason: '' }, // 重试仍无效（主持人自己）
    { action: 'converge', reason: '' },
  ])
  await engine.start('r1')
  assert.match(jsonCalls[1].user, /无效/)
  assert.match(jsonCalls[1].user, /a（甲·工程师）/)
  const msgs = await dir.readMessages('r1')
  assert.equal(msgs[0].senderName, '甲', '轮转补位选了第一个可发言的人')
})

test('护栏：同一人连续超过 2 次改点别人', async () => {
  const { dir, engine } = await setup([
    { action: 'speak', personaId: 'a', reason: '' },
    { action: 'speak', personaId: 'a', reason: '' },
    { action: 'speak', personaId: 'a', reason: '' },
    { action: 'converge', reason: '' },
  ])
  await engine.start('r1')
  const msgs = await dir.readMessages('r1')
  assert.deepEqual(
    msgs.filter((m) => !m.kind).map((m) => m.senderName),
    ['甲', '甲', '乙'],
  )
})

test('ask_user：引擎落一条主持人提问并暂停；用户插话后继续', async () => {
  const { dir, engine } = await setup([
    { action: 'ask_user', instruction: '预算到底是多少？', reason: '缺信息' },
    { action: 'speak', personaId: 'a', reason: '' },
    { action: 'converge', reason: '' },
  ])
  const paused = new Promise<void>((resolve) => engine.on('status', (e) => e.status === 'paused' && resolve()))
  const p = engine.start('r1')
  await paused
  let msgs = await dir.readMessages('r1')
  assert.equal(msgs[0].kind, 'moderator_question')
  assert.equal(msgs[0].content, '预算到底是多少？')
  assert.equal(msgs[0].senderName, '林珊')
  await engine.interject('r1', '一万')
  await engine.resume('r1')
  const turn = await p
  assert.equal(turn.endReason, 'converged')
  msgs = await dir.readMessages('r1')
  assert.deepEqual(
    msgs.map((m) => m.senderName),
    ['林珊', '你', '甲', '方总'],
  )
})

test('主持人调用失败时该步退回轮转，讨论继续', async () => {
  const { dir, engine, errors } = await setup([new Error('模型 500'), { action: 'converge', reason: '' }])
  const turn = await engine.start('r1')
  assert.equal(turn.endReason, 'converged')
  assert.equal((await dir.readMessages('r1'))[0].senderName, '甲')
  assert.ok(errors.some((e) => e.includes('调度失败，改用轮转')))
})

test('步数用尽时不再问主持人，直接收敛', async () => {
  const { engine, jsonCalls } = await setup([{ action: 'speak', personaId: 'a', reason: '' }], {
    budget: { maxSteps: 1, maxStepsPerPersona: 6, rounds: 2, contextChars: 24_000 },
  })
  const turn = await engine.start('r1')
  assert.equal(turn.endReason, 'budget')
  assert.equal(jsonCalls.length, 1)
})

test('没有主持人提示词或没设主持人时退回轮转并告警', async () => {
  const { engine, errors } = await setup([], {
    moderatorPersonaId: undefined,
    budget: { maxSteps: 24, maxStepsPerPersona: 6, rounds: 1, contextChars: 24_000 },
  })
  const turn = await engine.start('r1')
  assert.equal(turn.endReason, 'converged')
  assert.ok(errors.some((e) => e.includes('没有设主持人')))
})
