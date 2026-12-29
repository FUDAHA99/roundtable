import { companyPath } from './company'
import { create } from 'zustand'
import { api } from '../api/client'
import { describeError } from '../api/errors'
import type { RoomExtract, Run, RunEvent, Task, TaskDiff, TaskDraft } from '../api/types'
import type { ServerEvent } from '../api/ws'
import { useRoundtableStore } from './roundtable'

export type RoomTasks = {
  sessions: RoomExtract[]
  tasks: Task[]
  eventsByRun: Record<string, RunEvent[]>
  extracting: boolean
  loading: boolean
  error: string
  extractError: string
}
export const emptyRoomTasks: RoomTasks = {
  sessions: [],
  tasks: [],
  eventsByRun: {},
  extracting: false,
  loading: false,
  error: '',
  extractError: '',
}
type TaskAction = 'cancel' | 'retry' | 'done' | 'continue'
type TasksState = {
  reset: () => void
  rooms: Record<string, RoomTasks>
  reviewDiff: Record<string, TaskDiff | undefined>
  loadReviewDiff: (task: Task) => Promise<void>
  reviewAction: (task: Task, action: 'merge' | 'discard') => Promise<{ task: Task; sha?: string; note?: string }>
  loadRoom: (roomId: string) => Promise<void>
  applyEvents: (events: ServerEvent[]) => void
  upsertTask: (task: Task) => void
  loadEvents: (roomId: string, taskId: string, runId: string) => Promise<void>
  requestExtract: (roomId: string, turnId?: string) => Promise<void>
  enqueue: (roomId: string, items: TaskDraft[]) => Promise<Task[]>
  answer: (task: Task, answer: string) => Promise<Task>
  taskAction: (task: Task, action: TaskAction, instruction?: string) => Promise<Task>
}

function mergeTasks(current: Task[], incoming: Task[]): Task[] {
  const tasks = new Map(current.map((task) => [task.id, task]))
  for (const task of incoming) {
    const previous = tasks.get(task.id)
    if (!previous || task.updatedAt >= previous.updatedAt) tasks.set(task.id, task)
  }
  return [...tasks.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
}

function mergeEvents(current: RunEvent[], incoming: RunEvent[]): RunEvent[] {
  const events = new Map(incoming.map((event) => [event.seq, event]))
  current.forEach((event) => events.set(event.seq, event))
  return [...events.values()].sort((a, b) => a.seq - b.seq)
}

const roomPath = (roomId: string) => `${companyPath()}/rooms/${encodeURIComponent(roomId)}`

export const useTasksStore = create<TasksState>((set, get) => {
  let generation = 0
  const requests = new Map<string, number>()
  const diffRequests = new Map<string, object>()
  const invalidateDiff = (taskId: string) => {
    diffRequests.delete(taskId)
    set((state) => ({ reviewDiff: { ...state.reviewDiff, [taskId]: undefined } }))
  }
  const extractRevisions = new Map<string, number>()
  const revision = (roomId: string) => extractRevisions.get(roomId) ?? 0
  const advanceExtract = (roomId: string) => {
    extractRevisions.set(roomId, revision(roomId) + 1)
  }
  const updateRoom = (roomId: string, change: (room: RoomTasks) => RoomTasks) =>
    set((state) => ({
      rooms: { ...state.rooms, [roomId]: change(state.rooms[roomId] ?? emptyRoomTasks) },
    }))
  // HTTP 操作期间若已收到更新的 WS 状态，保留它，避免同毫秒时间戳造成回退。
  const acceptResponse = (task: Task, before: Task | undefined) => {
    const current = get().rooms[task.roomId]?.tasks.find((item) => item.id === task.id)
    if (current && current !== before && current.updatedAt >= task.updatedAt) return
    get().upsertTask(task)
  }

  return {
    reset() {
      ++generation
      requests.clear()
      diffRequests.clear()
      extractRevisions.clear()
      set({ rooms: {}, reviewDiff: {} })
    },
    rooms: {},
    reviewDiff: {},
    async loadReviewDiff(task) {
      if (get().reviewDiff[task.id]) return
      const request = {}
      diffRequests.set(task.id, request)
      const diff = await api<TaskDiff>(`${companyPath()}/tasks/${encodeURIComponent(task.id)}/diff`)
      // 状态变化后，旧请求不能重新填入已经失效的差异。
      if (diffRequests.get(task.id) === request) {
        set((state) => ({ reviewDiff: { ...state.reviewDiff, [task.id]: diff } }))
      }
    },
    async reviewAction(task, action) {
      const started = generation
      const before = get().rooms[task.roomId]?.tasks.find((item) => item.id === task.id)
      const result = await api<{ task: Task; sha?: string; note?: string }>(
        `${companyPath()}/tasks/${encodeURIComponent(task.id)}/${action}`,
        { method: 'POST' },
      )
      if (started === generation) acceptResponse(result.task, before)
      return result
    },
    async loadRoom(roomId) {
      const started = generation
      const request = (requests.get(roomId) ?? 0) + 1
      requests.set(roomId, request)
      const before = get().rooms[roomId] ?? emptyRoomTasks
      const extractRevision = revision(roomId)
      updateRoom(roomId, (room) => ({ ...room, loading: true, error: '' }))
      try {
        const [sessions, tasks] = await Promise.all([
          api<{ sessions: RoomExtract[]; extracting: boolean }>(`${roomPath(roomId)}/sessions`),
          api<{ tasks: Task[] }>(`${roomPath(roomId)}/tasks`),
        ])
        if (started !== generation || requests.get(roomId) !== request) return
        updateRoom(roomId, (room) => {
          const sessionsById = new Map(sessions.sessions.map((session) => [session.sessionId, session]))
          const beforeSessions = new Map(before.sessions.map((session) => [session.sessionId, session]))
          room.sessions.forEach((session) => {
            const snapshot = sessionsById.get(session.sessionId)
            if (!snapshot || beforeSessions.get(session.sessionId) !== session || session.extracted_at > snapshot.extracted_at) {
              sessionsById.set(session.sessionId, session)
            }
          })
          const beforeById = new Map(before.tasks.map((task) => [task.id, task]))
          const changed = new Set(room.tasks.filter((task) => beforeById.get(task.id) !== task).map((task) => task.id))
          return {
            ...room,
            sessions: [...sessionsById.values()].sort((a, b) => b.extracted_at.localeCompare(a.extracted_at)),
            tasks: mergeTasks(
              room.tasks,
              tasks.tasks.filter((task) => !changed.has(task.id)),
            ),
            extracting: revision(roomId) === extractRevision ? sessions.extracting : room.extracting,
            loading: false,
            error: '',
          }
        })
        // 重连后已展开的卡片不会重新挂载，补齐断线期间遗漏的运行事件。
        const room = get().rooms[roomId]
        for (const task of room.tasks) {
          const previous = before.tasks.find((item) => item.id === task.id)
          if (!previous || task.updatedAt !== previous.updatedAt || task.status !== previous.status) invalidateDiff(task.id)
        }
        await Promise.all(
          room.tasks.flatMap((task) =>
            task.runs.filter((runId) => room.eventsByRun[runId] !== undefined).map((runId) => get().loadEvents(roomId, task.id, runId)),
          ),
        )
      } catch (error) {
        if (started === generation && requests.get(roomId) === request)
          updateRoom(roomId, (room) => ({ ...room, loading: false, error: describeError(error) }))
      }
    },
    applyEvents(events) {
      const workspaceFixes = new Map<string, string>()
      set((state) => {
        let rooms = state.rooms
        let reviewDiff = state.reviewDiff
        for (const event of events) {
          const roomId = event.roomId
          if (!roomId) continue
          const room = rooms[roomId] ?? emptyRoomTasks
          let next = room
          if (event.type === 'session:extracted' && event.extract) {
            const extract = event.extract as RoomExtract
            if (extract.roomId !== roomId) continue
            advanceExtract(roomId)
            next = {
              ...room,
              sessions: [extract, ...room.sessions.filter((item) => item.sessionId !== extract.sessionId)],
              extracting: false,
              extractError: '',
            }
          } else if (event.type === 'session:extract_failed') {
            advanceExtract(roomId)
            next = { ...room, extracting: false, extractError: typeof event.error === 'string' ? event.error : '行动项提取失败，请重试。' }
          } else if (event.type === 'engine:status' && typeof event.status === 'string') {
            advanceExtract(roomId)
            next = {
              ...room,
              extracting: event.status === 'extracting',
              extractError: event.status === 'extracting' ? '' : room.extractError,
            }
          } else if (event.type === 'task:status' && event.task) {
            const task = event.task as Task
            if (task.roomId !== roomId) continue
            const previous = room.tasks.find((item) => item.id === task.id)
            if (!previous || task.updatedAt >= previous.updatedAt) {
              diffRequests.delete(task.id)
              reviewDiff = { ...reviewDiff, [task.id]: undefined }
            }
            next = { ...room, tasks: mergeTasks(room.tasks, [task]) }
            if (!task.inPlace && task.worktreePath) workspaceFixes.set(roomId, task.worktreePath)
          } else if (event.type === 'task:event' && typeof event.runId === 'string' && event.event) {
            next = {
              ...room,
              eventsByRun: {
                ...room.eventsByRun,
                [event.runId]: mergeEvents(room.eventsByRun[event.runId] ?? [], [event.event as RunEvent]),
              },
            }
          }
          if (next !== room) rooms = { ...rooms, [roomId]: next }
        }
        return rooms === state.rooms ? state : { rooms, reviewDiff }
      })
      // 绑定之后才 git init 的目录：执行器开跑时发现是 git、把任务放进了 worktree，这里把房间从"普通目录"升级成 Git 仓库。
      // 只升级不降级，并且 worktree 必须在当前绑定目录的 .roundtable/worktrees 下（防止改绑后旧事件改错目录）
      for (const [roomId, worktreePath] of workspaceFixes) {
        const current = useRoundtableStore.getState().rooms.find((item) => item.id === roomId)
        if (!current?.workspace || current.workspace.isGit) continue
        const norm = (value: string) => value.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
        if (!norm(worktreePath).startsWith(`${norm(current.workspace.path)}/.roundtable/worktrees/`)) continue
        useRoundtableStore.getState().upsertRoom({ ...current, workspace: { ...current.workspace, isGit: true } })
      }
    },
    upsertTask(task) {
      const previous = get().rooms[task.roomId]?.tasks.find((item) => item.id === task.id)
      if (!previous || task.updatedAt >= previous.updatedAt) invalidateDiff(task.id)
      updateRoom(task.roomId, (room) => ({ ...room, tasks: mergeTasks(room.tasks, [task]) }))
    },
    async loadEvents(roomId, taskId, runId) {
      const started = generation
      const { events } = await api<{ run: Run; events: RunEvent[] }>(
        `${companyPath()}/tasks/${encodeURIComponent(taskId)}/runs/${encodeURIComponent(runId)}/events?afterSeq=0`,
      )
      if (started !== generation) return
      updateRoom(roomId, (room) => ({
        ...room,
        eventsByRun: { ...room.eventsByRun, [runId]: mergeEvents(room.eventsByRun[runId] ?? [], events) },
      }))
    },
    async requestExtract(roomId, turnId) {
      const started = generation
      advanceExtract(roomId)
      const extractRevision = revision(roomId)
      updateRoom(roomId, (room) => ({ ...room, extracting: true, extractError: '' }))
      try {
        await api(`${roomPath(roomId)}/extract`, { method: 'POST', body: JSON.stringify({ turnId }) })
      } catch (error) {
        if (started === generation && revision(roomId) === extractRevision)
          updateRoom(roomId, (room) => ({ ...room, extracting: false, extractError: describeError(error) }))
        throw error
      }
    },
    async enqueue(roomId, items) {
      const started = generation
      const before = new Map(get().rooms[roomId]?.tasks.map((task) => [task.id, task]))
      const { tasks } = await api<{ tasks: Task[] }>(`${roomPath(roomId)}/tasks`, { method: 'POST', body: JSON.stringify({ items }) })
      if (started === generation) tasks.forEach((task) => acceptResponse(task, before.get(task.id)))
      return tasks
    },
    async answer(task, answer) {
      const started = generation
      const before = get().rooms[task.roomId]?.tasks.find((item) => item.id === task.id)
      const updated = await api<Task>(`${companyPath()}/tasks/${encodeURIComponent(task.id)}/answer`, {
        method: 'POST',
        body: JSON.stringify({ answer }),
      })
      if (started === generation) acceptResponse(updated, before)
      return updated
    },
    async taskAction(task, action, instruction) {
      const started = generation
      const before = get().rooms[task.roomId]?.tasks.find((item) => item.id === task.id)
      const updated = await api<Task>(`${companyPath()}/tasks/${encodeURIComponent(task.id)}/${action}`, {
        method: 'POST',
        ...(action === 'continue' ? { body: JSON.stringify({ instruction }) } : {}),
      })
      if (started === generation) acceptResponse(updated, before)
      return updated
    },
  }
})
