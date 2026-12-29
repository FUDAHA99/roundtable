import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { MulticaCliError, parseJsonOutput, withJsonOutput, type MulticaRunner, type RunOpts } from '../src/multica/cli.js'
import { logParagraphs, renderDigest } from '../src/sync/digest.js'
import { jsonOrEmpty, pullIssue, type PullResult } from '../src/sync/pull.js'
import type { IssueItem } from '../src/types.js'

const item: IssueItem = {
  id: 'a1',
  title: '实现幂等回调',
  status: 'created',
  assignee: 'codex-dev',
  multica: { issueId: 'id-1', key: 'STW-12' },
  cursor: { lastCommentAt: '2026-09-28T00:00:00Z', lastCommentIds: ['c0'], lastRunId: 'run-9', lastRunSeq: 4, lastStatus: 'in_review' },
}

const issueJson = { id: 'id-1', identifier: 'STW-12', title: '实现幂等回调', status: 'in_review', priority: 'high' }
const run9 = {
  id: 'run-9',
  agent_id: 'ag',
  issue_id: 'id-1',
  status: 'completed',
  created_at: '2026-09-28T01:00:00Z',
  completed_at: '2026-09-28T01:30:00Z',
  error: null,
  result: { output: '已实现', pr_url: 'https://git.example/pr/3' },
}

type Call = { method: 'json' | 'raw'; args: string[]; opts?: RunOpts }
/** 脚本值：字符串 = 原样 stdout；对象 = JSON.stringify 后的 stdout；Error = 抛出 */
type Script = Record<string, string | object | Error>

/**
 * 按子命令（args[1]，comment 用 args[2] 区分）脚本化的假 runner。
 * json() 的行为与真 runner 一致：跑同一份脚本，再用 parseJsonOutput 解析，所以空输出会抛 parse_error。
 */
// 脚本里缺了子命令时 fakeRunner 抛的错会被 pullIssue 当成 CLI 失败吞进 warnings，所以另记一笔，测试结束时兜底让它失败
let missingKeys: string[] = []
afterEach(() => {
  const m = missingKeys
  missingKeys = []
  assert.deepEqual(m, [], 'fakeRunner 脚本里缺了子命令')
})

function fakeRunner(script: Script) {
  const calls: Call[] = []
  const stdoutFor = (args: string[]): string => {
    const key = args[1] === 'comment' ? `comment ${args[2]}` : args[1]
    const v = script[key]
    if (v === undefined) {
      missingKeys.push(key)
      throw new Error(`fakeRunner：脚本里没有 ${key}（args=${args.join(' ')}）`)
    }
    if (v instanceof Error) throw v
    return typeof v === 'string' ? v : JSON.stringify(v)
  }
  const runner: MulticaRunner = {
    async raw(args: string[], opts?: RunOpts) {
      calls.push({ method: 'raw', args, opts })
      return stdoutFor(args)
    },
    async json<T>(args: string[], opts?: RunOpts) {
      const full = withJsonOutput(args)
      calls.push({ method: 'json', args: full, opts })
      return parseJsonOutput<T>(stdoutFor(full))
    },
  }
  return { runner, calls }
}

const argsOf = (calls: Call[], sub: string) => calls.filter((c) => c.args[1] === sub).map((c) => c.args)

// ---------- jsonOrEmpty ----------

test('jsonOrEmpty：空输出和字面 null 都返回 null，其它按 JSON 解析，并且自己追加 --output json', async () => {
  const { runner, calls } = fakeRunner({ runs: '', 'comment list': 'null\n', get: { a: 1 } })
  assert.equal(await jsonOrEmpty(runner, ['issue', 'runs', 'id-1']), null)
  assert.equal(await jsonOrEmpty(runner, ['issue', 'comment', 'list', 'id-1']), null)
  assert.deepEqual(await jsonOrEmpty(runner, ['issue', 'get', 'id-1']), { a: 1 })
  assert.ok(
    calls.every((c) => c.method === 'raw'),
    '必须走 raw，json 会因空输出抛 parse_error',
  )
  assert.ok(calls.every((c) => c.args.at(-2) === '--output' && c.args.at(-1) === 'json'))
})

test('jsonOrEmpty：坏 JSON 仍然抛 parse_error', async () => {
  const { runner } = fakeRunner({ runs: '{oops' })
  await assert.rejects(
    jsonOrEmpty(runner, ['issue', 'runs', 'id-1']),
    (e: unknown) => e instanceof MulticaCliError && e.code === 'parse_error',
  )
})

// ---------- pullIssue：正常路径与游标 ----------

test('pullIssue 组合四个命令，推进三个游标，并带上 --since', async () => {
  const { runner, calls } = fakeRunner({
    get: issueJson,
    'comment list': {
      comments: [
        { id: 'c1', author_id: 'x', author_type: 'agent', content: '做完了，见 PR', created_at: '2026-09-28T02:00:00Z' },
        { id: 'c2', author_id: 'y', author_type: 'member', content: '收到', created_at: '2026-09-28T01:30:00Z' },
      ],
    },
    runs: [run9],
    'run-messages': {
      messages: [
        { seq: 5, type: 'text', content: '开始' },
        { seq: 6, type: 'text', content: '完成' },
      ],
    },
  })
  const r = await pullIssue(runner, item)
  assert.equal(r.status, 'in_review')
  assert.equal(r.newComments.length, 2)
  assert.deepEqual(r.latestRun, { id: 'run-9', status: 'completed', error: null, output: '已实现', prUrl: 'https://git.example/pr/3' })
  assert.deepEqual(
    r.newRunMessages.map((m) => m.seq),
    [5, 6],
  )
  assert.deepEqual(r.cursor, {
    lastCommentAt: '2026-09-28T02:00:00Z',
    lastCommentIds: ['c1'],
    lastRunId: 'run-9',
    lastRunSeq: 6,
    lastStatus: 'in_review',
  })
  assert.deepEqual(r.warnings, [])
  assert.equal(r.previousStatus, 'in_review')
  assert.equal(r.previousRunId, 'run-9')

  // issue get 必须有输出，用 json；三个 list 类命令用 raw（可能什么都不打印）
  assert.deepEqual(
    calls.map((c) => [c.method, c.args[1]]),
    [
      ['json', 'get'],
      ['raw', 'comment'],
      ['raw', 'runs'],
      ['raw', 'run-messages'],
    ],
  )
  const [commentArgs] = argsOf(calls, 'comment')
  // --since 比游标早 1 秒发出（见 pull.ts 头部注释）
  assert.deepEqual(commentArgs, [
    'issue',
    'comment',
    'list',
    'id-1',
    '--since',
    '2026-09-27T23:59:59.000Z',
    '--compact',
    '--output',
    'json',
  ])
  const [msgArgs] = argsOf(calls, 'run-messages')
  assert.deepEqual(msgArgs, ['issue', 'run-messages', 'run-9', '--issue', 'id-1', '--since', '4', '--output', 'json'])
})

test('pullIssue 没有游标时不带 --since，第一次全量拉', async () => {
  const fresh: IssueItem = { ...item, cursor: undefined }
  const { runner, calls } = fakeRunner({ get: issueJson, 'comment list': [], runs: [run9], 'run-messages': [{ seq: 1, content: 'a' }] })
  const r = await pullIssue(runner, fresh)
  assert.ok(!argsOf(calls, 'comment')[0].includes('--since'))
  assert.ok(!argsOf(calls, 'run-messages')[0].includes('--since'))
  assert.deepEqual(r.cursor, { lastRunId: 'run-9', lastRunSeq: 1, lastStatus: 'in_review' })
})

test('pullIssue 什么都没有新增时游标原样保留（不回退、不清空）', async () => {
  const { runner, calls } = fakeRunner({ get: issueJson, 'comment list': [], runs: [run9], 'run-messages': [] })
  const r = await pullIssue(runner, item)
  assert.deepEqual(r.cursor, item.cursor)
  assert.deepEqual(r.newComments, [])
  assert.deepEqual(r.newRunMessages, [])
  assert.equal(r.latestRun?.id, 'run-9')
  assert.equal(argsOf(calls, 'run-messages').length, 1)
})

test('pullIssue 对空输出宽容：comment list 不打印、runs 打印 null 都当作空列表', async () => {
  const { runner, calls } = fakeRunner({ get: issueJson, 'comment list': '', runs: 'null' })
  const r = await pullIssue(runner, item)
  assert.deepEqual(r.newComments, [])
  assert.equal(r.latestRun, null)
  assert.deepEqual(r.newRunMessages, [])
  assert.deepEqual(r.cursor, item.cursor)
  assert.deepEqual(r.warnings, [])
  assert.equal(argsOf(calls, 'run-messages').length, 0)
})

test('pullIssue 没有 runs 时不查 run-messages，run 游标不动', async () => {
  const { runner, calls } = fakeRunner({ get: issueJson, 'comment list': [], runs: [] })
  const r = await pullIssue(runner, item)
  assert.equal(r.latestRun, null)
  assert.equal(argsOf(calls, 'run-messages').length, 0)
  assert.equal(r.cursor.lastRunId, 'run-9')
  assert.equal(r.cursor.lastRunSeq, 4)
})

test('pullIssue --since 若是闭区间：等于游标且 id 已记录的评论、等于游标 seq 的消息都不算新增，游标也不动', async () => {
  const { runner } = fakeRunner({
    get: issueJson,
    'comment list': [{ id: 'c0', author_id: 'x', author_type: 'agent', content: '旧的', created_at: '2026-09-28T00:00:00Z' }],
    runs: [run9],
    'run-messages': [{ seq: 4, content: '旧的' }],
  })
  const r = await pullIssue(runner, item)
  assert.deepEqual(r.newComments, [])
  assert.deepEqual(r.newRunMessages, [])
  assert.deepEqual(r.cursor, item.cursor)
})

test('pullIssue 游标只前进：评论时间比游标早的不会把 lastCommentAt 拉回去', async () => {
  const { runner } = fakeRunner({
    get: issueJson,
    'comment list': [{ id: 'c0', author_id: 'x', author_type: 'agent', content: '补发的旧评论', created_at: '2026-09-27T23:00:00Z' }],
    runs: [],
  })
  const r = await pullIssue(runner, item)
  assert.equal(r.cursor.lastCommentAt, '2026-09-28T00:00:00Z')
})

test('pullIssue 出现新 run 时切换 lastRunId、不带 --since、seq 从新 run 重新计', async () => {
  const { runner, calls } = fakeRunner({
    get: issueJson,
    'comment list': [],
    // runs 最新在前
    runs: [{ ...run9, id: 'run-10', status: 'running', created_at: '2026-09-28T03:00:00Z', result: null }, run9],
    'run-messages': [
      { seq: 1, content: '新 run 开始' },
      { seq: 2, content: '进行中' },
    ],
  })
  const r = await pullIssue(runner, item)
  assert.equal(r.latestRun?.id, 'run-10')
  assert.equal(r.latestRun?.status, 'running')
  const [msgArgs] = argsOf(calls, 'run-messages')
  assert.equal(msgArgs[2], 'run-10')
  assert.ok(!msgArgs.includes('--since'))
  assert.deepEqual(r.cursor, {
    lastCommentAt: '2026-09-28T00:00:00Z',
    lastCommentIds: ['c0'],
    lastRunId: 'run-10',
    lastRunSeq: 2,
    lastStatus: 'in_review',
  })
})

test('pullIssue 新 run 还没有消息：lastRunId 切过去，lastRunSeq 不沿用旧 run 的值', async () => {
  const { runner } = fakeRunner({
    get: issueJson,
    'comment list': [],
    runs: [{ ...run9, id: 'run-10', created_at: '2026-09-28T03:00:00Z' }],
    'run-messages': '',
  })
  const r = await pullIssue(runner, item)
  assert.equal(r.cursor.lastRunId, 'run-10')
  assert.equal(r.cursor.lastRunSeq, undefined)
})

test('pullIssue runs 若不是最新在前，按 created_at 挑最新的', async () => {
  const { runner, calls } = fakeRunner({
    get: issueJson,
    'comment list': [],
    runs: { runs: [run9, { ...run9, id: 'run-10', created_at: '2026-09-28T03:00:00Z' }] },
    'run-messages': [],
  })
  const r = await pullIssue(runner, item)
  assert.equal(r.latestRun?.id, 'run-10')
  assert.equal(argsOf(calls, 'run-messages')[0][2], 'run-10')
})

test('pullIssue 兼容 issue get 包了一层 {issue: {...}} 的形状', async () => {
  const { runner } = fakeRunner({ get: { issue: issueJson }, 'comment list': [], runs: [] })
  const r = await pullIssue(runner, item)
  assert.equal(r.status, 'in_review')
})

// ---------- pullIssue：失败隔离 ----------

test('pullIssue comment list 失败：记警告、评论为空、评论游标不动，runs 照常拉', async () => {
  const { runner, calls } = fakeRunner({
    get: issueJson,
    'comment list': new MulticaCliError('multica 命令失败（exit 1）：boom', 'cli_error', 'boom'),
    runs: [run9],
    'run-messages': [{ seq: 5, content: 'x' }],
  })
  const r = await pullIssue(runner, item)
  assert.equal(r.warnings.length, 1)
  assert.match(r.warnings[0], /评论/)
  assert.match(r.warnings[0], /boom/)
  assert.deepEqual(r.newComments, [])
  assert.equal(r.cursor.lastCommentAt, '2026-09-28T00:00:00Z')
  assert.equal(r.cursor.lastRunSeq, 5)
  assert.equal(argsOf(calls, 'runs').length, 1)
})

test('pullIssue runs 失败：记警告、不查 run-messages、run 游标不动，评论照常', async () => {
  const { runner, calls } = fakeRunner({
    get: issueJson,
    'comment list': [{ id: 'c1', author_id: 'x', author_type: 'agent', content: '新评论', created_at: '2026-09-28T02:00:00Z' }],
    runs: new MulticaCliError('multica 超过 60000ms 没有返回', 'timeout'),
  })
  const r = await pullIssue(runner, item)
  assert.equal(r.warnings.length, 1)
  assert.match(r.warnings[0], /运行记录|runs/)
  assert.match(r.warnings[0], /60000ms/)
  assert.equal(r.latestRun, null)
  assert.equal(argsOf(calls, 'run-messages').length, 0)
  assert.equal(r.newComments.length, 1)
  assert.deepEqual(r.cursor, {
    lastCommentAt: '2026-09-28T02:00:00Z',
    lastCommentIds: ['c1'],
    lastRunId: 'run-9',
    lastRunSeq: 4,
    lastStatus: 'in_review',
  })
})

test('pullIssue run-messages 失败：记警告、保留 run 摘要、run 游标完全不动', async () => {
  const { runner } = fakeRunner({
    get: issueJson,
    'comment list': [],
    runs: [{ ...run9, id: 'run-10', created_at: '2026-09-28T03:00:00Z' }],
    'run-messages': new MulticaCliError('multica 输出不是 JSON：x', 'parse_error'),
  })
  const r = await pullIssue(runner, item)
  assert.equal(r.warnings.length, 1)
  assert.match(r.warnings[0], /run-10/)
  assert.equal(r.latestRun?.id, 'run-10')
  assert.deepEqual(r.newRunMessages, [])
  // 下次同步还会用旧游标重试同一件事
  assert.equal(r.cursor.lastRunId, 'run-9')
  assert.equal(r.cursor.lastRunSeq, 4)
})

test('pullIssue 最新 run 没有 id 字段：记警告、不查 run-messages', async () => {
  const { runner, calls } = fakeRunner({ get: issueJson, 'comment list': [], runs: [{ status: 'completed' }] })
  const r = await pullIssue(runner, item)
  assert.equal(r.warnings.length, 1)
  assert.match(r.warnings[0], /id/)
  assert.equal(r.latestRun?.status, 'completed')
  assert.equal(argsOf(calls, 'run-messages').length, 0)
  assert.deepEqual(r.cursor, item.cursor)
})

test('pullIssue issue get 失败直接抛出（由 sync 命令标注并跳过这条）', async () => {
  const { runner } = fakeRunner({ get: new MulticaCliError('multica 未登录或会话已过期，请先运行 multica login', 'auth') })
  await assert.rejects(pullIssue(runner, item), (e: unknown) => e instanceof MulticaCliError && e.code === 'auth')
})

test('pullIssue issue get 返回的 JSON 没有 status → parse_error，信息里列出顶层字段', async () => {
  const { runner } = fakeRunner({ get: { data: { id: 'id-1' } } })
  await assert.rejects(pullIssue(runner, item), (e: unknown) => {
    assert.ok(e instanceof MulticaCliError)
    assert.equal(e.code, 'parse_error')
    assert.match(e.message, /status/)
    assert.match(e.message, /data/)
    return true
  })
})

test('pullIssue 对没有 multica.issueId 的项给中文提示，不调 CLI', async () => {
  const { runner, calls } = fakeRunner({})
  await assert.rejects(pullIssue(runner, { ...item, multica: undefined }), /multica\.issueId/)
  assert.equal(calls.length, 0)
})

// ---------- pullIssue：与游标同一时刻的评论（同一秒内的多条评论不能丢） ----------

const T = '2026-09-28T02:00:00Z'
const cAt = (id: string, at: string) => ({ id, author_id: 'x', author_type: 'agent' as const, content: id, created_at: at })

test('pullIssue 同一时刻的两条评论分两次同步到达：第二条不会丢，lastCommentIds 记下同一刻的全部 id', async () => {
  const r1 = await pullIssue(fakeRunner({ get: issueJson, 'comment list': [cAt('c1', T)], runs: [] }).runner, item)
  assert.deepEqual(
    r1.newComments.map((c) => c.id),
    ['c1'],
  )
  assert.equal(r1.cursor.lastCommentAt, T)
  assert.deepEqual(r1.cursor.lastCommentIds, ['c1'])

  // 服务端 --since 若是闭区间：c1 也会再返回一次
  const r2 = await pullIssue(fakeRunner({ get: issueJson, 'comment list': [cAt('c1', T), cAt('c2', T)], runs: [] }).runner, {
    ...item,
    cursor: r1.cursor,
  })
  assert.deepEqual(
    r2.newComments.map((c) => c.id),
    ['c2'],
  )
  assert.equal(r2.cursor.lastCommentAt, T)
  assert.deepEqual(r2.cursor.lastCommentIds, ['c1', 'c2'])

  // 服务端 --since 若是开区间：只返回 c2（--since 放宽了 1 秒它才拿得到）
  const r3 = await pullIssue(fakeRunner({ get: issueJson, 'comment list': [cAt('c2', T)], runs: [] }).runner, {
    ...item,
    cursor: r1.cursor,
  })
  assert.deepEqual(
    r3.newComments.map((c) => c.id),
    ['c2'],
  )
  assert.deepEqual(r3.cursor.lastCommentIds, ['c1', 'c2'])
})

test('pullIssue 边界上的评论再次返回且没有新同伴：不算新增，游标（含 id 列表）完全不变', async () => {
  const cur = { ...item.cursor!, lastCommentAt: T, lastCommentIds: ['c1', 'c2'] }
  const { runner } = fakeRunner({ get: issueJson, 'comment list': [cAt('c1', T), cAt('c2', T)], runs: [] })
  const r = await pullIssue(runner, { ...item, cursor: cur })
  assert.deepEqual(r.newComments, [])
  assert.deepEqual(r.cursor, cur)
})

test('pullIssue 发出的 --since 比游标早 1 秒，游标本身不动', async () => {
  const { runner, calls } = fakeRunner({ get: issueJson, 'comment list': [], runs: [] })
  const r = await pullIssue(runner, item)
  const args = argsOf(calls, 'comment')[0]
  assert.equal(args[args.indexOf('--since') + 1], '2026-09-27T23:59:59.000Z')
  assert.equal(r.cursor.lastCommentAt, '2026-09-28T00:00:00Z')
})

test('pullIssue 出现比边界更新的评论：lastCommentAt 前进，lastCommentIds 只剩新时刻的 id', async () => {
  const cur = { ...item.cursor!, lastCommentAt: T, lastCommentIds: ['c1', 'c2'] }
  const later = '2026-09-28T02:00:05Z'
  const { runner } = fakeRunner({ get: issueJson, 'comment list': [cAt('c2', T), cAt('c3', later), cAt('c4', later)], runs: [] })
  const r = await pullIssue(runner, { ...item, cursor: cur })
  assert.deepEqual(
    r.newComments.map((c) => c.id),
    ['c3', 'c4'],
  )
  assert.equal(r.cursor.lastCommentAt, later)
  assert.deepEqual(r.cursor.lastCommentIds, ['c3', 'c4'])
})

// ---------- pullIssue：形状对不上要说出来，不能每次都当作新内容 ----------

test('run-messages 条目都没有数字 seq（比如叫 sequence）：记警告并列出字段名、不算新消息、游标不动，再同步一次结果相同', async () => {
  const script = {
    get: issueJson,
    'comment list': [],
    runs: [run9],
    'run-messages': [
      { sequence: 1, content: 'a' },
      { sequence: 2, content: 'b' },
    ],
  }
  const r1 = await pullIssue(fakeRunner(script).runner, item)
  assert.equal(r1.warnings.length, 1)
  assert.match(r1.warnings[0], /seq/)
  assert.match(r1.warnings[0], /sequence/)
  assert.deepEqual(r1.newRunMessages, [])
  assert.deepEqual(r1.cursor, item.cursor)
  const r2 = await pullIssue(fakeRunner(script).runner, { ...item, cursor: r1.cursor })
  assert.deepEqual(r2.newRunMessages, [])
  assert.deepEqual(r2.cursor, item.cursor)
  assert.equal(r2.warnings.length, 1)
})

test('run-messages 的 seq 是数字字串：照常比较并推进游标（int64 常被序列化成字串），不警告', async () => {
  const at5 = { ...item, cursor: { ...item.cursor, lastRunSeq: 5 } }
  const a = await pullIssue(
    fakeRunner({ get: issueJson, 'comment list': [], runs: [run9], 'run-messages': [{ seq: '7', content: 'x' }] }).runner,
    at5,
  )
  assert.equal(a.newRunMessages.length, 1)
  assert.equal(a.cursor.lastRunSeq, 7)
  assert.deepEqual(a.warnings, [])
  const b = await pullIssue(
    fakeRunner({ get: issueJson, 'comment list': [], runs: [run9], 'run-messages': [{ seq: '1', content: 'x' }] }).runner,
    at5,
  )
  assert.deepEqual(b.newRunMessages, [])
  assert.equal(b.cursor.lastRunSeq, 5)
  assert.deepEqual(b.warnings, [])
})

test('评论条目都没有可解析的 created_at（比如叫 createdAt）：记警告并列出字段名、不算新评论、游标不动', async () => {
  const { runner } = fakeRunner({
    get: issueJson,
    'comment list': [{ id: 'c9', content: 'x', createdAt: '2026-09-28T03:00:00Z' }],
    runs: [],
  })
  const r = await pullIssue(runner, item)
  assert.equal(r.warnings.length, 1)
  assert.match(r.warnings[0], /created_at/)
  assert.match(r.warnings[0], /createdAt/)
  assert.deepEqual(r.newComments, [])
  assert.deepEqual(r.cursor, item.cursor)
})

test('run-messages 只有部分条目缺 seq：缺的保守地算新并警告一次说明会重复播报，有 seq 的照常推进游标', async () => {
  const { runner } = fakeRunner({
    get: issueJson,
    'comment list': [],
    runs: [run9],
    'run-messages': [{ seq: 5, content: 'a' }, { content: 'x' }],
  })
  const r = await pullIssue(runner, item)
  assert.equal(r.newRunMessages.length, 2)
  assert.equal(r.cursor.lastRunSeq, 5)
  assert.equal(r.warnings.length, 1)
  assert.match(r.warnings[0], /1\/2/)
  assert.match(r.warnings[0], /content/)
  assert.match(r.warnings[0], /重复/)
})

test('列表被包在对象里但没有预期的键（如 {data: []}）：记警告并列出顶层字段，而不是当作空列表', async () => {
  const { runner } = fakeRunner({ get: issueJson, 'comment list': { data: [{ id: 'c1' }] }, runs: [] })
  const r = await pullIssue(runner, item)
  assert.equal(r.warnings.length, 1)
  assert.match(r.warnings[0], /comments/)
  assert.match(r.warnings[0], /data/)
  assert.deepEqual(r.newComments, [])
  assert.deepEqual(r.cursor, item.cursor)
})

test('pullIssue 记下当前状态：cursor.lastStatus 跟着 issue get 走，previousStatus / previousRunId 是拉取前的值', async () => {
  const r = await pullIssue(fakeRunner({ get: { ...issueJson, status: 'done' }, 'comment list': [], runs: [] }).runner, item)
  assert.equal(r.previousStatus, 'in_review')
  assert.equal(r.previousRunId, 'run-9')
  assert.equal(r.cursor.lastStatus, 'done')
  const first = await pullIssue(fakeRunner({ get: issueJson, 'comment list': [], runs: [] }).runner, { ...item, cursor: undefined })
  assert.equal(first.previousStatus, undefined)
  assert.equal(first.previousRunId, undefined)
  assert.equal(first.cursor.lastStatus, 'in_review')
})

// ---------- renderDigest ----------

const now = new Date(2026, 8, 28, 11, 5) // 本地时间 2026-09-28 11:05
const item2: IssueItem = {
  id: 'a2',
  title: '补充回归测试',
  status: 'created',
  assignee: 'qa',
  multica: { issueId: 'id-2', key: 'STW-13' },
  cursor: { lastRunId: 'run-1', lastRunSeq: 3 },
}

function pull(over: Partial<PullResult> = {}): PullResult {
  return { status: 'in_review', newComments: [], latestRun: null, newRunMessages: [], cursor: {}, warnings: [], ...over }
}

test('renderDigest：标题带会话名和本地时间，每个有变化的 issue 一段，含 旧→新 状态、评论、运行结果、PR', () => {
  const pulls = new Map<string, PullResult>([
    [
      'a1',
      pull({
        status: 'in_review',
        newComments: [{ id: 'c1', author_id: 'x', author_type: 'agent', content: '做完了，见 PR #3', created_at: '2026-09-28T02:00:00Z' }],
        latestRun: { id: 'run-9', status: 'completed', error: null, output: '已实现幂等', prUrl: 'https://git.example/pr/3' },
        newRunMessages: [
          { seq: 5, content: '开始\n' },
          { seq: 6, content: '完成\n' },
        ],
        cursor: { lastCommentAt: '2026-09-28T02:00:00Z', lastRunId: 'run-9', lastRunSeq: 6 },
      }),
    ],
  ])
  const md = renderDigest([item], pulls, { now, sessionTitle: '支付方案', previousStatus: new Map([['a1', 'todo']]) })
  assert.match(md, /^## 「支付方案」Multica 执行进度/m)
  assert.match(md, /2026-09-28 11:05/)
  assert.match(md, /### STW-12 实现幂等回调/)
  assert.match(md, /状态：todo → in_review/)
  assert.match(md, /新评论 1 条/)
  assert.match(md, /\(agent\) 做完了，见 PR #3/)
  assert.match(md, /最近运行 run-9：completed/)
  assert.match(md, /已实现幂等/)
  assert.match(md, /PR：https:\/\/git\.example\/pr\/3/)
  assert.match(md, /执行日志末尾/)
  assert.match(md, /完成/)
  assert.doesNotMatch(md, /全部无变化/)
  assert.match(md, /roundtable-bridge/, '有页脚')
})

test('renderDigest：状态没变时只写当前状态，不写箭头；没给 previousStatus 也一样', () => {
  const pulls = new Map([
    [
      'a1',
      pull({ status: 'in_review', newComments: [{ id: 'c', author_id: 'x', author_type: 'member', content: '看看', created_at: '' }] }),
    ],
  ])
  const a = renderDigest([item], pulls, { now, sessionTitle: 't', previousStatus: new Map([['a1', 'in_review']]) })
  assert.match(a, /状态：in_review\n/)
  assert.doesNotMatch(a, /→/)
  const b = renderDigest([item], pulls, { now, sessionTitle: 't' })
  assert.match(b, /状态：in_review\n/)
  assert.doesNotMatch(b, /→/)
})

test('renderDigest：全部无变化时给一行说明和紧凑状态列表，不展开成段', () => {
  const pulls = new Map([
    [
      'a1',
      pull({
        status: 'in_review',
        previousRunId: 'run-9',
        latestRun: { id: 'run-9', status: 'completed', error: null },
        cursor: item.cursor!,
      }),
    ],
    [
      'a2',
      pull({ status: 'todo', previousRunId: 'run-1', latestRun: { id: 'run-1', status: 'completed', error: null }, cursor: item2.cursor! }),
    ],
  ])
  const md = renderDigest([item, item2], pulls, { now, sessionTitle: 't' })
  assert.match(md, /全部无变化/)
  assert.match(md, /- STW-12 实现幂等回调：in_review/)
  assert.match(md, /- STW-13 补充回归测试：todo/)
  assert.doesNotMatch(md, /### /)
})

test('renderDigest：有变化的展开成段，没变化的归到"无变化"列表', () => {
  const pulls = new Map([
    [
      'a1',
      pull({ status: 'done', previousRunId: 'run-9', latestRun: { id: 'run-9', status: 'completed', error: null }, cursor: item.cursor! }),
    ],
    [
      'a2',
      pull({ status: 'todo', previousRunId: 'run-1', latestRun: { id: 'run-1', status: 'completed', error: null }, cursor: item2.cursor! }),
    ],
  ])
  const md = renderDigest([item, item2], pulls, {
    now,
    sessionTitle: 't',
    previousStatus: new Map([
      ['a1', 'in_review'],
      ['a2', 'todo'],
    ]),
  })
  assert.doesNotMatch(md, /全部无变化/)
  assert.match(md, /### STW-12 实现幂等回调/)
  assert.match(md, /状态：in_review → done/)
  assert.doesNotMatch(md, /### STW-13/)
  assert.match(md, /无变化.*\n- STW-13 补充回归测试：todo/)
})

test('renderDigest：新 run 出现算变化，即使没有评论和消息', () => {
  const pulls = new Map([
    [
      'a1',
      pull({
        status: 'in_review',
        previousRunId: 'run-9',
        latestRun: { id: 'run-10', status: 'running', error: null },
        cursor: { ...item.cursor, lastRunId: 'run-10' },
      }),
    ],
  ])
  const md = renderDigest([item], pulls, { now, sessionTitle: 't' })
  assert.doesNotMatch(md, /全部无变化/)
  assert.match(md, /最近运行 run-10：running/)
})

test('renderDigest：失败的 run 显示失败原因', () => {
  const pulls = new Map([
    ['a1', pull({ latestRun: { id: 'run-9', status: 'failed', error: 'codex signed out' }, newRunMessages: [{ seq: 5, content: 'x' }] })],
  ])
  const md = renderDigest([item], pulls, { now, sessionTitle: 't' })
  assert.match(md, /最近运行 run-9 失败：codex signed out/)
})

test('renderDigest：长评论、长输出、长日志会截断并压掉换行', () => {
  const long = '很长'.repeat(500)
  const pulls = new Map([
    [
      'a1',
      pull({
        newComments: [{ id: 'c', author_id: 'x', author_type: 'agent', content: `第一行\n\n第二行 ${long}`, created_at: '' }],
        latestRun: { id: 'run-9', status: 'completed', error: null, output: long },
        newRunMessages: [{ seq: 1, text: long }],
      }),
    ],
  ])
  const md = renderDigest([item], pulls, { now, sessionTitle: 't' })
  assert.match(md, /第一行 第二行/)
  assert.ok(md.length < 1500, `摘要应当被截断，实际 ${md.length} 字符`)
  assert.equal((md.match(/…/g) ?? []).length, 3)
})

test('renderDigest：评论只显示最近 3 条并注明总数', () => {
  const comments = ['一', '二', '三', '四', '五'].map((t, i) => ({
    id: `c${i}`,
    author_id: 'x',
    author_type: 'member' as const,
    content: t,
    created_at: '',
  }))
  const md = renderDigest([item], new Map([['a1', pull({ newComments: comments })]]), { now, sessionTitle: 't' })
  assert.match(md, /新评论 5 条（显示最近 3 条）/)
  assert.doesNotMatch(md, /\(member\) 一\n/)
  assert.match(md, /\(member\) 五/)
})

test('renderDigest：拉取警告会显示出来，并让这条 issue 展开成段', () => {
  const pulls = new Map([
    ['a1', pull({ cursor: item.cursor!, latestRun: { id: 'run-9', status: 'completed', error: null }, warnings: ['拉取评论失败：boom'] })],
  ])
  const md = renderDigest([item], pulls, { now, sessionTitle: 't' })
  assert.match(md, /### STW-12/)
  assert.match(md, /注意：拉取评论失败：boom/)
})

test('renderDigest：拉取失败的 issue 标注并跳过，其余照常；未建 issue 的项不出现', () => {
  const skipped: IssueItem = { id: 'a3', title: '被跳过的', status: 'skipped' }
  const proposed: IssueItem = { id: 'a4', title: '还没建的', status: 'proposed' }
  const pulls = new Map([
    [
      'a2',
      pull({ status: 'todo', previousRunId: 'run-1', cursor: item2.cursor!, latestRun: { id: 'run-1', status: 'completed', error: null } }),
    ],
  ])
  const md = renderDigest([item, item2, skipped, proposed], pulls, {
    now,
    sessionTitle: 't',
    pullErrors: new Map([['a1', 'multica 未登录']]),
  })
  assert.match(md, /### STW-12 实现幂等回调\n- 本次拉取失败，已跳过：multica 未登录/)
  assert.match(md, /STW-13/)
  assert.doesNotMatch(md, /被跳过的/)
  assert.doesNotMatch(md, /还没建的/)
})

test('renderDigest：created 但既没有结果也没有错误说明的项也标注为未拉取', () => {
  const md = renderDigest([item], new Map(), { now, sessionTitle: 't' })
  assert.match(md, /### STW-12 实现幂等回调\n- 本次拉取失败，已跳过/)
})

test('renderDigest：纯函数，同样输入两次输出完全一致', () => {
  const pulls = new Map([['a1', pull({ newComments: [{ id: 'c', author_id: 'x', author_type: 'agent', content: 'hi', created_at: '' }] })]])
  const opts = { now, sessionTitle: 't' }
  assert.equal(renderDigest([item], pulls, opts), renderDigest([item], pulls, opts))
})

test('renderDigest：状态变化从 PullResult.previousStatus 来（pullIssue 从 cursor.lastStatus 读出），不必另传 previousStatus', () => {
  const pulls = new Map([
    [
      'a1',
      pull({
        status: 'done',
        previousStatus: 'in_review',
        previousRunId: 'run-9',
        latestRun: { id: 'run-9', status: 'completed', error: null },
      }),
    ],
  ])
  const md = renderDigest([item], pulls, { now, sessionTitle: 't' })
  assert.match(md, /状态：in_review → done/)
  assert.doesNotMatch(md, /全部无变化/)
  // 显式传的 previousStatus 优先
  const md2 = renderDigest([item], pulls, { now, sessionTitle: 't', previousStatus: new Map([['a1', 'done']]) })
  assert.match(md2, /全部无变化/)
})

test('renderDigest：新 run 的判断只看 PullResult，items 的 cursor 已经推进过也不影响', () => {
  const advanced: IssueItem = { ...item, cursor: { ...item.cursor, lastRunId: 'run-10' } }
  const pulls = new Map([
    ['a1', pull({ previousRunId: 'run-9', latestRun: { id: 'run-10', status: 'running', error: null }, cursor: advanced.cursor! })],
  ])
  assert.doesNotMatch(renderDigest([advanced], pulls, { now, sessionTitle: 't' }), /全部无变化/)
})

test('renderDigest：评论按 created_at、日志按 seq 升序显示末尾 3 条，即使 CLI 最新在前', () => {
  const comments = ['一', '二', '三', '四']
    .map((t, i) => ({ id: `c${i}`, author_id: 'x', author_type: 'member' as const, content: t, created_at: `2026-09-28T00:0${i}:00Z` }))
    .reverse()
  // 每条以换行收尾（multica 的 text 分片就是这样），否则相邻分片会被拼成一段
  const logs = [
    { seq: 7, content: '丁\n' },
    { seq: 6, content: '丙\n' },
    { seq: 5, content: '乙\n' },
    { seq: 4, content: '甲\n' },
  ]
  const md = renderDigest([item], new Map([['a1', pull({ newComments: comments, newRunMessages: logs })]]), { now, sessionTitle: 't' })
  assert.doesNotMatch(md, /\(member\) 一\n/)
  assert.match(md, /\(member\) 二\n {2}- \(member\) 三\n {2}- \(member\) 四/)
  assert.match(md, /- 乙\n {2}- 丙\n {2}- 丁/)
})

test('renderDigest：标题里的换行不会撑出新的 Markdown 标题', () => {
  const evil: IssueItem = { ...item, title: '标题\n### 注入 heading' }
  const pulls = new Map([['a1', pull({ newComments: [{ id: 'c', author_id: 'x', author_type: 'agent', content: 'hi', created_at: '' }] })]])
  const md = renderDigest([evil], pulls, { now, sessionTitle: '会话\n## 假标题' })
  assert.equal((md.match(/^#{2,3} /gm) ?? []).length, 2, '只有一个 ## 头和一个 ### 段')
  assert.match(md, /### STW-12 标题 ### 注入 heading/)
})

test('logParagraphs：相邻的 text 分片拼回一段，隔着工具调用的不拼，按换行切段，工具条目跳过', () => {
  const msgs = [
    { seq: 4, type: 'text', content: '现' },
    { seq: 5, type: 'text', content: '有代码已有订单状态判断。\n' },
    { seq: 1, type: 'text', content: '我' },
    { seq: 2, type: 'text', content: '先读取任务和评论上下文。\n' },
    { seq: 3, type: 'tool_use' },
    { seq: 6, type: 'tool_result' },
  ]
  assert.deepEqual(logParagraphs(msgs), ['我先读取任务和评论上下文。', '现有代码已有订单状态判断。'])
  // 没有换行也不会把隔着工具调用的两段粘在一起
  assert.deepEqual(
    logParagraphs([
      { seq: 1, content: '甲' },
      { seq: 2, type: 'tool_use' },
      { seq: 3, content: '乙' },
    ]),
    ['甲', '乙'],
  )
  assert.deepEqual(logParagraphs([]), [])
})

test('renderDigest：执行日志末尾展示的是拼好的段落，不出现半句', () => {
  const pulls = new Map([
    [
      'a1',
      pull({
        status: 'in_progress',
        latestRun: { id: 'run-1', status: 'running', error: null },
        newRunMessages: [
          { seq: 23, type: 'text', content: '现' },
          { seq: 24, type: 'text', content: '有代码已有订单状态判断。\n' },
        ],
      }),
    ],
  ])
  const md = renderDigest([item], pulls, { now, sessionTitle: 't' })
  assert.match(md, / {2}- 现有代码已有订单状态判断。/)
  assert.doesNotMatch(md, / {2}- 现\n/)
})
