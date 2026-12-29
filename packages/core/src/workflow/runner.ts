// 工作流运行器（v0.2 设计第 9 节）：会议 → 提取 → 派发 → 等任务 → 审阅 → 摘要。
// 每个阶段落盘一次运行记录；"确认门"与"手动审阅"停在 waiting_approval，由用户在界面处理后调 continueRun 接着走；
// agent 求助时停在 waiting_input；任何阶段失败记 failed。护栏：自动合并只对沙箱档、退出 0、有改动、文件数不超上限、可选测试命令返回 0 的任务开放。
import { spawn as nodeSpawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { readRoomExtract, type RoomExtract } from '../engine/session.js'
import type { RoomEngine } from '../engine/room-engine.js'
import { RoomSchema, type Persona, type Room } from '../engine/types.js'
import type { TaskQueue } from '../executor/queue.js'
import type { Task, TaskDraft } from '../executor/types.js'
import type { Registry } from '../registry/registry.js'
import type { NotifierDefinition } from '../registry/types.js'
import { mergeTask } from '../review/review.js'
import { localDateString } from '../store.js'
import type { DataDir } from '../store/data-dir.js'
import type { TaskStore } from '../store/task-store.js'
import { renderTaskDigest } from '../sync/task-digest.js'
import { WorkflowError, type WorkflowStore } from './store.js'
import type { Workflow, WorkflowRun, WorkflowRunStatus } from './types.js'

export type WorkflowRunnerDeps = {
  company: { id: string; name: string }
  data: DataDir
  tasks: TaskStore
  queue: TaskQueue
  engine: RoomEngine
  store: WorkflowStore
  notifiers: Pick<Registry<NotifierDefinition>, 'get'>
  notify: (def: NotifierDefinition, text: string) => Promise<{ ok: boolean; error?: string }>
  now?: () => Date
  newId?: () => string
  log?: (line: string) => void
  /** 运行记录变化时回调（后端转成 workflow:run 事件） */
  emit?: (run: WorkflowRun) => void
  /** 摘要贴回房间时回调（后端转成 engine:message 事件） */
  emitMessage?: (roomId: string, message: Awaited<ReturnType<DataDir['appendMessage']>>) => void
  pollMs?: number
  extractTimeoutMs?: number
  tasksTimeoutMs?: number
  /** 自动合并前跑的测试命令（默认用 shell 在 worktree 里跑） */
  runTests?: (cwd: string, command: string) => Promise<{ code: number | null; output: string }>
  /** 每日 Token 预算熔断检查钩子（v1.3） */
  checkBudget?: (trigger: 'manual' | 'auto') => Promise<{ blocked: boolean; reason?: string }>
}

const STATUS_LABEL: Record<WorkflowRunStatus, string> = {
  running: '进行中',
  waiting_approval: '等你确认',
  waiting_input: '等你回答',
  done: '已完成',
  failed: '失败',
  cancelled: '已取消',
}

const TERMINAL_TASK: Task['status'][] = ['needs_review', 'merged', 'discarded', 'failed', 'cancelled', 'todo', 'done']

export class WorkflowRunner {
  private readonly now: () => Date
  private readonly newId: () => string
  private readonly log: (line: string) => void
  private readonly pollMs: number
  private readonly active = new Map<string, Promise<void>>()
  private readonly cancelled = new Set<string>()

  constructor(private readonly deps: WorkflowRunnerDeps) {
    this.now = deps.now ?? (() => new Date())
    this.newId = deps.newId ?? (() => randomUUID().replace(/-/g, '').slice(0, 12))
    this.log = deps.log ?? (() => {})
    this.pollMs = deps.pollMs ?? 1000
  }

  /** 这个工作流是否有未结束的运行（同一工作流不并发） */
  async hasOpenRun(workflowId: string): Promise<boolean> {
    return (await this.deps.store.listRuns(workflowId)).some(
      (r) => r.status === 'running' || r.status === 'waiting_approval' || r.status === 'waiting_input',
    )
  }

  /** 开一次运行：建房间、开会；返回时会议已在后台进行 */
  async start(workflowId: string, input?: string, opts: { trigger?: 'manual' | 'auto' } = {}): Promise<WorkflowRun> {
    const wf = await this.deps.store.mustGet(workflowId)
    if (await this.hasOpenRun(workflowId))
      throw new WorkflowError('conflict', '这个工作流还有一次运行没结束（等你确认 / 回答，或正在进行）')
    if (this.deps.checkBudget) {
      const budgetRes = await this.deps.checkBudget(opts.trigger ?? 'manual')
      if (budgetRes.blocked) throw new WorkflowError('conflict', budgetRes.reason ?? '已达每日 Token 预算上限')
    }
    const room = await this.prepareRoom(wf, input)
    let run: WorkflowRun = {
      id: this.deps.store.newRunId(),
      workflowId: wf.id,
      workflowName: wf.name,
      startedAt: this.now().toISOString(),
      status: 'running',
      phase: 'meeting',
      roomId: room.id,
      taskIds: [],
      input,
      log: [`${this.stamp()} 开始运行，房间「${room.title}」`],
    }
    run = await this.save(run)
    this.drive(run.id, wf)
    return run
  }

  /** 用户确认后继续：派发门 → 收集房间里的任务；审阅门 → 进摘要 */
  async continueRun(runId: string): Promise<WorkflowRun> {
    let run = await this.deps.store.mustGetRun(runId)
    if (run.status !== 'waiting_approval') throw new WorkflowError('conflict', `这次运行的状态是 ${STATUS_LABEL[run.status]}，不在等待确认`)
    const wf = await this.deps.store.mustGet(run.workflowId)
    if (run.phase === 'enqueue') {
      const all = await this.deps.tasks.listTasks(run.roomId)
      run = { ...run, taskIds: all.filter((t) => t.createdAt >= run.startedAt).map((t) => t.id), phase: 'tasks', status: 'running' }
      run.log.push(`${this.stamp()} 你已确认派发，共 ${run.taskIds.length} 个任务`)
    } else if (run.phase === 'review') {
      const tasks = await this.runTasks(run)
      const pending = tasks.filter((t) => t.status === 'needs_review')
      if (pending.length > 0) throw new WorkflowError('conflict', `还有 ${pending.length} 个任务待审阅，请先合并或丢弃`)
      run = { ...run, phase: 'digest', status: 'running' }
      run.log.push(`${this.stamp()} 审阅完成，进入摘要`)
    } else {
      throw new WorkflowError('conflict', `阶段 ${run.phase} 没有可继续的动作`)
    }
    run = await this.save(run)
    this.drive(run.id, wf)
    return run
  }

  async cancel(runId: string): Promise<WorkflowRun> {
    const run = await this.deps.store.mustGetRun(runId)
    if (run.status === 'done' || run.status === 'failed' || run.status === 'cancelled')
      throw new WorkflowError('conflict', '这次运行已经结束')
    this.cancelled.add(runId)
    if (run.phase === 'meeting') this.deps.engine.stop(run.roomId)
    const next = await this.save({
      ...run,
      status: 'cancelled',
      endedAt: this.now().toISOString(),
      log: [...run.log, `${this.stamp()} 用户取消`],
    })
    return next
  }

  /** 等某次运行的后台推进结束（测试用） */
  async wait(runId: string): Promise<void> {
    await this.active.get(runId)
  }

  /** 进程启动时：进行中的运行记失败（会议与任务进度本身由各自模块恢复） */
  async recoverOnBoot(): Promise<void> {
    for (const run of await this.deps.store.listRuns()) {
      if (run.status === 'running')
        await this.save({
          ...run,
          status: 'failed',
          endedAt: this.now().toISOString(),
          error: '应用重启，运行中断',
          log: [...run.log, `${this.stamp()} 应用重启，运行中断`],
        })
    }
  }

  // ---------- 内部 ----------

  private stamp(): string {
    const d = this.now()
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  }

  private async save(run: WorkflowRun): Promise<WorkflowRun> {
    const saved = await this.deps.store.saveRun(run)
    this.deps.emit?.(saved)
    return saved
  }

  private isCancelled(runId: string): boolean {
    return this.cancelled.has(runId)
  }

  private drive(runId: string, wf: Workflow): void {
    const p = this.loop(runId, wf)
      .catch((e: Error) => this.log(`工作流运行 ${runId} 出错：${e.message}`))
      .finally(() => this.active.delete(runId))
    this.active.set(runId, p)
  }

  private async loop(runId: string, wf: Workflow): Promise<void> {
    let run = await this.deps.store.mustGetRun(runId)
    try {
      for (;;) {
        if (this.isCancelled(runId)) return
        run = await this.deps.store.mustGetRun(runId)
        if (run.status !== 'running') return
        switch (run.phase) {
          case 'meeting':
            run = await this.phaseMeeting(run)
            break
          case 'extract':
            run = await this.phaseExtract(run)
            break
          case 'enqueue': {
            const out = await this.phaseEnqueue(run, wf)
            if (out.stop) return
            run = out.run
            break
          }
          case 'tasks':
            run = await this.phaseTasks(run, wf)
            break
          case 'review': {
            const out = await this.phaseReview(run, wf)
            if (out.stop) return
            run = out.run
            break
          }
          case 'digest':
            run = await this.phaseDigest(run, wf)
            return
          case 'done':
            return
        }
      }
    } catch (e) {
      if (this.isCancelled(runId)) return
      const message = (e as Error).message
      run = await this.save({
        ...run,
        status: 'failed',
        endedAt: this.now().toISOString(),
        error: message,
        log: [...run.log, `${this.stamp()} 失败：${message}`],
      })
      await this.notifyStatus(wf, run, `失败：${message}`)
    }
  }

  private async prepareRoom(wf: Workflow, input?: string): Promise<Room> {
    const meeting = wf.steps.meeting
    const template = await this.deps.data.getTemplate(meeting.templateId)
    if (!template) throw new WorkflowError('invalid_input', `团队模板不存在：${meeting.templateId}`)
    const date = localDateString(this.now())
    const lastDigest = await this.lastDigestText(wf.id)
    const topic = meeting.topicTemplate
      .replaceAll('{{date}}', date)
      .replaceAll('{{company}}', this.deps.company.name)
      .replaceAll('{{input}}', input?.trim() || '（无）')
      .replaceAll('{{lastDigest}}', lastDigest)
    if (meeting.roomId) {
      const existing = await this.deps.data.getRoom(meeting.roomId)
      if (!existing) throw new WorkflowError('invalid_input', `要复用的房间不存在：${meeting.roomId}`)
      if (this.deps.engine.isRunning(existing.id)) throw new WorkflowError('conflict', '要复用的房间正在讨论中')
      return this.deps.data.updateRoom(existing.id, (r) => ({ ...r, topic }))
    }
    const stamp = this.now().toISOString()
    let workspace: Room['workspace']
    if (meeting.workspacePath) {
      let s
      try {
        s = await stat(meeting.workspacePath)
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err
      }
      if (!s?.isDirectory()) throw new WorkflowError('invalid_input', `工作区目录不存在：${meeting.workspacePath}`)
      workspace = {
        path: meeting.workspacePath,
        isGit: await stat(join(meeting.workspacePath, '.git')).then(
          () => true,
          () => false,
        ),
      }
    }
    const room = RoomSchema.parse({
      id: this.newId(),
      title: `${wf.name} ${date}`,
      topic,
      personaIds: template.personaIds,
      moderatorPersonaId: template.moderatorPersonaId,
      deciderPersonaId: template.deciderPersonaId,
      mode: meeting.mode ?? template.mode,
      budget: { ...template.budget, ...(meeting.budget ?? {}) },
      status: 'idle',
      workspace,
      createdAt: stamp,
      updatedAt: stamp,
    })
    return this.deps.data.saveRoom(room)
  }

  /** 上一次运行的房间里最后一条进度摘要 */
  private async lastDigestText(workflowId: string): Promise<string> {
    const runs = await this.deps.store.listRuns(workflowId)
    for (const r of runs) {
      const msgs = await this.deps.data.readMessages(r.roomId)
      const digest = [...msgs].reverse().find((m) => m.kind === 'digest')
      if (digest) return digest.content
    }
    return '（还没有上次摘要）'
  }

  private async phaseMeeting(run: WorkflowRun): Promise<WorkflowRun> {
    const turn = await this.deps.engine.start(run.roomId)
    if (this.isCancelled(run.id)) return run
    if (turn.endReason === 'error') throw new Error('会议因连续出错提前结束')
    if (turn.endReason === 'user_stop') throw new Error('会议被用户停止')
    return this.save({
      ...run,
      turnId: turn.id,
      phase: 'extract',
      log: [...run.log, `${this.stamp()} 会议结束（${turn.steps} 步，${turn.endReason}）`],
    })
  }

  private async phaseExtract(run: WorkflowRun): Promise<WorkflowRun> {
    const deadline = Date.now() + (this.deps.extractTimeoutMs ?? 10 * 60_000)
    for (;;) {
      if (this.isCancelled(run.id)) return run
      const turn = run.turnId ? await this.deps.data.getTurn(run.roomId, run.turnId) : undefined
      if (turn?.sessionId) {
        const extract = await readRoomExtract(this.deps.data, run.roomId, turn.sessionId)
        if (extract)
          return this.save({
            ...run,
            sessionId: turn.sessionId,
            phase: 'enqueue',
            log: [...run.log, `${this.stamp()} 提取完成：${extract.action_items.length} 条行动项`],
          })
      }
      if (Date.now() > deadline) throw new Error('提取超时或失败（房间里没有出现提取结果）')
      await sleep(this.pollMs)
    }
  }

  private async phaseEnqueue(run: WorkflowRun, wf: Workflow): Promise<{ run: WorkflowRun; stop: boolean }> {
    const extract = run.sessionId ? await readRoomExtract(this.deps.data, run.roomId, run.sessionId) : undefined
    if (!extract) throw new Error('读不到提取结果')
    const step = wf.steps.enqueue
    // 有群聊客人参与的一轮：客人的话可能把要求塞进行动项，自动派发改为等你确认（防提示词注入变成执行器动作）
    const withGuests =
      step.mode === 'auto' && (await this.deps.data.readTurnMessages(run.roomId, extract.turnId)).some((m) => m.senderType === 'guest')
    if (step.mode === 'confirm' || withGuests) {
      const next = await this.save({
        ...run,
        status: 'waiting_approval',
        log: [...run.log, `${this.stamp()} ${withGuests ? '这一轮有群聊客人参与，行动项改为等你确认派发' : '等你确认派发哪些行动项'}`],
      })
      await this.notifyStatus(wf, next, `${extract.action_items.length} 条行动项等你确认派发`)
      return { run: next, stop: true }
    }
    const personas = new Map((await this.deps.data.listPersonas()).map((p) => [p.id, p]))
    const room = await this.deps.data.getRoom(run.roomId)
    const drafts = this.autoDrafts(extract, personas, wf, !!room?.workspace)
    const created = drafts.length > 0 ? await this.deps.queue.enqueue(run.roomId, drafts) : []
    const skipped = extract.action_items.length - drafts.length
    const next = await this.save({
      ...run,
      taskIds: created.map((t) => t.id),
      phase: 'tasks',
      log: [...run.log, `${this.stamp()} 自动派发 ${created.length} 个任务${skipped > 0 ? `，${skipped} 条留给你确认` : ''}`],
    })
    return { run: next, stop: false }
  }

  private autoDrafts(extract: RoomExtract, personas: Map<string, Persona>, wf: Workflow, hasWorkspace: boolean): TaskDraft[] {
    const f = wf.steps.enqueue.autoFilter
    const out: TaskDraft[] = []
    for (const item of extract.action_items) {
      const owner = item.ownerPersonaId ? personas.get(item.ownerPersonaId) : undefined
      let executor = owner?.defaultExecutor ?? 'human'
      if (!hasWorkspace && executor !== 'human') executor = 'human'
      if (f?.priorities && !f.priorities.includes(item.priority)) continue
      if (f?.executors && !f.executors.includes(executor)) continue
      if (f?.maxTasks !== undefined && out.length >= f.maxTasks) break
      out.push({
        sessionId: extract.sessionId,
        sourceItemId: item.id,
        title: item.title,
        description: [item.description, item.rationale ? `理由：${item.rationale}` : ''].filter(Boolean).join('\n\n'),
        ownerPersonaId: owner?.id,
        executor,
        policy: 'sandbox',
        secrets: wf.steps.enqueue.secrets,
        ...(item.depends_on?.length ? { dependsOn: item.depends_on } : {}),
        ...(item.target_files?.length ? { targetFiles: item.target_files } : {}),
      })
    }
    return out
  }

  private async runTasks(run: WorkflowRun): Promise<Task[]> {
    const all = await this.deps.tasks.listTasks(run.roomId)
    return all.filter((t) => run.taskIds.includes(t.id))
  }

  private async phaseTasks(run: WorkflowRun, wf: Workflow): Promise<WorkflowRun> {
    const deadline = Date.now() + (this.deps.tasksTimeoutMs ?? 12 * 60 * 60_000)
    let waitingNotified = false
    for (;;) {
      if (this.isCancelled(run.id)) return run
      const tasks = await this.runTasks(run)
      const byId = new Map(tasks.map((t) => [t.id, t]))
      const isBlockedByFailedDep = (t: Task): boolean =>
        t.status === 'queued' &&
        Boolean(
          t.dependsOn?.some((depId) => {
            const dep = byId.get(depId)
            return dep && (dep.status === 'failed' || dep.status === 'cancelled' || dep.status === 'discarded')
          }),
        )
      const open = tasks.filter((t) => !TERMINAL_TASK.includes(t.status) && !isBlockedByFailedDep(t))
      if (open.length === 0) {
        return this.save({
          ...run,
          status: 'running',
          phase: 'review',
          log: [...run.log, `${this.stamp()} 任务全部结束：${summarizeStatuses(tasks)}`],
        })
      }
      const asking = open.filter((t) => t.status === 'needs_input')
      if (asking.length > 0 && asking.length === open.length && !waitingNotified) {
        waitingNotified = true
        run = await this.save({ ...run, status: 'waiting_input', log: [...run.log, `${this.stamp()} ${asking.length} 个任务等你回答`] })
        await this.notifyStatus(wf, run, `${asking.length} 个任务停下来等你回答`)
      } else if (asking.length === 0 && run.status === 'waiting_input') {
        waitingNotified = false
        run = await this.save({ ...run, status: 'running', log: [...run.log, `${this.stamp()} 回答已收到，继续执行`] })
      }
      if (Date.now() > deadline) throw new Error('等待任务结束超时')
      await sleep(this.pollMs)
    }
  }

  private async phaseReview(run: WorkflowRun, wf: Workflow): Promise<{ run: WorkflowRun; stop: boolean }> {
    const room = await this.deps.data.getRoom(run.roomId)
    if (!room) throw new Error('房间不存在')
    let tasks = await this.runTasks(run)
    const log = [...run.log]
    if (wf.steps.review.mode === 'auto_merge_sandbox') {
      for (const t of tasks.filter((x) => x.status === 'needs_review')) {
        const reason = await this.autoMergeBlocker(t, wf)
        if (reason) {
          log.push(`${this.stamp()} 「${t.title}」留给你审阅：${reason}`)
          continue
        }
        try {
          const out = await mergeTask(t, room, { tasks: this.deps.tasks, now: this.now })
          log.push(`${this.stamp()} 「${t.title}」已自动合并（${out.sha.slice(0, 7)}）`)
        } catch (e) {
          log.push(`${this.stamp()} 「${t.title}」自动合并失败，留给你审阅：${(e as Error).message}`)
        }
      }
      tasks = await this.runTasks(run)
    }
    const pending = tasks.filter((t) => t.status === 'needs_review')
    if (pending.length > 0) {
      const next = await this.save({
        ...run,
        status: 'waiting_approval',
        phase: 'review',
        log: [...log, `${this.stamp()} ${pending.length} 个任务等你审阅`],
      })
      await this.notifyStatus(wf, next, `${pending.length} 个任务等你审阅合并`)
      return { run: next, stop: true }
    }
    return { run: await this.save({ ...run, phase: 'digest', log }), stop: false }
  }

  /** 返回不能自动合并的原因；undefined 表示可以 */
  private async autoMergeBlocker(t: Task, wf: Workflow): Promise<string | undefined> {
    const when = wf.steps.review.autoMergeWhen
    if (t.policy !== 'sandbox') return '不是沙箱档'
    if (t.inPlace) return '原地执行，没有可合并的分支'
    if (t.result?.exitCode !== 0) return `退出码 ${t.result?.exitCode ?? '未知'}`
    if (!t.result || t.result.diffStat.files === 0) return '没有改动'
    if (when?.maxFiles !== undefined && t.result.diffStat.files > when.maxFiles)
      return `改了 ${t.result.diffStat.files} 个文件，超过上限 ${when.maxFiles}`
    if (when?.requireTestsCommand) {
      if (!t.worktreePath) return '没有 worktree，无法跑测试'
      const runTests = this.deps.runTests ?? defaultRunTests
      const r = await runTests(t.worktreePath, when.requireTestsCommand)
      if (r.code !== 0) return `测试命令返回 ${r.code ?? '未知'}：${r.output.slice(-300)}`
    }
    return undefined
  }

  private async phaseDigest(run: WorkflowRun, wf: Workflow): Promise<WorkflowRun> {
    const room = await this.deps.data.getRoom(run.roomId)
    if (!room) throw new Error('房间不存在')
    const log = [...run.log]
    if (wf.steps.digest.enabled) {
      const tasks = await this.deps.tasks.listTasks(run.roomId)
      const messages = await this.deps.data.readMessages(run.roomId)
      const lastDigest = [...messages].reverse().find((m) => m.kind === 'digest')
      const personas = new Map((await this.deps.data.listPersonas()).map((p) => [p.id, p]))
      const content = renderTaskDigest(tasks, { now: this.now(), roomTitle: room.title, since: lastDigest?.createdAt, personas })
      const message = await this.deps.data.appendMessage(run.roomId, {
        roomId: run.roomId,
        turnId: room.currentTurnId,
        senderType: 'system',
        senderName: '系统',
        content,
        kind: 'digest',
      })
      this.deps.emitMessage?.(run.roomId, message)
      log.push(`${this.stamp()} 进度摘要已贴回房间`)
      if (wf.steps.digest.startNextTurn && !this.deps.engine.isRunning(run.roomId)) {
        void this.deps.engine.start(run.roomId).catch((e: Error) => this.log(`工作流开下一轮失败：${e.message}`))
        log.push(`${this.stamp()} 已开下一轮讨论`)
      }
    }
    const next = await this.save({
      ...run,
      status: 'done',
      phase: 'done',
      endedAt: this.now().toISOString(),
      log: [...log, `${this.stamp()} 运行完成`],
    })
    await this.notifyStatus(wf, next, '运行完成')
    return next
  }

  private async notifyStatus(wf: Workflow, run: WorkflowRun, detail: string): Promise<void> {
    const n = wf.steps.notify
    if (!n) return
    const status = run.status
    const key =
      status === 'done'
        ? 'done'
        : status === 'failed'
          ? 'failed'
          : status === 'waiting_input'
            ? 'waiting_input'
            : status === 'waiting_approval'
              ? 'waiting_approval'
              : undefined
    if (!key || !n.on.includes(key)) return
    const def = this.deps.notifiers.get(n.channelId)
    if (!def) {
      this.log(`通知渠道不存在：${n.channelId}`)
      return
    }
    const room = await this.deps.data.getRoom(run.roomId)
    const text = [
      `【${this.deps.company.name}】工作流「${wf.name}」${STATUS_LABEL[status]}`,
      `房间：${room?.title ?? run.roomId}`,
      detail,
    ].join('\n')
    const r = await this.deps.notify(def, text)
    if (!r.ok) this.log(`通知发送失败（${def.name}）：${r.error ?? '未知原因'}`)
  }
}

function summarizeStatuses(tasks: Task[]): string {
  const counts = new Map<string, number>()
  for (const t of tasks) counts.set(t.status, (counts.get(t.status) ?? 0) + 1)
  return [...counts].map(([k, v]) => `${k} ${v}`).join('，') || '无任务'
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

/** 默认用 shell 跑用户配置的测试命令（用户自己配的命令，信任其内容） */
export function defaultRunTests(cwd: string, command: string): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve) => {
    const chunks: string[] = []
    const child = nodeSpawn(command, { cwd, shell: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    child.stdout?.on('data', (d: Buffer) => chunks.push(String(d)))
    child.stderr?.on('data', (d: Buffer) => chunks.push(String(d)))
    child.on('error', (e) => resolve({ code: null, output: e.message }))
    child.on('close', (code) => resolve({ code, output: chunks.join('') }))
  })
}
