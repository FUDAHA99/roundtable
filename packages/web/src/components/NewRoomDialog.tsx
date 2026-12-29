import { companyPath, useCompanyStore } from '../stores/company'
import { useRef, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router'
import { api } from '../api/client'
import { describeError } from '../api/errors'
import { defaultBudget, type Room, type TeamTemplate } from '../api/types'
import { useRoundtableStore } from '../stores/roundtable'
import { DirectoryPickerButton } from './DirectoryPickerButton'
import { type RosterDraft } from './RosterFields'
import { Button, Dialog, Field, Input, Textarea, Select, Checkbox, InlineAlert } from './ui'
import styles from './NewRoomDialog.module.css'

export function NewRoomDialog({
  initialTemplateId,
  onClose,
  onCreated,
}: {
  initialTemplateId?: string
  onClose: () => void
  onCreated: (room: Room) => void
}) {
  const navigate = useNavigate()
  const titleRef = useRef<HTMLInputElement>(null)
  const personas = useRoundtableStore((state) => state.personas)
  const templates = useRoundtableStore((state) => state.templates)
  const [title, setTitle] = useState('')
  const [topic, setTopic] = useState('')
  const [templateId, setTemplateId] = useState(() => initialTemplateId ?? '')
  const [rosterOpen, setRosterOpen] = useState(false)
  const [roster, setRoster] = useState<RosterDraft>(() => {
    const tpl = initialTemplateId ? templates.find((item) => item.id === initialTemplateId) : undefined
    if (!tpl) return { personaIds: [], mode: 'moderator', budget: { ...defaultBudget } }
    const personaIds = tpl.personaIds.filter((pid) => personas.some((p) => p.id === pid))
    return {
      personaIds,
      mode: tpl.mode,
      budget: { ...tpl.budget },
      moderatorPersonaId: personaIds.includes(tpl.moderatorPersonaId ?? '') ? tpl.moderatorPersonaId : undefined,
      deciderPersonaId: personaIds.includes(tpl.deciderPersonaId ?? '') ? tpl.deciderPersonaId : undefined,
    }
  })
  const [newTplName, setNewTplName] = useState('')
  const [savingTpl, setSavingTpl] = useState(false)
  const [tplNotice, setTplNotice] = useState('')
  const [path, setPath] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [created, setCreated] = useState<Room | null>(null)

  function selectTemplate(id: string) {
    setTemplateId(id)
    setTplNotice('')
    const template = templates.find((item) => item.id === id)
    if (!template) return
    const personaIds = template.personaIds.filter((personaId) => personas.some((persona) => persona.id === personaId))
    setRoster({
      personaIds,
      mode: template.mode,
      budget: { ...template.budget },
      moderatorPersonaId: personaIds.includes(template.moderatorPersonaId ?? '') ? template.moderatorPersonaId : undefined,
      deciderPersonaId: personaIds.includes(template.deciderPersonaId ?? '') ? template.deciderPersonaId : undefined,
    })
  }

  function goManageTeam(target: string) {
    if (busy || savingTpl) return
    onClose()
    void navigate(target)
  }

  async function saveAsTemplate() {
    const name = newTplName.trim()
    if (!name || !roster.personaIds.length || savingTpl || busy) return
    setSavingTpl(true)
    setError('')
    setTplNotice('')
    const companyId = useCompanyStore.getState().currentId
    try {
      const saved = await api<TeamTemplate>(`${companyPath()}/templates`, {
        method: 'POST',
        body: JSON.stringify({
          name,
          description: topic.trim() ? `源自议题：${topic.trim().slice(0, 60)}` : '',
          ...roster,
        }),
      })
      if (companyId !== useCompanyStore.getState().currentId) return
      useRoundtableStore.getState().upsertTemplate(saved)
      setTemplateId(saved.id)
      setNewTplName('')
      setTplNotice(`✓ 已保存为团队模板「${saved.name}」`)
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      setSavingTpl(false)
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    const companyId = useCompanyStore.getState().currentId
    let room = created
    try {
      if (!room) {
        if (!title.trim()) throw new Error('请填写房间标题')
        if (!roster.personaIds.length) {
          setRosterOpen(true)
          throw new Error('请至少选择一个岗位')
        }
        room = await api<Room>(`${companyPath()}/rooms`, {
          method: 'POST',
          body: JSON.stringify({ title: title.trim(), topic, ...roster }),
        })
        if (companyId !== useCompanyStore.getState().currentId) return
        setCreated(room)
        useRoundtableStore.getState().upsertRoom(room)
      }
      if (path.trim()) {
        const result = await api<{ workspace: Room['workspace'] }>(`${companyPath()}/rooms/${room.id}/workspace`, {
          method: 'POST',
          body: JSON.stringify({ path: path.trim() }),
        })
        if (companyId !== useCompanyStore.getState().currentId) return
        room = { ...room, workspace: result.workspace, updatedAt: new Date().toISOString() }
        useRoundtableStore.getState().upsertRoom(room)
      }
      onCreated(room)
    } catch (cause) {
      setError(`${room ? '房间已创建，工作区绑定失败；请修改路径重试或留空进入。' : ''}${describeError(cause)}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open
      title="新建房间"
      initialFocusRef={titleRef}
      onClose={() => {
        if (!busy) onClose()
      }}
    >
      <form className={styles.dialogForm} onSubmit={(event) => void submit(event)}>
        <div className={styles.formBody}>
          <fieldset className={styles.fields} disabled={busy || !!created}>
            <Field label="标题" required>
              <Input
                ref={titleRef}
                name="title"
                required
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                placeholder="这次会议叫什么？"
              />
            </Field>
            <Field label="议题">
              <Textarea
                name="topic"
                rows={3}
                value={topic}
                onChange={(event) => setTopic(event.target.value)}
                placeholder="希望大家讨论、决定什么？"
              />
            </Field>
            <Field
              label={
                <span className={styles.labelRow}>
                  <span>团队模板</span>
                  <button type="button" className={styles.inlineLink} onClick={() => goManageTeam('/team?tab=templates')}>
                    管理角色与模板 →
                  </button>
                </span>
              }
            >
              <Select value={templateId} onChange={(event) => selectTemplate(event.target.value)}>
                <option value="">自行选择阵容</option>
                {templates.map((template) => (
                  <option key={template.id} value={template.id}>
                    {template.name}
                    {template.builtin ? '' : '（自定义）'}
                  </option>
                ))}
              </Select>
            </Field>

            <details className={styles.rosterSection} open={rosterOpen} onToggle={(event) => setRosterOpen(event.currentTarget.open)}>
              <summary>参与岗位 · {roster.personaIds.length} 位 · 自定义调整阵容</summary>
              <fieldset className={styles.roster}>
                <legend>
                  选择岗位{' '}
                  <button type="button" className={styles.inlineLink} onClick={() => goManageTeam('/team?tab=personas&new=1')}>
                    + 新增自定义角色
                  </button>
                </legend>
                {personas.map((persona) => (
                  <Checkbox
                    key={persona.id}
                    label={`${persona.name} · ${persona.title}`}
                    checked={roster.personaIds.includes(persona.id)}
                    onChange={(event) => {
                      setTplNotice('')
                      const personaIds = event.target.checked
                        ? [...roster.personaIds, persona.id]
                        : roster.personaIds.filter((id) => id !== persona.id)
                      setRoster({
                        ...roster,
                        personaIds,
                        moderatorPersonaId: personaIds.includes(roster.moderatorPersonaId ?? '') ? roster.moderatorPersonaId : undefined,
                        deciderPersonaId: personaIds.includes(roster.deciderPersonaId ?? '') ? roster.deciderPersonaId : undefined,
                      })
                    }}
                  />
                ))}
                {!personas.length && <p>还没有岗位，请先在团队页新增岗位。</p>}
                {roster.personaIds.length > 0 && (
                  <ol className={styles.order} aria-label="阵容顺序">
                    {roster.personaIds.map((id, index) => (
                      <li key={id}>
                        <span>{personas.find((persona) => persona.id === id)?.name ?? '已删除岗位'}</span>
                        {([-1, 1] as const).map((direction) => (
                          <Button
                            key={direction}
                            size="sm"
                            variant="ghost"
                            type="button"
                            disabled={index + direction < 0 || index + direction >= roster.personaIds.length}
                            aria-label={`${direction < 0 ? '上移' : '下移'}${personas.find((persona) => persona.id === id)?.name ?? '岗位'}`}
                            onClick={() => {
                              const personaIds = [...roster.personaIds]
                              ;[personaIds[index], personaIds[index + direction]] = [personaIds[index + direction], personaIds[index]]
                              setRoster({ ...roster, personaIds })
                            }}
                          >
                            {direction < 0 ? '上移' : '下移'}
                          </Button>
                        ))}
                      </li>
                    ))}
                  </ol>
                )}
              </fieldset>
              <div className={styles.grid}>
                {(['moderatorPersonaId', 'deciderPersonaId'] as const).map((key) => (
                  <Field key={key} label={key === 'moderatorPersonaId' ? '主持人' : '拍板人'}>
                    <Select
                      value={roster[key] ?? ''}
                      onChange={(event) => setRoster({ ...roster, [key]: event.target.value || undefined })}
                    >
                      <option value="">未指定</option>
                      {personas
                        .filter((persona) => roster.personaIds.includes(persona.id))
                        .map((persona) => (
                          <option key={persona.id} value={persona.id}>
                            {persona.name} · {persona.title}
                          </option>
                        ))}
                    </Select>
                  </Field>
                ))}
              </div>

              {roster.personaIds.length > 0 && (
                <div className={styles.saveTplBar}>
                  <Input
                    value={newTplName}
                    onChange={(e) => {
                      setNewTplName(e.target.value)
                      setTplNotice('')
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        void saveAsTemplate()
                      }
                    }}
                    placeholder="把当前这套阵容另存为新团队模板（输入模板名称）…"
                    aria-label="另存为团队模板名称"
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={!newTplName.trim() || savingTpl || busy}
                    onClick={() => void saveAsTemplate()}
                  >
                    {savingTpl ? '保存中…' : '另存为模板'}
                  </Button>
                </div>
              )}
              {tplNotice && (
                <p className={styles.tplNotice} role="status">
                  {tplNotice}
                </p>
              )}
            </details>

            <Field label="讨论模式">
              <Select value={roster.mode} onChange={(event) => setRoster({ ...roster, mode: event.target.value as RosterDraft['mode'] })}>
                <option value="moderator">主持人调度</option>
                <option value="round_robin">固定轮转</option>
              </Select>
            </Field>
            <details className={styles.budget}>
              <summary>预算 · {roster.mode === 'moderator' ? `最多 ${roster.budget.maxSteps} 步` : `${roster.budget.rounds} 轮`}</summary>
              <div className={styles.grid}>
                {(
                  [
                    { key: 'maxSteps', label: '最多步数', min: 1, max: 500 },
                    { key: 'maxStepsPerPersona', label: '每岗最多发言次数', min: 1, max: 100 },
                    { key: 'rounds', label: '轮数', min: 1, max: 20 },
                    { key: 'maxTokens', label: '词元上限（可空）', min: 1000 },
                    { key: 'contextChars', label: '历史上下文字数', min: 2000, max: 400000 },
                  ] as const
                ).map((field) => (
                  <Field key={field.key} label={field.label}>
                    <Input
                      type="number"
                      step="1"
                      min={field.min}
                      max={'max' in field ? field.max : undefined}
                      required={field.key !== 'maxTokens'}
                      value={Number.isNaN(roster.budget[field.key]) ? '' : (roster.budget[field.key] ?? '')}
                      onChange={(event) =>
                        setRoster({
                          ...roster,
                          budget: {
                            ...roster.budget,
                            [field.key]: field.key === 'maxTokens' && !event.target.value ? undefined : event.target.valueAsNumber,
                          },
                        })
                      }
                    />
                  </Field>
                ))}
              </div>
            </details>
          </fieldset>
          <Field label="工作区路径（可空）">
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <Input
                name="workspace"
                pathLike
                spellCheck={false}
                value={path}
                disabled={busy}
                onChange={(event) => setPath(event.target.value)}
                placeholder="填写本机目录的完整路径"
              />
              <DirectoryPickerButton currentPath={path} disabled={busy} onPick={(picked) => setPath(picked)} />
            </div>
          </Field>
          {error && <InlineAlert tone="danger">{error}</InlineAlert>}
        </div>
        <footer className={styles.actions}>
          <Button type="button" disabled={busy} onClick={onClose}>
            {created ? '关闭' : '取消'}
          </Button>
          <Button variant="primary" disabled={busy} type="submit">
            {busy ? '正在创建…' : created ? '进入房间' : '创建并进入'}
          </Button>
        </footer>
      </form>
    </Dialog>
  )
}
