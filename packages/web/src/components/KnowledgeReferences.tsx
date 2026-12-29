import { useEffect, useState } from 'react'
import { api, ApiError } from '../api/client'
import { describeError } from '../api/errors'
import type { KnowledgeRef } from '../api/types'
import { companyPath, useCompanyStore } from '../stores/company'
import { Markdown } from './Markdown'
import { Button, Icon, InlineAlert } from './ui'
import styles from './KnowledgeReferences.module.css'

type ChunkResponse = {
  chunk: { id: string; sourceId: string; headingPath: string[]; startLine: number; endLine: number; text: string }
  sourceName: string
}

function ReferenceChunk({ chunkId }: { chunkId: string }) {
  const [result, setResult] = useState<ChunkResponse | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const companyId = useCompanyStore((state) => state.currentId)
  useEffect(() => {
    let active = true
    setResult(null)
    setError('')
    void api<ChunkResponse>(`${companyPath()}/knowledge/chunks/${encodeURIComponent(chunkId)}`)
      .then((data) => {
        if (active) setResult(data)
      })
      .catch((cause: unknown) => {
        if (active)
          setError(cause instanceof ApiError && cause.status === 404 ? '这条资料已不存在，可能已删除或重新索引。' : describeError(cause))
      })
    return () => {
      active = false
    }
  }, [chunkId, companyId, attempt])
  if (error)
    return (
      <InlineAlert tone="danger">
        {error}{' '}
        <Button size="sm" variant="ghost" type="button" onClick={() => setAttempt((value) => value + 1)}>
          重试
        </Button>
      </InlineAlert>
    )
  if (!result) return <p role="status">正在加载资料…</p>
  return (
    <div className={styles.chunk}>
      <p>
        {result.sourceName} · {result.chunk.headingPath.join(' / ') || '无标题'} · 第 {result.chunk.startLine}–{result.chunk.endLine} 行
      </p>
      <Markdown text={result.chunk.text} />
    </div>
  )
}

export function KnowledgeReferences({ refs }: { refs?: KnowledgeRef[] }) {
  const [expanded, setExpanded] = useState(false)
  const [selected, setSelected] = useState('')
  if (!refs?.length) return null
  return (
    <div className={styles.references}>
      <Button
        size="sm"
        variant="ghost"
        className={styles.toggle}
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
      >
        <Icon name="book" />
        引用了 {refs.length} 条资料
      </Button>
      {expanded && (
        <ul>
          {refs.map((ref, index) => (
            <li key={`${ref.chunkId}-${index}`}>
              <Button
                size="sm"
                variant="ghost"
                type="button"
                aria-expanded={selected === ref.chunkId}
                onClick={() => setSelected((value) => (value === ref.chunkId ? '' : ref.chunkId))}
              >
                {ref.heading || '无标题'} · {ref.sourceName}
              </Button>
              {selected === ref.chunkId && <ReferenceChunk key={ref.chunkId} chunkId={ref.chunkId} />}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
