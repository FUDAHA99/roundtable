// 飞书 / 企业微信远程控场（v0.9 D 包）：
//   - 解析「绑定控场 123456」与 6 类本人控场指令（状态 / 回答 / 派发 / 合并 / 丢弃 / 继续）；
//   - 维护任务 #T1..#Tn 与工作流运行 #W1..#Wn 短编号，主动推送待办到控场私聊；
//   - 安全护栏：远程合并前强制执行无副作用冲突预检，拒绝远程合并 full 全权限档任务，所有操作写房间系统消息留痕。
import { listRoomExtracts } from '../engine/session.js'
import type { Message } from '../engine/types.js'
import type { TaskQueue } from '../executor/queue.js'
import type { Task, TaskDraft } from '../executor/types.js'
import { checkTaskMerge, discardTask, mergeTask } from '../review/review.js'
import type { DataDir } from '../store/data-dir.js'
import type { TaskStore } from '../store/task-store.js'
import type { WorkflowRunner } from '../workflow/runner.js'
import type { WorkflowStore } from '../workflow/store.js'
import type { WorkflowRun } from '../workflow/types.js'

export type ControlCommand =
  | { kind: 'status' }
  | { kind: 'answer'; target: string; answer: string }
  | { kind: 'dispatch'; selection: 'all' | number[] }
  | { kind: 'merge'; target: string }
  | { kind: 'discard'; target: string }
  | { kind: 'continue_workflow'; target: string }

/** 识别私聊「绑定控场 123456」「控场绑定 123456」或 Telegram「/control 123456」（兼容全角数字与开头 @机器人） */
export function parseControlBindCommand(text: string, opts: { gluedMention?: boolean } = {}): string | undefined {
  if (text.length > 120) return undefined
  const normalized = text.replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0)).trim()
  const withoutMention = opts.gluedMention
    ? normalized.replace(/^[@＠][^\s@＠]+?(?=(?:绑定控场|控场绑定|\/control|\/bind_control)|\s)/iu, '').trim()
    : normalized.replace(/^(?:[@＠][^\s@＠，、：:,;；]+\s*)+/u, '').trim()
  const m = withoutMention.match(
    /^\/?(?:绑定控场|控场绑定|control(?:@[A-Za-z0-9_]{3,64})?|bind_control(?:@[A-Za-z0-9_]{3,64})?)[\s:：,，、]*(\d{6})[\s。！!.]*$/iu,
  )
  return m?.[1]
}

function normalizeRef(raw: string): string {
  return raw
    .replace(/^[#＃]/, '')
    .trim()
    .toUpperCase()
}

/**
 * 解析本人发出的远程控场指令；普通话语返回 undefined（群聊里照常作为会议插话）。
 * 支持形式：
 *   状态 / 待办
 *   回答 #T3 用 Postgres
 *   派发 全部  |  派发 1,3
 *   合并 #T5   |  丢弃 #T5
 *   继续 #W2
 */
export function parseControlCommand(raw: string): ControlCommand | undefined {
  const text = raw
    .replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0))
    .replace(/＃/g, '#')
    .replace(/，/g, ',')
    .trim()
  if (!text) return undefined
  const rawBody = text.startsWith('/') ? text.slice(1).trim() : text
  // 兼容 Telegram 群聊斜杠命令自动附加的 @BotUsername（例如 `/status@MyBot` 或 `/merge@MyBot #T1`）
  const body = rawBody.replace(/^([A-Za-z_]+)@[A-Za-z0-9_]{3,64}(?=\s|$)/, '$1')

  if (/^(?:状态|待办|status)$/iu.test(body)) {
    return { kind: 'status' }
  }

  const answerMatch = body.match(/^(?:回答|答复|reply)\s+#?([A-Za-z0-9_-]{2,40})[\s:：]+([\s\S]+)$/iu)
  if (answerMatch) {
    const ans = answerMatch[2]!.trim()
    if (!ans) return undefined
    return { kind: 'answer', target: normalizeRef(answerMatch[1]!), answer: ans }
  }

  const dispatchMatch = body.match(/^(?:派发|dispatch)\s+(.+)$/iu)
  if (dispatchMatch) {
    const arg = dispatchMatch[1]!.trim()
    if (/^(?:全部|所有|all)$/iu.test(arg)) return { kind: 'dispatch', selection: 'all' }
    if (/^\d+(?:\s*[,、\s]\s*\d+)*$/.test(arg)) {
      const nums = [
        ...new Set(
          arg
            .split(/[,、\s]+/)
            .map((n) => Number(n))
            .filter((n) => Number.isInteger(n) && n >= 1),
        ),
      ]
      if (nums.length > 0) return { kind: 'dispatch', selection: nums }
    }
    return undefined
  }

  const mergeMatch = body.match(/^(?:合并|merge)\s+#?([A-Za-z0-9_-]{2,40})$/iu)
  if (mergeMatch) return { kind: 'merge', target: normalizeRef(mergeMatch[1]!) }

  const discardMatch = body.match(/^(?:丢弃|放弃|discard)\s+#?([A-Za-z0-9_-]{2,40})$/iu)
  if (discardMatch) return { kind: 'discard', target: normalizeRef(discardMatch[1]!) }

  const continueMatch = body.match(/^(?:继续|放行|continue)\s+#?([A-Za-z0-9_-]{2,40})$/iu)
  if (continueMatch) return { kind: 'continue_workflow', target: normalizeRef(continueMatch[1]!) }

  return undefined
}

export const CONTROL_HELP_TEXT = [
  '可用远程控场指令：',
  '• 状态 — 列出待回答工位、待审阅工位与待确认工作流',
  '• 回答 #T1 <你的答复> — 回复工位提问并自动续跑',
  '• 派发 全部（或 派发 1,3）— 将最新会议提取的行动项派给工位',
  '• 合并 #T1 / 丢弃 #T1 — 预检无冲突后远程合并或丢弃沙箱工位',
  '• 继续 #W1 — 放行工作流派发门或审阅门',
].join('\n')

export type RemoteControllerDeps = {
  data: DataDir
  tasks: TaskStore
  queue: TaskQueue
  workflows: WorkflowStore
  workflowRunner: WorkflowRunner
  defaultExecutor?: () => Promise<string> | string
  onTaskChanged?: (roomId: string, task: Task) => void
  onSystemMessage?: (roomId: string, message: Message) => void
  now?: () => Date
}

export class RemoteController {
  private nextTaskSeq = 1
  private nextWfSeq = 1
  private readonly taskIdToCode = new Map<string, string>()
  private readonly codeToTaskId = new Map<string, string>()
  private readonly wfIdToCode = new Map<string, string>()
  private readonly codeToWfId = new Map<string, string>()
  private readonly notifiedKeys = new Set<string>()

  constructor(private readonly deps: RemoteControllerDeps) {}

  taskCode(taskId: string): string {
    let code = this.taskIdToCode.get(taskId)
    if (!code) {
      code = `T${this.nextTaskSeq++}`
      this.taskIdToCode.set(taskId, code)
      this.codeToTaskId.set(code, taskId)
    }
    return code
  }

  workflowCode(runId: string): string {
    let code = this.wfIdToCode.get(runId)
    if (!code) {
      code = `W${this.nextWfSeq++}`
      this.wfIdToCode.set(runId, code)
      this.codeToWfId.set(code, runId)
    }
    return code
  }

  private async resolveTask(ref: string): Promise<Task | undefined> {
    const mapped = this.codeToTaskId.get(ref.toUpperCase())
    if (mapped) {
      const found = await this.deps.tasks.findTask(mapped)
      if (found) return found
    }
    const lower = ref.toLowerCase()
    for (const room of await this.deps.data.listRooms()) {
      for (const t of await this.deps.tasks.listTasks(room.id)) {
        this.taskCode(t.id)
        if (t.id.toLowerCase() === lower || t.id.toLowerCase().startsWith(lower)) return t
      }
    }
    const afterAssign = this.codeToTaskId.get(ref.toUpperCase())
    return afterAssign ? this.deps.tasks.findTask(afterAssign) : undefined
  }

  private async resolveWorkflowRun(ref: string): Promise<WorkflowRun | undefined> {
    const mapped = this.codeToWfId.get(ref.toUpperCase())
    const allRuns = await this.deps.workflows.listRuns()
    if (mapped) {
      const found = allRuns.find((r) => r.id === mapped)
      if (found) return found
    }
    const lower = ref.toLowerCase()
    for (const r of allRuns) {
      this.workflowCode(r.id)
      if (r.id.toLowerCase() === lower || r.id.toLowerCase().startsWith(lower)) return r
    }
    const afterAssign = this.codeToWfId.get(ref.toUpperCase())
    return afterAssign ? allRuns.find((r) => r.id === afterAssign) : undefined
  }

  private async appendAudit(roomId: string, text: string): Promise<void> {
    const room = await this.deps.data.getRoom(roomId)
    if (!room) return
    const msg = await this.deps.data.appendMessage(roomId, {
      roomId,
      turnId: room.currentTurnId,
      senderType: 'system',
      senderName: '系统',
      content: text,
    })
    this.deps.onSystemMessage?.(roomId, msg)
  }

  /** 生成工位提问 / 待审阅的主动推送通知（同一状态变化只推送一次） */
  async buildTaskPushNotice(task: Task): Promise<string | undefined> {
    if (task.status !== 'needs_input' && task.status !== 'needs_review') return undefined
    const dedupKey = `task:${task.id}:${task.status}:${task.runs.length}`
    if (this.notifiedKeys.has(dedupKey)) return undefined
    this.notifiedKeys.add(dedupKey)
    const code = this.taskCode(task.id)
    const room = await this.deps.data.getRoom(task.roomId)
    const roomLabel = room ? `（${room.title}）` : ''
    if (task.status === 'needs_input') {
      return [
        `【工位待你回答 · #${code}】${task.title}${roomLabel}`,
        task.result?.questions?.trim() || '（请查看工位提问）',
        `回复指令：回答 #${code} <你的答复>`,
      ].join('\n')
    }
    const stat = task.result?.diffStat
    const statText = stat ? `（${stat.files} 文件 +${stat.insertions}/-${stat.deletions}）` : ''
    return [
      `【工位待你审阅 · #${code}】${task.title}${statText}${roomLabel}`,
      ...(task.result?.summary ? [task.result.summary.trim().slice(0, 200)] : []),
      task.policy === 'full' ? '该任务为全权限档，请回到桌面或网页端审阅代码后合并。' : `回复指令：合并 #${code}  或  丢弃 #${code}`,
    ].join('\n')
  }

  /** 生成工作流派发门 / 审阅门的主动推送通知（同一阶段只推送一次） */
  async buildWorkflowPushNotice(run: WorkflowRun): Promise<string | undefined> {
    if (run.status !== 'waiting_approval') return undefined
    const dedupKey = `wf:${run.id}:${run.phase}:${run.status}`
    if (this.notifiedKeys.has(dedupKey)) return undefined
    this.notifiedKeys.add(dedupKey)
    const code = this.workflowCode(run.id)
    const gateLabel = run.phase === 'review' ? '审阅门' : '派发门'
    const lines = [`【工作流待你确认 · #${code}】${run.workflowName}（停在${gateLabel}）`]
    if (run.phase !== 'review' && run.roomId) {
      const extracts = await listRoomExtracts(this.deps.data, run.roomId)
      const latest = extracts[0]
      if (latest && latest.action_items.length > 0) {
        lines.push(...latest.action_items.slice(0, 6).map((item, idx) => `${idx + 1}. ${item.title}`))
        lines.push(`回复指令：派发 全部（或 派发 1,2）后发送 继续 #${code}`)
        return lines.join('\n')
      }
    }
    lines.push(`回复指令：继续 #${code}`)
    return lines.join('\n')
  }

  async execute(cmd: ControlCommand, ctx: { roomId?: string; platformLabel?: string } = {}): Promise<string> {
    const via = ctx.platformLabel ? `${ctx.platformLabel}远程控场` : '远程控场'
    switch (cmd.kind) {
      case 'status':
        return this.handleStatus(ctx.roomId)
      case 'answer':
        return this.handleAnswer(cmd.target, cmd.answer, via)
      case 'dispatch':
        return this.handleDispatch(cmd.selection, ctx.roomId, via)
      case 'merge':
        return this.handleMerge(cmd.target, via)
      case 'discard':
        return this.handleDiscard(cmd.target, via)
      case 'continue_workflow':
        return this.handleContinueWorkflow(cmd.target, via)
    }
  }

  private async handleStatus(scopeRoomId?: string): Promise<string> {
    const rooms = scopeRoomId
      ? [await this.deps.data.getRoom(scopeRoomId)].filter((r): r is NonNullable<typeof r> => Boolean(r))
      : await this.deps.data.listRooms()

    const lines: string[] = []
    for (const room of rooms) {
      const tasks = await this.deps.tasks.listTasks(room.id)
      for (const t of tasks) {
        if (t.status === 'needs_input') {
          const code = this.taskCode(t.id)
          lines.push(`• [#${code} 待回答] ${t.title}（${room.title}）：${(t.result?.questions ?? '').replace(/\s+/g, ' ').slice(0, 80)}`)
        } else if (t.status === 'needs_review') {
          const code = this.taskCode(t.id)
          const st = t.result?.diffStat
          lines.push(`• [#${code} 待审阅] ${t.title}（${room.title}${st ? `，+${st.insertions}/-${st.deletions}` : ''}）`)
        } else if (t.status === 'running') {
          const code = this.taskCode(t.id)
          lines.push(`• [#${code} 执行中] ${t.title}（${room.title}）`)
        }
      }
    }

    const wfRuns = (await this.deps.workflows.listRuns()).filter(
      (r) => (!scopeRoomId || r.roomId === scopeRoomId) && (r.status === 'waiting_approval' || r.status === 'waiting_input'),
    )
    for (const r of wfRuns) {
      const code = this.workflowCode(r.id)
      const label = r.status === 'waiting_approval' ? `待确认·${r.phase === 'review' ? '审阅门' : '派发门'}` : '待回答'
      lines.push(`• [#${code} 工作流${label}] ${r.workflowName}`)
    }

    if (lines.length === 0) return '当前没有待你处理的工位提问、待审阅代码或工作流确认门。'
    return ['当前待办与活跃事项：', ...lines].join('\n')
  }

  private async handleAnswer(target: string, answer: string, via: string): Promise<string> {
    const task = await this.resolveTask(target)
    if (!task) return `未找到编号为 #${target} 的任务，可发送「状态」查看有效编号。`
    if (task.status !== 'needs_input') {
      return `任务 #${this.taskCode(task.id)}「${task.title}」当前状态是 ${task.status}，不在等待回答。`
    }
    await this.deps.queue.answer(task.id, answer)
    await this.appendAudit(task.roomId, `（通过${via}回答了工位 #${this.taskCode(task.id)}「${task.title}」的提问）`)
    return `✓ 已将你的回答送回 #${this.taskCode(task.id)}「${task.title}」继续执行。`
  }

  private async handleDispatch(selection: 'all' | number[], scopeRoomId: string | undefined, via: string): Promise<string> {
    let targetRoomId = scopeRoomId
    if (!targetRoomId) {
      const rooms = await this.deps.data.listRooms()
      for (const r of rooms) {
        const exs = await listRoomExtracts(this.deps.data, r.id)
        if (exs.length > 0 && exs[0]!.action_items.length > 0) {
          targetRoomId = r.id
          break
        }
      }
    }
    if (!targetRoomId) return '没有找到包含待派发行动项的会议记录。'
    const room = await this.deps.data.getRoom(targetRoomId)
    if (!room) return '目标房间不存在。'

    const extracts = await listRoomExtracts(this.deps.data, room.id)
    const latest = extracts[0]
    if (!latest || latest.action_items.length === 0) return `房间「${room.title}」还没有提取出可派发的行动项。`

    const existingTasks = await this.deps.tasks.listTasks(room.id)
    const alreadyDispatched = new Set(
      existingTasks.filter((t) => t.sessionId === latest.sessionId && t.sourceItemId).map((t) => t.sourceItemId!),
    )

    const items =
      selection === 'all'
        ? latest.action_items
        : selection.map((idx) => latest.action_items[idx - 1]).filter((x): x is NonNullable<typeof x> => Boolean(x))

    if (items.length === 0) {
      return `序号超出范围：最新一轮共有 ${latest.action_items.length} 条行动项（1–${latest.action_items.length}）。`
    }

    const freshItems = items.filter((item) => !alreadyDispatched.has(item.id))
    if (freshItems.length === 0) return '所选行动项此前已经全部派发过了。'

    const personas = new Map((await this.deps.data.listPersonas()).map((p) => [p.id, p]))
    const fallbackExec = room.workspace ? (await this.deps.defaultExecutor?.()) || 'claude' : 'human'
    const drafts: TaskDraft[] = freshItems.map((item) => {
      const personaExec = item.ownerPersonaId ? personas.get(item.ownerPersonaId)?.defaultExecutor : undefined
      const executor = !room.workspace ? 'human' : (personaExec ?? fallbackExec)
      return {
        sessionId: latest.sessionId,
        sourceItemId: item.id,
        title: item.title,
        description: item.description,
        ownerPersonaId: item.ownerPersonaId,
        executor,
        policy: 'sandbox',
        ...(item.depends_on?.length ? { dependsOn: item.depends_on } : {}),
        ...(item.target_files?.length ? { targetFiles: item.target_files } : {}),
      }
    })

    const created = await this.deps.queue.enqueue(room.id, drafts)
    const summaryList = created.map((t) => `#${this.taskCode(t.id)} ${t.title}（${t.executor}）`)
    await this.appendAudit(room.id, `（通过${via}派发了 ${created.length} 项任务：${created.map((t) => t.title).join('、')}）`)
    return [`✓ 已在「${room.title}」派发 ${created.length} 项任务：`, ...summaryList.map((s) => `• ${s}`)].join('\n')
  }

  private async handleMerge(target: string, via: string): Promise<string> {
    const task = await this.resolveTask(target)
    if (!task) return `未找到编号为 #${target} 的任务，可发送「状态」查看有效编号。`
    const code = this.taskCode(task.id)
    if (task.status !== 'needs_review') {
      return `任务 #${code}「${task.title}」当前状态是 ${task.status}，只有待审阅（needs_review）的任务能合并。`
    }
    if (task.policy === 'full') {
      return `拒绝远程合并：任务 #${code}「${task.title}」为全权限档（full），安全护栏要求在桌面或网页端人工审阅后再合并。`
    }
    const room = await this.deps.data.getRoom(task.roomId)
    if (!room) return '任务所属房间已不存在。'

    const siblings = await this.deps.tasks.listTasks(room.id)
    const precheck = await checkTaskMerge(task, room, siblings, { tasks: this.deps.tasks, now: this.deps.now })
    if (precheck.dirtyWorkspace) {
      return `无法合并 #${code}：主工作目录存在未提交改动，请先在主目录提交或暂存（stash）。`
    }
    if (precheck.supported && precheck.clean === false) {
      return `已拦截合并 #${code}：预检发现与主分支存在冲突（${precheck.conflictFiles.join('、') || '存在冲突文件'}），工作区保持干净未改动。`
    }

    const out = await mergeTask(task, room, { tasks: this.deps.tasks, now: this.deps.now })
    this.deps.onTaskChanged?.(room.id, out.task)
    await this.appendAudit(room.id, `（通过${via}批准合并任务 #${code}「${task.title}」${out.sha ? ` · ${out.sha.slice(0, 8)}` : ''}）`)
    return `✓ 已合并 #${code}「${task.title}」${out.sha ? `（提交 ${out.sha.slice(0, 8)}）` : ''}。`
  }

  private async handleDiscard(target: string, via: string): Promise<string> {
    const task = await this.resolveTask(target)
    if (!task) return `未找到编号为 #${target} 的任务，可发送「状态」查看有效编号。`
    const code = this.taskCode(task.id)
    if (task.status !== 'needs_review' && task.status !== 'failed') {
      return `任务 #${code}「${task.title}」当前状态是 ${task.status}，不能丢弃。`
    }
    const room = await this.deps.data.getRoom(task.roomId)
    if (!room) return '任务所属房间已不存在。'
    const discarded = await discardTask(task, room, { tasks: this.deps.tasks, now: this.deps.now })
    this.deps.onTaskChanged?.(room.id, discarded)
    await this.appendAudit(
      room.id,
      `（通过${via}丢弃了任务 #${code}「${task.title}」${discarded.discardTag ? `，保留标签 ${discarded.discardTag}` : ''}）`,
    )
    return `✓ 已丢弃 #${code}「${task.title}」${discarded.discardTag ? `（保留标签：${discarded.discardTag}）` : ''}。`
  }

  private async handleContinueWorkflow(target: string, via: string): Promise<string> {
    const run = await this.resolveWorkflowRun(target)
    if (!run) return `未找到编号为 #${target} 的工作流运行，可发送「状态」查看有效编号。`
    const code = this.workflowCode(run.id)
    if (run.status !== 'waiting_approval') {
      return `工作流 #${code}「${run.workflowName}」当前状态是 ${run.status}，不在等待确认。`
    }
    await this.deps.workflowRunner.continueRun(run.id)
    if (run.roomId) {
      await this.appendAudit(run.roomId, `（通过${via}放行了工作流 #${code}「${run.workflowName}」确认门）`)
    }
    return `✓ 已放行工作流 #${code}「${run.workflowName}」继续运行。`
  }
}
