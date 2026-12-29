import { companyPath, useCompanyStore } from '../stores/company'
import { useEffect, useRef, useState } from 'react'
import { api } from '../api/client'
import { describeError } from '../api/errors'
import type { Message, TaskStatus } from '../api/types'
import { useDiscussionMessages, useRoomMessages } from '../stores/discussion'
import { emptyRoomTasks, useTasksStore } from '../stores/tasks'
import { taskStatusLabels } from './TasksPanel'
import { Button, InlineAlert } from './ui'
import styles from './ProgressPanel.module.css'

const statuses: TaskStatus[] = [
  'queued',
  'running',
  'needs_input',
  'needs_review',
  'merged',
  'failed',
  'todo',
  'done',
  'discarded',
  'cancelled',
]
const label = (status: TaskStatus) => (status === 'todo' ? '人工待办' : taskStatusLabels[status])
const formatTime = (time: string) =>
  new Date(time).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })

export function ProgressPanel({
  roomId,
  onToast,
  onSelectTask,
}: {
  roomId: string
  onToast(message: unknown, tone?: 'success' | 'error' | 'info'): void
  onSelectTask: (taskId: string) => void
}) {
  const { tasks, loading, error } = useTasksStore((state) => state.rooms[roomId] ?? emptyRoomTasks)
  const messages = useRoomMessages(roomId)
  const [filter, setFilter] = useState<TaskStatus | null>(null)
  const [generating, setGenerating] = useState(false)
  const [digestError, setDigestError] = useState('')
  const busy = useRef(false)
  const active = useRef(true)
  const counts = new Map(statuses.map((status) => [status, tasks.filter((task) => task.status === status).length]))
  const filtered = tasks.filter((task) => !filter || task.status === filter).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  const digests = messages
    .filter((message) => message.kind === 'digest')
    .slice()
    .reverse()

  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [])

  async function generateDigest() {
    if (busy.current) return
    busy.current = true
    setGenerating(true)
    setDigestError('')
    const companyId = useCompanyStore.getState().currentId
    try {
      const result = await api<{ message: Message; canStartNextTurn: boolean }>(
        `${companyPath()}/rooms/${encodeURIComponent(roomId)}/digest`,
        { method: 'POST' },
      )
      if (companyId !== useCompanyStore.getState().currentId) return
      useDiscussionMessages.getState().acceptMessages(roomId, [result.message])
      if (!active.current) return
      useDiscussionMessages.getState().focusMessage(roomId, result.message.id, true)
      onToast('进度摘要已发布到讨论室')
    } catch (cause) {
      if (active.current) setDigestError(describeError(cause))
    } finally {
      busy.current = false
      if (active.current) setGenerating(false)
    }
  }

  return (
    <div className={styles.panel}>
      <section className={styles.section} aria-label="任务状态汇总">
        <h3>任务进度</h3>
        <div className={styles.counts}>
          <Button
            size="sm"
            type="button"
            variant="ghost"
            className={styles.count}
            aria-pressed={filter === null}
            onClick={() => setFilter(null)}
          >
            <strong>{tasks.length}</strong>
            <span>全部</span>
          </Button>
          {statuses.map((status) => (
            <Button
              size="sm"
              key={status}
              type="button"
              variant="ghost"
              className={styles.count}
              aria-pressed={filter === status}
              onClick={() => setFilter((current) => (current === status ? null : status))}
            >
              <strong>{counts.get(status)}</strong>
              <span>{label(status)}</span>
            </Button>
          ))}
        </div>
        <p className={styles.muted}>{filter ? `${label(filter)} · ${filtered.length} 项` : `全部任务 · ${tasks.length} 项`}</p>
        {loading && (
          <p className={styles.muted} role="status">
            正在同步任务…
          </p>
        )}
        {error && <InlineAlert tone="danger">{error}</InlineAlert>}
        <ul className={styles.tasks}>
          {filtered.map((task) => (
            <li key={task.id}>
              <time className="tabular" dateTime={task.updatedAt} title={new Date(task.updatedAt).toLocaleString('zh-CN')}>
                {formatTime(task.updatedAt)}
              </time>
              <div>
                <Button size="sm" variant="ghost" className={styles.taskTitle} onClick={() => onSelectTask(task.id)}>
                  {task.title}
                </Button>
                <span className={styles.meta}>{label(task.status)}</span>
              </div>
            </li>
          ))}
        </ul>
        {!loading && !filtered.length && <p className={styles.muted}>{filter ? '暂无此状态的任务' : '从行动项面板加入任务'}</p>}
      </section>
      <section className={styles.section}>
        <div className={styles.heading}>
          <h3>进度摘要</h3>
          <Button size="sm" type="button" variant="secondary" disabled={generating} onClick={() => void generateDigest()}>
            {generating ? '正在生成…' : '生成摘要'}
          </Button>
        </div>
        <p className={styles.muted}>将当前任务进度贴回讨论室，作为下一轮讨论的背景。</p>
        {digestError && <InlineAlert tone="danger">{digestError}</InlineAlert>}
        <h4>
          历史摘要 <span>{digests.length}</span>
        </h4>
        <ul className={styles.history}>
          {digests.map((message) => (
            <li key={message.id}>
              <Button
                size="sm"
                variant="ghost"
                type="button"
                onClick={() => useDiscussionMessages.getState().focusMessage(roomId, message.id)}
              >
                <time className="tabular" dateTime={message.createdAt}>
                  {formatTime(message.createdAt)}
                </time>
                <span>
                  {message.content.slice(0, 80)}
                  {message.content.length > 80 ? '…' : ''}
                </span>
              </Button>
            </li>
          ))}
        </ul>
        {!digests.length && <p className={styles.muted}>还没有生成过摘要</p>}
      </section>
    </div>
  )
}
