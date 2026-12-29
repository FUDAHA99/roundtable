import { StatusBadge, Panel, Icon, Button, Checkbox, Field, InlineAlert, Input, Select, Textarea } from '../components/ui'
import { LlmPresetPicker } from '../components/LlmPresetPicker'
import { applyLlmPreset } from '../llm-presets'
import { companyPath, useCompanyStore } from '../stores/company'
import { BrandLockup } from '../components/Brand'
import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { api } from '../api/client'
import { fetchSystemCheck, GIT_DOWNLOAD_URL, probeLlm, type SystemCheck } from '../api/system'
import { describeError } from '../api/errors'
import type { Room } from '../api/types'
import { useRoundtableStore } from '../stores/roundtable'
import { PasswordForm } from '../components/AuthForm'
import { useSessionStore } from '../stores/session'
import { BUILTIN_EXECUTOR_IDS as executorIds, executorNames, loginCommands } from '../executors'
import { useSettingsStore, type Settings } from '../stores/settings'
import styles from './WizardPage.module.css'

const steps = ['密码', '讨论模型', '执行者', '公司档案', '团队']

export function WizardPage() {
  const navigate = useNavigate()
  const status = useSessionStore((state) => state.status)
  const executors = useSettingsStore((state) => state.executors)
  const [step, setStep] = useState(0)
  const [draft, setDraft] = useState<Settings | null>(null)
  const [apiKey, setApiKey] = useState('')
  const [company, setCompany] = useState('')
  const templates = useRoundtableStore((state) => state.templates)
  const personas = useRoundtableStore((state) => state.personas)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [loadError, setLoadError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [discoveryMessage, setDiscoveryMessage] = useState('')
  const [probingLlm, setProbingLlm] = useState(false)
  const [probeMessage, setProbeMessage] = useState<{ ok: boolean; text: string } | null>(null)
  const [sysCheck, setSysCheck] = useState<SystemCheck | null>(null)
  const [seedDemo, setSeedDemo] = useState(true)
  const [addPassword, setAddPassword] = useState(false)
  const [detecting, setDetecting] = useState(false)
  const [detected, setDetected] = useState(false)
  const [detectError, setDetectError] = useState('')
  const [elapsed, setElapsed] = useState(0)
  const probeStarted = useRef(false)
  const passwordRequired = status?.mode === 'server' && !status.passwordSet

  useEffect(() => {
    if (!status?.authenticated) return
    let active = true
    setLoading(true)
    setLoadError('')
    void (async () => {
      if (!useCompanyStore.getState().currentId) {
        await useCompanyStore.getState().load()
      }
      return Promise.all([
        useSettingsStore.getState().load(),
        api<{ text: string }>(`${companyPath()}/profile`),
        useRoundtableStore.getState().loadTemplates(),
        useRoundtableStore.getState().loadPersonas(),
        useRoundtableStore.getState().loadRooms(),
        fetchSystemCheck().catch(() => null),
      ])
    })()
      .then(([settings, profile, , , , check]) => {
        if (!active) return
        setDraft(settings)
        setCompany(profile.text)
        if (check) setSysCheck(check)
        if (useRoundtableStore.getState().rooms.length > 0) setSeedDemo(false)
      })
      .catch((cause: unknown) => {
        if (active) setLoadError(describeError(cause))
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [status?.authenticated, attempt])

  async function detectExecutors() {
    setDetecting(true)
    setDetectError('')
    setElapsed(0)
    try {
      await useSettingsStore.getState().loadExecutors(true)
      setDetected(true)
    } catch (cause) {
      setDetectError(describeError(cause))
    } finally {
      setDetecting(false)
    }
  }

  useEffect(() => {
    if (step !== 2 || probeStarted.current) return
    // 首次进入只探测一次，避免开发模式重复调用本机模型。
    probeStarted.current = true
    void detectExecutors()
  }, [step])
  useEffect(() => {
    if (!detecting) return
    const timer = window.setInterval(() => setElapsed((value) => value + 1), 1000)
    return () => window.clearInterval(timer)
  }, [detecting])

  function move(next: number) {
    setError('')
    setStep(next)
  }

  async function finish(createDemo = false) {
    localStorage.setItem('rt.wizardDone', '1')
    if (createDemo) {
      try {
        const demo = await api<Room>(`${companyPath()}/rooms/seed-demo`, { method: 'POST' })
        useRoundtableStore.getState().upsertRoom(demo)
        await navigate(`/rooms/${encodeURIComponent(demo.id)}`, { replace: true })
        return
      } catch {
        /* 生成示例房间失败不阻断进入首页 */
      }
    }
    await navigate('/', { replace: true })
  }

  async function next(skip = false) {
    if (busy || passwordRequired) return
    setBusy(true)
    setError('')
    try {
      if (!skip && step === 1 && draft) {
        const saved = await useSettingsStore.getState().save({
          llm: {
            baseUrl: draft.llm.baseUrl.trim(),
            defaultModel: draft.llm.defaultModel,
            models: draft.llm.models,
            ...(apiKey ? { apiKey } : {}),
          },
        })
        setDraft({ ...draft, llm: saved.llm })
        setApiKey('')
      }
      if (!skip && step === 2 && draft) {
        const saved = await useSettingsStore.getState().save({ executors: draft.executors })
        setDraft({ ...draft, executors: saved.executors })
      }
      if (!skip && step === 3) {
        await api(`${companyPath()}/profile`, { method: 'PUT', body: JSON.stringify({ text: company }) })
      }
      if (step === 4) await finish(!skip && seedDemo)
      else move(step + 1)
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      setBusy(false)
    }
  }

  async function discover() {
    if (!draft || busy) return
    setBusy(true)
    setError('')
    setDiscoveryMessage('')
    try {
      const result = await useSettingsStore.getState().discoverModels({ baseUrl: draft.llm.baseUrl.trim(), ...(apiKey ? { apiKey } : {}) })
      setDraft({
        ...draft,
        llm: {
          ...draft.llm,
          models: result.models,
          defaultModel: result.models.includes(draft.llm.defaultModel) ? draft.llm.defaultModel : (result.models[0] ?? ''),
        },
      })
      setDiscoveryMessage(
        result.models.length ? `已发现 ${result.models.length} 个模型，请选择默认模型。` : '端点连接成功，但没有返回可用模型。',
      )
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      setBusy(false)
    }
  }

  async function testConnectivity() {
    if (!draft || probingLlm || busy) return
    setProbingLlm(true)
    setProbeMessage(null)
    try {
      const res = await probeLlm({
        baseUrl: draft.llm.baseUrl.trim(),
        model: draft.llm.defaultModel,
        ...(apiKey ? { apiKey } : {}),
      })
      setProbeMessage({ ok: true, text: `✓ 对话连通正常（${res.latencyMs} ms · ${res.model}）` })
    } catch (cause) {
      setProbeMessage({ ok: false, text: describeError(cause) })
    } finally {
      setProbingLlm(false)
    }
  }

  const modelOptions = draft ? [...new Set([...draft.llm.models, ...(draft.llm.defaultModel ? [draft.llm.defaultModel] : [])])] : []
  return (
    <main className={styles.page}>
      <header>
        <BrandLockup />
        <p className={styles.eyebrow}>首启向导</p>
        <h1>准备好你的协作空间</h1>
        <p className={styles.hint}>分五步开始，之后也可以在设置中调整。</p>
      </header>
      <ol className={styles.steps} aria-label="向导步骤">
        {steps.map((label, index) => (
          <li key={label} aria-current={step === index ? 'step' : undefined} className={step === index ? styles.current : ''}>
            <span className={index < step ? styles.complete : undefined}>{index < step ? <Icon name="check" /> : index + 1}</span>
            {label}
          </li>
        ))}
      </ol>
      <Panel className={styles.card} aria-labelledby="wizard-step" aria-busy={loading || busy}>
        <h2 id="wizard-step">
          {step + 1}. {steps[step]}
        </h2>
        {loading && <p role="status">正在加载已有配置…</p>}
        {loadError && (
          <InlineAlert tone="danger">
            {loadError}
            <Button variant="secondary" disabled={loading} onClick={() => setAttempt((value) => value + 1)}>
              重新加载
            </Button>
          </InlineAlert>
        )}
        {step === 0 && (
          <>
            {status?.mode === 'desktop' && <p>桌面版不需要密码，本机访问免登录</p>}
            {status?.passwordSet ? (
              <p>访问密码已设置，可以继续。</p>
            ) : (
              <>
                {status?.mode === 'desktop' && (
                  <Checkbox
                    checked={addPassword}
                    disabled={busy}
                    onChange={(event) => setAddPassword(event.target.checked)}
                    label="也设置一个访问密码"
                  />
                )}
                {(passwordRequired || addPassword) && <PasswordForm setup onSuccess={() => move(1)} onBusyChange={setBusy} />}
              </>
            )}
          </>
        )}
        {step === 1 && draft && (
          <fieldset disabled={busy || loading} className={styles.fields}>
            <LlmPresetPicker
              baseUrl={draft.llm.baseUrl}
              disabled={busy || loading}
              onPick={(preset) => {
                setError('')
                setDiscoveryMessage('')
                setDraft({ ...draft, llm: applyLlmPreset(draft.llm, preset) })
              }}
            />
            <Field label="端点地址">
              <Input
                type="url"
                value={draft.llm.baseUrl}
                placeholder="https://api.deepseek.com"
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
                placeholder={draft.llm.apiKeySet ? '已保存，留空不改' : '可留空'}
                onChange={(event) => setApiKey(event.target.value)}
                name="apiKey"
                spellCheck={false}
              />
            </Field>
            <div className={styles.actions}>
              <Button variant="secondary" type="button" onClick={() => void discover()}>
                {busy ? '正在发现…' : '发现模型'}
              </Button>
              <Button
                variant="secondary"
                type="button"
                disabled={probingLlm || !draft.llm.baseUrl.trim() || !draft.llm.defaultModel}
                onClick={() => void testConnectivity()}
              >
                {probingLlm ? '测试中…' : '测试连通性'}
              </Button>
            </div>
            <Field label="默认模型">
              <Select
                value={draft.llm.defaultModel}
                onChange={(event) => {
                  setProbeMessage(null)
                  setDraft({ ...draft, llm: { ...draft.llm, defaultModel: event.target.value } })
                }}
                name="draftllmdefaultModel"
                autoComplete="off"
                spellCheck={false}
              >
                <option value="">请选择模型</option>
                {modelOptions.map((model) => (
                  <option key={model}>{model}</option>
                ))}
              </Select>
            </Field>
            {probeMessage && <InlineAlert tone={probeMessage.ok ? 'success' : 'danger'}>{probeMessage.text}</InlineAlert>}
            {discoveryMessage && <p role="status">{discoveryMessage}</p>}
            <p className={styles.hint}>这是给 AI 岗位开会用的模型。选一家，或自己填任何兼容 OpenAI 的地址，再填写服务要求的密钥。</p>
          </fieldset>
        )}
        {step === 2 && (
          <>
            {sysCheck &&
              (sysCheck.git.found ? (
                <InlineAlert tone="success">
                  已检测到本机 Git（v{sysCheck.git.version ?? '可用'}），编码工位支持独立的 Git Worktree 分支隔离与 Diff 审阅。
                </InlineAlert>
              ) : (
                <InlineAlert tone="warning">
                  <span>未检测到本机 Git：不装也能正常开圆桌会议，但编码任务只能原地执行、没有分支隔离与 Diff 回退。</span>
                  <a href={GIT_DOWNLOAD_URL} target="_blank" rel="noreferrer">
                    前往下载 Git →
                  </a>
                </InlineAlert>
              ))}
            <p className={styles.hint}>会实际调用本机三家 CLI 的模型检查登录，可能需要十几秒或更久。</p>
            {detecting && (
              <div role="status">
                <progress aria-label="执行者检测进度" />
                <p>正在检测安装与登录状态，已等待 {elapsed} 秒…</p>
              </div>
            )}
            {detectError && <InlineAlert tone="danger">{detectError}</InlineAlert>}
            <Button variant="secondary" disabled={detecting} onClick={() => void detectExecutors()}>
              重新检测
            </Button>
            <div>
              {executorIds.map((id) => {
                const info = executors.find((executor) => executor.id === id)
                return (
                  <article className={styles.executor} key={id}>
                    <div className={styles.executorHeading}>
                      <h3>{executorNames[id]}</h3>
                      {draft && (
                        <Checkbox
                          checked={draft.executors[id].enabled}
                          disabled={busy}
                          onChange={(event) =>
                            setDraft({
                              ...draft,
                              executors: { ...draft.executors, [id]: { ...draft.executors[id], enabled: event.target.checked } },
                            })
                          }
                          label="启用"
                        />
                      )}
                    </div>
                    <div className={styles.executorStatus}>
                      <StatusBadge tone={info?.found ? 'success' : 'neutral'}>
                        {detecting ? '检测中…' : info?.found ? '已找到' : detected ? '未找到' : '尚未检测'}
                      </StatusBadge>
                      <span className="tabular">版本：{info?.version || '—'}</span>
                      <StatusBadge tone={info?.loggedIn === true ? 'success' : 'neutral'}>
                        登录：
                        {detecting
                          ? '检测中'
                          : info?.loggedIn === true
                            ? info.loginProbe === 'local'
                              ? '找到本地凭据'
                              : '已登录'
                            : info?.loggedIn === false
                              ? info.loginProbe === 'local'
                                ? '未找到凭据'
                                : '未登录'
                              : '未确认'}
                      </StatusBadge>
                    </div>
                    {info?.error && <InlineAlert tone="danger">{info.error}</InlineAlert>}
                    {info?.loggedIn !== true && (
                      <p className={styles.hint}>
                        登录命令：<code>{loginCommands[id]}</code>
                      </p>
                    )}
                  </article>
                )
              })}
            </div>
            {detected && !executors.some((executor) => executor.found) && <p role="status">没有执行者，会议结论只能变成人工待办</p>}
            <p className={styles.hint}>启用开关在点击“下一步”时保存。</p>
          </>
        )}
        {step === 3 && (
          <Field label="公司介绍与共同背景">
            <Textarea
              rows={12}
              maxLength={200000}
              value={company}
              disabled={busy || loading}
              placeholder={'公司做什么：\n产品：\n用户：\n当前阶段：\n红线：'}
              onChange={(event) => setCompany(event.target.value)}
              name="company"
              autoComplete="off"
            />
          </Field>
        )}
        {step === 4 && (
          <>
            <p>
              已有 <span className="tabular">{personas.length}</span> 个岗位和 <span className="tabular">{templates.length}</span>{' '}
              个团队模板
            </p>
            <ul className={styles.templates}>
              {templates.map((template) => (
                <li key={template.id}>
                  <strong>{template.name}</strong>
                  <p>{template.description}</p>
                </li>
              ))}
            </ul>
            <Checkbox
              checked={seedDemo}
              disabled={busy}
              onChange={(event) => setSeedDemo(event.target.checked)}
              label="完成后同时生成一间示例圆桌房间（直观查看多岗位交锋、收敛决议与行动项）"
            />
            <p className={styles.hint}>可以到团队页查看和调整岗位，也可以直接新建房间开始讨论。</p>
          </>
        )}
        {error && <InlineAlert tone="danger">{error}</InlineAlert>}
        <footer className={styles.actions}>
          <Button variant="ghost" disabled={step === 0 || busy} onClick={() => move(step - 1)}>
            上一步
          </Button>
          {!passwordRequired && (
            <Button variant="secondary" disabled={busy} onClick={() => void next(true)}>
              跳过
            </Button>
          )}
          {!passwordRequired && (
            <Button variant="primary" disabled={busy || loading || (step > 0 && step < 4 && !draft)} onClick={() => void next()}>
              {busy ? '正在处理…' : step === 4 ? '完成' : '下一步'}
            </Button>
          )}
        </footer>
      </Panel>
    </main>
  )
}
