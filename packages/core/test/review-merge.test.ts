import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn as nodeSpawn } from 'node:child_process'
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Room } from '../src/engine/types.js'
import type { Task } from '../src/executor/types.js'
import { runGit, worktreeAdd } from '../src/review/git.js'
import { discardTask, mergeTask, ReviewError, taskDiff } from '../src/review/review.js'
import { renderTaskDigest } from '../src/sync/task-digest.js'
import { DataDir } from '../src/store/data-dir.js'
import { TaskStore } from '../src/store/task-store.js'

const at = '2026-09-30T08:00:00.000Z'

async function repo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'rt-review-'))
  await runGit(dir, ['init', '-q'])
  await runGit(dir, ['config', 'user.email', 't@example.com'])
  await runGit(dir, ['config', 'user.name', 't'])
  await writeFile(join(dir, 'a.txt'), '第一行\n')
  await runGit(dir, ['add', '-A'])
  await runGit(dir, ['commit', '-q', '-m', 'init'])
  return dir
}

async function setup() {
  const workspace = await repo()
  const data = new DataDir(await mkdtemp(join(tmpdir(), 'rt-review-data-')), { warn: () => {} })
  await data.init()
  const tasks = new TaskStore(data, { warn: () => {} })
  const room: Room = {
    id: 'r1',
    title: '会',
    topic: '',
    personaIds: [],
    mode: 'round_robin',
    budget: { maxSteps: 24, maxStepsPerPersona: 6, rounds: 1, contextChars: 24_000 },
    status: 'ended',
    workspace: { path: workspace, isGit: true },
    createdAt: at,
    updatedAt: at,
  }
  await data.saveRoom(room)
  const wt = await worktreeAdd(workspace, 'task-0001', '加一行')
  const task: Task = {
    id: 'task-0001',
    roomId: 'r1',
    title: '加一行',
    description: '',
    executor: 'codex',
    policy: 'sandbox',
    status: 'needs_review',
    branch: wt.branch,
    worktreePath: wt.path,
    inPlace: false,
    runs: ['run1'],
    result: {
      summary: 'agent 说：加了一行',
      diffStat: { files: 1, insertions: 1, deletions: 0 },
      changedFiles: ['a.txt'],
      exitCode: 0,
      durationMs: 10,
    },
    createdAt: at,
    updatedAt: at,
  }
  await tasks.saveTask(task)
  return { workspace, data, tasks, room, task, wt }
}

test('taskDiff：列出文件、统计与 unified diff；原地执行的任务为空', async () => {
  const { tasks, task, wt } = await setup()
  await writeFile(join(wt.path, 'a.txt'), '第一行\n第二行\n')
  await writeFile(join(wt.path, '新文件.md'), '# 新\n')
  const d = await taskDiff(task, { tasks })
  assert.equal(d.stat.files, 2)
  assert.deepEqual(d.files.map((f) => f.path).sort(), ['a.txt', '新文件.md'])
  assert.match(d.patch, /\+第二行/)
  assert.match(d.patch, /新文件\.md/)
  assert.equal(d.truncated, false)
  const inPlace = await taskDiff({ ...task, inPlace: true }, { tasks })
  assert.deepEqual(inPlace, { files: [], patch: '', stat: { files: 0, insertions: 0, deletions: 0 }, truncated: false })
})

test('mergeTask：worktree 内提交、主目录 merge --no-ff、清理 worktree 与分支、任务 merged 带 sha；提交信息含标题与总结', async () => {
  const { workspace, tasks, room, task, wt } = await setup()
  await writeFile(join(wt.path, 'a.txt'), '第一行\n第二行\n')
  const out = await mergeTask(task, room, { tasks })
  assert.equal(out.task.status, 'merged')
  assert.equal(out.task.mergeSha, out.sha)
  assert.equal(out.task.worktreePath, undefined)
  // 主目录检出受 autocrlf 影响可能是 CRLF，比较前归一
  assert.equal((await readFile(join(workspace, 'a.txt'), 'utf8')).replace(/\r\n/g, '\n'), '第一行\n第二行\n')
  const log = await runGit(workspace, ['log', '--format=%s%n%b', '-3'])
  assert.match(log, /合并任务：加一行/)
  assert.match(log, /agent 说：加了一行/)
  assert.match(log, /Roundtable 任务 task-0001/)
  assert.equal(
    await stat(wt.path).then(
      () => true,
      () => false,
    ),
    false,
    'worktree 已删',
  )
  assert.equal(await runGit(workspace, ['branch', '--list', wt.branch]), '', '分支已删')
})

test('mergeTask：主目录脏 → workspace_dirty；冲突 → merge_conflict 且任务仍待审阅、主目录干净；状态不对 → not_reviewable', async () => {
  const { workspace, tasks, room, task, wt } = await setup()
  await writeFile(join(wt.path, 'a.txt'), 'worktree 改的\n')
  await writeFile(join(workspace, 'a.txt'), '主目录未提交\n')
  await assert.rejects(mergeTask(task, room, { tasks }), (e: unknown) => e instanceof ReviewError && e.code === 'workspace_dirty')
  // 主目录提交一个冲突版本
  await runGit(workspace, ['add', '-A'])
  await runGit(workspace, ['commit', '-q', '-m', '主目录改动'])
  await assert.rejects(
    mergeTask(task, room, { tasks }),
    (e: unknown) => e instanceof ReviewError && e.code === 'merge_conflict' && (e.details.files as string[]).includes('a.txt'),
  )
  assert.equal((await tasks.getTask('r1', task.id))?.status, 'needs_review')
  assert.equal(await runGit(workspace, ['status', '--porcelain']), '', '冲突已 abort')
  await assert.rejects(
    mergeTask({ ...task, status: 'merged' }, room, { tasks }),
    (e: unknown) => e instanceof ReviewError && e.code === 'not_reviewable',
  )
})

test('mergeTask：没有任何改动时清理并记 merged，sha 为空；原地执行直接 merged', async () => {
  const { tasks, room, task } = await setup()
  const out = await mergeTask(task, room, { tasks })
  assert.equal(out.task.status, 'merged')
  assert.equal(out.sha, '')
  const t2: Task = { ...task, id: 'task-0002', inPlace: true, branch: undefined, worktreePath: room.workspace!.path }
  await tasks.saveTask(t2)
  assert.equal((await mergeTask(t2, room, { tasks })).task.status, 'merged')
})

test('discardTask：打保留标签、删 worktree 与分支、任务 discarded；标签指向的提交含未提交的改动', async () => {
  const { workspace, tasks, room, task, wt } = await setup()
  await writeFile(join(wt.path, 'a.txt'), '丢弃前的改动\n')
  const t = await discardTask(task, room, { tasks, now: () => new Date(at) })
  assert.equal(t.status, 'discarded')
  assert.match(t.discardTag ?? '', /^roundtable\/discarded\/task-000/)
  const tags = await runGit(workspace, ['tag', '--list', 'roundtable/discarded/*'])
  assert.ok(tags.includes(t.discardTag!))
  assert.equal(await runGit(workspace, ['show', `${t.discardTag}:a.txt`]), '丢弃前的改动')
  assert.equal(
    await stat(wt.path).then(
      () => true,
      () => false,
    ),
    false,
  )
  assert.equal(await readFile(join(workspace, 'a.txt'), 'utf8'), '第一行\n', '主目录不变')
})

test('discardTask：若保存未提交快照失败则立即报错阻止强删 worktree；若 worktree 与分支已被外部删除则记录日志并正常标记 discarded', async () => {
  const { workspace, tasks, room, task, wt } = await setup()
  await writeFile(join(wt.path, 'a.txt'), '绝对不能丢的未提交代码\n')
  const logs: string[] = []

  // 1. 模拟保存快照阶段 git 报错（例如 index.lock 锁冲突）：必须抛 ReviewError('discard_snapshot_failed') 且绝不删掉 worktree
  await assert.rejects(
    discardTask(task, room, {
      tasks,
      now: () => new Date(at),
      log: (line) => logs.push(line),
      gitDeps: {
        spawn: ((bin: string, args: string[], opts: unknown) => {
          if (args.includes('add')) throw new Error('Unable to create index.lock: File exists')
          return nodeSpawn(bin, args, opts as Parameters<typeof nodeSpawn>[2])
        }) as typeof nodeSpawn,
      },
    }),
    (err: unknown) => err instanceof ReviewError && err.code === 'discard_snapshot_failed',
  )
  assert.equal(await readFile(join(wt.path, 'a.txt'), 'utf8'), '绝对不能丢的未提交代码\n', '快照失败时 worktree 内未提交代码完整保留')
  assert.equal((await tasks.getTask(room.id, task.id))?.status, 'needs_review', '任务状态保持未变')
  assert.ok(logs.some((l) => l.includes('已保留 worktree')))

  // 2. 若用户已在外部手动删掉了 worktree 与分支，discardTask 记日志并正常归档为 discarded
  await runGit(workspace, ['worktree', 'remove', '--force', '--', wt.path])
  await runGit(workspace, ['branch', '-D', '--', task.branch!])
  const logsAfter: string[] = []
  const discarded = await discardTask(task, room, { tasks, now: () => new Date(at), log: (line) => logsAfter.push(line) })
  assert.equal(discarded.status, 'discarded')
  assert.equal(discarded.discardTag, undefined)
  assert.ok(logsAfter.some((l) => l.includes('均已不在磁盘')))
})

test('renderTaskDigest：有变化的任务成段，无变化折叠，since 之后才算变化，人工任务不带执行者', () => {
  const base: Task = {
    id: 't',
    roomId: 'r',
    title: 'x',
    description: '',
    executor: 'codex',
    policy: 'sandbox',
    status: 'queued',
    inPlace: false,
    runs: [],
    createdAt: at,
    updatedAt: at,
  }
  const tasks: Task[] = [
    {
      ...base,
      id: '1',
      title: '实现幂等',
      status: 'merged',
      mergeSha: 'abcdef1234',
      updatedAt: '2026-09-30T09:00:00.000Z',
      result: {
        summary: '加了唯一约束',
        diffStat: { files: 2, insertions: 30, deletions: 4 },
        changedFiles: [],
        exitCode: 0,
        durationMs: 1,
      },
    },
    { ...base, id: '2', title: '写公告', executor: 'human', status: 'todo', updatedAt: '2026-09-30T07:00:00.000Z' },
    {
      ...base,
      id: '3',
      title: '补测试',
      status: 'failed',
      updatedAt: '2026-09-30T09:30:00.000Z',
      result: {
        summary: '',
        diffStat: { files: 0, insertions: 0, deletions: 0 },
        changedFiles: [],
        exitCode: 3,
        durationMs: 1,
        error: '退出码 3，没有产生改动',
      },
    },
  ]
  const md = renderTaskDigest(tasks, { now: new Date('2026-09-30T10:00:00Z'), roomTitle: '支付', since: '2026-09-30T08:30:00.000Z' })
  assert.match(md, /^## 「支付」任务进度/)
  assert.match(md, /### 实现幂等\n- 状态：已合并（codex）\n- 结果：加了唯一约束\n- 改动：2 个文件，\+30\/-4\n- 已合并到主分支（abcdef12）/)
  assert.match(md, /### 补测试\n- 状态：失败（codex）\n- 原因：退出码 3/)
  assert.match(md, /其余 1 个任务无变化：写公告（人工待办）/)
  const none = renderTaskDigest(tasks, { now: new Date('2026-09-30T10:00:00Z'), roomTitle: '支付', since: '2026-09-30T11:00:00.000Z' })
  assert.match(none, /3 个任务都没有变化/)
  assert.match(renderTaskDigest([], { now: new Date(), roomTitle: 'x' }), /还没有任务/)
})
