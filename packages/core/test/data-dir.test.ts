import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFile, mkdtemp, readFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DataDir } from '../src/store/data-dir.js'
import type { Persona, Room } from '../src/engine/types.js'

const at = '2026-09-30T08:00:00.000Z'

async function fresh() {
  const warnings: string[] = []
  let n = 0
  const dir = new DataDir(await mkdtemp(join(tmpdir(), 'rt-data-')), {
    warn: (m) => warnings.push(m),
    now: () => new Date('2026-09-30T08:00:00Z'),
    newId: () => `id-${++n}`,
  })
  await dir.init()
  return { dir, warnings }
}

const persona = (id: string, over: Partial<Persona> = {}): Persona => ({
  id,
  name: '老周',
  title: '技术负责人',
  department: 'engineering',
  responsibilities: ['定方案'],
  concerns: ['风险'],
  style: '直接',
  authority: 'advise',
  createdAt: at,
  updatedAt: at,
  ...over,
})

const room = (id: string, over: Partial<Room> = {}): Room => ({
  id,
  title: '支付方案',
  topic: '回调幂等',
  personaIds: ['p1'],
  mode: 'round_robin',
  budget: { maxSteps: 24, maxStepsPerPersona: 6, rounds: 2, contextChars: 24_000 },
  status: 'idle',
  createdAt: at,
  updatedAt: at,
  ...over,
})

test('公司档案：没有文件时为空串；写后读回', async () => {
  const { dir } = await fresh()
  assert.equal(await dir.readCompany(), '')
  await dir.writeCompany('# 圆桌科技\n一人公司。')
  assert.equal(await dir.readCompany(), '# 圆桌科技\n一人公司。')
})

test('岗位 CRUD：保存补默认值、按文件名排序、删除返回是否存在、坏文件跳过并告警', async () => {
  const { dir, warnings } = await fresh()
  const saved = await dir.savePersona(persona('p2', { style: undefined as unknown as string }))
  assert.equal(saved.style, '', '缺省字段被 schema 补上')
  await dir.savePersona(persona('p1'))
  assert.deepEqual(
    (await dir.listPersonas()).map((p) => p.id),
    ['p1', 'p2'],
  )
  assert.equal((await dir.getPersona('p1'))?.title, '技术负责人')
  assert.equal(await dir.getPersona('nope'), undefined)
  await appendFile(join(dir.root, 'personas', 'bad.json'), '{"id":"bad"}', 'utf8')
  assert.deepEqual(
    (await dir.listPersonas()).map((p) => p.id),
    ['p1', 'p2'],
  )
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /岗位 bad\.json 不合法/)
  assert.equal(await dir.deletePersona('p1'), true)
  assert.equal(await dir.deletePersona('p1'), false)
  await assert.rejects(dir.savePersona(persona('p3', { name: '' })), /岗位不合法[\s\S]*称呼不能为空/)
})

test('团队模板 CRUD 与 budget 缺省', async () => {
  const { dir } = await fresh()
  const t = await dir.saveTemplate({
    id: 't1',
    name: '产品研发小队',
    description: '',
    personaIds: ['p1', 'p2'],
    mode: 'moderator',
    budget: {} as never,
    builtin: true,
    createdAt: at,
    updatedAt: at,
  })
  assert.equal(t.budget.maxSteps, 24)
  assert.equal((await dir.listTemplates()).length, 1)
  await assert.rejects(dir.saveTemplate({ ...t, personaIds: [] }), /阵容至少一个岗位/)
})

test('房间：保存读取、列表按 updatedAt 倒序、updateRoom 自动改 updatedAt、删除连消息一起删', async () => {
  const { dir } = await fresh()
  await dir.saveRoom(room('r1', { updatedAt: '2026-09-30T01:00:00.000Z' }))
  await dir.saveRoom(room('r2', { updatedAt: '2026-09-30T02:00:00.000Z' }))
  assert.deepEqual(
    (await dir.listRooms()).map((r) => r.id),
    ['r2', 'r1'],
  )
  const updated = await dir.updateRoom('r1', (r) => ({ ...r, status: 'running' }))
  assert.equal(updated.status, 'running')
  assert.equal(updated.updatedAt, at)
  await dir.appendMessage('r1', { roomId: 'r1', senderType: 'user', senderName: '你', content: 'hi' })
  assert.equal(await dir.deleteRoom('r1'), true)
  assert.equal(await dir.getRoom('r1'), undefined)
  await assert.rejects(stat(dir.roomDir('r1')))
  assert.equal(await dir.deleteRoom('r1'), false)
  await assert.rejects(
    dir.updateRoom('nope', (r) => r),
    /房间不存在/,
  )
})

test('消息：seq 从 1 递增、补 id 与 createdAt、afterSeq 与 limit、跨实例继续递增', async () => {
  const { dir } = await fresh()
  await dir.saveRoom(room('r1'))
  const a = await dir.appendMessage('r1', { roomId: 'r1', senderType: 'user', senderName: '你', content: '一' })
  const b = await dir.appendMessage('r1', {
    roomId: 'r1',
    turnId: 't1',
    senderType: 'persona',
    senderId: 'p1',
    senderName: '老周',
    content: '二',
    model: 'm',
  })
  assert.deepEqual([a.seq, b.seq], [1, 2])
  assert.equal(a.id, 'id-1')
  assert.equal(a.createdAt, at)
  assert.deepEqual(
    (await dir.readMessages('r1', 1)).map((m) => m.content),
    ['二'],
  )
  assert.deepEqual(
    (await dir.readMessages('r1', 0, 1)).map((m) => m.content),
    ['一'],
  )
  // 开会前留下的「一」没挂轮次，归属它之后第一条带轮次消息所在的 t1（engine/turn-messages.ts）
  assert.deepEqual(
    (await dir.readTurnMessages('r1', 't1')).map((m) => m.seq),
    [1, 2],
  )

  const again = new DataDir(dir.root, { now: () => new Date(at) })
  const c = await again.appendMessage('r1', { roomId: 'r1', senderType: 'system', senderName: '系统', content: '三', kind: 'digest' })
  assert.equal(c.seq, 3, '新实例从文件里读到上一个 seq')
})

test('消息：100 条并发追加 seq 连续不重复，文件行数一致', async () => {
  const { dir } = await fresh()
  const results = await Promise.all(
    Array.from({ length: 100 }, (_, i) =>
      dir.appendMessage('r1', { roomId: 'r1', senderType: 'user', senderName: '你', content: `m${i}` }),
    ),
  )
  const seqs = results.map((m) => m.seq).sort((x, y) => x - y)
  assert.deepEqual(
    seqs,
    Array.from({ length: 100 }, (_, i) => i + 1),
  )
  const lines = (await readFile(join(dir.roomDir('r1'), 'messages.jsonl'), 'utf8')).trim().split('\n')
  assert.equal(lines.length, 100)
  assert.equal((await dir.readMessages('r1')).length, 100)
})

test('消息：坏行跳过并告警，其余照常；一条不合法的追加不影响后面的', async () => {
  const { dir, warnings } = await fresh()
  await dir.appendMessage('r1', { roomId: 'r1', senderType: 'user', senderName: '你', content: '一' })
  await appendFile(join(dir.roomDir('r1'), 'messages.jsonl'), '不是json\n{"seq":"x"}\n', 'utf8')
  const fresh2 = new DataDir(dir.root, { warn: (m) => warnings.push(m) })
  const msgs = await fresh2.readMessages('r1')
  assert.deepEqual(
    msgs.map((m) => m.content),
    ['一'],
  )
  assert.equal(warnings.length, 2)
  assert.match(warnings[0], /第 2 行不是 JSON/)
  assert.match(warnings[1], /第 3 行不合法/)
  await assert.rejects(fresh2.appendMessage('r1', { roomId: 'r1', senderType: 'user', senderName: '', content: 'x' }), /消息不合法/)
  const ok = await fresh2.appendMessage('r1', { roomId: 'r1', senderType: 'user', senderName: '你', content: '二' })
  assert.equal(ok.seq, 2, '坏行不占 seq，上一条不合法的追加也不占')
})

test('轮次：追加快照，同 id 以最后一条为准，按 startedAt 排序', async () => {
  const { dir } = await fresh()
  await dir.saveTurn({ id: 't1', roomId: 'r1', startedAt: '2026-09-30T01:00:00.000Z', steps: 0, moderatorCalls: 0, tokens: 0 })
  await dir.saveTurn({ id: 't2', roomId: 'r1', startedAt: '2026-09-30T02:00:00.000Z', steps: 0, moderatorCalls: 0, tokens: 0 })
  await dir.saveTurn({
    id: 't1',
    roomId: 'r1',
    startedAt: '2026-09-30T01:00:00.000Z',
    endedAt: at,
    endReason: 'converged',
    steps: 5,
    moderatorCalls: 2,
    tokens: 1200,
  })
  const turns = await dir.listTurns('r1')
  assert.deepEqual(
    turns.map((t) => [t.id, t.steps, t.endReason]),
    [
      ['t1', 5, 'converged'],
      ['t2', 0, undefined],
    ],
  )
  assert.equal((await dir.getTurn('r1', 't1'))?.tokens, 1200)
})

test('会话目录：在房间下创建，重名加序号', async () => {
  const { dir } = await fresh()
  const a = await dir.createSession('r1', 'STW 支付方案讨论')
  const b = await dir.createSession('r1', 'STW 支付方案讨论')
  assert.match(a.sessionId, /^2026-09-30-STW-支付方案讨论$/)
  assert.match(b.sessionId, /^2026-09-30-STW-支付方案讨论-2$/)
  assert.equal(a.dir, dir.sessionDir('r1', a.sessionId))
  await stat(a.dir)
})
