import { Field, PageHeader, Panel, EmptyState, Tabs, Icon, Button, InlineAlert, Select, StatusBadge, Switch } from '../components/ui'
import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router'
import { api } from '../api/client'
import { companyPath, useCompanyStore } from '../stores/company'
import { usePluginsStore } from '../stores/plugins'
import { describeError } from '../api/errors'
import {
  authorityLabels,
  departmentLabels,
  getExecutorLabel,
  personaColor,
  type Department,
  type Persona,
  type TeamTemplate,
} from '../api/types'
import { PersonaEditor, type PersonaSeed } from '../components/PersonaEditor'
import { TemplateEditor, type TemplateSeed } from '../components/TemplateEditor'
import { useShell } from '../components/shell/ShellContext'
import { useRoundtableStore } from '../stores/roundtable'
import { useCompanySettingsStore } from '../stores/companySettings'
import styles from './TeamPage.module.css'

export function TeamPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const { catalog, error: catalogError, load: loadCatalog } = usePluginsStore()
  const [pack, setPack] = useState('')
  const [importMessage, setImportMessage] = useState('')
  const [importError, setImportError] = useState('')
  useEffect(() => {
    void loadCatalog()
  }, [loadCatalog])
  const settings = useCompanySettingsStore((state) => state.settings)
  const settingsLoading = useCompanySettingsStore((state) => state.loading)
  const loadSettings = useCompanySettingsStore((state) => state.load)
  const updateSettings = useCompanySettingsStore((state) => state.update)
  const personas = useRoundtableStore((state) => state.personas)
  const templates = useRoundtableStore((state) => state.templates)
  const loadPersonas = useRoundtableStore((state) => state.loadPersonas)
  const loadTemplates = useRoundtableStore((state) => state.loadTemplates)
  const upsertPersona = useRoundtableStore((state) => state.upsertPersona)
  const removePersona = useRoundtableStore((state) => state.removePersona)
  const upsertTemplate = useRoundtableStore((state) => state.upsertTemplate)
  const removeTemplate = useRoundtableStore((state) => state.removeTemplate)
  const [tab, setTab] = useState<'personas' | 'templates'>(() => (searchParams.get('tab') === 'templates' ? 'templates' : 'personas'))
  const [selected, setSelected] = useState<string | null>(() => (searchParams.get('new') === '1' ? 'new' : null))
  const [personaSeed, setPersonaSeed] = useState<PersonaSeed | undefined>()
  const [templateSeed, setTemplateSeed] = useState<TemplateSeed | undefined>()
  const [cloneTick, setCloneTick] = useState(0)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [loadError, setLoadError] = useState('')
  const { onToast: setToast } = useShell()
  const [reload, setReload] = useState(0)

  useEffect(() => {
    const queryTab = searchParams.get('tab')
    const queryNew = searchParams.get('new')
    if (queryTab === 'templates' || queryTab === 'personas') setTab(queryTab)
    if (queryNew === '1') {
      setPersonaSeed(undefined)
      setTemplateSeed(undefined)
      setSelected('new')
    }
    if (queryTab || queryNew) {
      setSearchParams(new URLSearchParams(), { replace: true })
    }
  }, [searchParams, setSearchParams])

  useEffect(() => {
    let active = true
    setLoading(true)
    setLoadError('')
    void Promise.allSettled([loadPersonas(), loadTemplates(), loadSettings()]).then((results) => {
      if (!active) return
      const errors = results.filter((result) => result.status === 'rejected').map((result) => describeError(result.reason))
      setLoadError([...new Set(errors)].join('；'))
      setLoading(false)
    })
    return () => {
      active = false
    }
  }, [loadPersonas, loadTemplates, loadSettings, reload])

  const persona = personas.find((item) => item.id === selected)
  const template = templates.find((item) => item.id === selected)

  async function importPack() {
    const preset = catalog?.personaPacks.find((item) => JSON.stringify([item.source, item.id]) === pack)
    if (!preset || busy) return
    const companyId = useCompanyStore.getState().currentId
    setBusy(true)
    setImportMessage('')
    setImportError('')
    try {
      const result = await api<{ imported: { personas: number; templates: number }; skipped: string[] }>(
        `${companyPath()}/personas/import`,
        { method: 'POST', body: JSON.stringify({ source: preset.source, packId: preset.id }) },
      )
      if (companyId !== useCompanyStore.getState().currentId) return
      setImportMessage(`导入 ${result.imported.personas} 个岗位、${result.imported.templates} 个模板，跳过 ${result.skipped.length} 个`)
      await Promise.all([loadPersonas(), loadTemplates()])
    } catch (cause) {
      setImportError(describeError(cause))
    } finally {
      setBusy(false)
    }
  }

  function switchTab(next: 'personas' | 'templates') {
    setTab(next)
    setSelected(null)
    setPersonaSeed(undefined)
    setTemplateSeed(undefined)
  }

  function startCreate() {
    setPersonaSeed(undefined)
    setTemplateSeed(undefined)
    setSelected('new')
  }

  function savedPersona(saved: Persona) {
    upsertPersona(saved)
    setPersonaSeed(undefined)
    setSelected(saved.id)
    setToast('岗位已保存')
  }

  function savedTemplate(saved: TeamTemplate) {
    upsertTemplate(saved)
    setTemplateSeed(undefined)
    setSelected(saved.id)
    setToast('团队模板已保存')
  }

  const nameOf = (id?: string) => (id ? (personas.find((item) => item.id === id)?.name ?? '已删除岗位') : '未指定')

  return (
    <section className={styles.page}>
      <PageHeader
        title="团队与阵容模板"
        description="自由定义公司里的 AI 岗位角色（支持 AI 一句话生成人设），并保存常用的圆桌阵容模板。"
        actions={
          <Button
            variant={selected === 'new' ? 'secondary' : 'primary'}
            icon={<Icon name="plus" />}
            disabled={loading || busy || !!loadError}
            onClick={startCreate}
          >
            {tab === 'personas' ? '新增岗位' : '新增模板'}
          </Button>
        }
      />
      <div className={styles.toolbar}>
        <span className="tabular">
          {personas.length} 个岗位 · {templates.length} 个模板
        </span>
        <Switch
          checked={settings?.memory.personaNotes ?? false}
          disabled={!settings || settingsLoading}
          onChange={(event) => {
            void updateSettings({ memory: { personaNotes: event.target.checked } }).catch((cause: unknown) => setToast(cause))
          }}
          label="会后自动提炼岗位备忘"
        />
      </div>
      <Tabs
        className={styles.tabs}
        panelId="team"
        label="团队分类"
        tabs={[
          { id: 'personas', label: '岗位角色' },
          { id: 'templates', label: '团队模板' },
        ]}
        value={tab}
        onChange={(value) => {
          if (!busy) switchTab(value as 'personas' | 'templates')
        }}
      />
      {tab === 'personas' && (
        <div className={styles.importBar}>
          <Field label="岗位包">
            <Select
              aria-label="从预置导入岗位包"
              value={pack}
              disabled={busy}
              onChange={(event) => setPack(event.target.value)}
              name="pack"
              autoComplete="off"
            >
              <option value="">请选择预置或插件岗位包</option>
              {catalog?.personaPacks.map((item) => (
                <option key={JSON.stringify([item.source, item.id])} value={JSON.stringify([item.source, item.id])}>
                  {item.name}（{item.source === 'builtin' ? '内置' : item.source} · {item.personas} 岗位 / {item.templates} 模板）
                </option>
              ))}
            </Select>
          </Field>
          <Button
            variant="secondary"
            type="button"
            disabled={busy || loading || !catalog?.personaPacks.some((item) => JSON.stringify([item.source, item.id]) === pack)}
            onClick={() => void importPack()}
          >
            从预置导入岗位包
          </Button>
        </div>
      )}
      {catalogError && (
        <InlineAlert tone="danger">
          {catalogError}
          <Button variant="secondary" type="button" onClick={() => void loadCatalog()}>
            重试预置目录
          </Button>
        </InlineAlert>
      )}
      {importMessage && <p role="status">{importMessage}</p>}
      {importError && <InlineAlert tone="danger">{importError}</InlineAlert>}
      {loadError && (
        <InlineAlert tone="danger">
          <p>{loadError}</p>
          <Button variant="secondary" type="button" disabled={loading} onClick={() => setReload((value) => value + 1)}>
            重新加载
          </Button>
        </InlineAlert>
      )}
      {loading && (
        <p className={styles.muted} role="status">
          正在加载团队…
        </p>
      )}
      <div
        id={`team-panel-${tab === 'personas' ? 'templates' : 'personas'}`}
        role="tabpanel"
        aria-labelledby={`team-tab-${tab === 'personas' ? 'templates' : 'personas'}`}
        hidden
      />
      <div className={styles.content} id={`team-panel-${tab}`} role="tabpanel" aria-labelledby={`team-tab-${tab}`} tabIndex={0}>
        <div className={styles.list}>
          {tab === 'personas' ? (
            <>
              {(Object.keys(departmentLabels) as Department[]).map((department) => {
                const group = personas.filter((item) => item.department === department)
                if (!group.length) return null
                return (
                  <section className={styles.department} key={department}>
                    <h2>
                      {departmentLabels[department]}
                      <span className="tabular">{group.length}</span>
                    </h2>
                    <div className={styles.cards}>
                      {group.map((item) => (
                        <Panel className={styles.personPanel} key={item.id}>
                          <Button
                            variant="ghost"
                            type="button"
                            disabled={busy}
                            className={`${styles.card} ${selected === item.id ? styles.selected : ''}`}
                            onClick={() => {
                              setPersonaSeed(undefined)
                              setSelected(item.id)
                            }}
                            aria-pressed={selected === item.id}
                          >
                            <div className={styles.cardTop}>
                              <span className={styles.avatar} style={{ backgroundColor: personaColor(item.id) }} aria-hidden="true">
                                {item.name.slice(0, 1)}
                              </span>
                              <div>
                                <strong>{item.name}</strong>
                                <p>{item.title}</p>
                              </div>
                            </div>
                            <div className={styles.cardBottom}>
                              <StatusBadge tone="info">{authorityLabels[item.authority]}</StatusBadge>
                              <StatusBadge>{item.defaultExecutor ? getExecutorLabel(item.defaultExecutor) : '未指定执行者'}</StatusBadge>
                            </div>
                          </Button>
                        </Panel>
                      ))}
                    </div>
                  </section>
                )
              })}
              {!loading && !personas.length && (
                <EmptyState title="还没有岗位" description="点击右上角「新增岗位」（支持 AI 一句话生成），或导入岗位包。" />
              )}
            </>
          ) : (
            <div className={styles.templateCards}>
              {templates.map((item) => (
                <Panel className={styles.personPanel} key={item.id}>
                  <Button
                    variant="ghost"
                    type="button"
                    disabled={busy}
                    className={`${styles.card} ${selected === item.id ? styles.selected : ''}`}
                    onClick={() => {
                      setTemplateSeed(undefined)
                      setSelected(item.id)
                    }}
                    aria-pressed={selected === item.id}
                  >
                    <div className={styles.templateTitle}>
                      <strong>{item.name}</strong>
                      <StatusBadge tone={item.builtin ? 'neutral' : 'info'}>{item.builtin ? '预置' : '自定义'}</StatusBadge>
                    </div>
                    <p className={styles.description}>{item.description || '暂无描述'}</p>
                    <div className={styles.avatars}>
                      {item.personaIds.map((id) => (
                        <span key={id} className={styles.smallAvatar} style={{ backgroundColor: personaColor(id) }} title={nameOf(id)}>
                          {nameOf(id).slice(0, 1)}
                        </span>
                      ))}
                    </div>
                    <p className={styles.templateMeta}>
                      主持：{nameOf(item.moderatorPersonaId)} · 拍板：{nameOf(item.deciderPersonaId)}
                    </p>
                    <span className={styles.mode}>
                      {item.mode === 'round_robin' ? `固定轮转 · ${item.budget.rounds} 轮` : `主持人调度 · 最多 ${item.budget.maxSteps} 步`}
                    </span>
                  </Button>
                </Panel>
              ))}
              {!loading && !templates.length && <EmptyState title="还没有团队模板" description="新增模板，保存一组常用阵容。" />}
            </div>
          )}
        </div>
        <aside className={styles.editor} aria-label={tab === 'personas' ? '岗位编辑' : '模板编辑'}>
          {selected ? (
            tab === 'personas' ? (
              <PersonaEditor
                key={persona ? `${persona.id}-${persona.updatedAt}` : `new-persona-${cloneTick}`}
                persona={persona}
                seed={!persona ? personaSeed : undefined}
                busy={busy}
                setBusy={setBusy}
                onSaved={savedPersona}
                onClone={(seed) => {
                  setPersonaSeed(seed)
                  setCloneTick((v) => v + 1)
                  setSelected('new')
                  setToast('已复制岗位草稿，改名后点击保存即可')
                }}
                onDeleted={(id) => {
                  removePersona(id)
                  setSelected(null)
                  setToast('岗位已删除')
                }}
                onClose={() => {
                  setPersonaSeed(undefined)
                  setSelected(null)
                }}
              />
            ) : (
              <TemplateEditor
                key={template ? `${template.id}-${template.updatedAt}` : `new-template-${cloneTick}`}
                template={template}
                seed={!template ? templateSeed : undefined}
                personas={personas}
                busy={busy}
                setBusy={setBusy}
                onSaved={savedTemplate}
                onClone={(seed) => {
                  setTemplateSeed(seed)
                  setCloneTick((v) => v + 1)
                  setSelected('new')
                  setToast('已复制模板草稿，修改后点击保存即可')
                }}
                onDeleted={(id) => {
                  removeTemplate(id)
                  setSelected(null)
                  setToast('团队模板已删除')
                }}
                onClose={() => {
                  setTemplateSeed(undefined)
                  setSelected(null)
                }}
              />
            )
          ) : (
            <Panel>
              <EmptyState
                title={tab === 'personas' ? '选择或新增角色' : '选择或新增模板'}
                description={
                  tab === 'personas'
                    ? '点击左侧任意岗位编辑人设与记忆，或点击右上角「新增岗位」用 AI 一句话生成新角色。'
                    : '点击左侧任意模板调整参会阵容，或新增属于你的专属圆桌模板。'
                }
              />
            </Panel>
          )}
        </aside>
      </div>
    </section>
  )
}
