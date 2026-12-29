import { spawn as nodeSpawn } from 'node:child_process'
import { appendFile, mkdir, readdir, readFile, rm, stat } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

export type GitDeps = {
  /** 默认 process.platform；测试里用来模拟 Windows 的路径长度限制 */
  platform?: NodeJS.Platform
  /** 测试注入；默认使用 node:child_process.spawn。 */
  spawn?: typeof nodeSpawn
  /** 每条 git 命令的超时，默认 60_000 毫秒。 */
  timeoutMs?: number
}

export class GitError extends Error {
  constructor(
    readonly args: string[],
    readonly cwd: string,
    readonly exitCode: number | null,
    readonly stderr: string,
    readonly stdout: string = '',
  ) {
    super(`git ${args.join(' ')} 失败（退出码 ${exitCode}）：${stderr.slice(0, 300)}`)
    this.name = 'GitError'
  }
}

/** 共用执行入口，提交信息通过 stdin 传入，不经 shell。 */
function executeGit(cwd: string, args: string[], deps: GitDeps = {}, input?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    let settled = false
    let timer: NodeJS.Timeout | undefined
    const finish = (code: number | null, reason?: string) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      const outText = Buffer.concat(stdout).toString('utf8')
      const errorText = Buffer.concat(stderr).toString('utf8')
      if (code === 0 && reason === undefined) resolve(outText)
      else reject(new GitError(args, cwd, code, reason ? `${reason}\n${errorText}`.trim() : errorText, outText))
    }

    try {
      const child = (deps.spawn ?? nodeSpawn)('git', ['-c', 'core.quotepath=false', ...args], {
        cwd,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        // shortstat 的统计字段固定为英文，文件名仍按 UTF-8 输出。
        env: { ...process.env, LC_ALL: 'C', LANG: 'C' },
      })
      child.stdout?.on('data', (chunk: Buffer | string) => stdout.push(Buffer.from(chunk)))
      child.stderr?.on('data', (chunk: Buffer | string) => stderr.push(Buffer.from(chunk)))
      // 管道自身的错误也要接住：Windows 上 cwd 过长时 spawn 拿不到 pid，stdout 管道会抛 ENOTCONN，没人监听就会让整个进程崩掉
      child.stdout?.on('error', (error) => finish(null, error.message))
      child.stderr?.on('error', (error) => finish(null, error.message))
      child.on('error', (error) => finish(null, error.message))
      child.on('close', (code) => finish(code))
      child.stdin?.on('error', (error) => finish(null, error.message))
      const timeoutMs = deps.timeoutMs ?? 60_000
      timer = setTimeout(() => {
        // 不依赖 kill 后是否收到 close，超时必须立即结算。
        finish(null, `命令超时（${timeoutMs}ms）`)
        try {
          child.kill('SIGKILL')
        } catch {
          // 保留超时错误。
        }
      }, timeoutMs)
      child.stdin?.end(input)
    } catch (error) {
      finish(null, error instanceof Error ? error.message : String(error))
    }
  })
}

/** 非零退出抛 GitError；完整收集字节后按 UTF-8 解码，避免截断中文。 */
export async function runGit(cwd: string, args: string[], deps?: GitDeps): Promise<string> {
  return (await executeGit(cwd, args, deps)).trim()
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return false
    throw error
  }
}

export async function isGitRepo(dir: string, deps?: GitDeps): Promise<boolean> {
  if (!(await pathExists(dir))) return false
  try {
    return (await runGit(dir, ['rev-parse', '--is-inside-work-tree'], deps)) === 'true'
  } catch (error) {
    if (error instanceof GitError && error.exitCode === 128) return false
    throw error
  }
}

export async function gitInit(dir: string, deps?: GitDeps): Promise<void> {
  await mkdir(dir, { recursive: true })
  if (!(await isGitRepo(dir, deps))) await runGit(dir, ['init'], deps)
  try {
    await runGit(dir, ['rev-parse', '--verify', '--quiet', 'HEAD'], deps)
  } catch (error) {
    if (!(error instanceof GitError) || error.exitCode !== 1) throw error
    await runGit(dir, [...(await fallbackIdentity(dir, deps)), 'commit', '--allow-empty', '-m', '初始化仓库（Roundtable）'], deps)
  }
}

export class WorkspaceInitError extends Error {
  constructor(
    readonly code: 'inside_repo' | 'not_empty' | 'path_too_long',
    message: string,
  ) {
    super(message)
    this.name = 'WorkspaceInitError'
  }
}

/**
 * 把房间工作区初始化成能跑任务的仓库：建仓库并做一次空的初始提交（worktree 需要 HEAD）。
 * 只处理空目录（或只有一个还没提交的 .git）：已有文件时提交什么由用户自己决定——换行转换、目录里套着的仓库、
 * 超大目录、目录链接都会让"自动提交全部文件"出错。在别的仓库里面时拒绝，不建嵌套仓库（按目录逐级找 .git，
 * 不依赖 git 能否读取上层仓库）。已经有提交的仓库直接返回。中途失败时撤掉本次新建的 .git。
 */
/** Windows 上 git 默认受 260 字符路径限制，任务 worktree 还要在后面加 .roundtable\\worktrees\\<任务 id>（约 60 字符） */
export const MAX_WORKSPACE_PATH_WIN32 = 200

export async function initEmptyWorkspace(dir: string, deps?: GitDeps): Promise<void> {
  const root = resolve(dir)
  if ((deps?.platform ?? process.platform) === 'win32' && root.length > MAX_WORKSPACE_PATH_WIN32)
    throw new WorkspaceInitError('path_too_long', String(root.length))
  const hadGit = await pathExists(resolve(root, '.git'))
  if (hadGit && (await hasHead(root, deps))) return
  for (let parent = dirname(root); parent !== root; parent = dirname(parent)) {
    if (await pathExists(resolve(parent, '.git'))) throw new WorkspaceInitError('inside_repo', parent)
    if (dirname(parent) === parent) break
  }
  const entries = (await readdir(root)).filter((name) => name !== '.git')
  if (entries.length > 0)
    throw new WorkspaceInitError('not_empty', entries.slice(0, 3).join('、') + (entries.length > 3 ? ` 等 ${entries.length} 项` : ''))
  try {
    if (!hadGit) await runGit(root, ['init'], deps)
    await ensureExclude(root)
    await runGit(root, [...(await fallbackIdentity(root, deps)), 'commit', '--allow-empty', '-m', '初始化仓库（Roundtable）'], deps)
  } catch (error) {
    if (!hadGit) {
      // Windows 上杀毒或索引程序可能短暂占着新建的文件，多试几次；还删不掉就明确告诉用户
      const leftover = await rm(resolve(root, '.git'), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).then(
        () => false,
        () => true,
      )
      if (leftover && error instanceof Error) error.message += `\n目录里留下了不完整的 .git（${resolve(root, '.git')}），请手动删除后重试`
    }
    throw error
  }
}

/** 只有 exit 1（还没有任何提交）算没有 HEAD；其它失败（git 不可用、目录不受信任、仓库损坏）原样抛出 */
export async function hasHead(dir: string, deps?: GitDeps): Promise<boolean> {
  try {
    await runGit(dir, ['rev-parse', '--verify', '--quiet', 'HEAD'], deps)
    return true
  } catch (error) {
    if (error instanceof GitError && error.exitCode === 1) return false
    throw error
  }
}

/** 没配过 git 身份时，这一次初始提交用本地占位身份（只作用于这条命令，不写进配置） */
async function fallbackIdentity(dir: string, deps?: GitDeps): Promise<string[]> {
  const has = (key: string) =>
    runGit(dir, ['config', '--get', key], deps).then(
      (value) => value !== '',
      () => false,
    )
  const args: string[] = []
  if (!(await has('user.name'))) args.push('-c', 'user.name=Roundtable')
  if (!(await has('user.email'))) args.push('-c', 'user.email=roundtable@localhost')
  return args
}

export function currentBranch(dir: string, deps?: GitDeps): Promise<string> {
  return runGit(dir, ['rev-parse', '--abbrev-ref', 'HEAD'], deps)
}

export async function hasUncommittedChanges(dir: string, deps?: GitDeps): Promise<boolean> {
  return (await runGit(dir, ['status', '--porcelain', '--untracked-files=all'], deps)) !== ''
}

/** 通过 git 定位公共 exclude 文件，也支持 .git 是文件的工作树。 */
export async function ensureExclude(dir: string): Promise<void> {
  const path = resolve(dir, await runGit(dir, ['rev-parse', '--git-path', 'info/exclude']))
  await mkdir(dirname(path), { recursive: true })
  let content = ''
  try {
    content = await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  if (content.split(/\r?\n/).includes('.roundtable/')) return
  await appendFile(path, `${content && !content.endsWith('\n') ? '\n' : ''}.roundtable/\n`, 'utf8')
}

export function branchNameFor(taskId: string, title: string): string {
  const normalized = title
    .replace(/[^\p{L}\p{N}-]+/gu, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
  const slug = [...normalized].slice(0, 40).join('').replace(/-+$/, '') || 'task'
  return `roundtable/${taskId.slice(0, 8)}-${slug}`
}

export type Worktree = { path: string; branch: string }

export async function worktreeAdd(workspace: string, taskId: string, title: string, deps?: GitDeps, baseRef = 'HEAD'): Promise<Worktree> {
  await ensureExclude(workspace)
  const path = resolve(workspace, '.roundtable', 'worktrees', taskId)
  const branch = branchNameFor(taskId, title)
  await runGit(workspace, ['worktree', 'add', '-b', branch, path, baseRef], deps)
  return { path, branch }
}

/**
 * 为尚未合入主分支的待审阅工位（worktree）创建无副作用的悬空快照提交对象（不移动任何分支引用，不触碰主工作区）。
 * 供后置依赖任务（dependsOn）直接以此快照作为起点检出新 worktree，实现前后置代码无缝接力。
 */
export async function snapshotWorktreeCommit(worktreePath: string, message: string, deps?: GitDeps): Promise<string> {
  await stageAllAndStat(worktreePath, deps)
  const files = await stagedFiles(worktreePath, deps)
  const parentSha = await runGit(worktreePath, ['rev-parse', 'HEAD'], deps)
  if (files.length === 0) return parentSha
  const treeSha = await runGit(worktreePath, ['write-tree'], deps)
  const identity = await fallbackIdentity(worktreePath, deps)
  return runGit(worktreePath, [...identity, 'commit-tree', treeSha, '-p', parentSha, '-m', message], deps)
}

/**
 * 将多个待审阅前置工位的快照合成为单一基点提交（若 git ≥ 2.38 支持 merge-tree --write-tree 无冲突合成则合并，否则退回最后一个快照）。
 */
export async function composePrerequisiteBaseCommit(workspace: string, worktreePaths: string[], deps?: GitDeps): Promise<string> {
  if (worktreePaths.length === 0) return 'HEAD'
  let accSha = await snapshotWorktreeCommit(worktreePaths[0]!, 'roundtable-prerequisite-snapshot-1', deps)
  const identity = await fallbackIdentity(workspace, deps)
  for (let i = 1; i < worktreePaths.length; i++) {
    const nextSha = await snapshotWorktreeCommit(worktreePaths[i]!, `roundtable-prerequisite-snapshot-${i + 1}`, deps)
    if (nextSha === accSha) continue
    try {
      const out = await runGit(workspace, ['merge-tree', '--write-tree', accSha, nextSha], deps)
      const mergedTree = out.split(/\r?\n/)[0]?.trim()
      if (mergedTree) {
        accSha = await runGit(
          workspace,
          [...identity, 'commit-tree', mergedTree, '-p', accSha, '-p', nextSha, '-m', 'roundtable-dag-join'],
          deps,
        )
      }
    } catch {
      // 若两个并行前置自身存在冲突或低版本 Git 不支持 merge-tree，回退采用后一个前置的快照
      accSha = nextSha
    }
  }
  return accSha
}

export async function worktreeRemove(workspace: string, worktreePath: string, deps?: GitDeps): Promise<void> {
  if (!(await pathExists(resolve(workspace, worktreePath)))) return
  await runGit(workspace, ['worktree', 'remove', '--', worktreePath], deps)
}

export async function deleteBranch(workspace: string, branch: string, deps?: GitDeps): Promise<void> {
  try {
    await runGit(workspace, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], deps)
  } catch (error) {
    if (error instanceof GitError && error.exitCode === 1) return
    throw error
  }
  await runGit(workspace, ['branch', '-D', '--', branch], deps)
}

export async function listWorktrees(workspace: string, deps?: GitDeps): Promise<Worktree[]> {
  const output = await runGit(workspace, ['worktree', 'list', '--porcelain', '-z'], deps)
  return output
    .split('\0\0')
    .filter(Boolean)
    .map((record) => {
      const fields = record.split('\0')
      const path = resolve(fields.find((field) => field.startsWith('worktree '))!.slice('worktree '.length))
      const branch = fields.find((field) => field.startsWith('branch '))?.slice('branch refs/heads/'.length) ?? ''
      return { path, branch }
    })
}

export type DiffStat = { files: number; insertions: number; deletions: number }

export async function stageAllAndStat(worktreePath: string, deps?: GitDeps): Promise<DiffStat> {
  await runGit(worktreePath, ['add', '-A'], deps)
  const output = await runGit(worktreePath, ['diff', '--cached', '--shortstat'], deps)
  return {
    files: Number(output.match(/(\d+) files? changed/)?.[1] ?? 0),
    insertions: Number(output.match(/(\d+) insertions?\(\+\)/)?.[1] ?? 0),
    deletions: Number(output.match(/(\d+) deletions?\(-\)/)?.[1] ?? 0),
  }
}

export async function stagedFiles(worktreePath: string, deps?: GitDeps): Promise<Array<{ status: string; path: string }>> {
  const output = await runGit(worktreePath, ['diff', '--cached', '--name-status', '-z'], deps)
  const fields = output.split('\0')
  const files: Array<{ status: string; path: string }> = []
  for (let i = 0; i < fields.length && fields[i];) {
    const status = fields[i++][0]
    // 重命名和复制有旧、新两条路径，向调用方返回目标路径。
    if (status === 'R' || status === 'C') i++
    files.push({ status, path: fields[i++] })
  }
  return files
}

export function stagedPatch(worktreePath: string, deps?: GitDeps): Promise<string> {
  return runGit(worktreePath, ['diff', '--cached'], deps)
}

export async function commitStaged(worktreePath: string, message: string, deps?: GitDeps): Promise<string | null> {
  if ((await stagedFiles(worktreePath, deps)).length === 0) return null
  await executeGit(worktreePath, [...(await fallbackIdentity(worktreePath, deps)), 'commit', '-F', '-'], deps, message)
  return runGit(worktreePath, ['rev-parse', 'HEAD'], deps)
}

export type MergeResult = { merged: true; sha: string } | { merged: false; conflictFiles: string[] }

export async function mergeBranch(workspace: string, branch: string, message: string, deps?: GitDeps): Promise<MergeResult> {
  const args = ['merge', '--no-ff', branch, '-m', message]
  if (await hasUncommittedChanges(workspace, deps)) {
    throw new GitError(args, workspace, null, '工作区存在未提交改动，请先提交或暂存到 stash')
  }
  const identity = await fallbackIdentity(workspace, deps)
  try {
    await runGit(workspace, [...identity, ...args], deps)
  } catch (error) {
    if (!(error instanceof GitError) || error.exitCode !== 1) throw error
    const output = await executeGit(workspace, ['diff', '--name-only', '--diff-filter=U', '-z'], deps)
    const conflictFiles = output.split('\0').filter(Boolean)
    if (conflictFiles.length === 0) throw error
    await runGit(workspace, ['merge', '--abort'], deps)
    return { merged: false, conflictFiles }
  }
  return { merged: true, sha: await runGit(workspace, ['rev-parse', 'HEAD'], deps) }
}

export async function tagForDiscard(
  workspace: string,
  branch: string,
  taskId: string,
  now: Date = new Date(),
  deps?: GitDeps,
): Promise<string> {
  const tag = `roundtable/discarded/${taskId.slice(0, 8)}-${now.getTime()}`
  await runGit(workspace, ['tag', tag, branch], deps)
  return tag
}

const DISCARDED_TAG_TS_RE = /^roundtable\/discarded\/.+-(\d{10,15})$/
const TAG_DELETE_CHUNK = 64

/**
 * 清理工作区里超过保留天数的丢弃快照标签（roundtable/discarded/<taskId>-<timestampMs>）。
 * 返回本次实际删除的标签名列表。
 */
export async function pruneDiscardedTags(workspace: string, keepDays: number, now: Date = new Date(), deps?: GitDeps): Promise<string[]> {
  if (!(await isGitRepo(workspace, deps))) return []
  const out = await runGit(workspace, ['tag', '-l', 'roundtable/discarded/*'], deps)
  if (!out) return []
  const nowMs = now.getTime()
  const maxAgeMs = Math.max(0, keepDays) * 86_400_000
  const expired: string[] = []
  for (const raw of out.split(/\r?\n/)) {
    const tag = raw.trim()
    const m = tag.match(DISCARDED_TAG_TS_RE)
    if (!m) continue
    const ts = Number(m[1])
    if (!Number.isFinite(ts)) continue
    const isExpired = keepDays <= 0 ? ts <= nowMs : nowMs - ts > maxAgeMs
    if (isExpired) expired.push(tag)
  }
  for (let i = 0; i < expired.length; i += TAG_DELETE_CHUNK) {
    const chunk = expired.slice(i, i + TAG_DELETE_CHUNK)
    await runGit(workspace, ['tag', '-d', '--', ...chunk], deps)
  }
  return expired
}

export type MergePreview = {
  /** git ≥ 2.38 支持 merge-tree --write-tree 无副作用三方预检 */
  supported: boolean
  /** true=可干净合并；false=存在冲突；null=不支持预检 */
  clean: boolean | null
  conflictFiles: string[]
  dirtyWorkspace: boolean
  changedFiles: string[]
}

/**
 * 在不触碰主工作区文件、也不移动任务分支引用的前提下，预检 worktree 当前改动能否干净合入主分支 HEAD。
 * 通过 write-tree + commit-tree 生成悬空预览提交对象，再用 git merge-tree --write-tree 做纯对象层三方合并检测。
 */
export async function previewWorktreeMerge(workspace: string, worktreePath: string, deps?: GitDeps): Promise<MergePreview> {
  const dirtyWorkspace = await hasUncommittedChanges(workspace, deps)
  await stageAllAndStat(worktreePath, deps)
  const files = (await stagedFiles(worktreePath, deps)).map((f) => f.path)
  if (files.length === 0) {
    return { supported: true, clean: true, conflictFiles: [], dirtyWorkspace, changedFiles: [] }
  }
  const treeSha = await runGit(worktreePath, ['write-tree'], deps)
  const identity = await fallbackIdentity(worktreePath, deps)
  const previewCommit = await runGit(
    worktreePath,
    [...identity, 'commit-tree', treeSha, '-p', 'HEAD', '-m', 'roundtable-merge-preview'],
    deps,
  )
  try {
    await runGit(workspace, ['merge-tree', '--write-tree', '--name-only', 'HEAD', previewCommit], deps)
    return { supported: true, clean: true, conflictFiles: [], dirtyWorkspace, changedFiles: files }
  } catch (error) {
    if (error instanceof GitError && error.exitCode === 1) {
      const lines = error.stdout.split(/\r?\n/)
      const conflicts: string[] = []
      // 第 0 行是顶层 tree OID，第 1 行起到首个空行前是所有冲突文件路径
      for (let i = 1; i < lines.length; i++) {
        const line = lines[i]!.trim()
        if (!line) break
        conflicts.push(line)
      }
      return {
        supported: true,
        clean: false,
        conflictFiles: [...new Set(conflicts)],
        dirtyWorkspace,
        changedFiles: files,
      }
    }
    return { supported: false, clean: null, conflictFiles: [], dirtyWorkspace, changedFiles: files }
  }
}
