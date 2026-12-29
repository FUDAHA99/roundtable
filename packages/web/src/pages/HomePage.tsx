import { companyPath, useCompanyStore } from '../stores/company'
import { BrandMark } from '../components/Brand'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, NavLink, Outlet, useLocation, useNavigate, useOutletContext, useParams } from 'react-router'
import { api } from '../api/client'
import { fetchUpdateInfo, UPDATE_NOTIFIED_KEY } from '../api/system'
import { describeError } from '../api/errors'
import { statusLabels, type RoomStatus, type Task } from '../api/types'
import { connectWs, type WsStatus } from '../api/ws'
import { GlobalSearchDialog } from '../components/GlobalSearchDialog'
import { NewRoomDialog } from '../components/NewRoomDialog'
import { RoomDetails } from '../components/RoomDetails'
import { ReviewPanel } from '../components/ReviewPanel'
import { SETTINGS_HUB_ITEMS } from '../components/SettingsHubLayout'
import {
  Button,
  EmptyState,
  Icon,
  IconButton,
  InlineAlert,
  Select,
  StatusBadge,
  Toast,
  type IconName,
  type ToastTone,
} from '../components/ui'
import { ShellContext, useShellController } from '../components/shell/ShellContext'
import { useDrawerFocus } from '../components/shell/useDrawerFocus'
import { useThemeStore } from '../stores/theme'
import { useRoundtableStore } from '../stores/roundtable'
import { useSessionStore } from '../stores/session'
import { useSettingsStore } from '../stores/settings'
import { useTasksStore } from '../stores/tasks'
import { useBridgeStore } from '../stores/bridge'
import { useWorkflowsStore } from '../stores/workflows'
import { useKnowledgeStore } from '../stores/knowledge'
import { useDiscussionMessages } from '../stores/discussion'
import { useSummariesStore } from '../stores/summaries'
import { RoomPage } from './RoomPage'
import styles from '../components/Layout.module.css'

const primaryNav: Array<{ to: string; label: string; icon: IconName }> = [
  { to: '/', label: '数字总部', icon: 'home' },
  { to: '/team', label: '团队', icon: 'users' },
  { to: '/knowledge', label: '知识库', icon: 'book' },
  { to: '/workflows', label: '工作流', icon: 'calendar' },
  { to: '/usage', label: '用量账本', icon: 'chart' },
]

const settingsPathSet = new Set(SETTINGS_HUB_ITEMS.map((i) => i.to))

const pageTitles: Record<string, string> = {
  ...Object.fromEntries(primaryNav.map((item) => [item.to, item.label])),
  ...Object.fromEntries(SETTINGS_HUB_ITEMS.map((item) => [item.to, item.label])),
}

export function HomePage() {
  const companies = useCompanyStore((state) => state.companies)
  const currentId = useCompanyStore((state) => state.currentId)
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const { roomId } = useParams()
  const logout = useSessionStore((state) => state.logout)
  const rooms = useRoundtableStore((state) => state.rooms)
  const room = rooms.find((item) => item.id === roomId)
  const [reviewId, setReviewId] = useState('')
  const [hqReviewTaskId, setHqReviewTaskId] = useState<{ roomId: string; id: string } | null>(null)
  const reviewTrigger = useRef<HTMLElement | null>(null)
  const reviewTask = useTasksStore((state) => (roomId ? state.rooms[roomId]?.tasks.find((task) => task.id === reviewId) : undefined))
  const hqReviewTask = useTasksStore((state) =>
    !roomId && hqReviewTaskId ? state.rooms[hqReviewTaskId.roomId]?.tasks.find((t) => t.id === hqReviewTaskId.id) : undefined,
  )
  const openHqReview = useCallback((task: Task) => {
    reviewTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    useTasksStore.getState().upsertTask(task)
    setHqReviewTaskId((prev) => (prev?.id === task.id ? null : { roomId: task.roomId, id: task.id }))
  }, [])
  const refreshOverview = useCallback(() => setOverviewTick((v) => v + 1), [])
  const [taskSelection, setTaskSelection] = useState<{ roomId: string; id: string }>()
  const [toast, setToast] = useState<{ message: unknown; tone?: ToastTone } | null>(null)
  const onToast = useCallback((message: unknown, tone?: ToastTone) => setToast(message ? { message, tone } : null), [])
  const closeToast = useCallback(() => setToast(null), [])
  const shell = useShellController()
  const { mobile, detailsDocked, closeDrawers, openDrawer, toggleDetails } = shell
  const drawer = shell.drawer === 'details' && (!roomId || reviewTask) ? null : shell.drawer
  const sidebarRef = useRef<HTMLElement>(null)
  const detailsRef = useRef<HTMLElement>(null)
  useDrawerFocus(drawer, sidebarRef, detailsRef, closeDrawers)
  const tasksByRoom = useTasksStore((state) => state.rooms)
  const theme = useThemeStore((state) => state.theme)
  const setTheme = useThemeStore((state) => state.setTheme)

  const normalizedPath = pathname.replace(/\/$/, '') || '/'
  const isSettingsRoute = settingsPathSet.has(normalizedPath)
  const pageTitle = room?.title || (roomId ? '房间' : pageTitles[normalizedPath] || '圆桌')
  const companyName = companies.find((company) => company.id === currentId)?.name ?? '尚未选择公司'
  const messageFocus = useDiscussionMessages((state) => state.focus)

  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try {
      return localStorage.getItem('rt.sidebarCollapsed') === '1'
    } catch {
      return false
    }
  })
  const [splitReviewPref, setSplitReviewPref] = useState(() => {
    try {
      return localStorage.getItem('rt.splitReview') !== '0'
    } catch {
      return true
    }
  })
  const toggleSplitReview = useCallback(() => {
    setSplitReviewPref((prev) => {
      const next = !prev
      try {
        localStorage.setItem('rt.splitReview', next ? '1' : '0')
      } catch {
        /* ignore */
      }
      return next
    })
  }, [])
  const toggleSidebarCollapse = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev
      try {
        localStorage.setItem('rt.sidebarCollapsed', next ? '1' : '0')
      } catch {
        /* ignore */
      }
      return next
    })
  }, [])

  useEffect(() => {
    setReviewId('')
    setHqReviewTaskId(null)
  }, [roomId, pathname])
  useEffect(() => {
    closeDrawers()
  }, [pathname, currentId, closeDrawers])
  useEffect(() => {
    if (messageFocus?.roomId === roomId) {
      setReviewId('')
      closeDrawers()
    }
  }, [messageFocus, roomId, closeDrawers])
  useEffect(() => {
    document.title = pageTitle === '数字总部' || pageTitle === '圆桌' ? '圆桌' : `圆桌 · ${pageTitle}`
  }, [pageTitle])

  useEffect(() => {
    let cancelled = false
    void useSettingsStore
      .getState()
      .load()
      .then(async (s) => {
        if (cancelled || s.updates?.autoCheck === false) return
        const info = await fetchUpdateInfo(false)
        if (cancelled || !info.hasUpdate || !info.latest) return
        try {
          if (localStorage.getItem(UPDATE_NOTIFIED_KEY) === info.latest) return
          localStorage.setItem(UPDATE_NOTIFIED_KEY, info.latest)
        } catch {
          /* ignore */
        }
        onToast(`发现新版本 v${info.latest}，可在「设置 → 环境与版本更新」查看`, 'info')
      })
      .catch((err: unknown) => {
        console.warn('[roundtable] 自动检查新版本失败', err)
      })
    return () => {
      cancelled = true
    }
  }, [onToast])

  const [ws, setWs] = useState<ReturnType<typeof connectWs> | null>(null)
  const [connection, setConnection] = useState<WsStatus>('connecting')
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [creating, setCreating] = useState(false)
  const [initialTemplateId, setInitialTemplateId] = useState<string | undefined>()
  const [searching, setSearching] = useState(false)
  const [overviewTick, setOverviewTick] = useState(0)
  const createTrigger = useRef<HTMLElement | null>(null)
  const openNewRoom = useCallback((templateId?: string) => {
    createTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setInitialTemplateId(typeof templateId === 'string' ? templateId : undefined)
    setCreating(true)
  }, [])
  const closeNewRoom = useCallback(() => {
    setCreating(false)
    setInitialTemplateId(undefined)
    requestAnimationFrame(() => createTrigger.current?.focus())
  }, [])
  const [deleting, setDeleting] = useState('')
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    const companyId = useCompanyStore.getState().currentId
    const store = useRoundtableStore.getState()
    const results = await Promise.allSettled([store.loadRooms(), store.loadPersonas(), store.loadTemplates()])
    if (companyId !== useCompanyStore.getState().currentId) return
    const failed = results.find((result) => result.status === 'rejected')
    if (failed?.status === 'rejected') setError(describeError(failed.reason))
    setLoading(false)
  }, [])

  useEffect(() => {
    setCreating(false)
    setSearching(false)
    setReviewId('')
    setHqReviewTaskId(null)
    setTaskSelection(undefined)
    if (currentId !== null) void load()
    else setLoading(false)
  }, [load, currentId])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        if (!useCompanyStore.getState().currentId) return
        event.preventDefault()
        setSearching((open) => !open)
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'b' && !event.shiftKey && !event.altKey) {
        const tag = (event.target as HTMLElement | null)?.tagName
        if (tag === 'INPUT' || tag === 'TEXTAREA' || (event.target as HTMLElement | null)?.isContentEditable) return
        event.preventDefault()
        toggleSidebarCollapse()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [toggleSidebarCollapse])

  useEffect(() => {
    if (currentId === null) return
    const refresh = () => {
      void useWorkflowsStore.getState().load()
    }
    refresh()
    const timer = window.setInterval(refresh, 5_000)
    return () => window.clearInterval(timer)
  }, [currentId])

  const navigateRef = useRef(navigate)
  navigateRef.current = navigate
  const onToastRef = useRef(onToast)
  onToastRef.current = onToast

  useEffect(() => {
    const socket = connectWs()
    const subscribed = new Set<string>()
    const syncSubscriptions = () => {
      const current = new Set(useRoundtableStore.getState().rooms.map((item) => item.id))
      for (const id of current)
        if (!subscribed.has(id)) {
          socket.subscribe(id)
          subscribed.add(id)
        }
      for (const id of subscribed)
        if (!current.has(id)) {
          socket.unsubscribe(id)
          subscribed.delete(id)
        }
    }
    syncSubscriptions()
    const offStore = useRoundtableStore.subscribe(syncSubscriptions)
    setWs(socket)
    let connected = false
    const notifiedWebKeys = new Set<string>()
    const maybeWebNotify = (key: string, title: string, body: string, toPath: string) => {
      if (useSessionStore.getState().status?.mode === 'desktop') return
      if (!(useSettingsStore.getState().settings?.desktop?.notifications ?? true)) return
      if (typeof document === 'undefined' || !document.hidden) return
      if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return
      if (notifiedWebKeys.has(key)) return
      notifiedWebKeys.add(key)
      try {
        const n = new Notification(title, { body })
        n.onclick = () => {
          window.focus()
          void navigateRef.current(toPath)
          n.close()
        }
      } catch {
        /* 浏览器拦截时静默降级 */
      }
    }
    const updateConnection = () => {
      const status = socket.status$.getSnapshot()
      setConnection(status)
      if (status === 'connected') {
        if (useCompanyStore.getState().currentId) void useBridgeStore.getState().load()
        if (connected)
          void useRoundtableStore
            .getState()
            .loadRooms()
            .catch((cause: unknown) => setError(describeError(cause)))
        connected = true
      }
    }
    updateConnection()
    const offStatus = socket.status$.subscribe(updateConnection)
    const offBatch = socket.onBatch((events) => {
      events = events.filter((event) => event.companyId === undefined || event.companyId === useCompanyStore.getState().currentId)
      useTasksStore.getState().applyEvents(events)
      useBridgeStore.getState().applyEvents(events)
      useKnowledgeStore.getState().applyEvents(events)
      useWorkflowsStore.getState().applyEvents(events)
      useSummariesStore.getState().applyEvents(events)
      if (
        events.some(
          (e) =>
            e.type === 'task:status' ||
            (e.type === 'task:event' && (e.event as { type?: string } | undefined)?.type === 'tool_use') ||
            e.type === 'engine:status' ||
            e.type === 'bridge:outbox' ||
            e.type === 'workflow:run' ||
            e.type === 'session:extracted',
        )
      ) {
        setOverviewTick((v) => v + 1)
      }
      for (const event of events) {
        if (event.type === 'engine:message') {
          const msg = event.message as { id?: string; kind?: string; content?: string } | undefined
          if (msg?.kind === 'moderator_question' && msg.id && event.roomId) {
            maybeWebNotify(`mod:${msg.id}`, '主持人正在等你回复', msg.content?.slice(0, 72) ?? '', `/rooms/${event.roomId}`)
          }
        } else if (event.type === 'task:status') {
          const tk = event.task as { id?: string; title?: string; status?: string; roomId?: string } | undefined
          const rid = tk?.roomId ?? event.roomId
          if (tk?.id && rid && (tk.status === 'needs_input' || tk.status === 'needs_review')) {
            maybeWebNotify(
              `task:${tk.id}:${tk.status}`,
              tk.status === 'needs_input' ? '任务等你回答问题' : '任务已完成待你审阅',
              tk.title ?? '',
              `/rooms/${rid}`,
            )
          }
        } else if (event.type === 'workflow:run') {
          const wr = event.run as { id?: string; workflowName?: string; status?: string; phase?: string } | undefined
          if (wr?.id && (wr.status === 'waiting_approval' || wr.status === 'waiting_input')) {
            maybeWebNotify(`wf:${wr.id}:${wr.status}:${wr.phase ?? ''}`, '工作流等待你确认', wr.workflowName ?? '', '/workflows')
          }
        }
        if (event.type === 'bridge:inbound' && (event.state === 'queued' || event.state === 'started')) {
          const title = useRoundtableStore.getState().rooms.find((item) => item.id === event.roomId)?.title
          const where = title ? `「${title}」` : ''
          onToastRef.current(
            event.state === 'queued' ? `${where}群里 ${event.name} 留言了，开始讨论时会带上` : `${where}群里的留言自动开了一轮讨论`,
            'info',
          )
        }
        if (event.type !== 'engine:status' && event.type !== 'engine:message' && event.type !== 'engine:turn_end') continue
        const store = useRoundtableStore.getState()
        const current = store.rooms.find((item) => item.id === event.roomId)
        if (!current) continue
        const status =
          event.type === 'engine:status' && typeof event.status === 'string' && event.status in statusLabels
            ? (event.status as RoomStatus)
            : current.status
        store.upsertRoom({ ...current, status, updatedAt: new Date().toISOString() })
      }
    })
    return () => {
      offStore()
      offStatus()
      offBatch()
      socket.close()
    }
  }, [])

  async function signOut() {
    setBusy(true)
    setError('')
    try {
      await logout()
      await navigate('/login', { replace: true })
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      setBusy(false)
    }
  }

  async function deleteRoom(id: string, title: string) {
    if (!window.confirm(`删除房间“${title}”？该房间的讨论记录也会删除。`)) return
    const companyId = useCompanyStore.getState().currentId
    setDeleting(id)
    setError('')
    try {
      await api(`${companyPath()}/rooms/${id}`, { method: 'DELETE' })
      if (companyId !== useCompanyStore.getState().currentId) return
      useRoundtableStore.getState().removeRoom(id)
      if (roomId === id) await navigate('/')
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      setDeleting('')
    }
  }

  const desktopCollapsed = !mobile && sidebarCollapsed

  return (
    <ShellContext.Provider
      value={{
        onToast,
        detailsDocked,
        detailsOpen: Boolean(roomId && !reviewTask && (detailsDocked || drawer === 'details')),
        toggleDetails,
        openDrawer,
        closeDrawers,
      }}
    >
      <div className={styles.shell}>
        <a className={styles.skipLink} href="#main-content" inert={Boolean(drawer)}>
          跳到主内容
        </a>
        <header className={styles.mobileHeader} inert={Boolean(drawer)}>
          <IconButton
            label="菜单"
            variant="ghost"
            aria-expanded={drawer === 'rooms'}
            aria-controls="room-navigation"
            onClick={() => openDrawer('rooms')}
          >
            <Icon name="menu" size={20} />
          </IconButton>
          <div className={styles.mobileTitle}>
            <span title={companyName}>{companyName}</span>
            <strong title={pageTitle}>{pageTitle}</strong>
          </div>
          {roomId && !reviewTask && (
            <Button size="sm" aria-expanded={drawer === 'details'} aria-controls="room-details" onClick={toggleDetails}>
              详情
            </Button>
          )}
        </header>
        {error && (
          <div className={styles.error} inert={Boolean(drawer)}>
            <InlineAlert
              tone="danger"
              actions={
                <>
                  <Button size="sm" busy={loading} onClick={() => void load()}>
                    重试
                  </Button>
                  <IconButton label="关闭错误提示" variant="ghost" size="sm" onClick={() => setError('')}>
                    <Icon name="x" />
                  </IconButton>
                </>
              }
            >
              {error}
            </InlineAlert>
          </div>
        )}
        <div className={`${styles.columns} ${desktopCollapsed ? styles.columnsCollapsed : ''}`}>
          <aside
            ref={sidebarRef}
            id="room-navigation"
            className={`${styles.sidebar} ${drawer === 'rooms' ? styles.drawerOpen : ''} ${desktopCollapsed ? styles.sidebarHiddenDesktop : ''}`}
            aria-label="公司与房间导航"
            role={drawer === 'rooms' ? 'dialog' : undefined}
            aria-modal={drawer === 'rooms' ? true : undefined}
            tabIndex={-1}
            inert={drawer === 'details' || desktopCollapsed || (mobile && drawer !== 'rooms')}
          >
            <div className={styles.companyArea}>
              <div className={styles.companyHeading}>
                <Link to="/" className={styles.brand} onClick={closeDrawers} aria-label="圆桌首页" title="圆桌首页">
                  <BrandMark size={20} />
                </Link>
                <Select
                  className={styles.companySelect}
                  aria-label="切换公司"
                  title={companyName}
                  name="company"
                  value={currentId ?? '__none'}
                  onChange={(event) => {
                    if (event.target.value === '__manage') {
                      void navigate('/companies')
                      closeDrawers()
                      return
                    }
                    if (event.target.value === currentId) return
                    useCompanyStore.getState().select(event.target.value)
                    closeDrawers()
                    if (pathname !== '/plugins') void navigate('/')
                  }}
                >
                  {currentId === null && (
                    <option value="__none" disabled>
                      尚未选择公司
                    </option>
                  )}
                  {companies.map((company) => (
                    <option key={company.id} value={company.id}>
                      {company.name}
                    </option>
                  ))}
                  <option value="__manage">管理公司…</option>
                </Select>
                <IconButton
                  className={styles.collapseBtn}
                  label="收起侧栏（Ctrl+B）"
                  size="sm"
                  variant="ghost"
                  onClick={toggleSidebarCollapse}
                >
                  <Icon name="sidebar" />
                </IconButton>
                <IconButton className={styles.drawerClose} label="关闭菜单" size="sm" variant="ghost" onClick={closeDrawers}>
                  <Icon name="x" />
                </IconButton>
              </div>
              <button
                type="button"
                className={styles.searchTrigger}
                disabled={loading || currentId === null}
                onClick={() => setSearching(true)}
                aria-label="搜索房间与决议（Ctrl+K）"
              >
                <Icon name="search" />
                <span>搜索房间、决议…</span>
                <kbd>Ctrl K</kbd>
              </button>
            </div>

            <nav className={styles.navigation} aria-label="工作台">
              {primaryNav.map((item) => (
                <NavLink key={item.to} to={item.to} end={item.to === '/'} onClick={closeDrawers}>
                  <Icon name={item.icon} />
                  <span>{item.label}</span>
                </NavLink>
              ))}
            </nav>

            <section className={styles.rooms} aria-labelledby="rooms-heading">
              <div className={styles.sidebarHeading}>
                <h2 id="rooms-heading">
                  讨论室 <span className={styles.count}>{rooms.length}</span>
                </h2>
                <div className={styles.headingActions}>
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={<Icon name="plus" />}
                    disabled={loading || currentId === null}
                    onClick={() => openNewRoom()}
                  >
                    新建
                  </Button>
                </div>
              </div>
              <ul className={styles.roomList}>
                {!rooms.length && <li className={styles.noRooms}>{loading ? '正在加载…' : '暂无讨论室，点击右上「新建」开会。'}</li>}
                {rooms.map((item) => {
                  const pending =
                    tasksByRoom[item.id]?.tasks.filter((task) => task.status === 'needs_input' || task.status === 'needs_review') ?? []
                  const pendingLabel =
                    pending.length === 1 ? (pending[0].status === 'needs_input' ? '待回答' : '待审阅') : `${pending.length} 待处理`
                  return (
                    <li key={item.id} className={`${styles.roomItem} ${item.id === roomId ? styles.selectedRoom : ''}`}>
                      <NavLink to={`/rooms/${item.id}`} className={styles.roomLink} onClick={closeDrawers}>
                        <span
                          role="img"
                          className={`${styles.statusDot} ${styles[item.status] ?? ''}`}
                          aria-label={statusLabels[item.status]}
                          title={statusLabels[item.status]}
                        />
                        <span className={styles.roomText}>
                          <strong title={item.title}>{item.title}</strong>
                          <span className={styles.roomMeta}>
                            <time dateTime={item.updatedAt}>
                              {new Date(item.updatedAt).toLocaleString('zh-CN', {
                                month: '2-digit',
                                day: '2-digit',
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </time>
                            {pending.length > 0 && (
                              <StatusBadge tone="warning" aria-label={pendingLabel}>
                                {pendingLabel}
                              </StatusBadge>
                            )}
                          </span>
                        </span>
                      </NavLink>
                      <IconButton
                        className={styles.deleteRoom}
                        label={`删除房间 ${item.title}`}
                        size="sm"
                        variant="ghost"
                        disabled={!!deleting}
                        onClick={() => void deleteRoom(item.id, item.title)}
                      >
                        <Icon name="trash" />
                      </IconButton>
                    </li>
                  )
                })}
              </ul>
            </section>

            <footer className={styles.sidebarFooter}>
              <div className={styles.footerTop}>
                <Link
                  to="/settings"
                  onClick={closeDrawers}
                  className={`${styles.settingsEntry} ${isSettingsRoute ? styles.settingsEntryActive : ''}`}
                >
                  <Icon name="settings" />
                  <span>设置与连接</span>
                </Link>
                <span className={styles.connection} role="status" title={connection === 'connected' ? '实时连接正常' : '正在重连'}>
                  <span className={connection === 'connected' ? styles.online : styles.offline} aria-hidden="true" />
                  {connection === 'connected' ? '在线' : '重连'}
                </span>
              </div>
              <div className={styles.statusRow}>
                <div className={styles.themeSwitch} role="group" aria-label="主题">
                  {(
                    [
                      ['system', '系统'],
                      ['light', '浅'],
                      ['dark', '深'],
                    ] as const
                  ).map(([value, label]) => (
                    <Button
                      key={value}
                      size="sm"
                      variant="ghost"
                      aria-label={`${label}主题`}
                      aria-pressed={theme === value}
                      onClick={() => setTheme(value)}
                    >
                      {label}
                    </Button>
                  ))}
                </div>
                <Button
                  className={styles.signOutBtn}
                  variant="ghost"
                  size="sm"
                  busy={busy}
                  busyLabel="退出…"
                  onClick={() => void signOut()}
                >
                  退出
                </Button>
              </div>
            </footer>
          </aside>

          <div className={`${styles.floatingSheet} ${roomId && !reviewTask ? styles.sheetWithDetails : ''}`}>
            <main
              id="main-content"
              tabIndex={-1}
              className={roomId || hqReviewTask ? styles.discussion : styles.content}
              inert={Boolean(drawer)}
            >
              {desktopCollapsed && (
                <div className={styles.collapsedBar}>
                  <div className={styles.collapsedLeft}>
                    <IconButton label="展开侧栏（Ctrl+B）" size="sm" variant="ghost" onClick={toggleSidebarCollapse}>
                      <Icon name="sidebar" />
                    </IconButton>
                    <span className={styles.collapsedCrumb}>
                      {companyName} / <strong>{pageTitle}</strong>
                    </span>
                  </div>
                  <div className={styles.headingActions}>
                    <Button size="sm" variant="ghost" icon={<Icon name="search" />} onClick={() => setSearching(true)}>
                      搜索
                    </Button>
                    <Button size="sm" variant="ghost" icon={<Icon name="plus" />} onClick={() => openNewRoom()}>
                      新建房间
                    </Button>
                  </div>
                </div>
              )}
              {roomId ? (
                <div className={`${styles.mainStage} ${reviewTask && detailsDocked && splitReviewPref ? styles.mainStageSplit : ''}`}>
                  <div className={styles.roomView} hidden={Boolean(reviewTask && !(detailsDocked && splitReviewPref))}>
                    <RoomPage
                      key={roomId}
                      roomId={roomId}
                      ws={ws}
                      visible={!reviewTask || (detailsDocked && splitReviewPref)}
                      onReviewTask={(task) => {
                        reviewTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
                        useTasksStore.getState().upsertTask(task)
                        setReviewId((prev) => (prev === task.id ? '' : task.id))
                        closeDrawers()
                      }}
                      detailsToggle={
                        !mobile && !detailsDocked && !reviewTask ? (
                          <Button
                            size="sm"
                            icon={<Icon name="columns" />}
                            aria-expanded={drawer === 'details'}
                            aria-controls="room-details"
                            onClick={toggleDetails}
                          >
                            工作台
                          </Button>
                        ) : undefined
                      }
                    />
                  </div>
                  {reviewTask && (
                    <div className={styles.reviewHost}>
                      <ReviewPanel
                        key={reviewTask.id}
                        task={reviewTask}
                        splitMode={detailsDocked && splitReviewPref}
                        onToggleSplit={detailsDocked ? toggleSplitReview : undefined}
                        returnFocusRef={reviewTrigger}
                        onClose={() => {
                          setReviewId('')
                          openDrawer('details')
                        }}
                        onToast={onToast}
                        onContinue={() => {
                          setTaskSelection({ roomId: reviewTask.roomId, id: reviewTask.id })
                          openDrawer('details')
                        }}
                      />
                    </div>
                  )}
                </div>
              ) : (
                <div className={`${styles.mainStage} ${hqReviewTask && detailsDocked && splitReviewPref ? styles.mainStageSplit : ''}`}>
                  <div
                    key={pathname === '/plugins' ? 'plugins' : pathname === '/companies' ? 'companies' : currentId}
                    className={styles.roomView}
                    style={{ overflow: 'auto' }}
                    hidden={Boolean(hqReviewTask && !(detailsDocked && splitReviewPref))}
                  >
                    <Outlet
                      context={{
                        openNewRoom,
                        loading: loading || currentId === null,
                        overviewTick,
                        refreshOverview,
                        openHqReview,
                        activeHqReviewId: hqReviewTask?.id,
                        onToast,
                      }}
                    />
                  </div>
                  {hqReviewTask && (
                    <div className={styles.reviewHost}>
                      <ReviewPanel
                        key={hqReviewTask.id}
                        task={hqReviewTask}
                        splitMode={detailsDocked && splitReviewPref}
                        onToggleSplit={detailsDocked ? toggleSplitReview : undefined}
                        returnFocusRef={reviewTrigger}
                        onClose={() => {
                          setHqReviewTaskId(null)
                          refreshOverview()
                        }}
                        onToast={onToast}
                        onContinue={() => {
                          setHqReviewTaskId(null)
                          refreshOverview()
                          void navigate(`/rooms/${encodeURIComponent(hqReviewTask.roomId)}`)
                        }}
                      />
                    </div>
                  )}
                </div>
              )}
            </main>

            {roomId && (
              <aside
                hidden={Boolean(reviewTask)}
                ref={detailsRef}
                id="room-details"
                className={`${styles.drawer} ${drawer === 'details' ? styles.drawerOpen : ''}`}
                aria-label="房间工作台"
                role={drawer === 'details' ? 'dialog' : undefined}
                aria-modal={drawer === 'details' ? true : undefined}
                tabIndex={-1}
                inert={Boolean(reviewTask) || drawer === 'rooms' || (!detailsDocked && drawer !== 'details')}
              >
                <div className={styles.drawerHeading}>
                  <strong>房间工作台</strong>
                  <IconButton label="关闭房间工作台" variant="ghost" size="sm" onClick={closeDrawers}>
                    <Icon name="x" />
                  </IconButton>
                </div>
                {room ? (
                  <RoomDetails
                    key={room.id}
                    room={room}
                    ws={ws}
                    onToast={onToast}
                    onReview={(id) => {
                      reviewTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
                      setReviewId(id)
                      closeDrawers()
                    }}
                    taskSelection={taskSelection}
                  />
                ) : (
                  <p role="status">正在加载房间详情…</p>
                )}
              </aside>
            )}
          </div>
        </div>
        {drawer && <button type="button" className={styles.drawerBackdrop} tabIndex={-1} aria-label="关闭抽屉" onClick={closeDrawers} />}
        {creating && (
          <NewRoomDialog
            initialTemplateId={initialTemplateId}
            onClose={closeNewRoom}
            onCreated={(created) => {
              setCreating(false)
              setInitialTemplateId(undefined)
              closeDrawers()
              void navigate(`/rooms/${created.id}`)
            }}
          />
        )}
        {searching && <GlobalSearchDialog open={searching} onClose={() => setSearching(false)} />}
        {toast && (
          <div inert={Boolean(drawer)}>
            <Toast message={toast.message} tone={toast.tone} onClose={closeToast} />
          </div>
        )}
      </div>
    </ShellContext.Provider>
  )
}

export function WelcomePage() {
  const rooms = useRoundtableStore((state) => state.rooms)
  const { openNewRoom, loading } = useOutletContext<{ openNewRoom: () => void; loading: boolean }>()
  return (
    <div className={styles.welcome}>
      <h1 className={styles.srOnly}>圆桌工作区</h1>
      <div>
        <div className={styles.roundTable}>
          <BrandMark size={72} />
        </div>
        <EmptyState
          size="page"
          title={rooms.length ? '选择或新建一个讨论室' : '在圆桌开始第一场讨论'}
          description="带上你的 AI 岗位团队，把问题放到桌面上讨论、拍板、交付。"
          action={
            <div className={styles.welcomeActions}>
              <Button variant="primary" disabled={loading} icon={<Icon name="plus" />} onClick={openNewRoom}>
                新建讨论室
              </Button>
              <Link to="/settings">配置模型与执行者</Link>
            </div>
          }
        />
      </div>
    </div>
  )
}
