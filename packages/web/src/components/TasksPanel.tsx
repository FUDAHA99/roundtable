import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { api } from '../api/client'
import { describeError } from '../api/errors'
import { getExecutorLabel, type BatchMergeResponse, type Room, type RunEvent, type Task, type TaskStatus } from '../api/types'
import { companyPath } from '../stores/company'
import { useRoundtableStore } from '../stores/roundtable'
import { useSettingsStore } from '../stores/settings'
import { emptyRoomTasks, useTasksStore } from '../stores/tasks'
import { summarizeRunEvents } from '../lib/taskProgress'
import { Markdown } from './Markdown'
import { KnowledgeReferences } from './KnowledgeReferences'
import { Button, Checkbox, Dialog, Field, Textarea, InlineAlert, Icon, StatusBadge, taskStatusTone, EmptyState } from './ui'
import styles from './TasksPanel.module.css'

export const taskStatusLabels: Record<TaskStatus, string> = {
  queued: '排队中',
  running: '执行中',
  needs_input: '等待回答',
  needs_review: '待审阅',
  merged: '已合并',
  discarded: '已丢弃',
  failed: '失败',
  cancelled: '已取消',
  todo: '待办',
  done: '已完成',
}
const noEvents: RunEvent[] = []

export function TaskDuration({ task }: { task: Task }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (task.status !== 'running') return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [task.status, task.startedAt])
  if (!task.startedAt && !task.result) return null
  const duration =
    task.status === 'running' && task.startedAt
      ? now - Date.parse(task.startedAt)
      : (task.result?.durationMs ?? (task.finishedAt && task.startedAt ? Date.parse(task.finishedAt) - Date.parse(task.startedAt) : 0))
  const seconds = Math.max(0, Math.floor(duration / 1000))
  return (
    <span className="tabular" aria-label="执行时长">
      {seconds >= 3600 && `${Math.floor(seconds / 3600)} 时 `}
      {seconds >= 60 && `${Math.floor(seconds / 60) % 60} 分 `}
      {seconds % 60} 秒
    </span>
  )
}

function eventText(value: unknown): string {
  if (value === undefined || value === null) return ''
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2)
}

function EventContent({ event }: { event: RunEvent }) {
  if (event.type === 'tool_use') {
    const input = eventText(event.input)
    return (
      <details className={styles.tool}>
        <summary title={input}>
          <Icon name="settings" /> {event.tool || '工具'}
          {input && ` · ${input}`}
        </summary>
        {input && <pre>{input}</pre>}
      </details>
    )
  }
  if (event.type === 'tool_result') {
    const output = eventText(event.output ?? event.text)
    return (
      <details className={styles.toolResult}>
        <summary title={output}>
          工具结果{event.tool && ` · ${event.tool}`}
          {output && ` · ${output}`}
        </summary>
        <pre>{output || '无输出'}</pre>
      </details>
    )
  }
  if (event.type === 'raw') return <pre className={styles.raw}>{event.text || eventText(event.output ?? event.input)}</pre>
  if (event.type === 'error') return <InlineAlert tone="danger">{event.text || eventText(event.output) || '执行出错'}</InlineAlert>
  if (event.type === 'result')
    return (
      <div className={styles.resultEvent}>
        <Markdown text={event.text || eventText(event.output) || '运行结束'} />
      </div>
    )
  return <p className={styles.eventText}>{event.text}</p>
}

export function RunEvents({ roomId, taskId, runId, running }: { roomId: string; taskId: string; runId: string; running: boolean }) {
  const events = useTasksStore((state) => state.rooms[roomId]?.eventsByRun[runId] ?? noEvents)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const scroller = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let active = true
    setLoading(true)
    setError('')
    void useTasksStore
      .getState()
      .loadEvents(roomId, taskId, runId)
      .catch((cause: unknown) => {
        if (active) setError(describeError(cause))
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [roomId, taskId, runId, attempt])
  useLayoutEffect(() => {
    if (running && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight
  }, [events, running, loading])
  return (
    <>
      {loading && (
        <p className={styles.muted} role="status">
          正在加载事件流…
        </p>
      )}
      {error && (
        <InlineAlert tone="danger">
          {error}
          <Button size="sm" type="button" disabled={loading} onClick={() => setAttempt((value) => value + 1)}>
            重新加载
          </Button>
        </InlineAlert>
      )}
      <div className={styles.events} ref={scroller} role="log" aria-label="任务事件流" aria-live={running ? 'polite' : 'off'}>
        {events.map((event) => (
          <div key={event.seq} className={styles.event}>
            <EventContent event={event} />
          </div>
        ))}
        {!loading && !error && events.length === 0 && <p className={styles.muted}>暂无运行事件</p>}
      </div>
    </>
  )
}

function ContinueDialog({
  busy,
  error,
  onClose,
  onSubmit,
}: {
  busy: boolean
  error: string
  onClose: () => void
  onSubmit: (instruction: string) => void
}) {
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const [instruction, setInstruction] = useState('')
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!busy && instruction.trim()) onSubmit(instruction.trim())
  }
  return (
    <Dialog
      open
      onClose={() => {
        if (!busy) onClose()
      }}
      title="继续执行任务"
      initialFocusRef={inputRef}
    >
      <form onSubmit={submit}>
        <Field label="补充指令">
          <Textarea
            name="instruction"
            ref={inputRef}
            required
            maxLength={20000}
            rows={4}
            disabled={busy}
            value={instruction}
            onChange={(event) => setInstruction(event.target.value)}
            placeholder="告诉执行者接下来需要修改什么"
          />
        </Field>
        {error && <InlineAlert tone="danger">{error}</InlineAlert>}
        <div className={styles.actions}>
          <Button size="sm" type="button" disabled={busy} onClick={onClose}>
            取消
          </Button>
          <Button size="sm" type="submit" variant="primary" disabled={busy || !instruction.trim()}>
            {busy ? '正在提交…' : '继续执行'}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}

function ExecutionTask({
  task,
  allTasks,
  onToast,
  onReview,
}: {
  task: Task
  allTasks: Task[]
  onToast(message: unknown, tone?: 'success' | 'error' | 'info'): void
  onReview: (taskId: string) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const [showAnswer, setShowAnswer] = useState(false)
  const answerRef = useRef<HTMLTextAreaElement>(null)
  const [showContinue, setShowContinue] = useState(false)
  const [answer, setAnswer] = useState('')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const latestRun = task.runs.at(-1) ?? ''
  const [selectedRun, setSelectedRun] = useState(latestRun)
  const runId = task.runs.includes(selectedRun) ? selectedRun : latestRun
  const latestEvents = useTasksStore((state) => (latestRun ? (state.rooms[task.roomId]?.eventsByRun[latestRun] ?? noEvents) : noEvents))
  const selectedEvents = useTasksStore((state) => (runId ? (state.rooms[task.roomId]?.eventsByRun[runId] ?? noEvents) : noEvents))
  const liveProgress = summarizeRunEvents(latestEvents, 12)
  const expandedProgress = summarizeRunEvents(selectedEvents, 16)

  // 运行中的任务自动加载最新一次运行事件，无需展开也能实时显示当前子步骤动作
  useEffect(() => {
    if (task.status === 'running' && latestRun && latestEvents.length === 0) {
      void useTasksStore
        .getState()
        .loadEvents(task.roomId, task.id, latestRun)
        .catch((cause: unknown) => {
          if (active.current) setError(describeError(cause))
        })
    }
  }, [task.status, task.roomId, task.id, latestRun, latestEvents.length])

  const prereqs = (task.dependsOn ?? []).map((depId) => allTasks.find((t) => t.id === depId)).filter((t): t is Task => Boolean(t))
  const waitingPrereqs =
    task.status === 'queued' ? prereqs.filter((d) => d.status !== 'needs_review' && d.status !== 'merged' && d.status !== 'done') : []
  const failedPrereqs = waitingPrereqs.filter((d) => d.status === 'failed' || d.status === 'cancelled' || d.status === 'discarded')
  const failureReason =
    task.result?.error ||
    (task.status === 'failed' || (task.result?.exitCode != null && task.result.exitCode !== 0)
      ? task.result?.exitCode != null
        ? `执行者退出，退出码 ${task.result.exitCode}`
        : '执行失败，暂未返回详细原因。'
      : '')
  const contentId = useId()
  const locked = useRef(false)
  const active = useRef(true)
  useEffect(() => {
    setSelectedRun(latestRun)
  }, [latestRun])
  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [])
  async function execute(action: 'cancel' | 'retry' | 'continue' | 'answer', instruction?: string) {
    if (locked.current) return
    locked.current = true
    setBusy(action)
    setError('')
    try {
      if (action === 'answer') await useTasksStore.getState().answer(task, instruction!)
      else await useTasksStore.getState().taskAction(task, action, instruction)
      if (!active.current) return
      setShowContinue(false)
      setShowAnswer(false)
      setAnswer('')
      onToast(
        action === 'answer'
          ? '回答已提交，任务已入队'
          : action === 'cancel'
            ? '任务已取消'
            : action === 'retry'
              ? '任务已重新入队'
              : '续跑任务已入队',
      )
    } catch (cause) {
      if (active.current) {
        if (action === 'answer' || action === 'continue') setError(describeError(cause))
        else onToast(cause, 'error')
      }
    } finally {
      locked.current = false
      if (active.current) setBusy('')
    }
  }
  return (
    <article
      id={`task-${task.id}`}
      tabIndex={-1}
      className={`${styles.card} ${task.status === 'needs_input' || task.status === 'needs_review' ? styles.attention : ''}`}
      aria-label={task.title}
    >
      <Button
        size="sm"
        variant="ghost"
        type="button"
        className={styles.cardToggle}
        aria-expanded={expanded}
        aria-controls={contentId}
        onClick={() => setExpanded((value) => !value)}
      >
        <span className={styles.cardTop}>
          <StatusBadge tone={taskStatusTone(task.status)} dot={task.status === 'running'}>
            {taskStatusLabels[task.status]}
          </StatusBadge>
          {task.inPlace && task.executor !== 'builtin' && <StatusBadge tone="warning">无隔离</StatusBadge>}
          {task.executor === 'builtin' && <StatusBadge tone="info">文档产物</StatusBadge>}
          {task.result?.verification && (
            <StatusBadge tone={task.result.verification.ok ? 'success' : 'danger'}>
              {task.result.verification.ok ? '✓ 质检通过' : '✕ 质检未过'}
            </StatusBadge>
          )}
          {task.result?.aiReview && (
            <StatusBadge
              tone={
                task.result.aiReview.verdict === 'approve' ? 'success' : task.result.aiReview.verdict === 'concern' ? 'warning' : 'danger'
              }
            >
              {task.result.aiReview.verdict === 'approve'
                ? 'AI 预审通过'
                : task.result.aiReview.verdict === 'concern'
                  ? 'AI 预审需留意'
                  : 'AI 建议打回'}
            </StatusBadge>
          )}
          <strong className={styles.title}>{task.title}</strong>
          <span className={styles.chevron} aria-hidden="true">
            <Icon name={expanded ? 'chevron-down' : 'chevron-right'} />
          </span>
        </span>
        <span className={styles.meta}>
          <span>
            {getExecutorLabel(task.executor)}
            {task.executor !== 'builtin' ? ` · ${task.policy === 'full' ? '完整权限' : '沙箱'}` : ''}
          </span>
          <TaskDuration task={task} />
          {task.result && (
            <span className={styles.stats}>
              <span className={styles.insertions}>+{task.result.diffStat.insertions}</span>/
              <span className={styles.deletions}>-{task.result.diffStat.deletions}</span> · {task.result.diffStat.files} 个文件
            </span>
          )}
        </span>
        {task.status === 'running' && liveProgress.lastActivity && (
          <span className={styles.liveActivity}>
            🔧 正在{liveProgress.lastActivity}（已调用 {liveProgress.toolCalls} 次工具
            {liveProgress.touchedFiles.length > 0 ? ` · 改 ${liveProgress.touchedFiles.length} 文件` : ''}）
          </span>
        )}
        {failedPrereqs.length > 0 ? (
          <span className={styles.depBlockedHint}>
            ⚠ 前置任务未通过：{failedPrereqs.map((d) => d.title).join('、')}（重试前置后自动接力）
          </span>
        ) : waitingPrereqs.length > 0 ? (
          <span className={styles.depHint}>🔗 等待前置完成：{waitingPrereqs.map((d) => d.title).join('、')}</span>
        ) : null}
      </Button>
      {task.status === 'needs_input' && (
        <div className={styles.question}>
          <InlineAlert tone="warning">
            <Markdown text={task.result?.questions || '执行者需要你补充信息后继续。'} />
          </InlineAlert>
        </div>
      )}
      <KnowledgeReferences refs={task.refs} />
      {expanded && (
        <div id={contentId} className={styles.expanded}>
          {task.result?.summary && (
            <section className={styles.summary}>
              <h4>执行总结</h4>
              <Markdown text={task.result.summary} />
            </section>
          )}
          {failureReason && (
            <div className={styles.failure}>
              <h4>{task.status === 'failed' ? '失败原因' : '运行提示'}</h4>
              <InlineAlert tone="danger">{failureReason}</InlineAlert>
            </div>
          )}
          {expandedProgress.toolCalls > 0 && (
            <section className={styles.stepBox} aria-label="工位子步骤与工具摘要">
              <div className={styles.stepBoxHeader}>
                <strong>
                  执行步骤轨迹（共调用 {expandedProgress.toolCalls} 次工具
                  {expandedProgress.touchedFiles.length > 0 ? ` · 触及 ${expandedProgress.touchedFiles.length} 个文件` : ''}）
                </strong>
              </div>
              <ol className={styles.stepList}>
                {expandedProgress.steps.slice(-8).map((s) => (
                  <li key={s.seq} className={styles.stepRow}>
                    <span className={styles.stepLabel}>{s.label}</span>
                    {s.detail && <code className={styles.stepDetail}>{s.detail}</code>}
                  </li>
                ))}
              </ol>
            </section>
          )}
          <h4>事件流</h4>
          {task.runs.length > 1 && (
            <div className={styles.runTabs} aria-label="运行记录">
              {task.runs.map((id, index) => (
                <Button size="sm" key={id} type="button" aria-pressed={runId === id} onClick={() => setSelectedRun(id)}>
                  第 {index + 1} 次
                </Button>
              ))}
            </div>
          )}
          {runId ? (
            <RunEvents
              key={runId}
              roomId={task.roomId}
              taskId={task.id}
              runId={runId}
              running={task.status === 'running' && runId === latestRun}
            />
          ) : (
            <p className={styles.muted}>暂无运行记录</p>
          )}
        </div>
      )}
      {(task.status === 'needs_input' ||
        task.status === 'running' ||
        task.status === 'failed' ||
        task.status === 'cancelled' ||
        task.status === 'needs_review' ||
        Boolean(task.prUrl)) && (
        <div className={styles.actions}>
          {task.prUrl && (
            <a className={styles.prLink} href={task.prUrl} target="_blank" rel="noreferrer">
              {task.prNumber ? `PR #${task.prNumber} ↗` : '查看 PR ↗'}
            </a>
          )}
          {task.status === 'needs_input' && (
            <Button
              size="sm"
              variant="primary"
              onClick={() => {
                setError('')
                setShowAnswer(true)
              }}
            >
              回答
            </Button>
          )}
          {task.status === 'running' && (
            <Button
              size="sm"
              variant="ghost"
              className={styles.cancel}
              type="button"
              disabled={Boolean(busy)}
              onClick={() => void execute('cancel')}
            >
              {busy === 'cancel' ? '正在取消…' : '取消'}
            </Button>
          )}
          {(task.status === 'failed' || task.status === 'cancelled') && (
            <Button size="sm" type="button" disabled={Boolean(busy)} onClick={() => void execute('retry')}>
              {busy === 'retry' ? '正在重试…' : '重试'}
            </Button>
          )}
          {(task.status === 'needs_review' || (task.status === 'failed' && (task.worktreePath || task.result?.deliverable))) && (
            <Button size="sm" type="button" variant="primary" disabled={Boolean(busy)} onClick={() => onReview(task.id)}>
              审阅
            </Button>
          )}
          {task.status === 'needs_review' && (
            <Button
              size="sm"
              type="button"
              disabled={Boolean(busy)}
              onClick={() => {
                setError('')
                setShowContinue(true)
              }}
            >
              继续
            </Button>
          )}
        </div>
      )}
      {error && !showContinue && !showAnswer && <InlineAlert tone="danger">{error}</InlineAlert>}
      {showAnswer && (
        <Dialog
          open
          title="回答任务问题"
          initialFocusRef={answerRef}
          onClose={() => {
            if (!busy) {
              setShowAnswer(false)
              setError('')
            }
          }}
        >
          <InlineAlert tone="warning">
            <Markdown text={task.result?.questions || '执行者需要你补充信息后继续。'} />
          </InlineAlert>
          <form
            className={styles.answerForm}
            onSubmit={(event) => {
              event.preventDefault()
              if (answer.trim()) void execute('answer', answer.trim())
            }}
          >
            <Field label="你的回答" required>
              <Textarea
                name="answer"
                ref={answerRef}
                rows={4}
                disabled={Boolean(busy)}
                value={answer}
                onChange={(event) => setAnswer(event.target.value)}
              />
            </Field>
            {error && <InlineAlert tone="danger">{error}</InlineAlert>}
            <div className={styles.actions}>
              <Button onClick={() => setShowAnswer(false)} disabled={Boolean(busy)}>
                取消
              </Button>
              <Button type="submit" variant="primary" busy={busy === 'answer'} disabled={!answer.trim()}>
                回答并继续
              </Button>
            </div>
          </form>
        </Dialog>
      )}
      {showContinue && (
        <ContinueDialog
          busy={Boolean(busy)}
          error={error}
          onClose={() => {
            setShowContinue(false)
            setError('')
          }}
          onSubmit={(instruction) => void execute('continue', instruction)}
        />
      )}
    </article>
  )
}

function HumanTodo({ task }: { task: Task }) {
  const persona = useRoundtableStore((state) => state.personas.find((item) => item.id === task.ownerPersonaId))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const locked = useRef(false)
  async function complete() {
    if (locked.current || task.status !== 'todo') return
    locked.current = true
    setBusy(true)
    setError('')
    try {
      await useTasksStore.getState().taskAction(task, 'done')
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      locked.current = false
      setBusy(false)
    }
  }
  return (
    <article id={`task-${task.id}`} tabIndex={-1} className={`${styles.card} ${task.status === 'done' ? styles.completed : ''}`}>
      <StatusBadge tone={taskStatusTone(task.status)}>{taskStatusLabels[task.status]}</StatusBadge>
      <Checkbox
        className={styles.todo}
        label={
          <>
            <strong>{task.title}</strong>
            <small>{persona ? `${persona.name} · ${persona.title}` : task.ownerPersonaId ? '已删除岗位' : '未指定岗位'}</small>
          </>
        }
        checked={task.status === 'done'}
        disabled={busy || task.status !== 'todo'}
        onChange={() => void complete()}
      />
      <KnowledgeReferences refs={task.refs} />
      {busy && (
        <p className={styles.muted} role="status">
          正在标记完成…
        </p>
      )}
      {error && <InlineAlert tone="danger">{error}</InlineAlert>}
    </article>
  )
}

export function TasksPanel({
  room,
  onToast,
  onReview,
  selectedTask,
}: {
  room: Room
  onToast(message: unknown, tone?: 'success' | 'error' | 'info'): void
  onReview: (taskId: string) => void
  selectedTask?: { id: string }
}) {
  const { tasks } = useTasksStore((state) => state.rooms[room.id] ?? emptyRoomTasks)
  const executors = useSettingsStore((state) => state.executors)
  const settings = useSettingsStore((state) => state.settings)
  const [executorsLoaded, setExecutorsLoaded] = useState(false)
  const [executorError, setExecutorError] = useState('')
  const [batchMerging, setBatchMerging] = useState(false)
  const executionTasks = tasks
    .filter((task) => task.executor !== 'human')
    .sort((a, b) => Number(['needs_input', 'needs_review'].includes(b.status)) - Number(['needs_input', 'needs_review'].includes(a.status)))
  const humanTasks = tasks.filter((task) => task.executor === 'human')
  const reviewableCount = executionTasks.filter((t) => t.status === 'needs_review').length
  const hasExecutor = executors.some(
    (executor) =>
      executor.found &&
      executor.loggedIn !== false &&
      (executor.source?.kind === 'plugin' ||
        ((executor.id === 'claude' || executor.id === 'codex' || executor.id === 'opencode') &&
          settings?.executors[executor.id].enabled !== false)),
  )
  useEffect(() => {
    let active = true
    const store = useSettingsStore.getState()
    void Promise.all([store.loadExecutors(false), store.settings ? Promise.resolve(store.settings) : store.load()])
      .then(() => {
        if (active) setExecutorsLoaded(true)
      })
      .catch((cause: unknown) => {
        if (active) setExecutorError(describeError(cause))
      })
    return () => {
      active = false
    }
  }, [])
  useEffect(() => {
    if (!selectedTask) return
    const card = document.getElementById(`task-${selectedTask.id}`)
    card?.scrollIntoView({ block: 'nearest' })
    card?.focus({ preventScroll: true })
  }, [selectedTask])

  async function handleBatchMerge() {
    if (batchMerging || reviewableCount === 0) return
    setBatchMerging(true)
    try {
      const res = await api<BatchMergeResponse>(`${companyPath()}/rooms/${encodeURIComponent(room.id)}/tasks/batch-merge`, {
        method: 'POST',
        body: JSON.stringify({}),
      })
      for (const m of res.merged) {
        useTasksStore.getState().upsertTask(m.task)
      }
      if (res.stoppedOnError) {
        onToast(`已合并 ${res.merged.length} 项，停在「${res.stoppedOnError.title}」：${res.stoppedOnError.message}`, 'error')
      } else if (res.skippedBlocked.length > 0) {
        onToast(`已按拓扑顺序合并 ${res.merged.length} 项（另有 ${res.skippedBlocked.length} 项因前置未就绪暂未合并）`, 'info')
      } else {
        onToast(`已按依赖顺序一键合并全部 ${res.merged.length} 项任务`, 'success')
      }
    } catch (cause) {
      onToast(cause, 'error')
    } finally {
      setBatchMerging(false)
    }
  }

  return (
    <div className={styles.panel}>
      {executorsLoaded && !hasExecutor && (
        <InlineAlert tone="info">
          本机未检测到已登录的编码 CLI（仍可使用「岗位直出（文档/方案）」产出非代码交付物，或<Link to="/settings">去设置页检测 CLI</Link>）
        </InlineAlert>
      )}
      {executorError && <InlineAlert tone="danger">{executorError}</InlineAlert>}
      {!room.workspace && (
        <InlineAlert tone="info">
          未绑定代码工作区时，仍可派发「岗位直出（文档/方案）」或人工待办；绑定 Git 工作区后可使用隔离分支编码。
        </InlineAlert>
      )}
      <section className={styles.group}>
        <div className={styles.groupHead}>
          <h3>
            执行任务 <span>{executionTasks.length}</span>
          </h3>
          {reviewableCount >= 2 && (
            <Button
              size="sm"
              variant="secondary"
              type="button"
              busy={batchMerging}
              disabled={batchMerging}
              onClick={() => void handleBatchMerge()}
            >
              {batchMerging ? '正在按序合并…' : `✓ 按依赖顺序一键合并 (${reviewableCount})`}
            </Button>
          )}
        </div>
        {executionTasks.length ? (
          executionTasks.map((task) => <ExecutionTask key={task.id} task={task} allTasks={tasks} onToast={onToast} onReview={onReview} />)
        ) : (
          <EmptyState title="还没有执行任务" description="从行动项面板选择执行者并加入任务。" />
        )}
      </section>
      <section className={styles.group}>
        <h3>
          人工待办 <span>{humanTasks.length}</span>
        </h3>
        {humanTasks.length ? (
          humanTasks.map((task) => <HumanTodo key={task.id} task={task} />)
        ) : (
          <EmptyState title="暂无人工待办" description="需要亲自处理的行动项可以分配为人工待办。" />
        )}
      </section>
    </div>
  )
}
