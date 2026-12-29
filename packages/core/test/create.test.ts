import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Config } from '../src/config.js'
import { buildAssignArgs, buildCreateArgs, buildTodoArgs, createOne, renderDescription } from '../src/handoff/create.js'
import { MulticaCliError, type MulticaRunner, type RunOpts } from '../src/multica/cli.js'
import { IssueItemSchema, type ActionItem, type IssueItem } from '../src/types.js'

const cfg: Config = {
  llm: { baseUrl: 'x', model: 'm', apiKeyEnv: 'K' },
  qunica: { baseUrl: 'q', tokenEnv: 'T' },
  multica: { bin: 'multica', projectId: 'proj-1', roleToAgent: {}, defaultAgent: 'pm' },
  sessionsDir: 'sessions',
}
const action: ActionItem = {
  id: 'a1',
  title: '实现幂等回调',
  description: '后端…',
  rationale: '避免重复',
  suggested_role: 'engineer',
  priority: 'high',
}
const item: IssueItem = { id: 'a1', title: '实现幂等回调', status: 'proposed', assignee: 'codex-dev' }

/** multica 0.6.0 会话过期时的真实提示（见 docs/probe-results.md R2） */
const EXPIRED = 'Your session has expired or you are not signed in. Run `multica login` to sign in again.'

const dirs: string[] = []
async function tmp(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'rt-'))
  dirs.push(d)
  return d
}
after(() => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))))

type Call = { method: 'json' | 'raw'; args: string[]; opts?: RunOpts }

/** json 和 raw 共用一份脚本与一份有序的调用记录，好断言每一步用的是哪个方法 */
function fakeRunner(script: Array<unknown | Error>) {
  const calls: Call[] = []
  const next = (method: Call['method'], args: string[], opts?: RunOpts) => {
    calls.push({ method, args, opts })
    const v = script.shift()
    if (v instanceof Error) throw v
    return v
  }
  const runner: MulticaRunner = {
    async json<T>(args: string[], opts?: RunOpts) {
      return next('json', args, opts) as T
    },
    async raw(args: string[], opts?: RunOpts) {
      return String(next('raw', args, opts) ?? '')
    },
  }
  return { runner, calls }
}

/** 写进 issues.json 再读回来必须仍然符合 schema，否则整个文件会变得不可读 */
function roundTrips(out: IssueItem): boolean {
  return IssueItemSchema.safeParse(JSON.parse(JSON.stringify(out))).success
}

test('参数构造', () => {
  assert.deepEqual(buildCreateArgs(item, action, cfg, 'desc-a1.md'), [
    'issue',
    'create',
    '--title',
    '实现幂等回调',
    '--description-file',
    'desc-a1.md',
    '--priority',
    'high',
    '--status',
    'backlog',
    '--project',
    'proj-1',
  ])
  assert.deepEqual(buildAssignArgs('id-1', 'codex-dev'), ['issue', 'assign', 'id-1', '--to', 'codex-dev', '--no-start'])
  assert.deepEqual(buildTodoArgs('id-1'), ['issue', 'status', 'id-1', 'todo'])
})

test('renderDescription 带验收信息与来源行', () => {
  const d = renderDescription(action, '支付', '2026-09-28')
  assert.match(d, /后端…/)
  assert.match(d, /避免重复/)
  assert.match(d, /来源：roundtable 讨论「支付」2026-09-28/)
})

test('createOne 成功走完三步并写描述文件', async () => {
  const dir = await tmp()
  // assign / status 子命令可能什么都不打印，所以脚本里给空串
  const { runner, calls } = fakeRunner([{ id: 'id-1', identifier: 'STW-12' }, '', ''])
  const out = await createOne(
    { runner, cfg, sessionDir: dir, sessionTitle: '支付', now: () => new Date('2026-09-28T00:00:00Z') },
    item,
    action,
  )
  assert.equal(out.status, 'created')
  assert.deepEqual(out.multica, { issueId: 'id-1', key: 'STW-12' })
  assert.equal(out.assignee, 'codex-dev')
  assert.equal(out.step, undefined)
  assert.equal(out.createdAt, '2026-09-28T00:00:00.000Z')
  // create 需要解析返回的 issue，用 json；assign / todo 不依赖输出，用 raw（json 会因空输出抛 parse_error）
  assert.deepEqual(
    calls.map((c) => [c.method, c.args[1]]),
    [
      ['json', 'create'],
      ['raw', 'assign'],
      ['raw', 'status'],
    ],
  )
  assert.equal(calls[0].opts?.cwd, dir)
  assert.equal(calls[1].opts?.cwd, undefined)
  assert.match(await readFile(join(dir, 'desc-a1.md'), 'utf8'), /后端…/)
  assert.ok(roundTrips(out))
})

test('createOne 描述里的来源日期用本地日期，与会话目录名一致', async () => {
  const dir = await tmp()
  const { runner } = fakeRunner([{ id: 'id-1', identifier: 'STW-12' }, '', ''])
  // 本地时间 2026-09-29 00:30：在 UTC 以东的时区里 toISOString 还是 09-28
  await createOne({ runner, cfg, sessionDir: dir, sessionTitle: '支付', now: () => new Date(2026, 8, 29, 0, 30) }, item, action)
  assert.match(await readFile(join(dir, 'desc-a1.md'), 'utf8'), /来源：roundtable 讨论「支付」2026-09-29/)
})

test('createOne 返回的 issue 没有 identifier 时 key 退回 id', async () => {
  const dir = await tmp()
  const { runner } = fakeRunner([{ id: 'id-1' }, '', ''])
  const out = await createOne({ runner, cfg, sessionDir: dir, sessionTitle: '支付' }, item, action)
  assert.equal(out.status, 'created')
  assert.deepEqual(out.multica, { issueId: 'id-1', key: 'id-1' })
})

test('createOne 对 issue create 返回的 JSON 里没有 id 时干净地失败在 create 步', async () => {
  const dir = await tmp()
  // 0.6.0 的 issue create --output json 形状未探测过；list 类命令就有 {items: []} 这种包一层的情况
  const { runner, calls } = fakeRunner([{ issue: { id: 'id-1', identifier: 'STW-1' } }, '', ''])
  const out = await createOne({ runner, cfg, sessionDir: dir, sessionTitle: '支付' }, item, action)
  assert.equal(out.status, 'failed')
  assert.equal(out.step, 'create')
  assert.equal(out.multica, undefined)
  assert.match(out.error ?? '', /id 字段/)
  assert.match(out.error ?? '', /issue/)
  assert.match(out.error ?? '', /重复/)
  assert.equal(calls.length, 1, 'assign 不应被尝试')
  assert.ok(roundTrips(out), '失败项写回 issues.json 后必须仍然可读')
})

test('createOne 指派失败时记录 step=assign 并保留 issueId', async () => {
  const dir = await tmp()
  const { runner } = fakeRunner([
    { id: 'id-1', identifier: 'STW-12' },
    new MulticaCliError('agent not found', 'cli_error', 'agent not found'),
  ])
  const out = await createOne({ runner, cfg, sessionDir: dir, sessionTitle: '支付' }, item, action)
  assert.equal(out.status, 'failed')
  assert.equal(out.step, 'assign')
  assert.equal(out.multica?.issueId, 'id-1')
  assert.match(out.error ?? '', /agent not found/)
  assert.ok(roundTrips(out))
})

test('createOne 记录的 error 带上 CLI 的原始输出（auth 的提示是泛化措辞）', async () => {
  const dir = await tmp()
  const { runner } = fakeRunner([new MulticaCliError('multica 未登录或会话已过期，请先运行 multica login', 'auth', EXPIRED)])
  const out = await createOne({ runner, cfg, sessionDir: dir, sessionTitle: '支付' }, item, action)
  assert.equal(out.status, 'failed')
  assert.equal(out.step, 'create')
  assert.match(out.error ?? '', /multica login/)
  assert.match(out.error ?? '', /session has expired/)
})

test('createOne 从 assign 续做时不再 create', async () => {
  const dir = await tmp()
  const { runner, calls } = fakeRunner(['', ''])
  const failed: IssueItem = { ...item, status: 'failed', step: 'assign', multica: { issueId: 'id-1', key: 'STW-12' } }
  const out = await createOne({ runner, cfg, sessionDir: dir, sessionTitle: '支付' }, failed, action)
  assert.equal(out.status, 'created')
  assert.equal(out.error, undefined)
  assert.deepEqual(
    calls.map((c) => [c.method, c.args[1]]),
    [
      ['raw', 'assign'],
      ['raw', 'status'],
    ],
  )
})

test('createOne 从 todo 续做时只跑 status', async () => {
  const dir = await tmp()
  const { runner, calls } = fakeRunner([''])
  const failed: IssueItem = {
    ...item,
    status: 'failed',
    step: 'todo',
    assignee: 'codex-dev',
    multica: { issueId: 'id-1', key: 'STW-12' },
    error: 'x',
  }
  const out = await createOne({ runner, cfg, sessionDir: dir, sessionTitle: '支付' }, failed, action)
  assert.equal(out.status, 'created')
  assert.deepEqual(
    calls.map((c) => [c.method, c.args]),
    [['raw', ['issue', 'status', 'id-1', 'todo']]],
  )
})

test('createOne 续做时 issues.json 里没有 multica → 中文提示，不调 CLI，不反复报 TypeError', async () => {
  const dir = await tmp()
  const { runner, calls } = fakeRunner(['', ''])
  const failed: IssueItem = { ...item, status: 'failed', step: 'assign', error: 'x' }
  const out = await createOne({ runner, cfg, sessionDir: dir, sessionTitle: '支付' }, failed, action)
  assert.equal(out.status, 'failed')
  assert.equal(out.step, 'assign')
  assert.match(out.error ?? '', /multica\.issueId/)
  assert.match(out.error ?? '', /create/)
  assert.doesNotMatch(out.error ?? '', /Cannot read properties/)
  assert.equal(calls.length, 0)
  assert.ok(roundTrips(out))
})
