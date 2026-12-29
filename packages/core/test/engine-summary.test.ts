import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { LlmClient, StreamRequest, StreamResult } from '../src/llm.js'
import { RoomEngine, type PromptBuilders } from '../src/engine/room-engine.js'
import type { EngineEvent } from '../src/engine/events.js'
import type { Persona, Room } from '../src/engine/types.js'
import { DataDir } from '../src/store/data-dir.js'

const at = '2026-09-30T08:00:00.000Z'
const prompts: PromptBuilders = {
  persona: (p, _ctx, o) => `SYS[${p.name}]${o.memory ? '|记得:' + o.memory.join(';') : ''}`,
  convergence: (p) => `CONV[${p.name}]`,
  history: (msgs, _p, maxChars) => {
    const lines = msgs.map((m) => `[${m.senderName}]：${m.content}`)
    let text = lines.join('\n')
    while (text.length > maxChars && lines.length > 1) {
      lines.shift()
      text = lines.join('\n')
    }
    return text
  },
}
const persona = (id: string, name: string): Persona => ({
  id,
  name,
  title: '工程师',
  department: 'engineering',
  responsibilities: [],
  concerns: [],
  style: '',
  authority: 'advise',
  createdAt: at,
  updatedAt: at,
})

async function setup(opts: { summaryFails?: boolean; contextChars?: number; memory?: (id: string) => string[] } = {}) {
  const dir = new DataDir(await mkdtemp(join(tmpdir(), 'rt-engine-sum-')), { now: () => new Date(at) })
  await dir.init()
  await dir.savePersona(persona('a', '甲'))
  await dir.savePersona(persona('b', '乙'))
  const room: Room = {
    id: 'r1',
    title: '长会',
    topic: '检索方案',
    personaIds: ['a', 'b'],
    deciderPersonaId: 'a',
    mode: 'round_robin',
    // 每条发言约 120 字；滚动层预算 = contextChars 的一半
    budget: { maxSteps: 24, maxStepsPerPersona: 12, rounds: 6, contextChars: opts.contextChars ?? 2000 },
    status: 'idle',
    createdAt: at,
    updatedAt: at,
  }
  await dir.saveRoom(room)
  const requests: StreamRequest[] = []
  const summaryCalls: Array<{ system: string; user: string }> = []
  let n = 0
  const llm: LlmClient = {
    async chatJson() {
      throw new Error('no')
    },
    async chatText(system, user) {
      summaryCalls.push({ system, user })
      if (opts.summaryFails) throw new Error('摘要模型挂了')
      return `## 已定\n- 第 ${summaryCalls.length} 版提要\n## 未定\n- 无`
    },
    async ping() {},
    async chatStream(req): Promise<StreamResult> {
      requests.push(req)
      const text = `发言${++n}：${'内容'.repeat(55)}`
      req.onDelta(text)
      return { text, model: 'fake' }
    },
  }
  const events: EngineEvent[] = []
  const engine = new RoomEngine({
    data: dir,
    llm,
    prompts,
    retryDelayMs: 0,
    now: () => new Date(at),
    personaMemory: opts.memory ? async ({ persona: p }) => opts.memory!(p.id) : undefined,
  })
  engine.on('*', (e) => events.push(e))
  return { dir, engine, events, requests, summaryCalls, llm }
}

test('滚动摘要：历史超出滚动层预算后折成前情提要，只保留最近 6 条原文；摘要落盘并发事件；后续步骤复用并增量更新', async () => {
  const { dir, engine, events, requests, summaryCalls } = await setup()
  const turn = await engine.start('r1')
  assert.equal(turn.endReason, 'converged')
  assert.equal(turn.steps, 12)
  assert.ok(summaryCalls.length >= 1, '至少折过一次')
  assert.ok(summaryCalls.length < 12, '不是每步都重新摘要')

  const summaries = await dir.listSummaries('r1')
  assert.equal(summaries.length, 1, '同一轮只有一份提要文件，增量覆盖')
  assert.equal(summaries[0].turnId, turn.id)
  assert.match(summaries[0].text, /第 \d+ 版提要/)
  assert.ok(events.some((e) => e.type === 'summary'))

  // 折叠发生后的发言请求：历史以前情提要开头；原文至少保留最近 6 条，两次折叠之间可以多几条（没超预算就不折）
  const folded = requests.filter((r) => r.messages[0].content.startsWith('[前情提要]：【前情提要】'))
  assert.ok(folded.length > 0)
  for (const r of folded) {
    const lines = r.messages[0].content.split('\n').filter((l) => l.startsWith('[甲]') || l.startsWith('[乙]'))
    assert.ok(lines.length >= 1 && lines.length <= 8, `原文条数应在 1–8 之间，实际 ${lines.length}`)
    assert.match(r.messages[0].content, /版提要/)
  }
  assert.ok(
    requests.slice(0, 6).every((r) => !r.messages[0].content.includes('前情提要')),
    '前 6 步还没折',
  )
  // 第二次摘要的输入里带着第一版提要
  if (summaryCalls.length >= 2) assert.match(summaryCalls[1].user, /第 1 版提要/)
  // 收敛陈述也用了前情提要
  const conv = requests[requests.length - 1]
  assert.match(conv.system, /^CONV/)
  assert.match(conv.messages[0].content, /^\[前情提要\]/)
})

test('滚动摘要失败：退回直接截断，讨论继续；同一位置不反复重试', async () => {
  const { engine, summaryCalls, requests, dir } = await setup({ summaryFails: true })
  const turn = await engine.start('r1')
  assert.equal(turn.endReason, 'converged')
  assert.equal(turn.steps, 12)
  assert.ok(summaryCalls.length >= 1)
  assert.ok(summaryCalls.length <= 8, `失败后每来一条新发言最多再试一次，实际 ${summaryCalls.length}`)
  assert.deepEqual(await dir.listSummaries('r1'), [])
  assert.ok(requests.every((r) => !r.messages[0].content.includes('前情提要')))
})

test('岗位备忘钩子：挑出的备忘进系统提示词；重启续跑时从盘上恢复前情提要', async () => {
  const { engine, requests, dir } = await setup({ contextChars: 24_000, memory: (id) => (id === 'a' ? ['上次定了用 BM25'] : []) })
  await engine.start('r1')
  assert.ok(requests.some((r) => r.system === 'SYS[甲]|记得:上次定了用 BM25'))
  assert.ok(
    requests.some((r) => r.system === 'SYS[乙]'),
    '没有备忘的岗位不加那一节',
  )

  // 造一个 paused 的房间与已有提要，resume 后第一步的历史就带前情提要
  const room = (await dir.getRoom('r1'))!
  const turn = { id: 'turn-2', roomId: 'r1', startedAt: at, steps: 0, moderatorCalls: 0, tokens: 0 }
  await dir.saveTurn(turn)
  await dir.saveRoom({ ...room, status: 'paused', currentTurnId: turn.id })
  const old = await dir.appendMessage('r1', {
    roomId: 'r1',
    turnId: turn.id,
    senderType: 'persona',
    senderId: 'a',
    senderName: '甲',
    content: '旧发言',
  })
  await dir.saveSummary({ roomId: 'r1', turnId: turn.id, upToSeq: old.seq, text: '## 已定\n- 恢复出来的提要', updatedAt: at })
  const before = requests.length
  const ended = new Promise<void>((resolve) => engine.on('turn_end', () => resolve()))
  await engine.resume('r1')
  await ended
  assert.match(
    requests[before].messages[0].content,
    new RegExp(`^\\[前情提要\\]：【前情提要】（覆盖到第 ${old.seq} 条发言.*\\n## 已定\\n- 恢复出来的提要`),
  )
  assert.equal(requests[before].messages[0].content.includes('旧发言'), false, 'upToSeq 之前的原文不再出现')
})
