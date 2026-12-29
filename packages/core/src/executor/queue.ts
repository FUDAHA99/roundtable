// 任务队列（设计文档 7.5）：每个房间串行执行；每个任务在工作区的 git worktree 里跑（非 git 工作区原地执行并强制沙箱档）；
// 进程事件逐条落盘并对外发出；结束后按退出码与改动判定 needs_review / failed；取消与超时杀进程树。
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ChildProcess, spawn as nodeSpawn } from 'node:child_process'
import * as git from '../review/git.js'
import { buildVerifyFixInstruction, runVerifyInDir } from '../review/verify.js'
import type { DataDir } from '../store/data-dir.js'
import type { TaskStore } from '../store/task-store.js'
import type { Room } from '../engine/types.js'
import type { KnowledgeRef } from '../knowledge/types.js'
import type { ExecutorAdapter, ExecutorEntry } from './adapter.js'
import type { StagedTaskAttachment } from './brief.js'
import { BUILTIN_WRITER_ID, type BuiltinDeliverableRunner } from './builtin-writer.js'
import { composeAnswerInstruction, detectHelpRequest } from './help.js'
import { extractSensitiveMcpValues, SECRET_REF_RE, type ResolvedMcpServer } from './mcp.js'
import { runAgentProcess } from './process.js'
import { createRedactor, redactEvent } from './redact.js'
import {
  TaskDraftSchema,
  type Run,
  type RunEvent,
  type Task,
  type TaskAiReview,
  type TaskDraft,
  type TaskResult,
  type TaskVerification,
} from './types.js'

export class FullPolicyDisabledError extends Error {
  readonly code = 'full_policy_disabled'
  constructor(message = '当前已禁用「全权限」执行档，请改选「沙箱权限」或在设置中开启允许全权限') {
    super(message)
    this.name = 'FullPolicyDisabledError'
  }
}

export type QueueEvent =
  | { type: 'task:status'; roomId: string; task: Task }
  | { type: 'task:event'; roomId: string; taskId: string; runId: string; event: RunEvent }

export type BuiltPrompt = string | { prompt: string; refs?: KnowledgeRef[] }

export type QueueDeps = {
  data: DataDir
  tasks: TaskStore
  /** 执行者 id → 适配器（注册表导出，见 registry/adaptersOf）；给函数则每次取最新（插件安装后即可用） */
  adapters: Record<string, ExecutorAdapter> | (() => Record<string, ExecutorAdapter>)
  /** 某执行者自己的卡死超时（插件声明的 timeoutMinutes）；不给用全局 */
  idleTimeoutFor?: (executorId: string) => number | undefined
  /** 找到 CLI 的可执行入口（detect + 设置里的路径覆盖）；找不到抛错，任务记 failed */
  resolveEntry: (id: string) => Promise<ExecutorEntry>
  /** 组装给 agent 的提示词（T21 的 brief.ts）；续跑时 instruction 是用户追加的话；可带知识库引用（记到任务上） */
  buildPrompt: (args: {
    task: Task
    room: Room
    instruction?: string
    attachments?: StagedTaskAttachment[]
    prerequisites?: Array<{ title: string; summary?: string; changedFiles?: string[]; inheritedInWorktree: boolean }>
  }) => Promise<BuiltPrompt> | BuiltPrompt
  emit: (e: QueueEvent) => void
  /** 公司密钥库（v0.2）：按名字取值；缺的名字不在返回里，任务会以明确错误失败 */
  resolveSecrets?: (names: string[]) => Promise<Record<string, string | undefined>>
  /** 公司启用的 MCP 服务器（密钥已解出）；抛错时任务失败并说明缺什么 */
  mcpServers?: () => Promise<ResolvedMcpServer[]>
  /** 多久没有任何输出判卡死，默认 30 分钟 */
  idleTimeoutMs?: number
  /** 每个房间最多同时运行几个 Git Worktree 工位（1..4，默认 1；非 Git 原地任务始终串行） */
  maxParallel?: number | (() => number)
  /** 是否允许入队与执行「全权限（full）」档任务；默认 true */
  allowFullPolicy?: () => Promise<boolean> | boolean
  /** 自动质检未通过时，最多自动将报错喂回原工位自愈修复几轮（0..3，默认 1；v1.2） */
  autoVerifyMaxRetries?: number | (() => number)
  /** 工位代码变更完成、进入待审阅前可选运行的圆桌岗位 AI Diff 交叉预审钩子（v1.2） */
  aiReviewTask?: (args: {
    task: Task
    room: Room
    cwd: string
    changedFiles: string[]
    verification?: TaskVerification
    signal: AbortSignal
  }) => Promise<TaskAiReview | undefined>
  /** 内置非研发岗位「文档/调研执行器」（executor === 'builtin'，无需外部 CLI 与本地代码工作区，v1.2） */
  builtinRunner?: BuiltinDeliverableRunner
  now?: () => Date
  newId?: () => string
  log?: (line: string) => void
  spawn?: typeof nodeSpawn
  killTree?: (child: ChildProcess) => Promise<void>
  gitDeps?: git.GitDeps
}

type Running = { abort: AbortController; roomId: string; done: Promise<void> }

export class TaskQueue {
  private readonly now: () => Date
  private readonly newId: () => string
  private readonly log: (line: string) => void
  private readonly idleTimeoutMs: number
  private readonly running = new Map<string, Running>()
  private readonly loops = new Map<string, Promise<void>>()
  private readonly activeByRoom = new Map<string, Set<Promise<void>>>()
  private readonly claimed = new Set<string>()
  private readonly inPlaceRunning = new Set<string>()
  private readonly workspaceLocks = new Map<string, Promise<void>>()
  private readonly repumpNeeded = new Set<string>()
  private lastEnqueueMs = 0
  private stopped = false

  constructor(private readonly deps: QueueDeps) {
    this.now = deps.now ?? (() => new Date())
    this.newId = deps.newId ?? (() => randomUUID())
    this.log = deps.log ?? (() => {})
    this.idleTimeoutMs = deps.idleTimeoutMs ?? 30 * 60_000
  }

  /** 行动项 → 任务。human 直接进待办；其余排队并触发该房间的执行循环 */
  async enqueue(roomId: string, drafts: TaskDraft[]): Promise<Task[]> {
    const room = await this.deps.data.getRoom(roomId)
    if (!room) throw new Error(`房间不存在：${roomId}`)
    const parsed = drafts.map((raw) => TaskDraftSchema.parse(raw))
    if (parsed.some((d) => d.policy === 'full') && !(await this.isFullPolicyAllowed())) {
      throw new FullPolicyDisabledError()
    }
    const existing = await this.deps.tasks.listTasks(roomId)
    const assignedIds = parsed.map(() => this.newId())
    // 支持将 dependsOn 里的行动项编号（如 "a1" / "1"）自动映射为同会话已有任务 ID 或同批新分配的 taskId
    const refToTaskId = new Map<string, string>()
    for (const t of existing) {
      refToTaskId.set(t.id, t.id)
      if (t.sourceItemId) {
        refToTaskId.set(`${t.sessionId ?? ''}::${t.sourceItemId.toLowerCase()}`, t.id)
        refToTaskId.set(t.sourceItemId.toLowerCase(), t.id)
      }
    }
    for (let idx = 0; idx < parsed.length; idx++) {
      const d = parsed[idx]!
      const tid = assignedIds[idx]!
      refToTaskId.set(tid, tid)
      if (d.sourceItemId) {
        refToTaskId.set(`${d.sessionId ?? ''}::${d.sourceItemId.toLowerCase()}`, tid)
        refToTaskId.set(d.sourceItemId.toLowerCase(), tid)
      }
    }

    // 增量去环：保证同房间任务依赖图严格无环（DAG）
    const graph = new Map<string, string[]>()
    for (const t of existing) {
      if (t.dependsOn?.length) graph.set(t.id, [...t.dependsOn])
    }
    const canReach = (start: string, target: string, visited = new Set<string>()): boolean => {
      if (start === target) return true
      if (visited.has(start)) return false
      visited.add(start)
      for (const nxt of graph.get(start) ?? []) {
        if (canReach(nxt, target, visited)) return true
      }
      return false
    }

    const out: Task[] = []
    const baseMs = Math.max(this.now().getTime(), this.lastEnqueueMs + 1)
    if (parsed.length > 0) this.lastEnqueueMs = baseMs + parsed.length - 1
    for (let idx = 0; idx < parsed.length; idx++) {
      const d = parsed[idx]!
      const id = assignedIds[idx]!
      const stamp = new Date(baseMs + idx).toISOString()
      const resolvedDeps: string[] = []
      for (const rawRef of d.dependsOn ?? []) {
        const clean = rawRef.trim().replace(/^#/, '')
        const lower = clean.toLowerCase()
        const normalizedItem = /^\d+$/.test(lower) ? `a${lower}` : lower
        const mapped =
          refToTaskId.get(clean) ?? refToTaskId.get(`${d.sessionId ?? ''}::${normalizedItem}`) ?? refToTaskId.get(normalizedItem)
        if (!mapped || mapped === id || resolvedDeps.includes(mapped)) continue
        if (!canReach(mapped, id)) {
          resolvedDeps.push(mapped)
          graph.set(id, [...resolvedDeps])
        }
      }
      const cleanTargets = d.targetFiles?.map((f) => f.trim().replace(/\\/g, '/')).filter(Boolean)
      const task: Task = {
        id,
        roomId,
        sessionId: d.sessionId,
        sourceItemId: d.sourceItemId,
        title: d.title,
        description: d.description,
        acceptance: d.acceptance,
        ownerPersonaId: d.ownerPersonaId,
        executor: d.executor,
        model: d.model,
        policy: d.policy,
        secrets: d.secrets,
        ...(resolvedDeps.length > 0 ? { dependsOn: resolvedDeps } : {}),
        ...(cleanTargets && cleanTargets.length > 0 ? { targetFiles: cleanTargets } : {}),
        status: d.executor === 'human' ? 'todo' : 'queued',
        inPlace: false,
        runs: [],
        createdAt: stamp,
        updatedAt: stamp,
      }
      out.push(await this.deps.tasks.saveTask(task))
      this.deps.emit({ type: 'task:status', roomId, task })
    }
    this.kick(roomId)
    return out
  }

  async cancel(taskId: string): Promise<Task> {
    const task = await this.mustTask(taskId)
    const run = this.running.get(taskId)
    if (run) {
      run.abort.abort()
      await run.done
      return (await this.deps.tasks.getTask(task.roomId, taskId))!
    }
    if (task.status !== 'queued') throw new Error(`任务状态是 ${task.status}，不能取消`)
    return this.setStatus(task.roomId, taskId, 'cancelled')
  }

  /** 失败 / 取消 / 待审阅 的任务重新排队跑一遍（同一 worktree） */
  async retry(taskId: string): Promise<Task> {
    const task = await this.mustTask(taskId)
    if (!['failed', 'cancelled'].includes(task.status)) throw new Error(`任务状态是 ${task.status}，只有失败或已取消的任务能重试`)
    const t = await this.setStatus(task.roomId, taskId, 'queued')
    this.kick(task.roomId)
    return t
  }

  /** 续跑：带追加指令，在同一 worktree、同一 agent 会话上再跑一次 */
  async continueTask(taskId: string, instruction: string): Promise<Task> {
    const task = await this.mustTask(taskId)
    if (task.status !== 'needs_review' && task.status !== 'failed')
      throw new Error(`任务状态是 ${task.status}，只有待审阅或失败的任务能继续`)
    if (!instruction.trim()) throw new Error('追加指令不能为空')
    const t = await this.deps.tasks.updateTask(task.roomId, taskId, (x) => ({ ...x, status: 'queued', result: undefined }))
    this.pendingInstruction.set(taskId, instruction.trim())
    this.deps.emit({ type: 'task:status', roomId: task.roomId, task: t })
    this.kick(task.roomId)
    return t
  }
  private readonly pendingInstruction = new Map<string, string>()

  /** 回答 agent 的求助：带着问题与回答续跑同一会话（v0.2 设计 8.1） */
  async answer(taskId: string, answer: string): Promise<Task> {
    const task = await this.mustTask(taskId)
    if (task.status !== 'needs_input') throw new Error(`任务状态是 ${task.status}，不在等待回答`)
    if (!answer.trim()) throw new Error('回答不能为空')
    const questions = task.result?.questions ?? ''
    const t = await this.deps.tasks.updateTask(task.roomId, taskId, (x) => ({ ...x, status: 'queued', result: undefined }))
    this.pendingInstruction.set(taskId, composeAnswerInstruction(questions, answer))
    this.deps.emit({ type: 'task:status', roomId: task.roomId, task: t })
    this.kick(task.roomId)
    return t
  }

  async markDone(taskId: string): Promise<Task> {
    const task = await this.mustTask(taskId)
    if (task.status !== 'todo') throw new Error(`任务状态是 ${task.status}，不是人工待办`)
    const done = await this.setStatus(task.roomId, taskId, 'done', { finishedAt: this.now().toISOString() })
    // 人工前置待办完成后，唤醒可能正等待它的后置编码任务
    this.kick(task.roomId)
    return done
  }

  isRunning(taskId: string): boolean {
    return this.running.has(taskId)
  }

  /** 进程启动时：上次没跑完的 running 任务记 failed；queued 的重新排队 */
  async recoverOnBoot(): Promise<void> {
    for (const room of await this.deps.data.listRooms()) {
      let hasQueued = false
      for (const t of await this.deps.tasks.listTasks(room.id)) {
        if (t.status === 'running') {
          await this.deps.tasks.updateTask(room.id, t.id, (x) => ({
            ...x,
            status: 'failed',
            finishedAt: this.now().toISOString(),
            result: { ...(x.result ?? emptyResult()), exitCode: null, durationMs: 0, error: '应用重启，运行中断' },
          }))
        } else if (t.status === 'queued') hasQueued = true
      }
      if (hasQueued) this.kick(room.id)
    }
  }

  /** 关闭前：取消所有运行中的任务并等它们落盘 */
  async shutdown(): Promise<void> {
    this.stopped = true
    const runs = [...this.running.values()]
    for (const r of runs) r.abort.abort()
    await Promise.all(runs.map((r) => r.done))
    await Promise.all([...this.loops.values()])
    const activeAll = [...this.activeByRoom.values()].flatMap((s) => [...s])
    await Promise.all(activeAll)
  }

  // ---------- 内部 ----------

  private async mustTask(taskId: string): Promise<Task> {
    const t = await this.deps.tasks.findTask(taskId)
    if (!t) throw new Error(`任务不存在：${taskId}`)
    return t
  }

  private async setStatus(roomId: string, taskId: string, status: Task['status'], patch: Partial<Task> = {}): Promise<Task> {
    const t = await this.deps.tasks.updateTask(roomId, taskId, (x) => ({ ...x, ...patch, status }))
    this.deps.emit({ type: 'task:status', roomId, task: t })
    return t
  }

  private maxParallelLimit(): number {
    const raw = typeof this.deps.maxParallel === 'function' ? this.deps.maxParallel() : this.deps.maxParallel
    if (typeof raw !== 'number' || !Number.isFinite(raw)) return 1
    return Math.max(1, Math.min(4, Math.floor(raw)))
  }

  private autoVerifyMaxRetriesLimit(): number {
    const raw = typeof this.deps.autoVerifyMaxRetries === 'function' ? this.deps.autoVerifyMaxRetries() : this.deps.autoVerifyMaxRetries
    if (typeof raw !== 'number' || !Number.isFinite(raw)) return 1
    return Math.max(0, Math.min(3, Math.floor(raw)))
  }

  private async isFullPolicyAllowed(): Promise<boolean> {
    if (!this.deps.allowFullPolicy) return true
    return Boolean(await this.deps.allowFullPolicy())
  }

  /** 同一 Git 主仓库的 worktree 增删串行执行，避免并发撞 .git/config.lock */
  private async withWorkspaceLock<T>(workspacePath: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.workspaceLocks.get(workspacePath) ?? Promise.resolve()
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const chain = prev.then(() => gate)
    this.workspaceLocks.set(workspacePath, chain)
    await prev
    try {
      return await fn()
    } finally {
      release()
      if (this.workspaceLocks.get(workspacePath) === chain) {
        this.workspaceLocks.delete(workspacePath)
      }
    }
  }

  private kick(roomId: string): void {
    if (this.stopped) return
    if (this.loops.has(roomId)) {
      this.repumpNeeded.add(roomId)
      return
    }
    const loop = this.pump(roomId).finally(() => {
      this.loops.delete(roomId)
      if (!this.stopped && this.repumpNeeded.delete(roomId)) {
        this.kick(roomId)
      }
    })
    this.loops.set(roomId, loop)
  }

  private async pump(roomId: string): Promise<void> {
    while (!this.stopped) {
      let active = this.activeByRoom.get(roomId)
      if (!active) {
        active = new Set()
        this.activeByRoom.set(roomId, active)
      }

      // 非 Git 工作区共享同一目录，必须严格串行（并发上限强制为 1）
      const room = await this.deps.data.getRoom(roomId)
      const isGit = room?.workspace ? await exists(join(room.workspace.path, '.git')) : false
      const effectiveLimit = !isGit || this.inPlaceRunning.has(roomId) ? 1 : this.maxParallelLimit()
      if (active.size >= effectiveLimit) return

      const list = await this.deps.tasks.listTasks(roomId)
      const byId = new Map(list.map((t) => [t.id, t]))
      const depsSatisfied = (t: Task): boolean => {
        if (!t.dependsOn || t.dependsOn.length === 0) return true
        return t.dependsOn.every((depId) => {
          const dep = byId.get(depId)
          // 前置任务若已被删除视为不阻塞；存在时须进入 needs_review / merged / done 才放行后置任务
          if (!dep) return true
          return dep.status === 'needs_review' || dep.status === 'merged' || dep.status === 'done'
        })
      }
      const next = list.find((t) => t.status === 'queued' && !this.claimed.has(t.id) && depsSatisfied(t))
      if (!next) return

      this.claimed.add(next.id)
      if (!isGit) this.inPlaceRunning.add(roomId)

      const job = (async () => {
        try {
          await this.runTask(next)
        } catch (e) {
          this.log(`任务 ${next.id} 运行器异常：${(e as Error).message}`)
          await this.setStatus(roomId, next.id, 'failed', {
            result: { ...emptyResult(), exitCode: null, durationMs: 0, error: (e as Error).message },
          }).catch((err: unknown) => this.log(`任务 ${next.id} 写入失败状态出错：${(err as Error).message}`))
        }
      })().finally(() => {
        this.claimed.delete(next.id)
        this.inPlaceRunning.delete(roomId)
        active!.delete(job)
        if (active!.size === 0) this.activeByRoom.delete(roomId)
        if (!this.stopped) this.kick(roomId)
      })
      active.add(job)
    }
  }

  /**
   * 上次在准备阶段（缺密钥、MCP 起不来、提示词出错等）失败时，worktree 和分支已经建了，但还没记到任务上——
   * 任务只在开跑时才写入 worktreePath。这样的残留从没被 agent 用过，删掉重建，免得重试一直撞上"分支已存在"。
   */
  private async deleteBranchIfPresent(workspace: string, branch: string): Promise<void> {
    try {
      await git.deleteBranch(workspace, branch, this.deps.gitDeps)
    } catch (err) {
      const msg = (err as Error).message ?? ''
      if (!/not found|不存在/i.test(msg)) {
        this.log(`清理旧任务分支 ${branch} 跳过：${msg}`)
      }
    }
  }

  private async clearUnusedWorktree(workspace: string, task0: Task): Promise<void> {
    const deps = this.deps.gitDeps
    const leftover = join(workspace, '.roundtable', 'worktrees', task0.id)
    if (leftover !== task0.worktreePath && (await exists(leftover))) {
      await git.runGit(workspace, ['worktree', 'remove', '--force', '--', leftover], deps).catch((err: unknown) => {
        this.log(`清理残留 worktree（${leftover}）失败：${(err as Error).message}`)
      })
    }
    // 目录已被删掉但 git 里还登记着的 worktree 也会挡住同路径重建
    await git.runGit(workspace, ['worktree', 'prune'], deps).catch((err: unknown) => {
      this.log(`执行 git worktree prune 失败：${(err as Error).message}`)
    })
    const branch = git.branchNameFor(task0.id, task0.title)
    if (branch !== task0.branch) await this.deleteBranchIfPresent(workspace, branch)
  }

  /** 把房间讨论中最近的截图附件复制到工位目录 .roundtable/attachments/（已被 git info/exclude 排除，不会污染提交） */
  private async stageAttachmentsToWorktree(roomId: string, cwd: string): Promise<StagedTaskAttachment[]> {
    try {
      const messages = await this.deps.data.readMessages(roomId)
      const collected: Array<{ id: string; name: string; mime: 'image/png' | 'image/jpeg' | 'image/webp' }> = []
      const seen = new Set<string>()
      for (let i = messages.length - 1; i >= 0 && collected.length < 8; i--) {
        for (const att of messages[i]!.attachments ?? []) {
          if (!seen.has(att.id) && collected.length < 8) {
            seen.add(att.id)
            collected.push(att)
          }
        }
      }
      if (collected.length === 0) return []
      collected.reverse()
      const targetDir = join(cwd, '.roundtable', 'attachments')
      await mkdir(targetDir, { recursive: true })
      const out: StagedTaskAttachment[] = []
      for (const att of collected) {
        const buf = await this.deps.data.readAttachment(roomId, att)
        if (!buf || buf.byteLength === 0) continue
        const safeBase =
          att.name.replace(/[^A-Za-z0-9._\u4e00-\u9fa5-]+/g, '_').slice(0, 80) || `img.${this.deps.data.attachmentExt(att.mime)}`
        const filename = `${att.id.slice(0, 12)}-${safeBase}`
        await writeFile(join(targetDir, filename), buf)
        out.push({ name: att.name, relativePath: `.roundtable/attachments/${filename}` })
      }
      return out
    } catch (e) {
      this.log(`复制讨论附图到工位失败，已跳过：${(e as Error).message}`)
      return []
    }
  }

  private async runTask(task0: Task): Promise<void> {
    const { data, tasks } = this.deps
    const roomId = task0.roomId
    const fail = (error: string, extra: Partial<TaskResult> = {}) =>
      this.setStatus(roomId, task0.id, 'failed', {
        finishedAt: this.now().toISOString(),
        result: { ...emptyResult(), exitCode: null, durationMs: 0, error, ...extra },
      })

    const room = await data.getRoom(roomId)
    if (!room) return void (await fail('房间不存在'))
    if (task0.executor === 'human') return void (await this.setStatus(roomId, task0.id, 'todo'))
    if (task0.executor === BUILTIN_WRITER_ID) {
      return void (await this.runBuiltinTask(task0, room, fail))
    }
    if (!room.workspace) return void (await fail('房间没有绑定工作区，不能执行任务'))
    const adapters = typeof this.deps.adapters === 'function' ? this.deps.adapters() : this.deps.adapters
    const adapter = adapters[task0.executor]
    if (!adapter) return void (await fail(`没有 ${task0.executor} 的执行者适配器`))

    let entry: ExecutorEntry
    try {
      entry = await this.deps.resolveEntry(task0.executor)
    } catch (e) {
      return void (await fail(`找不到执行者 ${task0.executor}：${(e as Error).message}`))
    }

    // 工作目录：git 工作区 → worktree（重试时复用已有的）；否则原地执行并强制沙箱。
    // 是否 git 以执行时为准（与绑定时同一判据：目录下有 .git），绑定之后才 git init 的目录不用重新绑定
    const workspace = room.workspace
    const isGit = await exists(join(workspace.path, '.git'))
    if (isGit !== workspace.isGit) {
      await data
        .updateRoom(roomId, (r) => (r.workspace?.path === workspace.path ? { ...r, workspace: { ...r.workspace, isGit } } : r))
        .catch((err: unknown) => this.log(`同步房间 ${roomId} Git 工作区状态失败：${(err as Error).message}`))
    }
    if (isGit && task0.policy === 'full' && !(await this.isFullPolicyAllowed())) {
      return void (await fail('当前已禁用「全权限」执行档，任务未启动'))
    }
    // 解析已完成的前置依赖任务：收集前置摘要，若前置尚处于 needs_review（未合入主分支），提取其 worktree 快照以便后置任务直接在其代码之上接力
    const roomTaskList = task0.dependsOn?.length ? await tasks.listTasks(roomId) : []
    const prereqTasks = (task0.dependsOn ?? [])
      .map((depId) => roomTaskList.find((x) => x.id === depId))
      .filter((x): x is Task => Boolean(x))
    const unmergedPrereqWorktrees: string[] = []
    if (isGit) {
      for (const pre of prereqTasks) {
        if (pre.status === 'needs_review' && !pre.inPlace && pre.worktreePath && (await exists(pre.worktreePath))) {
          unmergedPrereqWorktrees.push(pre.worktreePath)
        }
      }
    }

    // 之前在普通目录里原地跑过、目录现在变成了 git：改在新 worktree 里跑，不再碰主目录，也不续接原地的会话
    const leaveInPlace = isGit && task0.inPlace
    let cwd: string
    let patch: Partial<Task>
    if (isGit) {
      try {
        const prepared = await this.withWorkspaceLock(workspace.path, async () => {
          if (!leaveInPlace && task0.worktreePath && (await exists(task0.worktreePath))) {
            return { ok: true as const, cwd: task0.worktreePath, patch: {} as Partial<Task> }
          }
          if (!(await git.hasHead(workspace.path, this.deps.gitDeps))) {
            return { ok: false as const, emptyRepo: true as const }
          }
          if (task0.branch) await this.deleteBranchIfPresent(workspace.path, task0.branch)
          await this.clearUnusedWorktree(workspace.path, task0)
          const baseRef =
            unmergedPrereqWorktrees.length > 0
              ? await git.composePrerequisiteBaseCommit(workspace.path, unmergedPrereqWorktrees, this.deps.gitDeps)
              : 'HEAD'
          const wt = await git.worktreeAdd(workspace.path, task0.id, task0.title, this.deps.gitDeps, baseRef)
          return { ok: true as const, cwd: wt.path, patch: { worktreePath: wt.path, branch: wt.branch, inPlace: false } as Partial<Task> }
        })
        if (!prepared.ok) {
          return void (await fail('工作区是一个还没有任何提交的 Git 仓库：先在里面提交一次（例如 git add -A 再 git commit），然后重试'))
        }
        cwd = prepared.cwd
        patch = prepared.patch
      } catch (e) {
        return void (await fail(`建 worktree 失败：${(e as Error).message}`))
      }
    } else {
      cwd = workspace.path
      patch = { worktreePath: workspace.path, inPlace: true, policy: 'sandbox' }
    }

    const instruction = this.pendingInstruction.get(task0.id)
    this.pendingInstruction.delete(task0.id)
    const lastRun = task0.runs.length > 0 ? await tasks.getRun(roomId, task0.id, task0.runs[task0.runs.length - 1]!) : undefined
    const resume = instruction && lastRun?.agentSessionId && !leaveInPlace ? { agentSessionId: lastRun.agentSessionId } : undefined

    // 密钥与 MCP：缺什么就明确失败，不让 agent 带着错的环境跑
    const secretEnv: Record<string, string> = {}
    const secretNames = task0.secrets ?? []
    if (secretNames.length > 0) {
      const got = this.deps.resolveSecrets ? await this.deps.resolveSecrets(secretNames) : {}
      const missing = secretNames.filter((n) => got[n] === undefined)
      if (missing.length > 0) return void (await fail(`缺少密钥：${missing.join(', ')}（请到"密钥"页设置）`))
      for (const n of secretNames) secretEnv[n] = got[n]!
    }
    let mcpServers: ResolvedMcpServer[] = []
    if (this.deps.mcpServers) {
      try {
        mcpServers = await this.deps.mcpServers()
      } catch (e) {
        return void (await fail(`MCP 清单无法启动：${(e as Error).message}`))
      }
    }

    const runId = this.newId()
    const lastMessageFile = tasks.lastMessageFile(roomId, task0.id, runId)
    const stagedAttachments = await this.stageAttachmentsToWorktree(roomId, cwd)
    const prerequisites = prereqTasks.map((pre) => ({
      title: pre.title,
      summary: pre.result?.summary,
      changedFiles: pre.result?.changedFiles,
      inheritedInWorktree: !isGit || pre.status === 'merged' || (pre.status === 'needs_review' && !pre.inPlace),
    }))
    const built = await this.deps.buildPrompt({
      task: { ...task0, ...patch },
      room,
      instruction,
      ...(stagedAttachments.length > 0 ? { attachments: stagedAttachments } : {}),
      ...(prerequisites.length > 0 ? { prerequisites } : {}),
    })
    const prompt = typeof built === 'string' ? built : built.prompt
    const refs = typeof built === 'string' ? undefined : built.refs
    if (refs && refs.length > 0) patch = { ...patch, refs }
    const policy = patch.policy ?? task0.policy
    const command0 = adapter.buildCommand(
      { task: { ...task0, ...patch }, cwd, prompt, policy, model: task0.model, lastMessageFile, resume, mcpServers },
      entry,
    )
    // 适配器（尤其是插件声明的）env 里的 $secret:NAME 也在这里解出
    const adapterEnv: Record<string, string> = {}
    const refNames = Object.values(command0.env ?? {})
      .map((v) => v.match(SECRET_REF_RE)?.[1])
      .filter((n): n is string => !!n)
    const refValues = refNames.length > 0 && this.deps.resolveSecrets ? await this.deps.resolveSecrets(refNames) : {}
    for (const [k, v] of Object.entries(command0.env ?? {})) {
      const ref = v.match(SECRET_REF_RE)?.[1]
      if (!ref) adapterEnv[k] = v
      else if (refValues[ref] !== undefined) adapterEnv[k] = refValues[ref]!
      else return void (await fail(`缺少密钥：${ref}（执行者环境变量 ${k} 引用）`))
    }
    const command = { ...command0, env: { ...adapterEnv, ...secretEnv } }
    const redactAll = createRedactor([
      ...Object.values(secretEnv),
      ...Object.values(refValues).filter((v): v is string => !!v),
      ...extractSensitiveMcpValues(mcpServers),
    ])

    const startedAt = this.now().toISOString()
    const redact = redactAll
    const run: Run = {
      id: runId,
      taskId: task0.id,
      executor: task0.executor,
      command: redact([command.bin, ...command.args].join(' ')),
      startedAt,
      eventCount: 0,
    }
    await tasks.saveRun(roomId, run)
    const task = await this.setStatus(roomId, task0.id, 'running', { ...patch, startedAt, runs: [...task0.runs, runId], result: undefined })

    const abort = new AbortController()
    let resolveDone!: () => void
    const done = new Promise<void>((r) => (resolveDone = r))
    this.running.set(task.id, { abort, roomId, done })
    try {
      const result = await runAgentProcess({
        command,
        cwd,
        adapter,
        idleTimeoutMs: this.deps.idleTimeoutFor?.(task0.executor) ?? this.idleTimeoutMs,
        signal: abort.signal,
        spawn: this.deps.spawn,
        killTree: this.deps.killTree,
        onEvent: async (draft) => {
          const ev = await tasks.appendRunEvent(roomId, task.id, runId, redactEvent(draft, redact))
          this.deps.emit({ type: 'task:event', roomId, taskId: task.id, runId, event: ev })
        },
        onStderr: (line) =>
          void tasks
            .appendRawLog(roomId, task.id, runId, redact(line))
            .catch((err: unknown) => this.log(`任务 ${task.id} 写入原始日志失败：${(err as Error).message}`)),
      })

      const events = await tasks.readRunEvents(roomId, task.id, runId)
      let summary = ''
      let agentSessionId: string | undefined
      try {
        const fin = await adapter.finalize({ events, state: result.state, lastMessageFile, readFile: (p) => readFile(p, 'utf8') })
        summary = redact(fin.summary)
        agentSessionId = fin.agentSessionId
      } catch (e) {
        this.log(`收尾读取失败：${(e as Error).message}`)
      }

      let diffStat = { files: 0, insertions: 0, deletions: 0 }
      let changedFiles: string[] = []
      if (!patch.inPlace && !task.inPlace) {
        try {
          diffStat = await git.stageAllAndStat(cwd, this.deps.gitDeps)
          changedFiles = (await git.stagedFiles(cwd, this.deps.gitDeps)).map((f) => f.path)
        } catch (e) {
          this.log(`统计改动失败：${(e as Error).message}`)
        }
      }

      let currentSessionId = agentSessionId ?? (leaveInPlace ? undefined : lastRun?.agentSessionId)
      await tasks.saveRun(roomId, {
        ...run,
        finishedAt: this.now().toISOString(),
        exitCode: result.exitCode,
        agentSessionId: currentSessionId,
        eventCount: result.eventCount,
      })

      let activeTask = task
      let totalDurationMs = result.durationMs
      let finalExitCode = result.exitCode
      let latestVerification: TaskVerification | undefined
      let aiReview: TaskAiReview | undefined

      let status: Task['status']
      let error: string | undefined
      const questions = !result.cancelled && !result.timedOut && !result.spawnError ? detectHelpRequest(summary) : undefined
      if (questions) {
        status = 'needs_input'
      } else if (result.cancelled) {
        status = 'cancelled'
        error = '用户取消'
      } else if (result.timedOut) {
        status = 'failed'
        error = `超过 ${Math.round(this.idleTimeoutMs / 60000)} 分钟没有任何输出，已终止`
      } else if (result.spawnError) {
        status = 'failed'
        error = `进程启动失败：${result.spawnError}`
      } else if (result.exitCode !== 0 && diffStat.files === 0) {
        status = 'failed'
        error = `退出码 ${result.exitCode}，没有产生改动`
      } else {
        status = 'needs_review'

        // v1.2 包 1：隔离 worktree 自动质检与报错自愈循环
        const verifyCmd = room.workspace?.verifyCommand?.trim()
        const shouldAutoVerify = !patch.inPlace && !activeTask.inPlace && room.workspace?.autoVerify !== false && Boolean(verifyCmd)
        if (shouldAutoVerify && verifyCmd && !abort.signal.aborted) {
          const maxRetries = this.autoVerifyMaxRetriesLimit()
          let verifyAttempts = 1
          let autoFixUsed = 0
          let activeRunId = runId

          while (!abort.signal.aborted) {
            const verifyStartEv = await tasks.appendRunEvent(roomId, activeTask.id, activeRunId, {
              type: 'tool_use',
              tool: 'AutoVerify',
              input: JSON.stringify({ command: verifyCmd, attempt: verifyAttempts }),
            })
            this.deps.emit({ type: 'task:event', roomId, taskId: activeTask.id, runId: activeRunId, event: verifyStartEv })

            const vRes = await runVerifyInDir(cwd, verifyCmd, {
              signal: abort.signal,
              env: command.env ? { ...process.env, ...command.env } : process.env,
              now: this.now,
            })

            latestVerification = {
              ok: vRes.ok,
              command: vRes.command,
              exitCode: vRes.exitCode,
              durationMs: vRes.durationMs,
              timedOut: vRes.timedOut,
              truncated: vRes.truncated,
              output: redact(vRes.output),
              ranAt: vRes.ranAt,
              attempts: verifyAttempts,
            }
            totalDurationMs += vRes.durationMs

            const verifyEndEv = await tasks.appendRunEvent(roomId, activeTask.id, activeRunId, {
              type: 'tool_result',
              tool: 'AutoVerify',
              output: latestVerification.ok
                ? `✓ 自动质检通过：${verifyCmd} (${(vRes.durationMs / 1000).toFixed(1)}s)`
                : `✕ 自动质检未通过（${vRes.timedOut ? '超时' : `退出码 ${vRes.exitCode ?? '异常'}`}）\n${latestVerification.output.slice(-800)}`,
            })
            this.deps.emit({ type: 'task:event', roomId, taskId: activeTask.id, runId: activeRunId, event: verifyEndEv })

            if (abort.signal.aborted) {
              status = 'cancelled'
              error = '用户取消'
              break
            }
            if (latestVerification.ok || autoFixUsed >= maxRetries) {
              break
            }

            // 触发报错自愈修复轮：在同一隔离 worktree 内将质检报错喂回工位修复
            autoFixUsed += 1
            verifyAttempts += 1
            const fixInstruction = buildVerifyFixInstruction(latestVerification)
            const fixRunId = this.newId()
            const fixLastMsgFile = tasks.lastMessageFile(roomId, activeTask.id, fixRunId)
            const fixBuilt = await this.deps.buildPrompt({
              task: activeTask,
              room,
              instruction: fixInstruction,
              ...(stagedAttachments.length > 0 ? { attachments: stagedAttachments } : {}),
              ...(prerequisites.length > 0 ? { prerequisites } : {}),
            })
            const fixPrompt = typeof fixBuilt === 'string' ? fixBuilt : fixBuilt.prompt
            const fixResume = currentSessionId && !leaveInPlace ? { agentSessionId: currentSessionId } : undefined
            const fixCmd0 = adapter.buildCommand(
              {
                task: activeTask,
                cwd,
                prompt: fixPrompt,
                policy,
                model: activeTask.model,
                lastMessageFile: fixLastMsgFile,
                resume: fixResume,
                mcpServers,
              },
              entry,
            )
            const fixCmd = { ...fixCmd0, env: { ...adapterEnv, ...(fixCmd0.env ?? {}), ...secretEnv } }
            const fixRun: Run = {
              id: fixRunId,
              taskId: activeTask.id,
              executor: activeTask.executor,
              command: redact([fixCmd.bin, ...fixCmd.args].join(' ')),
              startedAt: this.now().toISOString(),
              eventCount: 0,
            }
            await tasks.saveRun(roomId, fixRun)
            activeTask = await this.setStatus(roomId, activeTask.id, 'running', {
              runs: [...activeTask.runs, fixRunId],
            })
            activeRunId = fixRunId

            const fixRes = await runAgentProcess({
              command: fixCmd,
              cwd,
              adapter,
              idleTimeoutMs: this.deps.idleTimeoutFor?.(activeTask.executor) ?? this.idleTimeoutMs,
              signal: abort.signal,
              spawn: this.deps.spawn,
              killTree: this.deps.killTree,
              onEvent: async (draft) => {
                const ev = await tasks.appendRunEvent(roomId, activeTask.id, fixRunId, redactEvent(draft, redact))
                this.deps.emit({ type: 'task:event', roomId, taskId: activeTask.id, runId: fixRunId, event: ev })
              },
              onStderr: (line) =>
                void tasks
                  .appendRawLog(roomId, activeTask.id, fixRunId, redact(line))
                  .catch((err: unknown) => this.log(`任务 ${activeTask.id} 写入自愈日志失败：${(err as Error).message}`)),
            })

            const fixEvents = await tasks.readRunEvents(roomId, activeTask.id, fixRunId)
            try {
              const fin = await adapter.finalize({
                events: fixEvents,
                state: fixRes.state,
                lastMessageFile: fixLastMsgFile,
                readFile: (p) => readFile(p, 'utf8'),
              })
              if (fin.summary.trim()) summary = redact(fin.summary)
              if (fin.agentSessionId) currentSessionId = fin.agentSessionId
            } catch (e) {
              this.log(`自愈轮收尾读取失败：${(e as Error).message}`)
            }

            try {
              diffStat = await git.stageAllAndStat(cwd, this.deps.gitDeps)
              changedFiles = (await git.stagedFiles(cwd, this.deps.gitDeps)).map((f) => f.path)
            } catch (e) {
              this.log(`自愈轮统计改动失败：${(e as Error).message}`)
            }

            await tasks.saveRun(roomId, {
              ...fixRun,
              finishedAt: this.now().toISOString(),
              exitCode: fixRes.exitCode,
              agentSessionId: currentSessionId,
              eventCount: fixRes.eventCount,
            })

            totalDurationMs += fixRes.durationMs
            finalExitCode = fixRes.exitCode

            if (fixRes.cancelled || abort.signal.aborted) {
              status = 'cancelled'
              error = '用户取消'
              break
            }
            if (fixRes.timedOut || fixRes.spawnError) {
              break
            }
            const fixQuestions = detectHelpRequest(summary)
            if (fixQuestions) {
              status = 'needs_input'
              break
            }
          }
        }

        // v1.2 包 2：圆桌岗位 AI Diff 交叉预审（仅在隔离 worktree 有实质代码变更时触发，异常静默跳过）
        if (
          status === 'needs_review' &&
          !patch.inPlace &&
          !activeTask.inPlace &&
          diffStat.files > 0 &&
          this.deps.aiReviewTask &&
          !abort.signal.aborted
        ) {
          try {
            aiReview = await this.deps.aiReviewTask({
              task: { ...activeTask, result: { summary, diffStat, changedFiles, exitCode: finalExitCode, durationMs: totalDurationMs } },
              room,
              cwd,
              changedFiles,
              verification: latestVerification,
              signal: abort.signal,
            })
          } catch (e) {
            this.log(`岗位 AI 预审跳过：${(e as Error).message}`)
          }
        }
      }

      const finalQuestions = status === 'needs_input' ? (detectHelpRequest(summary) ?? questions) : undefined
      const base: TaskResult = {
        summary,
        diffStat,
        changedFiles,
        exitCode: finalExitCode,
        durationMs: totalDurationMs,
        ...(finalQuestions ? { questions: finalQuestions } : {}),
        ...(latestVerification ? { verification: latestVerification } : {}),
        ...(aiReview ? { aiReview } : {}),
      }
      await this.setStatus(roomId, activeTask.id, status, { finishedAt: this.now().toISOString(), result: { ...base, error } })
    } finally {
      this.running.delete(task.id)
      resolveDone()
    }
  }

  /** 执行内置非研发岗位交付文档任务（executor === 'builtin'，支持有/无绑定工作区双模式） */
  private async runBuiltinTask(
    task0: Task,
    room: Room,
    fail: (error: string, extra?: Partial<TaskResult>) => Promise<Task>,
  ): Promise<void> {
    if (!this.deps.builtinRunner) {
      await fail('当前环境尚未装配内置岗位文档执行器')
      return
    }
    const { data, tasks } = this.deps
    const roomId = task0.roomId
    const workspace = room.workspace
    const isGit = workspace ? await exists(join(workspace.path, '.git')) : false
    if (workspace && isGit !== workspace.isGit) {
      await data
        .updateRoom(roomId, (r) => (r.workspace?.path === workspace.path ? { ...r, workspace: { ...r.workspace, isGit } } : r))
        .catch((err: unknown) => this.log(`同步房间 ${roomId} Git 工作区状态失败：${(err as Error).message}`))
    }

    const roomTaskList = task0.dependsOn?.length ? await tasks.listTasks(roomId) : []
    const prereqTasks = (task0.dependsOn ?? [])
      .map((depId) => roomTaskList.find((x) => x.id === depId))
      .filter((x): x is Task => Boolean(x))
    const unmergedPrereqWorktrees: string[] = []
    if (workspace && isGit) {
      for (const pre of prereqTasks) {
        if (pre.status === 'needs_review' && !pre.inPlace && pre.worktreePath && (await exists(pre.worktreePath))) {
          unmergedPrereqWorktrees.push(pre.worktreePath)
        }
      }
    }

    let cwd: string | undefined
    let patch: Partial<Task>
    if (workspace && isGit) {
      const leaveInPlace = task0.inPlace
      try {
        const prepared = await this.withWorkspaceLock(workspace.path, async () => {
          if (!leaveInPlace && task0.worktreePath && (await exists(task0.worktreePath))) {
            return { ok: true as const, cwd: task0.worktreePath, patch: {} as Partial<Task> }
          }
          if (!(await git.hasHead(workspace.path, this.deps.gitDeps))) {
            return { ok: false as const }
          }
          if (task0.branch) await this.deleteBranchIfPresent(workspace.path, task0.branch)
          await this.clearUnusedWorktree(workspace.path, task0)
          const baseRef =
            unmergedPrereqWorktrees.length > 0
              ? await git.composePrerequisiteBaseCommit(workspace.path, unmergedPrereqWorktrees, this.deps.gitDeps)
              : 'HEAD'
          const wt = await git.worktreeAdd(workspace.path, task0.id, task0.title, this.deps.gitDeps, baseRef)
          return { ok: true as const, cwd: wt.path, patch: { worktreePath: wt.path, branch: wt.branch, inPlace: false } as Partial<Task> }
        })
        if (!prepared.ok) {
          await fail('工作区是一个还没有任何提交的 Git 仓库：先在里面提交一次（例如 git add -A 再 git commit），然后重试')
          return
        }
        cwd = prepared.cwd
        patch = prepared.patch
      } catch (e) {
        await fail(`建 worktree 失败：${(e as Error).message}`)
        return
      }
    } else if (workspace) {
      cwd = workspace.path
      patch = { worktreePath: workspace.path, inPlace: true, policy: 'sandbox' }
    } else {
      cwd = undefined
      patch = { inPlace: true, policy: 'sandbox' }
    }

    const instruction = this.pendingInstruction.get(task0.id)
    this.pendingInstruction.delete(task0.id)

    const prerequisites = prereqTasks.map((pre) => ({
      title: pre.title,
      summary: pre.result?.summary,
      changedFiles: pre.result?.changedFiles,
      inheritedInWorktree: Boolean(cwd) && (!isGit || pre.status === 'merged' || (pre.status === 'needs_review' && !pre.inPlace)),
    }))
    const built = await this.deps.buildPrompt({
      task: { ...task0, ...patch },
      room,
      instruction,
      ...(prerequisites.length > 0 ? { prerequisites } : {}),
    })
    const prompt = typeof built === 'string' ? built : built.prompt
    const refs = typeof built === 'string' ? undefined : built.refs
    if (refs && refs.length > 0) patch = { ...patch, refs }

    const runId = this.newId()
    const startedAt = this.now().toISOString()
    const run: Run = {
      id: runId,
      taskId: task0.id,
      executor: BUILTIN_WRITER_ID,
      command: 'builtin:persona-deliverable',
      startedAt,
      eventCount: 0,
    }
    await tasks.saveRun(roomId, run)
    const task = await this.setStatus(roomId, task0.id, 'running', { ...patch, startedAt, runs: [...task0.runs, runId], result: undefined })

    const abort = new AbortController()
    let resolveDone!: () => void
    const done = new Promise<void>((r) => (resolveDone = r))
    this.running.set(task.id, { abort, roomId, done })
    const t0Ms = Date.now()
    let eventCount = 0
    try {
      const out = await this.deps.builtinRunner({
        task,
        room,
        cwd,
        prompt,
        instruction,
        signal: abort.signal,
        onEvent: async (draft) => {
          eventCount += 1
          const ev = await tasks.appendRunEvent(roomId, task.id, runId, draft)
          this.deps.emit({ type: 'task:event', roomId, taskId: task.id, runId, event: ev })
        },
      })

      let diffStat = { files: 1, insertions: out.deliverable.content.split(/\r?\n/).length, deletions: 0 }
      let changedFiles: string[] = out.deliverable.relativePath ? [out.deliverable.relativePath] : [out.deliverable.path]
      if (cwd && !patch.inPlace && !task.inPlace) {
        try {
          diffStat = await git.stageAllAndStat(cwd, this.deps.gitDeps)
          changedFiles = (await git.stagedFiles(cwd, this.deps.gitDeps)).map((f) => f.path)
        } catch (e) {
          this.log(`统计文档工位改动失败：${(e as Error).message}`)
        }
      }

      const durationMs = Math.max(0, Date.now() - t0Ms)
      await tasks.saveRun(roomId, { ...run, finishedAt: this.now().toISOString(), exitCode: 0, eventCount })
      await this.setStatus(roomId, task.id, 'needs_review', {
        finishedAt: this.now().toISOString(),
        result: {
          summary: out.summary,
          diffStat,
          changedFiles,
          exitCode: 0,
          durationMs,
          ...(out.tokens !== undefined ? { tokens: out.tokens } : {}),
          deliverable: out.deliverable,
        },
      })
    } catch (e) {
      const durationMs = Math.max(0, Date.now() - t0Ms)
      await tasks
        .saveRun(roomId, { ...run, finishedAt: this.now().toISOString(), exitCode: abort.signal.aborted ? null : 1, eventCount })
        .catch((err: unknown) => this.log(`任务 ${task.id} 保存运行记录失败：${(err as Error).message}`))
      if (abort.signal.aborted) {
        await this.setStatus(roomId, task.id, 'cancelled', {
          finishedAt: this.now().toISOString(),
          result: { ...emptyResult(), exitCode: null, durationMs, error: '用户取消' },
        })
      } else {
        await fail((e as Error).message, { durationMs })
      }
    } finally {
      this.running.delete(task.id)
      resolveDone()
    }
  }
}

function emptyResult(): TaskResult {
  return { summary: '', diffStat: { files: 0, insertions: 0, deletions: 0 }, changedFiles: [], exitCode: null, durationMs: 0 }
}

async function exists(p: string): Promise<boolean> {
  try {
    await stat(p)
    return true
  } catch {
    return false
  }
}
