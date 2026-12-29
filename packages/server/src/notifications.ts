// 待拍板事件的系统通知提取与防抖去重器（v0.6 M3）：
// 将主持人提问、任务待回答/待审阅、群聊外发待确认与工作流确认门转换为可点击唤醒的通知载荷。
import type { ServerEvent } from './ws.js'

export type ActionableNotification = {
  key: string
  title: string
  body: string
  path: string
  companyId?: string
}

function previewText(raw: unknown, fallback: string, maxChars = 72): string {
  if (typeof raw !== 'string') return fallback
  const flat = raw.replace(/\s+/g, ' ').trim()
  if (!flat) return fallback
  const cps = [...flat]
  return cps.length > maxChars ? cps.slice(0, maxChars).join('') + '…' : flat
}

export class InboxNotificationMatcher {
  private readonly notifiedKeys = new Set<string>()
  private readonly maxRemembered: number

  constructor(maxRemembered = 500) {
    this.maxRemembered = maxRemembered
  }

  private remember(key: string): boolean {
    if (this.notifiedKeys.has(key)) return false
    if (this.notifiedKeys.size >= this.maxRemembered) {
      const oldest = this.notifiedKeys.values().next().value
      if (oldest !== undefined) this.notifiedKeys.delete(oldest)
    }
    this.notifiedKeys.add(key)
    return true
  }

  match(event: ServerEvent): ActionableNotification | null {
    const companyId = typeof event.companyId === 'string' ? event.companyId : undefined

    if (event.type === 'engine:message') {
      const msg = event.message as { id?: string; kind?: string; content?: string; senderName?: string } | undefined
      const roomId = typeof event.roomId === 'string' ? event.roomId : undefined
      if (msg?.kind === 'moderator_question' && msg.id && roomId) {
        const key = `mod-q:${msg.id}`
        if (!this.remember(key)) return null
        return {
          key,
          title: `${msg.senderName || '主持人'}正在等你回复`,
          body: previewText(msg.content, '点击进入讨论室回复并继续会议'),
          path: `/rooms/${encodeURIComponent(roomId)}`,
          companyId,
        }
      }
      return null
    }

    if (event.type === 'task:status') {
      const task = event.task as
        | {
            id?: string
            roomId?: string
            title?: string
            status?: string
            result?: { questions?: string; summary?: string }
          }
        | undefined
      const roomId = task?.roomId ?? (typeof event.roomId === 'string' ? event.roomId : undefined)
      if (!task?.id || !roomId) return null

      // 任务重新开始执行时清除旧待处理 key，以便续跑后再次进入待审阅/待回答时能正常通知
      if (task.status === 'queued' || task.status === 'running') {
        this.notifiedKeys.delete(`task:${task.id}:needs_input`)
        this.notifiedKeys.delete(`task:${task.id}:needs_review`)
        return null
      }

      if (task.status === 'needs_input') {
        const key = `task:${task.id}:needs_input`
        if (!this.remember(key)) return null
        return {
          key,
          title: '任务停下等你回答问题',
          body: previewText(task.result?.questions, task.title || '点击查看执行者提问'),
          path: `/rooms/${encodeURIComponent(roomId)}`,
          companyId,
        }
      }

      if (task.status === 'needs_review') {
        const key = `task:${task.id}:needs_review`
        if (!this.remember(key)) return null
        return {
          key,
          title: '任务已完成，待你审阅合并',
          body: previewText(task.title, '点击审阅代码改动'),
          path: `/rooms/${encodeURIComponent(roomId)}`,
          companyId,
        }
      }
      return null
    }

    if (event.type === 'bridge:outbox') {
      const item = event.item as { id?: string; roomId?: string; status?: string; text?: string } | undefined
      const roomId = item?.roomId ?? (typeof event.roomId === 'string' ? event.roomId : undefined)
      if (item?.id && roomId && item.status === 'pending_approval') {
        const key = `outbox:${item.id}:pending_approval`
        if (!this.remember(key)) return null
        return {
          key,
          title: '群聊对外摘要待你确认',
          body: previewText(item.text, '确认或编辑后将发往飞书 / 企业微信群'),
          path: `/rooms/${encodeURIComponent(roomId)}`,
          companyId,
        }
      }
      return null
    }

    if (event.type === 'workflow:run') {
      const run = event.run as { id?: string; workflowName?: string; status?: string; phase?: string } | undefined
      if (run?.id && (run.status === 'waiting_approval' || run.status === 'waiting_input')) {
        const key = `wf:${run.id}:${run.status}:${run.phase ?? ''}`
        if (!this.remember(key)) return null
        return {
          key,
          title: run.status === 'waiting_approval' ? '工作流到达确认门' : '工作流任务等待你回答',
          body: previewText(run.workflowName, '点击进入工作流页面处理'),
          path: '/workflows',
          companyId,
        }
      }
      return null
    }

    return null
  }
}
