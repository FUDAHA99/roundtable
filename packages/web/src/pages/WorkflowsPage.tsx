import {
  PageHeader,
  Panel,
  Dialog,
  EmptyState,
  Icon,
  Button,
  Checkbox,
  Field,
  InlineAlert,
  Input,
  Select,
  StatusBadge,
  Switch,
  Textarea,
} from '../components/ui'
import { Fragment, useEffect, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { api } from '../api/client'
import { describeError } from '../api/errors'
import type { PresetCatalog, WebhookFilter, Workflow, WorkflowPhase, WorkflowRunStatus, WorkflowSteps, WorkflowTrigger } from '../api/types'
import { useShell } from '../components/shell/ShellContext'
import { companyPath, useCompanyStore } from '../stores/company'
import { useRoundtableStore } from '../stores/roundtable'
import { useSecretsStore } from '../stores/secrets'
import { useWorkflowsStore, type WorkflowInput } from '../stores/workflows'
import styles from './WorkflowsPage.module.css'

const statuses: Record<WorkflowRunStatus, string> = {
  running: '进行中',
  waiting_approval: '等你确认',
  waiting_input: '等你回答',
  done: '已完成',
  failed: '失败',
  cancelled: '已取消',
}
const runTone = (status: WorkflowRunStatus) =>
  status === 'failed'
    ? 'danger'
    : status === 'done'
      ? 'success'
      : status === 'waiting_approval' || status === 'waiting_input'
        ? 'warning'
        : status === 'running'
          ? 'info'
          : 'neutral'
const phases: Record<WorkflowPhase, string> = {
  meeting: '会议',
  extract: '提取',
  enqueue: '派发',
  tasks: '等任务',
  review: '审阅',
  digest: '摘要',
  done: '完成',
}
const active = (status: WorkflowRunStatus) => ['running', 'waiting_approval', 'waiting_input'].includes(status)
const time = (value: string) => new Date(value).toLocaleString('zh-CN')
type CronPreview = { valid: boolean; next?: string; description: string }
const previewCron = (cron: string, timezone: string) =>
  api<CronPreview>(`${companyPath()}/workflows/cron?expr=${encodeURIComponent(cron)}&tz=${encodeURIComponent(timezone)}`)

const webhookFilterLabels: Record<WebhookFilter, string> = {
  any: '任意 JSON / 文本告警',
  github_issue_opened: 'GitHub 新建 Issue',
}

function webhookUrlOf(token: string): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:8787'
  return `${origin}/api/webhooks/${token}`
}

function webhookCurlOf(token: string, filter: WebhookFilter): string {
  const url = webhookUrlOf(token)
  if (filter === 'github_issue_opened') {
    return `curl -X POST "${url}" -H "Content-Type: application/json" -H "X-GitHub-Event: issues" -d '{"action":"opened","issue":{"number":1,"title":"用户反馈登录超时","body":"移动端偶发超时"}}'`
  }
  return `curl -X POST "${url}" -H "Content-Type: application/json" -d '{"input":"收到线上告警：支付回调延迟升高，请评估原因与止损方案"}'`
}

function TriggerDescription({ trigger }: { trigger: WorkflowTrigger }) {
  const companyId = useCompanyStore((state) => state.currentId)
  const cron = trigger.kind === 'schedule' ? trigger.cron : ''
  const timezone = trigger.kind === 'schedule' ? trigger.timezone : ''
  const [preview, setPreview] = useState<CronPreview>()
  useEffect(() => {
    let cancelled = false
    setPreview(undefined)
    if (cron)
      void previewCron(cron, timezone)
        .then((result) => {
          if (!cancelled) setPreview(result)
        })
        .catch((cause) => {
          if (!cancelled) setPreview({ valid: false, description: describeError(cause) })
        })
    return () => {
      cancelled = true
    }
  }, [cron, timezone, companyId])
  if (trigger.kind === 'manual') return <span className={styles.muted}>手动</span>
  if (trigger.kind === 'webhook') return <span className={styles.muted}>Webhook · {webhookFilterLabels[trigger.filter]}</span>
  return <span className={preview?.valid === false ? styles.error : styles.muted}>{`${preview?.description ?? cron}（${timezone}）`}</span>
}

function Choices<T extends string>({
  label,
  options,
  values,
  onChange,
}: {
  label: string
  options: readonly { value: T; label: string }[]
  values: T[]
  onChange: (values: T[]) => void
}) {
  return (
    <div role="group" aria-label={label}>
      <span>{label}</span>
      <div className={styles.actions}>
        {options.map((option) => (
          <Checkbox
            checked={values.includes(option.value)}
            onChange={(event) =>
              onChange(event.target.checked ? [...values, option.value] : values.filter((value) => value !== option.value))
            }
            key={option.value}
            label={<>{option.label}</>}
          />
        ))}
      </div>
    </div>
  )
}

function WorkflowEditor({ workflow, onClose }: { workflow?: Workflow; onClose: () => void }) {
  const templates = useRoundtableStore((state) => state.templates)
  const rooms = useRoundtableStore((state) => state.rooms)
  const { secrets, error: secretsError, load: loadSecrets } = useSecretsStore()
  const { onToast: setToast } = useShell()
  const [name, setName] = useState(workflow?.name ?? '')
  const [description, setDescription] = useState(workflow?.description ?? '')
  const [enabled, setEnabled] = useState(workflow?.enabled ?? true)
  const [triggerKind, setTriggerKind] = useState<WorkflowTrigger['kind']>(workflow?.trigger.kind ?? 'manual')
  const [cron, setCron] = useState(workflow?.trigger.kind === 'schedule' ? workflow.trigger.cron : '0 9 * * 1')
  const [timezone, setTimezone] = useState(workflow?.trigger.kind === 'schedule' ? workflow.trigger.timezone : 'Asia/Shanghai')
  const [webhookFilter, setWebhookFilter] = useState<WebhookFilter>(workflow?.trigger.kind === 'webhook' ? workflow.trigger.filter : 'any')
  const [webhookToken, setWebhookToken] = useState<string | undefined>(
    workflow?.trigger.kind === 'webhook' ? workflow.trigger.token : undefined,
  )
  const [steps, setSteps] = useState<WorkflowSteps>(() =>
    workflow
      ? structuredClone(workflow.steps)
      : {
          meeting: { templateId: templates[0]?.id ?? '', topicTemplate: '{{input}}', mode: 'moderator' },
          extract: { enabled: true },
          enqueue: { mode: 'confirm' },
          review: { mode: 'manual' },
          digest: { enabled: true },
        },
  )
  const [preview, setPreview] = useState<CronPreview>()
  const previewRequest = useRef(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    void loadSecrets()
    return () => {
      previewRequest.current += 1
    }
  }, [loadSecrets])
  function step<K extends keyof WorkflowSteps>(key: K, value: WorkflowSteps[K]) {
    setSteps((current) => ({ ...current, [key]: value }))
  }
  async function checkCron() {
    const request = ++previewRequest.current
    try {
      const result = await previewCron(cron, timezone)
      if (request === previewRequest.current) setPreview(result)
      return result.valid
    } catch (cause) {
      if (request === previewRequest.current) setPreview({ valid: false, description: describeError(cause) })
      return false
    }
  }
  async function rotateToken() {
    if (!workflow || busy) return
    setBusy(true)
    setError('')
    try {
      const updated = await useWorkflowsStore.getState().rotateWebhookToken(workflow.id)
      if (updated.trigger.kind === 'webhook') setWebhookToken(updated.trigger.token)
      setToast('Webhook 令牌已重置，旧地址已失效')
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      setBusy(false)
    }
  }
  async function save(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    const companyId = useCompanyStore.getState().currentId
    try {
      if (triggerKind === 'schedule' && !(await checkCron())) return
      if (companyId !== useCompanyStore.getState().currentId) return
      const trigger: WorkflowTrigger =
        triggerKind === 'schedule'
          ? { kind: 'schedule', cron, timezone }
          : triggerKind === 'webhook'
            ? { kind: 'webhook', filter: webhookFilter, ...(webhookToken ? { token: webhookToken } : {}) }
            : { kind: 'manual' }
      const input: WorkflowInput = { name: name.trim(), description, enabled, trigger, steps }
      if (workflow) await useWorkflowsStore.getState().update(workflow.id, input)
      else await useWorkflowsStore.getState().create(input)
      onClose()
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog open onClose={onClose} title={workflow ? '编辑工作流' : '新建空白工作流'}>
      <form className={styles.editor} onSubmit={(event) => void save(event)}>
        <h3>基本</h3>
        <fieldset disabled={busy}>
          <Field label="名称">
            <Input required value={name} onChange={(event) => setName(event.target.value)} name="name" autoComplete="off" />
          </Field>
          <Field label="描述">
            <Textarea value={description} onChange={(event) => setDescription(event.target.value)} name="description" autoComplete="off" />
          </Field>
          <Checkbox checked={enabled} onChange={(event) => setEnabled(event.target.checked)} label="启用" />
          <h3>触发</h3>
          <Field label="触发">
            <Select
              value={triggerKind}
              onChange={(event) => setTriggerKind(event.target.value as WorkflowTrigger['kind'])}
              name="triggerKind"
              autoComplete="off"
            >
              <option value="manual">手动</option>
              <option value="schedule">定时</option>
              <option value="webhook">Webhook 外部触发</option>
            </Select>
          </Field>
          {triggerKind === 'schedule' && (
            <>
              <Field
                label="cron"
                hint={preview?.valid ? `${preview.description}${preview.next ? '；下一次：' + time(preview.next) : ''}` : undefined}
                error={preview?.valid === false ? preview.description : undefined}
              >
                <Input
                  required
                  value={cron}
                  onChange={(event) => {
                    ++previewRequest.current
                    setPreview(undefined)
                    setCron(event.target.value)
                  }}
                  onBlur={() => void checkCron()}
                  name="cron"
                  autoComplete="off"
                  spellCheck={false}
                />
              </Field>
              <Field label="时区">
                <Input
                  required
                  value={timezone}
                  onChange={(event) => {
                    ++previewRequest.current
                    setPreview(undefined)
                    setTimezone(event.target.value)
                  }}
                  onBlur={() => void checkCron()}
                  name="timezone"
                  autoComplete="off"
                  spellCheck={false}
                />
              </Field>
              <p className={styles.muted}>定时仅在应用运行时生效，错过不补跑。</p>
            </>
          )}
          {triggerKind === 'webhook' && (
            <>
              <Field label="事件过滤">
                <Select
                  value={webhookFilter}
                  onChange={(event) => setWebhookFilter(event.target.value as WebhookFilter)}
                  name="webhookFilter"
                  autoComplete="off"
                >
                  <option value="any">任意 JSON / 文本告警</option>
                  <option value="github_issue_opened">GitHub 新建 Issue（仅 opened / reopened）</option>
                </Select>
              </Field>
              {webhookToken ? (
                <>
                  <Field label="回调地址（POST）">
                    <Input
                      readOnly
                      value={webhookUrlOf(webhookToken)}
                      onFocus={(event) => event.currentTarget.select()}
                      spellCheck={false}
                    />
                  </Field>
                  <div className={styles.actions}>
                    <Button
                      variant="secondary"
                      size="sm"
                      type="button"
                      onClick={() =>
                        void navigator.clipboard.writeText(webhookUrlOf(webhookToken)).then(() => setToast('Webhook 地址已复制'))
                      }
                    >
                      复制回调地址
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      type="button"
                      onClick={() =>
                        void navigator.clipboard
                          .writeText(webhookCurlOf(webhookToken, webhookFilter))
                          .then(() => setToast('curl 测试命令已复制'))
                      }
                    >
                      复制 curl 示例
                    </Button>
                    {workflow && (
                      <Button
                        variant="danger"
                        size="sm"
                        type="button"
                        onClick={() => {
                          if (window.confirm('重置令牌后旧地址立即失效，确认重置？')) void rotateToken()
                        }}
                      >
                        重置令牌
                      </Button>
                    )}
                  </div>
                </>
              ) : (
                <p className={styles.muted}>保存后将自动生成专属高熵 Webhook 地址，事件正文会填入议题模板的 {'{{input}}'}。</p>
              )}
            </>
          )}
          <h3>会议</h3>
          <Field label="团队模板">
            <Select
              required
              value={steps.meeting.templateId}
              onChange={(event) => step('meeting', { ...steps.meeting, templateId: event.target.value })}
              name="stepsmeetingtemplateId"
              autoComplete="off"
            >
              <option value="">请选择模板</option>
              {steps.meeting.templateId && !templates.some((item) => item.id === steps.meeting.templateId) && (
                <option value={steps.meeting.templateId}>当前模板（{steps.meeting.templateId}）</option>
              )}
              {templates.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label="议题模板"
            hint={
              <>
                <small>{'可用占位符：{{date}} {{company}} {{input}} {{lastDigest}}'}</small>
              </>
            }
          >
            <Textarea
              required
              rows={4}
              value={steps.meeting.topicTemplate}
              onChange={(event) => step('meeting', { ...steps.meeting, topicTemplate: event.target.value })}
              name="stepsmeetingtopicTemplate"
              autoComplete="off"
            />
          </Field>
          <Field label="工作区路径">
            <Input
              value={steps.meeting.workspacePath ?? ''}
              onChange={(event) => step('meeting', { ...steps.meeting, workspacePath: event.target.value || undefined })}
              name="stepsmeetingworkspacePath"
              autoComplete="off"
              spellCheck={false}
            />
          </Field>
          <Field label="复用房间">
            <Select
              value={steps.meeting.roomId ?? ''}
              onChange={(event) => step('meeting', { ...steps.meeting, roomId: event.target.value || undefined })}
              name="stepsmeetingroomId"
              autoComplete="off"
            >
              <option value="">每次新建房间</option>
              {steps.meeting.roomId && !rooms.some((item) => item.id === steps.meeting.roomId) && (
                <option value={steps.meeting.roomId}>当前房间（{steps.meeting.roomId}）</option>
              )}
              {rooms.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="模式">
            <Select
              value={steps.meeting.mode ?? ''}
              onChange={(event) =>
                step('meeting', { ...steps.meeting, mode: (event.target.value as WorkflowSteps['meeting']['mode']) || undefined })
              }
              name="stepsmeetingmode"
              autoComplete="off"
            >
              <option value="">使用模板设置</option>
              <option value="moderator">主持人</option>
              <option value="round_robin">轮流发言</option>
            </Select>
          </Field>
          <h3>派发</h3>
          <Field label="派发方式">
            <Select
              value={steps.enqueue.mode}
              onChange={(event) => step('enqueue', { ...steps.enqueue, mode: event.target.value as WorkflowSteps['enqueue']['mode'] })}
              name="stepsenqueuemode"
              autoComplete="off"
            >
              <option value="confirm">确认后派发</option>
              <option value="auto">自动派发</option>
            </Select>
          </Field>
          {steps.enqueue.mode === 'auto' && (
            <>
              <Choices
                label="优先级（不选则不限）"
                options={
                  [
                    { value: 'high', label: '高' },
                    { value: 'medium', label: '中' },
                    { value: 'low', label: '低' },
                  ] as const
                }
                values={steps.enqueue.autoFilter?.priorities ?? []}
                onChange={(priorities) =>
                  step('enqueue', {
                    ...steps.enqueue,
                    autoFilter: { ...steps.enqueue.autoFilter, priorities: priorities.length ? priorities : undefined },
                  })
                }
              />
              <Field label="最多任务数">
                <Input
                  type="number"
                  min={1}
                  step={1}
                  value={steps.enqueue.autoFilter?.maxTasks ?? ''}
                  onChange={(event) =>
                    step('enqueue', {
                      ...steps.enqueue,
                      autoFilter: { ...steps.enqueue.autoFilter, maxTasks: event.target.value ? Number(event.target.value) : undefined },
                    })
                  }
                  name="stepsenqueueautoFiltermaxTasks"
                  autoComplete="off"
                />
              </Field>
            </>
          )}
          <Choices
            label="需要的密钥"
            options={[...new Set([...secrets.map((item) => item.name), ...(steps.enqueue.secrets ?? [])])].map((value) => ({
              value,
              label: value,
            }))}
            values={steps.enqueue.secrets ?? []}
            onChange={(values) => step('enqueue', { ...steps.enqueue, secrets: values })}
          />
          {secretsError && (
            <InlineAlert tone="danger">
              {secretsError}
              <Button variant="secondary" type="button" onClick={() => void loadSecrets()}>
                重试密钥列表
              </Button>
            </InlineAlert>
          )}
          <h3>审阅</h3>
          <Field label="审阅方式">
            <Select
              value={steps.review.mode}
              onChange={(event) =>
                step('review', {
                  ...steps.review,
                  mode: event.target.value as WorkflowSteps['review']['mode'],
                  ...(event.target.value === 'auto_merge_sandbox'
                    ? { autoMergeWhen: { ...steps.review.autoMergeWhen, exitCode0: true } }
                    : {}),
                })
              }
              name="stepsreviewmode"
              autoComplete="off"
            >
              <option value="manual">手动审阅</option>
              <option value="auto_merge_sandbox">沙箱自动合并</option>
            </Select>
          </Field>
          {steps.review.mode === 'auto_merge_sandbox' && (
            <>
              <Field label="最多文件数">
                <Input
                  type="number"
                  min={1}
                  step={1}
                  value={steps.review.autoMergeWhen?.maxFiles ?? ''}
                  onChange={(event) =>
                    step('review', {
                      ...steps.review,
                      autoMergeWhen: {
                        ...steps.review.autoMergeWhen,
                        exitCode0: true,
                        maxFiles: event.target.value ? Number(event.target.value) : undefined,
                      },
                    })
                  }
                  name="stepsreviewautoMergeWhenmaxFiles"
                  autoComplete="off"
                />
              </Field>
              <Field label="测试命令">
                <Input
                  value={steps.review.autoMergeWhen?.requireTestsCommand ?? ''}
                  onChange={(event) =>
                    step('review', {
                      ...steps.review,
                      autoMergeWhen: {
                        ...steps.review.autoMergeWhen,
                        exitCode0: true,
                        requireTestsCommand: event.target.value || undefined,
                      },
                    })
                  }
                  name="stepsreviewautoMergeWhenrequireTestsCommand"
                  autoComplete="off"
                  spellCheck={false}
                />
              </Field>
            </>
          )}
          <h3>通知</h3>
          <Field
            label="渠道 id"
            hint={
              <>
                <small>手填渠道标识，留空不通知。</small>
              </>
            }
          >
            <Input
              placeholder="plugin:<插件>:<渠道>"
              value={steps.notify?.channelId ?? ''}
              onChange={(event) =>
                step(
                  'notify',
                  event.target.value
                    ? { channelId: event.target.value, on: steps.notify?.on ?? ['waiting_approval', 'waiting_input', 'done', 'failed'] }
                    : undefined,
                )
              }
              name="stepsnotifychannelId"
              autoComplete="off"
              spellCheck={false}
            />
          </Field>
          {steps.notify && (
            <Choices
              label="通知时机"
              options={(['waiting_approval', 'waiting_input', 'done', 'failed'] as const).map((value) => ({
                value,
                label: statuses[value],
              }))}
              values={steps.notify.on}
              onChange={(on) => step('notify', { channelId: steps.notify!.channelId, on })}
            />
          )}
          <h3>摘要</h3>
          <Checkbox
            checked={steps.digest.enabled}
            onChange={(event) => step('digest', { ...steps.digest, enabled: event.target.checked })}
            label="开启摘要"
          />
          <Checkbox
            checked={steps.digest.startNextTurn ?? false}
            disabled={!steps.digest.enabled}
            onChange={(event) => step('digest', { ...steps.digest, startNextTurn: event.target.checked })}
            label="完成后开下一轮"
          />
          {error && <InlineAlert tone="danger">{error}</InlineAlert>}
          <div className={styles.actions}>
            <Button
              variant="primary"
              busy={busy}
              type="submit"
              disabled={!name.trim() || (triggerKind === 'schedule' && preview?.valid === false)}
            >
              {busy ? '正在保存…' : '保存'}
            </Button>
            <Button variant="ghost" type="button" onClick={onClose}>
              取消
            </Button>
          </div>
        </fieldset>
      </form>
    </Dialog>
  )
}

export function WorkflowsPage() {
  const companyId = useCompanyStore((state) => state.currentId)
  return <WorkflowContent key={companyId} />
}

function WorkflowContent() {
  const { workflows, runs, loading, error, load } = useWorkflowsStore()
  const { onToast: setToast } = useShell()
  const [presetIndex, setPresetIndex] = useState('')
  const [presets, setPresets] = useState<PresetCatalog['workflowPresets']>([])
  const [catalogError, setCatalogError] = useState('')
  const [catalogRequest, setCatalogRequest] = useState(0)
  const [editing, setEditing] = useState<Workflow | 'new' | null>(null)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState('')
  const [expanded, setExpanded] = useState<string | null>(null)
  useEffect(() => {
    let cancelled = false
    setCatalogError('')
    void api<PresetCatalog>('/api/plugins/catalog')
      .then((catalog) => {
        if (!cancelled) setPresets(catalog.workflowPresets)
      })
      .catch((cause) => {
        if (!cancelled) setCatalogError(describeError(cause))
      })
    return () => {
      cancelled = true
    }
  }, [catalogRequest])
  async function action(run: () => Promise<unknown>) {
    if (busy) return
    setBusy(true)
    setActionError('')
    try {
      await run()
    } catch (cause) {
      setActionError(describeError(cause))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className={styles.page}>
      <PageHeader
        title="工作流"
        description="把开会、派发、审阅与摘要串起来，按需或定时运行。"
        actions={
          <Button variant="secondary" icon={<Icon name="plus" />} onClick={() => setEditing('new')} disabled={busy}>
            新建空白工作流
          </Button>
        }
      />
      <div className={styles.toolbar}>
        <Field label="工作流预置">
          <Select value={presetIndex} disabled={busy || !presets.length} onChange={(event) => setPresetIndex(event.target.value)}>
            <option value="">请选择预置</option>
            {presets.map((preset, index) => (
              <option key={`${preset.source}:${preset.name}`} value={index}>
                {preset.name}（{preset.source}）
              </option>
            ))}
          </Select>
        </Field>
        <Button
          disabled={busy || presetIndex === ''}
          onClick={() => {
            const preset = presets[Number(presetIndex)]
            if (preset) void action(() => useWorkflowsStore.getState().createFromPreset(preset.source, preset.name))
          }}
        >
          从预置新建
        </Button>
      </div>
      {catalogError && (
        <InlineAlert tone="danger">
          {catalogError}
          <Button variant="secondary" type="button" onClick={() => setCatalogRequest((value) => value + 1)}>
            重试预置目录
          </Button>
        </InlineAlert>
      )}
      {error && (
        <InlineAlert tone="danger">
          {error}
          <Button variant="secondary" type="button" disabled={loading} onClick={() => void load()}>
            重新加载
          </Button>
        </InlineAlert>
      )}
      {actionError && <InlineAlert tone="danger">{actionError}</InlineAlert>}
      {loading && !workflows.length && <p role="status">正在加载工作流…</p>}
      <div className={styles.content}>
        <Panel className={styles.list}>
          {!loading && !workflows.length && <EmptyState title="还没有工作流" description="从预置新建，或创建适合团队的空白工作流。" />}
          {workflows.map((workflow) => {
            const latest = runs.find((run) => run.workflowId === workflow.id)
            return (
              <article className={styles.card} key={workflow.id}>
                <div className={styles.identity}>
                  <h2>{workflow.name}</h2>
                  <p>{workflow.description}</p>
                  <TriggerDescription trigger={workflow.trigger} />
                  {workflow.trigger.kind === 'webhook' && workflow.trigger.token && (
                    <div className={styles.actions}>
                      <Button
                        variant="secondary"
                        size="sm"
                        type="button"
                        onClick={() =>
                          void navigator.clipboard
                            .writeText(webhookUrlOf(workflow.trigger.kind === 'webhook' ? workflow.trigger.token! : ''))
                            .then(() => setToast('Webhook 地址已复制'))
                        }
                      >
                        复制回调地址
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        type="button"
                        onClick={() =>
                          void navigator.clipboard
                            .writeText(
                              webhookCurlOf(
                                workflow.trigger.kind === 'webhook' ? workflow.trigger.token! : '',
                                workflow.trigger.kind === 'webhook' ? workflow.trigger.filter : 'any',
                              ),
                            )
                            .then(() => setToast('curl 测试命令已复制'))
                        }
                      >
                        复制 curl 示例
                      </Button>
                    </div>
                  )}
                </div>
                <div className={styles.actions}>
                  <Switch
                    checked={workflow.enabled}
                    disabled={busy}
                    onChange={() => void action(() => useWorkflowsStore.getState().update(workflow.id, { enabled: !workflow.enabled }))}
                    label="启用"
                  />
                  {latest && <StatusBadge tone={runTone(latest.status)}>{statuses[latest.status]}</StatusBadge>}
                </div>
                <div className={styles.actions}>
                  <Button
                    variant="primary"
                    size="sm"
                    type="button"
                    disabled={busy || runs.some((run) => run.workflowId === workflow.id && active(run.status))}
                    onClick={() => {
                      const input = window.prompt('运行输入（替换 {{input}}，可留空）', '')
                      if (input !== null) void action(() => useWorkflowsStore.getState().run(workflow.id, input))
                    }}
                  >
                    运行
                  </Button>
                  <Button variant="secondary" type="button" disabled={busy} onClick={() => setEditing(workflow)}>
                    编辑
                  </Button>
                  <Button
                    variant="danger"
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      if (window.confirm(`删除工作流“${workflow.name}”？`))
                        void action(async () => {
                          await useWorkflowsStore.getState().remove(workflow.id)
                          if (editing !== 'new' && editing?.id === workflow.id) setEditing(null)
                        })
                    }}
                  >
                    删除
                  </Button>
                </div>
              </article>
            )
          })}
        </Panel>
        {editing && (
          <WorkflowEditor
            key={editing === 'new' ? 'new' : editing.id}
            workflow={editing === 'new' ? undefined : editing}
            onClose={() => setEditing(null)}
          />
        )}
      </div>
      <Panel className={styles.history} title="运行记录">
        <p className={styles.muted}>派发与审阅请进入房间处理；确认完成后点继续。任务求助请在房间回答，运行会自动恢复。</p>
        {!runs.length ? (
          <EmptyState title="暂无运行记录" description="运行工作流后，可以在这里查看进度和日志。" />
        ) : (
          <div className={styles.table}>
            <table>
              <caption className={styles.srOnly}>工作流运行记录</caption>
              <thead>
                <tr>
                  <th scope="col">工作流</th>
                  <th scope="col">开始时间</th>
                  <th scope="col">状态</th>
                  <th scope="col">阶段</th>
                  <th scope="col">房间</th>
                  <th scope="col">动作</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((run) => (
                  <Fragment key={run.id}>
                    <tr>
                      <td>
                        <Button
                          variant="secondary"
                          type="button"
                          aria-expanded={expanded === run.id}
                          aria-controls={`run-${run.id}`}
                          onClick={(event) => {
                            event.stopPropagation()
                            setExpanded(expanded === run.id ? null : run.id)
                          }}
                        >
                          {run.workflowName}
                        </Button>
                      </td>
                      <td className="tabular">{time(run.startedAt)}</td>
                      <td>
                        <StatusBadge tone={runTone(run.status)}>{statuses[run.status]}</StatusBadge>
                      </td>
                      <td>{phases[run.phase]}</td>
                      <td>
                        {run.roomId ? (
                          <Link to={`/rooms/${encodeURIComponent(run.roomId)}`} onClick={(event) => event.stopPropagation()}>
                            进入房间
                          </Link>
                        ) : (
                          '尚未创建'
                        )}
                      </td>
                      <td onClick={(event) => event.stopPropagation()}>
                        <div className={styles.actions}>
                          {run.status === 'waiting_approval' && (
                            <Button
                              variant="secondary"
                              type="button"
                              disabled={busy}
                              onClick={() => void action(() => useWorkflowsStore.getState().continueRun(run.id))}
                            >
                              我已处理，继续
                            </Button>
                          )}
                          {active(run.status) && (
                            <Button
                              variant="danger"
                              type="button"
                              disabled={busy}
                              onClick={() => void action(() => useWorkflowsStore.getState().cancelRun(run.id))}
                            >
                              取消
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                    <tr hidden={expanded !== run.id} id={`run-${run.id}`}>
                      <td colSpan={6}>
                        {run.error && <InlineAlert tone="danger">{run.error}</InlineAlert>}
                        <pre>{run.log.join('\n') || '暂无日志。'}</pre>
                      </td>
                    </tr>
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </section>
  )
}
