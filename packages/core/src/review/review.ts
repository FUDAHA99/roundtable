// 审阅（设计文档 7.6）：看 diff、合并、丢弃。全部基于 git.ts 的封装；任务状态由这里推进。
import { stat } from 'node:fs/promises'
import type {
  BatchMergeBlockedItem,
  BatchMergeOutcome,
  DiffFile,
  MergeOutcome,
  TaskDiff,
  TaskMergeCheck,
  TaskOverlap,
} from '../contracts.js'
import type { Room } from '../engine/types.js'
import type { TaskStore } from '../store/task-store.js'
import type { Task } from '../executor/types.js'
import * as git from './git.js'

export type { BatchMergeBlockedItem, BatchMergeOutcome, DiffFile, MergeOutcome, TaskDiff, TaskMergeCheck, TaskOverlap }

export type ReviewDeps = {
  tasks: TaskStore
  gitDeps?: git.GitDeps
  now?: () => Date
  log?: (line: string) => void
}

const PATCH_MAX_LINES = 20_000

export class ReviewError extends Error {
  constructor(
    readonly code:
      | 'not_reviewable'
      | 'no_workspace'
      | 'in_place'
      | 'workspace_dirty'
      | 'merge_conflict'
      | 'worktree_missing'
      | 'discard_snapshot_failed',
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message)
    this.name = 'ReviewError'
  }
}

function assertReviewable(task: Task): void {
  if (task.status !== 'needs_review' && task.status !== 'failed')
    throw new ReviewError('not_reviewable', `任务状态是 ${task.status}，只有待审阅或失败的任务能审阅`)
}

/** 任务的改动：先 stage 全部再看，和执行结束时的统计口径一致 */
export async function taskDiff(task: Task, deps: ReviewDeps): Promise<TaskDiff> {
  if (task.inPlace || !task.worktreePath) return { files: [], patch: '', stat: { files: 0, insertions: 0, deletions: 0 }, truncated: false }
  const stat = await git.stageAllAndStat(task.worktreePath, deps.gitDeps)
  const files = await git.stagedFiles(task.worktreePath, deps.gitDeps)
  const raw = await git.stagedPatch(task.worktreePath, deps.gitDeps)
  const lines = raw.split('\n')
  const truncated = lines.length > PATCH_MAX_LINES
  return { files, patch: truncated ? lines.slice(0, PATCH_MAX_LINES).join('\n') + '\n…（diff 太长，已截断）' : raw, stat, truncated }
}

/**
 * 合并：worktree 内 commit（带任务信息）→ 主目录 merge --no-ff → 清理 worktree 与分支 → 任务 merged。
 * 冲突时不动任务状态，抛 ReviewError('merge_conflict') 带冲突文件；主目录脏时抛 workspace_dirty。
 * 原地执行的任务没有分支可合并：改动本来就在工作区里，直接记 merged。
 */
export async function mergeTask(task: Task, room: Room, deps: ReviewDeps): Promise<MergeOutcome> {
  assertReviewable(task)
  const now = deps.now ?? (() => new Date())
  if (!room.workspace && task.executor === 'builtin') {
    const t = await deps.tasks.updateTask(task.roomId, task.id, (x) => ({
      ...x,
      status: 'merged',
      finishedAt: x.finishedAt ?? now().toISOString(),
    }))
    return { task: t, sha: '' }
  }
  if (!room.workspace) throw new ReviewError('no_workspace', '房间没有绑定工作区')
  if (task.inPlace || !task.branch || !task.worktreePath) {
    const t = await deps.tasks.updateTask(task.roomId, task.id, (x) => ({
      ...x,
      status: 'merged',
      finishedAt: x.finishedAt ?? now().toISOString(),
    }))
    return { task: t, sha: '' }
  }
  const workspace = room.workspace.path
  if (await git.hasUncommittedChanges(workspace, deps.gitDeps))
    throw new ReviewError('workspace_dirty', '主工作目录有未提交改动，先提交或暂存它们再合并')

  const message = [task.title, '', task.result?.summary?.trim() || '（agent 没有留下总结）', '', `Roundtable 任务 ${task.id}`].join('\n')
  // 先把 worktree 里的全部改动暂存（含用户审阅时的手工补改和新文件），再提交
  await git.stageAllAndStat(task.worktreePath, deps.gitDeps)
  const committed = await git.commitStaged(task.worktreePath, message, deps.gitDeps)
  // 没有任何改动可提交：分支等于主分支，合并等于空操作
  if (!committed) {
    await cleanup(workspace, task, deps)
    const t = await deps.tasks.updateTask(task.roomId, task.id, (x) => ({ ...x, status: 'merged', worktreePath: undefined }))
    return { task: t, sha: '' }
  }
  const merged = await git.mergeBranch(workspace, task.branch, `合并任务：${task.title}`, deps.gitDeps)
  if (!merged.merged)
    throw new ReviewError('merge_conflict', `合并有冲突（${merged.conflictFiles.length} 个文件），请在主目录手动处理后再试`, {
      files: merged.conflictFiles,
    })
  await cleanup(workspace, task, deps)
  const t = await deps.tasks.updateTask(task.roomId, task.id, (x) => ({
    ...x,
    status: 'merged',
    mergeSha: merged.sha,
    worktreePath: undefined,
  }))
  return { task: t, sha: merged.sha }
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return false
    throw err
  }
}

async function branchExists(workspace: string, branch: string, gitDeps?: git.GitDeps): Promise<boolean> {
  try {
    await git.runGit(workspace, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], gitDeps)
    return true
  } catch (err) {
    if (err instanceof git.GitError && err.exitCode === 1) return false
    throw err
  }
}

/** 丢弃：先在分支头打保留标签，再删 worktree 与分支。若工位或分支仍在但保存快照/打标签失败，立即报错阻止物理删除以防丢代码。 */
export async function discardTask(task: Task, room: Room, deps: ReviewDeps): Promise<Task> {
  assertReviewable(task)
  if (task.inPlace || !task.branch || !task.worktreePath || !room.workspace) {
    return deps.tasks.updateTask(task.roomId, task.id, (x) => ({ ...x, status: 'discarded' }))
  }
  const log = deps.log ?? ((line: string) => console.warn(`[roundtable] ${line}`))
  const workspace = room.workspace.path
  const hasWorktree = await pathExists(task.worktreePath)
  if (hasWorktree) {
    try {
      // 先把未提交改动固定到分支上，标签才指得到它们
      await git.stageAllAndStat(task.worktreePath, deps.gitDeps)
      await git.commitStaged(task.worktreePath, `丢弃前保存：${task.title}\n\nRoundtable 任务 ${task.id}`, deps.gitDeps)
    } catch (err) {
      const msg = (err as Error).message
      log(`任务 ${task.id} 丢弃前保存未提交改动失败，已保留 worktree：${msg}`)
      throw new ReviewError('discard_snapshot_failed', `丢弃前保存工位改动失败，为防丢失未删除分支与目录：${msg}`)
    }
  }

  let tag: string | undefined
  const hasBranch = hasWorktree || (await branchExists(workspace, task.branch, deps.gitDeps))
  if (hasBranch) {
    try {
      tag = await git.tagForDiscard(workspace, task.branch, task.id, (deps.now ?? (() => new Date()))(), deps.gitDeps)
    } catch (err) {
      const msg = (err as Error).message
      log(`任务 ${task.id} 丢弃前创建保留标签失败，已保留分支与目录：${msg}`)
      throw new ReviewError('discard_snapshot_failed', `丢弃前创建保留标签失败，为防丢失未删除分支与目录：${msg}`)
    }
  } else {
    log(`任务 ${task.id} 的 worktree 与分支均已不在磁盘，跳过保留标签并直接标记为已丢弃`)
  }

  await cleanup(workspace, task, deps)
  return deps.tasks.updateTask(task.roomId, task.id, (x) => ({ ...x, status: 'discarded', discardTag: tag, worktreePath: undefined }))
}

async function cleanup(workspace: string, task: Task, deps: ReviewDeps): Promise<void> {
  const log = deps.log ?? ((line: string) => console.warn(`[roundtable] ${line}`))
  if (task.worktreePath && (await pathExists(task.worktreePath))) {
    try {
      await git.worktreeRemove(workspace, task.worktreePath, deps.gitDeps)
    } catch (err) {
      const msg = (err as Error).message
      if (!/not a working tree|No such file|不存在/i.test(msg)) {
        log(`清理任务 ${task.id} worktree（${task.worktreePath}）失败：${msg}`)
      }
    }
  }
  if (task.branch && (await branchExists(workspace, task.branch, deps.gitDeps))) {
    try {
      await git.deleteBranch(workspace, task.branch, deps.gitDeps)
    } catch (err) {
      const msg = (err as Error).message
      if (!/not found|不存在/i.test(msg)) {
        log(`清理任务 ${task.id} 分支（${task.branch}）失败：${msg}`)
      }
    }
  }
}

/** 预检任务与当前主分支是否冲突，并找出同一工作区中其它待审阅 / 运行中任务改动重叠的文件 */
export async function checkTaskMerge(task: Task, room: Room, siblingTasks: Task[], deps: ReviewDeps): Promise<TaskMergeCheck> {
  assertReviewable(task)
  if (task.inPlace || !task.worktreePath || !room.workspace || !room.workspace.isGit) {
    return { inPlace: true, supported: false, clean: null, conflictFiles: [], dirtyWorkspace: false, overlaps: [] }
  }
  const preview = await git.previewWorktreeMerge(room.workspace.path, task.worktreePath, deps.gitDeps)
  const myFiles = new Set(preview.changedFiles.length > 0 ? preview.changedFiles : (task.result?.changedFiles ?? []))
  const overlaps: TaskOverlap[] = []
  if (myFiles.size > 0) {
    for (const other of siblingTasks) {
      if (other.id === task.id) continue
      if (other.status !== 'needs_review' && other.status !== 'running' && other.status !== 'needs_input') continue
      const theirFiles = (other.result?.changedFiles ?? []).filter((f) => myFiles.has(f))
      if (theirFiles.length > 0) {
        overlaps.push({ taskId: other.id, title: other.title, status: other.status, files: theirFiles })
      }
    }
  }
  return {
    inPlace: false,
    supported: preview.supported,
    clean: preview.clean,
    conflictFiles: preview.conflictFiles,
    dirtyWorkspace: preview.dirtyWorkspace,
    overlaps,
  }
}

/**
 * 按 dependsOn 有向无环图拓扑顺序排序任务（同层按 createdAt 升序；若存在意外残余环则按原序追加在末尾）。
 */
export function topologicalOrderTasks(tasks: Task[]): Task[] {
  const byId = new Map(tasks.map((t) => [t.id, t]))
  const inDegree = new Map<string, number>()
  const dependents = new Map<string, string[]>()

  for (const t of tasks) {
    inDegree.set(t.id, 0)
    dependents.set(t.id, [])
  }

  for (const t of tasks) {
    const seen = new Set<string>()
    for (const depId of t.dependsOn ?? []) {
      if (depId === t.id || seen.has(depId) || !byId.has(depId)) continue
      seen.add(depId)
      inDegree.set(t.id, (inDegree.get(t.id) ?? 0) + 1)
      dependents.get(depId)!.push(t.id)
    }
  }

  const ready = tasks.filter((t) => (inDegree.get(t.id) ?? 0) === 0).sort((a, b) => a.createdAt.localeCompare(b.createdAt))

  const ordered: Task[] = []
  while (ready.length > 0) {
    const cur = ready.shift()!
    ordered.push(cur)
    for (const childId of dependents.get(cur.id) ?? []) {
      const nextDeg = (inDegree.get(childId) ?? 1) - 1
      inDegree.set(childId, nextDeg)
      if (nextDeg === 0) {
        const child = byId.get(childId)!
        ready.push(child)
        ready.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      }
    }
  }

  if (ordered.length < tasks.length) {
    const placed = new Set(ordered.map((t) => t.id))
    for (const t of tasks) {
      if (!placed.has(t.id)) ordered.push(t)
    }
  }
  return ordered
}

/**
 * 按依赖拓扑顺序一键批量合并房间内待审阅任务（v1.2 包 3）：
 * - 前置任务尚未完成或未被纳入本次合并的后置任务会被安全跳过并汇报；
 * - 遇到合并冲突或主工作区有未提交改动时立即停止后续任务，保留已干净合入的前序提交。
 */
export async function batchMergeTasks(
  room: Room,
  allRoomTasks: Task[],
  deps: ReviewDeps & {
    taskIds?: string[]
    isRunning?: (taskId: string) => boolean
    onTaskMerged?: (outcome: MergeOutcome) => void
  },
): Promise<BatchMergeOutcome> {
  const byId = new Map(allRoomTasks.map((t) => [t.id, t]))
  const filterSet = deps.taskIds && deps.taskIds.length > 0 ? new Set(deps.taskIds) : null
  const candidates = allRoomTasks.filter(
    (t) => t.status === 'needs_review' && (!filterSet || filterSet.has(t.id)) && !deps.isRunning?.(t.id),
  )

  const orderedCandidates = topologicalOrderTasks(candidates)
  const satisfiedIds = new Set(allRoomTasks.filter((t) => t.status === 'merged' || t.status === 'done').map((t) => t.id))

  const merged: MergeOutcome[] = []
  const skippedBlocked: BatchMergeBlockedItem[] = []

  for (const task of orderedCandidates) {
    const unsatisfiedDep = (task.dependsOn ?? [])
      .map((depId) => byId.get(depId))
      .find((dep) => dep !== undefined && !satisfiedIds.has(dep.id))

    if (unsatisfiedDep) {
      skippedBlocked.push({
        taskId: task.id,
        title: task.title,
        reason: `前置任务「${unsatisfiedDep.title}」尚未合并（当前状态：${unsatisfiedDep.status}）`,
      })
      continue
    }

    try {
      const latest = (await deps.tasks.getTask(room.id, task.id)) ?? task
      const outcome = await mergeTask(latest, room, deps)
      satisfiedIds.add(task.id)
      merged.push(outcome)
      deps.onTaskMerged?.(outcome)
    } catch (e) {
      if (e instanceof ReviewError) {
        return {
          merged,
          skippedBlocked,
          stoppedOnError: {
            taskId: task.id,
            title: task.title,
            code: e.code,
            message: e.message,
            ...(Array.isArray(e.details.files) ? { conflictFiles: e.details.files as string[] } : {}),
          },
        }
      }
      return {
        merged,
        skippedBlocked,
        stoppedOnError: {
          taskId: task.id,
          title: task.title,
          code: 'review_failed',
          message: (e as Error).message,
        },
      }
    }
  }

  return { merged, skippedBlocked }
}
