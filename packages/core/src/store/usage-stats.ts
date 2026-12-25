// 公司级 Token 与模型/岗位/执行者/房间多维用量统计（v0.6 M4）：
// 直接聚合已落盘的房间轮次、岗位发言 usage 与编码任务结果，零额外存储开销。
import type { DataDir } from './data-dir.js'
import type { TaskStore } from './task-store.js'

export type CompanyUsageReport = {
  windowDays: number | null
  totals: {
    totalTokens: number
    discussionTokens: number
    promptTokens: number
    completionTokens: number
    taskTokens: number
    speeches: number
    turns: number
    tasks: number
  }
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
  const nowMs = (args.now ?? (() => new Date()))().getTime()
  const cutoffMs = windowDays !== null ? nowMs - windowDays * 86_400_000 : null

  const inWindow = (iso: string | undefined): boolean => {
    if (cutoffMs === null) return true
    if (!iso) return false
    const ts = Date.parse(iso)
    return !Number.isNaN(ts) && ts >= cutoffMs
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
      if (!inWindow(m.createdAt)) continue

      const pTok = m.usage?.prompt ?? 0
      const cTok = m.usage ? m.usage.completion : Math.ceil(m.content.length / 2)
      const msgTokens = pTok + cTok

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
      if (!inWindow(task.updatedAt)) continue

      const tkTokens = task.result?.tokens ?? 0
      const tkDuration = task.result?.durationMs ?? 0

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
