// 跨房间历史检索（v0.5 M2）：在一家公司的全部房间标题/议题、会议结论（决议/分歧/行动项）、任务与发言记录中执行大小写不敏感匹配。
import { listRoomExtracts } from '../engine/session.js'
import type { DataDir } from './data-dir.js'
import type { TaskStore } from './task-store.js'

export type SearchHitKind = 'room' | 'decision' | 'task' | 'message'

export type SearchHit = {
  id: string
  kind: SearchHitKind
  roomId: string
  roomTitle: string
  messageId?: string
  title: string
  snippet: string
  updatedAt: string
}

export type SearchCompanyArgs = {
  data: DataDir
  tasks: TaskStore
  query: string
  limit?: number
}

function makeSnippet(text: string, lowerQuery: string, radius = 48): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  if (!flat) return ''
  const lower = flat.toLowerCase()
  const idx = lower.indexOf(lowerQuery)
  if (idx < 0) {
    const cps = [...flat]
    return cps.length > radius * 2 ? cps.slice(0, radius * 2).join('') + '…' : flat
  }
  const start = Math.max(0, idx - radius)
  const end = Math.min(flat.length, idx + lowerQuery.length + radius)
  const prefix = start > 0 ? '…' : ''
  const suffix = end < flat.length ? '…' : ''
  return `${prefix}${flat.slice(start, end)}${suffix}`
}

const KIND_WEIGHT: Record<SearchHitKind, number> = {
  room: 0,
  decision: 1,
  task: 2,
  message: 3,
}

export async function searchCompanyHistory(args: SearchCompanyArgs): Promise<SearchHit[]> {
  const q = args.query.trim().toLowerCase()
  const limit = Math.max(1, Math.min(args.limit ?? 30, 100))
  if (!q) return []

  const rooms = await args.data.listRooms()
  if (rooms.length === 0) return []

  const perRoom = await Promise.all(
    rooms.map(async (room) => {
      const [extracts, messages, roomTasks] = await Promise.all([
        listRoomExtracts(args.data, room.id),
        args.data.readMessages(room.id),
        args.tasks.listTasks(room.id),
      ])
      return { room, extracts, messages, roomTasks }
    }),
  )

  const scored: Array<{ hit: SearchHit; exactTitle: boolean }> = []

  for (const { room, extracts, messages, roomTasks } of perRoom) {
    // 1. 房间标题与议题
    const titleMatch = room.title.toLowerCase().includes(q)
    const topicMatch = room.topic.toLowerCase().includes(q)
    if (titleMatch || topicMatch) {
      scored.push({
        exactTitle: titleMatch,
        hit: {
          id: `room:${room.id}`,
          kind: 'room',
          roomId: room.id,
          roomTitle: room.title,
          title: room.title,
          snippet: topicMatch ? makeSnippet(room.topic, q) : makeSnippet(room.topic || '讨论室', q),
          updatedAt: room.updatedAt,
        },
      })
    }

    // 2. 会议结论与行动项
    for (const ex of extracts) {
      const lines = [
        ...ex.decisions.map((d) => ({ label: '会议决议', text: d })),
        ...ex.action_items.map((a) => ({ label: `行动项 · ${a.title}`, text: `${a.title} ${a.description}` })),
        ...ex.disagreements.map((d) => ({ label: '讨论分歧', text: d })),
        ...ex.open_questions.map((o) => ({ label: '待定问题', text: o })),
        { label: '会议摘要', text: ex.summary },
      ]
      const matched = lines.find((item) => item.text.toLowerCase().includes(q) || item.label.toLowerCase().includes(q))
      if (matched) {
        scored.push({
          exactTitle: matched.label.toLowerCase().includes(q),
          hit: {
            id: `extract:${ex.sessionId}`,
            kind: 'decision',
            roomId: room.id,
            roomTitle: room.title,
            title: matched.label,
            snippet: makeSnippet(matched.text, q),
            updatedAt: ex.extracted_at,
          },
        })
      }
    }

    // 3. 执行任务
    for (const task of roomTasks) {
      const titleHit = task.title.toLowerCase().includes(q)
      const bodyText = [task.description, task.result?.summary, task.result?.questions].filter(Boolean).join(' · ')
      const bodyHit = bodyText.toLowerCase().includes(q)
      if (titleHit || bodyHit) {
        scored.push({
          exactTitle: titleHit,
          hit: {
            id: `task:${task.id}`,
            kind: 'task',
            roomId: room.id,
            roomTitle: room.title,
            title: task.title,
            snippet: makeSnippet(bodyHit ? bodyText : task.description || task.title, q),
            updatedAt: task.updatedAt,
          },
        })
      }
    }

    // 4. 讨论消息（跳过失败步）
    for (const msg of messages) {
      if (msg.kind === 'failed_step' || !msg.content.trim()) continue
      const sender = msg.senderType === 'user' ? '你' : msg.senderName
      const nameHit = sender.toLowerCase().includes(q)
      const contentHit = msg.content.toLowerCase().includes(q)
      if (nameHit || contentHit) {
        scored.push({
          exactTitle: false,
          hit: {
            id: `msg:${msg.id}`,
            kind: 'message',
            roomId: room.id,
            roomTitle: room.title,
            messageId: msg.id,
            title: `${sender} 的发言`,
            snippet: makeSnippet(msg.content, q),
            updatedAt: msg.createdAt,
          },
        })
      }
    }
  }

  scored.sort((a, b) => {
    if (a.exactTitle !== b.exactTitle) return a.exactTitle ? -1 : 1
    if (KIND_WEIGHT[a.hit.kind] !== KIND_WEIGHT[b.hit.kind]) {
      return KIND_WEIGHT[a.hit.kind] - KIND_WEIGHT[b.hit.kind]
    }
    return b.hit.updatedAt.localeCompare(a.hit.updatedAt)
  })

  return scored.slice(0, limit).map((item) => item.hit)
}
