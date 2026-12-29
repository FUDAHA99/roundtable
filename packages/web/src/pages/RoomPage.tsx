import { companyPath } from '../stores/company'
import { useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type DragEvent, type FormEvent, type ReactNode } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { api, ApiError } from '../api/client'
import { describeError } from '../api/errors'
import { normalizeBindingCommand } from '../lib/bridgeBinding'
import { applyMentionPick, filterMentionPersonas, findActiveMention, type MentionRange } from '../lib/mentionInput'
import { useShell } from '../components/shell/ShellContext'
import {
  PLATFORM_LABELS,
  personaColor,
  statusLabels,
  type Message,
  type MessageAttachment,
  type Persona,
  type Room,
  type Task,
  type Turn,
} from '../api/types'
import { emptyRoomBridge, useBridgeStore } from '../stores/bridge'
import { healthTone, healthLabels } from '../components/BridgeHealth'
import type { connectWs } from '../api/ws'
import { Markdown } from '../components/Markdown'
import { DiscussionToolTraces } from '../components/DiscussionToolTraces'
import { KnowledgeReferences } from '../components/KnowledgeReferences'
import { WorkspaceFilePicker } from '../components/WorkspaceFilePicker'
import { useDiscussion, useDiscussionMessages, type ActiveToolCall } from '../stores/discussion'
import { useRoundtableStore } from '../stores/roundtable'
import { useSettingsStore } from '../stores/settings'
import { useSummariesStore } from '../stores/summaries'
import { useTasksStore } from '../stores/tasks'
import {
  Button,
  Dialog,
  EmptyState,
  Field,
  IconButton,
  Icon,
  InlineAlert,
  Input,
  Panel,
  Select,
  StatusBadge,
  Switch,
  Textarea,
} from '../components/ui'
import styles from './RoomPage.module.css'

const endReasons: Record<NonNullable<Turn['endReason']>, string> = {
  converged: '收敛',
  budget: '预算用尽',
  user_stop: '已结束',
  error: '出错',
}
type Props = {
  roomId: string
  ws: ReturnType<typeof connectWs> | null
  visible?: boolean
  detailsToggle?: ReactNode
  onReviewTask?: (task: Task) => void
}
type DisplayMessage = Pick<
  Message,
  'id' | 'senderId' | 'senderName' | 'senderType' | 'content' | 'createdAt' | 'kind' | 'refs' | 'origin' | 'attachments' | 'toolCalls'
> & {
  roomId?: string
  seq?: number
  turnId?: string
  activeTool?: ActiveToolCall
}

type PendingImage = {
  key: string
  name: string
  mime: 'image/png' | 'image/jpeg' | 'image/webp'
  size: number
  dataUrl: string
}

const ALLOWED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp'])
const MAX_IMAGE_SIZE = 5 * 1024 * 1024
const MAX_IMAGES_COUNT = 4

function attachmentUrl(roomId: string, attId: string): string {
  return `${companyPath()}/rooms/${encodeURIComponent(roomId)}/attachments/${encodeURIComponent(attId)}`
}

function MessageBubble({
  message,
  persona,
  dimmed = false,
  streaming = false,
  canStart = false,
  starting = false,
  startBlockedHint = '本轮结束后可开启下一轮讨论',
  reviewReadyTask,
  onStart,
  onOpenReview,
  onForkAt,
  onPreviewImage,
}: {
  message: DisplayMessage
  persona?: Persona
  dimmed?: boolean
  streaming?: boolean
  canStart?: boolean
  starting?: boolean
  startBlockedHint?: string
  reviewReadyTask?: Task
  onStart?: () => void
  onOpenReview?: (task: Task) => void
  onForkAt?: (opts: { upToSeq?: number; upToTurnId?: string }) => void
  onPreviewImage?: (img: { name: string; url: string }) => void
}) {
  if (message.kind === 'digest') {
    return (
      <Panel id={`discussion-message-${message.id}`} tabIndex={-1} className={styles.digest} aria-label="进度摘要">
        <div className={styles.digestHeading}>
          <strong>进度摘要 ·</strong>
          <time dateTime={message.createdAt}>{new Date(message.createdAt).toLocaleString('zh-CN')}</time>
        </div>
        <Markdown text={message.content} />
        <div className={styles.digestActions}>
          <Button size="sm" type="button" disabled={!canStart || starting} onClick={onStart}>
            {starting ? '正在开始…' : '以此开下一轮'}
          </Button>
          {!canStart && <span>{startBlockedHint}</span>}
        </div>
      </Panel>
    )
  }
  if (message.senderType === 'system') {
    return (
      <div className={`${styles.systemMessage} ${message.kind === 'failed_step' ? styles.failed : ''}`}>
        {message.kind === 'failed_step' && <Icon name="alert" />}
        <Markdown text={message.content} />
      </div>
    )
  }
  const isUser = message.senderType === 'user'
  const isGuest = message.senderType === 'guest'
  const isConvergence = message.kind === 'convergence'
  const isQuestion = message.kind === 'moderator_question'
  const stat = reviewReadyTask?.result?.diffStat

  return (
    <article
      id={`discussion-message-${message.id}`}
      tabIndex={-1}
      className={`${styles.message} ${isUser ? styles.userMessage : ''} ${isGuest ? styles.guestMessage : ''} ${dimmed ? styles.messageDimmed : ''}`}
      aria-label={`${message.senderName}的发言`}
    >
      <span
        className={`${styles.avatar} ${isUser ? styles.userAvatar : ''}`}
        style={isUser || isGuest ? undefined : { backgroundColor: personaColor(message.senderId ?? message.senderName) }}
        aria-hidden="true"
      >
        {isUser ? '你' : (isGuest ? message.senderName.replace(/^(客户|同事)·/, '') : message.senderName).slice(0, 1)}
      </span>
      <div className={styles.messageMain}>
        <div className={styles.messageMeta}>
          <strong>{isUser ? '你 · 创始人' : message.senderName}</strong>
          {isGuest && message.origin && (
            <StatusBadge tone="info">
              {(PLATFORM_LABELS as Record<string, string>)[message.origin.platform] ?? message.origin.platform}
            </StatusBadge>
          )}
          {persona && !isGuest && <span className={styles.roleTag}>{persona.title}</span>}
          <time dateTime={message.createdAt} title={new Date(message.createdAt).toLocaleString('zh-CN')}>
            {new Date(message.createdAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
          </time>
        </div>
        <div className={`${styles.messageContent} ${isConvergence ? styles.convergence : isQuestion ? styles.question : ''}`}>
          {isConvergence && (
            <div className={styles.memoHeader}>
              <span className={styles.messageLabel}>✦ 圆桌决议备忘录</span>
              <div className={styles.memoHeaderActions}>
                {onForkAt && (message.seq || message.turnId) && (
                  <button
                    type="button"
                    className={styles.memoForkBtn}
                    title="以此轮结论为基线分叉出一间平行讨论室，推演对比另一套方案"
                    onClick={() => onForkAt({ upToSeq: message.seq, upToTurnId: message.turnId })}
                  >
                    ⑂ 从此轮分叉推演
                  </button>
                )}
                {reviewReadyTask && onOpenReview && !reviewReadyTask.inPlace && (
                  <button type="button" className={styles.memoReviewBtn} onClick={() => onOpenReview(reviewReadyTask)}>
                    展开工位代码变更{stat ? ` (+${stat.insertions}/-${stat.deletions})` : ''} →
                  </button>
                )}
              </div>
            </div>
          )}
          {isQuestion && <span className={styles.messageLabel}>⏳ 主持人提问，请拍板回复</span>}
          {message.activeTool && <DiscussionToolTraces activeTool={message.activeTool} />}
          {message.content && <Markdown text={message.content} />}
          {message.attachments && message.attachments.length > 0 && message.roomId && (
            <div className={styles.attachmentGrid}>
              {message.attachments.map((att) => {
                const url = attachmentUrl(message.roomId!, att.id)
                return (
                  <button
                    key={att.id}
                    type="button"
                    className={styles.attachmentThumbBtn}
                    title={`点击放大查看 ${att.name}`}
                    onClick={() => onPreviewImage?.({ name: att.name, url })}
                  >
                    <img src={url} alt={att.name} className={styles.attachmentThumbImg} loading="lazy" />
                  </button>
                )
              })}
            </div>
          )}
          {streaming && (message.content || !message.activeTool) && <span className={styles.cursor} aria-label="正在生成" />}
        </div>
        <DiscussionToolTraces traces={message.toolCalls} />
        <KnowledgeReferences refs={message.refs} />
      </div>
    </article>
  )
}

export function RoomPage(props: Props) {
  return <DiscussionRoom key={props.roomId} {...props} />
}

function DiscussionRoom({ roomId, ws, visible = true, detailsToggle, onReviewTask }: Props) {
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const { onToast } = useShell()
  const bridge = useBridgeStore((state) => state.rooms[roomId] ?? emptyRoomBridge)
  useEffect(() => {
    let mounted = true
    const syncRoom = () => {
      void useBridgeStore.getState().loadRoom(roomId)
      void useTasksStore
        .getState()
        .loadRoom(roomId)
        .catch((cause: unknown) => {
          if (mounted) onToast(describeError(cause), 'error')
        })
    }
    syncRoom()
    const off = ws?.status$.subscribe(() => {
      if (ws.status$.getSnapshot() === 'connected') {
        syncRoom()
      }
    })
    return () => {
      mounted = false
      off?.()
    }
  }, [roomId, ws, onToast])

  const room = useRoundtableStore((state) => state.rooms.find((candidate) => candidate.id === roomId))
  const personas = useRoundtableStore((state) => state.personas)
  const roomTasks = useTasksStore((state) => state.rooms[roomId]?.tasks ?? [])
  const reviewReadyTask = [...roomTasks].reverse().find((t) => t.status === 'needs_review' && !t.inPlace)
  const storedSummary = useSummariesStore((state) => state.rooms[roomId])
  const summary = storedSummary?.turnId === room?.currentTurnId ? storedSummary : undefined
  const [summaryError, setSummaryError] = useState('')
  const [summaryReload, setSummaryReload] = useState(0)
  const { messages, draft, turns, loading, loadError, notice, acceptMessage, refresh } = useDiscussion(roomId, ws)
  const messageFocus = useDiscussionMessages((state) => state.focus)
  const [input, setInput] = useState('')
  const [filterPersonaId, setFilterPersonaId] = useState<string | null>(null)
  const [mentionRange, setMentionRange] = useState<MentionRange | null>(null)
  const [mentionIndex, setMentionIndex] = useState(0)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const [bindingCommand, setBindingCommand] = useState<string | null>(null)
  const [command, setCommand] = useState('')
  const [exporting, setExporting] = useState(false)
  const [attaching, setAttaching] = useState(false)
  const [pendingImages, setPendingImages] = useState<PendingImage[]>([])
  const [dragActive, setDragActive] = useState(false)
  const [lightbox, setLightbox] = useState<{ name: string; url: string } | null>(null)
  const imageInputRef = useRef<HTMLInputElement>(null)
  const [sending, setSending] = useState(false)
  const [actionError, setActionError] = useState('')
  const [budgetExceededAction, setBudgetExceededAction] = useState<'start' | 'resume' | null>(null)
  const [modelError, setModelError] = useState('')
  const [forkDialog, setForkDialog] = useState<{
    title: string
    baseline: string
    upToSeq?: number
    branchNote: string
    autoStart: boolean
  } | null>(null)
  const [forking, setForking] = useState(false)
  const [forkError, setForkError] = useState('')
  const settings = useSettingsStore((state) => state.settings)
  const loadSettings = useSettingsStore((state) => state.load)
  useEffect(() => {
    let mounted = true
    void loadSettings().catch((cause: unknown) => {
      if (mounted) setModelError(describeError(cause))
    })
    return () => {
      mounted = false
    }
  }, [loadSettings])
  const noModel = settings !== null && !(settings.llm.baseUrl && settings.llm.defaultModel)
  const moreRef = useRef<HTMLButtonElement>(null)
  const [controlsOpen, setControlsOpen] = useState(false)
  const [showBottom, setShowBottom] = useState(false)
  const controls = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const following = useRef(true)
  const composing = useRef(false)
  const active = useRef(true)
  const busyCommand = useRef(false)
  const busySending = useRef(false)
  const latestTurn = [...turns].reverse().find((turn) => turn.endedAt)
  const lastMessage = messages.at(-1)
  const personaById = new Map(personas.map((persona) => [persona.id, persona]))
  const roomRoster = (room?.personaIds ?? []).map((id) => personaById.get(id)).filter((p): p is Persona => Boolean(p))
  const mentionCandidates = mentionRange ? filterMentionPersonas(roomRoster, mentionRange.query) : []

  // 支持从数字总部虚拟办公室点击席位携带 ?mention=姓名 自动填入 @点名
  useEffect(() => {
    const targetName = searchParams.get('mention')
    if (!targetName) return
    const token = `@${targetName} `
    setInput((prev) => (prev.includes(`@${targetName}`) ? prev : prev ? `${prev} ${token}` : token))
    const next = new URLSearchParams(searchParams)
    next.delete('mention')
    setSearchParams(next, { replace: true })
    requestAnimationFrame(() => {
      const el = inputRef.current
      if (el) {
        el.focus()
        el.setSelectionRange(el.value.length, el.value.length)
      }
    })
  }, [searchParams, setSearchParams])

  function syncMention(nextValue: string, caret: number | null) {
    const found = findActiveMention(nextValue, caret ?? nextValue.length)
    setMentionRange(found)
    setMentionIndex(0)
  }

  function pickMention(persona: Persona) {
    if (!mentionRange) return
    const { nextText, nextCaret } = applyMentionPick(input, mentionRange, persona.name)
    setInput(nextText)
    setMentionRange(null)
    setMentionIndex(0)
    requestAnimationFrame(() => {
      const el = inputRef.current
      if (el) {
        el.focus()
        el.setSelectionRange(nextCaret, nextCaret)
      }
    })
  }

  function handleSeatClick(persona: Persona) {
    setFilterPersonaId((prev) => (prev === persona.id ? null : persona.id))
    const token = `@${persona.name}`
    let nextText = input
    if (!nextText.includes(token)) {
      nextText = nextText.length > 0 && !/\s$/.test(nextText) ? `${nextText} ${token} ` : `${nextText}${token} `
      setInput(nextText)
    }
    setMentionRange(null)
    requestAnimationFrame(() => {
      const el = inputRef.current
      if (el) {
        el.focus()
        const end = nextText.length
        el.setSelectionRange(end, end)
      }
    })
  }

  function triggerAtButton() {
    const el = inputRef.current
    const caret = el?.selectionStart ?? input.length
    const before = input.slice(0, caret)
    const after = input.slice(caret)
    const prefix = before.length > 0 && !/\s$/.test(before) ? `${before} @` : `${before}@`
    const nextText = `${prefix}${after}`
    const nextCaret = prefix.length
    setInput(nextText)
    syncMention(nextText, nextCaret)
    requestAnimationFrame(() => {
      if (el) {
        el.focus()
        el.setSelectionRange(nextCaret, nextCaret)
      }
    })
  }

  useEffect(() => {
    let mounted = true
    const load = () => {
      setSummaryError('')
      void useSummariesStore
        .getState()
        .load(roomId)
        .catch((cause: unknown) => {
          if (mounted) setSummaryError(describeError(cause))
        })
    }
    load()
    const offStatus = ws?.status$.subscribe(() => {
      if (ws.status$.getSnapshot() === 'connected') load()
    })
    return () => {
      mounted = false
      offStatus?.()
    }
  }, [roomId, room?.currentTurnId, ws, summaryReload])

  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [])

  useEffect(() => {
    if (!controlsOpen) return
    const closeOutside = (event: PointerEvent) => {
      if (!controls.current?.contains(event.target as Node)) setControlsOpen(false)
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setControlsOpen(false)
        moreRef.current?.focus()
      }
    }
    document.addEventListener('pointerdown', closeOutside)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOutside)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [controlsOpen])

  useEffect(
    () =>
      ws?.onBatch((events) => {
        for (const event of events) {
          if (
            event.roomId === roomId &&
            event.type === 'engine:error' &&
            typeof event.error === 'string' &&
            event.error.includes('无法连接模型端点：')
          ) {
            setModelError(describeError(new ApiError(400, 'llm_unreachable', event.error)))
          }
        }
      }),
    [roomId, ws],
  )

  useLayoutEffect(() => {
    const element = scroller.current
    if (visible && following.current && element) element.scrollTop = element.scrollHeight
  }, [messages, draft, latestTurn, loading, room?.status, visible])

  useLayoutEffect(() => {
    if (!visible || messageFocus?.roomId !== roomId || !scroller.current) return
    const element = document.getElementById(`discussion-message-${messageFocus.messageId}`)
    if (!element || !scroller.current.contains(element)) return
    following.current = messageFocus.bottom
    if (messageFocus.bottom) scroller.current.scrollTop = scroller.current.scrollHeight
    else element.scrollIntoView({ block: 'start' })
    element.focus({ preventScroll: true })
    setShowBottom(!messageFocus.bottom)
    useDiscussionMessages.getState().clearFocus(messageFocus)
  }, [roomId, messageFocus, messages, visible])

  function scrollToBottom() {
    following.current = true
    setShowBottom(false)
    if (scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight
  }

  async function control(action: string, forceBudget = false) {
    if (busyCommand.current) return
    if ((action === 'start' || action === 'resume') && noModel) return
    busyCommand.current = true
    setControlsOpen(false)
    setCommand(action)
    setActionError('')
    setBudgetExceededAction(null)
    if (action === 'start' || action === 'resume') setModelError('')
    try {
      await api(`${companyPath()}/rooms/${encodeURIComponent(roomId)}/engine/${action}`, {
        method: 'POST',
        ...(forceBudget ? { body: JSON.stringify({ force: true }) } : {}),
      })
      if (active.current) await refresh()
    } catch (error) {
      if (active.current) {
        if (error instanceof ApiError && error.code === 'llm_not_configured') {
          void loadSettings().catch((cause: unknown) => {
            if (active.current) setModelError(describeError(cause))
          })
        }
        if (error instanceof ApiError && error.code === 'daily_budget_exceeded' && (action === 'start' || action === 'resume')) {
          setBudgetExceededAction(action)
          setActionError(describeError(error))
        } else if (error instanceof ApiError && (error.code === 'llm_unreachable' || error.code === 'llm_not_configured')) {
          setModelError(describeError(error))
        } else {
          setActionError(describeError(error))
        }
      }
    } finally {
      busyCommand.current = false
      if (active.current) setCommand('')
    }
  }

  function openForkDialog(preset?: { upToSeq?: number; upToTurnId?: string }) {
    if (!room) return
    setControlsOpen(false)
    setForkError('')
    setForkDialog({
      title: `${room.title} · 方案 B 推演`,
      baseline: preset?.upToTurnId ? `turn:${preset.upToTurnId}` : preset?.upToSeq ? `seq:${preset.upToSeq}` : 'latest',
      upToSeq: preset?.upToSeq,
      branchNote: '',
      autoStart: !noModel,
    })
  }

  async function submitFork(event: FormEvent) {
    event.preventDefault()
    if (!forkDialog || forking || !room) return
    setForking(true)
    setForkError('')
    try {
      const payload: {
        title?: string
        upToTurnId?: string
        upToSeq?: number
        branchNote?: string
        autoStart?: boolean
      } = {
        title: forkDialog.title.trim() || `${room.title} · 分叉推演`,
        ...(forkDialog.branchNote.trim() ? { branchNote: forkDialog.branchNote.trim() } : {}),
        autoStart: forkDialog.autoStart && !noModel,
      }
      if (forkDialog.baseline.startsWith('turn:')) {
        payload.upToTurnId = forkDialog.baseline.slice(5)
      } else if (forkDialog.baseline.startsWith('seq:')) {
        payload.upToSeq = Number(forkDialog.baseline.slice(4))
      }
      const res = await api<{ room: Room; autoStarted: boolean; autoStartBlockedReason?: string }>(
        `${companyPath()}/rooms/${encodeURIComponent(roomId)}/fork`,
        { method: 'POST', body: JSON.stringify(payload) },
      )
      if (!active.current) return
      useRoundtableStore.getState().upsertRoom(res.room)
      setForkDialog(null)
      onToast(
        res.autoStartBlockedReason
          ? `已创建分叉讨论室（未自动开会：${res.autoStartBlockedReason}）`
          : res.autoStarted
            ? '已创建分叉讨论室并自动开始推演'
            : '已创建分叉讨论室',
      )
      void navigate(`/rooms/${encodeURIComponent(res.room.id)}`)
    } catch (cause) {
      if (active.current) setForkError(describeError(cause))
    } finally {
      if (active.current) setForking(false)
    }
  }

  async function exportMarkdown() {
    if (exporting) return
    setControlsOpen(false)
    setExporting(true)
    setActionError('')
    try {
      const res = await api<{ filename: string; markdown: string }>(
        `${companyPath()}/rooms/${encodeURIComponent(roomId)}/export?transcript=1`,
      )
      if (!active.current) return
      const blob = new Blob([res.markdown], { type: 'text/markdown;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = res.filename
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      onToast(`已导出纪要：${res.filename}`)
    } catch (error) {
      if (active.current) setActionError(describeError(error))
    } finally {
      if (active.current) setExporting(false)
    }
  }

  function readFileAsDataUrl(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result ?? ''))
      reader.onerror = () => reject(new Error(`读取图片「${file.name}」失败`))
      reader.readAsDataURL(file)
    })
  }

  async function addImageFiles(fileList: File[]) {
    if (fileList.length === 0) return
    setActionError('')
    const availableSlots = MAX_IMAGES_COUNT - pendingImages.length
    if (availableSlots <= 0) {
      setActionError(`每条消息最多附带 ${MAX_IMAGES_COUNT} 张图片`)
      return
    }
    const nextItems: PendingImage[] = []
    for (const file of fileList.slice(0, availableSlots)) {
      if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
        setActionError('只支持 PNG、JPG、WebP 格式的图片')
        continue
      }
      if (file.size > MAX_IMAGE_SIZE) {
        setActionError(`图片「${file.name || '截图'}」超过 5 MB 上限`)
        continue
      }
      if (file.size === 0) continue
      const ext = file.type === 'image/png' ? 'png' : file.type === 'image/jpeg' ? 'jpg' : 'webp'
      const name =
        file.name && file.name.trim() ? file.name.trim() : `截图-${new Date().toTimeString().slice(0, 8).replace(/:/g, '')}.${ext}`
      try {
        const dataUrl = await readFileAsDataUrl(file)
        nextItems.push({
          key: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          name,
          mime: file.type as PendingImage['mime'],
          size: file.size,
          dataUrl,
        })
      } catch (err) {
        setActionError(describeError(err))
      }
    }
    if (fileList.length > availableSlots) {
      onToast(`每条消息最多 ${MAX_IMAGES_COUNT} 张图片，超出部分已忽略`, 'info')
    }
    if (nextItems.length > 0) {
      setPendingImages((prev) => [...prev, ...nextItems].slice(0, MAX_IMAGES_COUNT))
    }
  }

  function handlePaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const items = Array.from(event.clipboardData?.items ?? [])
    const imageFiles = items
      .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
      .map((item) => item.getAsFile())
      .filter((f): f is File => Boolean(f))
    if (imageFiles.length > 0) {
      event.preventDefault()
      void addImageFiles(imageFiles)
    }
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault()
    setDragActive(false)
    const files = Array.from(event.dataTransfer?.files ?? []).filter((f) => f.type.startsWith('image/'))
    if (files.length > 0) void addImageFiles(files)
  }

  async function send(event?: FormEvent, asIdea = false) {
    event?.preventDefault()
    const text = input.trim()
    if ((!text && pendingImages.length === 0) || busySending.current) return
    const binding = text && pendingImages.length === 0 ? normalizeBindingCommand(text) : null
    if (binding && !asIdea) {
      setBindingCommand(binding)
      return
    }
    setBindingCommand(null)
    busySending.current = true
    setSending(true)
    setActionError('')
    try {
      let uploadedAttachments: MessageAttachment[] | undefined
      if (pendingImages.length > 0) {
        const up = await api<{ attachments: MessageAttachment[] }>(`${companyPath()}/rooms/${encodeURIComponent(roomId)}/attachments`, {
          method: 'POST',
          body: JSON.stringify({
            files: pendingImages.map((img) => ({
              name: img.name,
              mime: img.mime,
              dataBase64: img.dataUrl,
            })),
          }),
        })
        uploadedAttachments = up.attachments
      }
      const result = await api<{ message: Message }>(`${companyPath()}/rooms/${encodeURIComponent(roomId)}/engine/interject`, {
        method: 'POST',
        body: JSON.stringify({
          text,
          ...(uploadedAttachments ? { attachments: uploadedAttachments } : {}),
        }),
      })
      if (!active.current) return
      acceptMessage(result.message)
      setInput((current) => (current === input ? '' : current))
      setPendingImages([])
      setMentionRange(null)
      scrollToBottom()
    } catch (error) {
      if (active.current) setActionError(describeError(error))
    } finally {
      busySending.current = false
      if (active.current) setSending(false)
    }
  }

  if (!room)
    return (
      <EmptyState
        title={loading ? '正在加载房间…' : loadError ? '房间加载失败' : '没有找到这个房间'}
        description={loadError || (loading ? '请稍候。' : '请从侧栏选择其他房间。')}
        action={
          loadError ? (
            <Button size="sm" onClick={() => void refresh()}>
              重试
            </Button>
          ) : undefined
        }
      />
    )

  const statusHint =
    room.status === 'running'
      ? '下一位发言前会读到'
      : room.status === 'paused' && lastMessage?.kind === 'moderator_question'
        ? noModel
          ? '配置模型后可继续'
          : '回复后自动继续'
        : 'Enter 发送'
  const readyStat = reviewReadyTask?.result?.diffStat

  return (
    <section className={styles.room} aria-label={room.title}>
      {/* 方案 B 极简 46px 单行无框感顶栏（零大横幅遮挡，释放 85%+ 阅读画布） */}
      <header className={styles.toolbar}>
        <div className={styles.titleRow}>
          <span className={styles.crumbPrefix}>圆桌议题 /</span>
          <h1>{room.title}</h1>
          <StatusBadge
            tone={room.status === 'paused' ? 'warning' : ['running', 'converging', 'extracting'].includes(room.status) ? 'info' : 'neutral'}
            dot={room.status === 'running'}
          >
            {statusLabels[room.status]}
          </StatusBadge>
          {room.forkedFrom && (
            <Link
              to={`/rooms/${encodeURIComponent(room.forkedFrom.roomId)}`}
              className={styles.forkSourceTag}
              title={`分叉自「${room.forkedFrom.roomTitle}」（继承前 ${room.forkedFrom.upToSeq} 条发言），点击跳回源房间对比`}
            >
              <Icon name="fork" />
              分叉自 {room.forkedFrom.roomTitle}
            </Link>
          )}
          {room.workspace && (
            <span className={styles.workspaceTag} title={room.workspace.path}>
              <Icon name="folder" />
              {room.workspace.path.split(/[\\/]/).filter(Boolean).at(-1) || room.workspace.path}
              {room.workspace.isGit && <span className={styles.git}>git</span>}
            </span>
          )}
          {bridge.binding && (
            <StatusBadge
              dot
              tone={bridge.binding.status === 'broken' ? 'warning' : healthTone(bridge.connection?.health)}
              title={bridge.binding.lastError ?? bridge.connection?.health.detail}
            >
              {bridge.connection ? PLATFORM_LABELS[bridge.connection.platform] : '群聊'} ·{' '}
              {bridge.binding.status === 'broken' ? '异常' : bridge.connection ? healthLabels[bridge.connection.health.state] : '同步中'}
            </StatusBadge>
          )}
        </div>

        <div className={styles.toolbarActions}>
          {noModel && !modelError && (
            <Link to="/settings" className={styles.modelPill} title="尚未配置讨论模型，点击前往设置">
              未配模型 · 去设置 →
            </Link>
          )}
          {reviewReadyTask && onReviewTask && (
            <button type="button" className={styles.worktreeReadyPill} onClick={() => onReviewTask(reviewReadyTask)}>
              💻 工位代码{readyStat ? ` +${readyStat.insertions}/-${readyStat.deletions}` : ''}
            </button>
          )}
          {detailsToggle}
          <div className={styles.controlsWrap} ref={controls}>
            <IconButton
              ref={moreRef}
              size="sm"
              className={styles.controlsToggle}
              label="讨论控制菜单"
              aria-expanded={controlsOpen}
              aria-controls="discussion-controls"
              onClick={() => setControlsOpen(!controlsOpen)}
            >
              <Icon name="menu" />
            </IconButton>
            <div id="discussion-controls" className={`${styles.controls} ${controlsOpen ? styles.controlsOpen : ''}`}>
              <Button
                size="sm"
                type="button"
                variant="ghost"
                icon={<Icon name="fork" />}
                disabled={loading}
                title="复制当前阵容与上下文，分叉出平行房间推演另一套方案"
                onClick={() => openForkDialog()}
              >
                分叉推演
              </Button>
              <Button
                size="sm"
                type="button"
                variant="ghost"
                icon={<Icon name="download" />}
                disabled={exporting || loading}
                onClick={() => void exportMarkdown()}
              >
                {exporting ? '导出中…' : '导出纪要'}
              </Button>
              {(room.status === 'idle' || room.status === 'ended') && (
                <Button
                  size="sm"
                  type="button"
                  variant="primary"
                  icon={<Icon name="play" />}
                  disabled={Boolean(command) || loading || noModel}
                  title={noModel ? '先在设置里选择讨论模型' : undefined}
                  onClick={() => void control('start')}
                >
                  {command === 'start' ? '正在开始…' : '开始讨论'}
                </Button>
              )}
              {room.status === 'running' && (
                <>
                  <Button
                    size="sm"
                    type="button"
                    icon={<Icon name="pause" />}
                    disabled={Boolean(command)}
                    onClick={() => void control('pause')}
                  >
                    暂停
                  </Button>
                  <Button size="sm" type="button" variant="secondary" disabled={Boolean(command)} onClick={() => void control('converge')}>
                    要求收敛
                  </Button>
                </>
              )}
              {room.status === 'paused' && (
                <Button
                  size="sm"
                  type="button"
                  variant="primary"
                  icon={<Icon name="play" />}
                  disabled={Boolean(command) || noModel}
                  title={noModel ? '先在设置里选择讨论模型' : undefined}
                  onClick={() => void control('resume')}
                >
                  继续
                </Button>
              )}
              {(room.status === 'running' || room.status === 'paused') && (
                <Button size="sm" type="button" variant="danger" disabled={Boolean(command)} onClick={() => void control('stop')}>
                  结束
                </Button>
              )}
              {(room.status === 'converging' || room.status === 'extracting') && <span className={styles.controlStatus}>正在收敛…</span>}
            </div>
          </div>
        </div>
      </header>

      {modelError && (
        <div className={styles.alertStrip}>
          <InlineAlert tone="danger">
            {modelError} <Link to="/settings">去设置检查</Link>
          </InlineAlert>
        </div>
      )}
      {loadError && (
        <div className={styles.alertStrip}>
          <InlineAlert
            tone="danger"
            actions={
              <Button size="sm" onClick={() => void refresh()}>
                重新加载
              </Button>
            }
          >
            {loadError}
          </InlineAlert>
        </div>
      )}
      {actionError && (
        <div className={styles.alertStrip}>
          <InlineAlert
            tone={budgetExceededAction ? 'warning' : 'danger'}
            actions={
              budgetExceededAction ? (
                <>
                  <Button size="sm" variant="primary" disabled={Boolean(command)} onClick={() => void control(budgetExceededAction, true)}>
                    本轮强制放行
                  </Button>
                  <Button size="sm" variant="secondary" onClick={() => void navigate('/usage')}>
                    去调整预算
                  </Button>
                  <IconButton
                    label="关闭提示"
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setActionError('')
                      setBudgetExceededAction(null)
                    }}
                  >
                    <Icon name="x" />
                  </IconButton>
                </>
              ) : (
                <IconButton label="关闭错误提示" size="sm" variant="ghost" onClick={() => setActionError('')}>
                  <Icon name="x" />
                </IconButton>
              )
            }
          >
            {actionError}
          </InlineAlert>
        </div>
      )}
      {notice && (
        <div className={styles.alertStrip}>
          <InlineAlert tone="info">{notice}</InlineAlert>
        </div>
      )}
      {summaryError && (
        <div className={styles.alertStrip}>
          <InlineAlert
            tone="danger"
            actions={
              <Button size="sm" onClick={() => setSummaryReload((value) => value + 1)}>
                重试
              </Button>
            }
          >
            前情提要加载失败：{summaryError}
          </InlineAlert>
        </div>
      )}

      <div className={styles.flow}>
        <div
          ref={scroller}
          className={styles.messages}
          role="log"
          aria-label="讨论消息"
          aria-relevant="additions text"
          tabIndex={0}
          onWheel={(event) => {
            if (event.deltaY < 0 && event.currentTarget.scrollTop > 0) {
              following.current = false
              setShowBottom(true)
            }
          }}
          onScroll={(event) => {
            const element = event.currentTarget
            following.current = element.scrollHeight - element.scrollTop - element.clientHeight <= 2
            setShowBottom(!following.current)
          }}
        >
          <div className={styles.editorialColumn}>
            {/* H 元素融入讨论室：温润圆桌围坐席位舞台（随画布自然呈现，点击席位高亮并自动 @点名） */}
            <div className={styles.virtualTableBar} role="group" aria-label="圆桌在座岗位（点击可点名与聚焦）">
              <div className={styles.seatsList}>
                {roomRoster.map((p) => {
                  const isMod = room.moderatorPersonaId === p.id
                  const isDecider = room.deciderPersonaId === p.id
                  const isSpeaking = draft?.senderId === p.id
                  const isFiltered = filterPersonaId === p.id
                  const roleBadge = [isMod && '主持', isDecider && '拍板'].filter(Boolean).join('·')
                  return (
                    <button
                      key={p.id}
                      type="button"
                      className={`${styles.seatCard} ${isSpeaking ? styles.seatSpeaking : ''} ${isFiltered ? styles.seatFiltered : ''}`}
                      title={`点击点名 @${p.name}（${p.title}）并聚焦其发言`}
                      onClick={() => handleSeatClick(p)}
                    >
                      <span className={styles.seatAvatar} style={{ backgroundColor: personaColor(p.id) }} aria-hidden="true">
                        {p.name.slice(0, 1)}
                      </span>
                      <span className={styles.seatInfo}>
                        <strong>{p.name}</strong>
                        <span>{roleBadge || p.title}</span>
                      </span>
                      {isSpeaking && <span className={styles.seatLiveDot} aria-label="正在发言" />}
                    </button>
                  )
                })}
              </div>
              <div className={styles.tableMeta}>
                {filterPersonaId ? (
                  <button type="button" className={styles.clearFilterBtn} onClick={() => setFilterPersonaId(null)}>
                    显示全席发言
                  </button>
                ) : (
                  <span>{room.mode === 'round_robin' ? `轮转 ${room.budget.rounds} 轮` : `主持调度 · ≤${room.budget.maxSteps}步`}</span>
                )}
              </div>
            </div>

            {/* 方案 B 杂志大标题级议题锚点（零外框，纯粹排版层级） */}
            <div className={styles.topicHero}>
              <span className={styles.topicKicker}>议题主旨</span>
              <h2 id="room-topic" className={styles.topicHeadline}>
                {room.topic || room.title}
              </h2>
            </div>

            {summary && (
              <details key={summary.turnId} className={styles.summary}>
                <summary>
                  前情提要（覆盖至第 {summary.upToSeq} 条发言）·{' '}
                  <time dateTime={summary.updatedAt}>
                    {new Date(summary.updatedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
                  </time>
                  <span className={styles.summaryPreview}>
                    {summary.text
                      .split(/^##\s+.*$/m)[1]
                      ?.split('\n')
                      .find((line) => line.trim())
                      ?.replace(/^\s*[-*]\s+/, '')}
                  </span>
                </summary>
                <div className={styles.summaryBody}>
                  <Markdown text={summary.text} />
                </div>
              </details>
            )}

            {loading && <p className={styles.empty}>正在加载讨论记录…</p>}
            {!loading && messages.length === 0 && !draft && (
              <div className={styles.empty}>
                <strong>圆桌席位已就绪</strong>
                <p>
                  {noModel
                    ? '先前往「设置与连接」选好讨论模型，即可开启本轮交锋'
                    : '点击右上角「开始讨论」，或点选上方在席岗位直接 @点名发问'}
                </p>
              </div>
            )}

            {messages.map((message) => (
              <MessageBubble
                key={message.id}
                message={message}
                persona={message.senderId ? personaById.get(message.senderId) : undefined}
                dimmed={Boolean(
                  filterPersonaId &&
                  message.senderType === 'persona' &&
                  message.senderId !== filterPersonaId &&
                  message.kind !== 'convergence',
                )}
                canStart={(room.status === 'idle' || room.status === 'ended') && !loading && !command && !noModel}
                starting={command === 'start'}
                startBlockedHint={noModel ? '先在设置里配置讨论模型' : undefined}
                reviewReadyTask={reviewReadyTask}
                onStart={() => void control('start')}
                onOpenReview={onReviewTask}
                onForkAt={openForkDialog}
                onPreviewImage={setLightbox}
              />
            ))}

            {draft && (
              <MessageBubble
                key={draft.id}
                message={{ ...draft, senderType: 'persona' }}
                persona={draft.senderId ? personaById.get(draft.senderId) : undefined}
                streaming
              />
            )}

            {room.status === 'ended' && latestTurn && (
              <p className={styles.turnEnd}>
                本轮已收敛结束 · {latestTurn.endReason ? endReasons[latestTurn.endReason] : '完成'} · {latestTurn.steps} 步 ·{' '}
                {latestTurn.tokens.toLocaleString('zh-CN')} tok
              </p>
            )}
          </div>
        </div>
        {showBottom && (
          <Button size="sm" type="button" variant="secondary" className={styles.backBottom} onClick={scrollToBottom}>
            回到底部
          </Button>
        )}
      </div>

      {/* 方案 B 温润轻盈悬浮胶囊输入岛 */}
      <form className={styles.composer} onSubmit={(event) => void send(event)}>
        <label className={styles.srOnly} htmlFor="discussion-input">
          补充想法
        </label>
        <input
          ref={imageInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          multiple
          hidden
          onChange={(e) => {
            const files = Array.from(e.target.files ?? [])
            e.target.value = ''
            void addImageFiles(files)
          }}
        />
        <div
          className={`${styles.composerCard} ${dragActive ? styles.composerDropActive : ''}`}
          onDragOver={(e) => {
            if (Array.from(e.dataTransfer?.types ?? []).includes('Files')) {
              e.preventDefault()
              setDragActive(true)
            }
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={handleDrop}
        >
          {pendingImages.length > 0 && (
            <div className={styles.draftImagesBar} aria-label="待发送图片">
              {pendingImages.map((img) => (
                <div key={img.key} className={styles.draftImageItem}>
                  <img src={img.dataUrl} alt={img.name} className={styles.draftImagePreview} />
                  <span className={styles.draftImageName} title={img.name}>
                    {img.name}
                  </span>
                  <button
                    type="button"
                    className={styles.draftImageRemove}
                    aria-label={`移除 ${img.name}`}
                    onClick={() => setPendingImages((prev) => prev.filter((x) => x.key !== img.key))}
                  >
                    ✕
                  </button>
                </div>
              ))}
            </div>
          )}
          {mentionCandidates.length > 0 && (
            <div className={styles.mentionBar} role="listbox" aria-label="点名在座岗位">
              {mentionCandidates.map((p, idx) => (
                <button
                  key={p.id}
                  type="button"
                  role="option"
                  aria-selected={idx === mentionIndex}
                  className={`${styles.mentionItem} ${idx === mentionIndex ? styles.mentionItemActive : ''}`}
                  onMouseDown={(e) => {
                    e.preventDefault()
                    pickMention(p)
                  }}
                  onMouseEnter={() => setMentionIndex(idx)}
                >
                  <span className={styles.mentionDot} style={{ backgroundColor: personaColor(p.id) }} aria-hidden="true" />
                  <strong>@{p.name}</strong>
                  <span>{p.title}</span>
                </button>
              ))}
            </div>
          )}
          <Textarea
            ref={inputRef}
            className={styles.composerInput}
            name="interjection"
            id="discussion-input"
            rows={1}
            maxLength={20000}
            placeholder={
              roomRoster.length > 0 ? '点击上方圆桌成员自动 @点名插话，可直接 Ctrl+V 粘贴截图…' : '写下你的想法或粘贴截图，随时加入讨论…'
            }
            value={input}
            onPaste={handlePaste}
            onChange={(event) => {
              setInput(event.target.value)
              setBindingCommand(null)
              syncMention(event.target.value, event.target.selectionStart)
            }}
            onClick={(event) => syncMention(event.currentTarget.value, event.currentTarget.selectionStart)}
            onCompositionStart={() => {
              composing.current = true
            }}
            onCompositionEnd={(event) => {
              composing.current = false
              syncMention(event.currentTarget.value, event.currentTarget.selectionStart)
            }}
            onKeyDown={(event) => {
              if (mentionCandidates.length > 0 && !event.nativeEvent.isComposing && !composing.current) {
                if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
                  event.preventDefault()
                  setMentionIndex((i) => (i + 1) % mentionCandidates.length)
                  return
                }
                if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
                  event.preventDefault()
                  setMentionIndex((i) => (i - 1 + mentionCandidates.length) % mentionCandidates.length)
                  return
                }
                if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey)) {
                  event.preventDefault()
                  pickMention(mentionCandidates[mentionIndex] ?? mentionCandidates[0]!)
                  return
                }
                if (event.key === 'Escape') {
                  event.preventDefault()
                  setMentionRange(null)
                  return
                }
              }
              if (
                event.key === 'Enter' &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing &&
                !composing.current &&
                event.keyCode !== 229
              ) {
                event.preventDefault()
                void send()
              }
            }}
          />
          <div className={styles.composerFoot}>
            <div className={styles.inputActions}>
              {roomRoster.length > 0 && (
                <button type="button" className={styles.composerToolBtn} onClick={triggerAtButton}>
                  @ 点名
                </button>
              )}
              <button
                type="button"
                className={styles.composerToolBtn}
                disabled={sending || pendingImages.length >= MAX_IMAGES_COUNT}
                title="粘贴或选择 PNG / JPG / WebP 截图（单张 ≤ 5 MB，最多 4 张）"
                onClick={() => imageInputRef.current?.click()}
              >
                🖼 截图{pendingImages.length > 0 ? ` (${pendingImages.length}/${MAX_IMAGES_COUNT})` : ''}
              </button>
              {room.workspace && (
                <button type="button" className={styles.composerToolBtn} onClick={() => setAttaching(true)}>
                  📎 附加文件
                </button>
              )}
            </div>
            <div className={styles.composerRight}>
              <span className={styles.inputHint}>{statusHint}</span>
              <button type="submit" className={styles.sendPillBtn} disabled={sending || (!input.trim() && pendingImages.length === 0)}>
                {sending ? '发送中…' : '发言 ↑'}
              </button>
            </div>
          </div>
        </div>
        {bindingCommand && (
          <div className={styles.bindingAlertWrap}>
            <InlineAlert
              tone="warning"
              actions={
                <>
                  <Button
                    size="sm"
                    onClick={() =>
                      void navigator.clipboard
                        .writeText(bindingCommand)
                        .then(() => onToast('已复制，到飞书 / 企业微信里 @机器人 后粘贴发送'))
                        .catch((cause: unknown) => onToast(describeError(cause), 'error'))
                    }
                  >
                    复制指令
                  </Button>
                  <Button size="sm" disabled={sending} onClick={() => void send(undefined, true)}>
                    仍然作为想法发送
                  </Button>
                </>
              }
            >
              这是群聊绑定指令，要在飞书 / 企业微信里 @机器人 发送，发在这里不会绑定。
            </InlineAlert>
          </div>
        )}
      </form>

      {attaching && room.workspace && (
        <WorkspaceFilePicker
          roomId={roomId}
          open={attaching}
          onClose={() => setAttaching(false)}
          onAttached={(msg, count) => {
            acceptMessage(msg)
            scrollToBottom()
            onToast(`已附加 ${count} 个工作区文件`)
          }}
        />
      )}
      {forkDialog && (
        <Dialog
          open
          title="分叉平行推演室"
          description="完整继承本房间的参会岗位阵容、工作区与历史讨论上下文，克隆出独立分支推演另一套备选方案。"
          onClose={() => {
            if (!forking) setForkDialog(null)
          }}
        >
          <form className={styles.forkForm} onSubmit={(e) => void submitFork(e)}>
            <Field label="新分叉讨论室标题">
              <Input
                required
                maxLength={120}
                value={forkDialog.title}
                onChange={(e) => setForkDialog({ ...forkDialog, title: e.target.value })}
              />
            </Field>
            <Field label="历史上下文截断节点">
              <Select value={forkDialog.baseline} onChange={(e) => setForkDialog({ ...forkDialog, baseline: e.target.value })}>
                <option value="latest">继承当前全部发言（共 {messages.length} 条）</option>
                {forkDialog.upToSeq !== undefined && forkDialog.baseline === `seq:${forkDialog.upToSeq}` && (
                  <option value={`seq:${forkDialog.upToSeq}`}>截断至所选备忘录节点（前 {forkDialog.upToSeq} 条发言）</option>
                )}
                {turns.map((t, idx) => (
                  <option key={t.id} value={`turn:${t.id}`}>
                    截断至第 {idx + 1} 轮结束（{t.steps} 步{t.endReason ? ` · ${endReasons[t.endReason]}` : ''}）
                  </option>
                ))}
                <option value="seq:0">仅复制议题与阵容（清空历史消息从零重推）</option>
              </Select>
            </Field>
            <Field label="本分支推演假设 / 转向指令（可选，作为创始人首条发言注入）">
              <Textarea
                rows={3}
                value={forkDialog.branchNote}
                onChange={(e) => setForkDialog({ ...forkDialog, branchNote: e.target.value })}
                placeholder="例如：这一分支我们假设完全不上云端数据库，改用纯本地 SQLite + 导出文件方案，重新评估架构成本与风险。"
              />
            </Field>
            {!noModel && (
              <Switch
                checked={forkDialog.autoStart}
                onChange={() => setForkDialog({ ...forkDialog, autoStart: !forkDialog.autoStart })}
                label="创建后立即自动开启新一轮圆桌推演"
              />
            )}
            {forkError && <InlineAlert tone="danger">{forkError}</InlineAlert>}
            <div className={styles.forkDialogActions}>
              <Button variant="primary" type="submit" busy={forking} disabled={!forkDialog.title.trim()}>
                创建分叉房间
              </Button>
              <Button variant="ghost" type="button" disabled={forking} onClick={() => setForkDialog(null)}>
                取消
              </Button>
            </div>
          </form>
        </Dialog>
      )}
      {lightbox && (
        <Dialog open title={lightbox.name} onClose={() => setLightbox(null)}>
          <img src={lightbox.url} alt={lightbox.name} className={styles.lightboxImg} />
        </Dialog>
      )}
    </section>
  )
}
