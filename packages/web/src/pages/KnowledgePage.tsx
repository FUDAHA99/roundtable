import {
  PageHeader,
  Panel,
  EmptyState,
  Icon,
  Button,
  Field,
  InlineAlert,
  Input,
  Select,
  StatusBadge,
  Switch,
  Textarea,
} from '../components/ui'
import { DirectoryPickerButton } from '../components/DirectoryPickerButton'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { usePluginsStore } from '../stores/plugins'
import { describeError } from '../api/errors'
import type { KnowledgeHit, KnowledgeSource, KnowledgeSourceKind } from '../api/types'
import { useKnowledgeStore, type KnowledgeInput } from '../stores/knowledge'
import styles from './KnowledgePage.module.css'

const labels: Record<KnowledgeSourceKind, string> = { folder: '文件夹', url: '网址', text: '文本', meetings: '过往会议' }
const time = (value?: string) => (value ? new Date(value).toLocaleString('zh-CN') : '尚未索引')
const lines = (value: string) =>
  value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)

function SourceEditor({ source, onClose }: { source?: KnowledgeSource; onClose: () => void }) {
  const [kind, setKind] = useState<KnowledgeInput['kind']>(source?.kind === 'url' || source?.kind === 'text' ? source.kind : 'folder')
  const [name, setName] = useState(source?.name ?? '')
  const [path, setPath] = useState(source?.folder?.path ?? '')
  const [include, setInclude] = useState(source?.folder?.include.join('\n') ?? '**/*.md\n**/*.txt\n**/*.mdx\n**/README\n**/docs/**')
  const [exclude, setExclude] = useState(source?.folder?.exclude.join('\n') ?? '**/node_modules/**\n**/.git/**\n**/dist/**')
  const [href, setHref] = useState(source?.url?.href ?? '')
  const [content, setContent] = useState(source?.text?.content ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const active = useRef(true)
  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [])
  const tooLarge = kind === 'text' && new TextEncoder().encode(content).byteLength > 1024 * 1024
  async function save(event: FormEvent) {
    event.preventDefault()
    if (busy || tooLarge || !name.trim()) return
    setBusy(true)
    setError('')
    const input: KnowledgeInput = {
      kind,
      name: name.trim(),
      enabled: source?.enabled ?? true,
      ...(kind === 'folder'
        ? { folder: { path: path.trim(), include: lines(include), exclude: lines(exclude) } }
        : kind === 'url'
          ? { url: { href: href.trim() } }
          : { text: { content } }),
    }
    try {
      const store = useKnowledgeStore.getState()
      if (source) {
        const { kind: _kind, enabled: _enabled, ...patch } = input
        await store.update(source.id, patch)
      } else await store.create(input)
      if (active.current) onClose()
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Panel className={styles.editor}>
      <form onSubmit={(event) => void save(event)}>
        <h2>{source ? '编辑来源' : '新建来源'}</h2>
        <fieldset disabled={busy}>
          <Field label="类型">
            <Select
              value={kind}
              disabled={!!source}
              onChange={(event) => setKind(event.target.value as KnowledgeInput['kind'])}
              name="kind"
              autoComplete="off"
            >
              <option value="folder">文件夹</option>
              <option value="url">网址</option>
              <option value="text">文本</option>
            </Select>
          </Field>
          <Field label="名称">
            <Input required value={name} onChange={(event) => setName(event.target.value)} name="name" autoComplete="off" />
          </Field>
          {kind === 'folder' && (
            <>
              <Field label="文件夹路径">
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <Input
                    required
                    value={path}
                    onChange={(event) => setPath(event.target.value)}
                    placeholder="服务器或本机上的文件夹完整路径"
                    name="path"
                    autoComplete="off"
                    spellCheck={false}
                  />
                  <DirectoryPickerButton
                    currentPath={path}
                    disabled={busy}
                    onPick={(picked) => {
                      setPath(picked)
                      if (!name.trim()) setName(picked.split(/[\\/]/).filter(Boolean).at(-1) ?? '')
                    }}
                  />
                </div>
              </Field>
              <Field label="包含 glob（每行一个）">
                <Textarea
                  rows={5}
                  value={include}
                  onChange={(event) => setInclude(event.target.value)}
                  name="include"
                  autoComplete="off"
                  spellCheck={false}
                />
              </Field>
              <Field label="排除 glob（每行一个）">
                <Textarea
                  rows={3}
                  value={exclude}
                  onChange={(event) => setExclude(event.target.value)}
                  name="exclude"
                  autoComplete="off"
                  spellCheck={false}
                />
              </Field>
            </>
          )}
          {kind === 'url' && (
            <Field label="网址">
              <Input
                required
                type="url"
                value={href}
                onChange={(event) => setHref(event.target.value)}
                placeholder="https://"
                name="href"
                autoComplete="off"
                spellCheck={false}
              />
            </Field>
          )}
          {kind === 'text' && (
            <Field label="文本内容" hint="≤ 1 MB，按 UTF-8 字节计算" error={tooLarge ? '文本超过 1 MB，请缩减后保存。' : undefined}>
              <Textarea
                required
                rows={12}
                value={content}
                onChange={(event) => setContent(event.target.value)}
                name="content"
                autoComplete="off"
              />
            </Field>
          )}
          {error && <InlineAlert tone="danger">{error}</InlineAlert>}
          <div className={styles.actions}>
            <Button variant="primary" type="submit" disabled={tooLarge || !name.trim()}>
              {busy ? '正在保存…' : '保存'}
            </Button>
            <Button variant="ghost" type="button" onClick={onClose}>
              取消
            </Button>
          </div>
        </fieldset>
      </form>
    </Panel>
  )
}

export function KnowledgePage() {
  const { catalog, error: catalogError, load: loadCatalog } = usePluginsStore()
  useEffect(() => {
    void loadCatalog()
  }, [loadCatalog])
  const { sources, status, loading, error, load } = useKnowledgeStore()
  const [editing, setEditing] = useState<KnowledgeSource | 'new' | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [actionError, setActionError] = useState('')
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<KnowledgeHit[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState('')
  const searchRequest = useRef(0)
  useEffect(() => {
    void load()
    return () => {
      searchRequest.current += 1
    }
  }, [load])
  async function action(run: () => Promise<unknown>, message: string) {
    if (busy) return
    setBusy(true)
    setActionError('')
    setNotice('')
    try {
      await run()
      setNotice(message)
    } catch (cause) {
      setActionError(describeError(cause))
    } finally {
      setBusy(false)
    }
  }
  async function search(event: FormEvent) {
    event.preventDefault()
    if (!query.trim()) return
    const current = ++searchRequest.current
    setSearching(true)
    setSearchError('')
    setHits(null)
    try {
      const result = await useKnowledgeStore.getState().search(query.trim())
      if (current === searchRequest.current) setHits(result)
    } catch (cause) {
      if (current === searchRequest.current) setSearchError(describeError(cause))
    } finally {
      if (current === searchRequest.current) setSearching(false)
    }
  }
  return (
    <section className={styles.page}>
      <PageHeader
        title="知识库"
        description="让岗位发言与任务执行有据可依。"
        actions={
          <>
            <div className={styles.actions}>
              <Button
                variant={editing ? 'secondary' : 'primary'}
                icon={<Icon name="plus" />}
                type="button"
                disabled={loading || !!error || busy}
                onClick={() => setEditing('new')}
              >
                新建来源
              </Button>
              {!!catalog?.knowledgePresets.length && (
                <Select
                  aria-label="从预置添加"
                  value=""
                  disabled={loading || !!error || busy}
                  onChange={(event) => {
                    const preset = catalog.knowledgePresets.find((item) => JSON.stringify([item.source, item.index]) === event.target.value)
                    if (preset) void action(() => useKnowledgeStore.getState().fromPreset(preset.source, preset.index), '已从预置添加来源')
                  }}
                  name="knowledge-preset"
                  autoComplete="off"
                >
                  <option value="">从预置添加</option>
                  {catalog.knowledgePresets.map((item) => (
                    <option key={JSON.stringify([item.source, item.index])} value={JSON.stringify([item.source, item.index])}>
                      {item.name}（{item.source === 'builtin' ? '内置' : item.source}）
                    </option>
                  ))}
                </Select>
              )}
            </div>
          </>
        }
      />
      {catalogError && (
        <InlineAlert tone="danger">
          {catalogError}
          <Button variant="secondary" type="button" onClick={() => void loadCatalog()}>
            重试预置目录
          </Button>
        </InlineAlert>
      )}
      <Panel className={styles.status} role="status">
        <span className="tabular">总块数：{status?.chunkCount ?? '—'}</span>
        <span className="tabular">正在索引：{status?.indexing.length ?? '—'} 个来源</span>
        <Button
          variant="secondary"
          type="button"
          disabled={loading || busy || !sources.length}
          onClick={() => void action(() => useKnowledgeStore.getState().reindex(), '已提交全部重建索引')}
        >
          全部重建索引
        </Button>
      </Panel>
      {error && (
        <InlineAlert tone="danger">
          {error}
          <Button variant="secondary" type="button" disabled={loading} onClick={() => void load()}>
            重新加载
          </Button>
        </InlineAlert>
      )}
      {actionError && <InlineAlert tone="danger">{actionError}</InlineAlert>}
      {notice && (
        <p className={styles.muted} role="status">
          {notice}
        </p>
      )}
      {loading && <p role="status">正在加载知识库…</p>}
      <div className={styles.content}>
        <Panel className={styles.list}>
          {sources.map((source) => (
            <article key={source.id} className={styles.card}>
              <div className={styles.row}>
                <StatusBadge>{labels[source.kind]}</StatusBadge>
                <strong>{source.name}</strong>
                <Switch
                  checked={source.enabled}
                  disabled={busy}
                  onChange={() =>
                    void action(() => useKnowledgeStore.getState().update(source.id, { enabled: !source.enabled }), '来源已更新')
                  }
                  aria-label={`启用 ${source.name}`}
                  label="启用"
                />
              </div>
              <p className={`${styles.muted} tabular`}>
                {source.chunkCount} 块 · 上次索引：{time(source.lastIndexedAt)}
              </p>
              {source.indexing && (
                <p className={styles.muted} role="status">
                  正在索引…
                </p>
              )}
              {source.error && <InlineAlert tone="danger">{source.error}</InlineAlert>}
              {source.kind !== 'meetings' && (
                <div className={styles.actions}>
                  <Button
                    variant="secondary"
                    type="button"
                    disabled={busy || source.indexing}
                    onClick={() => void action(() => useKnowledgeStore.getState().reindex(source.id), '已提交重建索引')}
                  >
                    重建索引
                  </Button>
                  <Button variant="secondary" type="button" disabled={busy} onClick={() => setEditing(source)}>
                    编辑
                  </Button>
                  <Button
                    variant="danger"
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      if (window.confirm(`删除来源“${source.name}”？该来源的索引也会删除。`))
                        void action(async () => {
                          await useKnowledgeStore.getState().remove(source.id)
                          if (editing !== 'new' && editing?.id === source.id) setEditing(null)
                        }, '来源已删除')
                    }}
                  >
                    删除
                  </Button>
                </div>
              )}
            </article>
          ))}
          {!loading && !sources.some((source) => source.kind !== 'meetings') && (
            <EmptyState title="暂无知识资料" description="支持文件夹、网址、文本与自动积累的过往会议四种来源，添加资料即可开始检索。" />
          )}
        </Panel>
        {editing && (
          <SourceEditor
            key={editing === 'new' ? 'new' : editing.id}
            source={editing === 'new' ? undefined : editing}
            onClose={() => setEditing(null)}
          />
        )}
      </div>
      <Panel className={styles.search} title="检索测试">
        <form className={styles.row} onSubmit={(event) => void search(event)}>
          <Field label="检索词">
            <Input
              aria-label="检索词"
              placeholder="输入检索词，按回车搜索"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              name="query"
              autoComplete="off"
            />
          </Field>
          <Button variant="secondary" type="submit" disabled={searching || !query.trim()}>
            {searching ? '检索中…' : '检索'}
          </Button>
        </form>
        {searchError && <InlineAlert tone="danger">{searchError}</InlineAlert>}
        {hits?.length === 0 && <p className={styles.muted}>没有命中资料，试试其他关键词。</p>}
        {hits?.map((hit) => (
          <article className={styles.card} key={hit.chunkId}>
            <strong>{hit.sourceName}</strong>
            <p className={`${styles.muted} tabular`}>
              {hit.headingPath.join(' / ') || '无标题'} · 第 {hit.startLine}–{hit.endLine} 行 · 分数 {hit.score.toFixed(2)}
            </p>
            <p className={styles.excerpt}>
              {hit.text.slice(0, 300)}
              {hit.text.length > 300 ? '…' : ''}
            </p>
          </article>
        ))}
      </Panel>
    </section>
  )
}
