import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { api } from '../api/client'
import { describeError } from '../api/errors'
import type { SearchHit } from '../api/types'
import { companyPath, useCompanyStore } from '../stores/company'
import { useDiscussionMessages } from '../stores/discussion'
import { useRoundtableStore } from '../stores/roundtable'
import { Dialog, Icon, InlineAlert, Input, StatusBadge } from './ui'
import styles from './GlobalSearchDialog.module.css'

const KIND_LABELS: Record<SearchHit['kind'], { label: string; tone: 'info' | 'success' | 'warning' | 'neutral' }> = {
  room: { label: '房间', tone: 'info' },
  decision: { label: '结论', tone: 'success' },
  task: { label: '任务', tone: 'warning' },
  message: { label: '发言', tone: 'neutral' },
}

export function GlobalSearchDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const inputRef = useRef<HTMLInputElement>(null)
  const navigate = useNavigate()
  const currentId = useCompanyStore((s) => s.currentId)
  const rooms = useRoundtableStore((s) => s.rooms)
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<SearchHit[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)

  const recentRoomHits = useMemo<SearchHit[]>(
    () =>
      rooms.slice(0, 8).map((r) => ({
        id: `recent:${r.id}`,
        kind: 'room',
        roomId: r.id,
        roomTitle: r.title,
        title: r.title,
        snippet: r.topic || '点击直接进入房间',
        updatedAt: r.updatedAt,
      })),
    [rooms],
  )

  useEffect(() => {
    if (!open) return
    setQuery('')
    setHits([])
    setError('')
    setActiveIndex(0)
  }, [open])

  useEffect(() => {
    if (!open || !currentId) return
    const q = query.trim()
    if (!q) {
      setHits([])
      setLoading(false)
      setError('')
      setActiveIndex(0)
      return
    }
    let cancelled = false
    setLoading(true)
    setError('')
    const timer = window.setTimeout(() => {
      void api<{ hits: SearchHit[] }>(`${companyPath()}/search?q=${encodeURIComponent(q)}&limit=30`)
        .then((res) => {
          if (cancelled) return
          setHits(res.hits)
          setActiveIndex(0)
        })
        .catch((err: unknown) => {
          if (!cancelled) setError(describeError(err))
        })
        .finally(() => {
          if (!cancelled) setLoading(false)
        })
    }, 150)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [query, open, currentId])

  const displayed = query.trim() ? hits : recentRoomHits

  function selectHit(hit: SearchHit) {
    if (hit.messageId) {
      useDiscussionMessages.getState().focusMessage(hit.roomId, hit.messageId)
    }
    onClose()
    void navigate(`/rooms/${hit.roomId}`)
  }

  return (
    <Dialog open={open} onClose={onClose} title="搜索房间、决议与发言" initialFocusRef={inputRef}>
      <div className={styles.body}>
        <div className={styles.searchBox}>
          <Icon name="search" className={styles.searchIcon} />
          <Input
            ref={inputRef}
            type="search"
            name="global-search"
            aria-label="搜索关键词"
            placeholder="输入议题、会议决议、任务标题或发言内容…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' && displayed.length > 0) {
                e.preventDefault()
                setActiveIndex((i) => (i + 1) % displayed.length)
              } else if (e.key === 'ArrowUp' && displayed.length > 0) {
                e.preventDefault()
                setActiveIndex((i) => (i - 1 + displayed.length) % displayed.length)
              } else if (e.key === 'Enter' && displayed[activeIndex]) {
                e.preventDefault()
                selectHit(displayed[activeIndex]!)
              }
            }}
          />
        </div>

        {error && <InlineAlert tone="danger">{error}</InlineAlert>}

        {loading && query.trim() ? (
          <div className={styles.empty} role="status">
            正在检索本公司历史记录…
          </div>
        ) : displayed.length === 0 ? (
          <div className={styles.empty}>{query.trim() ? `未找到与「${query.trim()}」相关的房间、决议或发言` : '暂无房间记录'}</div>
        ) : (
          <ul className={styles.results} role="listbox" aria-label={query.trim() ? '搜索结果' : '最近房间'}>
            {displayed.map((hit, idx) => {
              const meta = KIND_LABELS[hit.kind]
              return (
                <li key={hit.id} role="option" aria-selected={idx === activeIndex}>
                  <button
                    type="button"
                    className={`${styles.itemButton} ${idx === activeIndex ? styles.activeItem : ''}`}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => selectHit(hit)}
                  >
                    <div className={styles.itemHead}>
                      <div className={styles.itemTitleRow}>
                        <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>
                        <strong>{hit.title}</strong>
                      </div>
                      {hit.kind !== 'room' && (
                        <span className={styles.roomTag} title={hit.roomTitle}>
                          {hit.roomTitle}
                        </span>
                      )}
                    </div>
                    {hit.snippet && <p className={styles.snippet}>{hit.snippet}</p>}
                  </button>
                </li>
              )
            })}
          </ul>
        )}

        <div className={styles.footerHint}>
          <span>{query.trim() ? `共 ${hits.length} 条匹配` : '近期房间快捷跳转'}</span>
          <span>↑↓ 选择 · 回车跳转 · Esc 关闭</span>
        </div>
      </div>
    </Dialog>
  )
}
