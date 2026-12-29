import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { createConsoleIo, parseCommand, reviewItems, type ReviewIo } from '../src/handoff/review.js'
import type { ActionItem, IssueItem } from '../src/types.js'

const actions: ActionItem[] = [
  { id: 'a1', title: 't1', description: 'd1', rationale: 'r', suggested_role: 'engineer', priority: 'high' },
  { id: 'a2', title: 't2', description: 'd2', rationale: 'r', suggested_role: 'product', priority: 'low' },
]
const items: IssueItem[] = [
  { id: 'a1', title: 't1', status: 'proposed', assignee: 'dev' },
  { id: 'a2', title: 't2', status: 'proposed', assignee: 'pm' },
]

function scriptedIo(answers: string[]) {
  const printed: string[] = []
  const io: ReviewIo = {
    print: (l) => printed.push(l),
    ask: async () => answers.shift() ?? 'q',
  }
  return { io, printed }
}

test('parseCommand 各种输入', () => {
  assert.deepEqual(parseCommand('all', 2), { kind: 'all' })
  assert.deepEqual(parseCommand('1,2', 2), { kind: 'select', indexes: [0, 1] })
  assert.deepEqual(parseCommand('e2', 2), { kind: 'edit', index: 1 })
  assert.deepEqual(parseCommand('a1 codex-dev', 2), { kind: 'assign', index: 0, agent: 'codex-dev' })
  assert.deepEqual(parseCommand('d2', 2), { kind: 'describe', index: 1 })
  assert.deepEqual(parseCommand('q', 2), { kind: 'quit' })
  assert.equal(parseCommand('3', 2).kind, 'invalid')
  assert.equal(parseCommand('e9', 2).kind, 'invalid')
  assert.equal(parseCommand('', 2).kind, 'invalid')
})

test('parseCommand 边界：0 越界、重复编号去重、逗号两边可有空格', () => {
  assert.deepEqual(parseCommand('0', 2), { kind: 'invalid', reason: '编号超出范围' })
  assert.deepEqual(parseCommand('1,1', 2), { kind: 'select', indexes: [0] })
  assert.deepEqual(parseCommand('1, 2', 2), { kind: 'select', indexes: [0, 1] })
})

test('parseCommand 接受中文输入法的全角逗号和全角数字', () => {
  assert.deepEqual(parseCommand('１，２', 2), { kind: 'select', indexes: [0, 1] })
  assert.deepEqual(parseCommand('ｅ２', 2), { kind: 'edit', index: 1 })
})

test('parseCommand 命令字母不分大小写，agent 名保留原样', () => {
  assert.deepEqual(parseCommand('E2', 2), { kind: 'edit', index: 1 })
  assert.deepEqual(parseCommand('D1', 2), { kind: 'describe', index: 0 })
  assert.deepEqual(parseCommand('Q', 2), { kind: 'quit' })
  assert.deepEqual(parseCommand('ALL', 2), { kind: 'all' })
  assert.deepEqual(parseCommand('A1 Codex-Dev', 2), { kind: 'assign', index: 0, agent: 'Codex-Dev' })
})

test('parseCommand a 后面没有 agent 名时说清楚缺什么', () => {
  const c = parseCommand('a1', 2)
  assert.ok(c.kind === 'invalid' && /agent 名/.test(c.reason), JSON.stringify(c))
})

test('reviewItems 选择子集', async () => {
  const { io } = scriptedIo(['2'])
  const r = await reviewItems(items, actions, io)
  assert.deepEqual(
    r.selected.map((i) => i.id),
    ['a2'],
  )
})

test('reviewItems 改标题和指派后 all，且不改动传入的数组', async () => {
  const { io, printed } = scriptedIo(['e1', '新标题', 'a2 codex-dev', 'd2', 'all'])
  const r = await reviewItems(items, actions, io)
  assert.equal(r.selected[0].title, '新标题')
  assert.equal(r.selected[1].assignee, 'codex-dev')
  assert.ok(printed.some((l) => l.includes('d2')))
  assert.equal(items[0].title, 't1')
  assert.equal(items[1].assignee, 'pm')
})

test('reviewItems q 返回空', async () => {
  const { io } = scriptedIo(['q'])
  const r = await reviewItems(items, actions, io)
  assert.deepEqual(r.selected, [])
})

test('reviewItems 跳过非 proposed 项', async () => {
  const { io } = scriptedIo(['all'])
  const r = await reviewItems([{ ...items[0], status: 'created' }, items[1]], actions, io)
  assert.deepEqual(
    r.selected.map((i) => i.id),
    ['a2'],
  )
})

// ---------- createConsoleIo：stdin 关闭 / EOF 必须报错，不能静默 ----------

function consoleIo() {
  const input = new PassThrough()
  const output = new PassThrough()
  const out: string[] = []
  output.on('data', (c) => out.push(String(c)))
  const io = createConsoleIo(input, output)
  return { input, io, out }
}

test('createConsoleIo：readline 在第一次 ask 时才创建，print 不占 stdin', async () => {
  const { input, io, out } = consoleIo()
  io.print('hello')
  assert.equal(input.readableFlowing, null, 'print 之后 stdin 还没被读取')
  await new Promise((r) => setImmediate(r))
  assert.equal(out.join(''), 'hello\n')
  const p = io.ask('> ')
  assert.equal(input.readableFlowing, true, 'ask 才开始读 stdin')
  input.write('all\n')
  assert.equal(await p, 'all')
  io.close()
})

test('createConsoleIo：stdin 先到 EOF 再 ask → 中文拒绝，不是静默挂起', async () => {
  const { input, io } = consoleIo()
  input.end()
  await assert.rejects(io.ask('> '), /标准输入已关闭/)
  await assert.rejects(io.ask('> '), /标准输入已关闭/, '关闭后再问也一样')
})

test('createConsoleIo：ask 挂着时 stdin 到 EOF → 拒绝', async () => {
  const { input, io } = consoleIo()
  const p = io.ask('> ')
  input.end()
  await assert.rejects(p, /标准输入已关闭/)
})

test('createConsoleIo：没有换行的半截输入随 EOF 一起到 → 拒绝，不当作回答', async () => {
  const { input, io } = consoleIo()
  const p = io.ask('> ')
  input.write('all')
  input.end()
  await assert.rejects(p, /标准输入已关闭/)
})

test('createConsoleIo：正常回答后 EOF 或 close 不会产生多余的拒绝', async () => {
  const unhandled: unknown[] = []
  const onUnhandled = (e: unknown) => unhandled.push(e)
  process.on('unhandledRejection', onUnhandled)
  try {
    const { input, io } = consoleIo()
    const p = io.ask('> ')
    input.write('1,2\n')
    assert.equal(await p, '1,2')
    input.end()
    await new Promise((r) => setTimeout(r, 20))
    io.close()
    io.close()
    await new Promise((r) => setTimeout(r, 20))
    assert.deepEqual(unhandled, [])
  } finally {
    process.off('unhandledRejection', onUnhandled)
  }
})
