import { Tabs, Panel, IconButton, Icon, Button, Field, InlineAlert, Input, Select, Textarea } from './ui'
import { companyPath, useCompanyStore } from '../stores/company'
import { useEffect, useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { api, ApiError } from '../api/client'
import { describeError } from '../api/errors'
import { authorityLabels, departmentLabels, executorLabels, type Department, type Persona } from '../api/types'
import styles from './PersonaEditor.module.css'

export type PersonaSeed = Omit<Persona, 'id' | 'createdAt' | 'updatedAt'>

type GeneratedPersonaDraft = {
  name: string
  title: string
  department: Department
  responsibilities: string[]
  concerns: string[]
  style: string
  authority: Persona['authority']
}

type Props = {
  persona?: Persona
  seed?: PersonaSeed
  busy: boolean
  setBusy: (busy: boolean) => void
  onSaved: (persona: Persona) => void
  onClone?: (seed: PersonaSeed) => void
  onDeleted: (id: string) => void
  onClose: () => void
}

export function PersonaEditor({ persona, seed, busy, setBusy, onSaved, onClone, onDeleted, onClose }: Props) {
  const source = persona ?? seed
  const [tab, setTab] = useState<'profile' | 'memory'>('profile')
  const [draft, setDraft] = useState({
    name: source?.name ?? '',
    title: source?.title ?? '',
    department: source?.department ?? ('product' as Department),
    responsibilities: source?.responsibilities.join('\n') ?? '',
    concerns: source?.concerns.join('\n') ?? '',
    style: source?.style ?? '',
    authority: source?.authority ?? ('advise' as Persona['authority']),
    defaultExecutor: source?.defaultExecutor ?? '',
    model: source?.model ?? '',
    temperature: source?.temperature === undefined ? '' : String(source.temperature),
    systemPrompt: source?.systemPrompt ?? '',
  })
  const [aiPrompt, setAiPrompt] = useState('')
  const [generating, setGenerating] = useState(false)
  const [aiError, setAiError] = useState('')
  const [needModelSetup, setNeedModelSetup] = useState(false)
  const [error, setError] = useState('')

  async function generateWithAi() {
    const prompt = aiPrompt.trim()
    if (!prompt || busy || generating) return
    setGenerating(true)
    setAiError('')
    setNeedModelSetup(false)
    const companyId = useCompanyStore.getState().currentId
    try {
      const res = await api<{ draft: GeneratedPersonaDraft }>(`${companyPath()}/personas/generate`, {
        method: 'POST',
        body: JSON.stringify({ prompt }),
      })
      if (companyId !== useCompanyStore.getState().currentId) return
      const g = res.draft
      setDraft((prev) => ({
        ...prev,
        name: g.name,
        title: g.title,
        department: g.department,
        responsibilities: g.responsibilities.join('\n'),
        concerns: g.concerns.join('\n'),
        style: g.style,
        authority: g.authority,
      }))
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === 'llm_not_configured') setNeedModelSetup(true)
      setAiError(describeError(cause))
    } finally {
      setGenerating(false)
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || generating) return
    setError('')
    if (!draft.name.trim() || !draft.title.trim()) {
      setError('请填写称呼和职位。')
      return
    }
    if (draft.temperature !== '') {
      const num = Number(draft.temperature)
      if (Number.isNaN(num) || num < 0 || num > 2) {
        setError('温度请填写 0 至 2 之间的数值，或留空跟随默认。')
        return
      }
    }
    const lines = (text: string) =>
      text
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
    const isEdit = Boolean(persona)
    const body = {
      name: draft.name.trim(),
      title: draft.title.trim(),
      department: draft.department,
      responsibilities: lines(draft.responsibilities),
      concerns: lines(draft.concerns),
      style: draft.style,
      authority: draft.authority,
      defaultExecutor: draft.defaultExecutor ? (draft.defaultExecutor as Persona['defaultExecutor']) : isEdit ? null : undefined,
      temperature: draft.temperature === '' ? (isEdit ? null : undefined) : Number(draft.temperature),
      model: draft.model.trim() ? draft.model.trim() : isEdit ? null : undefined,
      systemPrompt: draft.systemPrompt.trim() ? draft.systemPrompt : isEdit ? null : undefined,
    }
    setBusy(true)
    const companyId = useCompanyStore.getState().currentId
    try {
      const saved = await api<Persona>(
        persona ? `${companyPath()}/personas/${encodeURIComponent(persona.id)}` : `${companyPath()}/personas`,
        {
          method: persona ? 'PUT' : 'POST',
          body: JSON.stringify(body),
        },
      )
      if (companyId === useCompanyStore.getState().currentId) onSaved(saved)
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      setBusy(false)
    }
  }

  function cloneCurrent() {
    if (!persona || !onClone || busy) return
    const lines = (text: string) =>
      text
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
    onClone({
      name: `${draft.name.trim() || persona.name}（副本）`,
      title: draft.title.trim() || persona.title,
      department: draft.department,
      responsibilities: lines(draft.responsibilities),
      concerns: lines(draft.concerns),
      style: draft.style,
      authority: draft.authority,
      defaultExecutor: draft.defaultExecutor ? (draft.defaultExecutor as Persona['defaultExecutor']) : undefined,
      temperature: draft.temperature === '' ? undefined : Number(draft.temperature),
      model: draft.model.trim() || undefined,
      systemPrompt: draft.systemPrompt.trim() ? draft.systemPrompt : undefined,
    })
  }

  async function remove() {
    if (!persona || busy || !window.confirm(`确定删除岗位“${persona.name}”吗？已有房间与模板不会自动移除这个岗位。`)) return
    setError('')
    setBusy(true)
    const companyId = useCompanyStore.getState().currentId
    try {
      await api(`${companyPath()}/personas/${encodeURIComponent(persona.id)}`, { method: 'DELETE' })
      if (companyId === useCompanyStore.getState().currentId) onDeleted(persona.id)
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Panel className={styles.editor}>
      <form
        onSubmit={(event) => {
          if (tab === 'profile') void save(event)
          else event.preventDefault()
        }}
      >
        <header className={styles.header}>
          <h2>{persona ? '编辑岗位' : seed ? '复制新建岗位' : '新增岗位'}</h2>
          <IconButton type="button" onClick={onClose} disabled={busy || generating} label="关闭岗位编辑" variant="ghost">
            <Icon name="x" />
          </IconButton>
        </header>

        {persona && (
          <Tabs
            panelId="persona"
            label="岗位编辑内容"
            tabs={[
              { id: 'profile', label: '资料' },
              { id: 'memory', label: '记忆' },
            ]}
            value={tab}
            onChange={(value) => {
              if (!busy && !generating) setTab(value as 'profile' | 'memory')
            }}
          />
        )}
        {persona && (
          <div
            role="tabpanel"
            id={`persona-panel-${tab === 'profile' ? 'memory' : 'profile'}`}
            aria-labelledby={`persona-tab-${tab === 'profile' ? 'memory' : 'profile'}`}
            hidden
          />
        )}

        {tab === 'memory' && persona ? (
          <PersonaMemory personaId={persona.id} busy={busy} setBusy={setBusy} />
        ) : (
          <fieldset
            id="persona-panel-profile"
            role={persona ? 'tabpanel' : undefined}
            aria-labelledby={persona ? 'persona-tab-profile' : undefined}
            className={styles.fields}
            disabled={busy || generating}
          >
            {/* ✦ AI 一句话自动生成角色人设舱 */}
            <div className={styles.aiBox}>
              <div className={styles.aiLabel}>✦ AI 一句话生成人设</div>
              <div className={styles.aiRow}>
                <Input
                  value={aiPrompt}
                  onChange={(e) => setAiPrompt(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      void generateWithAi()
                    }
                  }}
                  placeholder="例如：毒舌但专业的独立游戏数值策划 / 懂跨境税务的海外财务顾问…"
                  aria-label="AI 角色生成描述"
                />
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={!aiPrompt.trim() || busy || generating}
                  onClick={() => void generateWithAi()}
                >
                  {generating ? '生成中…' : 'AI 生成'}
                </Button>
              </div>
              {aiError && (
                <p className={styles.aiError}>
                  {aiError} {needModelSetup && <Link to="/settings">去配置模型 →</Link>}
                </p>
              )}
            </div>

            <div className={styles.grid}>
              <Field label="称呼" error={error === '请填写称呼和职位。' && !draft.name.trim() ? error : undefined}>
                <Input
                  required
                  autoFocus={!persona}
                  value={draft.name}
                  onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                  name="draftname"
                  autoComplete="off"
                />
              </Field>
              <Field label="职位" error={error === '请填写称呼和职位。' && !draft.title.trim() ? error : undefined}>
                <Input
                  required
                  value={draft.title}
                  onChange={(event) => setDraft({ ...draft, title: event.target.value })}
                  name="drafttitle"
                  autoComplete="off"
                />
              </Field>
            </div>

            <Field label="部门">
              <Select
                value={draft.department}
                onChange={(event) => setDraft({ ...draft, department: event.target.value as Department })}
                name="draftdepartment"
                autoComplete="off"
              >
                {Object.entries(departmentLabels).map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </Select>
            </Field>

            <Field label="职责（一行一条）">
              <Textarea
                rows={4}
                value={draft.responsibilities}
                onChange={(event) => setDraft({ ...draft, responsibilities: event.target.value })}
                name="draftresponsibilities"
                autoComplete="off"
              />
            </Field>

            <Field label="关注点（一行一条）">
              <Textarea
                rows={3}
                value={draft.concerns}
                onChange={(event) => setDraft({ ...draft, concerns: event.target.value })}
                name="draftconcerns"
                autoComplete="off"
              />
            </Field>

            <Field label="风格">
              <Textarea
                rows={2}
                value={draft.style}
                onChange={(event) => setDraft({ ...draft, style: event.target.value })}
                name="draftstyle"
                autoComplete="off"
              />
            </Field>

            <div className={styles.grid}>
              <Field label="决策权">
                <Select
                  value={draft.authority}
                  onChange={(event) => setDraft({ ...draft, authority: event.target.value as Persona['authority'] })}
                  name="draftauthority"
                  autoComplete="off"
                >
                  {Object.entries(authorityLabels).map(([id, label]) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="默认执行者">
                <Select
                  value={draft.defaultExecutor}
                  onChange={(event) => setDraft({ ...draft, defaultExecutor: event.target.value })}
                  name="draftdefaultExecutor"
                  autoComplete="off"
                >
                  <option value="">未指定（可随时清空）</option>
                  {Object.entries(executorLabels).map(([id, label]) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>

            <div className={styles.grid}>
              <Field label="模型覆盖（留空跟随默认）">
                <Input
                  placeholder="跟随默认模型"
                  value={draft.model}
                  onChange={(event) => setDraft({ ...draft, model: event.target.value })}
                  name="draftmodel"
                  autoComplete="off"
                  spellCheck={false}
                />
              </Field>
              <Field label="温度（0–2，留空默认）" error={error.includes('温度') ? error : undefined}>
                <Input
                  type="number"
                  min="0"
                  max="2"
                  step="any"
                  placeholder="使用默认温度"
                  value={draft.temperature}
                  onChange={(event) => setDraft({ ...draft, temperature: event.target.value })}
                  name="drafttemperature"
                  autoComplete="off"
                />
              </Field>
            </div>

            <details className={styles.details}>
              <summary>高级：整体覆盖系统提示词</summary>
              <Field label="系统提示词" hint="留空时将根据公司档案与上述岗位职责、关注点、风格自动组装；清空后保存即可恢复自动组装。">
                <Textarea
                  rows={7}
                  aria-label="整体覆盖系统提示词"
                  value={draft.systemPrompt}
                  onChange={(event) => setDraft({ ...draft, systemPrompt: event.target.value })}
                  name="draftsystemPrompt"
                  autoComplete="off"
                />
              </Field>
            </details>

            {error && <InlineAlert tone="danger">{error}</InlineAlert>}

            <footer className={styles.footer}>
              <div className={styles.footerLeft}>
                {persona && (
                  <Button variant="danger" size="sm" type="button" onClick={() => void remove()}>
                    删除
                  </Button>
                )}
                {persona && onClone && (
                  <Button variant="secondary" size="sm" type="button" onClick={cloneCurrent}>
                    复制为新岗位
                  </Button>
                )}
              </div>
              <Button variant="primary" type="submit">
                {busy ? '正在保存…' : '保存岗位'}
              </Button>
            </footer>
          </fieldset>
        )}
      </form>
    </Panel>
  )
}

function PersonaMemory({ personaId, busy, setBusy }: { personaId: string; busy: boolean; setBusy: (busy: boolean) => void }) {
  const [text, setText] = useState('')
  const [loading, setLoading] = useState(true)
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [reload, setReload] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    const companyId = useCompanyStore.getState().currentId
    setLoading(true)
    setLoaded(false)
    setError('')
    void api<{ text: string }>(`${companyPath()}/personas/${encodeURIComponent(personaId)}/memory`, { signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted || companyId !== useCompanyStore.getState().currentId) return
        setText(result.text)
        setLoaded(true)
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setError(describeError(cause))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [personaId, reload])

  async function saveMemory(clear = false) {
    if (busy || !loaded || (clear && !window.confirm('确定清空这个岗位的全部备忘吗？'))) return
    const companyId = useCompanyStore.getState().currentId
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const path = `${companyPath()}/personas/${encodeURIComponent(personaId)}/memory`
      let savedText = ''
      if (clear) await api(path, { method: 'DELETE' })
      else savedText = (await api<{ text: string }>(path, { method: 'PUT', body: JSON.stringify({ text }) })).text
      if (companyId !== useCompanyStore.getState().currentId) return
      setText(savedText)
      setNotice(clear ? '备忘已清空' : '备忘已保存')
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div id="persona-panel-memory" role="tabpanel" aria-labelledby="persona-tab-memory" className={styles.fields}>
      <p className={styles.hint}>每场会结束后系统会替这个岗位记下 1–3 条心得，开会时按议题挑几条给它看。你可以直接改。</p>
      {loading && <p role="status">正在加载备忘…</p>}
      <Field label="岗位备忘">
        <Textarea
          className={styles.memory}
          rows={14}
          disabled={busy || !loaded}
          value={text}
          onChange={(event) => {
            setText(event.target.value)
            setNotice('')
          }}
          name="text"
          autoComplete="off"
        />
      </Field>
      <p className={styles.hint}>共 {text.split('\n').filter((line) => line.startsWith('- [')).length} 条备忘</p>
      {error && (
        <InlineAlert tone="danger">
          {error}
          {!loaded && (
            <Button variant="secondary" type="button" disabled={loading} onClick={() => setReload((value) => value + 1)}>
              重试
            </Button>
          )}
        </InlineAlert>
      )}
      {notice && <p role="status">{notice}</p>}
      <footer className={styles.footer}>
        <Button variant="danger" type="button" disabled={busy || !loaded} onClick={() => void saveMemory(true)}>
          清空
        </Button>
        <Button variant="primary" type="button" disabled={busy || !loaded} onClick={() => void saveMemory()}>
          {busy ? '正在保存…' : '保存'}
        </Button>
      </footer>
    </div>
  )
}
