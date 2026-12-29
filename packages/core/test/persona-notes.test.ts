import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { LlmClient } from '../src/llm.js'
import type { Persona, Room } from '../src/engine/types.js'
import {
  NOTES_COMPRESS_BATCH,
  NOTES_MAX_COUNT,
  parseNotes,
  PersonaMemoryService,
  pickNotes,
  renderNotes,
} from '../src/memory/persona-notes.js'
import { DataDir } from '../src/store/data-dir.js'

const at = '2026-09-30T08:00:00.000Z'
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
const room: Room = {
  id: 'r1',
  title: '支付方案会',
  topic: '支付回调',
  personaIds: ['a', 'b'],
  mode: 'round_robin',
  budget: { maxSteps: 24, maxStepsPerPersona: 6, rounds: 2, contextChars: 24_000 },
  status: 'ended',
  createdAt: at,
  updatedAt: at,
}

test('备忘文件解析与渲染往返；总结段保留；按议题挑选，没命中取最近的', () => {
  const text =
    '> 早期备忘总结（2026-09-01 至 2026-09-10）：早期定了先做 BM25。\n\n- [2026-09-20 · 检索会] 我坚持先做 BM25 再谈向量\n- [2026-09-25] 支付回调必须幂等\n'
  const parsed = parseNotes(text)
  assert.equal(parsed.preface, '> 早期备忘总结（2026-09-01 至 2026-09-10）：早期定了先做 BM25。')
  assert.deepEqual(parsed.notes, [
    { date: '2026-09-20', room: '检索会', text: '我坚持先做 BM25 再谈向量' },
    { date: '2026-09-25', room: '', text: '支付回调必须幂等' },
  ])
  assert.equal(renderNotes(parsed.preface, parsed.notes), text)
  assert.deepEqual(
    pickNotes(parsed.notes, '支付回调怎么做').map((n) => n.text),
    ['支付回调必须幂等'],
  )
  assert.deepEqual(
    pickNotes(parsed.notes, '完全无关的词语').map((n) => n.text),
    ['我坚持先做 BM25 再谈向量', '支付回调必须幂等'],
  )
  assert.deepEqual(pickNotes([], 'x'), [])
})

test('afterTurn：给本轮发过言的岗位提炼备忘并追加；没发言的不提炼；关掉开关不提炼；开会时能挑出来', async () => {
  const data = new DataDir(await mkdtemp(join(tmpdir(), 'rt-notes-')), { now: () => new Date(at) })
  await data.init()
  const calls: string[] = []
  const llm: LlmClient = {
    async chatJson(_schema, system) {
      calls.push(system)
      return { notes: ['支付回调按订单号去重是底线', '  '] } as never
    },
    async chatText() {
      return '压缩后的总结'
    },
    async chatStream() {
      throw new Error('no')
    },
    async ping() {},
  }
  let enabled = true
  const svc = new PersonaMemoryService({ data, llm, now: () => new Date(at), enabled: () => enabled })
  await data.appendMessage('r1', {
    roomId: 'r1',
    turnId: 't1',
    senderType: 'persona',
    senderId: 'a',
    senderName: '甲',
    content: '回调要幂等',
  })
  await data.appendMessage('r1', {
    roomId: 'r1',
    turnId: 't1',
    senderType: 'persona',
    senderId: 'a',
    senderName: '甲',
    content: '总结一下',
    kind: 'convergence',
  })
  const messages = await data.readMessages('r1')
  await svc.afterTurn({ room, turnId: 't1', roster: [persona('a', '甲'), persona('b', '乙')], messages })
  assert.equal(calls.length, 1, '只有甲发过言')
  assert.match(calls[0], /你是甲（工程师）/)
  const text = await data.readPersonaMemory('a')
  assert.equal(text, '- [2026-09-30 · 支付方案会] 支付回调按订单号去重是底线\n')
  assert.equal(await data.readPersonaMemory('b'), '')
  assert.deepEqual(await svc.notesFor('a', '支付回调'), ['支付回调按订单号去重是底线（2026-09-30，支付方案会）'])

  enabled = false
  await svc.afterTurn({ room, turnId: 't1', roster: [persona('a', '甲')], messages })
  assert.equal(calls.length, 1, '关掉后不再提炼')

  await svc.clear('a')
  assert.equal(await data.readPersonaMemory('a'), '')
  await data.deletePersona('a')
})

test('append：超过条数上限时最早的 50 条压成一段总结；压缩失败则只丢弃', async () => {
  const data = new DataDir(await mkdtemp(join(tmpdir(), 'rt-notes-cap-')))
  await data.init()
  let fail = false
  const llm: LlmClient = {
    async chatJson() {
      throw new Error('no')
    },
    async chatText() {
      if (fail) throw new Error('压缩挂了')
      return '早期都在讨论支付与检索。'
    },
    async chatStream() {
      throw new Error('no')
    },
    async ping() {},
  }
  const svc = new PersonaMemoryService({ data, llm })
  const many = Array.from({ length: NOTES_MAX_COUNT + 1 }, (_, i) => ({ date: '2026-09-01', room: '', text: `第 ${i + 1} 条备忘` }))
  await svc.append('p', many)
  let parsed = parseNotes(await data.readPersonaMemory('p'))
  assert.equal(parsed.notes.length, NOTES_MAX_COUNT + 1 - NOTES_COMPRESS_BATCH)
  assert.equal(parsed.notes[0].text, `第 ${NOTES_COMPRESS_BATCH + 1} 条备忘`)
  assert.match(parsed.preface, /^> 早期备忘总结（2026-09-01 至 2026-09-01）：早期都在讨论支付与检索。$/)

  fail = true
  const more = Array.from({ length: NOTES_COMPRESS_BATCH }, (_, i) => ({ date: '2026-09-02', room: '', text: `新 ${i + 1}` }))
  await svc.append('p', more)
  parsed = parseNotes(await data.readPersonaMemory('p'))
  assert.equal(parsed.notes.length, NOTES_MAX_COUNT + 1 - NOTES_COMPRESS_BATCH)
  assert.match(parsed.preface, /早期都在讨论/, '压缩失败时保留旧总结')
})
