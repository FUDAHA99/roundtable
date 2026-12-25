// 公司总控台聚合接口：单次请求返回待你拍板（Inbox）、进行中态势、近期决议，以及驱动虚拟办公室（studio）与四阶决策泳道（pipeline）的实时数据。
import type { Hono } from 'hono'
import { summarizeRunEvents, type TaskLiveProgress } from '@roundtable/core/executor/progress'
import type { Task } from '@roundtable/core/executor/types'
import { listRoomExtracts } from '@roundtable/core/engine/session'
import { COMPANY_PREFIX as P, rt, type CompanyEnv } from '../company-context.js'

export type InboxItem = {
  id: string
  kind: 'task_input' | 'task_review' | 'bridge_approval' | 'workflow_approval' | 'room_paused'
  title: string
  subtitle: string
  detail?: string
  roomId?: string
  roomTitle?: string
  taskId?: string
  updatedAt: string
}

function preview(text: string | undefined, max = 120): string | undefined {
  if (!text) return undefined
  const flat = text.replace(/\s+/g, ' ').trim()
  if (!flat) return undefined
  const cps = [...flat]
  return cps.length > max ? cps.slice(0, max).join('') + '…' : flat
}

function cleanQuote(text: string | undefined, max = 26): string | undefined {
  if (!text) return undefined
  const stripped = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*_`~[\]()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!stripped) return undefined
  const cps = [...stripped]
  return cps.length > max ? cps.slice(0, max).join('') + '…' : stripped
}

const DESK_PRIORITY: Record<Task['status'], number> = {
  running: 0,
  needs_review: 1,
  needs_input: 2,
  queued: 3,
  failed: 4,
  merged: 5,
  done: 6,
  todo: 7,
  cancelled: 8,
  discarded: 9,
}

export function registerOverviewRoutes(app: Hono<CompanyEnv>): void {
  app.get(`${P}/overview`, async (c) => {
    const runtime = rt(c)
    const [rooms, workflows, workflowRuns] = await Promise.all([
      runtime.data.listRooms(),
      runtime.workflows.list(),
      runtime.workflows.listRuns(),
    ])
    const roomTitleById = new Map(rooms.map((r) => [r.id, r.title]))

    const inbox: InboxItem[] = []
    const activeRooms = rooms
      .filter((r) => r.status === 'running' || r.status === 'converging' || r.status === 'extracting')
      .map((r) => ({ id: r.id, title: r.title, status: r.status, topic: r.topic, updatedAt: r.updatedAt }))

    for (const room of rooms) {
      if (room.status === 'paused') {
        inbox.push({
          id: `room-paused:${room.id}`,
          kind: 'room_paused',
          title: room.title,
          subtitle: '讨论已暂停，等待你补充想法或点击继续',
          detail: preview(room.topic),
          roomId: room.id,
          roomTitle: room.title,
          updatedAt: room.updatedAt,
        })
      }
    }

    const activeTasks: Array<{
      id: string
      roomId: string
      roomTitle: string
      title: string
      executor: string
      status: 'queued' | 'running'
      updatedAt: string
    }> = []

    const allAgentTasks: Array<{ task: Task; roomTitle: string; workspacePath?: string }> = []

    const perRoomResults = await Promise.all(
      rooms.map(async (room) => {
        const hasBinding = Boolean(runtime.bridge.bindingForRoom(room.id))
        const [tasks, outbox, extracts] = await Promise.all([
          runtime.tasks.listTasks(room.id),
          hasBinding ? runtime.bridge.listOutbox(room.id) : Promise.resolve([]),
          listRoomExtracts(runtime.data, room.id),
        ])
        return { room, tasks, outbox, extracts }
      }),
    )

    const allExtracts: Array<{
      sessionId: string
      roomId: string
      roomTitle: string
      summary: string
      decisionsCount: number
      actionItemsCount: number
      extractedAt: string
    }> = []

    for (const { room, tasks, outbox, extracts } of perRoomResults) {
      for (const task of tasks) {
        if (task.executor !== 'human') {
          allAgentTasks.push({ task, roomTitle: room.title, workspacePath: room.workspace?.path })
        }
        if (task.status === 'queued' || task.status === 'running') {
          activeTasks.push({
            id: task.id,
            roomId: room.id,
            roomTitle: room.title,
            title: task.title,
            executor: task.executor,
            status: task.status,
            updatedAt: task.updatedAt,
          })
        } else if (task.status === 'needs_input') {
          inbox.push({
            id: `task-input:${task.id}`,
            kind: 'task_input',
            title: task.title,
            subtitle: `任务等待你回答问题 · ${room.title}`,
            detail: preview(task.result?.questions),
            roomId: room.id,
            roomTitle: room.title,
            taskId: task.id,
            updatedAt: task.updatedAt,
          })
        } else if (task.status === 'needs_review') {
          const stat = task.result?.diffStat
          const diffInfo = stat ? `${stat.files} 个文件（+${stat.insertions} / -${stat.deletions}）` : undefined
          inbox.push({
            id: `task-review:${task.id}`,
            kind: 'task_review',
            title: task.title,
            subtitle: `任务已完成待审阅 · ${room.title}`,
            detail: diffInfo ?? preview(task.result?.summary),
            roomId: room.id,
            roomTitle: room.title,
            taskId: task.id,
            updatedAt: task.updatedAt,
          })
        }
      }

      for (const item of outbox) {
        if (item.status === 'pending_approval') {
          inbox.push({
            id: `outbox:${item.id}`,
            kind: 'bridge_approval',
            title: `群聊对外回复待确认 · ${room.title}`,
            subtitle: '确认或编辑后才会发往飞书 / 企业微信群',
            detail: preview(item.text),
            roomId: room.id,
            roomTitle: room.title,
            updatedAt: item.updatedAt,
          })
        }
      }

      for (const ex of extracts) {
        allExtracts.push({
          sessionId: ex.sessionId,
          roomId: room.id,
          roomTitle: room.title,
          summary: ex.summary,
          decisionsCount: ex.decisions.length,
          actionItemsCount: ex.action_items.length,
          extractedAt: ex.extracted_at,
        })
      }
    }

    for (const run of workflowRuns) {
      if (run.status === 'waiting_approval' || run.status === 'waiting_input') {
        const rTitle = roomTitleById.get(run.roomId)
        inbox.push({
          id: `wf-run:${run.id}`,
          kind: 'workflow_approval',
          title: run.workflowName || '工作流运行',
          subtitle: run.status === 'waiting_approval'
            ? `工作流停在「${run.phase === 'review' ? '审阅门' : '派发门'}」等你确认`
            : '工作流中的任务正在等待你回答问题',
          roomId: run.roomId,
          roomTitle: rTitle,
          updatedAt: run.startedAt,
        })
      }
    }

    inbox.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    activeTasks.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    allExtracts.sort((a, b) => b.extractedAt.localeCompare(a.extractedAt))

    // 虚拟办公室（Studio）：挑选中央圆桌议事厅焦点房间，并提取在座角色最新发言微气泡
    const roomsByRecency = [...rooms].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    const featured =
      roomsByRecency.find((r) => r.status === 'running' || r.status === 'converging' || r.status === 'extracting') ??
      roomsByRecency.find((r) => r.status === 'paused') ??
      roomsByRecency[0] ??
      null

    let featuredRoom = null
    if (featured) {
      const seatQuotes: Record<string, string> = {}
      let lastSpeakerId: string | undefined
      const msgs = await runtime.data.readMessages(featured.id).catch(() => [])
      for (const m of msgs) {
        if ((m.senderType === 'persona' || m.senderType === 'moderator') && m.senderId) {
          const q = cleanQuote(m.content)
          if (q) seatQuotes[m.senderId] = q
          lastSpeakerId = m.senderId
        }
      }
      featuredRoom = {
        id: featured.id,
        title: featured.title,
        status: featured.status,
        topic: featured.topic,
        personaIds: featured.personaIds,
        moderatorPersonaId: featured.moderatorPersonaId,
        deciderPersonaId: featured.deciderPersonaId,
        lastSpeakerId,
        seatQuotes,
        updatedAt: featured.updatedAt,
      }
    }

    // 研发隔离工位与泳道任务编排
    allAgentTasks.sort((a, b) => {
      const pa = DESK_PRIORITY[a.task.status] ?? 9
      const pb = DESK_PRIORITY[b.task.status] ?? 9
      if (pa !== pb) return pa - pb
      return b.task.updatedAt.localeCompare(a.task.updatedAt)
    })
    // 计算同一工作区并行/待审阅任务之间的改动文件重叠提示
    const activeReviewEntries = allAgentTasks.filter(
      (e) => (e.task.status === 'needs_review' || e.task.status === 'running' || e.task.status === 'needs_input') && !e.task.inPlace,
    )
    const overlapMap = new Map<string, string[]>()
    for (const entry of activeReviewEntries) {
      const myFiles = entry.task.result?.changedFiles ?? []
      if (myFiles.length === 0) continue
      const mySet = new Set(myFiles)
      const shared = new Set<string>()
      for (const other of activeReviewEntries) {
        if (other.task.id === entry.task.id) continue
        const sameWs = entry.workspacePath
          ? other.workspacePath === entry.workspacePath
          : other.task.roomId === entry.task.roomId
        if (!sameWs) continue
        for (const f of other.task.result?.changedFiles ?? []) {
          if (mySet.has(f)) shared.add(f)
        }
      }
      if (shared.size > 0) overlapMap.set(entry.task.id, [...shared])
    }

    const allTasksById = new Map(allAgentTasks.map((e) => [e.task.id, e.task]))
    for (const { tasks } of perRoomResults) {
      for (const t of tasks) allTasksById.set(t.id, t)
    }

    const liveProgressMap = new Map<string, TaskLiveProgress>()
    const progressCandidates = allAgentTasks
      .filter((e) => (e.task.status === 'running' || e.task.status === 'needs_input' || e.task.status === 'needs_review') && e.task.runs.length > 0)
      .slice(0, 8)
    await Promise.all(
      progressCandidates.map(async ({ task }) => {
        const latestRunId = task.runs.at(-1)
        if (!latestRunId) return
        const events = await runtime.tasks.readRunEvents(task.roomId, task.id, latestRunId).catch(() => [])
        const summary = summarizeRunEvents(events, 12)
        if (summary.toolCalls > 0) liveProgressMap.set(task.id, summary)
      }),
    )

    const numberedDesks = allAgentTasks.map((entry, idx) => {
      const waitingOnTitles =
        entry.task.status === 'queued' && entry.task.dependsOn?.length
          ? entry.task.dependsOn
              .map((depId) => allTasksById.get(depId))
              .filter((dep): dep is Task => dep !== undefined && dep.status !== 'needs_review' && dep.status !== 'merged' && dep.status !== 'done')
              .map((dep) => dep.title)
          : []
      return {
        deskNumber: idx + 1,
        roomTitle: entry.roomTitle,
        task: entry.task,
        ...(overlapMap.has(entry.task.id) ? { overlapFiles: overlapMap.get(entry.task.id) } : {}),
        ...(liveProgressMap.has(entry.task.id) ? { liveProgress: liveProgressMap.get(entry.task.id) } : {}),
        ...(waitingOnTitles.length > 0 ? { waitingOnTitles } : {}),
      }
    })

    const discussingRooms = roomsByRecency
      .filter((r) => r.status === 'running' || r.status === 'converging' || r.status === 'extracting' || r.status === 'idle')
      .sort((a, b) => {
        const aLive = a.status !== 'idle' ? 0 : 1
        const bLive = b.status !== 'idle' ? 0 : 1
        if (aLive !== bLive) return aLive - bLive
        return b.updatedAt.localeCompare(a.updatedAt)
      })
      .slice(0, 8)
      .map((r) => ({
        id: r.id,
        title: r.title,
        status: r.status,
        topic: r.topic,
        personaIds: r.personaIds,
        updatedAt: r.updatedAt,
      }))

    // 第 2 泳道聚焦「拍板与确认」（排除已在第 4 泳道专门展示的 task_review，避免同一任务在两列重复）
    const decidingItems = inbox.filter((item) => item.kind !== 'task_review')
    const codingDesks = numberedDesks.filter((d) => d.task.status === 'running' || d.task.status === 'queued')
    const reviewingDesks = numberedDesks
      .filter((d) => d.task.status === 'needs_review' || d.task.status === 'failed' || d.task.status === 'merged')
      .slice(0, 6)

    return c.json({
      counts: {
        rooms: rooms.length,
        runningRooms: activeRooms.length,
        pendingInbox: inbox.length,
        runningTasks: activeTasks.length,
        workflows: workflows.filter((w) => w.enabled).length,
      },
      inbox,
      active: {
        rooms: activeRooms,
        tasks: activeTasks,
      },
      recentExtracts: allExtracts.slice(0, 6),
      studio: {
        featuredRoom,
        desks: numberedDesks.slice(0, 4),
      },
      pipeline: {
        discussing: discussingRooms,
        deciding: decidingItems,
        coding: codingDesks,
        reviewing: reviewingDesks,
      },
    })
  })
}
