import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type RefObject } from 'react'
import { api, ApiError } from '../api/client'
import { describeError } from '../api/errors'
import {
  getExecutorLabel,
  type CreateTaskPrResponse,
  type Task,
  type TaskAiReview,
  type TaskMergeCheck,
  type TaskVerifyResult,
} from '../api/types'
import { companyPath, useCompanyStore } from '../stores/company'
import { useRoundtableStore } from '../stores/roundtable'
import { useTasksStore } from '../stores/tasks'
import { Markdown } from './Markdown'
import { RunEvents, TaskDuration, taskStatusLabels } from './TasksPanel'
import { classifyDiffLine } from './reviewDiff'
import taskStyles from './TasksPanel.module.css'
import { Button, Dialog, EmptyState, InlineAlert, StatusBadge, taskStatusTone } from './ui'
import styles from './ReviewPanel.module.css'

function DiscardDialog({ busy, onClose, onConfirm }: { busy: boolean; onClose: () => void; onConfirm: () => void }) {
  return (
    <Dialog
      open
      title="确认丢弃工位改动？"
      onClose={() => {
        if (!busy) onClose()
      }}
      description="将先为当前改动打保留标签，再清理隔离分支与工位目录；日后仍可通过保留标签找回。"
    >
      <div className={styles.actions}>
        <Button disabled={busy} onClick={onClose}>
          取消
        </Button>
        <Button variant="danger" busy={busy} onClick={onConfirm}>
          确认丢弃
        </Button>
      </div>
    </Dialog>
  )
}

export function ReviewPanel({
  task,
  splitMode,
  onToggleSplit,
  onClose,
  onToast,
  onContinue,
  returnFocusRef,
}: {
  task: Task
  splitMode?: boolean
  onToggleSplit?: () => void
  returnFocusRef: RefObject<HTMLElement | null>
  onClose: () => void
  onToast(message: unknown, tone?: 'success' | 'error' | 'info'): void
  onContinue: () => void
}) {
  const diff = useTasksStore((state) => state.reviewDiff[task.id])
  const [loading, setLoading] = useState(!diff)
  const [diffError, setDiffError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [error, setError] = useState('')
  const [conflicts, setConflicts] = useState<string[]>([])
  const [mergeCheck, setMergeCheck] = useState<TaskMergeCheck | null>(null)
  const [busy, setBusy] = useState('')
  const [showDiscard, setShowDiscard] = useState(false)
  const [summaryExpanded, setSummaryExpanded] = useState(false)
  const [showEvents, setShowEvents] = useState(false)
  const [instruction, setInstruction] = useState('')
  const currentCompanyId = useCompanyStore((state) => state.currentId)
  const room = useRoundtableStore((state) => state.rooms.find((r) => r.id === task.roomId))
  const allPersonas = useRoundtableStore((state) => state.personas)
  const roomPersonas = useMemo(
    () =>
      room ? room.personaIds.map((pid) => allPersonas.find((p) => p.id === pid)).filter((p): p is NonNullable<typeof p> => Boolean(p)) : [],
    [room, allPersonas],
  )
  const [selectedReviewerId, setSelectedReviewerId] = useState('')
  const [workspaceVerifyPresets, setWorkspaceVerifyPresets] = useState<string[]>([])
  const [viewMode, setViewMode] = useState<'diff' | 'deliverable'>(() => (task.result?.deliverable ? 'deliverable' : 'diff'))
  const [verifyCommand, setVerifyCommand] = useState(() => {
    if (room?.workspace?.verifyCommand) return room.workspace.verifyCommand
    try {
      return (currentCompanyId && localStorage.getItem(`rt.verifyCmd.${currentCompanyId}`)) || ''
    } catch {
      return ''
    }
  })
  const [showCustomVerify, setShowCustomVerify] = useState(false)
  const [verifyResult, setVerifyResult] = useState<TaskVerifyResult | null>(() =>
    task.result?.verification
      ? {
          ok: task.result.verification.ok,
          command: task.result.verification.command,
          exitCode: task.result.verification.exitCode,
          durationMs: task.result.verification.durationMs,
          timedOut: task.result.verification.timedOut,
          truncated: Boolean(task.result.verification.truncated),
          output: task.result.verification.output,
          ranAt: task.result.verification.ranAt,
        }
      : null,
  )
  const [verifyExpanded, setVerifyExpanded] = useState(false)
  const [selectedFile, setSelectedFile] = useState<number | null>(0)
  const [collapsedFiles, setCollapsedFiles] = useState<Set<number>>(() => new Set())
  const latestRun = task.runs.at(-1) ?? ''
  const [selectedRun, setSelectedRun] = useState(latestRun)
  const runId = task.runs.includes(selectedRun) ? selectedRun : latestRun
  const reviewable = task.status === 'needs_review' || task.status === 'failed'
  const roomTasksSignature = useTasksStore((state) => (state.rooms[task.roomId]?.tasks ?? []).map((t) => `${t.id}:${t.status}`).join(','))
  const locked = useRef(false)
  const active = useRef(true)
  const closeButton = useRef<HTMLButtonElement>(null)
  const fileHeaders = useRef(new Map<number, HTMLDivElement>())
  const titleId = useId()
  const prefix = useId()
  const stat = diff?.stat ?? task.result?.diffStat
  const failureReason =
    task.result?.error ||
    (task.status === 'failed' || (task.result?.exitCode != null && task.result.exitCode !== 0)
      ? task.result?.exitCode != null
        ? `执行者退出，退出码 ${task.result.exitCode}`
        : '执行失败，暂未返回详细原因。'
      : '')
  const fileBlocks = useMemo(() => {
    if (!diff?.patch) return []
    const blocks: Array<{
      fileIndex: number
      headerText: string
      adds: number
      dels: number
      bodyLines: Array<{ text: string; kind: ReturnType<typeof classifyDiffLine> }>
    }> = []
    let current: (typeof blocks)[number] | null = null
    for (const text of diff.patch.split('\n')) {
      const kind = classifyDiffLine(text)
      if (kind === 'file') {
        current = { fileIndex: blocks.length, headerText: text, adds: 0, dels: 0, bodyLines: [] }
        blocks.push(current)
      } else {
        if (!current) {
          current = { fileIndex: 0, headerText: 'diff', adds: 0, dels: 0, bodyLines: [] }
          blocks.push(current)
        }
        if (kind === 'addition') current.adds += 1
        else if (kind === 'deletion') current.dels += 1
        current.bodyLines.push({ text, kind })
      }
    }
    return blocks
  }, [diff?.patch])
  const fileCount = fileBlocks.length
  const allCollapsed = fileCount > 0 && collapsedFiles.size >= fileCount

  function toggleFileCollapse(idx: number) {
    setCollapsedFiles((prev) => {
      const next = new Set(prev)
      if (next.has(idx)) next.delete(idx)
      else next.add(idx)
      return next
    })
  }

  function toggleCollapseAll() {
    if (allCollapsed) setCollapsedFiles(new Set())
    else setCollapsedFiles(new Set(fileBlocks.map((b) => b.fileIndex)))
  }

  const initialTaskIdRef = useRef(task.id)
  useEffect(() => {
    active.current = true
    const trigger = returnFocusRef.current
    const taskId = initialTaskIdRef.current
    closeButton.current?.focus()
    return () => {
      active.current = false
      requestAnimationFrame(() => {
        const target = trigger?.isConnected ? trigger : document.getElementById(`task-${taskId}`)
        if (target?.getClientRects().length && !target.closest('[inert]')) target.focus()
      })
    }
  }, [returnFocusRef])
  useEffect(() => {
    setSelectedRun(latestRun)
  }, [latestRun])
  const hasDeliverable = Boolean(task.result?.deliverable)
  const verificationSnapshot = task.result?.verification
  useEffect(() => {
    setCollapsedFiles(new Set())
    setViewMode(hasDeliverable ? 'deliverable' : 'diff')
    setVerifyResult(
      verificationSnapshot
        ? {
            ok: verificationSnapshot.ok,
            command: verificationSnapshot.command,
            exitCode: verificationSnapshot.exitCode,
            durationMs: verificationSnapshot.durationMs,
            timedOut: verificationSnapshot.timedOut,
            truncated: Boolean(verificationSnapshot.truncated),
            output: verificationSnapshot.output,
            ranAt: verificationSnapshot.ranAt,
          }
        : null,
    )
  }, [task.id, hasDeliverable, verificationSnapshot])

  useEffect(() => {
    if (!room?.workspace?.path || task.inPlace) {
      setWorkspaceVerifyPresets([])
      return
    }
    let current = true
    void api<{ commands: string[] }>(`${companyPath()}/rooms/${encodeURIComponent(room.id)}/workspace/verify-presets`)
      .then((res) => {
        if (current) setWorkspaceVerifyPresets(res.commands)
      })
      .catch(() => {
        if (current) setWorkspaceVerifyPresets([])
      })
    return () => {
      current = false
    }
  }, [room?.id, room?.workspace?.path, task.inPlace])
  useEffect(() => {
    if (diff || !reviewable || task.inPlace) {
      setLoading(false)
      setDiffError('')
      return
    }
    let current = true
    setLoading(true)
    setDiffError('')
    void useTasksStore
      .getState()
      .loadReviewDiff(task)
      .catch((cause: unknown) => {
        if (current) setDiffError(describeError(cause))
      })
      .finally(() => {
        if (current) setLoading(false)
      })
    return () => {
      current = false
    }
  }, [task, diff, reviewable, attempt])

  useEffect(() => {
    if (!reviewable || task.inPlace) {
      setMergeCheck(null)
      return
    }
    let current = true
    void api<TaskMergeCheck>(`${companyPath()}/tasks/${encodeURIComponent(task.id)}/merge-check`)
      .then((res) => {
        if (current) setMergeCheck(res)
      })
      .catch(() => {
        if (current) setMergeCheck(null)
      })
    return () => {
      current = false
    }
  }, [task.id, task.inPlace, reviewable, roomTasksSignature, attempt])

  async function execute(action: 'merge' | 'discard' | 'continue', customInstruction?: string) {
    const nextInstruction = (customInstruction ?? instruction).trim()
    if (locked.current || !reviewable || (action === 'continue' && !nextInstruction)) return
    locked.current = true
    setBusy(action)
    setError('')
    setConflicts([])
    try {
      if (action === 'continue') {
        await useTasksStore.getState().taskAction(task, 'continue', nextInstruction)
        if (!active.current) return
        onToast('修改意见已派回工位继续执行')
        onClose()
        onContinue()
      } else {
        const result = await useTasksStore.getState().reviewAction(task, action)
        if (!active.current) return
        onToast(
          action === 'merge'
            ? result.sha
              ? `已批准合入主分支 · ${result.sha.slice(0, 8)}`
              : '任务已标记为已合并'
            : result.note || (result.task.discardTag ? `任务已丢弃，保留标签：${result.task.discardTag}` : '任务已丢弃'),
        )
        onClose()
      }
    } catch (cause) {
      if (!active.current) return
      setShowDiscard(false)
      setError(describeError(cause))
      if (cause instanceof ApiError && cause.status === 409) {
        if (cause.code === 'merge_conflict') setConflicts(cause.files)
        if (cause.code === 'not_reviewable') await useTasksStore.getState().loadRoom(task.roomId)
      }
    } finally {
      locked.current = false
      if (active.current) setBusy('')
    }
  }

  async function runVerify(cmdOverride?: string, event?: FormEvent) {
    event?.preventDefault()
    const cmd = (cmdOverride ?? verifyCommand).trim()
    if (locked.current || !reviewable || task.inPlace || !cmd) return
    if (cmdOverride) setVerifyCommand(cmdOverride)
    locked.current = true
    setBusy('verify')
    setError('')
    try {
      try {
        if (currentCompanyId) localStorage.setItem(`rt.verifyCmd.${currentCompanyId}`, cmd)
      } catch {
        /* ignore */
      }
      const res = await api<TaskVerifyResult>(`${companyPath()}/tasks/${encodeURIComponent(task.id)}/verify`, {
        method: 'POST',
        body: JSON.stringify({ command: cmd }),
      })
      if (!active.current) return
      setVerifyResult(res)
      setVerifyExpanded(!res.ok)
      onToast(
        res.ok ? `验证通过：${res.command}` : `验证未通过（${res.timedOut ? '超时' : `退出码 ${res.exitCode ?? '未知'}`}）`,
        res.ok ? 'success' : 'error',
      )
    } catch (cause) {
      if (active.current) setError(describeError(cause))
    } finally {
      locked.current = false
      if (active.current) setBusy('')
    }
  }

  function fixWithVerifyOutput() {
    if (!verifyResult || verifyResult.ok) return
    const statusText = verifyResult.timedOut ? '执行超时' : `退出码 ${verifyResult.exitCode ?? '未知'}`
    const tail = [...verifyResult.output].slice(-6000).join('').trim()
    const prompt = [
      `在隔离分支运行验证命令 \`${verifyResult.command}\` 未通过（${statusText}），请根据以下报错修复代码并确保验证通过：`,
      ...(tail ? ['', '```text', tail, '```'] : []),
    ].join('\n')
    void execute('continue', prompt)
  }

  async function runAiReview(personaId?: string) {
    if (locked.current || !reviewable) return
    locked.current = true
    setBusy('ai-review')
    setError('')
    try {
      const res = await api<{ task: Task; aiReview: TaskAiReview }>(`${companyPath()}/tasks/${encodeURIComponent(task.id)}/ai-review`, {
        method: 'POST',
        body: JSON.stringify(personaId ? { personaId } : {}),
      })
      if (!active.current) return
      useTasksStore.getState().upsertTask(res.task)
      onToast(`${res.aiReview.reviewerName}已完成交叉预审`, 'success')
    } catch (cause) {
      if (active.current) setError(describeError(cause))
    } finally {
      locked.current = false
      if (active.current) setBusy('')
    }
  }

  function fixWithAiReview(review: TaskAiReview) {
    const items = review.concerns.map((c, idx) => {
      const loc = c.file ? `[\`${c.file}\`] ` : ''
      return `${idx + 1}. ${loc}${c.comment}`
    })
    const prompt = [
      `${review.reviewerName}（${review.reviewerTitle}）预审指出以下需要完善的问题（总评：${review.summary}），请逐项修复：`,
      '',
      ...(items.length > 0 ? items : [`1. ${review.summary}`]),
    ].join('\n')
    void execute('continue', prompt)
  }

  async function handleCreatePr() {
    if (locked.current || !reviewable || task.inPlace) return
    locked.current = true
    setBusy('pr')
    setError('')
    try {
      const res = await api<CreateTaskPrResponse>(`${companyPath()}/tasks/${encodeURIComponent(task.id)}/pr`, {
        method: 'POST',
        body: JSON.stringify({}),
      })
      if (!active.current) return
      useTasksStore.getState().upsertTask(res.task)
      if (res.prUrl) {
        onToast(`已推送分支并创建 PR${res.prNumber ? ` #${res.prNumber}` : ''}`, 'success')
      } else if (res.compareUrl) {
        onToast('分支已推送至远端，已生成一键创建 PR 链接', 'success')
        window.open(res.compareUrl, '_blank', 'noopener,noreferrer')
      } else {
        onToast(`已将分支 ${res.branch} 推送至远端`, 'success')
      }
    } catch (cause) {
      if (active.current) setError(describeError(cause))
    } finally {
      locked.current = false
      if (active.current) setBusy('')
    }
  }

  async function handleArchiveKnowledge() {
    if (locked.current || !task.result?.deliverable) return
    locked.current = true
    setBusy('archive-kb')
    setError('')
    try {
      const res = await api<{ task: Task; sourceId: string }>(`${companyPath()}/tasks/${encodeURIComponent(task.id)}/archive-knowledge`, {
        method: 'POST',
      })
      if (!active.current) return
      useTasksStore.getState().upsertTask(res.task)
      onToast('交付文档已归档存入公司知识库，后续会议可直接检索引用', 'success')
    } catch (cause) {
      if (active.current) setError(describeError(cause))
    } finally {
      locked.current = false
      if (active.current) setBusy('')
    }
  }

  function downloadDeliverable() {
    const deliv = task.result?.deliverable
    if (!deliv) return
    const filename = (deliv.relativePath ?? deliv.path).split(/[\\/]/).pop() || `${task.title}.md`
    const blob = new Blob([deliv.content], { type: 'text/markdown;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    a.click()
    URL.revokeObjectURL(url)
  }

  const verifyPresets = useMemo(() => {
    const list: string[] = []
    if (room?.workspace?.verifyCommand) list.push(room.workspace.verifyCommand)
    for (const cmd of workspaceVerifyPresets) {
      if (!list.includes(cmd)) list.push(cmd)
    }
    if (list.length === 0) {
      list.push('npm test', 'npm run typecheck', 'npm run build')
    }
    return list.slice(0, 4)
  }, [room?.workspace?.verifyCommand, workspaceVerifyPresets])

  const deliverable = task.result?.deliverable
  const aiReview = task.result?.aiReview
  const isWorkspaceFreeBuiltin = task.inPlace && task.executor === 'builtin' && !room?.workspace

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void execute('continue')
  }

  return (
    <section className={styles.panel} aria-labelledby={titleId}>
      {/* 紧凑工位检视头部 */}
      <header className={styles.header}>
        <div className={styles.topMetaRow}>
          <div className={styles.deskTagGroup}>
            <span className={styles.deskChip}>
              {task.executor === 'builtin' ? '📄 岗位交付工位' : '💻 研发隔离工位'} · {getExecutorLabel(task.executor)}
            </span>
            <StatusBadge tone={taskStatusTone(task.status)}>{taskStatusLabels[task.status]}</StatusBadge>
            <TaskDuration task={task} />
            {task.inPlace && !isWorkspaceFreeBuiltin && <StatusBadge tone="warning">无隔离</StatusBadge>}
            {verifyResult && (
              <StatusBadge tone={verifyResult.ok ? 'success' : 'danger'}>{verifyResult.ok ? '✓ 质检通过' : '✕ 质检未过'}</StatusBadge>
            )}
            {mergeCheck?.supported && mergeCheck.clean === true && !mergeCheck.dirtyWorkspace && (
              <StatusBadge tone="success">✓ 可干净合并</StatusBadge>
            )}
            {mergeCheck?.supported && mergeCheck.clean === false && (
              <StatusBadge tone="danger">⚠ 预检有冲突 ({mergeCheck.conflictFiles.length})</StatusBadge>
            )}
            {stat && (
              <span className={styles.statChip}>
                {stat.files} 文件 · <span className={taskStyles.insertions}>+{stat.insertions}</span> /{' '}
                <span className={taskStyles.deletions}>-{stat.deletions}</span>
              </span>
            )}
          </div>

          <div className={styles.headerActions}>
            {task.prUrl && (
              <a className={styles.prBadgeLink} href={task.prUrl} target="_blank" rel="noreferrer">
                {task.prNumber ? `PR #${task.prNumber} ↗` : '查看 PR ↗'}
              </a>
            )}
            {!task.inPlace && reviewable && (
              <Button
                size="sm"
                variant="secondary"
                type="button"
                busy={busy === 'pr'}
                disabled={Boolean(busy)}
                onClick={() => void handleCreatePr()}
              >
                {busy === 'pr' ? '正在推送…' : task.prUrl ? '更新远端 PR' : '推送建 PR'}
              </Button>
            )}
            {onToggleSplit && (
              <Button size="sm" type="button" variant="ghost" onClick={onToggleSplit}>
                {splitMode ? '全宽检视' : '分屏对照'}
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              type="button"
              disabled={Boolean(busy) || !reviewable || (task.inPlace && !isWorkspaceFreeBuiltin)}
              title={task.inPlace && !isWorkspaceFreeBuiltin ? '原地执行的改动已在工作区，无法自动回退' : undefined}
              onClick={() => setShowDiscard(true)}
            >
              丢弃
            </Button>
            <Button size="sm" ref={closeButton} variant="secondary" disabled={Boolean(busy)} onClick={onClose}>
              收起 ✕
            </Button>
            <button
              type="button"
              className={styles.mergePrimaryBtn}
              disabled={Boolean(busy) || !reviewable}
              onClick={() => void execute('merge')}
            >
              {busy === 'merge' ? '处理中…' : isWorkspaceFreeBuiltin ? '✓ 采纳归档' : task.inPlace ? '✓ 标记已合并' : '✓ 批准合并'}
            </button>
          </div>
        </div>

        <h1 id={titleId} className={styles.taskTitle}>
          {task.title}
        </h1>

        {task.result?.summary && (
          <div className={styles.summaryWell} aria-label="Agent 总结">
            <div id={`${prefix}-summary`} className={summaryExpanded ? styles.summaryFull : styles.summaryPreview}>
              {summaryExpanded ? <Markdown text={task.result.summary} /> : task.result.summary}
            </div>
            <button
              type="button"
              className={styles.inlineLinkBtn}
              aria-expanded={summaryExpanded}
              aria-controls={`${prefix}-summary`}
              onClick={() => setSummaryExpanded(!summaryExpanded)}
            >
              {summaryExpanded ? '收起说明' : '展开说明'}
            </button>
          </div>
        )}

        {failureReason && (
          <InlineAlert tone="danger">
            <strong>失败原因</strong>
            <p>{failureReason}</p>
          </InlineAlert>
        )}
        {reviewable &&
          (!task.inPlace || Boolean(deliverable)) &&
          (aiReview ? (
            <div className={styles.aiReviewCard} aria-label="圆桌岗位 AI 交叉预审">
              <div className={styles.aiReviewTop}>
                <div className={styles.aiReviewerMeta}>
                  <span>
                    🧐 {aiReview.reviewerName} · {aiReview.reviewerTitle}
                  </span>
                  <StatusBadge tone={aiReview.verdict === 'approve' ? 'success' : aiReview.verdict === 'concern' ? 'warning' : 'danger'}>
                    {aiReview.verdict === 'approve' ? '✓ 建议合入' : aiReview.verdict === 'concern' ? '⚠ 需留意边界' : '✕ 建议打回修复'}
                  </StatusBadge>
                </div>
                <div className={styles.aiReviewTools}>
                  {(aiReview.concerns.length > 0 || aiReview.verdict === 'reject') && (
                    <Button size="sm" variant="secondary" type="button" disabled={Boolean(busy)} onClick={() => fixWithAiReview(aiReview)}>
                      按预审意见派回修复
                    </Button>
                  )}
                  {roomPersonas.length > 1 && (
                    <select
                      aria-label="选择重审岗位"
                      className={styles.reviewerSelect}
                      value={selectedReviewerId}
                      disabled={Boolean(busy)}
                      onChange={(e) => setSelectedReviewerId(e.target.value)}
                    >
                      <option value="">自动挑人</option>
                      {roomPersonas.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} · {p.title}
                        </option>
                      ))}
                    </select>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    type="button"
                    busy={busy === 'ai-review'}
                    disabled={Boolean(busy)}
                    onClick={() => void runAiReview(selectedReviewerId || undefined)}
                  >
                    {busy === 'ai-review' ? '审阅中…' : '重审'}
                  </Button>
                </div>
              </div>
              <p className={styles.aiReviewSummary}>{aiReview.summary}</p>
              {aiReview.highlights.length > 0 && (
                <ul className={styles.aiHighlights}>
                  {aiReview.highlights.map((h, i) => (
                    <li key={i}>✓ {h}</li>
                  ))}
                </ul>
              )}
              {aiReview.concerns.length > 0 && (
                <ul className={styles.aiConcerns}>
                  {aiReview.concerns.map((c, i) => (
                    <li key={i} className={`${styles.aiConcernItem} ${c.severity === 'high' ? styles.aiConcernHigh : ''}`}>
                      <StatusBadge tone={c.severity === 'high' ? 'danger' : c.severity === 'medium' ? 'warning' : 'neutral'}>
                        {c.severity === 'high' ? '高优' : c.severity === 'medium' ? '中优' : '建议'}
                      </StatusBadge>
                      {c.file && <code className={styles.aiConcernFile}>{c.file}</code>}
                      <span>{c.comment}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : (
            <div className={styles.aiPromptBar}>
              <span>可邀请房间内的其他岗位对照会议决议预审本次产出</span>
              <div className={styles.aiReviewTools}>
                {roomPersonas.length > 0 && (
                  <select
                    aria-label="选择预审岗位"
                    className={styles.reviewerSelect}
                    value={selectedReviewerId}
                    disabled={Boolean(busy)}
                    onChange={(e) => setSelectedReviewerId(e.target.value)}
                  >
                    <option value="">自动挑选交叉岗位</option>
                    {roomPersonas.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} · {p.title}
                      </option>
                    ))}
                  </select>
                )}
                <Button
                  size="sm"
                  variant="secondary"
                  type="button"
                  busy={busy === 'ai-review'}
                  disabled={Boolean(busy)}
                  onClick={() => void runAiReview(selectedReviewerId || undefined)}
                >
                  {busy === 'ai-review' ? '正在预审…' : '🧐 岗位 AI 预审'}
                </Button>
              </div>
            </div>
          ))}
        {mergeCheck?.dirtyWorkspace && (
          <InlineAlert tone="warning">主工作目录存在未提交改动，点击批准合并前请先在主目录提交或暂存（stash）。</InlineAlert>
        )}
        {mergeCheck?.supported && mergeCheck.clean === false && conflicts.length === 0 && (
          <InlineAlert tone="danger">
            <strong>合并冲突预检</strong>
            <p>
              与当前主分支存在冲突文件：{mergeCheck.conflictFiles.join('、') || '未知文件'}
              。可先向工位下达变基/修改指令，或在主目录处理后再合并。
            </p>
          </InlineAlert>
        )}
        {mergeCheck && mergeCheck.overlaps.length > 0 && (
          <InlineAlert tone="warning">
            <strong>并行工位改动重叠提醒</strong>
            <p>
              其它活跃工位也修改了相同文件：
              {mergeCheck.overlaps.map((o) => `「${o.title}」（${o.files.join('、')}）`).join('；')}
              。先合并其中一个后，此处会自动重新预检是否冲突。
            </p>
          </InlineAlert>
        )}

        <details className={styles.eventSection} onToggle={(event) => setShowEvents(event.currentTarget.open)}>
          <summary>查看工位执行事件流</summary>
          {showEvents && (
            <>
              {task.runs.length > 1 && (
                <div className={taskStyles.runTabs} aria-label="运行记录">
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
            </>
          )}
        </details>
      </header>

      {/* 中央宽幅纯净 Diff 画布 / 岗位交付文档富文本画布 */}
      {deliverable && (task.inPlace || viewMode === 'deliverable') ? (
        <div className={styles.deliverableBody}>
          <div className={styles.deliverableToolbar}>
            <span>
              交付文档：<code className={styles.deliverablePath}>{deliverable.relativePath ?? deliverable.path}</code>
              {' · '}共 {[...deliverable.content].length} 字
            </span>
            <div className={styles.aiReviewTools}>
              {!task.inPlace && (
                <Button size="sm" variant="ghost" type="button" onClick={() => setViewMode('diff')}>
                  查看 Git Diff 源码
                </Button>
              )}
              <Button size="sm" variant="ghost" type="button" onClick={downloadDeliverable}>
                导出 .md
              </Button>
              <Button
                size="sm"
                variant="secondary"
                type="button"
                busy={busy === 'archive-kb'}
                disabled={Boolean(busy)}
                onClick={() => void handleArchiveKnowledge()}
              >
                {busy === 'archive-kb' ? '归档中…' : deliverable.archivedSourceId ? '✓ 已存入知识库（点击同步更新）' : '📚 存入公司知识库'}
              </Button>
            </div>
          </div>
          <article className={styles.deliverableContent} aria-label="岗位交付文档正文">
            <Markdown text={deliverable.content} />
          </article>
        </div>
      ) : task.inPlace ? (
        <EmptyState title="无法查看差异" description="该任务在没有 git 隔离的目录里原地执行，改动已经在工作区里。" />
      ) : !reviewable ? (
        <EmptyState title="任务当前不可审阅" description={`任务当前为“${taskStatusLabels[task.status]}”，请等待执行结束。`} />
      ) : loading ? (
        <div className={styles.statePad}>
          <InlineAlert tone="info">正在读取工位隔离分支差异…</InlineAlert>
        </div>
      ) : diffError ? (
        <div className={styles.statePad}>
          <InlineAlert
            tone="danger"
            actions={
              <Button size="sm" onClick={() => setAttempt((value) => value + 1)}>
                重试
              </Button>
            }
          >
            {diffError}
          </InlineAlert>
        </div>
      ) : (
        <div className={styles.body}>
          {diff && diff.files.length > 0 && (
            <nav className={styles.filePillsBar} aria-label="改动文件">
              <div className={styles.filePillsList}>
                {diff.files.map((file, index) => (
                  <button
                    key={file.path}
                    type="button"
                    className={`${styles.filePill} ${selectedFile === index ? styles.filePillActive : ''}`}
                    disabled={index >= fileCount}
                    aria-pressed={selectedFile === index}
                    aria-controls={`${prefix}-file-${index}`}
                    title={index >= fileCount ? `${file.path}（差异已截断）` : file.path}
                    onClick={() => {
                      setSelectedFile(index)
                      setCollapsedFiles((prev) => {
                        if (!prev.has(index)) return prev
                        const next = new Set(prev)
                        next.delete(index)
                        return next
                      })
                      fileHeaders.current.get(index)?.scrollIntoView({ block: 'start', inline: 'nearest' })
                    }}
                  >
                    <span
                      className={file.status === 'A' ? taskStyles.insertions : file.status === 'D' ? taskStyles.deletions : styles.modified}
                    >
                      {file.status}
                    </span>
                    <span>{file.path}</span>
                  </button>
                ))}
              </div>
              <div className={styles.aiReviewTools}>
                {deliverable && (
                  <button type="button" className={styles.collapseAllBtn} onClick={() => setViewMode('deliverable')}>
                    富文本预览
                  </button>
                )}
                {fileCount > 1 && (
                  <button type="button" className={styles.collapseAllBtn} onClick={toggleCollapseAll}>
                    {allCollapsed ? '全部展开' : '全部折叠'}
                  </button>
                )}
              </div>
            </nav>
          )}

          <div className={styles.diff} tabIndex={0} aria-label="Unified diff">
            {fileBlocks.length > 0 ? (
              fileBlocks.map((block) => {
                const isCollapsed = collapsedFiles.has(block.fileIndex)
                return (
                  <div key={block.fileIndex} className={styles.fileSection}>
                    <div
                      id={`${prefix}-file-${block.fileIndex}`}
                      ref={(element) => {
                        if (element) fileHeaders.current.set(block.fileIndex, element)
                        else fileHeaders.current.delete(block.fileIndex)
                      }}
                      className={styles.fileHeaderBar}
                    >
                      <button
                        type="button"
                        className={styles.fileCollapseBtn}
                        aria-expanded={!isCollapsed}
                        onClick={() => toggleFileCollapse(block.fileIndex)}
                      >
                        <span className={styles.chevron} aria-hidden="true">
                          {isCollapsed ? '▸' : '▾'}
                        </span>
                        <span className={styles.fileHeaderText}>{block.headerText}</span>
                        <span className={styles.fileStatMini}>
                          <span className={taskStyles.insertions}>+{block.adds}</span> /{' '}
                          <span className={taskStyles.deletions}>-{block.dels}</span>
                        </span>
                      </button>
                    </div>
                    {!isCollapsed && (
                      <pre>
                        {block.bodyLines.map((line, idx) => (
                          <div key={idx} className={`${styles.line} ${styles[line.kind]}`}>
                            {line.text || '\u00a0'}
                          </div>
                        ))}
                      </pre>
                    )}
                  </div>
                )
              })
            ) : (
              <div className={styles.noDiff}>暂无可显示的差异</div>
            )}
            {diff?.truncated && <p className={styles.truncated}>diff 太长已截断</p>}
          </div>
        </div>
      )}

      {/* 底部极简一体审阅动作舱（一键胶囊验证 + 单行追问续跑，告别双层大表单） */}
      <footer className={styles.footer}>
        {error && (
          <InlineAlert tone="danger">
            <p>{error}</p>
            {conflicts.length > 0 && (
              <ul className={styles.conflicts}>
                {conflicts.map((file) => (
                  <li key={file}>
                    <code>{file}</code>
                  </li>
                ))}
              </ul>
            )}
          </InlineAlert>
        )}

        {reviewable && !task.inPlace && (
          <div className={styles.verifyCompact}>
            <div className={styles.verifyRow}>
              <span className={styles.verifyLabel}>沙箱验证：</span>
              {verifyPresets.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className={styles.presetBtn}
                  disabled={Boolean(busy)}
                  onClick={() => void runVerify(preset)}
                >
                  {busy === 'verify' && verifyCommand === preset ? '验证中…' : `▶ ${preset}`}
                </button>
              ))}
              <button type="button" className={styles.presetBtn} disabled={Boolean(busy)} onClick={() => setShowCustomVerify((v) => !v)}>
                {showCustomVerify ? '收起命令' : '自定义…'}
              </button>

              {verifyResult && (
                <span className={styles.verifyInlineStatus}>
                  <StatusBadge tone={verifyResult.ok ? 'success' : 'danger'}>
                    {verifyResult.ok
                      ? `✓ 通过 (${(verifyResult.durationMs / 1000).toFixed(1)}s)`
                      : `✕ ${verifyResult.timedOut ? '超时' : `退出码 ${verifyResult.exitCode ?? '异常'}`}`}
                  </StatusBadge>
                  {verifyResult.output && (
                    <button type="button" className={styles.inlineLinkBtn} onClick={() => setVerifyExpanded((v) => !v)}>
                      {verifyExpanded ? '收起日志' : '日志'}
                    </button>
                  )}
                  {!verifyResult.ok && (
                    <button type="button" className={styles.fixPillBtn} disabled={Boolean(busy)} onClick={fixWithVerifyOutput}>
                      带报错续跑修复
                    </button>
                  )}
                </span>
              )}
            </div>

            {showCustomVerify && (
              <form className={styles.customVerifyForm} onSubmit={(e) => void runVerify(undefined, e)}>
                <input
                  type="text"
                  name="verifyCommand"
                  className={styles.compactInput}
                  spellCheck={false}
                  maxLength={500}
                  disabled={Boolean(busy)}
                  value={verifyCommand}
                  onChange={(e) => setVerifyCommand(e.target.value)}
                  placeholder="输入单测或构建命令，如 pnpm test"
                />
                <Button size="sm" type="submit" variant="secondary" disabled={Boolean(busy) || !verifyCommand.trim()}>
                  {busy === 'verify' ? '运行中…' : '运行'}
                </Button>
              </form>
            )}

            {verifyExpanded && verifyResult?.output && <pre className={styles.verifyOutput}>{verifyResult.output}</pre>}
          </div>
        )}

        <form className={styles.continueBar} onSubmit={submit}>
          <input
            type="text"
            name="instruction"
            aria-label="追加指令继续"
            className={styles.continueInput}
            required
            maxLength={20000}
            disabled={Boolean(busy) || !reviewable}
            value={instruction}
            onChange={(event) => setInstruction(event.target.value)}
            placeholder="有细节要调整？直接输入修改意见派回工位继续执行…"
          />
          <button type="submit" className={styles.continueSubmitBtn} disabled={Boolean(busy) || !reviewable || !instruction.trim()}>
            {busy === 'continue' ? '提交中…' : '续跑 ↵'}
          </button>
        </form>
      </footer>

      {showDiscard && (
        <DiscardDialog busy={busy === 'discard'} onClose={() => setShowDiscard(false)} onConfirm={() => void execute('discard')} />
      )}
    </section>
  )
}
