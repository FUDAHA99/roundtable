import { useEffect, useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { api } from '../api/client'
import { describeError } from '../api/errors'
import { executorLabels, type CompanySettings, type CompanyUsageReport, type ExecutorId } from '../api/types'
import { useShell } from '../components/shell/ShellContext'
import { Button, Field, Icon, InlineAlert, Input, PageHeader, Panel, StatusBadge, Switch } from '../components/ui'
import { companyPath, useCompanyStore } from '../stores/company'
import styles from './UsagePage.module.css'

type WindowKey = '7' | '30' | 'all'

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}K`
  return n.toLocaleString('zh-CN')
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`
  const sec = Math.round(ms / 1000)
  if (sec < 60) return `${sec}s`
  const min = Math.floor(sec / 60)
  return `${min}m ${sec % 60}s`
}

function barWidth(value: number, max: number): string {
  if (max <= 0 || value <= 0) return '2%'
  return `${Math.max(3, Math.min(100, Math.round((value / max) * 100)))}%`
}

export function UsagePage() {
  const companies = useCompanyStore((s) => s.companies)
  const currentId = useCompanyStore((s) => s.currentId)
  const { onToast } = useShell()
  const [windowKey, setWindowKey] = useState<WindowKey>('30')
  const [report, setReport] = useState<CompanyUsageReport | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [reloadTick, setReloadTick] = useState(0)

  const [editingBudget, setEditingBudget] = useState(false)
  const [dailyLimitInput, setDailyLimitInput] = useState('0')
  const [warnPercentInput, setWarnPercentInput] = useState('80')
  const [allowManualOverride, setAllowManualOverride] = useState(true)
  const [savingBudget, setSavingBudget] = useState(false)
  const [budgetError, setBudgetError] = useState('')

  useEffect(() => {
    if (!currentId) {
      setReport(null)
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
    setError('')
    void api<CompanyUsageReport>(`${companyPath()}/usage?days=${windowKey}`)
      .then((res) => {
        if (cancelled) return
        setReport(res)
        if (res.dailyBudget) {
          setDailyLimitInput(String(res.dailyBudget.dailyTokenLimit))
          setWarnPercentInput(String(res.dailyBudget.warnThresholdPercent))
          setAllowManualOverride(res.dailyBudget.allowManualOverride)
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(describeError(err))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [currentId, windowKey, reloadTick])

  async function saveBudgetGuard(e: FormEvent) {
    e.preventDefault()
    if (savingBudget) return
    const limitNum = Number(dailyLimitInput.trim() || '0')
    const warnNum = Number(warnPercentInput.trim() || '80')
    if (!Number.isInteger(limitNum) || limitNum < 0) {
      setBudgetError('每日上限须为不小于 0 的整数（填 0 表示不限制）')
      return
    }
    if (!Number.isInteger(warnNum) || warnNum < 50 || warnNum > 99) {
      setBudgetError('软告警阈值须为 50–99 之间的整数百分比')
      return
    }
    setSavingBudget(true)
    setBudgetError('')
    try {
      await api<CompanySettings>(`${companyPath()}/settings`, {
        method: 'PUT',
        body: JSON.stringify({
          budget: {
            dailyTokenLimit: limitNum,
            warnThresholdPercent: warnNum,
            allowManualOverride,
          },
        }),
      })
      setEditingBudget(false)
      setReloadTick((v) => v + 1)
      onToast(limitNum > 0 ? `已启用每日 ${formatTokens(limitNum)} Token 预算护栏` : '已关闭每日 Token 上限限制')
    } catch (cause) {
      setBudgetError(describeError(cause))
    } finally {
      setSavingBudget(false)
    }
  }

  const companyName = companies.find((c) => c.id === currentId)?.name ?? '当前公司'
  const maxModelTokens = report?.byModel[0]?.totalTokens ?? 0
  const maxPersonaTokens = report?.byPersona[0]?.totalTokens ?? 0
  const maxExecutorCount = Math.max(report?.byExecutor[0]?.totalTokens ?? 0, ...(report?.byExecutor.map((e) => e.tasks) ?? [0]))
  const maxRoomTokens = report?.byRoom[0]?.totalTokens ?? 0
  const guard = report?.dailyBudget
  const todayTokens = guard?.todayTokens ?? report?.totals.todayTokens ?? 0
  const limitTokens = guard?.dailyTokenLimit ?? 0
  const pct = limitTokens > 0 ? Math.min(100, Math.round((todayTokens / limitTokens) * 100)) : 0

  return (
    <section className={styles.page}>
      <PageHeader
        title={`${companyName} · 用量账本`}
        description="按时间范围汇总本公司圆桌讨论与编码执行者的模型调用、Token 消耗分布及每日预算熔断护栏。"
        actions={
          <div className={styles.headerActions}>
            <div className={styles.windowSwitch} role="group" aria-label="统计时间范围">
              {(
                [
                  ['7', '近 7 天'],
                  ['30', '近 30 天'],
                  ['all', '全部时间'],
                ] as const
              ).map(([key, label]) => (
                <Button
                  key={key}
                  size="sm"
                  type="button"
                  variant="ghost"
                  aria-pressed={windowKey === key}
                  onClick={() => setWindowKey(key)}
                >
                  {label}
                </Button>
              ))}
            </div>
            <Button
              size="sm"
              type="button"
              variant="secondary"
              icon={<Icon name="refresh" />}
              disabled={loading}
              onClick={() => setReloadTick((v) => v + 1)}
            >
              刷新
            </Button>
          </div>
        }
      />

      {error && (
        <InlineAlert
          tone="danger"
          actions={
            <Button size="sm" onClick={() => setReloadTick((v) => v + 1)}>
              重试
            </Button>
          }
        >
          {error}
        </InlineAlert>
      )}

      {loading && !report && (
        <p role="status" className={styles.empty}>
          正在统计用量数据…
        </p>
      )}

      {report && (
        <>
          <Panel
            title="每日 Token 预算护栏"
            actions={
              <Button size="sm" variant={editingBudget ? 'ghost' : 'secondary'} type="button" onClick={() => setEditingBudget((v) => !v)}>
                {editingBudget ? '收起设置' : '配置预算护栏'}
              </Button>
            }
          >
            <div className={styles.budgetWrap}>
              <div className={styles.budgetHeader}>
                <div className={styles.budgetInfo}>
                  <span className={styles.budgetUsageText}>
                    今日已消耗 <strong className="tabular">{formatTokens(todayTokens)}</strong>
                    {limitTokens > 0 ? (
                      <>
                        {' '}
                        / 每日上限 <strong className="tabular">{formatTokens(limitTokens)}</strong> tok（{pct}%）
                      </>
                    ) : (
                      ' tok（当前未设每日硬上限）'
                    )}
                  </span>
                  {guard?.status === 'exceeded' && <StatusBadge tone="danger">已触发每日预算熔断</StatusBadge>}
                  {guard?.status === 'warning' && <StatusBadge tone="warning">接近每日上限</StatusBadge>}
                  {guard?.status === 'ok' && <StatusBadge tone="success">预算水位健康</StatusBadge>}
                  {(!guard || guard.status === 'unlimited') && <StatusBadge tone="neutral">未限额</StatusBadge>}
                </div>
                {limitTokens > 0 && (
                  <span className={styles.metricSub}>
                    定时工作流与群聊自动开会达上限自动暂停
                    {guard?.allowManualOverride ? ' · 允许创始人手动强制放行' : ' · 手动与自动均严格熔断'}
                  </span>
                )}
              </div>

              {limitTokens > 0 && (
                <div className={styles.budgetTrack} role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
                  <div
                    className={`${styles.budgetFill} ${guard?.status === 'exceeded' ? styles.budgetFillDanger : guard?.status === 'warning' ? styles.budgetFillWarning : ''}`}
                    style={{ width: `${Math.max(2, pct)}%` }}
                  />
                </div>
              )}

              {editingBudget && (
                <form className={styles.budgetForm} onSubmit={(e) => void saveBudgetGuard(e)}>
                  <div className={styles.budgetFields}>
                    <Field label="每日总 Token 上限（填 0 表示不限制）">
                      <Input
                        type="number"
                        min={0}
                        step={10000}
                        value={dailyLimitInput}
                        onChange={(e) => setDailyLimitInput(e.target.value)}
                        placeholder="例如 500000"
                      />
                    </Field>
                    <Field label="软告警阈值（50%–99%）">
                      <Input
                        type="number"
                        min={50}
                        max={99}
                        value={warnPercentInput}
                        onChange={(e) => setWarnPercentInput(e.target.value)}
                      />
                    </Field>
                  </div>
                  <div className={styles.budgetPresets}>
                    <span className={styles.metricSub}>快捷预设：</span>
                    {[
                      ['0', '不限制'],
                      ['200000', '200K / 日'],
                      ['500000', '500K / 日'],
                      ['2000000', '2M / 日'],
                    ].map(([val, label]) => (
                      <Button key={val} size="sm" variant="ghost" type="button" onClick={() => setDailyLimitInput(val)}>
                        {label}
                      </Button>
                    ))}
                  </div>
                  <Switch
                    checked={allowManualOverride}
                    onChange={() => setAllowManualOverride((v) => !v)}
                    label="达每日上限后，仅拦截后台自动触发（Cron 定时 / Webhook / 群聊自动开会），允许创始人在界面手动强制开启单轮讨论"
                  />
                  {budgetError && <InlineAlert tone="danger">{budgetError}</InlineAlert>}
                  <div className={styles.headerActions}>
                    <Button variant="primary" size="sm" type="submit" busy={savingBudget}>
                      保存预算护栏
                    </Button>
                    <Button variant="ghost" size="sm" type="button" onClick={() => setEditingBudget(false)}>
                      取消
                    </Button>
                  </div>
                </form>
              )}
            </div>
          </Panel>

          <div className={styles.metrics} role="region" aria-label="核心用量指标">
            <div className={styles.metricCard}>
              <span className={styles.metricLabel}>累计总 Token</span>
              <strong className={`${styles.metricValue} tabular`}>{formatTokens(report.totals.totalTokens)}</strong>
              <span className={`${styles.metricSub} tabular`}>
                输入 {formatTokens(report.totals.promptTokens)} · 输出 {formatTokens(report.totals.completionTokens)}
              </span>
            </div>
            <div className={styles.metricCard}>
              <span className={styles.metricLabel}>讨论室消耗</span>
              <strong className={`${styles.metricValue} tabular`}>{formatTokens(report.totals.discussionTokens)}</strong>
              <span className={`${styles.metricSub} tabular`}>
                {report.totals.turns} 轮讨论 · {report.totals.speeches} 次发言
              </span>
            </div>
            <div className={styles.metricCard}>
              <span className={styles.metricLabel}>编码任务消耗</span>
              <strong className={`${styles.metricValue} tabular`}>{formatTokens(report.totals.taskTokens)}</strong>
              <span className={`${styles.metricSub} tabular`}>共 {report.totals.tasks} 个自动化任务</span>
            </div>
            <div className={styles.metricCard}>
              <span className={styles.metricLabel}>活跃模型数</span>
              <strong className={`${styles.metricValue} tabular`}>{report.byModel.length}</strong>
              <span className={styles.metricSub}>{report.windowDays ? `近 ${report.windowDays} 天有调用记录` : '历史全部模型'}</span>
            </div>
          </div>

          <div className={styles.grid}>
            <Panel title="模型消耗排行">
              {report.byModel.length === 0 ? (
                <p className={styles.empty}>所选时间范围内暂无模型调用记录。</p>
              ) : (
                <ul className={styles.rankList}>
                  {report.byModel.map((m) => (
                    <li key={m.model} className={styles.rankItem}>
                      <div className={styles.rankTop}>
                        <span className={styles.rankName}>
                          <code>{m.model}</code>
                        </span>
                        <span className={styles.rankMeta}>
                          {m.calls} 次 · {formatTokens(m.totalTokens)} tok
                        </span>
                      </div>
                      <div className={styles.barTrack}>
                        <div className={styles.barFill} style={{ width: barWidth(m.totalTokens, maxModelTokens) }} />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>

            <Panel title="岗位发言消耗排行">
              {report.byPersona.length === 0 ? (
                <p className={styles.empty}>所选时间范围内暂无岗位发言记录。</p>
              ) : (
                <ul className={styles.rankList}>
                  {report.byPersona.map((p) => (
                    <li key={p.personaId} className={styles.rankItem}>
                      <div className={styles.rankTop}>
                        <span className={styles.rankName}>
                          {p.name}
                          {p.title ? ` · ${p.title}` : ''}
                        </span>
                        <span className={styles.rankMeta}>
                          {p.speeches} 次发言 · {formatTokens(p.totalTokens)} tok
                        </span>
                      </div>
                      <div className={styles.barTrack}>
                        <div className={styles.barFill} style={{ width: barWidth(p.totalTokens, maxPersonaTokens) }} />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>

            <Panel title="编码执行者统计">
              {report.byExecutor.length === 0 ? (
                <p className={styles.empty}>所选时间范围内暂无编码执行者运行记录。</p>
              ) : (
                <ul className={styles.rankList}>
                  {report.byExecutor.map((ex) => {
                    const label = (executorLabels as Record<string, string>)[ex.executor as ExecutorId] ?? ex.executor
                    const weight = ex.totalTokens > 0 ? ex.totalTokens : ex.tasks
                    return (
                      <li key={ex.executor} className={styles.rankItem}>
                        <div className={styles.rankTop}>
                          <span className={styles.rankName}>{label}</span>
                          <span className={styles.rankMeta}>
                            {ex.tasks} 任务 · {formatDuration(ex.durationMs)}
                            {ex.totalTokens > 0 ? ` · ${formatTokens(ex.totalTokens)} tok` : ''}
                          </span>
                        </div>
                        <div className={styles.barTrack}>
                          <div className={styles.barFill} style={{ width: barWidth(weight, maxExecutorCount) }} />
                        </div>
                      </li>
                    )
                  })}
                </ul>
              )}
            </Panel>

            <Panel title="讨论室消耗排行">
              {report.byRoom.length === 0 ? (
                <p className={styles.empty}>所选时间范围内暂无活跃讨论室记录。</p>
              ) : (
                <ul className={styles.rankList}>
                  {report.byRoom.map((r) => (
                    <li key={r.roomId} className={styles.rankItem}>
                      <div className={styles.rankTop}>
                        <Link to={`/rooms/${encodeURIComponent(r.roomId)}`} className={`${styles.rankName} ${styles.roomLink}`}>
                          {r.roomTitle}
                        </Link>
                        <span className={styles.rankMeta}>
                          {r.turns} 轮 · {r.speeches} 发言{r.tasks > 0 ? ` · ${r.tasks} 任务` : ''} · {formatTokens(r.totalTokens)} tok
                        </span>
                      </div>
                      <div className={styles.barTrack}>
                        <div className={styles.barFill} style={{ width: barWidth(r.totalTokens, maxRoomTokens) }} />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          </div>
        </>
      )}
    </section>
  )
}
