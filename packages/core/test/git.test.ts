import { after, before, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { ChildProcess, type spawn } from 'node:child_process'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import {
  GitError,
  branchNameFor,
  commitStaged,
  currentBranch,
  deleteBranch,
  ensureExclude,
  gitInit,
  hasHead,
  hasUncommittedChanges,
  initEmptyWorkspace,
  isGitRepo,
  listWorktrees,
  mergeBranch,
  runGit,
  WorkspaceInitError,
  stageAllAndStat,
  stagedFiles,
  stagedPatch,
  tagForDiscard,
  worktreeAdd,
  worktreeRemove,
} from '../src/review/git.js'

let configDir: string
const savedEnv = new Map<string, string | undefined>()

before(async () => {
  configDir = await mkdtemp(join(tmpdir(), 'roundtable-git-config-'))
  const configPath = join(configDir, 'gitconfig')
  await writeFile(
    configPath,
    [
      '[user]',
      '  name = Roundtable Test',
      '  email = roundtable-test@example.invalid',
      '[commit]',
      '  gpgSign = false',
      '[tag]',
      '  gpgSign = false',
      '[core]',
      '  autocrlf = false',
      `  hooksPath = "${configDir.replaceAll('\\', '/')}/hooks"`,
      '[init]',
      '  defaultBranch = main',
    ].join('\n'),
  )
  for (const [key, value] of Object.entries({ GIT_CONFIG_GLOBAL: configPath, GIT_CONFIG_NOSYSTEM: '1' })) {
    savedEnv.set(key, process.env[key])
    process.env[key] = value
  }
})

after(async () => {
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  await rm(configDir, { recursive: true, force: true, maxRetries: 3 })
})

async function temporaryDir(t: TestContext, prefix = 'roundtable-git-'): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  t.after(async () => {
    const childPath = relative(resolve(tmpdir()), resolve(dir))
    assert.ok(childPath && !childPath.startsWith('..') && !isAbsolute(childPath), '只清理本测试创建的临时目录')
    await rm(dir, { recursive: true, force: true, maxRetries: 3 })
  })
  return dir
}

async function configureRepo(dir: string): Promise<void> {
  await runGit(dir, ['init'])
  await runGit(dir, ['config', 'user.name', 'Roundtable Test'])
  await runGit(dir, ['config', 'user.email', 'roundtable-test@example.invalid'])
  await runGit(dir, ['config', 'core.autocrlf', 'false'])
  await runGit(dir, ['config', 'commit.gpgSign', 'false'])
  await runGit(dir, ['config', 'tag.gpgSign', 'false'])
}

async function repository(t: TestContext, prefix?: string): Promise<string> {
  const dir = await temporaryDir(t, prefix)
  await configureRepo(dir)
  await writeFile(join(dir, 'x.txt'), '原始内容\n保留内容\n')
  await writeFile(join(dir, 'delete.txt'), '等待删除的文件\n')
  await runGit(dir, ['add', '-A'])
  await runGit(dir, ['commit', '-m', '测试初始提交'])
  return dir
}

test('runGit 返回修剪后的 UTF-8 输出，失败包含命令、目录、退出码及错误详情', async (t) => {
  const dir = await repository(t)
  assert.equal(await runGit(dir, ['log', '-1', '--format=%s']), '测试初始提交')
  const args = ['rev-parse', '--verify', 'refs/heads/不存在的分支']
  await assert.rejects(runGit(dir, args), (error: unknown) => {
    assert.ok(error instanceof GitError)
    assert.deepEqual(error.args, args)
    assert.equal(error.cwd, dir)
    assert.ok(error.exitCode !== null && error.exitCode !== 0)
    assert.ok(error.stderr.length > 0)
    assert.match(error.message, /git rev-parse .*失败（退出码 \d+）/)
    return true
  })
})

test('isGitRepo 区分仓库、普通目录和不存在的目录', async (t) => {
  const dir = await repository(t)
  const ordinary = await temporaryDir(t)
  assert.equal(await isGitRepo(dir), true)
  assert.equal(await isGitRepo(ordinary), false)
  assert.equal(await isGitRepo(join(ordinary, '不存在')), false)
})

test('gitInit 初始化空目录并只创建一次初始提交', async (t) => {
  const dir = await temporaryDir(t)
  await gitInit(dir)
  assert.equal(await isGitRepo(dir), true)
  assert.equal(await runGit(dir, ['rev-list', '--count', 'HEAD']), '1')
  assert.equal(await runGit(dir, ['log', '-1', '--format=%s']), '初始化仓库（Roundtable）')
  const head = await runGit(dir, ['rev-parse', 'HEAD'])
  await gitInit(dir)
  assert.equal(await runGit(dir, ['rev-parse', 'HEAD']), head)
  assert.equal(await runGit(dir, ['rev-list', '--count', 'HEAD']), '1')
})

test('gitInit 为尚无提交的已有仓库补初始提交，已有历史保持不变', async (t) => {
  const empty = await temporaryDir(t)
  await configureRepo(empty)
  await gitInit(empty)
  assert.equal(await runGit(empty, ['rev-list', '--count', 'HEAD']), '1')
  const populated = await repository(t)
  const head = await runGit(populated, ['rev-parse', 'HEAD'])
  await gitInit(populated)
  assert.equal(await runGit(populated, ['rev-parse', 'HEAD']), head)
})

test('currentBranch 返回实际分支；hasUncommittedChanges 包含修改和未跟踪文件', async (t) => {
  const dir = await repository(t)
  assert.equal(await currentBranch(dir), 'main')
  assert.equal(await hasUncommittedChanges(dir), false)
  await writeFile(join(dir, 'x.txt'), '修改内容\n')
  assert.equal(await hasUncommittedChanges(dir), true)
  await runGit(dir, ['restore', 'x.txt'])
  assert.equal(await hasUncommittedChanges(dir), false)
  await writeFile(join(dir, '未跟踪.txt'), '尚未暂存\n')
  assert.equal(await hasUncommittedChanges(dir), true)
})

test('branchNameFor 折叠空白与非法字符，保留中文，slug 最长 40 且首尾无连字符', () => {
  assert.equal(
    branchNameFor('01a0f11b-e6bb-793d', '实现米粒畅付回调幂等 与 金额校验!!'),
    'roundtable/01a0f11b-实现米粒畅付回调幂等-与-金额校验',
  )
  assert.equal(branchNameFor('abcdefgh-long-id', ' --  A/B___中文\t\n  123!! '), 'roundtable/abcdefgh-A-B-中文-123')
  assert.equal(branchNameFor('abcdefgh', '中'.repeat(60)), `roundtable/abcdefgh-${'中'.repeat(40)}`)
  assert.equal(branchNameFor('abcdefgh', `${'a'.repeat(39)} b`), `roundtable/abcdefgh-${'a'.repeat(39)}`)
})

test('ensureExclude 保留已有内容、补换行且幂等，不修改 .gitignore', async (t) => {
  const dir = await repository(t)
  const exclude = join(dir, '.git', 'info', 'exclude')
  await writeFile(exclude, '# 已有规则\n保留目录/')
  await writeFile(join(dir, '.gitignore'), '用户自己的规则\n')
  await ensureExclude(dir)
  await ensureExclude(dir)
  const text = await readFile(exclude, 'utf8')
  assert.ok(text.startsWith('# 已有规则\n保留目录/\n'))
  assert.equal(text.split(/\r?\n/).filter((line) => line === '.roundtable/').length, 1)
  assert.equal(await readFile(join(dir, '.gitignore'), 'utf8'), '用户自己的规则\n')
})

test('worktreeAdd 创建独立分支、被 listWorktrees 列出，重复任务抛 GitError', async (t) => {
  const dir = await repository(t)
  const mainHead = await runGit(dir, ['rev-parse', 'HEAD'])
  const taskId = '01a0f11b-e6bb-793d'
  const worktree = await worktreeAdd(dir, taskId, '实现 中文 功能')
  assert.equal(resolve(worktree.path), join(dir, '.roundtable', 'worktrees', taskId))
  assert.equal(worktree.branch, 'roundtable/01a0f11b-实现-中文-功能')
  assert.equal(await currentBranch(worktree.path), worktree.branch)
  assert.deepEqual(await listWorktrees(dir), [{ path: dir, branch: 'main' }, worktree])
  assert.ok((await readFile(join(dir, '.git', 'info', 'exclude'), 'utf8')).split(/\r?\n/).includes('.roundtable/'))
  assert.equal(await hasUncommittedChanges(dir), false)
  assert.equal(await runGit(dir, ['rev-parse', 'HEAD']), mainHead)
  await assert.rejects(worktreeAdd(dir, taskId, '实现 中文 功能'), GitError)
})

test('worktreeAdd 在主目录脏时仍从 HEAD 创建，不带入主目录改动', async (t) => {
  const dir = await repository(t)
  await writeFile(join(dir, 'x.txt'), '主目录独有的未提交内容\n')
  await writeFile(join(dir, '仅主目录.txt'), '未跟踪内容\n')
  const worktree = await worktreeAdd(dir, 'dirty-task', '脏工作区')
  assert.equal(await readFile(join(worktree.path, 'x.txt'), 'utf8'), '原始内容\n保留内容\n')
  await assert.rejects(access(join(worktree.path, '仅主目录.txt')), { code: 'ENOENT' })
  assert.equal(await hasUncommittedChanges(worktree.path), false)
  assert.equal(await readFile(join(dir, 'x.txt'), 'utf8'), '主目录独有的未提交内容\n')
})

test('ensureExclude 支持 .git 为文件的关联 worktree', async (t) => {
  const dir = await repository(t)
  const worktree = await worktreeAdd(dir, 'linked-task', '关联工作区')
  await ensureExclude(worktree.path)
  assert.equal(
    (await readFile(join(dir, '.git', 'info', 'exclude'), 'utf8')).split(/\r?\n/).filter((line) => line === '.roundtable/').length,
    1,
  )
  await mkdir(join(worktree.path, '.roundtable'))
  await writeFile(join(worktree.path, '.roundtable', 'local.txt'), '忽略此文件\n')
  assert.equal(await hasUncommittedChanges(worktree.path), false)
})

test('stageAllAndStat、stagedFiles、stagedPatch 包含增改删和中文文件；commitStaged 通过 stdin 保留多行信息', async (t) => {
  const dir = await repository(t)
  const worktree = await worktreeAdd(dir, 'staged-task', '暂存改动')
  assert.deepEqual(await stageAllAndStat(worktree.path), { files: 0, insertions: 0, deletions: 0 })
  assert.deepEqual(await stagedFiles(worktree.path), [])
  assert.equal(await stagedPatch(worktree.path), '')
  await writeFile(join(worktree.path, 'x.txt'), '修改后的内容\n保留内容\n新增一行\n')
  await writeFile(join(worktree.path, '新文件.md'), '中文新文件\n')
  await rm(join(worktree.path, 'delete.txt'))
  assert.deepEqual(await stageAllAndStat(worktree.path), { files: 3, insertions: 3, deletions: 2 })
  assert.deepEqual(await stagedFiles(worktree.path), [
    { status: 'D', path: 'delete.txt' },
    { status: 'M', path: 'x.txt' },
    { status: 'A', path: '新文件.md' },
  ])
  const patch = await stagedPatch(worktree.path)
  assert.ok(patch.includes('+++ b/新文件.md'))
  assert.ok(patch.includes('-原始内容'))
  assert.ok(patch.includes('+修改后的内容'))
  const message = '实现中文功能\n\n详细说明：金额校验与回调幂等。\n保留 "引号"、$() 与 `反引号`。'
  const sha = await commitStaged(worktree.path, message)
  assert.match(sha ?? '', /^[0-9a-f]{40,64}$/)
  assert.equal(await runGit(worktree.path, ['log', '-1', '--format=%B']), message)
  assert.equal(await runGit(worktree.path, ['rev-parse', 'HEAD']), sha)
  assert.equal(await commitStaged(worktree.path, '不应产生新提交'), null)
  assert.equal(await hasUncommittedChanges(worktree.path), false)
})

test('stagedFiles 将重命名状态归一为 R 并返回新路径', async (t) => {
  const dir = await repository(t)
  await runGit(dir, ['mv', 'x.txt', '重命名 文件.txt'])
  assert.deepEqual(await stagedFiles(dir), [{ status: 'R', path: '重命名 文件.txt' }])
})

test('二进制文件统计为一个文件、零行变更，patch 不输出二进制补丁', async (t) => {
  const dir = await repository(t)
  await writeFile(join(dir, 'binary.dat'), Buffer.from([0, 1, 2, 3, 255]))
  assert.deepEqual(await stageAllAndStat(dir), { files: 1, insertions: 0, deletions: 0 })
  const patch = await stagedPatch(dir)
  assert.ok(patch.includes('diff --git a/binary.dat b/binary.dat'))
  assert.ok(patch.includes('Binary files'))
  assert.ok(!patch.includes('GIT binary patch'))
})

test('mergeBranch 使用 --no-ff 合并，让主目录看到新文件并返回合并提交 SHA', async (t) => {
  const dir = await repository(t)
  const original = await runGit(dir, ['rev-parse', 'HEAD'])
  const worktree = await worktreeAdd(dir, 'merge-task', '正常合并')
  await writeFile(join(worktree.path, '合并后的新文件.md'), '合并成功\n')
  await stageAllAndStat(worktree.path)
  const taskCommit = await commitStaged(worktree.path, '任务提交')
  assert.equal(await runGit(dir, ['rev-parse', 'HEAD']), original)
  const result = await mergeBranch(dir, worktree.branch, '审阅通过\n\n合并任务结果')
  assert.ok(result.merged)
  assert.equal(result.sha, await runGit(dir, ['rev-parse', 'HEAD']))
  assert.notEqual(result.sha, taskCommit)
  assert.equal(await runGit(dir, ['show', '-s', '--format=%P', 'HEAD']), `${original} ${taskCommit}`)
  assert.equal(await readFile(join(dir, '合并后的新文件.md'), 'utf8'), '合并成功\n')
  assert.equal(await hasUncommittedChanges(dir), false)
})

test('mergeBranch 冲突时返回冲突文件，abort 后主目录恢复干净', async (t) => {
  const dir = await repository(t)
  const worktree = await worktreeAdd(dir, 'conflict-task', '冲突任务')
  await writeFile(join(worktree.path, 'x.txt'), '任务修改同一行\n保留内容\n')
  await stageAllAndStat(worktree.path)
  await commitStaged(worktree.path, '任务侧修改')
  await writeFile(join(dir, 'x.txt'), '主目录修改同一行\n保留内容\n')
  await stageAllAndStat(dir)
  const mainHead = await commitStaged(dir, '主目录侧修改')
  assert.deepEqual(await mergeBranch(dir, worktree.branch, '预期冲突'), { merged: false, conflictFiles: ['x.txt'] })
  assert.equal(await hasUncommittedChanges(dir), false)
  assert.equal(await runGit(dir, ['rev-parse', 'HEAD']), mainHead)
  assert.equal(await readFile(join(dir, 'x.txt'), 'utf8'), '主目录修改同一行\n保留内容\n')
  await assert.rejects(runGit(dir, ['rev-parse', '--verify', 'MERGE_HEAD']), GitError)
})

test('mergeBranch 拒绝含未跟踪文件的脏主目录，保留原改动并解释原因', async (t) => {
  const dir = await repository(t)
  const worktree = await worktreeAdd(dir, 'dirty-merge-task', '拒绝脏合并')
  await writeFile(join(dir, '本地草稿.md'), '不可丢失的草稿\n')
  const head = await runGit(dir, ['rev-parse', 'HEAD'])
  await assert.rejects(mergeBranch(dir, worktree.branch, '不允许合并'), (error: unknown) => {
    assert.ok(error instanceof GitError)
    assert.match(error.message, /未提交改动/)
    return true
  })
  assert.equal(await runGit(dir, ['rev-parse', 'HEAD']), head)
  assert.equal(await readFile(join(dir, '本地草稿.md'), 'utf8'), '不可丢失的草稿\n')
})

test('tagForDiscard 保留分支头，worktreeRemove 和 deleteBranch 清理且可重复调用', async (t) => {
  const dir = await repository(t)
  const worktree = await worktreeAdd(dir, 'discard-task-id', '丢弃任务')
  await writeFile(join(worktree.path, '待保留.txt'), '已提交的任务结果\n')
  await stageAllAndStat(worktree.path)
  const head = await commitStaged(worktree.path, '丢弃前保留')
  const tag = await tagForDiscard(dir, worktree.branch, 'discard-task-id', new Date('2026-09-30T12:34:56.789Z'))
  assert.ok(tag.startsWith('roundtable/discarded/discard--'))
  assert.ok(tag.length > 'roundtable/discarded/discard--'.length)
  assert.ok((await runGit(dir, ['tag'])).split('\n').includes(tag))
  assert.equal(await runGit(dir, ['rev-parse', `${tag}^{commit}`]), head)
  await worktreeRemove(dir, worktree.path)
  await assert.rejects(access(worktree.path), { code: 'ENOENT' })
  assert.deepEqual(await listWorktrees(dir), [{ path: dir, branch: 'main' }])
  assert.ok((await runGit(dir, ['branch', '--list', worktree.branch])).includes(worktree.branch))
  await deleteBranch(dir, worktree.branch)
  assert.equal(await runGit(dir, ['branch', '--list', worktree.branch]), '')
  assert.equal(await runGit(dir, ['rev-parse', `${tag}^{commit}`]), head)
  await worktreeRemove(dir, worktree.path)
  await deleteBranch(dir, worktree.branch)
})

test('中文路径下完整执行 add → 改 → commit → merge → remove', async (t) => {
  const dir = await repository(t, '圆桌-测试-')
  const worktree = await worktreeAdd(dir, '中文任务-0001', '中文功能 标题')
  await writeFile(join(worktree.path, '中文文件.md'), '中文路径完整闭环\n')
  assert.deepEqual(await stageAllAndStat(worktree.path), { files: 1, insertions: 1, deletions: 0 })
  assert.ok(await commitStaged(worktree.path, '中文提交\n\n中文说明'))
  assert.ok((await mergeBranch(dir, worktree.branch, '中文合并')).merged)
  assert.equal(await readFile(join(dir, '中文文件.md'), 'utf8'), '中文路径完整闭环\n')
  await worktreeRemove(dir, worktree.path)
  await deleteBranch(dir, worktree.branch)
  assert.equal((await listWorktrees(dir)).length, 1)
  assert.equal(await hasUncommittedChanges(dir), false)
})

test('runGit 在注入的进程永不结束时按超时拒绝并终止进程', async (t) => {
  const dir = await temporaryDir(t)
  const child = new ChildProcess()
  child.stdin = new PassThrough()
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  let killed = false
  child.kill = () => {
    killed = true
    return true
  }
  const neverSpawn = (() => child) as typeof spawn
  await assert.rejects(runGit(dir, ['status'], { spawn: neverSpawn, timeoutMs: 20 }), (error: unknown) => {
    assert.ok(error instanceof GitError)
    assert.match(error.message, /超时/)
    assert.equal(error.exitCode, null)
    return true
  })
  assert.equal(killed, true)
})

test('initEmptyWorkspace：空目录建仓库并做一次空提交，排除 .roundtable/，重复调用不加提交', async (t) => {
  const dir = await temporaryDir(t)
  await initEmptyWorkspace(dir)
  assert.equal(await runGit(dir, ['rev-list', '--count', 'HEAD']), '1')
  assert.equal(await runGit(dir, ['ls-tree', '-r', '--name-only', 'HEAD']), '')
  const wt = await worktreeAdd(dir, 'task-1', '初始化后能建 worktree')
  assert.ok(wt.path.includes('.roundtable'))
  assert.equal(await hasUncommittedChanges(dir), false)
  await initEmptyWorkspace(dir)
  assert.equal(await runGit(dir, ['rev-list', '--count', 'HEAD']), '1')
})

test('initEmptyWorkspace：目录里已有文件时拒绝且不留下 .git；已有提交的仓库什么都不做', async (t) => {
  const dir = await temporaryDir(t)
  await writeFile(join(dir, 'index.js'), 'x')
  await writeFile(join(dir, 'desktop.ini'), 'x')
  await assert.rejects(
    initEmptyWorkspace(dir),
    (e: unknown) =>
      e instanceof WorkspaceInitError && e.code === 'not_empty' && /index\.js/.test(e.message) && /desktop\.ini/.test(e.message),
  )
  await assert.rejects(access(join(dir, '.git')))
  const repo = await repository(t)
  const head = await runGit(repo, ['rev-parse', 'HEAD'])
  await initEmptyWorkspace(repo)
  assert.equal(await runGit(repo, ['rev-parse', 'HEAD']), head)
})

test('initEmptyWorkspace：在别的仓库里面的子目录拒绝并给出上层路径，不建嵌套仓库', async (t) => {
  const parent = await repository(t)
  const child = join(parent, 'a', 'b')
  await mkdir(child, { recursive: true })
  await assert.rejects(
    initEmptyWorkspace(child),
    (e: unknown) => e instanceof WorkspaceInitError && e.code === 'inside_repo' && resolve(e.message) === resolve(parent),
  )
  await assert.rejects(access(join(child, '.git')))
})

test('initEmptyWorkspace：已有 .git 但还没有提交的空目录补一次提交；hasHead 只把"没有提交"当 false，其它错误抛出', async (t) => {
  const dir = await temporaryDir(t)
  await runGit(dir, ['init', '-q'])
  assert.equal(await hasHead(dir), false)
  await initEmptyWorkspace(dir)
  assert.equal(await hasHead(dir), true)
  const broken = await temporaryDir(t)
  await mkdir(join(broken, '.git'))
  await assert.rejects(hasHead(broken), (e: unknown) => e instanceof GitError && e.exitCode !== 1)
})

test('initEmptyWorkspace：没配 git 身份时初始提交用占位身份，但不写进仓库配置；提交失败时撤掉新建的 .git', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'rt-init-noid-'))
  const bare = join(dir, 'gitconfig')
  await writeFile(bare, '[commit]\n  gpgSign = false\n[init]\n  defaultBranch = main\n')
  const saved = process.env.GIT_CONFIG_GLOBAL
  process.env.GIT_CONFIG_GLOBAL = bare
  t.after(async () => {
    process.env.GIT_CONFIG_GLOBAL = saved
    await rm(dir, { recursive: true, force: true, maxRetries: 3 })
  })
  const ws = join(dir, 'ws')
  await mkdir(ws)
  await initEmptyWorkspace(ws)
  assert.equal(await runGit(ws, ['log', '-1', '--format=%an <%ae>']), 'Roundtable <roundtable@localhost>')
  await assert.rejects(runGit(ws, ['config', '--local', 'user.email']), '占位身份不写进仓库配置')

  const hooks = join(dir, 'hooks')
  await mkdir(hooks)
  await writeFile(join(hooks, 'pre-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  await writeFile(
    bare,
    `[commit]\n  gpgSign = false\n[init]\n  defaultBranch = main\n[core]\n  hooksPath = "${hooks.replaceAll('\\', '/')}"\n`,
  )
  const failing = join(dir, 'failing')
  await mkdir(failing)
  await assert.rejects(initEmptyWorkspace(failing))
  await assert.rejects(access(join(failing, '.git')), '提交失败时撤掉本次新建的 .git')
})

test(
  'runGit：Windows 上 cwd 超过 260 字符时报错而不是让进程崩掉（stdout 管道的 ENOTCONN 有人接）',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const base = await temporaryDir(t)
    let deep = base
    while (deep.length < 300) deep = join(deep, 'a-very-long-directory-name-for-testing')
    await mkdir(deep, { recursive: true })
    await assert.rejects(runGit(deep, ['--version']), (e: unknown) => e instanceof GitError)
  },
)

test('initEmptyWorkspace：Windows 上路径超过 200 字符直接拒绝（path_too_long），不去碰 git', async () => {
  const long = join(tmpdir(), 'x'.repeat(220))
  await assert.rejects(
    initEmptyWorkspace(long, { platform: 'win32' }),
    (e: unknown) => e instanceof WorkspaceInitError && e.code === 'path_too_long',
  )
})
