import { after, afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { syncCommand } from '../src/commands/sync.js'
import type { Config } from '../src/config.js'
import type { LlmClient } from '../src/llm.js'
import { MulticaCliError, parseJsonOutput, withJsonOutput, type MulticaRunner, type RunOpts } from '../src/multica/cli.js'
import { ISSUES_FILE, META_FILE, TRANSCRIPT_FILE, readIssueState, type Meta } from '../src/store.js'
import { postDigest } from '../src/sync/post.js'
import type { IssueItem, IssueState } from '../src/types.js'

const cfg: Config = {
  llm: { baseUrl: 'http://llm.test/v1', model: 'm', apiKeyEnv: 'K' },
  qunica: { baseUrl: 'http://127.0.0.1:8765', tokenEnv: 'MY_QUNICA_TOKEN' },
  multica: { bin: 'multica', projectId: 'proj-1', roleToAgent: {}, defaultAgent: 'pm' },
  sessionsDir: 'sessions',
}

/** 两个已建 issue（一个有完整游标、一个只有状态游标）和一个跳过的项；跳过的项不该出现在摘要里 */
const items: IssueItem[] = [
  {
    id: 'a1',
    title: '支付回调幂等处理',
    status: 'created',
    assignee: 'codex-dev',
    multica: { issueId: 'id-1', key: 'STW-1' },
    cursor: { lastCommentAt: '2026-09-28T00:00:00Z', lastRunId: 'run-1', lastRunSeq: 2, lastStatus: 'todo' },
    createdAt: '2026-09-28T00:00:00Z',
  },
  {
    id: 'a2',
    title: '订单列表分页',
    status: 'created',
    assignee: 'codex-dev',
    multica: { issueId: 'id-2', key: 'STW-2' },
    cursor: { lastStatus: 'todo' },
    createdAt: '2026-09-28T00:00:00Z',
  },
  { id: 'a3', title: '移动端降级', status: 'skipped', assignee: 'pm-agent' },
]

/** multica 0.6.0 会话过期时的真实提示（见 docs/probe-results.md R2） */
const EXPIRED = 'Your session has expired or you are not signed in. Run `multica login` to sign in again.'
const authError = () => new MulticaCliError('multica 未登录或会话已过期，请先运行 multica login', 'auth', EXPIRED)

/** 本地时间 2026-09-28 10:15:00：文件名和摘要头都按本地时间，lastSyncAt 按 ISO */
const NOW = new Date(2026, 8, 28, 10, 15, 0)
const now = () => NOW
const SYNC_FILE = 'sync-2026-09-28-101500.md'

const dirs: string[] = []
async function tmp(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'rt-'))
  dirs.push(d)
  return d
}
after(() => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))))

/** 真实文件名、真实 schema 形状的会话目录；meta 为 undefined 时不写 meta.json（Task 16 之前提取的会话） */
async function session(its: IssueItem[] = items, o: { meta?: Meta; transcript?: boolean } = {}): Promise<string> {
  const dir = join(await tmp(), '2026-09-28-支付方案')
  await mkdir(dir)
  if (o.transcript !== false) await writeFile(join(dir, TRANSCRIPT_FILE), '# 支付方案讨论\n\n## 主持人\n开始\n', 'utf8')
  const state: IssueState = { items: its }
  await writeFile(join(dir, ISSUES_FILE), JSON.stringify(state, null, 2), 'utf8')
  if (o.meta) await writeFile(join(dir, META_FILE), JSON.stringify(o.meta, null, 2), 'utf8')
  return dir
}

const syncFiles = async (dir: string) => (await readdir(dir)).filter((f) => f.startsWith('sync-'))

// ---------- 假 runner：按 "<子命令> <id>" 出脚本 ----------
type Call = { method: 'json' | 'raw'; args: string[]; opts?: RunOpts }
/** 脚本值：字符串 = 原样 stdout；对象 = JSON.stringify 后的 stdout；Error = 抛出 */
type Script = Record<string, string | object | Error>

// 脚本里缺了键时 fakeRunner 抛的错会被 pullIssue 当成 CLI 失败吞进 warnings / pullErrors，所以另记一笔，测试结束时兜底让它失败
let missingKeys: string[] = []
afterEach(() => {
  const m = missingKeys
  missingKeys = []
  assert.deepEqual(m, [], 'fakeRunner 脚本里缺了键')
})

/** 键：'workspace list'、'get <issueId>'、'comment list <issueId>'、'runs <issueId>'、'run-messages <runId>' */
function keyOf(args: string[]): string {
  if (args[0] === 'workspace') return 'workspace list'
  if (args[1] === 'comment') return `comment list ${args[3]}`
  return `${args[1]} ${args[2]}`
}

function fakeRunner(script: Script) {
  const calls: Call[] = []
  const stdoutFor = (args: string[]): string => {
    const key = keyOf(args)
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
  return { runner, calls, keys: () => calls.map((c) => keyOf(c.args)) }
}

/** 正常的一轮：STW-1 todo → in_progress，有新评论和新 run；STW-2 todo → done，什么都没有 */
const happy: Script = {
  'workspace list': [],
  'get id-1': { id: 'id-1', identifier: 'STW-1', status: 'in_progress' },
  'comment list id-1': [
    { id: 'c1', author_id: 'ag', author_type: 'agent', content: '开始做了，先补测试', created_at: '2026-09-28T02:00:00Z' },
  ],
  'runs id-1': [
    {
      id: 'run-2',
      agent_id: 'ag',
      issue_id: 'id-1',
      status: 'running',
      created_at: '2026-09-28T01:50:00Z',
      completed_at: null,
      error: null,
      result: null,
    },
  ],
  'run-messages run-2': [{ seq: 1, type: 'text', content: '正在实现幂等键' }],
  'get id-2': { id: 'id-2', identifier: 'STW-2', status: 'done' },
  'comment list id-2': [],
  'runs id-2': [],
}
const advancedA1 = {
  lastCommentAt: '2026-09-28T02:00:00Z',
  lastCommentIds: ['c1'],
  lastRunId: 'run-2',
  lastRunSeq: 1,
  lastStatus: 'in_progress',
}
const advancedA2 = { lastStatus: 'done' }

// ---------- 假 fetch：按 "METHOD /path" 路由 ----------
type FetchCall = { url: string; method: string; headers: Record<string, string>; body?: unknown }
function fakeFetch(routes: Record<string, unknown | ((call: FetchCall) => unknown)> = {}) {
  const calls: FetchCall[] = []
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    const headers: Record<string, string> = {}
    for (const [k, v] of Object.entries((init?.headers ?? {}) as Record<string, string>)) headers[k.toLowerCase()] = v
    const call: FetchCall = {
      url: url.toString(),
      method: init?.method ?? 'GET',
      headers,
      body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
    }
    calls.push(call)
    const key = `${call.method} ${url.pathname.replace(/^\/api\/v2/, '')}`
    if (!(key in routes)) return new Response(JSON.stringify({ detail: 'Not Found' }), { status: 404 })
    const v = routes[key]
    const out = typeof v === 'function' ? (v as (c: FetchCall) => unknown)(call) : v
    if (out instanceof Response) return out
    return new Response(JSON.stringify(out), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as unknown as typeof fetch
  return { fetchImpl, calls }
}

function printed() {
  const lines: string[] = []
  return {
    lines,
    print: (l: string) => {
      lines.push(l)
    },
    text: () => lines.join('\n'),
  }
}

function fakeLlm(reply = '一句话摘要：STW-1 进行中，STW-2 已完成') {
  const calls: { ping: number; text: Array<[string, string]> } = { ping: 0, text: [] }
  const llm: LlmClient = {
    async chatJson() {
      throw new Error('sync 不该调 chatJson')
    },
    async chatStream() {
      throw new Error('sync 不该调 chatStream')
    },
    async chatText(system, user) {
      calls.text.push([system, user])
      return reply
    },
    async ping() {
      calls.ping++
    },
  }
  return { llm, calls }
}

const noPost = { post: false, summarize: false }

// ---------- 前置检查 ----------

test('没有已创建的 issue：中文报错提示先 handoff，不碰 multica', async () => {
  const dir = await session([
    { id: 'a1', title: 't', status: 'proposed' },
    { id: 'a2', title: 't2', status: 'skipped' },
  ])
  const { runner, calls } = fakeRunner({})
  await assert.rejects(syncCommand(dir, noPost, { config: cfg, runner, now, print: () => {} }), /还没有已创建的 issue[\s\S]*handoff/)
  assert.equal(calls.length, 0)
  assert.deepEqual(await syncFiles(dir), [])
})

test('issues.json 不存在：报找不到并给出完整路径', async () => {
  const dir = join(await tmp(), '2026-09-28-空目录')
  await mkdir(dir)
  const { runner, calls } = fakeRunner({})
  await assert.rejects(syncCommand(dir, noPost, { config: cfg, runner, print: () => {} }), (e: Error) => {
    assert.match(e.message, /找不到/)
    assert.ok(e.message.includes(join(dir, ISSUES_FILE)), e.message)
    return true
  })
  assert.equal(calls.length, 0)
})

test('预检 auth 失败：提示 multica login 并点名 sync，不拉任何 issue，issues.json 不变', async () => {
  const dir = await session()
  const before = await readFile(join(dir, ISSUES_FILE), 'utf8')
  const { runner, keys } = fakeRunner({ 'workspace list': authError() })
  await assert.rejects(
    syncCommand(dir, noPost, { config: cfg, runner, now, print: () => {} }),
    /multica 预检失败[\s\S]*multica login[\s\S]*重新执行 sync/,
  )
  assert.deepEqual(keys(), ['workspace list'])
  assert.equal(await readFile(join(dir, ISSUES_FILE), 'utf8'), before)
  assert.deepEqual(await syncFiles(dir), [])
})

// ---------- 拉取、摘要、游标 ----------

test('happy path：预检在最前，串行拉两条，摘要按拉取前的游标显示变化，一次写回游标和 lastSyncAt，落盘 sync-<本地时间>.md', async () => {
  const dir = await session()
  const { runner, keys } = fakeRunner(happy)
  const out = printed()
  const r = await syncCommand(dir, noPost, { config: cfg, runner, now, print: out.print })

  assert.deepEqual(keys(), [
    'workspace list',
    'get id-1',
    'comment list id-1',
    'runs id-1',
    'run-messages run-2',
    'get id-2',
    'comment list id-2',
    'runs id-2',
  ])
  assert.equal(r.pulled, 2)
  assert.equal(r.failed, 0)
  assert.equal(r.posted, false)

  assert.match(r.digest, /^## 「支付方案讨论」Multica 执行进度\n同步时间：2026-09-28 10:15\n/)
  assert.match(
    r.digest,
    /### STW-1 支付回调幂等处理\n- 状态：todo → in_progress\n- 新评论 1 条：\n {2}- \(agent\) 开始做了，先补测试\n- 最近运行 run-2：running\n- 执行日志末尾：\n {2}- 正在实现幂等键/,
  )
  assert.match(r.digest, /### STW-2 订单列表分页\n- 状态：todo → done\n- 还没有运行记录/)
  assert.ok(!r.digest.includes('移动端降级'), '跳过的项不在摘要里')
  assert.ok(!r.digest.includes('<details>'))

  const state = await readIssueState(dir)
  assert.deepEqual(state.items[0].cursor, advancedA1)
  assert.deepEqual(state.items[1].cursor, advancedA2)
  assert.equal(state.items[2].cursor, undefined)
  assert.equal(state.lastSyncAt, NOW.toISOString())
  assert.equal(state.items.length, 3)

  assert.equal(basename(r.file), SYNC_FILE)
  assert.deepEqual(await syncFiles(dir), [SYNC_FILE])
  assert.equal(await readFile(r.file, 'utf8'), `${r.digest}\n`)

  const text = out.text()
  assert.ok(text.includes(r.digest), '摘要打印到终端')
  assert.ok(text.includes(`已保存到 ${r.file}`), text)
  assert.ok(!text.includes('已发回 qunica'))
})

test('一条 issue get 失败：摘要标注拉取失败并给原因，其余游标照常推进，lastSyncAt 仍写', async () => {
  const dir = await session()
  const { runner, keys } = fakeRunner({
    ...happy,
    'get id-2': new MulticaCliError('multica 命令失败（exit 1）：issue not found', 'cli_error', 'issue not found'),
  })
  const r = await syncCommand(dir, noPost, { config: cfg, runner, now, print: () => {} })

  assert.equal(r.pulled, 1)
  assert.equal(r.failed, 1)
  assert.match(r.digest, /### STW-2 订单列表分页\n- 本次拉取失败，已跳过：multica 命令失败（exit 1）：issue not found/)
  assert.match(r.digest, /### STW-1 支付回调幂等处理\n- 状态：todo → in_progress/)
  // id-2 的 get 失败后不再拉它的评论 / runs
  assert.ok(!keys().includes('comment list id-2'))

  const state = await readIssueState(dir)
  assert.deepEqual(state.items[0].cursor, advancedA1)
  assert.deepEqual(state.items[1].cursor, items[1].cursor, '失败的项游标不动')
  assert.equal(state.lastSyncAt, NOW.toISOString())
  assert.deepEqual(await syncFiles(dir), [SYNC_FILE])
})

test('issue get 报 auth：整个 sync 中止并提示 multica login，不再拉后面的 issue，issues.json 不变，不落盘', async () => {
  const dir = await session()
  const before = await readFile(join(dir, ISSUES_FILE), 'utf8')
  const { runner, keys } = fakeRunner({ ...happy, 'get id-1': authError() })
  await assert.rejects(syncCommand(dir, noPost, { config: cfg, runner, now, print: () => {} }), (e: Error) => {
    assert.match(e.message, /multica login/)
    assert.match(e.message, /未登录|会话已过期/)
    assert.match(e.message, /重新执行 sync/)
    assert.match(e.message, /STW-1/)
    return true
  })
  assert.deepEqual(keys(), ['workspace list', 'get id-1'])
  assert.equal(await readFile(join(dir, ISSUES_FILE), 'utf8'), before)
  assert.deepEqual(await syncFiles(dir), [])
})

test('全部拉取失败：不写 issues.json（没有 lastSyncAt），摘要仍生成并落盘', async () => {
  const dir = await session()
  const before = await readFile(join(dir, ISSUES_FILE), 'utf8')
  const boom = new MulticaCliError('multica 命令失败（exit 1）：network down', 'cli_error', 'network down')
  const { runner } = fakeRunner({ 'workspace list': [], 'get id-1': boom, 'get id-2': boom })
  const r = await syncCommand(dir, noPost, { config: cfg, runner, now, print: () => {} })
  assert.equal(r.pulled, 0)
  assert.equal(r.failed, 2)
  assert.equal((r.digest.match(/本次拉取失败，已跳过：/g) ?? []).length, 2)
  assert.equal(await readFile(join(dir, ISSUES_FILE), 'utf8'), before)
  assert.deepEqual(await syncFiles(dir), [SYNC_FILE])
})

test('没有 transcript.md 时摘要标题回退到目录名去掉日期', async () => {
  const dir = await session(items, { transcript: false })
  const { runner } = fakeRunner(happy)
  const r = await syncCommand(dir, noPost, { config: cfg, runner, now, print: () => {} })
  assert.match(r.digest, /^## 「支付方案」Multica 执行进度/)
})

// ---------- --summarize ----------

test('--summarize：ping 后 chatText 收到完整摘要，输出摘要在前、完整进度包在 <details> 里，文件里也是包过的版本', async () => {
  const dir = await session()
  const { runner } = fakeRunner(happy)
  const { llm, calls } = fakeLlm()
  const r = await syncCommand(dir, { post: false, summarize: true }, { config: cfg, runner, llm, now, print: () => {} })

  assert.equal(calls.ping, 1)
  assert.equal(calls.text.length, 1)
  const [system, user] = calls.text[0]
  assert.match(system, /200 字/)
  assert.match(user, /^## 「支付方案讨论」Multica 执行进度/)
  assert.match(user, /### STW-1 支付回调幂等处理/)

  assert.ok(r.digest.startsWith('一句话摘要：STW-1 进行中，STW-2 已完成\n\n<details>'), r.digest)
  assert.ok(r.digest.includes(user), '完整进度原样在里面')
  assert.match(r.digest, /<\/details>$/)
  assert.equal(await readFile(r.file, 'utf8'), `${r.digest}\n`)
  assert.equal((await readIssueState(dir)).lastSyncAt, NOW.toISOString())
})

test('--summarize：模型返回空字串时保留完整进度并提示', async () => {
  const dir = await session()
  const { runner } = fakeRunner(happy)
  const out = printed()
  const r = await syncCommand(dir, { post: false, summarize: true }, { config: cfg, runner, llm: fakeLlm('  ').llm, now, print: out.print })
  assert.ok(!r.digest.includes('<details>'))
  assert.match(out.text(), /没有返回摘要/)
})

test('--summarize：模型不可达时 sync 失败且游标不推进（下次重跑不丢内容）', async () => {
  const dir = await session()
  const before = await readFile(join(dir, ISSUES_FILE), 'utf8')
  const { runner } = fakeRunner(happy)
  const llm: LlmClient = {
    ...fakeLlm().llm,
    async ping() {
      throw new Error('无法连接 9router')
    },
  }
  await assert.rejects(
    syncCommand(dir, { post: false, summarize: true }, { config: cfg, runner, llm, now, print: () => {} }),
    /无法连接 9router/,
  )
  assert.equal(await readFile(join(dir, ISSUES_FILE), 'utf8'), before)
  assert.deepEqual(await syncFiles(dir), [])
})

// ---------- --post ----------

test('--post 但会话没有 meta.json / 没有 groupId：只落盘并说明，不发请求', async () => {
  for (const meta of [undefined, {}]) {
    const dir = await session(items, { meta })
    const { runner } = fakeRunner(happy)
    const { fetchImpl, calls } = fakeFetch()
    const out = printed()
    const r = await syncCommand(
      dir,
      { post: true, summarize: false },
      { config: cfg, runner, fetchImpl, env: { MY_QUNICA_TOKEN: 'tok' }, now, print: out.print },
    )
    assert.equal(r.posted, false)
    assert.equal(calls.length, 0)
    assert.ok(out.text().includes('这个会话不是从 qunica 拉取的，没有房间可发回；只落盘。'), out.text())
    assert.ok(out.text().includes(`已保存到 ${r.file}`))
    assert.deepEqual(await syncFiles(dir), [SYNC_FILE])
  }
})

test('--post 有房间但没有凭据：打印 resolveQunicaToken 的两种办法 + 只落盘，不发请求，退出正常', async () => {
  const dir = await session(items, { meta: { groupId: 'g1' } })
  const { runner } = fakeRunner(happy)
  const { fetchImpl, calls } = fakeFetch()
  const out = printed()
  const r = await syncCommand(dir, { post: true, summarize: false }, { config: cfg, runner, fetchImpl, env: {}, now, print: out.print })
  assert.equal(r.posted, false)
  assert.equal(calls.length, 0)
  const line = out.lines.find((l) => l.includes('只落盘'))!
  assert.match(line, /没有 qunica 凭据/)
  assert.match(line, /MY_QUNICA_TOKEN/)
  assert.match(line, /QUNICA_EMAIL/)
  assert.match(line, /；只落盘。$/)
  assert.deepEqual(await syncFiles(dir), [SYNC_FILE])
})

test('--post 有房间和线程：先落盘再 POST，body 带 thread_id 和摘要，Bearer 来自环境变量，终端说已发回', async () => {
  const dir = await session(items, { meta: { groupId: 'g1', threadId: 'th-1' } })
  const { runner } = fakeRunner(happy)
  const { fetchImpl, calls } = fakeFetch({ 'POST /groups/g1/messages': { user_message: { id: 'x' } } })
  const out = printed()
  const r = await syncCommand(
    dir,
    { post: true, summarize: false },
    { config: cfg, runner, fetchImpl, env: { MY_QUNICA_TOKEN: 'tok' }, now, print: out.print },
  )

  assert.equal(r.posted, true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].method, 'POST')
  assert.equal(calls[0].url, 'http://127.0.0.1:8765/api/v2/groups/g1/messages')
  assert.equal(calls[0].headers.authorization, 'Bearer tok')
  assert.deepEqual(calls[0].body, { content: r.digest, attachments: [], thread_id: 'th-1' })
  assert.match(r.digest, /### STW-1/)
  assert.ok(out.text().includes('已发回 qunica 房间'), out.text())
  assert.ok(out.text().includes(r.file))
  assert.deepEqual(await syncFiles(dir), [SYNC_FILE])
})

test('--post 只有 groupId：body 不带 thread_id', async () => {
  const dir = await session(items, { meta: { groupId: 'g1' } })
  const { runner } = fakeRunner(happy)
  const { fetchImpl, calls } = fakeFetch({ 'POST /groups/g1/messages': {} })
  const r = await syncCommand(
    dir,
    { post: true, summarize: false },
    { config: cfg, runner, fetchImpl, env: { MY_QUNICA_TOKEN: 'tok' }, now, print: () => {} },
  )
  assert.equal(r.posted, true)
  assert.deepEqual(calls[0].body, { content: r.digest, attachments: [] })
})

test('--post 只有邮箱密码：先登录再发，两次请求', async () => {
  const dir = await session(items, { meta: { groupId: 'g1' } })
  const { runner } = fakeRunner(happy)
  const { fetchImpl, calls } = fakeFetch({ 'POST /auth/login': { access_token: 'tok-login' }, 'POST /groups/g1/messages': {} })
  const r = await syncCommand(
    dir,
    { post: true, summarize: false },
    { config: cfg, runner, fetchImpl, env: { QUNICA_EMAIL: 'a@b.c', QUNICA_PASSWORD: 'pw' }, now, print: () => {} },
  )
  assert.equal(r.posted, true)
  assert.deepEqual(
    calls.map((c) => c.url.replace(/^.*\/api\/v2/, '')),
    ['/auth/login', '/groups/g1/messages'],
  )
  assert.equal(calls[1].headers.authorization, 'Bearer tok-login')
})

test('--post 有邮箱密码但登录 401：先落盘、游标已推进，然后报错点名文件和 /auth/login，不 POST 到房间', async () => {
  const dir = await session(items, { meta: { groupId: 'g1' } })
  const { runner } = fakeRunner(happy)
  const { fetchImpl, calls } = fakeFetch({ 'POST /auth/login': () => new Response('bad', { status: 401 }) })
  const out = printed()
  await assert.rejects(
    syncCommand(
      dir,
      { post: true, summarize: false },
      { config: cfg, runner, fetchImpl, env: { QUNICA_EMAIL: 'a@b.c', QUNICA_PASSWORD: 'wrong' }, now, print: out.print },
    ),
    (e: Error) => {
      assert.match(e.message, /^已保存到 .*sync-2026-09-28-101500\.md，但发回 qunica 失败：/)
      assert.match(e.message, /POST \/auth\/login/)
      assert.match(e.message, /401/)
      assert.match(e.message, /QUNICA_EMAIL/)
      return true
    },
  )
  assert.equal(calls.length, 1)
  assert.ok(!calls.some((c) => c.url.includes('/groups/')), '没登录成功就不该往房间发')
  assert.deepEqual(await syncFiles(dir), [SYNC_FILE])
  const state = await readIssueState(dir)
  assert.deepEqual(state.items[0].cursor, advancedA1)
  assert.equal(state.lastSyncAt, NOW.toISOString())
  assert.match(out.text(), /### STW-1 支付回调幂等处理/)
  assert.ok(!out.text().includes('已发回 qunica'))
  assert.ok(!out.text().includes('只落盘'), '有凭据时不是"只落盘"的软路径')
})

test('--post 有邮箱密码但 qunica 不可达：同样先落盘再报错，不 POST 到房间', async () => {
  const dir = await session(items, { meta: { groupId: 'g1' } })
  const { runner } = fakeRunner(happy)
  const urls: string[] = []
  const fetchImpl = (async (input: RequestInfo | URL) => {
    urls.push(String(input))
    throw new TypeError('fetch failed')
  }) as unknown as typeof fetch
  await assert.rejects(
    syncCommand(
      dir,
      { post: true, summarize: false },
      { config: cfg, runner, fetchImpl, env: { QUNICA_EMAIL: 'a@b.c', QUNICA_PASSWORD: 'pw' }, now, print: () => {} },
    ),
    (e: Error) => {
      assert.match(e.message, /^已保存到 .*sync-2026-09-28-101500\.md，但发回 qunica 失败：无法连接 qunica：POST \/auth\/login/)
      assert.match(e.message, /fetch failed/)
      return true
    },
  )
  assert.deepEqual(
    urls.map((u) => u.replace(/^.*\/api\/v2/, '')),
    ['/auth/login'],
  )
  assert.deepEqual(await syncFiles(dir), [SYNC_FILE])
})

test('--post 发回 HTTP 500：文件已存在、游标已推进，错误点名文件和状态码，摘要仍打印过', async () => {
  const dir = await session(items, { meta: { groupId: 'g1', threadId: 'th-1' } })
  const { runner } = fakeRunner(happy)
  const { fetchImpl, calls } = fakeFetch({ 'POST /groups/g1/messages': () => new Response('内部错误：数据库连接失败', { status: 500 }) })
  const out = printed()
  await assert.rejects(
    syncCommand(
      dir,
      { post: true, summarize: false },
      { config: cfg, runner, fetchImpl, env: { MY_QUNICA_TOKEN: 'tok' }, now, print: out.print },
    ),
    (e: Error) => {
      assert.match(e.message, /^已保存到 .*sync-2026-09-28-101500\.md，但发回 qunica 失败：/)
      assert.match(e.message, /POST \/groups\/g1\/messages/)
      assert.match(e.message, /500/)
      assert.match(e.message, /数据库连接失败/)
      return true
    },
  )
  assert.equal(calls.length, 1)
  assert.deepEqual(await syncFiles(dir), [SYNC_FILE])
  assert.match(await readFile(join(dir, SYNC_FILE), 'utf8'), /### STW-1 支付回调幂等处理/)
  const state = await readIssueState(dir)
  assert.deepEqual(state.items[0].cursor, advancedA1)
  assert.equal(state.lastSyncAt, NOW.toISOString())
  assert.match(out.text(), /### STW-1 支付回调幂等处理/)
  assert.ok(!out.text().includes('已发回 qunica'))
})

test('--post 时 meta.json 坏了：在碰 multica 之前就报错', async () => {
  const dir = await session()
  await writeFile(join(dir, META_FILE), '{oops', 'utf8')
  const { runner, calls } = fakeRunner(happy)
  await assert.rejects(syncCommand(dir, { post: true, summarize: false }, { config: cfg, runner, now, print: () => {} }), (e: Error) =>
    e.message.includes(META_FILE),
  )
  assert.equal(calls.length, 0)
})

// ---------- postDigest ----------

test('postDigest：文件名用本地日期和时分秒，内容补换行；没给 qunica 只落盘', async () => {
  const dir = await tmp()
  const r = await postDigest({ sessionDir: dir, digest: '## 摘要\n正文', now: new Date(2026, 0, 5, 9, 5, 7) })
  assert.equal(r.posted, false)
  assert.equal(r.file, join(dir, 'sync-2026-01-05-090507.md'))
  assert.equal(await readFile(r.file, 'utf8'), '## 摘要\n正文\n')
  // 已带换行的不再加
  const r2 = await postDigest({ sessionDir: dir, digest: 'x\n', now: new Date(2026, 11, 31, 23, 59, 59) })
  assert.equal(basename(r2.file), 'sync-2026-12-31-235959.md')
  assert.equal(await readFile(r2.file, 'utf8'), 'x\n')
})

test('postDigest：给了 qunica 就先落盘再 POST；失败时错误点名文件', async () => {
  const dir = await tmp()
  const ok = fakeFetch({ 'POST /groups/g1/messages': {} })
  const qunica = { baseUrl: 'http://127.0.0.1:8765', token: 't', groupId: 'g1', threadId: 'th-1', tokenEnv: 'MY_QUNICA_TOKEN' }
  const r = await postDigest({ sessionDir: dir, digest: 'x', now: new Date(2026, 0, 5, 9, 5, 7), qunica, fetchImpl: ok.fetchImpl })
  assert.equal(r.posted, true)
  assert.deepEqual(ok.calls[0].body, { content: 'x', attachments: [], thread_id: 'th-1' })
  assert.equal(ok.calls[0].headers.authorization, 'Bearer t')

  const bad = fakeFetch({ 'POST /groups/g1/messages': () => new Response('nope', { status: 401 }) })
  await assert.rejects(
    postDigest({ sessionDir: dir, digest: 'y', now: new Date(2026, 0, 5, 9, 5, 8), qunica, fetchImpl: bad.fetchImpl }),
    (e: Error) => {
      assert.ok(e.message.startsWith(`已保存到 ${join(dir, 'sync-2026-01-05-090508.md')}，但发回 qunica 失败：`), e.message)
      assert.match(e.message, /401/)
      assert.match(e.message, /MY_QUNICA_TOKEN/, '401 提示点名配置的环境变量')
      return true
    },
  )
  assert.equal(await readFile(join(dir, 'sync-2026-01-05-090508.md'), 'utf8'), 'y\n')
})
