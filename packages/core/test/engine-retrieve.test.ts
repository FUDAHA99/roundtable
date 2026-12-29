import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { LlmClient, StreamRequest, StreamResult } from '../src/llm.js'
import { RoomEngine, type PromptBuilders } from '../src/engine/room-engine.js'
import type { Persona, Room } from '../src/engine/types.js'
import { DataDir } from '../src/store/data-dir.js'

const at = '2026-09-30T08:00:00.000Z'

const prompts: PromptBuilders = {
  persona: (p) => `SYS[${p.name}]`,
  convergence: (p) => `CONV[${p.name}]`,
  history: (msgs) => msgs.map((m) => `[${m.senderName}]：${m.content}`).join('\n'),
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

test('引擎的知识库钩子：检索文本拼进系统提示词，引用记到消息上；检索抛错不影响发言', async () => {
  const dir = new DataDir(await mkdtemp(join(tmpdir(), 'rt-engine-kb-')), { now: () => new Date(at) })
  await dir.init()
  await dir.savePersona(persona('a', '甲'))
  const room: Room = {
    id: 'r1',
    title: '会',
    topic: '登录超时',
    personaIds: ['a'],
    mode: 'round_robin',
    budget: { maxSteps: 4, maxStepsPerPersona: 4, rounds: 2, contextChars: 24_000 },
    status: 'idle',
    createdAt: at,
    updatedAt: at,
  }
  await dir.saveRoom(room)
  const requests: StreamRequest[] = []
  const llm: LlmClient = {
    async chatJson() {
      throw new Error('no')
    },
    async chatText() {
      throw new Error('no')
    },
    async ping() {},
    async chatStream(req): Promise<StreamResult> {
      requests.push(req)
      req.onDelta('好')
      return { text: '好的', model: 'fake' }
    },
  }
  const queries: string[] = []
  let calls = 0
  const engine = new RoomEngine({
    data: dir,
    llm,
    prompts,
    retryDelayMs: 0,
    retrieve: async ({ room: r, history }) => {
      calls++
      queries.push([r.topic, ...history.map((m) => m.content)].join('|'))
      if (calls === 1)
        return {
          text: '相关资料\n[1] 手册 › 登录 › 超时\n网关等 30 秒',
          refs: [{ chunkId: 's1::text#0', sourceId: 's1', sourceName: '手册', heading: '登录 › 超时' }],
        }
      throw new Error('索引坏了')
    },
  })
  const turn = await engine.start('r1')
  assert.equal(turn.endReason, 'converged')
  const speeches = (await dir.readMessages('r1')).filter((m) => m.senderType === 'persona' && !m.kind)
  assert.equal(speeches.length, 2, '两轮发言都成功')
  assert.deepEqual(speeches[0].refs, [{ chunkId: 's1::text#0', sourceId: 's1', sourceName: '手册', heading: '登录 › 超时' }])
  assert.equal(speeches[1].refs, undefined, '检索失败的那步没有引用')
  assert.match(requests[0].system, /^SYS\[甲\]\n\n相关资料\n\[1\] 手册/)
  assert.equal(requests[1].system, 'SYS[甲]')
  assert.equal(queries[0], '登录超时')
  assert.match(queries[1], /^登录超时\|好的/)
})
