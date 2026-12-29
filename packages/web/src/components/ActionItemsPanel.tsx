import { useEffect, useRef, useState } from 'react'
import { describeError } from '../api/errors'
import { getExecutorLabel, type Persona, type Room, type RoomExtract, type Task, type TaskDraft } from '../api/types'
import { useRoundtableStore } from '../stores/roundtable'
import { useSettingsStore, type ExecutorInfo } from '../stores/settings'
import { emptyRoomTasks, useTasksStore } from '../stores/tasks'
import { useSecretsStore } from '../stores/secrets'
import { Markdown } from './Markdown'
import { taskStatusLabels } from './TasksPanel'
import { Button, Checkbox, Field, Input, Textarea, Select, StatusBadge, EmptyState, InlineAlert } from './ui'
import styles from './ActionItemsPanel.module.css'

type Props = { room: Room; onQueued: () => void; onToast(message: unknown, tone?: 'success' | 'error' | 'info'): void }
type ItemEdit = {
  secrets: string[]
  dependsOn: string[]
  selected: boolean
  title: string
  description: string
  ownerPersonaId: string
  executor: TaskDraft['executor']
  policy: 'sandbox' | 'full'
}
const priorityLabels = { high: '高优先级', medium: '中优先级', low: '低优先级' }

export function ActionItemsPanel({ room, onQueued, onToast }: Props) {
  const data = useTasksStore((state) => state.rooms[room.id] ?? emptyRoomTasks)
  const personas = useRoundtableStore((state) => state.personas)
  const executors = useSettingsStore((state) => state.executors)
  const [selectedSessionId, setSelectedSessionId] = useState('')
  const [executorError, setExecutorError] = useState('')
  const active = useRef(true)
  const session = data.sessions.find((item) => item.sessionId === selectedSessionId) ?? data.sessions[0]

  useEffect(() => {
    active.current = true
    let cancelled = false
    void useSettingsStore
      .getState()
      .loadExecutors(false)
      .catch((cause: unknown) => {
        if (!cancelled) setExecutorError(describeError(cause))
      })
    return () => {
      cancelled = true
      active.current = false
    }
  }, [])

  const latestSessionId = data.sessions[0]?.sessionId
  useEffect(() => {
    setSelectedSessionId(latestSessionId ?? '')
  }, [latestSessionId])

  return (
    <div className={styles.panel}>
      <div className={styles.header}>
        <div>
          <strong>讨论行动项</strong>
          <span className={styles.time}>
            {session ? (
              <time dateTime={session.extracted_at}>{new Date(session.extracted_at).toLocaleString('zh-CN')}</time>
            ) : (
              '还没有提取结果'
            )}
          </span>
        </div>
        <Button
          size="sm"
          type="button"
          variant="ghost"
          busy={data.extracting}
          busyLabel="正在提取…"
          disabled={data.loading}
          onClick={() =>
            void useTasksStore
              .getState()
              .requestExtract(room.id, session?.turnId)
              .catch((cause: unknown) => {
                if (!useTasksStore.getState().rooms[room.id]?.extractError) onToast(describeError(cause), 'error')
              })
          }
        >
          重新提取
        </Button>
      </div>
      {data.sessions.length > 1 && (
        <Field label="讨论会话">
          <Select value={session?.sessionId ?? ''} onChange={(event) => setSelectedSessionId(event.target.value)}>
            {data.sessions.map((item, index) => (
              <option key={item.sessionId} value={item.sessionId}>
                {index === 0 ? '最近一次 · ' : ''}
                {new Date(item.extracted_at).toLocaleString('zh-CN')}
              </option>
            ))}
          </Select>
        </Field>
      )}
      {data.extractError && <InlineAlert tone="danger">提取失败：{data.extractError}</InlineAlert>}
      {executorError && <InlineAlert tone="danger">{executorError}</InlineAlert>}
      {data.loading && !session && <p className={styles.empty}>正在加载行动项…</p>}
      {!data.loading && !session && <EmptyState title="还没有行动项" description="结束一轮讨论后，这里会列出决议对应的行动项。" />}
      {session && (
        <>
          <div className={styles.summary}>
            <Markdown text={session.summary} />
          </div>
          <details className={styles.details}>
            <summary>决议 / 分歧 / 待定</summary>
            {(
              [
                ['决议', session.decisions],
                ['分歧', session.disagreements],
                ['待定', session.open_questions],
              ] as const
            ).map(([label, items]) => (
              <div key={label}>
                <h4>{label}</h4>
                {items.length ? (
                  <ul>
                    {items.map((item, index) => (
                      <li key={index}>{item}</li>
                    ))}
                  </ul>
                ) : (
                  <p className={styles.muted}>暂无</p>
                )}
              </div>
            ))}
          </details>
          <SessionItems
            key={session.sessionId}
            room={room}
            session={session}
            tasks={data.tasks}
            personas={personas}
            executors={executors}
            onQueued={() => {
              if (active.current) onQueued()
            }}
            onToast={(message, tone) => {
              if (active.current) onToast(message, tone)
            }}
          />
        </>
      )}
    </div>
  )
}

function SessionItems({
  room,
  session,
  tasks,
  personas,
  executors,
  onQueued,
  onToast,
}: Props & { session: RoomExtract; tasks: Task[]; personas: Persona[]; executors: ExecutorInfo[] }) {
  const { secrets, error: secretsError } = useSecretsStore()
  useEffect(() => {
    void useSecretsStore.getState().load()
  }, [])
  const [edits, setEdits] = useState<Record<string, Partial<ItemEdit>>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submitting = useRef(false)
  const active = useRef(true)
  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [])
  const availableExecutors = executors.filter((executor) => executor.found)
  const executorAvailable = (executor: TaskDraft['executor']) =>
    executor === 'human' || executor === 'builtin' || availableExecutors.some((item) => item.id === executor)
  const nonCodeDepts = new Set(['product', 'growth', 'operations', 'finance_legal', 'management', 'external'])
  const pickDefaultExecutor = (owner?: Persona): TaskDraft['executor'] => {
    if (owner?.defaultExecutor && executorAvailable(owner.defaultExecutor)) return owner.defaultExecutor
    if (!room.workspace || availableExecutors.length === 0) return 'builtin'
    if (owner && nonCodeDepts.has(owner.department)) return 'builtin'
    const fallbackCli = availableExecutors[0]?.id as TaskDraft['executor'] | undefined
    return fallbackCli ?? 'builtin'
  }
  const itemById = new Map(session.action_items.map((a) => [a.id, a]))
  const cards = session.action_items.map((item) => {
    const ownerPersonaId = edits[item.id]?.ownerPersonaId ?? item.ownerPersonaId ?? ''
    const owner = personas.find((persona) => persona.id === ownerPersonaId)
    const edit: ItemEdit = {
      secrets: [],
      dependsOn: item.depends_on ?? [],
      selected: false,
      title: item.title,
      description: `${item.description}\n验收标准：`,
      executor: pickDefaultExecutor(owner),
      policy: 'sandbox',
      ...edits[item.id],
      ownerPersonaId,
    }
    return { item, edit, queued: tasks.find((task) => task.sourceItemId === item.id) }
  })
  const selected = cards.filter(({ edit, queued }) => edit.selected && !queued)
  const workspaceRequired = !room.workspace && selected.some(({ edit }) => edit.executor !== 'human' && edit.executor !== 'builtin')
  const executorMissing = selected.some(({ edit }) => !executorAvailable(edit.executor))
  const titleMissing = selected.some(({ edit }) => !edit.title.trim())

  function change(id: string, patch: Partial<ItemEdit>) {
    setEdits((current) => ({ ...current, [id]: { ...current[id], ...patch } }))
    setError('')
  }

  async function enqueue(itemId?: string) {
    const chosen = itemId ? cards.filter(({ item, queued }) => item.id === itemId && !queued) : selected
    if (
      submitting.current ||
      !chosen.length ||
      chosen.some(
        ({ edit }) =>
          !edit.title.trim() ||
          !executorAvailable(edit.executor) ||
          (!room.workspace && edit.executor !== 'human' && edit.executor !== 'builtin'),
      )
    )
      return
    submitting.current = true
    setBusy(true)
    setError('')
    const items: TaskDraft[] = chosen.map(({ item, edit }) => {
      const marker = /^验收标准[:：][ \t]*/m.exec(edit.description)
      const description = (marker ? edit.description.slice(0, marker.index) : edit.description).trim()
      const acceptance = marker ? edit.description.slice(marker.index + marker[0].length).trim() : ''
      return {
        sessionId: session.sessionId,
        sourceItemId: item.id,
        title: edit.title.trim(),
        description,
        acceptance: acceptance || undefined,
        ownerPersonaId: edit.ownerPersonaId || undefined,
        executor: edit.executor,
        policy: edit.policy,
        secrets: edit.secrets.length ? edit.secrets : undefined,
        dependsOn: edit.dependsOn.length ? edit.dependsOn : undefined,
        targetFiles: item.target_files && item.target_files.length > 0 ? item.target_files : undefined,
      }
    })
    try {
      await useTasksStore.getState().enqueue(room.id, items)
      if (active.current)
        setEdits((current) => Object.fromEntries(Object.entries(current).map(([id, edit]) => [id, { ...edit, selected: false }])))
      onToast(`已加入 ${items.length} 项任务`)
      onQueued()
    } catch (cause) {
      const message = describeError(cause)
      if (active.current) setError(message)
      else onToast(cause, 'error')
    } finally {
      submitting.current = false
      if (active.current) setBusy(false)
    }
  }

  return (
    <>
      {secretsError && (
        <InlineAlert tone="danger">
          密钥列表加载失败：{secretsError}
          <Button size="sm" type="button" onClick={() => void useSecretsStore.getState().load()}>
            重试
          </Button>
        </InlineAlert>
      )}
      <div className={styles.items}>
        {cards.length === 0 && <EmptyState title="这轮没有行动项" description="可以补充具体的执行目标，再重新提取。" />}
        {cards.map(({ item, edit, queued }) => (
          <article key={item.id} className={`${styles.card} ${edit.selected && !queued ? styles.selected : ''}`} aria-label={item.title}>
            <div className={styles.cardHeader}>
              <Checkbox
                label={
                  <>
                    <span className={styles.itemCode}>#{item.id}</span>
                    <StatusBadge tone={item.priority === 'high' ? 'danger' : item.priority === 'medium' ? 'warning' : 'neutral'}>
                      {priorityLabels[item.priority]}
                    </StatusBadge>
                  </>
                }
                aria-label={`选择行动项：${item.title}`}
                checked={edit.selected && !queued}
                disabled={busy || Boolean(queued)}
                onChange={(event) => change(item.id, { selected: event.target.checked })}
              />
              {queued && <span className={styles.queued}>已入队 · {taskStatusLabels[queued.status]}</span>}
            </div>
            {(edit.dependsOn.length > 0 || (item.target_files && item.target_files.length > 0)) && (
              <div className={styles.metaTags}>
                {edit.dependsOn.map((depId) => {
                  const depItem = itemById.get(depId)
                  return (
                    <span
                      key={depId}
                      className={styles.depBadge}
                      title={depItem ? `需等 #${depId}「${depItem.title}」完成后自动接力` : `前置依赖 #${depId}`}
                    >
                      🔗 依赖 #{depId}
                      {depItem ? ` · ${depItem.title.slice(0, 14)}` : ''}
                    </span>
                  )
                })}
                {(item.target_files ?? []).slice(0, 3).map((fp) => (
                  <span key={fp} className={styles.fileBadge} title={`预计涉及文件：${fp}`}>
                    {fp}
                  </span>
                ))}
                {(item.target_files?.length ?? 0) > 3 && <span className={styles.fileBadge}>+{(item.target_files?.length ?? 0) - 3}</span>}
              </div>
            )}
            <details className={styles.itemDetails}>
              <summary>{edit.title}</summary>
              <fieldset className={styles.fields} disabled={busy || Boolean(queued)}>
                <Field label="标题">
                  <Input name="title" value={edit.title} onChange={(event) => change(item.id, { title: event.target.value })} />
                </Field>
                <Field label="描述与验收标准">
                  <Textarea
                    name="description"
                    rows={5}
                    value={edit.description}
                    onChange={(event) => change(item.id, { description: event.target.value })}
                  />
                </Field>
                {item.rationale && <p className={styles.rationale}>为什么：{item.rationale}</p>}
                <Field label="归属岗位">
                  <Select
                    name="owner"
                    value={edit.ownerPersonaId}
                    onChange={(event) => {
                      const ownerPersonaId = event.target.value
                      const nextOwner = personas.find((persona) => persona.id === ownerPersonaId)
                      change(item.id, { ownerPersonaId, executor: pickDefaultExecutor(nextOwner) })
                    }}
                  >
                    <option value="">未指定岗位</option>
                    {edit.ownerPersonaId && !personas.some((persona) => persona.id === edit.ownerPersonaId) && (
                      <option value={edit.ownerPersonaId}>已删除岗位</option>
                    )}
                    {personas.map((persona) => (
                      <option key={persona.id} value={persona.id}>
                        {persona.name} · {persona.title}
                      </option>
                    ))}
                  </Select>
                </Field>
                {session.action_items.length > 1 && (
                  <details className={styles.details}>
                    <summary>
                      前置依赖（{edit.dependsOn.length ? `已选 ${edit.dependsOn.length} 项，前置完成后自动接力` : '无，可并行执行'}）
                    </summary>
                    {session.action_items
                      .filter((other) => other.id !== item.id)
                      .map((other) => (
                        <Checkbox
                          key={other.id}
                          label={`#${other.id} · ${other.title}`}
                          checked={edit.dependsOn.includes(other.id)}
                          onChange={(event) =>
                            change(item.id, {
                              dependsOn: event.target.checked
                                ? [...edit.dependsOn, other.id]
                                : edit.dependsOn.filter((v) => v !== other.id),
                            })
                          }
                        />
                      ))}
                  </details>
                )}
                {secrets.length > 0 && (
                  <details className={styles.details}>
                    <summary>需要的密钥</summary>
                    {secrets.map(({ name }) => (
                      <Checkbox
                        key={name}
                        label={name}
                        checked={edit.secrets.includes(name)}
                        onChange={(event) =>
                          change(item.id, {
                            secrets: event.target.checked ? [...edit.secrets, name] : edit.secrets.filter((value) => value !== name),
                          })
                        }
                      />
                    ))}
                  </details>
                )}
                <fieldset className={styles.policy}>
                  <legend>权限档</legend>
                  {(['sandbox', 'full'] as const).map((policy) => (
                    <label key={policy}>
                      <input
                        type="radio"
                        name={`policy-${session.sessionId}-${item.id}`}
                        value={policy}
                        checked={edit.policy === policy}
                        onChange={() => change(item.id, { policy })}
                      />
                      {policy === 'sandbox' ? 'sandbox · 沙箱' : 'full · 完整权限'}
                    </label>
                  ))}
                </fieldset>
              </fieldset>
            </details>
            <div className={styles.itemActions}>
              <span className={styles.owner}>{personas.find((persona) => persona.id === edit.ownerPersonaId)?.title || '未指定岗位'}</span>
              <Select
                name="executor"
                aria-label={`执行者：${edit.title}`}
                className={styles.executor}
                disabled={busy || Boolean(queued)}
                value={edit.executor}
                onChange={(event) => change(item.id, { executor: event.target.value as TaskDraft['executor'] })}
              >
                <option value="builtin">岗位直出（文档/方案）</option>
                <option value="human">人工待办</option>
                {availableExecutors.map((executor) => (
                  <option key={executor.id} value={executor.id}>
                    {executor.name || getExecutorLabel(executor.id)}
                  </option>
                ))}
                {!executorAvailable(edit.executor) && (
                  <option value={edit.executor} disabled>
                    {getExecutorLabel(edit.executor)}（不可用）
                  </option>
                )}
              </Select>
              {!queued && !executorAvailable(edit.executor) && (
                <p className={styles.muted}>默认执行者不可用，请选择其他执行者或岗位直出。</p>
              )}

              <Button
                size="sm"
                disabled={
                  busy ||
                  Boolean(queued) ||
                  !edit.title.trim() ||
                  !executorAvailable(edit.executor) ||
                  (!room.workspace && edit.executor !== 'human' && edit.executor !== 'builtin')
                }
                onClick={() => void enqueue(item.id)}
              >
                {queued ? '已加入' : '加入任务'}
              </Button>
            </div>
            {!room.workspace && edit.executor !== 'human' && edit.executor !== 'builtin' && !queued && (
              <p className={styles.muted}>绑定工作区后可派发外部编码 CLI；或切换为「岗位直出（文档/方案）」直接产出文档。</p>
            )}
            {room.workspace && !room.workspace.isGit && edit.executor !== 'human' && edit.executor !== 'builtin' && !queued && (
              <p className={styles.muted}>工作区是普通目录，这个任务会直接改里面的文件。</p>
            )}
          </article>
        ))}
      </div>
      <footer className={styles.footer}>
        {(!room.workspace || room.workspace.isGit) && (
          <p className={styles.muted}>
            {room.workspace
              ? '任务会在工作区的独立分支上执行，改动合并前不会碰到主分支。'
              : '未绑定工作区时，可选「岗位直出（文档/方案）」由圆桌岗位直接撰写交付文档。'}
          </p>
        )}
        {workspaceRequired && (
          <InlineAlert tone="danger">选中的编码 CLI 任务需要先在房间设置里绑定工作区（非代码任务可改为「岗位直出」）</InlineAlert>
        )}
        {room.workspace &&
          !room.workspace.isGit &&
          selected.some(({ edit }) => edit.executor !== 'human' && edit.executor !== 'builtin') && (
            <InlineAlert tone="warning">
              工作区是普通目录，任务会直接改里面的文件、没法审阅。建议先把它变成 Git 仓库：空目录在房间设置里点「初始化为 Git
              仓库」，已有项目自己 git init 并提交一次。
            </InlineAlert>
          )}
        {executorMissing && <InlineAlert tone="danger">请为选中的行动项选择可用执行者</InlineAlert>}
        {titleMissing && <InlineAlert tone="danger">请填写选中行动项的标题</InlineAlert>}
        {error && <InlineAlert tone="danger">{error}</InlineAlert>}
        <Button
          size="sm"
          type="button"
          variant="secondary"
          disabled={busy || !selected.length || workspaceRequired || executorMissing || titleMissing}
          onClick={() => void enqueue()}
        >
          {busy ? '正在加入…' : `加入执行队列（${selected.length}）`}
        </Button>
      </footer>
    </>
  )
}
