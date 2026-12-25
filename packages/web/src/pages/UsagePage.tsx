import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { api } from '../api/client'
import { describeError } from '../api/errors'
import { executorLabels, type CompanyUsageReport, type ExecutorId } from '../api/types'
import { Button, Icon, InlineAlert, PageHeader, Panel } from '../components/ui'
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
  const [windowKey, setWindowKey] = useState<WindowKey>('30')
  const [report, setReport] = useState<CompanyUsageReport | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [reloadTick, setReloadTick] = useState(0)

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
        if (!cancelled) setReport(res)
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

  const companyName = companies.find((c) => c.id === currentId)?.name ?? '当前公司'
  const maxModelTokens = report?.byModel[0]?.totalTokens ?? 0
  const maxPersonaTokens = report?.byPersona[0]?.totalTokens ?? 0
  const maxExecutorCount = Math.max(
    report?.byExecutor[0]?.totalTokens ?? 0,
    ...(report?.byExecutor.map((e) => e.tasks) ?? [0]),
  )
  const maxRoomTokens = report?.byRoom[0]?.totalTokens ?? 0

  return (
    <section className={styles.page}>
      <PageHeader
        title={`${companyName} · 用量账本`}
        description="按时间范围汇总本公司圆桌讨论与编码执行者的模型调用和 Token 消耗分布。"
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

      {loading && !report && <p role="status" className={styles.empty}>正在统计用量数据…</p>}

      {report && (
        <>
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
              <span className={styles.metricSub}>
                {report.windowDays ? `近 ${report.windowDays} 天有调用记录` : '历史全部模型'}
              </span>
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
                        <span className={styles.rankName}><code>{m.model}</code></span>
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
                          {p.name}{p.title ? ` · ${p.title}` : ''}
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
                        <Link className={styles.rankName} to={`/rooms/${encodeURIComponent(r.roomId)}`}>
                          {r.roomTitle}
                        </Link>
                        <span className={styles.rankMeta}>
                          {r.speeches} 发言 · {r.tasks} 任务 · {formatTokens(r.totalTokens)} tok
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
