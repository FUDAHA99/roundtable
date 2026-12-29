import { Panel, IconButton, Icon, Button, Field, InlineAlert, Input, Textarea } from './ui'
import { companyPath, useCompanyStore } from '../stores/company'
import { useState, type FormEvent } from 'react'
import { api } from '../api/client'
import { describeError } from '../api/errors'
import { defaultBudget, type Persona, type TeamTemplate } from '../api/types'
import { RosterFields, type RosterDraft } from './RosterFields'
import styles from './TemplateEditor.module.css'

export type TemplateSeed = Omit<TeamTemplate, 'id' | 'createdAt' | 'updatedAt' | 'builtin'>

export function TemplateEditor({
  template,
  seed,
  personas,
  busy,
  setBusy,
  onSaved,
  onClone,
  onDeleted,
  onClose,
}: {
  template?: TeamTemplate
  seed?: TemplateSeed
  personas: Persona[]
  busy: boolean
  setBusy: (busy: boolean) => void
  onSaved: (template: TeamTemplate) => void
  onClone?: (seed: TemplateSeed) => void
  onDeleted: (id: string) => void
  onClose: () => void
}) {
  const source = template ?? seed
  const [name, setName] = useState(source?.name ?? '')
  const [description, setDescription] = useState(source?.description ?? '')
  const [roster, setRoster] = useState<RosterDraft>({
    personaIds: source?.personaIds ?? [],
    moderatorPersonaId: source?.moderatorPersonaId,
    deciderPersonaId: source?.deciderPersonaId,
    mode: source?.mode ?? 'moderator',
    budget: { ...(source?.budget ?? defaultBudget) },
  })
  const [error, setError] = useState('')

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setError('')
    if (!name.trim()) {
      setError('请填写模板名称。')
      return
    }
    if (!roster.personaIds.length) {
      setError('阵容至少选择一个岗位。')
      return
    }
    if (roster.personaIds.some((id) => !personas.some((persona) => persona.id === id))) {
      setError('请先移除阵容中已删除的岗位。')
      return
    }
    const isEdit = Boolean(template)
    const payload = {
      name: name.trim(),
      description,
      personaIds: roster.personaIds,
      mode: roster.mode,
      budget: roster.budget,
      moderatorPersonaId: roster.moderatorPersonaId ?? (isEdit ? null : undefined),
      deciderPersonaId: roster.deciderPersonaId ?? (isEdit ? null : undefined),
    }
    setBusy(true)
    const companyId = useCompanyStore.getState().currentId
    try {
      const saved = await api<TeamTemplate>(
        template ? `${companyPath()}/templates/${encodeURIComponent(template.id)}` : `${companyPath()}/templates`,
        {
          method: template ? 'PUT' : 'POST',
          body: JSON.stringify(payload),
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
    if (!template || !onClone || busy) return
    onClone({
      name: `${name.trim() || template.name}（副本）`,
      description,
      personaIds: roster.personaIds.filter((id) => personas.some((p) => p.id === id)),
      moderatorPersonaId: roster.moderatorPersonaId,
      deciderPersonaId: roster.deciderPersonaId,
      mode: roster.mode,
      budget: { ...roster.budget },
    })
  }

  async function remove() {
    if (!template || busy || !window.confirm(`确定删除团队模板“${template.name}”吗？已有房间不受影响。`)) return
    setError('')
    setBusy(true)
    const companyId = useCompanyStore.getState().currentId
    try {
      await api(`${companyPath()}/templates/${encodeURIComponent(template.id)}`, { method: 'DELETE' })
      if (companyId === useCompanyStore.getState().currentId) onDeleted(template.id)
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Panel className={styles.editor}>
      <form onSubmit={(event) => void save(event)}>
        <header className={styles.header}>
          <h2>{template ? '编辑团队模板' : seed ? '复制新建模板' : '新增团队模板'}</h2>
          <IconButton type="button" disabled={busy} onClick={onClose} label="关闭模板编辑" variant="ghost">
            <Icon name="x" />
          </IconButton>
        </header>
        <fieldset className={styles.fields} disabled={busy}>
          <Field label="名称">
            <Input autoFocus required value={name} onChange={(event) => setName(event.target.value)} name="name" autoComplete="off" />
          </Field>
          <Field label="描述">
            <Textarea
              rows={3}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              name="description"
              autoComplete="off"
            />
          </Field>
          <RosterFields value={roster} onChange={setRoster} personas={personas} />
          {error && <InlineAlert tone="danger">{error}</InlineAlert>}
          <footer className={styles.footer}>
            <div className={styles.footerLeft}>
              {template && (
                <Button variant="danger" size="sm" type="button" onClick={() => void remove()}>
                  删除
                </Button>
              )}
              {template && onClone && (
                <Button variant="secondary" size="sm" type="button" onClick={cloneCurrent}>
                  复制为新模板
                </Button>
              )}
            </div>
            <Button variant="primary" type="submit">
              {busy ? '正在保存…' : '保存模板'}
            </Button>
          </footer>
        </fieldset>
      </form>
    </Panel>
  )
}
