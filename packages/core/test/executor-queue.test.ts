import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ExecutorAdapter, ExecutorEntry } from '../src/executor/adapter.js'
import { LineSplitter, runAgentProcess, scrubEnv } from '../src/executor/process.js'
import { TaskQueue, type QueueEvent } from '../src/executor/queue.js'
import type { RunEventDraft } from '../src/executor/types.js'
import type { ResolvedMcpServer } from '../src/executor/mcp.js'
import { gitInit, runGit } from '../src/review/git.js'
import { DataDir } from '../src/store/data-dir.js'
import { TaskStore } from '../src/store/task-store.js'

const at = '2026-09-30T08:00:00.000Z'

/** 用 node -e 当假 agent：脚本由每个测试决定 */
const SCRIPTS = {
  // 读完 stdin，写 hello.txt，打两行事件，退出 0
  success: `let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{require('fs').writeFileSync('hello.txt','你好');console.log(JSON.stringify({type:'text',text:'读到提示词 '+s.length+' 字'}));console.log(JSON.stringify({type:'text',text:'done'}));process.exit(0)})`,
  // 打一行后挂起
  hang: `console.log(JSON.stringify({type:'text',text:'working'}));setInterval(()=>{},1000)`,
  // 不改任何东西，退出 3
  fail: `console.error('boom');process.exit(3)`,
  // 退出 2 但改了文件：应视为可审阅
  dirtyFail: `require('fs').writeFileSync('半成品.txt','x');process.exit(2)`,
}

function fakeAdapter(): ExecutorAdapter {
  return {
    id: 'codex',
    buildCommand: (input, entry) => ({ bin: entry.bin, args: [...entry.args], stdin: input.prompt }),
    parseLine: (line): RunEventDraft[] => {
      try {
        const j = JSON.parse(line) as { type?: string; text?: string }
        return [{ type: j.type === 'text' ? 'text' : 'raw', text: j.text ?? line }]
      } catch {
        return [{ type: 'raw', text: line }]
      }
    },
    finalize: async ({ events }) => ({ summary: events.filter((e) => e.type === 'text').at(-1)?.text ?? '', agentSessionId: 'sess-1' }),
  }
}

async function gitWorkspace(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'rt-ws-'))
  await runGit(dir, ['init', '-q'])
  await runGit(dir, ['config', 'user.email', 't@example.com'])
  await runGit(dir, ['config', 'user.name', 'tester'])
  await writeFile(join(dir, 'README.md'), '# 项目\n', 'utf8')
  await runGit(dir, ['add', '-A'])
  await runGit(dir, ['commit', '-q', '-m', 'init'])
  return dir
}

async function setup(
  opts: {
    workspace?: string | null
    script?: () => string
    idleTimeoutMs?: number
    adapter?: ExecutorAdapter
    mcpServers?: () => Promise<ResolvedMcpServer[]>
  } = {},
) {
  const data = new DataDir(await mkdtemp(join(tmpdir(), 'rt-q-')), { warn: () => {} })
  await data.init()
  const tasks = new TaskStore(data, { warn: () => {} })
  const workspace = opts.workspace === undefined ? await gitWorkspace() : opts.workspace
  await data.saveRoom({
    id: 'r1',
    title: '会',
    topic: '',
    personaIds: [],
    mode: 'round_robin',
    budget: { maxSteps: 24, maxStepsPerPersona: 6, rounds: 1, contextChars: 24_000 },
    status: 'ended',
    ...(workspace
      ? {
          workspace: {
            path: workspace,
            isGit: await stat(join(workspace, '.git')).then(
              () => true,
              () => false,
            ),
          },
        }
      : {}),
    createdAt: at,
    updatedAt: at,
  })
  const events: QueueEvent[] = []
  let n = 0
  const script = opts.script ?? (() => SCRIPTS.success)
  const queue = new TaskQueue({
    data,
    tasks,
    adapters: { codex: opts.adapter ?? fakeAdapter() },
    mcpServers: opts.mcpServers,
    resolveEntry: async (): Promise<ExecutorEntry> => ({ bin: process.execPath, args: ['-e', script()] }),
    buildPrompt: ({ task, instruction }) => `任务：${task.title}${instruction ? `\n追加：${instruction}` : ''}`,
    emit: (e) => events.push(e),
    idleTimeoutMs: opts.idleTimeoutMs ?? 30_000,
    newId: () => `id${++n}`,
  })
  return { data, tasks, queue, events, workspace }
}

const waitFor = async (pred: () => boolean | Promise<boolean>, ms = 15_000) => {
  const t0 = Date.now()
  while (!(await pred())) {
    if (Date.now() - t0 > ms) throw new Error('等待超时')
    await new Promise((r) => setTimeout(r, 25))
  }
}

test('LineSplitter 与 scrubEnv', () => {
  const s = new LineSplitter()
  assert.deepEqual(s.push('a\nb\r\nc'), ['a', 'b'])
  assert.deepEqual(s.push('d\n'), ['cd'])
  assert.deepEqual(s.flush(), [])
  assert.deepEqual(s.push('tail'), [])
  assert.deepEqual(s.flush(), ['tail'])
  const env = scrubEnv({ PATH: 'x', CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli' }, { FOO: 'bar' })
  assert.deepEqual(env, { PATH: 'x', FOO: 'bar' })
})

test('runAgentProcess：stdin 提示词送达、事件按序、stderr 捕获、退出码', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'rt-p-'))
  const got: RunEventDraft[] = []
  const errs: string[] = []
  const r = await runAgentProcess({
    command: {
      bin: process.execPath,
      args: [
        '-e',
        `let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{console.log(JSON.stringify({type:'text',text:'len='+s.length}));console.error('警告一行');process.exit(5)})`,
      ],
      stdin: '你好世界',
    },
    cwd,
    adapter: fakeAdapter(),
    idleTimeoutMs: 10_000,
    onEvent: (e) => void got.push(e),
    onStderr: (l) => errs.push(l),
  })
  assert.equal(r.exitCode, 5)
  assert.equal(r.timedOut, false)
  assert.deepEqual(got, [{ type: 'text', text: 'len=4' }])
  assert.deepEqual(errs, ['警告一行'])
  assert.equal(r.eventCount, 1)
})

test('runAgentProcess：无输出超时杀进程；abort 取消；起不来记 spawnError', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'rt-p-'))
  const t = await runAgentProcess({
    command: { bin: process.execPath, args: ['-e', SCRIPTS.hang] },
    cwd,
    adapter: fakeAdapter(),
    idleTimeoutMs: 300,
    onEvent: () => {},
  })
  assert.equal(t.timedOut, true)
  assert.equal(t.cancelled, false)

  const ac = new AbortController()
  setTimeout(() => ac.abort(), 200)
  const c = await runAgentProcess({
    command: { bin: process.execPath, args: ['-e', SCRIPTS.hang] },
    cwd,
    adapter: fakeAdapter(),
    idleTimeoutMs: 10_000,
    signal: ac.signal,
    onEvent: () => {},
  })
  assert.equal(c.cancelled, true)

  const e = await runAgentProcess({
    command: { bin: join(cwd, 'no-such-binary.exe'), args: [] },
    cwd,
    adapter: fakeAdapter(),
    idleTimeoutMs: 1000,
    onEvent: () => {},
  })
  assert.match(e.spawnError ?? '', /ENOENT/)
})

test('队列：两个任务串行执行、在各自 worktree 里跑、结果 needs_review 带改动统计；人工任务直接 todo', async () => {
  const { queue, tasks, events, workspace } = await setup()
  const created = await queue.enqueue('r1', [
    { title: '任务一', description: '', executor: 'codex', policy: 'sandbox' },
    { title: '任务二', description: '', executor: 'codex', policy: 'sandbox' },
    { title: '和渠道确认费率', description: '', executor: 'human', policy: 'sandbox' },
  ])
  assert.deepEqual(
    created.map((t) => t.status),
    ['queued', 'queued', 'todo'],
  )
  await waitFor(async () => (await tasks.listTasks('r1')).filter((t) => t.executor === 'codex').every((t) => t.status === 'needs_review'))
  const all = await tasks.listTasks('r1')
  const [a, b] = all.filter((t) => t.executor === 'codex')
  assert.equal(a.result?.summary, 'done')
  assert.deepEqual(a.result?.changedFiles, ['hello.txt'])
  assert.equal(a.result?.diffStat.files, 1)
  assert.equal(a.result?.exitCode, 0)
  assert.match(a.branch ?? '', /^roundtable\/id1/)
  assert.ok(a.worktreePath?.includes('.roundtable'))
  assert.equal(await readFile(join(a.worktreePath!, 'hello.txt'), 'utf8'), '你好')
  assert.equal(
    await stat(join(workspace!, 'hello.txt')).then(
      () => true,
      () => false,
    ),
    false,
    '主目录不受影响',
  )
  assert.ok(a.finishedAt! <= b.startedAt!, '第二个任务在第一个结束后才开始')
  const evs = events.filter((e) => e.type === 'task:event')
  assert.ok(evs.some((e) => e.type === 'task:event' && e.event.text?.startsWith('读到提示词')))
  const run = await tasks.getRun('r1', a.id, a.runs[0]!)
  assert.equal(run?.agentSessionId, 'sess-1')
  assert.equal(run?.exitCode, 0)
  const human = all.find((t) => t.executor === 'human')!
  assert.equal((await queue.markDone(human.id)).status, 'done')
})

test('队列：非 git 工作区原地执行、强制沙箱、改动统计为零但仍待审阅', async () => {
  const plain = await mkdtemp(join(tmpdir(), 'rt-plain-'))
  const { queue, tasks } = await setup({ workspace: plain })
  const [t] = await queue.enqueue('r1', [{ title: 'x', description: '', executor: 'codex', policy: 'full' }])
  await waitFor(async () => (await tasks.getTask('r1', t.id))?.status === 'needs_review')
  const done = (await tasks.getTask('r1', t.id))!
  assert.equal(done.inPlace, true)
  assert.equal(done.policy, 'sandbox')
  assert.equal(done.worktreePath, plain)
  assert.equal(await readFile(join(plain, 'hello.txt'), 'utf8'), '你好')
  assert.equal(done.result?.diffStat.files, 0)
})

test('队列：没有工作区 → failed；进程退出非 0 且无改动 → failed；非 0 但有改动 → needs_review', async () => {
  const noWs = await setup({ workspace: null })
  const [t0] = await noWs.queue.enqueue('r1', [{ title: 'x', description: '', executor: 'codex', policy: 'sandbox' }])
  await waitFor(async () => (await noWs.tasks.getTask('r1', t0.id))?.status === 'failed')
  assert.match((await noWs.tasks.getTask('r1', t0.id))!.result!.error!, /没有绑定工作区/)

  let which = SCRIPTS.fail
  const s = await setup({ script: () => which })
  const [t1] = await s.queue.enqueue('r1', [{ title: '会失败', description: '', executor: 'codex', policy: 'sandbox' }])
  await waitFor(async () => (await s.tasks.getTask('r1', t1.id))?.status === 'failed')
  const failed = (await s.tasks.getTask('r1', t1.id))!
  assert.match(failed.result!.error!, /退出码 3/)
  assert.match(await readFile(s.tasks.rawLogFile('r1', t1.id, failed.runs[0]!), 'utf8'), /boom/)

  which = SCRIPTS.dirtyFail
  const [t2] = await s.queue.enqueue('r1', [{ title: '半成品', description: '', executor: 'codex', policy: 'sandbox' }])
  await waitFor(async () => ['needs_review', 'failed'].includes((await s.tasks.getTask('r1', t2.id))?.status ?? ''))
  const dirty = (await s.tasks.getTask('r1', t2.id))!
  assert.equal(dirty.status, 'needs_review')
  assert.equal(dirty.result?.exitCode, 2)
  assert.deepEqual(dirty.result?.changedFiles, ['半成品.txt'])

  // 重试失败的任务：换成会成功的脚本，复用同一 worktree
  which = SCRIPTS.success
  await s.queue.retry(t1.id)
  await waitFor(async () => (await s.tasks.getTask('r1', t1.id))?.status === 'needs_review')
  const retried = (await s.tasks.getTask('r1', t1.id))!
  assert.equal(retried.runs.length, 2)
  assert.equal(retried.worktreePath, failed.worktreePath)
})

test('队列：取消运行中的任务 → cancelled；无输出超时 → failed 且说明超时；shutdown 取消所有', async () => {
  const s = await setup({ script: () => SCRIPTS.hang })
  const [t] = await s.queue.enqueue('r1', [{ title: '挂起', description: '', executor: 'codex', policy: 'sandbox' }])
  await waitFor(() => s.queue.isRunning(t.id))
  const cancelled = await s.queue.cancel(t.id)
  assert.equal(cancelled.status, 'cancelled')
  assert.equal(cancelled.result?.error, '用户取消')

  const q2 = await setup({ script: () => SCRIPTS.hang, idleTimeoutMs: 300 })
  const [t2] = await q2.queue.enqueue('r1', [{ title: '超时', description: '', executor: 'codex', policy: 'sandbox' }])
  await waitFor(async () => (await q2.tasks.getTask('r1', t2.id))?.status === 'failed')
  assert.match((await q2.tasks.getTask('r1', t2.id))!.result!.error!, /没有任何输出/)

  const q3 = await setup({ script: () => SCRIPTS.hang })
  const [t3] = await q3.queue.enqueue('r1', [{ title: '关机', description: '', executor: 'codex', policy: 'sandbox' }])
  await waitFor(() => q3.queue.isRunning(t3.id))
  await q3.queue.shutdown()
  assert.equal((await q3.tasks.getTask('r1', t3.id))?.status, 'cancelled')
})

test('队列：continueTask 带追加指令在同一 worktree 续跑；recoverOnBoot 把 running 记为 failed', async () => {
  const s = await setup()
  const [t] = await s.queue.enqueue('r1', [{ title: '续跑', description: '', executor: 'codex', policy: 'sandbox' }])
  await waitFor(async () => (await s.tasks.getTask('r1', t.id))?.status === 'needs_review')
  await s.queue.continueTask(t.id, '再加一个文件')
  await waitFor(
    async () => (await s.tasks.getTask('r1', t.id))?.runs.length === 2 && (await s.tasks.getTask('r1', t.id))?.status === 'needs_review',
  )
  const events = await s.tasks.readRunEvents('r1', t.id, (await s.tasks.getTask('r1', t.id))!.runs[1]!)
  assert.ok(events.some((e) => e.text?.includes('读到提示词')))

  await s.tasks.updateTask('r1', t.id, (x) => ({ ...x, status: 'running' }))
  await s.queue.recoverOnBoot()
  const rec = (await s.tasks.getTask('r1', t.id))!
  assert.equal(rec.status, 'failed')
  assert.match(rec.result!.error!, /重启/)
})

test('队列：绑定时是普通目录、之后才 git init → 执行时按 git 走 worktree，并把房间记录改成 Git 仓库', async () => {
  const plain = await mkdtemp(join(tmpdir(), 'rt-late-git-'))
  const { queue, tasks, data } = await setup({ workspace: plain })
  assert.equal((await data.getRoom('r1'))?.workspace?.isGit, false)
  await runGit(plain, ['init', '-q'])
  await runGit(plain, ['config', 'user.email', 't@example.com'])
  await runGit(plain, ['config', 'user.name', 'tester'])
  await runGit(plain, ['commit', '-q', '--allow-empty', '-m', 'init'])
  const [t] = await queue.enqueue('r1', [{ title: '写问候', description: '', executor: 'codex', policy: 'sandbox' }])
  await waitFor(async () => (await tasks.getTask('r1', t.id))?.status === 'needs_review')
  const done = (await tasks.getTask('r1', t.id))!
  assert.equal(done.inPlace, false)
  assert.ok(done.worktreePath?.includes('.roundtable'))
  assert.equal(
    await stat(join(plain, 'hello.txt')).then(
      () => true,
      () => false,
    ),
    false,
    '主目录不受影响',
  )
  assert.equal((await data.getRoom('r1'))?.workspace?.isGit, true, '房间记录同步为 Git 仓库')
})

test('队列：还没有任何提交的 git 仓库 → failed，错误里告诉用户先提交或在房间设置里初始化', async () => {
  const empty = await mkdtemp(join(tmpdir(), 'rt-empty-git-'))
  await runGit(empty, ['init', '-q'])
  const { queue, tasks } = await setup({ workspace: empty })
  const [t] = await queue.enqueue('r1', [{ title: 'x', description: '', executor: 'codex', policy: 'sandbox' }])
  await waitFor(async () => (await tasks.getTask('r1', t.id))?.status === 'failed')
  const failed = (await tasks.getTask('r1', t.id))!
  assert.match(failed.result?.error ?? '', /还没有任何提交/)
})

test('队列：在普通目录里原地跑过的任务，目录初始化成 git 后追加指令 → 改在新 worktree 里跑，不碰主目录、不续接原地会话', async () => {
  const plain = await mkdtemp(join(tmpdir(), 'rt-inplace-then-git-'))
  const { queue, tasks } = await setup({ workspace: plain })
  const [t] = await queue.enqueue('r1', [{ title: '写问候', description: '', executor: 'codex', policy: 'sandbox' }])
  await waitFor(async () => (await tasks.getTask('r1', t.id))?.status === 'needs_review')
  assert.equal((await tasks.getTask('r1', t.id))!.inPlace, true)
  await gitInit(plain)
  await queue.continueTask(t.id, '再写一遍')
  await waitFor(async () => {
    const cur = await tasks.getTask('r1', t.id)
    return cur?.status === 'needs_review' && cur.runs.length === 2
  })
  const after = (await tasks.getTask('r1', t.id))!
  assert.equal(after.inPlace, false)
  assert.ok(after.worktreePath?.includes('.roundtable'))
  assert.ok(after.branch)
})

test('队列：.git 损坏（不是"还没有提交"）时报出 git 的真实错误，而不是叫用户去提交', async () => {
  const broken = await mkdtemp(join(tmpdir(), 'rt-broken-git-'))
  await mkdir(join(broken, '.git'))
  const { queue, tasks } = await setup({ workspace: broken })
  const [t] = await queue.enqueue('r1', [{ title: 'x', description: '', executor: 'codex', policy: 'sandbox' }])
  await waitFor(async () => (await tasks.getTask('r1', t.id))?.status === 'failed')
  const error = (await tasks.getTask('r1', t.id))!.result?.error ?? ''
  assert.match(error, /建 worktree 失败/)
  assert.doesNotMatch(error, /还没有任何提交/)
})

test('队列：worktree 建好后在准备阶段失败（MCP 起不来），重试会清掉残留重建，不卡在"分支已存在"', async () => {
  let mcpFail = true
  const { queue, tasks, workspace } = await setup({
    mcpServers: async () => {
      if (mcpFail) throw new Error('mcp 挂了')
      return []
    },
  })
  const [t] = await queue.enqueue('r1', [{ title: '写问候', description: '', executor: 'codex', policy: 'sandbox' }])
  await waitFor(async () => (await tasks.getTask('r1', t.id))?.status === 'failed')
  const failed = (await tasks.getTask('r1', t.id))!
  assert.match(failed.result?.error ?? '', /MCP 清单无法启动/)
  assert.equal(failed.worktreePath, undefined, '没开跑就不记 worktree')
  assert.equal(
    await stat(join(workspace!, '.roundtable', 'worktrees', t.id)).then(
      () => true,
      () => false,
    ),
    true,
    '残留的 worktree 还在磁盘上',
  )
  mcpFail = false
  await queue.retry(t.id)
  await waitFor(async () => ['needs_review', 'failed'].includes((await tasks.getTask('r1', t.id))?.status ?? ''))
  const done = (await tasks.getTask('r1', t.id))!
  assert.equal(done.status, 'needs_review', done.result?.error)
  assert.equal(await readFile(join(done.worktreePath!, 'hello.txt'), 'utf8'), '你好')
})

test('队列：原地任务在目录变成 git 后，准备阶段失败一次再追加指令，仍然不续接原地会话；普通目录的早期失败不改权限档', async () => {
  const plain = await mkdtemp(join(tmpdir(), 'rt-leave-fail-'))
  const resumes: Array<string | undefined> = []
  const base = fakeAdapter()
  const adapter: ExecutorAdapter = {
    ...base,
    buildCommand: (input, entry) => {
      resumes.push(input.resume?.agentSessionId)
      return base.buildCommand(input, entry)
    },
  }
  let mcpFail = true
  const { queue, tasks } = await setup({
    workspace: plain,
    adapter,
    mcpServers: async () => {
      if (mcpFail) throw new Error('mcp 挂了')
      return []
    },
  })
  const [t] = await queue.enqueue('r1', [{ title: '写问候', description: '', executor: 'codex', policy: 'full' }])
  await waitFor(async () => (await tasks.getTask('r1', t.id))?.status === 'failed')
  assert.equal((await tasks.getTask('r1', t.id))!.policy, 'full', '没开跑的失败不把权限档改成沙箱')
  assert.equal((await tasks.getTask('r1', t.id))!.inPlace, false)
  mcpFail = false
  await queue.retry(t.id)
  await waitFor(async () => (await tasks.getTask('r1', t.id))?.status === 'needs_review')
  assert.equal((await tasks.getTask('r1', t.id))!.inPlace, true)

  await gitInit(plain)
  mcpFail = true
  await queue.continueTask(t.id, '再写一遍')
  await waitFor(async () => (await tasks.getTask('r1', t.id))?.status === 'failed')
  assert.equal((await tasks.getTask('r1', t.id))!.inPlace, true, '没开跑就不改 inPlace，下次仍按"离开原地"处理')
  mcpFail = false
  await queue.continueTask(t.id, '再写一遍')
  await waitFor(async () => {
    const cur = await tasks.getTask('r1', t.id)
    return cur?.status === 'needs_review' && cur.inPlace === false
  })
  assert.equal(resumes.at(-1), undefined, '切到 worktree 的那次不续接原地会话')
})
