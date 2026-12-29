// 公司级 Token 与模型/岗位/执行者/房间多维用量统计（v0.6 M4）：
// 直接聚合已落盘的房间轮次、岗位发言 usage 与编码任务结果，零额外存储开销。
import type { CompanyBudgetGuard } from '../engine/types.js'
import type { DataDir } from './data-dir.js'
import type { TaskStore } from './task-store.js'

export type DailyBudgetSummary = {
  todayTokens: number
  dailyTokenLimit: number
  warnThresholdPercent: number
  allowManualOverride: boolean
  status: 'unlimited' | 'ok' | 'warning' | 'exceeded'
}

export type CompanyUsageReport = {
  windowDays: number | null
  totals: {
    totalTokens: number
    todayTokens: number
    discussionTokens: number
    promptTokens: number
    completionTokens: number
    taskTokens: number
    speeches: number
    turns: number
    tasks: number
  }
  dailyBudget?: DailyBudgetSummary
  byModel: Array<{
    model: string
    calls: number
    promptTokens: number
    completionTokens: number
    totalTokens: number
  }>
  byPersona: Array<{
    personaId: string
    name: string
    title: string
    speeches: number
    totalTokens: number
  }>
  byExecutor: Array<{
    executor: string
    tasks: number
    totalTokens: number
    durationMs: number
  }>
  byRoom: Array<{
    roomId: string
    roomTitle: string
    turns: number
    speeches: number
    tasks: number
    totalTokens: number
    updatedAt: string
  }>
}

export type ComputeUsageArgs = {
  data: DataDir
  tasks: TaskStore
  days?: number
  now?: () => Date
}

export async function computeCompanyUsage(args: ComputeUsageArgs): Promise<CompanyUsageReport> {
  const windowDays = args.days && args.days > 0 ? Math.floor(args.days) : null
  const nowDate = (args.now ?? (() => new Date()))()
  const nowMs = nowDate.getTime()
  const cutoffMs = windowDays !== null ? nowMs - windowDays * 86_400_000 : null
  const todayStartMs = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()).getTime()

  const inWindow = (iso: string | undefined): boolean => {
    if (cutoffMs === null) return true
    if (!iso) return false
    const ts = Date.parse(iso)
    return !Number.isNaN(ts) && ts >= cutoffMs
  }
  const isToday = (iso: string | undefined): boolean => {
    if (!iso) return false
    const ts = Date.parse(iso)
    return !Number.isNaN(ts) && ts >= todayStartMs
  }

  const [rooms, personas] = await Promise.all([
    args.data.listRooms(),
    args.data.listPersonas(),
  ])
  const personaMap = new Map(personas.map((p) => [p.id, p]))

  const perRoom = await Promise.all(
    rooms.map(async (room) => {
      const [turns, messages, roomTasks] = await Promise.all([
        args.data.listTurns(room.id),
        args.data.readMessages(room.id),
        args.tasks.listTasks(room.id),
      ])
      return { room, turns, messages, roomTasks }
    }),
  )

  let discussionTokens = 0
  let promptTokens = 0
  let completionTokens = 0
  let taskTokens = 0
  let todayTokens = 0
  let totalSpeeches = 0
  let totalTurns = 0
  let totalTasks = 0

  const modelAcc = new Map<
    string,
    { model: string; calls: number; promptTokens: number; completionTokens: number; totalTokens: number }
  >()
  const personaAcc = new Map<
    string,
    { personaId: string; name: string; title: string; speeches: number; totalTokens: number }
  >()
  const executorAcc = new Map<
    string,
    { executor: string; tasks: number; totalTokens: number; durationMs: number }
  >()
  const roomRows: CompanyUsageReport['byRoom'] = []

  const addModel = (modelName: string, pTok: number, cTok: number, totTok: number) => {
    const key = modelName.trim() || '未标记模型'
    const cur = modelAcc.get(key) ?? {
      model: key,
      calls: 0,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
    }
    cur.calls += 1
    cur.promptTokens += pTok
    cur.completionTokens += cTok
    cur.totalTokens += totTok
    modelAcc.set(key, cur)
  }

  for (const { room, turns, messages, roomTasks } of perRoom) {
    let roomTurns = 0
    let roomSpeeches = 0
    let roomTaskCount = 0
    let roomTotalTokens = 0

    for (const t of turns) {
      if (inWindow(t.startedAt)) {
        roomTurns += 1
        totalTurns += 1
      }
    }

    for (const m of messages) {
      if (m.kind === 'failed_step' || m.kind === 'digest') continue
      if (m.senderType !== 'persona' && m.senderType !== 'moderator') continue
      const pTok = m.usage?.prompt ?? 0
      const cTok = m.usage ? m.usage.completion : Math.ceil(m.content.length / 2)
      const msgTokens = pTok + cTok
      if (isToday(m.createdAt)) todayTokens += msgTokens
      if (!inWindow(m.createdAt)) continue

      totalSpeeches += 1
      roomSpeeches += 1
      promptTokens += pTok
      completionTokens += cTok
      discussionTokens += msgTokens
      roomTotalTokens += msgTokens

      addModel(m.model || '未标记模型', pTok, cTok, msgTokens)

      if (m.senderType === 'persona') {
        const pid = m.senderId || `name:${m.senderName}`
        const known = m.senderId ? personaMap.get(m.senderId) : undefined
        const cur = personaAcc.get(pid) ?? {
          personaId: pid,
          name: known?.name ?? m.senderName,
          title: known?.title ?? '',
          speeches: 0,
          totalTokens: 0,
        }
        cur.speeches += 1
        cur.totalTokens += msgTokens
        personaAcc.set(pid, cur)
      }
    }

    for (const task of roomTasks) {
      if (task.executor === 'human') continue
      const tkTokens = task.result?.tokens ?? 0
      const tkDuration = task.result?.durationMs ?? 0
      if (isToday(task.updatedAt)) todayTokens += tkTokens
      if (!inWindow(task.updatedAt)) continue

      totalTasks += 1
      roomTaskCount += 1
      taskTokens += tkTokens
      roomTotalTokens += tkTokens

      const exCur = executorAcc.get(task.executor) ?? {
        executor: task.executor,
        tasks: 0,
        totalTokens: 0,
        durationMs: 0,
      }
      exCur.tasks += 1
      exCur.totalTokens += tkTokens
      exCur.durationMs += tkDuration
      executorAcc.set(task.executor, exCur)

      if (task.model && tkTokens > 0) {
        addModel(task.model, 0, tkTokens, tkTokens)
      }
    }

    if (roomTurns > 0 || roomSpeeches > 0 || roomTaskCount > 0 || roomTotalTokens > 0) {
      roomRows.push({
        roomId: room.id,
        roomTitle: room.title,
        turns: roomTurns,
        speeches: roomSpeeches,
        tasks: roomTaskCount,
        totalTokens: roomTotalTokens,
        updatedAt: room.updatedAt,
      })
    }
  }

  const byModel = [...modelAcc.values()].sort(
    (a, b) => b.totalTokens - a.totalTokens || b.calls - a.calls || a.model.localeCompare(b.model),
  )
  const byPersona = [...personaAcc.values()].sort(
    (a, b) => b.totalTokens - a.totalTokens || b.speeches - a.speeches,
  )
  const byExecutor = [...executorAcc.values()].sort(
    (a, b) => b.totalTokens - a.totalTokens || b.tasks - a.tasks,
  )
  const byRoom = roomRows
    .sort((a, b) => b.totalTokens - a.totalTokens || b.speeches - a.speeches)
    .slice(0, 20)

  return {
    windowDays,
    totals: {
      totalTokens: discussionTokens + taskTokens,
      todayTokens,
      discussionTokens,
      promptTokens,
      completionTokens,
      taskTokens,
      speeches: totalSpeeches,
      turns: totalTurns,
      tasks: totalTasks,
    },
    byModel,
    byPersona,
    byExecutor,
    byRoom,
  }
}

export function summarizeDailyBudget(todayTokens: number, guard: CompanyBudgetGuard): DailyBudgetSummary {
  const limit = guard.dailyTokenLimit
  let status: DailyBudgetSummary['status'] = 'unlimited'
  if (limit > 0) {
    const warnAt = Math.floor((limit * guard.warnThresholdPercent) / 100)
    if (todayTokens >= limit) status = 'exceeded'
    else if (todayTokens >= warnAt) status = 'warning'
    else status = 'ok'
  }
  return {
    todayTokens,
    dailyTokenLimit: limit,
    warnThresholdPercent: guard.warnThresholdPercent,
    allowManualOverride: guard.allowManualOverride,
    status,
  }
}

/**
 * 评估公司每日 Token 预算护栏（v1.3）：
 * - 当未设置上限（dailyTokenLimit <= 0）时始终放行；
 * - 当今日累计消耗已达上限：
 *   - 自动触发（群聊自动开会、定时 Cron / Webhook 工作流）一律熔断拦截；
 *   - 手动触发（界面点开始讨论）默认拦截提示，若开启 allowManualOverride 且传入 force=true 则放行。
 */
export async function evaluateDailyBudget(args: {
  data: DataDir
  tasks: TaskStore
  trigger: 'manual' | 'auto'
  force?: boolean
  now?: () => Date
}): Promise<DailyBudgetSummary & { blocked: boolean; reason?: string }> {
  const settings = await args.data.readSettings()
  const guard = settings.budget
  if (!guard || guard.dailyTokenLimit <= 0) {
    return {
      todayTokens: 0,
      dailyTokenLimit: 0,
      warnThresholdPercent: guard?.warnThresholdPercent ?? 80,
      allowManualOverride: guard?.allowManualOverride ?? true,
      status: 'unlimited',
      blocked: false,
    }
  }
  const usage = await computeCompanyUsage({ data: args.data, tasks: args.tasks, days: 2, now: args.now })
  const summary = summarizeDailyBudget(usage.totals.todayTokens, guard)
  if (summary.status !== 'exceeded') {
    return { ...summary, blocked: false }
  }
  const overridden = args.trigger === 'manual' && Boolean(args.force) && guard.allowManualOverride
  if (overridden) {
    return { ...summary, blocked: false }
  }
  const usedStr = summary.todayTokens.toLocaleString('zh-CN')
  const limitStr = summary.dailyTokenLimit.toLocaleString('zh-CN')
  const reason =
    args.trigger === 'auto'
      ? `已触发本公司每日 Token 预算熔断（今日已用 ${usedStr} / 上限 ${limitStr} tok），自动任务已暂停`
      : guard.allowManualOverride
        ? `今日 Token 消耗已达本公司预算上限（${usedStr} / ${limitStr} tok）。你可在「用量账本」上调预算，或选择本轮强制放行`
        : `今日 Token 消耗已达本公司硬性预算上限（${usedStr} / ${limitStr} tok），请前往「用量账本」调整每日预算后再开启讨论`
  return { ...summary, blocked: true, reason }
}
