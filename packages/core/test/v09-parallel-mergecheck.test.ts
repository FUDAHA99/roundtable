import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ChildProcess, type spawn } from 'node:child_process'
import { mkdtemp, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import type { ExecutorAdapter } from '../src/executor/adapter.js'
import { TaskQueue } from '../src/executor/queue.js'
import type { RunEventDraft } from '../src/executor/types.js'
import { gitInit, previewWorktreeMerge, runGit } from '../src/review/git.js'
import { checkTaskMerge, mergeTask } from '../src/review/review.js'
import { DataDir } from '../src/store/data-dir.js'
import { TaskStore } from '../src/store/task-store.js'

const at = '2026-12-14T10:00:00.000Z'

function makeAdapter(buildScript: (title: string) => string): ExecutorAdapter {
  return {
    id: 'codex',
    buildCommand: (input, entry) => ({
      bin: entry.bin,
      args: ['-e', buildScript(input.task.title)],
      stdin: input.prompt,
    }),
    parseLine: (line): RunEventDraft[] => {
      try {
        const j = JSON.parse(line) as { type?: string; text?: string }
        return [{ type: j.type === 'text' ? 'text' : 'raw', text: j.text ?? line }]
      } catch {
        return [{ type: 'raw', text: line }]
      }
    },
    finalize: async ({ events }) => ({
      summary: events.filter((e) => e.type === 'text').at(-1)?.text ?? 'ok',
    }),
  }
}

async function waitUntil(fn: () => Promise<boolean>, timeoutMs = 15_000): Promise<void> {
  const t0 = Date.now()
  while (!(await fn())) {
    if (Date.now() - t0 > timeoutMs) throw new Error('等待条件超时')
    await new Promise((r) => setTimeout(r, 25))
  }
}

test('并行工位：maxParallel=2 时，3 个 Git Worktree 任务前 2 个真正同时 running，第 3 个排队接力', async () => {
  const data = new DataDir(await mkdtemp(join(tmpdir(), 'rt-par-data-')), { warn: () => {} })
  await data.init()
  const tasks = new TaskStore(data, { warn: () => {} })
  const ws = await mkdtemp(join(tmpdir(), 'rt-par-ws-'))
  await gitInit(ws)
  await runGit(ws, ['config', 'user.email', 't@example.com'])
  await runGit(ws, ['config', 'user.name', 'tester'])
  await writeFile(join(ws, 'README.md'), '# init\n', 'utf8')
  await runGit(ws, ['add', '-A'])
  await runGit(ws, ['commit', '-q', '-m', 'seed'])

  const coordDir = await mkdtemp(join(tmpdir(), 'rt-par-coord-'))
  const gateFile = join(coordDir, 'release.flag')

  await data.saveRoom({
    id: 'r1',
    title: '并行测试房',
    topic: '',
    personaIds: [],
    mode: 'round_robin',
    budget: { maxSteps: 10, maxStepsPerPersona: 3, rounds: 1, contextChars: 12_000 },
    status: 'ended',
    workspace: { path: ws, isGit: true },
    createdAt: at,
    updatedAt: at,
  })

  // 任务启动后写一个 started-<title> 标记，然后等 release.flag 出现再写工作区文件退出
  const adapter = makeAdapter(
    (title) => `
    const fs = require('fs');
    const path = require('path');
    fs.writeFileSync(${JSON.stringify(coordDir)} + '/' + ${JSON.stringify(title)} + '.started', '1');
    const timer = setInterval(() => {
      if (fs.existsSync(${JSON.stringify(gateFile)})) {
        clearInterval(timer);
        fs.writeFileSync(${JSON.stringify(title)} + '.txt', 'done-' + ${JSON.stringify(title)});
        console.log(JSON.stringify({ type: 'text', text: '完成 ' + ${JSON.stringify(title)} }));
        process.exit(0);
      }
    }, 20);
  `,
  )

  const queue = new TaskQueue({
    data,
    tasks,
    adapters: { codex: adapter },
    resolveEntry: async () => ({ bin: process.execPath, args: [] }),
    buildPrompt: ({ task }) => task.title,
    emit: () => {},
    maxParallel: 2,
  })

  try {
    const [t1, t2, t3] = await queue.enqueue('r1', [
      { title: 'taskA', description: '', executor: 'codex', policy: 'sandbox' },
      { title: 'taskB', description: '', executor: 'codex', policy: 'sandbox' },
      { title: 'taskC', description: '', executor: 'codex', policy: 'sandbox' },
    ])

    // 等前两个任务同时进入 running 且写出 started 文件
    await waitUntil(async () => {
      const a = await tasks.getTask('r1', t1!.id)
      const b = await tasks.getTask('r1', t2!.id)
      const aStarted = await stat(join(coordDir, 'taskA.started')).then(
        () => true,
        () => false,
      )
      const bStarted = await stat(join(coordDir, 'taskB.started')).then(
        () => true,
        () => false,
      )
      return a?.status === 'running' && b?.status === 'running' && aStarted && bStarted
    })

    // 此时第 3 个任务必须仍在 queued
    const cWhileBusy = await tasks.getTask('r1', t3!.id)
    assert.equal(cWhileBusy?.status, 'queued', '超过 maxParallel=2 的第 3 个任务应排队等待')

    // 放行信号，三个任务全部进入 needs_review
    await writeFile(gateFile, 'go', 'utf8')
    await waitUntil(async () => {
      const all = await tasks.listTasks('r1')
      return all.every((x) => x.status === 'needs_review')
    })
  } finally {
    await queue.shutdown()
  }
})

test('原地任务保持串行：非 Git 目录即使设置 maxParallel=3 也绝不同时运行两个任务', async () => {
  const data = new DataDir(await mkdtemp(join(tmpdir(), 'rt-serial-data-')), { warn: () => {} })
  await data.init()
  const tasks = new TaskStore(data, { warn: () => {} })
  const plainWs = await mkdtemp(join(tmpdir(), 'rt-serial-plain-'))
  const coordDir = await mkdtemp(join(tmpdir(), 'rt-serial-coord-'))
  const gate1 = join(coordDir, 'gate1')

  await data.saveRoom({
    id: 'r1',
    title: '非 Git 房',
    topic: '',
    personaIds: [],
    mode: 'round_robin',
    budget: { maxSteps: 10, maxStepsPerPersona: 3, rounds: 1, contextChars: 12_000 },
    status: 'ended',
    workspace: { path: plainWs, isGit: false },
    createdAt: at,
    updatedAt: at,
  })

  const adapter = makeAdapter(
    (title) => `
    const fs = require('fs');
    if (${JSON.stringify(title)} === 'first') {
      fs.writeFileSync(${JSON.stringify(join(coordDir, 'first.started'))}, '1');
      const timer = setInterval(() => {
        if (fs.existsSync(${JSON.stringify(gate1)})) {
          clearInterval(timer);
          console.log(JSON.stringify({ type: 'text', text: 'first done' }));
          process.exit(0);
        }
      }, 20);
    } else {
      fs.writeFileSync(${JSON.stringify(join(coordDir, 'second.started'))}, '1');
      console.log(JSON.stringify({ type: 'text', text: 'second done' }));
      process.exit(0);
    }
  `,
  )

  const queue = new TaskQueue({
    data,
    tasks,
    adapters: { codex: adapter },
    resolveEntry: async () => ({ bin: process.execPath, args: [] }),
    buildPrompt: ({ task }) => task.title,
    emit: () => {},
    maxParallel: 3,
  })

  try {
    const [t1, t2] = await queue.enqueue('r1', [
      { title: 'first', description: '', executor: 'codex', policy: 'sandbox' },
      { title: 'second', description: '', executor: 'codex', policy: 'sandbox' },
    ])

    await waitUntil(async () =>
      stat(join(coordDir, 'first.started')).then(
        () => true,
        () => false,
      ),
    )
    await new Promise((r) => setTimeout(r, 80))
    const secondStartedEarly = await stat(join(coordDir, 'second.started')).then(
      () => true,
      () => false,
    )
    assert.equal(secondStartedEarly, false, '非 Git 目录下第二个任务不得在第一个结束前启动')
    assert.equal((await tasks.getTask('r1', t2!.id))?.status, 'queued')

    await writeFile(gate1, 'go', 'utf8')
    await waitUntil(async () => {
      const a = await tasks.getTask('r1', t1!.id)
      const b = await tasks.getTask('r1', t2!.id)
      return a?.status === 'needs_review' && b?.status === 'needs_review'
    })
  } finally {
    await queue.shutdown()
  }
})

test('合并冲突预检与重叠检测：两并行任务改同一文件 → 先提示 overlaps 且 clean=true → 合并第一个后第二个预检变为 clean=false 并列出冲突文件', async () => {
  const data = new DataDir(await mkdtemp(join(tmpdir(), 'rt-mc-data-')), { warn: () => {} })
  await data.init()
  const tasks = new TaskStore(data, { warn: () => {} })
  const ws = await mkdtemp(join(tmpdir(), 'rt-mc-ws-'))
  await gitInit(ws)
  await runGit(ws, ['config', 'user.email', 't@example.com'])
  await runGit(ws, ['config', 'user.name', 'tester'])
  await writeFile(join(ws, 'shared.txt'), 'initial line\n', 'utf8')
  await runGit(ws, ['add', '-A'])
  await runGit(ws, ['commit', '-q', '-m', 'base'])

  const room = await data.saveRoom({
    id: 'r1',
    title: '冲突预检房',
    topic: '',
    personaIds: [],
    mode: 'round_robin',
    budget: { maxSteps: 10, maxStepsPerPersona: 3, rounds: 1, contextChars: 12_000 },
    status: 'ended',
    workspace: { path: ws, isGit: true },
    createdAt: at,
    updatedAt: at,
  })

  const adapter = makeAdapter(
    (title) => `
    require('fs').writeFileSync('shared.txt', 'modified by ' + ${JSON.stringify(title)} + '\\n');
    console.log(JSON.stringify({ type: 'text', text: 'edited shared.txt' }));
  `,
  )

  const queue = new TaskQueue({
    data,
    tasks,
    adapters: { codex: adapter },
    resolveEntry: async () => ({ bin: process.execPath, args: [] }),
    buildPrompt: ({ task }) => task.title,
    emit: () => {},
    maxParallel: 2,
  })

  try {
    const [t1, t2] = await queue.enqueue('r1', [
      { title: '工位甲', description: '', executor: 'codex', policy: 'sandbox' },
      { title: '工位乙', description: '', executor: 'codex', policy: 'sandbox' },
    ])
    await waitUntil(async () => {
      const all = await tasks.listTasks('r1')
      return all.every((x) => x.status === 'needs_review')
    })

    const ready1 = (await tasks.getTask('r1', t1!.id))!
    const ready2 = (await tasks.getTask('r1', t2!.id))!
    const siblingsBefore = await tasks.listTasks('r1')

    // 合并前：两个任务各自相对 base 都是可干净合并，且能相互识别 overlaps
    const checkBefore = await checkTaskMerge(ready2, room, siblingsBefore, { tasks })
    assert.equal(checkBefore.supported, true)
    assert.equal(checkBefore.clean, true)
    assert.deepEqual(checkBefore.conflictFiles, [])
    assert.equal(checkBefore.overlaps.length, 1)
    assert.equal(checkBefore.overlaps[0]?.taskId, ready1.id)
    assert.deepEqual(checkBefore.overlaps[0]?.files, ['shared.txt'])

    // 先合并工位甲进主分支
    await mergeTask(ready1, room, { tasks })

    // 再次预检工位乙：主分支已变，应在不触碰工作区的前提下预检出 shared.txt 冲突，且已合并的甲不再出现在活跃 overlaps 中
    const siblingsAfter = await tasks.listTasks('r1')
    const checkAfter = await checkTaskMerge(ready2, room, siblingsAfter, { tasks })
    assert.equal(checkAfter.supported, true)
    assert.equal(checkAfter.clean, false)
    assert.deepEqual(checkAfter.conflictFiles, ['shared.txt'])
    assert.equal(checkAfter.overlaps.length, 0)
    assert.equal(await runGit(ws, ['status', '--porcelain']), '', '预检绝不弄脏主工作目录')
  } finally {
    await queue.shutdown()
  }
})

test('旧版 Git 降级：merge-tree 不支持 --write-tree 时返回 supported=false 且不抛错', async () => {
  const ws = await mkdtemp(join(tmpdir(), 'rt-oldgit-'))
  await gitInit(ws)
  await writeFile(join(ws, 'a.txt'), '1\n', 'utf8')

  const realSpawn = (await import('node:child_process')).spawn
  const fakeOldGitSpawn = ((cmd: string, args: string[], opts: unknown) => {
    if (args.includes('merge-tree')) {
      const child = new ChildProcess()
      child.stdin = new PassThrough()
      child.stdout = new PassThrough()
      const err = new PassThrough()
      child.stderr = err
      setImmediate(() => {
        err.end('error: unknown option `write-tree`\n')
        child.emit('close', 129)
      })
      return child
    }
    return realSpawn(cmd, args, opts as Parameters<typeof realSpawn>[2])
  }) as typeof spawn

  const res = await previewWorktreeMerge(ws, ws, { spawn: fakeOldGitSpawn })
  assert.equal(res.supported, false)
  assert.equal(res.clean, null)
})
