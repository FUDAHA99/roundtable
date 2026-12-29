import { PageHeader, Panel, Switch, Button, Checkbox, Field, InlineAlert, Input, Select, StatusBadge } from '../components/ui'
import { LlmPresetPicker } from '../components/LlmPresetPicker'
import { applyLlmPreset } from '../llm-presets'
import { useEffect, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router'
import { useThemeStore } from '../stores/theme'
import { useSessionStore } from '../stores/session'
import { useShell } from '../components/shell/ShellContext'
import { api } from '../api/client'
import {
  changePassword,
  fetchSystemCheck,
  fetchUpdateInfo,
  GIT_DOWNLOAD_URL,
  probeLlm,
  removePassword,
  type SystemCheck,
  type UpdateInfo,
} from '../api/system'
import { describeError } from '../api/errors'
import { BUILTIN_EXECUTOR_IDS as executorIds, executorNames } from '../executors'
import { useSettingsStore, type ExecutorId, type Settings } from '../stores/settings'
import styles from './SettingsPage.module.css'

/** 登录徽标文案：离线探测的执行者只找本地凭据线索，措辞上不说“已登录” */
function loginText(info: { loggedIn?: boolean; loginProbe?: 'local' } | undefined, undetected: string): string {
  if (!info || info.loggedIn === undefined) return undetected
  if (info.loginProbe === 'local') return info.loggedIn ? '找到本地凭据' : '未找到凭据'
  return info.loggedIn ? '已登录' : '未登录'
}

function errorMessage(error: unknown): string {
  return describeError(error)
}

export function SettingsPage() {
  const navigate = useNavigate()
  const theme = useThemeStore((state) => state.theme)
  const setTheme = useThemeStore((state) => state.setTheme)
  const session = useSessionStore((state) => state.status)
  const executors = useSettingsStore((state) => state.executors)
  const load = useSettingsStore((state) => state.load)
  const save = useSettingsStore((state) => state.save)
  const discoverModels = useSettingsStore((state) => state.discoverModels)
  const loadExecutors = useSettingsStore((state) => state.loadExecutors)
  const [draft, setDraft] = useState<Settings | null>(null)
  const [apiKey, setApiKey] = useState('')
  const [clearKey, setClearKey] = useState(false)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [discovering, setDiscovering] = useState(false)
  const [detecting, setDetecting] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [saveError, setSaveError] = useState('')
  const [discoverError, setDiscoverError] = useState('')
  const [executorError, setExecutorError] = useState('')
  const [discoveryMessage, setDiscoveryMessage] = useState('')
  const [probingLlm, setProbingLlm] = useState(false)
  const [probeResult, setProbeResult] = useState<{ ok: boolean; text: string } | null>(null)
  const [probingEmb, setProbingEmb] = useState(false)
  const [embProbeResult, setEmbProbeResult] = useState<{ ok: boolean; text: string } | null>(null)
  const [appVersion, setAppVersion] = useState('')
  const [sysCheck, setSysCheck] = useState<SystemCheck | null>(null)
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null)
  const [checkingUpdate, setCheckingUpdate] = useState(false)
  const [pwdOpen, setPwdOpen] = useState(false)
  const [currentPwd, setCurrentPwd] = useState('')
  const [newPwd, setNewPwd] = useState('')
  const [pwdBusy, setPwdBusy] = useState(false)
  const [pwdError, setPwdError] = useState('')
  const { onToast: setToast } = useShell()

  useEffect(() => {
    let active = true
    load()
      .then((settings) => {
        if (active) setDraft(settings)
      })
      .catch((error: unknown) => {
        if (active) setLoadError(errorMessage(error))
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    setDetecting(true)
    loadExecutors(false)
      .catch((error: unknown) => {
        if (active) setExecutorError(errorMessage(error))
      })
      .finally(() => {
        if (active) setDetecting(false)
      })
    void api<{ version?: string }>('/api/health')
      .then((h) => {
        if (active && h.version) setAppVersion(h.version)
      })
      .catch((err: unknown) => {
        console.warn('[roundtable] 读取服务版本号失败', err)
      })
    void fetchSystemCheck()
      .then((chk) => {
        if (active) setSysCheck(chk)
      })
      .catch((err: unknown) => {
        console.warn('[roundtable] 读取环境自检状态失败', err)
      })
    return () => {
      active = false
    }
  }, [load, loadExecutors])

  async function retryLoad() {
    setLoading(true)
    setLoadError('')
    try {
      setDraft(await load())
    } catch (error) {
      setLoadError(errorMessage(error))
    } finally {
      setLoading(false)
    }
  }

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!draft || saving || discovering) return
    setSaving(true)
    setSaveError('')
    setToast('')
    try {
      const saved = await save({
        llm: {
          baseUrl: draft.llm.baseUrl.trim(),
          defaultModel: draft.llm.defaultModel,
          visionModel: (draft.llm.visionModel ?? '').trim(),
          models: draft.llm.models,
          ...(clearKey ? { apiKey: '' } : apiKey ? { apiKey } : {}),
        },
        executors: draft.executors,
        execution: draft.execution,
        ...(draft.knowledge ? { knowledge: draft.knowledge } : {}),
        ...(draft.desktop ? { desktop: draft.desktop } : {}),
        ...(draft.updates ? { updates: draft.updates } : {}),
      })
      setDraft(saved)
      setApiKey('')
      setClearKey(false)
      setToast('设置已保存')
    } catch (error) {
      setSaveError(errorMessage(error))
    } finally {
      setSaving(false)
    }
  }

  async function handleDiscover() {
    if (!draft || discovering || saving) return
    setDiscovering(true)
    setDiscoverError('')
    setDiscoveryMessage('')
    try {
      const result = await discoverModels({
        baseUrl: draft.llm.baseUrl.trim(),
        ...(clearKey ? { apiKey: '' } : apiKey ? { apiKey } : {}),
      })
      setDraft(
        (current) =>
          current && {
            ...current,
            llm: {
              ...current.llm,
              models: result.models,
              defaultModel: result.models.includes(current.llm.defaultModel) ? current.llm.defaultModel : (result.models[0] ?? ''),
            },
          },
      )
      setDiscoveryMessage(
        result.models.length ? `已发现 ${result.models.length} 个模型，选择默认模型后保存。` : '端点连接成功，但没有返回可用模型。',
      )
    } catch (error) {
      setDiscoverError(errorMessage(error))
    } finally {
      setDiscovering(false)
    }
  }

  async function handleTestLlm() {
    if (!draft || probingLlm || discovering || saving) return
    setProbingLlm(true)
    setProbeResult(null)
    try {
      const res = await probeLlm({
        baseUrl: draft.llm.baseUrl.trim(),
        model: draft.llm.defaultModel,
        ...(clearKey ? { apiKey: '' } : apiKey ? { apiKey } : {}),
      })
      setProbeResult({ ok: true, text: `✓ 对话连通正常（${res.latencyMs} ms · ${res.model}）` })
    } catch (error) {
      setProbeResult({ ok: false, text: errorMessage(error) })
    } finally {
      setProbingLlm(false)
    }
  }

  async function handleTestEmbeddings() {
    if (!draft || probingEmb || saving) return
    const emb = draft.knowledge?.embeddings ?? { enabled: false, baseUrl: '', model: '' }
    setProbingEmb(true)
    setEmbProbeResult(null)
    try {
      const res = await api<{ ok: boolean; model: string; dimensions: number; latencyMs: number }>('/api/llm/test-embeddings', {
        method: 'POST',
        body: JSON.stringify({
          baseUrl: emb.baseUrl.trim() || draft.llm.baseUrl.trim(),
          model: emb.model.trim(),
          ...(clearKey ? { apiKey: '' } : apiKey ? { apiKey } : {}),
        }),
      })
      setEmbProbeResult({ ok: true, text: `✓ 向量端点连通正常（${res.dimensions} 维 · ${res.latencyMs} ms · ${res.model}）` })
    } catch (error) {
      setEmbProbeResult({ ok: false, text: errorMessage(error) })
    } finally {
      setProbingEmb(false)
    }
  }

  async function detectExecutors(probeLogin: boolean) {
    if (detecting) return
    setDetecting(true)
    setExecutorError('')
    try {
      await loadExecutors(probeLogin)
    } catch (error) {
      setExecutorError(errorMessage(error))
    } finally {
      setDetecting(false)
    }
  }

  async function handleCheckUpdate() {
    if (checkingUpdate) return
    setCheckingUpdate(true)
    try {
      setUpdateInfo(await fetchUpdateInfo(true))
    } catch (error) {
      setUpdateInfo({
        current: appVersion || '0.8.0',
        hasUpdate: false,
        checkedAt: new Date().toISOString(),
        error: errorMessage(error),
      })
    } finally {
      setCheckingUpdate(false)
    }
  }

  async function handleChangePassword() {
    if (pwdBusy) return
    if (newPwd.length < 6) {
      setPwdError('新密码至少 6 位')
      return
    }
    setPwdBusy(true)
    setPwdError('')
    try {
      const res = await changePassword({
        ...(session?.passwordSet ? { currentPassword: currentPwd } : {}),
        newPassword: newPwd,
      })
      await useSessionStore.getState().refresh()
      setCurrentPwd('')
      setNewPwd('')
      setPwdOpen(false)
      setToast(res.revokedSessions > 0 ? `密码已更新，已注销其它 ${res.revokedSessions} 个活动会话` : '访问密码已更新')
    } catch (error) {
      setPwdError(errorMessage(error))
    } finally {
      setPwdBusy(false)
    }
  }

  async function handleRemovePassword() {
    if (pwdBusy) return
    if (!currentPwd) {
      setPwdError('请输入当前密码以确认移除')
      return
    }
    setPwdBusy(true)
    setPwdError('')
    try {
      await removePassword(currentPwd)
      await useSessionStore.getState().refresh()
      setCurrentPwd('')
      setNewPwd('')
      setPwdOpen(false)
      setToast('已移除桌面版访问密码')
    } catch (error) {
      setPwdError(errorMessage(error))
    } finally {
      setPwdBusy(false)
    }
  }

  const busy = loading || saving || discovering
  const modelOptions = draft ? [...new Set([...draft.llm.models, ...(draft.llm.defaultModel ? [draft.llm.defaultModel] : [])])] : []

  return (
    <section className={styles.page}>
      <PageHeader
        title="设置"
        description="模型端点、执行者与访问密码是应用级设置，对所有公司生效。"
        actions={
          <Button variant="primary" type="submit" form="application-settings" busy={saving} disabled={busy || !draft}>
            保存设置
          </Button>
        }
      />
      {loadError && (
        <InlineAlert tone="danger">
          <p>{loadError}</p>
          <Button variant="secondary" type="button" disabled={loading} onClick={() => void retryLoad()}>
            重新加载
          </Button>
        </InlineAlert>
      )}
      {loading && !draft && <p role="status">正在加载设置…</p>}

      {draft && (
        <form id="application-settings" className={styles.form} onSubmit={(event) => void handleSave(event)}>
          <Panel title="模型端点">
            <fieldset className={styles.section} disabled={busy}>
              <p className={styles.description}>选一家国产模型，或直接填写兼容 OpenAI 的地址，然后发现并选择默认模型。</p>
              <LlmPresetPicker
                baseUrl={draft.llm.baseUrl}
                disabled={busy}
                onPick={(preset) => {
                  setDiscoverError('')
                  setDiscoveryMessage('')
                  setDraft({ ...draft, llm: applyLlmPreset(draft.llm, preset) })
                }}
              />
              <div className={styles.grid}>
                <Field label="端点地址" error={discoverError || undefined}>
                  <Input
                    type="url"
                    placeholder="https://api.deepseek.com"
                    value={draft.llm.baseUrl}
                    onChange={(event) => setDraft({ ...draft, llm: { ...draft.llm, baseUrl: event.target.value } })}
                    name="draftllmbaseUrl"
                    autoComplete="off"
                    spellCheck={false}
                  />
                </Field>
                <Field label="API 密钥">
                  <Input
                    type="password"
                    autoComplete="new-password"
                    value={apiKey}
                    disabled={clearKey}
                    placeholder={draft.llm.apiKeySet ? '已保存，留空不改' : '尚未设置，可留空'}
                    onChange={(event) => setApiKey(event.target.value)}
                    name="apiKey"
                    spellCheck={false}
                  />
                </Field>
              </div>
              {draft.llm.apiKeySet && (
                <Checkbox checked={clearKey} onChange={(event) => setClearKey(event.target.checked)} label="保存时清除已保存的密钥" />
              )}
              <div className={styles.modelRow}>
                <Field label="默认模型">
                  <Select
                    value={draft.llm.defaultModel}
                    onChange={(event) => {
                      setProbeResult(null)
                      setDraft({ ...draft, llm: { ...draft.llm, defaultModel: event.target.value } })
                    }}
                    name="draftllmdefaultModel"
                    autoComplete="off"
                    spellCheck={false}
                  >
                    <option value="">请选择模型</option>
                    {modelOptions.map((model) => (
                      <option key={model} value={model}>
                        {model}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Button variant="secondary" type="button" onClick={() => void handleDiscover()}>
                  {discovering ? '正在发现…' : '发现模型'}
                </Button>
                <Button
                  variant="secondary"
                  type="button"
                  disabled={probingLlm || !draft.llm.baseUrl.trim() || !draft.llm.defaultModel}
                  onClick={() => void handleTestLlm()}
                >
                  {probingLlm ? '测试中…' : '测试连通性'}
                </Button>
              </div>
              {probeResult && <InlineAlert tone={probeResult.ok ? 'success' : 'danger'}>{probeResult.text}</InlineAlert>}
              {!modelOptions.length && !discoveryMessage && <p className={styles.hint}>暂无模型，请先发现模型。</p>}
              {discoveryMessage && (
                <p className={styles.hint} role="status">
                  {discoveryMessage}
                </p>
              )}
              {discoverError && <InlineAlert tone="danger">{discoverError}</InlineAlert>}
              <div className={styles.grid}>
                <Field
                  label="看图模型（可选）"
                  hint="配置后，讨论室粘贴/上传的截图会以多模态图片发给岗位；留空则仅发送文字占位，防纯文本模型报错。"
                >
                  <Select
                    value={draft.llm.visionModel ?? ''}
                    onChange={(event) => setDraft({ ...draft, llm: { ...draft.llm, visionModel: event.target.value } })}
                    name="visionModel"
                  >
                    <option value="">不启用看图（仅发文字占位）</option>
                    {[...new Set([...modelOptions, ...(draft.llm.visionModel ? [draft.llm.visionModel] : [])])].map((model) => (
                      <option key={model} value={model}>
                        {model}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="界面主题" hint="立即应用，仅影响这台设备。">
                  <Select value={theme} onChange={(event) => setTheme(event.target.value as 'system' | 'light' | 'dark')}>
                    <option value="system">跟随系统</option>
                    <option value="light">浅色</option>
                    <option value="dark">深色</option>
                  </Select>
                </Field>
              </div>
              <div>
                <Button
                  variant="ghost"
                  onClick={() => {
                    localStorage.removeItem('rt.wizardDone')
                    void navigate('/wizard')
                  }}
                >
                  重新运行向导
                </Button>
              </div>
            </fieldset>
          </Panel>

          <Panel title="知识库混合向量检索（可选）">
            <fieldset className={styles.section} disabled={busy}>
              <p className={styles.description}>
                知识库默认内置零依赖本地 BM25 全文与源码符号级检索；开启向量嵌入（Embedding）后将启用 BM25 + 语义向量混合排序（RRF）。
              </p>
              <Switch
                checked={draft.knowledge?.embeddings.enabled ?? false}
                onChange={(e) => {
                  setEmbProbeResult(null)
                  const curEmb = draft.knowledge?.embeddings ?? { enabled: false, baseUrl: '', model: '' }
                  setDraft({
                    ...draft,
                    knowledge: { embeddings: { ...curEmb, enabled: e.target.checked } },
                  })
                }}
                label="启用混合向量检索（Embedding）"
              />
              <div className={styles.grid}>
                <Field label="向量模型名" hint="例如 text-embedding-3-small、text-embedding-v3 或 bge-m3">
                  <Input
                    placeholder="text-embedding-3-small"
                    value={draft.knowledge?.embeddings.model ?? ''}
                    onChange={(e) => {
                      setEmbProbeResult(null)
                      const curEmb = draft.knowledge?.embeddings ?? { enabled: false, baseUrl: '', model: '' }
                      setDraft({
                        ...draft,
                        knowledge: { embeddings: { ...curEmb, model: e.target.value } },
                      })
                    }}
                  />
                </Field>
                <Field label="独立向量端点地址（可选）" hint="留空则默认复用上方「模型端点」的地址与 API 密钥">
                  <Input
                    type="url"
                    placeholder={draft.llm.baseUrl || '留空复用默认模型端点'}
                    value={draft.knowledge?.embeddings.baseUrl ?? ''}
                    onChange={(e) => {
                      setEmbProbeResult(null)
                      const curEmb = draft.knowledge?.embeddings ?? { enabled: false, baseUrl: '', model: '' }
                      setDraft({
                        ...draft,
                        knowledge: { embeddings: { ...curEmb, baseUrl: e.target.value } },
                      })
                    }}
                  />
                </Field>
              </div>
              <div className={styles.actions}>
                <Button
                  variant="secondary"
                  type="button"
                  disabled={probingEmb || !(draft.knowledge?.embeddings.model ?? '').trim()}
                  onClick={() => void handleTestEmbeddings()}
                >
                  {probingEmb ? '正在探测向量…' : '测试向量端点'}
                </Button>
              </div>
              {embProbeResult && <InlineAlert tone={embProbeResult.ok ? 'success' : 'danger'}>{embProbeResult.text}</InlineAlert>}
            </fieldset>
          </Panel>

          <Panel title="执行者">
            <fieldset className={styles.section} disabled={saving || loading}>
              <div>
                <p className={styles.description}>启用本机执行者，并检查安装与登录状态。</p>
              </div>
              {detecting && (
                <p className={styles.hint} role="status">
                  正在检测执行者…
                </p>
              )}
              {executorError && <InlineAlert tone="danger">{executorError}</InlineAlert>}
              <div>
                {executorIds.map((id) => {
                  const info = executors.find((executor) => executor.id === id)
                  return (
                    <div className={styles.executor} key={id}>
                      <div className={styles.executorTop}>
                        <strong>{executorNames[id]}</strong>
                        <Switch
                          aria-label={`启用 ${executorNames[id]}`}
                          checked={draft.executors[id].enabled}
                          onChange={(event) =>
                            setDraft({
                              ...draft,
                              executors: {
                                ...draft.executors,
                                [id]: { ...draft.executors[id], enabled: event.target.checked },
                              },
                            })
                          }
                          label="启用"
                        />
                        <StatusBadge tone={info?.found ? 'success' : 'neutral'}>
                          {info ? (info.found ? '已找到' : '未找到') : '未检测'}
                        </StatusBadge>
                        <span className={styles.muted}>版本：{info?.version || '未知'}</span>
                        <StatusBadge tone="neutral">登录：{loginText(info, '未检测')}</StatusBadge>
                      </div>
                      <p className={styles.path}>
                        路径：{info?.path || (draft.executors[id].path === 'auto' ? '自动检测' : draft.executors[id].path)}
                      </p>
                      {info?.error && <InlineAlert tone="danger">{info.error}</InlineAlert>}
                    </div>
                  )
                })}
                {executors
                  .filter((info) => info.source?.kind === 'plugin')
                  .map((info) => (
                    <div className={styles.executor} key={info.id}>
                      <div className={styles.executorTop}>
                        <strong>{info.name || info.id}</strong>
                        <StatusBadge>插件</StatusBadge>
                        <StatusBadge tone={info.found ? 'success' : 'neutral'}>{info.found ? '已找到' : '未找到'}</StatusBadge>
                        <span className={styles.muted}>版本：{info.version ?? '—'}</span>
                        <StatusBadge tone="neutral">登录：{loginText(info, '—')}</StatusBadge>
                      </div>
                      <p className={styles.path}>{info.id}</p>
                      {!info.found && info.error && <InlineAlert tone="danger">{info.error}</InlineAlert>}
                    </div>
                  ))}
              </div>
              <div className={styles.actions}>
                <Button variant="secondary" type="button" disabled={detecting} onClick={() => void detectExecutors(false)}>
                  重新检测
                </Button>
                <Button variant="secondary" type="button" disabled={detecting} onClick={() => void detectExecutors(true)}>
                  检测并试登录
                </Button>
              </div>
              <p className={styles.hint}>启用选择与执行权限在点击“保存设置”后生效。</p>
              <Field label="默认执行者">
                <Select
                  value={draft.executors.default}
                  onChange={(event) => setDraft({ ...draft, executors: { ...draft.executors, default: event.target.value as ExecutorId } })}
                  name="draftexecutorsdefault"
                  autoComplete="off"
                >
                  {executorIds.map((id) => (
                    <option key={id} value={id}>
                      {executorNames[id]}
                    </option>
                  ))}
                </Select>
              </Field>
              <h3 className={styles.subheading}>执行权限</h3>
              <p className={styles.description}>设置任务的默认权限与资源保留时间。</p>
              <div className={styles.grid}>
                <Field label="默认权限档">
                  <Select
                    value={draft.execution.defaultPolicy}
                    onChange={(event) =>
                      setDraft({ ...draft, execution: { ...draft.execution, defaultPolicy: event.target.value as 'sandbox' | 'full' } })
                    }
                    name="draftexecutiondefaultPolicy"
                    autoComplete="off"
                  >
                    <option value="sandbox">沙箱权限</option>
                    <option value="full">全权限</option>
                  </Select>
                </Field>
                <Checkbox
                  checked={draft.execution.allowFull}
                  onChange={(event) => setDraft({ ...draft, execution: { ...draft.execution, allowFull: event.target.checked } })}
                  label="允许全权限"
                />
                <Field
                  label="超时分钟"
                  hint={
                    <>
                      <span className={styles.hint}>1 至 600 分钟</span>
                    </>
                  }
                >
                  <Input
                    type="number"
                    required
                    min="1"
                    max="600"
                    step="1"
                    value={Number.isNaN(draft.execution.timeoutMinutes) ? '' : draft.execution.timeoutMinutes}
                    onChange={(event) =>
                      setDraft({ ...draft, execution: { ...draft.execution, timeoutMinutes: event.target.valueAsNumber } })
                    }
                    name="timeoutMinutes"
                    autoComplete="off"
                  />
                </Field>
                <Field
                  label="保留天数"
                  hint={
                    <>
                      <span className={styles.hint}>丢弃的任务保留 0 至 365 天</span>
                    </>
                  }
                >
                  <Input
                    type="number"
                    required
                    min="0"
                    max="365"
                    step="1"
                    value={Number.isNaN(draft.execution.keepDiscardedDays) ? '' : draft.execution.keepDiscardedDays}
                    onChange={(event) =>
                      setDraft({ ...draft, execution: { ...draft.execution, keepDiscardedDays: event.target.valueAsNumber } })
                    }
                    name="keepDiscardedDays"
                    autoComplete="off"
                  />
                </Field>
                <Field
                  label="单房间并行工位数"
                  hint={
                    <>
                      <span className={styles.hint}>1 至 4 个独立 Git Worktree 同时编码（非 Git 目录自动串行）</span>
                    </>
                  }
                >
                  <Select
                    value={String(draft.execution.maxParallel ?? 2)}
                    onChange={(event) => setDraft({ ...draft, execution: { ...draft.execution, maxParallel: Number(event.target.value) } })}
                    name="maxParallel"
                  >
                    <option value="1">1 个（串行）</option>
                    <option value="2">2 个并行（推荐）</option>
                    <option value="3">3 个并行</option>
                    <option value="4">4 个并行</option>
                  </Select>
                </Field>
                <Field
                  label="自动质检报错自愈轮数"
                  hint={
                    <>
                      <span className={styles.hint}>房间配置了工作区质检命令且未通过时，自动将报错喂回工位修复的上限</span>
                    </>
                  }
                >
                  <Select
                    value={String(draft.execution.autoVerifyMaxRetries ?? 1)}
                    onChange={(event) =>
                      setDraft({ ...draft, execution: { ...draft.execution, autoVerifyMaxRetries: Number(event.target.value) } })
                    }
                    name="autoVerifyMaxRetries"
                  >
                    <option value="0">0 轮（仅运行质检，不自动重跑）</option>
                    <option value="1">最多自愈 1 轮（推荐）</option>
                    <option value="2">最多自愈 2 轮</option>
                    <option value="3">最多自愈 3 轮</option>
                  </Select>
                </Field>
              </div>
              <Checkbox
                checked={draft.execution.autoAiReview ?? true}
                onChange={(event) => setDraft({ ...draft, execution: { ...draft.execution, autoAiReview: event.target.checked } })}
                label="工位完成后自动邀请圆桌技术 / 测试岗位做 AI Diff 交叉预审（进入待审阅前生成风险与合规简报）"
              />
            </fieldset>
          </Panel>

          <Panel title="后台常驻与通知">
            <fieldset className={styles.section} disabled={busy}>
              <p className={styles.description}>控制窗口关闭后的后台驻留行为，以及出现待拍板事项时的系统或浏览器提醒。</p>
              {session?.mode !== 'server' && (
                <Checkbox
                  checked={draft.desktop?.closeToTray ?? true}
                  onChange={(event) =>
                    setDraft({
                      ...draft,
                      desktop: {
                        closeToTray: event.target.checked,
                        notifications: draft.desktop?.notifications ?? true,
                      },
                    })
                  }
                  label="关闭桌面窗口时最小化到系统托盘（保持定时工作流与飞书 / 企业微信长连接在线）"
                />
              )}
              <Checkbox
                checked={draft.desktop?.notifications ?? true}
                onChange={(event) =>
                  setDraft({
                    ...draft,
                    desktop: {
                      closeToTray: draft.desktop?.closeToTray ?? true,
                      notifications: event.target.checked,
                    },
                  })
                }
                label="待拍板事项提醒（主持人提问、任务待回答 / 待审阅、外发与工作流确认）"
              />
              {session?.mode === 'server' &&
                typeof window !== 'undefined' &&
                'Notification' in window &&
                Notification.permission !== 'granted' && (
                  <div className={styles.actions}>
                    <Button
                      size="sm"
                      type="button"
                      variant="secondary"
                      onClick={() => {
                        void Notification.requestPermission().then((perm) => {
                          setToast(
                            perm === 'granted' ? '已授权浏览器通知' : '浏览器通知权限未开启',
                            perm === 'granted' ? 'success' : 'info',
                          )
                        })
                      }}
                    >
                      开启浏览器通知授权
                    </Button>
                  </div>
                )}
              <Checkbox
                checked={draft.updates?.autoCheck ?? true}
                onChange={(event) =>
                  setDraft({
                    ...draft,
                    updates: { autoCheck: event.target.checked },
                  })
                }
                label="启动后静默检查一次新版本（仅读取公开版本信息，不自动下载）"
              />
            </fieldset>
          </Panel>

          <footer className={styles.footer}>{saveError && <InlineAlert tone="danger">{saveError}</InlineAlert>}</footer>
        </form>
      )}
      <Panel title="访问密码">
        <div className={styles.section}>
          <div className={styles.actions}>
            <StatusBadge tone={session?.passwordSet ? 'success' : 'neutral'}>{session?.passwordSet ? '已设置' : '未设置'}</StatusBadge>
            <p className={styles.muted}>
              {session?.passwordSet
                ? '已启用访问密码保护；修改密码后会自动吊销其它浏览器或设备上的旧会话。'
                : '桌面版本机访问默认免密，你也可以随时设置访问密码。'}
            </p>
            <Button
              variant="secondary"
              type="button"
              onClick={() => {
                setPwdError('')
                setPwdOpen((v) => !v)
              }}
            >
              {pwdOpen ? '收起' : session?.passwordSet ? '修改密码' : '设置访问密码'}
            </Button>
          </div>
          {pwdOpen && (
            <div className={styles.section}>
              <div className={styles.grid}>
                {session?.passwordSet && (
                  <Field label="当前密码">
                    <Input
                      type="password"
                      autoComplete="current-password"
                      value={currentPwd}
                      disabled={pwdBusy}
                      placeholder="输入当前密码"
                      onChange={(e) => setCurrentPwd(e.target.value)}
                    />
                  </Field>
                )}
                <Field label={session?.passwordSet ? '新密码（至少 6 位）' : '访问密码（至少 6 位）'}>
                  <Input
                    type="password"
                    autoComplete="new-password"
                    value={newPwd}
                    disabled={pwdBusy}
                    placeholder="至少 6 位字符"
                    onChange={(e) => setNewPwd(e.target.value)}
                  />
                </Field>
              </div>
              {pwdError && <InlineAlert tone="danger">{pwdError}</InlineAlert>}
              <div className={styles.actions}>
                <Button variant="primary" type="button" busy={pwdBusy} disabled={pwdBusy} onClick={() => void handleChangePassword()}>
                  {session?.passwordSet ? '确认修改并注销其它会话' : '保存密码'}
                </Button>
                {session?.passwordSet && session.mode === 'desktop' && (
                  <Button variant="ghost" type="button" disabled={pwdBusy} onClick={() => void handleRemovePassword()}>
                    移除桌面版密码
                  </Button>
                )}
              </div>
            </div>
          )}
        </div>
      </Panel>
      <Panel title="环境与版本更新">
        <div className={styles.section}>
          <div className={styles.actions}>
            <StatusBadge tone="info">v{appVersion || '1.3.0'}</StatusBadge>
            {sysCheck && (
              <StatusBadge tone={sysCheck.git.found ? 'success' : 'warning'}>
                {sysCheck.git.found ? `Git ${sysCheck.git.version ?? '已安装'}` : '未检测到 Git'}
              </StatusBadge>
            )}
            <p className={styles.muted}>
              当前运行于{session?.mode === 'server' ? '云服务器模式' : '本地桌面模式'}，数据与密钥均安全存储于本机数据目录。
            </p>
            <Button
              variant="secondary"
              type="button"
              busy={checkingUpdate}
              disabled={checkingUpdate}
              onClick={() => void handleCheckUpdate()}
            >
              {checkingUpdate ? '正在检查…' : '检查新版本'}
            </Button>
            <a href="https://github.com/FUDAHA99/roundtable/releases" target="_blank" rel="noreferrer">
              发行说明 →
            </a>
          </div>
          {sysCheck && !sysCheck.git.found && (
            <InlineAlert tone="warning">
              <span>未检测到本机 Git：仍可正常开圆桌会议，但编码任务只能原地执行、无法使用 Worktree 分支隔离与代码 Diff 审阅。</span>
              <a href={GIT_DOWNLOAD_URL} target="_blank" rel="noreferrer">
                下载安装 Git →
              </a>
            </InlineAlert>
          )}
          {updateInfo &&
            (updateInfo.error ? (
              <InlineAlert tone="neutral">{updateInfo.error}</InlineAlert>
            ) : updateInfo.disabled ? (
              <p className={styles.hint}>在线更新检查已通过环境变量关闭。</p>
            ) : updateInfo.hasUpdate ? (
              <InlineAlert tone="info">
                <div>
                  <strong>发现新版本 v{updateInfo.latest}</strong>（当前 v{updateInfo.current}）
                  {updateInfo.notes && <p className={styles.hint}>{updateInfo.notes.slice(0, 240)}</p>}
                </div>
                {updateInfo.url && (
                  <a href={updateInfo.url} target="_blank" rel="noreferrer">
                    前往下载更新 →
                  </a>
                )}
              </InlineAlert>
            ) : (
              <InlineAlert tone="success">当前已是最新版本（v{updateInfo.current}）。</InlineAlert>
            ))}
        </div>
      </Panel>
    </section>
  )
}
