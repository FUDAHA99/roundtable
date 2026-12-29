import { Button, EmptyState, Icon, InlineAlert, StatusBadge, type ToastTone } from '../components/ui'
import { BrandMark } from '../components/Brand'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate, useOutletContext } from 'react-router'
import { ApiError, api } from '../api/client'
import { describeError } from '../api/errors'
import {
  executorLabels,
  personaColor,
  statusLabels,
  type CompanyOverview,
  type ExecutorId,
  type OverviewDesk,
  type OverviewInboxItem,
  type Persona,
  type Room,
  type Task,
} from '../api/types'
import { companyPath, useCompanyStore } from '../stores/company'
import { useRoundtableStore } from '../stores/roundtable'
import styles from './DashboardPage.module.css'

const inboxBadges: Record<OverviewInboxItem['kind'], { label: string; tone: 'warning' | 'info' }> = {
  task_input: { label: '工位待答复', tone: 'warning' },
  task_review: { label: '待审阅', tone: 'warning' },
  bridge_approval: { label: '外发待确认', tone: 'warning' },
  workflow_approval: { label: '工作流门禁', tone: 'info' },
  room_paused: { label: '等你拍板', tone: 'warning' },
}

export function DashboardPage() {
  const navigate = useNavigate()
  const companies = useCompanyStore((state) => state.companies)
  const currentId = useCompanyStore((state) => state.currentId)
  const rooms = useRoundtableStore((state) => state.rooms)
  const personas = useRoundtableStore((state) => state.personas)
  const templates = useRoundtableStore((state) => state.templates)
  const {
    openNewRoom,
    loading: shellLoading,
    overviewTick = 0,
    refreshOverview,
    openHqReview,
    activeHqReviewId,
    onToast,
  } = useOutletContext<{
    openNewRoom: (templateId?: string) => void
    loading: boolean
    overviewTick?: number
    refreshOverview?: () => void
    openHqReview?: (task: Task) => void
    activeHqReviewId?: string
    onToast?: (message: unknown, tone?: ToastTone) => void
  }>()

  const [overview, setOverview] = useState<CompanyOverview | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [manualReload, setManualReload] = useState(0)
  const [officeExpanded, setOfficeExpanded] = useState(() => {
    try {
      return localStorage.getItem('rt.officeExpanded') !== '0'
    } catch {
      return true
    }
  })
  const [quickDrafts, setQuickDrafts] = useState<Record<string, string>>({})
  const [quickBusy, setQuickBusy] = useState('')
  const [seedingDemo, setSeedingDemo] = useState(false)

  async function createDemoRoom() {
    if (seedingDemo || shellLoading) return
    setSeedingDemo(true)
    try {
      const demo = await api<Room>(`${companyPath()}/rooms/seed-demo`, { method: 'POST' })
      useRoundtableStore.getState().upsertRoom(demo)
      onToast?.('已生成示例圆桌房间，可随时体验或删除')
      void navigate(`/rooms/${encodeURIComponent(demo.id)}`)
    } catch (cause) {
      onToast?.(describeError(cause), 'error')
    } finally {
      setSeedingDemo(false)
    }
  }

  const hasOverviewRef = useRef(false)
  hasOverviewRef.current = overview !== null
  useEffect(() => {
    if (!currentId) {
      setOverview(null)
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading((prev) => (!hasOverviewRef.current ? true : prev))
    setError('')
    void api<CompanyOverview>(`${companyPath()}/overview`)
      .then((res) => {
        if (!cancelled) setOverview(res)
      })
      .catch((cause) => {
        if (!cancelled) setError(describeError(cause))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [currentId, overviewTick, manualReload])

  function toggleOffice() {
    setOfficeExpanded((prev) => {
      const next = !prev
      try {
        localStorage.setItem('rt.officeExpanded', next ? '1' : '0')
      } catch {
        /* ignore */
      }
      return next
    })
  }

  function reloadAll() {
    setManualReload((v) => v + 1)
    refreshOverview?.()
  }

  async function submitQuickDecision(event: FormEvent, item: OverviewInboxItem) {
    event.preventDefault()
    if (quickBusy) return
    const text = (quickDrafts[item.id] ?? '').trim()
    if (item.kind === 'task_input' && !text) return
    setQuickBusy(item.id)
    try {
      if (item.kind === 'task_input' && item.taskId) {
        await api(`${companyPath()}/tasks/${encodeURIComponent(item.taskId)}/answer`, {
          method: 'POST',
          body: JSON.stringify({ answer: text }),
        })
        onToast?.('已回复研发工位，任务继续执行')
      } else if (item.kind === 'room_paused' && item.roomId) {
        if (text) {
          await api(`${companyPath()}/rooms/${encodeURIComponent(item.roomId)}/engine/interject`, {
            method: 'POST',
            body: JSON.stringify({ text }),
          })
        }
        let resumed = true
        await api(`${companyPath()}/rooms/${encodeURIComponent(item.roomId)}/engine/resume`, {
          method: 'POST',
        }).catch((err: unknown) => {
          resumed = false
          if (!(err instanceof ApiError && err.code === 'llm_not_configured') || !text) {
            throw err
          }
        })
        onToast?.(
          resumed ? (text ? '拍板意见已送入圆桌并恢复讨论' : '圆桌已恢复讨论') : '拍板意见已送入圆桌（尚未配置讨论模型，暂未恢复自动发言）',
        )
      }
      setQuickDrafts((prev) => ({ ...prev, [item.id]: '' }))
      reloadAll()
    } catch (cause) {
      onToast?.(describeError(cause), 'error')
    } finally {
      setQuickBusy('')
    }
  }

  function handleDeskActivate(desk: OverviewDesk) {
    const t = desk.task
    if ((t.status === 'needs_review' || t.status === 'failed') && !t.inPlace && openHqReview) {
      openHqReview(t)
      return
    }
    void navigate(`/rooms/${encodeURIComponent(t.roomId)}`)
  }

  const companyName = companies.find((c) => c.id === currentId)?.name ?? '我的公司'
  const personaById = new Map(personas.map((p) => [p.id, p]))
  const isFreshEmpty =
    !loading && !error && rooms.length === 0 && (overview?.counts.rooms ?? 0) === 0 && (overview?.counts.pendingInbox ?? 0) === 0

  if (isFreshEmpty) {
    return (
      <div className={styles.welcome}>
        <h1 className={styles.srOnly}>圆桌数字总部</h1>
        <div className={styles.welcomeInner}>
          <div className={styles.brandHero}>
            <BrandMark size={56} />
          </div>
          <EmptyState
            size="page"
            title="开启你的 AI 一人公司数字总部"
            description="选择下方任一预置智囊阵容召集首场圆桌会议，决议后可直接派发研发隔离工位执行代码。"
            action={
              <div className={styles.welcomeActions}>
                <Button variant="primary" disabled={shellLoading || seedingDemo} icon={<Icon name="plus" />} onClick={() => openNewRoom()}>
                  召集首场圆桌
                </Button>
                <Button variant="secondary" type="button" disabled={shellLoading || seedingDemo} onClick={() => void createDemoRoom()}>
                  {seedingDemo ? '生成中…' : '✨ 生成示例圆桌体验'}
                </Button>
                <Link to="/team">自定义角色与模板</Link>
                <Link to="/settings">配置模型与执行者</Link>
              </div>
            }
          />
          {templates.length > 0 && (
            <div className={styles.starterGrid} role="region" aria-label="按团队模板快捷建房">
              {templates.slice(0, 6).map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  className={styles.starterCard}
                  disabled={shellLoading}
                  onClick={() => openNewRoom(tpl.id)}
                >
                  <strong>
                    {tpl.name} · {tpl.personaIds.length} 席
                  </strong>
                  <span>{tpl.description || '点击以此团队阵容发起圆桌议事'}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    )
  }

  const featuredRoom = overview?.studio?.featuredRoom ?? null
  const featuredSeats = (featuredRoom?.personaIds ?? []).map((id) => personaById.get(id)).filter((p): p is Persona => Boolean(p))
  const desks = overview?.studio?.desks ?? []
  const emptySlotCount = Math.max(0, 3 - desks.length)

  const discussing = overview?.pipeline?.discussing ?? []
  const deciding = overview?.pipeline?.deciding ?? []
  const coding = overview?.pipeline?.coding ?? []
  const reviewing = overview?.pipeline?.reviewing ?? []
  const reviewReadyCount = reviewing.filter((d) => d.task.status === 'needs_review').length

  const headline = !overview
    ? '正在连接数字总部实时态势…'
    : deciding.length > 0 || reviewReadyCount > 0
      ? [
          deciding.length > 0 ? `${deciding.length} 项议题待你拍板` : '',
          reviewReadyCount > 0 ? `${reviewReadyCount} 份工位代码待验收合并` : '',
        ]
          .filter(Boolean)
          .join('，') + '。'
      : overview.counts.runningRooms > 0 || overview.counts.runningTasks > 0
        ? `${overview.counts.runningRooms} 场圆桌正在交锋，${overview.counts.runningTasks} 个研发工位编码中。`
        : `总部运转井然有序，共沉淀 ${overview.counts.rooms} 个议题房间。`

  return (
    <section className={styles.page}>
      {/* 方案 B 杂志简报式顶栏问候与快捷召集条 */}
      <header className={styles.briefHeader}>
        <div className={styles.briefTitleWrap}>
          <div className={styles.kicker}>
            <span className={styles.kickerDot} aria-hidden="true" />
            <span>{companyName} · 一人公司数字总部</span>
          </div>
          <h1 className={styles.headline}>{headline}</h1>
        </div>

        <div className={styles.headerRight}>
          <div className={styles.templateStrip} role="region" aria-label="按阵容召集圆桌">
            {templates.slice(0, 3).map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                className={styles.templatePill}
                disabled={shellLoading}
                onClick={() => openNewRoom(tpl.id)}
              >
                <span>+ {tpl.name}</span>
              </button>
            ))}
            <Link to="/team?tab=templates" className={styles.manageTplLink} title="新增或自定义角色与团队模板">
              自定义角色/模板 →
            </Link>
          </div>
          <div className={styles.headerActions}>
            <Button size="sm" variant="ghost" type="button" icon={<Icon name="refresh" />} disabled={loading} onClick={reloadAll}>
              刷新
            </Button>
            <Button
              size="sm"
              variant="primary"
              type="button"
              icon={<Icon name="plus" />}
              disabled={shellLoading}
              onClick={() => openNewRoom()}
            >
              新建讨论室
            </Button>
          </div>
        </div>
      </header>

      {error && (
        <InlineAlert
          tone="danger"
          actions={
            <Button size="sm" onClick={reloadAll}>
              重试
            </Button>
          }
        >
          {error}
        </InlineAlert>
      )}

      {/* ==================== 上半屏：H · 实时虚拟办公室（Live Studio Floorplan） ==================== */}
      <section className={styles.studioSection} aria-label="虚拟办公室现场">
        <div className={styles.sectionBar}>
          <div className={styles.sectionTitleGroup}>
            <h2 className={styles.sectionTitle}>虚拟办公室现场</h2>
            <span className={styles.sectionHint}>点击圆桌席位自动带入 @点名进房，点击待验收研发工位直接在右侧滑出代码 Diff</span>
          </div>
          <button type="button" className={styles.collapseToggle} onClick={toggleOffice} aria-expanded={officeExpanded}>
            {officeExpanded ? '收起平面图' : '展开平面图'}
          </button>
        </div>

        {officeExpanded && (
          <div className={styles.studioGrid}>
            {/* 左厅：中央圆桌议事厅 */}
            <div className={styles.roomZone}>
              <div className={styles.zoneHead}>
                <div className={styles.zoneLabel}>
                  <span className={styles.zoneDotAmber} aria-hidden="true" />
                  <strong>中央圆桌议事厅</strong>
                  {featuredRoom && (
                    <>
                      <span className={styles.zoneDivider}>·</span>
                      <span className={styles.zoneRoomName} title={featuredRoom.title}>
                        {featuredRoom.title}
                      </span>
                      <StatusBadge
                        tone={
                          featuredRoom.status === 'paused'
                            ? 'warning'
                            : ['running', 'converging', 'extracting'].includes(featuredRoom.status)
                              ? 'info'
                              : 'neutral'
                        }
                        dot={featuredRoom.status === 'running'}
                      >
                        {statusLabels[featuredRoom.status]}
                      </StatusBadge>
                    </>
                  )}
                </div>
                {featuredRoom && (
                  <Link className={styles.zoneActionLink} to={`/rooms/${encodeURIComponent(featuredRoom.id)}`}>
                    推门进房 →
                  </Link>
                )}
              </div>

              {featuredRoom && featuredSeats.length > 0 ? (
                <div className={styles.roundTableCarpet}>
                  {featuredSeats.map((p) => {
                    const quote = featuredRoom.seatQuotes[p.id] || p.concerns[0] || p.title
                    const isLastSpeaker = featuredRoom.lastSpeakerId === p.id
                    const isMod = featuredRoom.moderatorPersonaId === p.id
                    const isDecider = featuredRoom.deciderPersonaId === p.id
                    const duty = [isMod && '主持', isDecider && '拍板'].filter(Boolean).join('·')
                    return (
                      <button
                        key={p.id}
                        type="button"
                        className={`${styles.seatFigure} ${isLastSpeaker ? styles.seatFigureActive : ''}`}
                        title={`点击向 @${p.name}（${p.title}）提问：${quote}`}
                        onClick={() => void navigate(`/rooms/${encodeURIComponent(featuredRoom.id)}?mention=${encodeURIComponent(p.name)}`)}
                      >
                        <span className={styles.speechBubble}>{quote}</span>
                        <span className={styles.figureAvatarWrap}>
                          {isLastSpeaker && (
                            <span className={styles.figureHalo} style={{ backgroundColor: personaColor(p.id) }} aria-hidden="true" />
                          )}
                          <span className={styles.figureAvatar} style={{ backgroundColor: personaColor(p.id) }} aria-hidden="true">
                            {p.name.slice(0, 1)}
                          </span>
                        </span>
                        <span className={styles.figureName}>
                          <strong>{p.name}</strong>
                          {duty && <em>{duty}</em>}
                        </span>
                      </button>
                    )
                  })}
                </div>
              ) : (
                <div className={styles.zoneEmpty}>
                  <p>圆桌议事厅当前空置，随时召集岗位智囊团入席讨论。</p>
                  <Button size="sm" variant="secondary" onClick={() => openNewRoom()}>
                    召集新会议
                  </Button>
                </div>
              )}
            </div>

            {/* 右厅：研发 Agent 隔离工位区 */}
            <div className={styles.desksZone}>
              <div className={styles.zoneHead}>
                <div className={styles.zoneLabel}>
                  <span className={styles.zoneDotGreen} aria-hidden="true" />
                  <strong>研发隔离工位区</strong>
                  <span className={styles.zoneSub}>Git Worktrees</span>
                </div>
                <Link className={styles.zoneSubLink} to="/usage">
                  用量账本 →
                </Link>
              </div>

              <div className={styles.deskStack}>
                {desks.slice(0, 4).map((desk) => {
                  const t = desk.task
                  const stat = t.result?.diffStat
                  const execName = (executorLabels as Record<string, string>)[t.executor as ExecutorId] ?? t.executor
                  const isReview = t.status === 'needs_review'
                  const isRunning = t.status === 'running' || t.status === 'queued'
                  const isFailed = t.status === 'failed'
                  const isSelected = activeHqReviewId === t.id
                  const badgeToneClass =
                    isReview || t.status === 'merged'
                      ? styles.deskBadgeGreen
                      : isRunning
                        ? styles.deskBadgeBlue
                        : isFailed
                          ? styles.deskBadgeRed
                          : styles.deskBadgeAmber
                  const statusLine = isReview
                    ? `✓ 待你验收${stat ? ` (+${stat.insertions} / -${stat.deletions})` : ''} · 点此展开 Diff`
                    : t.status === 'running'
                      ? desk.liveProgress?.lastActivity
                        ? `▶ 正在${desk.liveProgress.lastActivity}（${desk.liveProgress.toolCalls} 步）`
                        : `▶ 隔离沙箱编码执行中 · ${desk.roomTitle}`
                      : t.status === 'queued'
                        ? desk.waitingOnTitles && desk.waitingOnTitles.length > 0
                          ? `🔗 等待前置：${desk.waitingOnTitles.join('、')}`
                          : `⏳ 排队等待工位分配 · ${desk.roomTitle}`
                        : t.status === 'needs_input'
                          ? `💬 等待你回答问题 · ${desk.roomTitle}`
                          : isFailed
                            ? `✕ 执行出错 · 点此查看详情`
                            : `✓ 已合并入主干 · ${desk.roomTitle}`
                  return (
                    <button
                      key={t.id}
                      type="button"
                      className={`${styles.deskCard} ${isReview ? styles.deskCardReview : ''} ${isSelected ? styles.deskCardSelected : ''}`}
                      onClick={() => handleDeskActivate(desk)}
                    >
                      <span className={`${styles.deskBadge} ${badgeToneClass}`} aria-hidden="true">
                        {desk.deskNumber}号
                      </span>
                      <span className={styles.deskMain}>
                        <span className={styles.deskTitleRow}>
                          <strong>
                            {desk.deskNumber} 号工位 · {execName}
                          </strong>
                          <span className={styles.deskTaskName}>{t.title}</span>
                        </span>
                        <span className={`${styles.deskStatus} ${isReview ? styles.deskStatusGreen : ''}`}>
                          {statusLine}
                          {desk.overlapFiles && desk.overlapFiles.length > 0 ? ` · ⚠ 重叠 ${desk.overlapFiles.length} 文件` : ''}
                        </span>
                      </span>
                      <span className={styles.deskCta}>{isReview && !t.inPlace ? (isSelected ? '收起' : 'Diff →') : '查看 →'}</span>
                    </button>
                  )
                })}

                {Array.from({ length: emptySlotCount }).map((_, idx) => {
                  const slotNum = desks.length + idx + 1
                  return (
                    <div key={`idle-${slotNum}`} className={`${styles.deskCard} ${styles.deskCardIdle}`}>
                      <span className={styles.deskBadgeIdle} aria-hidden="true">
                        {slotNum}号
                      </span>
                      <span className={styles.deskMain}>
                        <strong className={styles.deskIdleTitle}>{slotNum} 号工位 · 空闲待命</strong>
                        <span className={styles.deskStatus}>圆桌拍板派发任务后，自动检出独立 Git 分支接单</span>
                      </span>
                    </div>
                  )
                })}
              </div>
            </div>
          </div>
        )}
      </section>

      {/* ==================== 下半屏：G · 四阶「决策 → 交付」敏捷泳道面板 ==================== */}
      <section className={styles.pipelineSection} aria-label="决策到交付四阶作战泳道">
        <div className={styles.sectionBar}>
          <div className={styles.sectionTitleGroup}>
            <h2 className={styles.sectionTitle}>全公司「圆桌议事 → 创始人拍板 → 工位交付」四阶泳道</h2>
            <span className={styles.sectionHint}>第 2 泳道支持原地输入拍板意见直接推进，无需进房间爬楼</span>
          </div>
        </div>

        <div className={styles.lanesGrid}>
          {/* 泳道 1：01 · 圆桌讨论中 */}
          <div className={styles.lane}>
            <header className={styles.laneHeader}>
              <span className={styles.laneTitle}>
                <span className={styles.laneDotBlue} aria-hidden="true" />
                01 · 圆桌讨论中
              </span>
              <span className={`${styles.laneCount} tabular`}>{discussing.length}</span>
            </header>
            <div className={styles.laneBody}>
              {discussing.length === 0 && <div className={styles.laneEmpty}>暂无进行中的圆桌讨论</div>}
              {discussing.map((r) => {
                const seatPreview = r.personaIds
                  .slice(0, 4)
                  .map((id) => personaById.get(id))
                  .filter((p): p is Persona => Boolean(p))
                const isLive = r.status !== 'idle'
                return (
                  <Link key={r.id} to={`/rooms/${encodeURIComponent(r.id)}`} className={styles.laneCard}>
                    <div className={styles.cardTop}>
                      <StatusBadge tone={isLive ? 'info' : 'neutral'} dot={r.status === 'running'}>
                        {statusLabels[r.status]}
                      </StatusBadge>
                      <span className={styles.cardGo}>进房 →</span>
                    </div>
                    <strong className={styles.cardTitle}>{r.title}</strong>
                    {r.topic && <p className={styles.cardExcerpt}>{r.topic}</p>}
                    {seatPreview.length > 0 && (
                      <div className={styles.avatarStack}>
                        {seatPreview.map((p) => (
                          <span key={p.id} className={styles.miniAvatar} style={{ backgroundColor: personaColor(p.id) }} title={p.name}>
                            {p.name.slice(0, 1)}
                          </span>
                        ))}
                        {r.personaIds.length > 4 && <span className={styles.moreSeats}>+{r.personaIds.length - 4}</span>}
                      </div>
                    )}
                  </Link>
                )
              })}
            </div>
          </div>

          {/* 泳道 2：02 · 待你拍板（支持免爬楼原地速决！） */}
          <div className={styles.lane}>
            <header className={styles.laneHeader}>
              <span className={styles.laneTitle}>
                <span className={styles.laneDotAmber} aria-hidden="true" />
                02 · 待你拍板
              </span>
              <span className={`${styles.laneCount} ${deciding.length > 0 ? styles.laneCountUrgent : ''} tabular`}>{deciding.length}</span>
            </header>
            <div className={styles.laneBody}>
              {deciding.length === 0 && <div className={styles.laneEmpty}>✓ 没有阻塞在你身上的分歧或提问</div>}
              {deciding.map((item) => {
                const badge = inboxBadges[item.kind]
                const canInlineReply =
                  (item.kind === 'room_paused' && Boolean(item.roomId)) || (item.kind === 'task_input' && Boolean(item.taskId))
                const target =
                  item.kind === 'workflow_approval' ? '/workflows' : item.roomId ? `/rooms/${encodeURIComponent(item.roomId)}` : '/'
                const draftVal = quickDrafts[item.id] ?? ''
                const isSubmitting = quickBusy === item.id
                return (
                  <div key={item.id} className={`${styles.laneCard} ${styles.laneCardUrgent}`}>
                    <div className={styles.cardTop}>
                      <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
                      <Link className={styles.cardLink} to={target}>
                        详看 →
                      </Link>
                    </div>
                    <strong className={styles.cardTitle}>{item.title}</strong>
                    <span className={styles.cardMeta}>{item.subtitle}</span>
                    {item.detail && <p className={styles.cardExcerpt}>{item.detail}</p>}

                    {canInlineReply && (
                      <form className={styles.quickDecideForm} onSubmit={(e) => void submitQuickDecision(e, item)}>
                        <input
                          type="text"
                          className={styles.quickInput}
                          aria-label={`快速处理 ${item.title}`}
                          placeholder={item.kind === 'task_input' ? '直接输入答复让工位继续…' : '输入拍板指示并恢复讨论（可留空直接继续）…'}
                          value={draftVal}
                          disabled={isSubmitting}
                          onChange={(e) => setQuickDrafts((prev) => ({ ...prev, [item.id]: e.target.value }))}
                        />
                        <button
                          type="submit"
                          className={styles.quickBtn}
                          disabled={isSubmitting || (item.kind === 'task_input' && !draftVal.trim())}
                        >
                          {isSubmitting ? '提交…' : item.kind === 'task_input' ? '答复' : '拍板'}
                        </button>
                      </form>
                    )}
                  </div>
                )
              })}
            </div>
          </div>

          {/* 泳道 3：03 · 工位编码中 */}
          <div className={styles.lane}>
            <header className={styles.laneHeader}>
              <span className={styles.laneTitle}>
                <span className={styles.laneDotBlue} aria-hidden="true" />
                03 · 工位编码中
              </span>
              <span className={`${styles.laneCount} tabular`}>{coding.length}</span>
            </header>
            <div className={styles.laneBody}>
              {coding.length === 0 && <div className={styles.laneEmpty}>当前无正在运行的编码任务</div>}
              {coding.map((desk) => {
                const execName = (executorLabels as Record<string, string>)[desk.task.executor as ExecutorId] ?? desk.task.executor
                return (
                  <Link key={desk.task.id} to={`/rooms/${encodeURIComponent(desk.task.roomId)}`} className={styles.laneCard}>
                    <div className={styles.cardTop}>
                      <span className={styles.deskTagBlue}>
                        💻 {desk.deskNumber} 号工位 · {execName}
                      </span>
                      <span className={styles.cardGo}>{desk.task.status === 'running' ? '执行中' : '排队中'}</span>
                    </div>
                    <strong className={styles.cardTitle}>{desk.task.title}</strong>
                    <span className={styles.cardMeta}>
                      {desk.task.status === 'running' && desk.liveProgress?.lastActivity
                        ? `🔧 正在${desk.liveProgress.lastActivity} · ${desk.liveProgress.toolCalls} 次工具`
                        : desk.task.status === 'queued' && desk.waitingOnTitles && desk.waitingOnTitles.length > 0
                          ? `🔗 等待前置：${desk.waitingOnTitles.join('、')}`
                          : desk.roomTitle}
                    </span>
                    <div className={styles.progressTrack} aria-hidden="true">
                      <div className={desk.task.status === 'running' ? styles.progressBarActive : styles.progressBarQueued} />
                    </div>
                  </Link>
                )
              })}
            </div>
          </div>

          {/* 泳道 4：04 · 待审阅上线 */}
          <div className={styles.lane}>
            <header className={styles.laneHeader}>
              <span className={styles.laneTitle}>
                <span className={styles.laneDotGreen} aria-hidden="true" />
                04 · 待审阅上线
              </span>
              <span className={`${styles.laneCount} ${reviewReadyCount > 0 ? styles.laneCountSuccess : ''} tabular`}>
                {reviewing.length}
              </span>
            </header>
            <div className={styles.laneBody}>
              {reviewing.length === 0 && <div className={styles.laneEmpty}>工位编码完成后将在此等候合并</div>}
              {reviewing.map((desk) => {
                const t = desk.task
                const stat = t.result?.diffStat
                const execName = (executorLabels as Record<string, string>)[t.executor as ExecutorId] ?? t.executor
                const isMerged = t.status === 'merged'
                const isFailed = t.status === 'failed'
                const isSelected = activeHqReviewId === t.id
                return (
                  <div
                    key={t.id}
                    className={`${styles.laneCard} ${t.status === 'needs_review' ? styles.laneCardReady : ''} ${isSelected ? styles.laneCardActive : ''}`}
                  >
                    <div className={styles.cardTop}>
                      <span className={isFailed ? styles.deskTagRed : styles.deskTagGreen}>
                        💻 {desk.deskNumber} 号工位 · {execName}
                      </span>
                      {stat && (
                        <span className={`${styles.diffStatBadge} tabular`}>
                          +{stat.insertions} / -{stat.deletions}
                        </span>
                      )}
                    </div>
                    <strong className={styles.cardTitle}>{t.title}</strong>
                    <span className={styles.cardMeta}>
                      {desk.roomTitle}
                      {desk.overlapFiles && desk.overlapFiles.length > 0
                        ? ` · ⚠ 与并行工位重叠 (${desk.overlapFiles.slice(0, 2).join('、')})`
                        : ''}
                    </span>
                    {t.result?.summary && <p className={styles.cardExcerpt}>{t.result.summary}</p>}
                    <button
                      type="button"
                      className={isMerged ? styles.reviewBtnMuted : styles.reviewBtnGreen}
                      onClick={() => handleDeskActivate(desk)}
                    >
                      {isMerged
                        ? '✓ 已合并上线（进入房间）'
                        : !t.inPlace && openHqReview
                          ? isSelected
                            ? '收起右侧 Diff 抽屉'
                            : '滑出 Diff 抽屉合并 →'
                          : '进入房间审阅 →'}
                    </button>
                  </div>
                )
              })}
            </div>
          </div>
        </div>
      </section>

      {/* 底部轻量归档：近期圆桌决议备忘录 */}
      {overview && overview.recentExtracts.length > 0 && (
        <section className={styles.archiveSection} aria-label="近期圆桌决议备忘录">
          <h2 className={styles.sectionTitle}>近期圆桌决议备忘录</h2>
          <div className={styles.archiveList}>
            {overview.recentExtracts.slice(0, 4).map((ex) => (
              <Link key={`${ex.roomId}:${ex.sessionId}`} to={`/rooms/${encodeURIComponent(ex.roomId)}`} className={styles.archiveRow}>
                <div className={styles.archiveMain}>
                  <strong>{ex.roomTitle}</strong>
                  <span className={styles.archiveSummary}>{ex.summary}</span>
                </div>
                <span className={`${styles.archiveMeta} tabular`}>
                  {ex.decisionsCount} 决议 · {ex.actionItemsCount} 行动 →
                </span>
              </Link>
            ))}
          </div>
        </section>
      )}
    </section>
  )
}
