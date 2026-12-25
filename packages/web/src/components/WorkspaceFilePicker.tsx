import { useEffect, useRef, useState, type FormEvent } from 'react'
import { api } from '../api/client'
import { describeError } from '../api/errors'
import type { Message, WorkspaceFileItem } from '../api/types'
import { companyPath } from '../stores/company'
import { Button, Dialog, Field, Icon, InlineAlert, Input, Textarea } from './ui'
import styles from './WorkspaceFilePicker.module.css'

const MAX_ATTACH = 5

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  return `${(bytes / 1024).toFixed(1)} KB`
}

export function WorkspaceFilePicker({
  roomId,
  open,
  onClose,
  onAttached,
}: {
  roomId: string
  open: boolean
  onClose: () => void
  onAttached: (message: Message, count: number) => void
}) {
  const searchRef = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [files, setFiles] = useState<WorkspaceFileItem[]>([])
  const [selected, setSelected] = useState<string[]>([])
  const [note, setNote] = useState('')
  const [loading, setLoading] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open) return
    setQuery('')
    setSelected([])
    setNote('')
    setError('')
  }, [open])

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setLoading(true)
    setError('')
    const timer = window.setTimeout(() => {
      const qs = query.trim() ? `?q=${encodeURIComponent(query.trim())}` : ''
      void api<{ files: WorkspaceFileItem[] }>(
        `${companyPath()}/rooms/${encodeURIComponent(roomId)}/workspace/files${qs}`,
      )
        .then((res) => {
          if (!cancelled) setFiles(res.files)
        })
        .catch((err: unknown) => {
          if (!cancelled) setError(describeError(err))
        })
        .finally(() => {
          if (!cancelled) setLoading(false)
        })
    }, 120)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [open, roomId, query])

  function togglePath(path: string) {
    setError('')
    setSelected((cur) => {
      if (cur.includes(path)) return cur.filter((p) => p !== path)
      if (cur.length >= MAX_ATTACH) {
        setError(`单次最多选择 ${MAX_ATTACH} 个文件`)
        return cur
      }
      return [...cur, path]
    })
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (submitting || selected.length === 0) return
    setSubmitting(true)
    setError('')
    try {
      const res = await api<{ message: Message; attached: Array<{ path: string }> }>(
        `${companyPath()}/rooms/${encodeURIComponent(roomId)}/workspace/attach`,
        {
          method: 'POST',
          body: JSON.stringify({
            paths: selected,
            note: note.trim() || undefined,
          }),
        },
      )
      onAttached(res.message, res.attached.length)
      onClose()
    } catch (err) {
      setError(describeError(err))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog
      open={open}
      onClose={() => {
        if (!submitting) onClose()
      }}
      title="附加工作区文件到讨论"
      description="勾选代码或文档文件，作为结构化背景材料投喂给在座岗位评审（已自动排除 .env 与私钥文件）。"
      initialFocusRef={searchRef}
    >
      <form className={styles.form} onSubmit={(e) => void submit(e)}>
        <div className={styles.searchRow}>
          <Icon name="search" className={styles.searchIcon} />
          <Input
            ref={searchRef}
            type="search"
            name="workspace-file-search"
            aria-label="筛选工作区文件"
            placeholder="按文件名或路径筛选，例如 schema.ts、README.md…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>

        {selected.length > 0 && (
          <div className={styles.chips} aria-label="已选文件">
            {selected.map((p) => (
              <span key={p} className={styles.chip}>
                {p}
                <button
                  type="button"
                  className={styles.chipRemove}
                  aria-label={`移除 ${p}`}
                  onClick={() => togglePath(p)}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}

        {loading ? (
          <div className={styles.empty} role="status">正在扫描工作区文件…</div>
        ) : files.length === 0 ? (
          <div className={styles.empty}>
            {query.trim() ? `没有匹配「${query.trim()}」的可读文本文件` : '工作区暂无可附加的文本文件'}
          </div>
        ) : (
          <ul className={styles.fileList}>
            {files.map((file) => {
              const checked = selected.includes(file.path)
              return (
                <li key={file.path}>
                  <label className={`${styles.fileRow} ${checked ? styles.fileSelected : ''}`}>
                    <span className={styles.fileLabel}>
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={submitting}
                        onChange={() => togglePath(file.path)}
                      />
                      <span className={styles.filePath} title={file.path}>{file.path}</span>
                    </span>
                    <span className={styles.fileSize}>{formatBytes(file.size)}</span>
                  </label>
                </li>
              )
            })}
          </ul>
        )}

        <Field label="补充说明（可选）">
          <Textarea
            rows={2}
            maxLength={4000}
            value={note}
            disabled={submitting}
            onChange={(e) => setNote(e.target.value)}
            placeholder="例如：请重点评审这两个文件的类型边界与错误处理方案…"
          />
        </Field>

        {error && <InlineAlert tone="danger">{error}</InlineAlert>}

        <footer className={styles.actions}>
          <span className={styles.countHint}>已选 {selected.length} / {MAX_ATTACH} 个文件</span>
          <div className={styles.buttons}>
            <Button type="button" disabled={submitting} onClick={onClose}>取消</Button>
            <Button type="submit" variant="primary" disabled={submitting || selected.length === 0}>
              {submitting ? '发送中…' : `附加并发言（${selected.length}）`}
            </Button>
          </div>
        </footer>
      </form>
    </Dialog>
  )
}
