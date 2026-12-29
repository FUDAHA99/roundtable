import { after, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { PassThrough } from 'node:stream'
import { handoffCommand, precheck, sessionTitleOf } from '../src/commands/handoff.js'
import type { Config } from '../src/config.js'
import type { createOne } from '../src/handoff/create.js'
import { createConsoleIo, type ReviewIo } from '../src/handoff/review.js'
import { MulticaCliError, type MulticaRunner, type RunOpts } from '../src/multica/cli.js'
import { EXTRACT_FILE, ISSUES_FILE, TRANSCRIPT_FILE, readIssueState } from '../src/store.js'
import type { Extract, IssueItem, IssueState } from '../src/types.js'

const cfg: Config = {
  llm: { baseUrl: 'x', model: 'm', apiKeyEnv: 'K' },
  qunica: { baseUrl: 'q', tokenEnv: 'T' },
  multica: { bin: 'multica', projectId: 'proj-1', roleToAgent: {}, defaultAgent: 'pm' },
  sessionsDir: 'sessions',
}

const extract: Extract = {
  summary: '摘要',
  decisions: ['d'],
  disagreements: [],
  open_questions: [],
  action_items: [
    { id: 'a1', title: '支付回调幂等处理', description: '后端…', rationale: '避免重复', suggested_role: 'engineer', priority: 'high' },
    { id: 'a2', title: '订单列表分页', description: '后台…', rationale: '性能', suggested_role: 'engineer', priority: 'medium' },
    { id: 'a3', title: '移动端降级', description: '前端…', rationale: '体验', suggested_role: 'product', priority: 'low' },
  ],
  model: 'm',
  extracted_at: '2026-09-28T00:00:00Z',
}

const proposed: IssueItem[] = [
  { id: 'a1', title: '支付回调幂等处理', status: 'proposed', assignee: 'codex-dev' },
  { id: 'a2', title: '订单列表分页', status: 'proposed', assignee: 'codex-dev' },
  { id: 'a3', title: '移动端降级', status: 'proposed', assignee: 'pm-agent' },
]

/** multica 0.6.0 会话过期时的真实提示（见 docs/probe-results.md R2） */
const EXPIRED = 'Your session has expired or you are not signed in. Run `multica login` to sign in again.'

const dirs: string[] = []
async function tmp(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'rt-'))
  dirs.push(d)
  return d
}
after(() => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))))

/** 用真实文件名和真实 schema 的形状写出一个会话目录；name 决定目录名（sessionTitleOf 的兜底来源） */
async function session(
  items: IssueItem[],
  opts: { transcript?: string | null; extract?: Extract | null; name?: string } = {},
): Promise<string> {
  const root = await tmp()
  const dir = join(root, opts.name ?? '2026-09-28-支付方案')
  await mkdir(dir)
  if (opts.transcript !== null)
    await writeFile(join(dir, TRANSCRIPT_FILE), opts.transcript ?? '# 支付方案讨论\n\n## 主持人\n开始\n', 'utf8')
  if (opts.extract !== null) await writeFile(join(dir, EXTRACT_FILE), JSON.stringify(opts.extract ?? extract, null, 2), 'utf8')
  const state: IssueState = { items }
  await writeFile(join(dir, ISSUES_FILE), JSON.stringify(state, null, 2), 'utf8')
  return dir
}

function scriptedIo(answers: string[]) {
  const printed: string[] = []
  let asked = 0
  const io: ReviewIo = {
    print: (l) => printed.push(l),
    ask: async () => {
      asked++
      return answers.shift() ?? 'q'
    },
  }
  return { io, printed, asked: () => asked }
}

type Call = { method: 'json' | 'raw'; args: string[]; opts?: RunOpts }

/**
 * 按参数分派而不是按顺序出脚本：预检 workspace list 和 issue create 都走 json，
 * 顺序由被测代码决定，测试只断言调用记录。
 */
function fakeRunner(o: { precheck?: Error; failAssignFor?: string } = {}) {
  const calls: Call[] = []
  let n = 0
  const runner: MulticaRunner = {
    async json<T>(args: string[], opts?: RunOpts) {
      calls.push({ method: 'json', args, opts })
      if (args[0] === 'workspace' && args[1] === 'list') {
        if (o.precheck) throw o.precheck
        return [] as T
      }
      if (args[0] === 'issue' && args[1] === 'create') {
        n++
        return { id: `id-${n}`, identifier: `STW-${n}` } as T
      }
      throw new Error(`测试没有预期这个 json 调用：${args.join(' ')}`)
    },
    async raw(args: string[], opts?: RunOpts) {
      calls.push({ method: 'raw', args, opts })
      if (args[0] === 'issue' && args[1] === 'assign' && args[3] === '--to' && args[5] === '--no-start' && args.length === 6) {
        if (o.failAssignFor === args[2]) throw new MulticaCliError('agent not found', 'cli_error', 'agent not found')
        return ''
      }
      if (args[0] === 'issue' && args[1] === 'status' && args[3] === 'todo' && args.length === 4) return ''
      throw new Error(`测试没有预期这个 raw 调用：${args.join(' ')}`)
    },
  }
  return { runner, calls }
}

const brief = (calls: Call[]) => calls.map((c) => c.args.slice(0, 2).join(' '))
const argAfter = (args: string[], flag: string) => args[args.indexOf(flag) + 1]

test('happy path：all → 三项都 created 并带 multica key，预检只跑一次且在最前', async () => {
  const dir = await session(proposed)
  const { runner, calls } = fakeRunner()
  const { io, printed } = scriptedIo(['all'])
  const summary = await handoffCommand(dir, { config: cfg, io, runner, now: () => new Date('2026-09-28T00:00:00Z') })

  assert.deepEqual(summary, { attempted: 3, created: 3, failed: 0, skipped: 0 })
  const state = await readIssueState(dir)
  assert.deepEqual(
    state.items.map((i) => [i.status, i.multica?.key]),
    [
      ['created', 'STW-1'],
      ['created', 'STW-2'],
      ['created', 'STW-3'],
    ],
  )
  assert.ok(state.items.every((i) => i.step === undefined && i.error === undefined && i.createdAt))

  assert.deepEqual(brief(calls), [
    'workspace list',
    'issue create',
    'issue assign',
    'issue status',
    'issue create',
    'issue assign',
    'issue status',
    'issue create',
    'issue assign',
    'issue status',
  ])
  assert.equal(calls.filter((c) => c.args[0] === 'workspace').length, 1)
  // 标题来自 transcript.md 的一级标题，落到描述文件的来源行里
  assert.match(await readFile(join(dir, 'desc-a1.md'), 'utf8'), /来源：roundtable 讨论「支付方案讨论」2026-09-28/)

  const out = printed.join('\n')
  assert.match(out, /✓.*STW-1/)
  assert.match(out, /✓.*STW-3/)
  assert.match(out, /3 个已创建/)
  assert.ok(out.includes(`npm run bridge -- sync "${dir}"`), out)
})

test('一项在 assign 失败：issues.json 保留 issueId 与 step，其余不受影响，每项落盘', async () => {
  const dir = await session(proposed)
  const { runner } = fakeRunner({ failAssignFor: 'id-2' })
  const { io, printed } = scriptedIo(['all'])
  const summary = await handoffCommand(dir, { config: cfg, io, runner })

  assert.deepEqual(summary, { attempted: 3, created: 2, failed: 1, skipped: 0 })
  const [a1, a2, a3] = (await readIssueState(dir)).items
  assert.equal(a1.status, 'created')
  assert.equal(a1.multica?.key, 'STW-1')
  assert.equal(a2.status, 'failed')
  assert.equal(a2.step, 'assign')
  assert.deepEqual(a2.multica, { issueId: 'id-2', key: 'STW-2' })
  assert.match(a2.error ?? '', /agent not found/)
  assert.equal(a3.status, 'created')
  assert.equal(a3.multica?.key, 'STW-3')

  const out = printed.join('\n')
  assert.match(out, /✗.*assign.*agent not found/)
  assert.match(out, /2 个已创建.*1 个失败/)
  assert.ok(out.includes(`npm run bridge -- handoff "${dir}"`), '失败时提示重跑 handoff 续做')
})

test('q 退出：预检之外不调 CLI，issues.json 不变', async () => {
  const dir = await session(proposed)
  const before = await readFile(join(dir, ISSUES_FILE), 'utf8')
  const { runner, calls } = fakeRunner()
  const { io, printed } = scriptedIo(['q'])
  const summary = await handoffCommand(dir, { config: cfg, io, runner })

  assert.deepEqual(summary, { attempted: 0, created: 0, failed: 0, skipped: 0 })
  assert.deepEqual(brief(calls), ['workspace list'])
  assert.equal(await readFile(join(dir, ISSUES_FILE), 'utf8'), before)
  assert.match(printed.join('\n'), /没有选中/)
})

test('已 created 的项不会再发 create；只处理剩下的', async () => {
  const done: IssueItem = {
    ...proposed[0],
    status: 'created',
    multica: { issueId: 'old', key: 'STW-9' },
    createdAt: '2026-09-27T00:00:00.000Z',
  }
  const dir = await session([done, proposed[1]])
  const { runner, calls } = fakeRunner()
  const { io } = scriptedIo(['all'])
  const summary = await handoffCommand(dir, { config: cfg, io, runner })

  assert.deepEqual(summary, { attempted: 1, created: 2, failed: 0, skipped: 0 })
  const creates = calls.filter((c) => c.args[1] === 'create')
  assert.deepEqual(
    creates.map((c) => argAfter(c.args, '--title')),
    ['订单列表分页'],
  )
  const [a1, a2] = (await readIssueState(dir)).items
  assert.deepEqual(a1, done, '已创建项原样保留')
  assert.equal(a2.multica?.key, 'STW-1')
})

test('全部已 created 时直接提示，不碰 multica 也不进入交互', async () => {
  const done = proposed.map((p, i) => ({ ...p, status: 'created' as const, multica: { issueId: `o${i}`, key: `STW-${i}` } }))
  const dir = await session(done)
  const { runner, calls } = fakeRunner()
  const { io, printed, asked } = scriptedIo(['all'])
  const summary = await handoffCommand(dir, { config: cfg, io, runner })

  assert.deepEqual(summary, { attempted: 0, created: 3, failed: 0, skipped: 0 })
  assert.equal(calls.length, 0)
  assert.equal(asked(), 0)
  assert.match(printed.join('\n'), /都已创建/)
})

test('failed 项可被选中，并从记录的那一步续做，不重复 create', async () => {
  const failed: IssueItem = {
    ...proposed[0],
    status: 'failed',
    step: 'assign',
    multica: { issueId: 'id-7', key: 'STW-7' },
    error: 'agent not found',
  }
  const dir = await session([failed, proposed[1]])
  const { runner, calls } = fakeRunner()
  const { io, printed } = scriptedIo(['1'])
  const summary = await handoffCommand(dir, { config: cfg, io, runner })

  assert.deepEqual(summary, { attempted: 1, created: 1, failed: 0, skipped: 1 })
  assert.deepEqual(brief(calls), ['workspace list', 'issue assign', 'issue status'])
  assert.equal(calls[1].args[2], 'id-7')
  const [a1, a2] = (await readIssueState(dir)).items
  assert.equal(a1.status, 'created')
  assert.equal(a1.multica?.key, 'STW-7')
  assert.equal(a1.error, undefined)
  assert.equal(a2.status, 'skipped', '没选中的 proposed 项记为 skipped')
  assert.match(printed.join('\n'), /上次失败[\s\S]*停在 assign：agent not found/)
})

test('部分选择：未选中的记 skipped 并显示 –；下次 handoff 可重新选中', async () => {
  const dir = await session(proposed)
  const first = fakeRunner()
  const io1 = scriptedIo(['2'])
  const s1 = await handoffCommand(dir, { config: cfg, io: io1.io, runner: first.runner })
  assert.deepEqual(s1, { attempted: 1, created: 1, failed: 0, skipped: 2 })
  assert.deepEqual(
    (await readIssueState(dir)).items.map((i) => i.status),
    ['skipped', 'created', 'skipped'],
  )
  assert.match(io1.printed.join('\n'), /–/)

  const second = fakeRunner()
  const io2 = scriptedIo(['all'])
  const s2 = await handoffCommand(dir, { config: cfg, io: io2.io, runner: second.runner })
  assert.deepEqual(s2, { attempted: 2, created: 3, failed: 0, skipped: 0 })
  assert.deepEqual(brief(second.calls), [
    'workspace list',
    'issue create',
    'issue assign',
    'issue status',
    'issue create',
    'issue assign',
    'issue status',
  ])
  assert.deepEqual(
    (await readIssueState(dir)).items.map((i) => i.status),
    ['created', 'created', 'created'],
  )
  assert.match(io2.printed.join('\n'), /上次跳过/)
})

test('交互里改的标题和指派会用到 CLI 参数并写回 issues.json', async () => {
  const dir = await session(proposed)
  const { runner, calls } = fakeRunner()
  const { io } = scriptedIo(['e1', '新标题', 'a1 other-agent', '1'])
  await handoffCommand(dir, { config: cfg, io, runner })

  const create = calls.find((c) => c.args[1] === 'create')!
  const assign = calls.find((c) => c.args[1] === 'assign')!
  assert.equal(argAfter(create.args, '--title'), '新标题')
  assert.equal(argAfter(assign.args, '--to'), 'other-agent')
  const a1 = (await readIssueState(dir)).items[0]
  assert.equal(a1.title, '新标题')
  assert.equal(a1.assignee, 'other-agent')
  assert.equal(create.opts?.cwd, dir, 'create 在会话目录里跑，描述文件用相对路径')
})

test('每项完成就落盘：第二项中途抛异常时第一项已在 issues.json 里', async () => {
  const dir = await session(proposed)
  const { runner } = fakeRunner()
  const { io } = scriptedIo(['all'])
  const boom: typeof createOne = async (_deps, item) => {
    if (item.id === 'a2') throw new Error('模拟崩溃')
    return { ...item, status: 'created', multica: { issueId: 'x', key: 'STW-X' } }
  }
  await assert.rejects(handoffCommand(dir, { config: cfg, io, runner, createOne: boom }), /模拟崩溃/)
  const [a1, a2, a3] = (await readIssueState(dir)).items
  assert.equal(a1.status, 'created')
  assert.equal(a1.multica?.key, 'STW-X')
  assert.equal(a2.status, 'proposed')
  assert.equal(a3.status, 'proposed')
})

test('sessionTitleOf：取 transcript.md 的一级标题；没有就用目录名去掉日期前缀', async () => {
  const withTitle = await session(proposed, { transcript: '﻿# 支付方案讨论 \r\n\r\n## 主持人\r\n开始\r\n' })
  assert.equal(await sessionTitleOf(withTitle), '支付方案讨论')

  const noFile = await session(proposed, { transcript: null })
  assert.equal(await sessionTitleOf(noFile), '支付方案')

  const noHeading = await session(proposed, { transcript: '## 主持人\n没有一级标题\n', name: 'plain-dir' })
  assert.equal(await sessionTitleOf(noHeading), 'plain-dir')

  const trailing = await session(proposed, { transcript: null })
  assert.equal(await sessionTitleOf(`${trailing}${sep}`), '支付方案')

  const bodyHeading = await session(proposed, { transcript: '\n## 主持人\n正文里的 # 号不算标题\n# 假标题\n', name: '2026-09-28-真标题' })
  assert.equal(await sessionTitleOf(bodyHeading), '真标题', '只看第一个非空行')
})

test('预检 auth 失败：中文提示运行 multica login，不建任何 issue，不进入交互', async () => {
  const dir = await session(proposed)
  const before = await readFile(join(dir, ISSUES_FILE), 'utf8')
  const precheck = new MulticaCliError('multica 未登录或会话已过期，请先运行 multica login', 'auth', EXPIRED)
  const { runner, calls } = fakeRunner({ precheck })
  const { io, asked } = scriptedIo(['all'])

  await assert.rejects(
    handoffCommand(dir, { config: cfg, io, runner }),
    (e: Error) => /multica login/.test(e.message) && /未登录|会话已过期/.test(e.message),
  )
  assert.deepEqual(brief(calls), ['workspace list'])
  assert.equal(asked(), 0)
  assert.equal(await readFile(join(dir, ISSUES_FILE), 'utf8'), before)
})

test('预检 auth 失败的提示不依赖 CLI 层的措辞', async () => {
  const dir = await session(proposed)
  const { runner } = fakeRunner({ precheck: new MulticaCliError('unauthorized', 'auth') })
  const { io } = scriptedIo(['all'])
  await assert.rejects(handoffCommand(dir, { config: cfg, io, runner }), /multica login/)
})

test('预检其它失败（找不到 CLI）原样带出中文提示', async () => {
  const dir = await session(proposed)
  const { runner } = fakeRunner({ precheck: new MulticaCliError('找不到 multica，请确认 Multica CLI 在 PATH 上', 'not_found') })
  const { io } = scriptedIo(['all'])
  await assert.rejects(handoffCommand(dir, { config: cfg, io, runner }), /预检.*找不到 multica/)
})

test('issues.json 缺失：错误里点名文件', async () => {
  const dir = await session(proposed)
  await rm(join(dir, ISSUES_FILE))
  const { runner, calls } = fakeRunner()
  const { io } = scriptedIo(['all'])
  await assert.rejects(handoffCommand(dir, { config: cfg, io, runner }), (e: Error) => e.message.includes(join(dir, ISSUES_FILE)))
  assert.equal(calls.length, 0)
})

test('extract.json 缺失：错误里点名文件', async () => {
  const dir = await session(proposed, { extract: null })
  const { runner } = fakeRunner()
  const { io } = scriptedIo(['all'])
  await assert.rejects(handoffCommand(dir, { config: cfg, io, runner }), (e: Error) => e.message.includes(join(dir, EXTRACT_FILE)))
})

test('issues.json 里的项在 extract.json 找不到时报两个文件不一致', async () => {
  const dir = await session([{ id: 'zz', title: '孤儿', status: 'proposed' }])
  const { runner, calls } = fakeRunner()
  const { io } = scriptedIo(['all'])
  await assert.rejects(handoffCommand(dir, { config: cfg, io, runner }), /zz.*extract\.json/)
  assert.equal(calls.length, 0)
})

test('config 传文件路径时走 loadConfig', async () => {
  const dir = await session(proposed)
  const cfgFile = join(await tmp(), 'cfg.json')
  await writeFile(
    cfgFile,
    JSON.stringify({ llm: { baseUrl: 'x', model: 'm' }, multica: { defaultAgent: 'pm', projectId: 'from-file' } }),
    'utf8',
  )
  const { runner, calls } = fakeRunner()
  const { io } = scriptedIo(['1'])
  await handoffCommand(dir, { config: cfgFile, io, runner })
  const create = calls.find((c) => c.args[1] === 'create')!
  assert.equal(argAfter(create.args, '--project'), 'from-file')
})

test('标准输入到 EOF（非终端运行）：中文报错而不是静默地以 0 退出，issues.json 不变', async () => {
  const dir = await session(proposed)
  const before = await readFile(join(dir, ISSUES_FILE), 'utf8')
  const { runner, calls } = fakeRunner()
  const input = new PassThrough()
  const real = createConsoleIo(input, new PassThrough().resume())
  const printed: string[] = []
  const io = { print: (l: string) => printed.push(l), ask: real.ask, close: real.close }
  input.end()
  try {
    await assert.rejects(handoffCommand(dir, { config: cfg, io, runner }), /标准输入已关闭/)
  } finally {
    real.close()
  }
  assert.deepEqual(brief(calls), ['workspace list'])
  assert.equal(await readFile(join(dir, ISSUES_FILE), 'utf8'), before)
  assert.match(printed.join('\n'), /\[1\]/, '表格已经打印，错误发生在等待输入时')
})

test('issues.json 没有行动项：说明无需 handoff，不给 sync 提示，不碰 multica', async () => {
  const dir = await session([])
  const { runner, calls } = fakeRunner()
  const { io, printed, asked } = scriptedIo(['all'])
  const summary = await handoffCommand(dir, { config: cfg, io, runner })
  assert.deepEqual(summary, { attempted: 0, created: 0, failed: 0, skipped: 0 })
  assert.equal(calls.length, 0)
  assert.equal(asked(), 0)
  const out = printed.join('\n')
  assert.match(out, /没有行动项/)
  assert.doesNotMatch(out, /都已创建|sync/)
})

test('created 项的行动项从 extract.json 消失不算两个文件不一致，其余照常处理', async () => {
  const done: IssueItem = { ...proposed[0], status: 'created', multica: { issueId: 'old', key: 'STW-9' } }
  const dir = await session([done, proposed[1]], { extract: { ...extract, action_items: extract.action_items.slice(1) } })
  const { runner, calls } = fakeRunner()
  const { io } = scriptedIo(['all'])
  const summary = await handoffCommand(dir, { config: cfg, io, runner })
  assert.deepEqual(summary, { attempted: 1, created: 2, failed: 0, skipped: 0 })
  assert.deepEqual(brief(calls), ['workspace list', 'issue create', 'issue assign', 'issue status'])
})

test('failed 在 assign 的项改标题：新标题只写进 issues.json，并提示不会改 multica 里的标题', async () => {
  const failed: IssueItem = {
    ...proposed[0],
    status: 'failed',
    step: 'assign',
    multica: { issueId: 'id-7', key: 'STW-7' },
    error: 'agent not found',
  }
  const dir = await session([failed])
  const { runner, calls } = fakeRunner()
  const { io, printed } = scriptedIo(['e1', '新标题', 'a1 other-agent', '1'])
  const summary = await handoffCommand(dir, { config: cfg, io, runner })
  assert.deepEqual(summary, { attempted: 1, created: 1, failed: 0, skipped: 0 })
  assert.deepEqual(brief(calls), ['workspace list', 'issue assign', 'issue status'])
  assert.equal(argAfter(calls[1].args, '--to'), 'other-agent')
  const [a1] = (await readIssueState(dir)).items
  assert.equal(a1.title, '新标题')
  assert.equal(a1.assignee, 'other-agent')
  assert.deepEqual(a1.multica, { issueId: 'id-7', key: 'STW-7' })
  assert.match(printed.join('\n'), /STW-7[\s\S]*不会改 multica 里的标题/)
})

test('注入的 io 不会被命令关闭', async () => {
  const dir = await session(proposed)
  const { runner } = fakeRunner()
  const close = mock.fn()
  const { io } = scriptedIo(['all'])
  await handoffCommand(dir, { config: cfg, io: { ...io, close }, runner })
  assert.equal(close.mock.callCount(), 0)
})

test('precheck 可供 sync 复用：提示里的命令名跟着参数走', async () => {
  const { runner } = fakeRunner({ precheck: new MulticaCliError('unauthorized', 'auth') })
  await assert.rejects(precheck(runner, 'sync'), /multica login[\s\S]*重新执行 sync/)
  await assert.rejects(precheck(fakeRunner({ precheck: new MulticaCliError('unauthorized', 'auth') }).runner), /重新执行 handoff/)
})
