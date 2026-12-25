import { useState } from 'react'
import type { ToolCallTrace } from '../api/types'
import type { ActiveToolCall } from '../stores/discussion'
import { Icon, StatusBadge } from './ui'
import styles from './DiscussionToolTraces.module.css'

export function DiscussionToolTraces({
  traces,
  activeTool,
}: {
  traces?: ToolCallTrace[]
  activeTool?: ActiveToolCall
}) {
  const [expanded, setExpanded] = useState(false)
  const count = traces?.length ?? 0

  if (!activeTool && count === 0) return null

  return (
    <div className={styles.wrap}>
      {activeTool && (
        <div className={styles.liveBanner} role="status">
          <span className={styles.pulse} aria-hidden="true" />
          <span>
            正在{activeTool.label ?? `调用 ${activeTool.name}`}
            {activeTool.argsSummary ? `：${activeTool.argsSummary}` : '…'}
          </span>
        </div>
      )}
      {count > 0 && (
        <div>
          <button
            type="button"
            className={styles.toggle}
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
          >
            <Icon name="search" size={16} />
            <span>
              已调用 {count} 次查证工具（{traces!.map((t) => t.label ?? t.name).slice(0, 2).join('、')}
              {count > 2 ? ' 等' : ''}）
            </span>
          </button>
          {expanded && (
            <ul className={styles.list}>
              {traces!.map((t) => (
                <li key={t.id}>
                  <div className={styles.itemHead}>
                    <span>{t.label ?? t.name}</span>
                    {!t.ok && <StatusBadge tone="danger">异常</StatusBadge>}
                    {t.argsSummary && <code className={styles.args}>{t.argsSummary}</code>}
                    <span className={styles.duration}>{t.durationMs}ms</span>
                  </div>
                  {t.resultPreview && <pre className={styles.preview}>{t.resultPreview}</pre>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}
