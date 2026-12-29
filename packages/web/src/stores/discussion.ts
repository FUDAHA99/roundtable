import { companyPath, useCompanyStore } from './company'
import { useCallback, useEffect, useRef, useState } from 'react'
import { create } from 'zustand'
import { api } from '../api/client'
import { describeError } from '../api/errors'
import type { Message, Room, RoomStatus, ToolCallTrace, Turn } from '../api/types'
import type { connectWs, ServerEvent } from '../api/ws'
import { useRoundtableStore } from './roundtable'

export type ActiveToolCall = { id: string; name: string; label?: string; argsSummary: string }
export type DraftMessage = Pick<Message, 'id' | 'senderId' | 'senderName' | 'content' | 'createdAt'> & {
  toolCalls?: ToolCallTrace[]
  activeTool?: ActiveToolCall
}
export type Discussion = { messages: Message[]; draft: DraftMessage | null; turns: Turn[] }
export const emptyDiscussion = (): Discussion => ({ messages: [], draft: null, turns: [] })
const noMessages: Message[] = []
type MessageFocus = { roomId: string; messageId: string; bottom: boolean }
type DiscussionMessages = {
  rooms: Record<string, Message[]>
  focus: MessageFocus | null
  acceptMessages: (roomId: string, messages: Message[]) => void
  focusMessage: (roomId: string, messageId: string, bottom?: boolean) => void
  clearFocus: (focus: MessageFocus) => void
}

// 讨论室和进度标签共享消息，摘要的 HTTP 响应与 WS 广播按 ID 去重。
export const useDiscussionMessages = create<DiscussionMessages>((set) => ({
  rooms: {},
  focus: null,
  acceptMessages: (roomId, messages) =>
    set((state) => ({ rooms: { ...state.rooms, [roomId]: mergeMessages(state.rooms[roomId] ?? [], messages) } })),
  focusMessage: (roomId, messageId, bottom = false) => set({ focus: { roomId, messageId, bottom } }),
  clearFocus: (focus) => set((state) => (state.focus === focus ? { focus: null } : state)),
}))

export function useRoomMessages(roomId: string) {
  return useDiscussionMessages((state) => state.rooms[roomId] ?? noMessages)
}

export function mergeMessages(current: Message[], incoming: Message[]): Message[] {
  const messages = new Map(current.map((message) => [message.id, message]))
  incoming.forEach((message) => messages.set(message.id, message))
  return [...messages.values()].sort((a, b) => a.seq - b.seq)
}

export function confirmedSequence(messages: Message[]): number {
  let confirmed = 0
  for (const message of messages) {
    if (message.seq > confirmed + 1) break
    confirmed = Math.max(confirmed, message.seq)
  }
  return confirmed
}

export function mergeRoomSnapshot(snapshot: Room, before: Room | undefined, current: Room | undefined, liveStatus?: RoomStatus): Room {
  // 请求期间的编辑和状态更新优先；不能让旧 HTTP 快照回退它们。
  const room = current && current !== before ? current : snapshot
  return liveStatus ? { ...room, status: liveStatus } : room
}

function mergeTurns(current: Turn[], incoming: Turn[]): Turn[] {
  const turns = new Map(current.map((turn) => [turn.id, turn]))
  incoming.forEach((turn) => {
    const previous = turns.get(turn.id)
    if (!previous?.endedAt || turn.endedAt) turns.set(turn.id, turn)
  })
  return [...turns.values()].sort((a, b) => a.startedAt.localeCompare(b.startedAt))
}

export function mergeHistory(state: Discussion, messages: Message[], turns: Turn[]): Discussion {
  const merged = mergeMessages(state.messages, messages)
  return {
    messages: merged,
    draft: state.draft && !merged.some((message) => message.id === state.draft?.id) ? state.draft : null,
    turns: mergeTurns(state.turns, turns),
  }
}

export function applyDiscussionEvents(state: Discussion, events: ServerEvent[], roomId: string): Discussion {
  let next = state
  for (const event of events) {
    if (event.roomId !== roomId) continue
    if (event.type === 'engine:delta' && typeof event.messageId === 'string' && typeof event.text === 'string') {
      if (next.messages.some((message) => message.id === event.messageId)) continue
      const previous = next.draft?.id === event.messageId ? next.draft : null
      next = {
        ...next,
        draft: {
          id: event.messageId,
          senderId: typeof event.senderId === 'string' ? event.senderId : previous?.senderId,
          senderName: typeof event.senderName === 'string' ? event.senderName : (previous?.senderName ?? '岗位'),
          content: (previous?.content ?? '') + event.text,
          createdAt: previous?.createdAt ?? new Date().toISOString(),
          ...(previous?.toolCalls ? { toolCalls: previous.toolCalls } : {}),
        },
      }
    } else if (event.type === 'engine:tool' && typeof event.messageId === 'string' && typeof event.toolName === 'string') {
      if (next.messages.some((message) => message.id === event.messageId)) continue
      const previous = next.draft?.id === event.messageId ? next.draft : null
      const baseDraft: DraftMessage = {
        id: event.messageId,
        senderId: typeof event.senderId === 'string' ? event.senderId : previous?.senderId,
        senderName: typeof event.senderName === 'string' ? event.senderName : (previous?.senderName ?? '岗位'),
        content: previous?.content ?? '',
        createdAt: previous?.createdAt ?? new Date().toISOString(),
        ...(previous?.toolCalls ? { toolCalls: previous.toolCalls } : {}),
      }
      if (event.phase === 'start') {
        next = {
          ...next,
          draft: {
            ...baseDraft,
            activeTool: {
              id: typeof event.toolCallId === 'string' ? event.toolCallId : 'tool',
              name: event.toolName,
              label: typeof event.label === 'string' ? event.label : undefined,
              argsSummary: typeof event.argsSummary === 'string' ? event.argsSummary : '',
            },
          },
        }
      } else if (event.phase === 'end') {
        const trace: ToolCallTrace = {
          id: typeof event.toolCallId === 'string' ? event.toolCallId : `t_${(previous?.toolCalls?.length ?? 0) + 1}`,
          name: event.toolName,
          ...(typeof event.label === 'string' ? { label: event.label } : {}),
          argsSummary: typeof event.argsSummary === 'string' ? event.argsSummary : '',
          resultPreview: typeof event.resultPreview === 'string' ? event.resultPreview : '',
          durationMs: typeof event.durationMs === 'number' ? event.durationMs : 0,
          ok: event.ok !== false,
        }
        const existing = previous?.toolCalls ?? []
        next = {
          ...next,
          draft: {
            ...baseDraft,
            toolCalls: [...existing.filter((t) => t.id !== trace.id), trace],
          },
        }
      }
    } else if (event.type === 'engine:message' && event.message) {
      const message = event.message as Message
      next = mergeHistory(next, [message], [])
      if (message.kind === 'failed_step') next = { ...next, draft: null }
    } else if (event.type === 'engine:turn_end' && event.turn) {
      next = { ...next, turns: mergeTurns(next.turns, [event.turn as Turn]), draft: null }
    } else if (event.type === 'engine:error' || (event.type === 'engine:status' && event.status === 'ended')) {
      // 重试使用新的消息 ID，失败草稿不会落盘。
      next = { ...next, draft: null }
    }
  }
  return next
}

export function useDiscussion(roomId: string, ws: ReturnType<typeof connectWs> | null) {
  const [discussion, setDiscussion] = useState<Discussion>(emptyDiscussion)
  const messages = useRoomMessages(roomId)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [notice, setNotice] = useState<{ text: string; id: number } | null>(null)
  const data = useRef(discussion)
  const historyLoaded = useRef(false)
  const recoveryAfter = useRef<number | null>(0)
  const sync = useRef<() => Promise<void>>(async () => {})
  const noticeId = useRef(0)

  const companyId = useCompanyStore((state) => state.currentId)
  const update = useCallback(
    (change: (state: Discussion) => Discussion) => {
      if (companyId !== useCompanyStore.getState().currentId) return
      const shared = useDiscussionMessages.getState()
      data.current = change({ ...data.current, messages: shared.rooms[roomId] ?? data.current.messages })
      setDiscussion(data.current)
      if (data.current.messages !== shared.rooms[roomId]) shared.acceptMessages(roomId, data.current.messages)
    },
    [roomId, companyId],
  )
  const acceptMessage = useCallback(
    (message: Message) => {
      if (message.roomId === roomId) update((state) => mergeHistory(state, [message], []))
    },
    [roomId, update],
  )
  const refresh = useCallback(() => sync.current(), [])

  useEffect(() => {
    if (!ws) return
    let active = true
    let statusRevision = 0
    let connectionRevision = 0
    let liveStatus: RoomStatus | undefined
    let syncQueue = Promise.resolve()
    const controller = new AbortController()
    const path = `${companyPath()}/rooms/${encodeURIComponent(roomId)}`

    async function synchronizeOnce() {
      const revision = statusRevision
      const connection = connectionRevision
      const before = useRoundtableStore.getState().rooms.find((candidate) => candidate.id === roomId)
      const afterSeq = historyLoaded.current ? (recoveryAfter.current ?? confirmedSequence(data.current.messages)) : 0
      try {
        const [room, history, historyTurns] = await Promise.all([
          api<Room>(path, { signal: controller.signal }),
          api<{ messages: Message[] }>(`${path}/messages?afterSeq=${afterSeq}`, { signal: controller.signal }),
          api<{ turns: Turn[] }>(`${path}/turns`, { signal: controller.signal }),
        ])
        if (!active || companyId !== useCompanyStore.getState().currentId) return
        historyLoaded.current = true
        if (connection === connectionRevision && ws?.status$.getSnapshot() === 'connected') recoveryAfter.current = null
        const store = useRoundtableStore.getState()
        const current = store.rooms.find((candidate) => candidate.id === roomId)
        const mergedRoom = mergeRoomSnapshot(room, before, current, revision !== statusRevision || !before ? liveStatus : undefined)
        if (connection === connectionRevision) store.upsertRoom(mergedRoom)
        update((state) => {
          const next = mergeHistory(state, history.messages, historyTurns.turns)
          return mergedRoom.status === 'ended' && connection === connectionRevision ? { ...next, draft: null } : next
        })
        setLoadError('')
      } catch (error) {
        if (active) setLoadError(describeError(error))
      } finally {
        if (active) setLoading(false)
      }
    }
    function synchronize(): Promise<void> {
      // 顺序刷新，后来的操作不会被更早发出的 HTTP 快照覆盖。
      syncQueue = syncQueue.then(async () => {
        if (active) await synchronizeOnce()
      })
      return syncQueue
    }
    sync.current = synchronize
    const offBatch = ws.onBatch((events) => {
      const relevant = events.filter(
        (event) => event.roomId === roomId && (event.companyId === undefined || event.companyId === useCompanyStore.getState().currentId),
      )
      if (!active || relevant.length === 0) return
      for (const event of relevant) {
        if (event.type === 'engine:status') {
          statusRevision += 1
          liveStatus = event.status as RoomStatus
          const store = useRoundtableStore.getState()
          const room = store.rooms.find((candidate) => candidate.id === roomId)
          if (room && room.status !== liveStatus) store.upsertRoom({ ...room, status: liveStatus })
        }
        if (event.type === 'engine:error')
          setNotice({ text: typeof event.error === 'string' ? event.error : '本步遇到问题，请稍后继续。', id: ++noticeId.current })
      }
      update((state) => applyDiscussionEvents(state, relevant, roomId))
    })
    let previousStatus = ws.status$.getSnapshot()
    const offStatus = ws.status$.subscribe(() => {
      const status = ws.status$.getSnapshot()
      if (status !== 'connected' && previousStatus === 'connected') {
        connectionRevision += 1
        const confirmed = historyLoaded.current ? confirmedSequence(data.current.messages) : 0
        recoveryAfter.current = Math.min(recoveryAfter.current ?? confirmed, confirmed)
      }
      if (status === 'connected' && previousStatus !== 'connected') {
        update((state) => ({ ...state, draft: null }))
        void synchronize()
      }
      previousStatus = status
    })
    // 深链接可能早于左栏列表返回，先订阅才能覆盖历史请求期间的新消息。
    ws.subscribe(roomId)
    void synchronize()
    return () => {
      active = false
      controller.abort()
      offBatch()
      offStatus()
      sync.current = async () => {}
    }
  }, [roomId, ws, update, companyId])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(null), 5000)
    return () => window.clearTimeout(timer)
  }, [notice])

  return {
    ...discussion,
    messages,
    draft: discussion.draft && !messages.some((message) => message.id === discussion.draft?.id) ? discussion.draft : null,
    loading,
    loadError,
    notice: notice?.text ?? '',
    acceptMessage,
    refresh,
  }
}
