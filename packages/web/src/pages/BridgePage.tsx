import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { CONNECTION_SECRET_KEYS, PLATFORM_LABELS, type BridgeConnection, type Platform } from '../api/types'
import { describeError } from '../api/errors'
import { bridgeCredentialErrors, bridgeSecretNames } from '../lib/bridgeSecrets'
import { useBridgeStore } from '../stores/bridge'
import { useCompanyStore } from '../stores/company'
import { useSecretsStore } from '../stores/secrets'
import { useShell } from '../components/shell/ShellContext'
import { BridgeHealth } from '../components/BridgeHealth'
import {
  Button,
  Checkbox,
  Dialog,
  EmptyState,
  Field,
  InlineAlert,
  Input,
  PageHeader,
  Panel,
  Select,
  StatusBadge,
  Switch,
} from '../components/ui'
import styles from './BridgePage.module.css'

const secretLabels: Record<string, string> = {
  appId: 'App ID',
  appSecret: 'App Secret',
  botId: 'Bot ID',
  botSecret: 'Secret',
  botToken: 'Bot Token',
}
const permissions: { name: string; note?: string }[] = [
  { name: 'im:message.group_at_msg:readonly' },
  { name: 'im:message:send_as_bot' },
  { name: 'im:chat.members:read' },
  { name: 'im:message.p2p_msg:readonly', note: '私聊机器人时需要' },
  { name: 'im:message.group_msg', note: '可选' },
]

function ConnectionEditor({ connection, onClose }: { connection?: BridgeConnection; onClose(): void }) {
  const [platform, setPlatform] = useState<Platform>(connection?.platform ?? 'feishu')
  const [name, setName] = useState(connection?.name ?? '')
  const [names, setNames] = useState(() =>
    bridgeSecretNames(connection?.platform ?? 'feishu', useBridgeStore.getState().connections, connection),
  )
  /** 新建时密钥名定下来了没有：密钥库读完自动挑过一次，或者用户在「高级」里改过。定下来后不再自动改（保存时自己写入的密钥不能让名字变成 _2） */
  const [namesPicked, setNamesPicked] = useState(false)
  const [values, setValues] = useState<Record<string, string>>({})
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [advanced, setAdvanced] = useState(false)
  const [mode, setMode] = useState(connection?.inboundMode ?? 'mention')
  const [domain, setDomain] = useState(connection?.domain ?? 'feishu')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { secrets, loading: secretsLoading, error: secretsError, load } = useSecretsStore()
  const { onToast } = useShell()
  const devFake = useBridgeStore((s) => s.devFake)
  /** 这个对话框打开后密钥库读完过一次。打开那一刻 store 里可能是空列表或旧列表，不能拿它挑名字、判断「已保存」 */
  const [secretsFresh, setSecretsFresh] = useState(false)
  useEffect(() => {
    void load().finally(() => setSecretsFresh(true))
  }, [load])
  const secretsReady = secretsFresh && !secretsLoading && !secretsError
  // 新建连接：密钥库读完后挑一次默认名，避开已有的同名密钥（读完之前「保存」和密钥名输入框都是禁用的）。
  // 用 layout effect：在「保存」变成可点之前（绘制前）就把名字换好
  useLayoutEffect(() => {
    if (connection || namesPicked || !secretsReady) return
    setNames(
      bridgeSecretNames(
        platform,
        useBridgeStore.getState().connections,
        undefined,
        secrets.map((s) => s.name),
      ),
    )
    setNamesPicked(true)
  }, [connection, namesPicked, secretsReady, secrets, platform])
  async function save(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    if (platform !== 'fake' && !(secretsReady && (connection || namesPicked))) return
    const errors = bridgeCredentialErrors(
      platform,
      names,
      values,
      secrets.map((s) => s.name),
    )
    if (!name.trim()) errors.name = '请填写连接名称'
    setFieldErrors(errors)
    if (Object.keys(errors).length) {
      if (Object.keys(errors).some((key) => key.endsWith('Name'))) setAdvanced(true)
      return
    }
    setBusy(true)
    setError('')
    try {
      const secretNames = Object.fromEntries(CONNECTION_SECRET_KEYS[platform].map((key) => [key, names[key].trim()]))
      const changedValues = CONNECTION_SECRET_KEYS[platform].filter((key) => values[key]?.trim())
      for (const key of changedValues) await useSecretsStore.getState().set(secretNames[key], values[key].trim())
      const input = {
        name: name.trim(),
        secretNames,
        inboundMode: platform === 'feishu' || platform === 'telegram' ? mode : ('mention' as const),
        ...(platform === 'feishu' ? { domain } : {}),
      }
      let reconnect = false
      if (connection) {
        // 只发改动过的字段：凭据名或域名一变，后端会断开重连；只改名字不该打断正在用的长连接
        const same = (a: Record<string, string>, b: Record<string, string>) =>
          JSON.stringify(
            Object.entries(a)
              .filter(([, v]) => v)
              .sort(),
          ) ===
          JSON.stringify(
            Object.entries(b)
              .filter(([, v]) => v)
              .sort(),
          )
        const patch: Parameters<ReturnType<typeof useBridgeStore.getState>['update']>[1] = {}
        if (input.name !== connection.name) patch.name = input.name
        if (input.inboundMode !== connection.inboundMode) patch.inboundMode = input.inboundMode
        if (platform === 'feishu' && domain !== (connection.domain ?? 'feishu')) patch.domain = domain
        if (!same(secretNames, connection.secretNames)) patch.secretNames = secretNames
        if (Object.keys(patch).length > 0) await useBridgeStore.getState().update(connection.id, patch)
        reconnect = connection.enabled && changedValues.length > 0
        // 只换了密钥的值：后端不会自己重连，这里让它用新凭据重连一次（connect 会先断开旧连接）
        if (reconnect && !patch.secretNames && !patch.domain) await useBridgeStore.getState().connect(connection.id)
      } else await useBridgeStore.getState().create({ ...input, platform, enabled: false })
      onClose()
      if (reconnect) onToast('凭据已更新，正在重新连接')
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      open
      onClose={() => {
        if (!busy) onClose()
      }}
      title={connection ? '编辑群聊连接' : '新建群聊连接'}
      description={
        platform === 'feishu'
          ? '填飞书开放平台「凭证与基础信息」里的 App ID 和 App Secret，圆桌会加密保存在本公司的密钥库里。'
          : platform === 'wecom'
            ? '填企业微信「智能机器人 → API 模式」里的 Bot ID 和 Secret，圆桌会加密保存在本公司的密钥库里。'
            : platform === 'telegram'
              ? '填 Telegram @BotFather 生成的 HTTP API Bot Token，零审核免公网 IP 直连，密钥将加密保存在本公司密钥库。'
              : '测试平台不需要凭据。'
      }
    >
      <form className={styles.form} noValidate onSubmit={(e) => void save(e)}>
        <fieldset disabled={busy}>
          <Field label="平台">
            <Select
              name="platform"
              value={platform}
              disabled={!!connection}
              onChange={(e) => {
                const p = e.target.value as Platform
                setPlatform(p)
                setNamesPicked(false)
                setNames(
                  bridgeSecretNames(
                    p,
                    useBridgeStore.getState().connections,
                    undefined,
                    secrets.map((s) => s.name),
                  ),
                )
                setValues({})
                setFieldErrors({})
                setMode('mention')
              }}
            >
              <option value="telegram">Telegram（推荐独立开发者 · 免审核）</option>
              <option value="feishu">飞书</option>
              <option value="wecom">企业微信</option>
              {(devFake || platform === 'fake') && <option value="fake">测试平台</option>}
            </Select>
          </Field>
          <Field label="名称" error={fieldErrors.name}>
            <Input
              name="name"
              autoComplete="off"
              required
              maxLength={60}
              value={name}
              onChange={(e) => {
                setName(e.target.value)
                setFieldErrors(({ name: _, ...rest }) => rest)
              }}
            />
          </Field>
          {CONNECTION_SECRET_KEYS[platform].map((key) => {
            const saved = secretsReady && secrets.some((s) => s.name === names[key]?.trim())
            return (
              <Field key={key} label={secretLabels[key]} required={!saved} error={fieldErrors[key]}>
                <Input
                  name={key}
                  type={key === 'appSecret' || key === 'botSecret' || key === 'botToken' ? 'password' : 'text'}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={
                    saved
                      ? '已保存，留空则不改'
                      : key === 'appId'
                        ? 'cli_ 开头的 App ID'
                        : key === 'botToken'
                          ? '例如 123456789:ABCdefGHIjklMNO...'
                          : `填写 ${secretLabels[key]}`
                  }
                  value={values[key] ?? ''}
                  onChange={(e) => {
                    setValues({ ...values, [key]: e.target.value })
                    setFieldErrors(({ [key]: _, ...rest }) => rest)
                  }}
                />
              </Field>
            )
          })}
          {platform !== 'fake' && (
            <details open={advanced} onToggle={(e) => setAdvanced(e.currentTarget.open)}>
              <summary>高级：密钥名</summary>
              <div className={styles.form}>
                <p className={styles.muted}>凭据会保存到下面的密钥名。改用已有名字会更新对应密钥，使用它的其他连接也会受影响。</p>
                {CONNECTION_SECRET_KEYS[platform].map((key) => (
                  <Field key={key} label={`${secretLabels[key]} 密钥名`} error={fieldErrors[`${key}Name`]}>
                    <Input
                      name={`${key}Name`}
                      list="bridge-secret-names"
                      autoComplete="off"
                      spellCheck={false}
                      required
                      disabled={!secretsReady}
                      value={names[key] ?? ''}
                      onChange={(e) => {
                        setNamesPicked(true)
                        setNames({ ...names, [key]: e.target.value })
                        setFieldErrors(({ [`${key}Name`]: _, [key]: __, ...rest }) => rest)
                      }}
                    />
                  </Field>
                ))}
                <datalist id="bridge-secret-names">
                  {secrets.map((s) => (
                    <option key={s.name} value={s.name} />
                  ))}
                </datalist>
              </div>
            </details>
          )}
          {secretsLoading && platform !== 'fake' && (
            <p role="status" className={styles.muted}>
              正在读取已保存的密钥名…
            </p>
          )}
          {secretsError && (
            <InlineAlert tone="danger" actions={<Button onClick={() => void load()}>重新加载密钥名</Button>}>
              {secretsError}
            </InlineAlert>
          )}
          {platform === 'feishu' && (
            <>
              <Field label="收哪些消息">
                <Select name="inboundMode" value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
                  <option value="mention">只收 @机器人 的消息</option>
                  <option value="all">群里所有人的消息</option>
                </Select>
              </Field>
              {mode === 'all' && (
                <InlineAlert tone="warning">需要「获取群组中所有消息」权限（im:message.group_msg），群内闲聊也会进入讨论。</InlineAlert>
              )}
              <Field label="域名">
                <Select name="domain" value={domain} onChange={(e) => setDomain(e.target.value as typeof domain)}>
                  <option value="feishu">飞书</option>
                  <option value="lark">Lark 国际版（实验性）</option>
                </Select>
              </Field>
            </>
          )}
          {platform === 'wecom' && <InlineAlert>企业微信只能收到 @机器人 的消息。</InlineAlert>}
          {platform === 'telegram' && (
            <>
              <Field label="群聊收哪些消息">
                <Select name="inboundMode" value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
                  <option value="mention">只收 @机器人、回复机器人或斜杠指令</option>
                  <option value="all">群里所有人的消息</option>
                </Select>
              </Field>
              {mode === 'all' && (
                <InlineAlert tone="info">
                  要在 Telegram 群里接收非 @ 消息，请在 @BotFather 发送 <code>/setprivacy</code> 将该机器人的 Group Privacy 设为{' '}
                  <strong>Disable</strong>（或把机器人设为群管理员）。
                </InlineAlert>
              )}
            </>
          )}
        </fieldset>
        {error && <InlineAlert tone="danger">{error}</InlineAlert>}
        <div className={styles.row}>
          <Button
            type="submit"
            variant="primary"
            busy={busy}
            disabled={platform !== 'fake' && !(secretsReady && (connection || namesPicked))}
          >
            保存连接
          </Button>
          <Button disabled={busy} onClick={onClose}>
            取消
          </Button>
        </div>
      </form>
    </Dialog>
  )
}

function Guide({ connection }: { connection: BridgeConnection }) {
  const companyId = useCompanyStore((s) => s.currentId)
  const key = `rt.bridge.guide.${companyId}.${connection.id}`
  const [checked, setChecked] = useState<number[]>(() => {
    try {
      const value: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
      return Array.isArray(value) ? value.filter((v): v is number => typeof v === 'number') : []
    } catch {
      return []
    }
  })
  const { onToast } = useShell()
  const steps =
    connection.platform === 'feishu'
      ? [
          <>
            加入或创建飞书企业 / 团队，在{' '}
            <a href="https://open.feishu.cn/app" target="_blank" rel="noreferrer">
              飞书开放平台
            </a>
            创建「企业自建应用」，添加「机器人」能力。
          </>,
          <>在「凭证与基础信息」复制 App ID 和 App Secret，填进这条连接的设置里（编辑）。</>,
          <>
            在「权限管理」开通以下权限。群成员权限用于读取姓名；想先私聊机器人试一遍，要开单聊消息权限；全部消息权限按需开通。
            <div className={styles.permissions}>
              {permissions.map((p) => (
                <div className={styles.row} key={p.name}>
                  <code>{p.name}</code>
                  {p.note && <span className={styles.muted}>{p.note}</span>}
                  <Button
                    size="sm"
                    onClick={() =>
                      void navigator.clipboard
                        .writeText(p.name)
                        .then(() => onToast('权限名已复制'))
                        .catch((e: unknown) => onToast(describeError(e), 'error'))
                    }
                  >
                    复制
                  </Button>
                </div>
              ))}
            </div>
          </>,
          <>
            <strong>先在这里打开「启用」（会自动连接），看到「已连接」，再去开放平台保存「使用长连接接收事件」。</strong>入口是「事件与回调
            → 事件配置」，保存后添加「接收消息v2.0」（im.message.receive_v1）。
          </>,
          <>
            外部客户群：在「应用发布 → 版本管理与发布 → 创建版本 → 版本详情 → 对外共享」打开「允许机器人被添加到外部群中使用」。需要企业 /
            团队认证，或个人实名认证（仅中国大陆）；开启「关联组织应用共享」后无法开启对外共享。
          </>,
          <>申请线上发布，由管理员在「工作台 → 应用审核」或飞书审批里通过。机器人能力发版后才生效；对外共享应用即使免审开发者也要审核。</>,
          <>
            用飞书<strong>客户端</strong>（网页版没有这个入口）打开群 →
            右上角「···」→「设置」→「群机器人」→「添加机器人」，搜索应用名。看不到入口：可能是群主限制了只有群主 /
            管理员能添加，或者这是外部群。最省事是自己新建一个群当群主。
          </>,
          <>
            进入圆桌房间的「群聊」标签生成绑定码，在<strong>飞书</strong>群里 @机器人 发送「绑定
            六位码」。也可以先私聊机器人发送，自己试一遍整个流程。
          </>,
        ]
      : connection.platform === 'wecom'
        ? [
            <>创建「智能机器人」，开启「API 模式」，选择「长连接」，获取 Bot ID 和 Secret。建议由企业超级管理员创建，方便识别成员。</>,
            <>
              通讯录超过 1000 人时，管理员需在「管理后台 → 安全与管理 → 管理工具 → 智能机器人 → 管理 → API模式管理」授权；1000
              人及以下默认与创建机器人权限一致。
            </>,
            <>设置可见范围，把机器人加入企业内部群。外部客户群目前不支持，客户需先成为企业成员。</>,
            <>
              把 Bot ID 和 Secret 填进这条连接的设置里（编辑），然后打开「启用」（会自动连接）。进入房间「群聊」生成绑定码，在
              <strong>企业微信</strong>群里 @机器人 发送「绑定 六位码」。
            </>,
          ]
        : connection.platform === 'telegram'
          ? [
              <>
                在 Telegram 搜索官方 <strong>@BotFather</strong>，发送 <code>/newbot</code> 按提示起名后复制返回的 HTTP API{' '}
                <strong>Bot Token</strong>。
              </>,
              <>
                点击本连接「编辑」填入 Bot Token
                并打开「启用」（无需公网地址，自动通过长轮询连接）。若只想用来手机远程拍板，打开上方「远程控场」，在私聊机器人窗口发送{' '}
                <code>绑定控场 六位码</code>（或 <code>/control 六位码</code>）即可。
              </>,
              <>
                若要把机器人拉进 Telegram 客户/团队群参与讨论：把机器人拉入群组，进入圆桌房间右侧「群聊」生成绑定码，在群里发送{' '}
                <code>/bind 六位码</code> 或 <code>@机器人 绑定 六位码</code>（如需接收全群非 @ 消息，在 @BotFather 用{' '}
                <code>/setprivacy</code> 关闭隐私模式）。
              </>,
            ]
          : [<>启用并连接测试平台，在房间「群聊」生成绑定码，再通过开发接口注入绑定消息。</>]
  return (
    <details className={styles.guide}>
      <summary>配置向导</summary>
      <ol>
        {steps.map((step, index) => (
          <li key={index}>
            <Checkbox
              label={`第 ${index + 1} 步已完成`}
              checked={checked.includes(index)}
              onChange={(e) => {
                const next = e.target.checked ? [...checked, index] : checked.filter((x) => x !== index)
                setChecked(next)
                try {
                  localStorage.setItem(key, JSON.stringify(next))
                } catch {
                  /* 本地清单不影响连接。 */
                }
              }}
            />
            <div>{step}</div>
          </li>
        ))}
      </ol>
    </details>
  )
}

export function BridgePage() {
  const companyId = useCompanyStore((s) => s.currentId)
  return <BridgePageContent key={companyId} />
}
function BridgePageContent() {
  const { connections, loading, error, load } = useBridgeStore()
  const [editing, setEditing] = useState<BridgeConnection | 'new' | null>(null)
  const [deleting, setDeleting] = useState<BridgeConnection | null>(null)
  const [controlCodes, setControlCodes] = useState<Record<string, { code: string; expiresAt: string }>>({})
  const [busy, setBusy] = useState('')
  const [actionError, setActionError] = useState('')
  const { onToast } = useShell()
  const newButton = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    void load()
  }, [load])
  async function act(id: string, operation: () => Promise<void>) {
    if (busy) return
    const wasDeleting = !!deleting
    setBusy(id)
    setActionError('')
    try {
      await operation()
      setDeleting(null)
      // 删掉的那行连同它的按钮都没了：焦点交给「新建连接」
      if (wasDeleting) window.setTimeout(() => newButton.current?.focus(), 0)
    } catch (cause) {
      setActionError(describeError(cause))
    } finally {
      setBusy('')
    }
  }
  return (
    <section className={styles.page}>
      <PageHeader
        title="群聊连接"
        description="通过 Telegram / 飞书 / 企业微信把外部群讨论接入圆桌，或私聊机器人手机远程拍板控场。"
        actions={
          <Button variant="primary" disabled={loading || !!error} onClick={() => setEditing('new')}>
            新建连接
          </Button>
        }
      />
      <div className={styles.limits}>
        <InlineAlert tone="info">
          <strong>Telegram（零审核极速接入）</strong>
          <p>找 @BotFather 一分钟获取 Bot Token 即可直连（支持私聊远程控场与外部群讨论，无需企业认证或公网服务器）。</p>
        </InlineAlert>
        <InlineAlert>
          <strong>飞书外部客户群</strong>
          <p>在应用版本里打开「允许机器人被添加到外部群中使用」，前提是企业 / 团队认证或个人实名认证。</p>
        </InlineAlert>
        <InlineAlert tone="warning">
          <strong>企业微信仅支持内部群</strong>
          <p>智能机器人只能加入企业内部群，外部客户群目前官方不支持；客户需要先成为你企业微信里的成员。</p>
        </InlineAlert>
      </div>
      <div className={styles.muted}>
        同一个飞书应用 / 企业微信机器人只能在一处启用，桌面版或服务器版二选一。
        <br />
        桌面版关着时收不到群消息：飞书约 7 小时内会重推，企业微信可能直接丢。要长期对客户开放，建议用服务器版常驻。
      </div>
      {error && (
        <InlineAlert tone="danger" actions={<Button onClick={() => void load()}>重新加载</Button>}>
          {error}
        </InlineAlert>
      )}
      {actionError && !deleting && <InlineAlert tone="danger">{actionError}</InlineAlert>}
      {loading && (
        <p role="status" className={styles.muted}>
          正在同步连接…
        </p>
      )}
      <Panel title="本公司的连接">
        {!loading && !error && !connections.length && (
          <EmptyState title="还没有群聊连接" description="新建一条连接，按配置向导完成平台设置，再到房间绑定群聊。" />
        )}
        {connections.map((c) => (
          <article key={c.id} className={styles.connection}>
            <div className={styles.row}>
              <h3>{c.name}</h3>
              <span className={styles.muted}>{PLATFORM_LABELS[c.platform]}</span>
              <BridgeHealth health={c.health} />
            </div>
            {c.health.detail && (
              <p className={styles.muted}>
                {/密钥/.test(c.health.detail) && /缺|未|没有|不存在|找不到/.test(c.health.detail)
                  ? `编辑这条连接，填入 ${c.platform === 'telegram' ? 'Bot Token' : c.platform === 'wecom' ? 'Bot ID 和 Secret' : 'App ID 和 App Secret'}`
                  : c.health.detail}
              </p>
            )}
            <p className={styles.muted}>
              最近收到消息：
              {c.health.lastEventAt ? (
                <time dateTime={c.health.lastEventAt}>{new Date(c.health.lastEventAt).toLocaleString('zh-CN')}</time>
              ) : (
                '本次启动后尚未收到'
              )}
            </p>
            <div className={styles.row}>
              <Switch
                label="启用"
                aria-label={`启用 ${c.name}`}
                checked={c.enabled}
                disabled={!!busy}
                onChange={(e) => void act(c.id, () => useBridgeStore.getState().update(c.id, { enabled: e.target.checked }))}
              />
              <Switch
                label="远程控场"
                aria-label={`开启 ${c.name} 远程控场`}
                checked={Boolean(c.remoteControl)}
                disabled={!!busy}
                onChange={(e) => void act(c.id, () => useBridgeStore.getState().update(c.id, { remoteControl: e.target.checked }))}
              />
              <Button
                disabled={!!busy || !c.enabled || ['connected', 'connecting', 'reconnecting'].includes(c.health.state)}
                title={!c.enabled ? '先打开「启用」' : undefined}
                onClick={() => {
                  if (
                    c.health.state === 'kicked' &&
                    !window.confirm('这个机器人正被另一处（桌面版或服务器版）使用。现在连接会把那边顶下线，确定吗？')
                  )
                    return
                  void act(c.id, () => useBridgeStore.getState().connect(c.id))
                }}
              >
                连接
              </Button>
              <Button
                disabled={!!busy || c.health.state === 'stopped'}
                onClick={() => void act(c.id, () => useBridgeStore.getState().disconnect(c.id))}
              >
                断开
              </Button>
              <Button disabled={!!busy} onClick={() => setEditing(c)}>
                编辑
              </Button>
              <Button
                variant="danger"
                disabled={!!busy}
                onClick={() => {
                  setActionError('')
                  setDeleting(c)
                }}
              >
                删除
              </Button>
            </div>
            {(c.remoteControl || c.controlChat) && (
              <div className={styles.guide}>
                <div className={styles.row}>
                  <strong>远程控场通道</strong>
                  {c.controlChat ? (
                    <>
                      <StatusBadge tone="success">已绑定控场私聊（账号 {c.controlChat.ownerUserId}）</StatusBadge>
                      <Button
                        size="sm"
                        disabled={!!busy}
                        onClick={() => void act(c.id, () => useBridgeStore.getState().unbindControlChat(c.id))}
                      >
                        解绑私聊
                      </Button>
                    </>
                  ) : (
                    <>
                      <StatusBadge tone="neutral">未绑定控场私聊</StatusBadge>
                      <Button
                        size="sm"
                        disabled={!!busy || !c.enabled}
                        title={!c.enabled ? '请先启用连接' : undefined}
                        onClick={() =>
                          void act(c.id, async () => {
                            const code = await useBridgeStore.getState().controlCode(c.id)
                            setControlCodes((prev) => ({ ...prev, [c.id]: code }))
                          })
                        }
                      >
                        生成控场私聊绑定码
                      </Button>
                    </>
                  )}
                </div>
                {controlCodes[c.id] && !c.controlChat && (
                  <InlineAlert
                    tone="info"
                    actions={
                      <Button
                        size="sm"
                        onClick={() =>
                          void navigator.clipboard
                            .writeText(`绑定控场 ${controlCodes[c.id]!.code}`)
                            .then(() => onToast('已复制控场绑定指令'))
                            .catch((err: unknown) => onToast(describeError(err), 'error'))
                        }
                      >
                        复制指令
                      </Button>
                    }
                  >
                    请在与该机器人的<strong>私聊</strong>窗口发送：<code>绑定控场 {controlCodes[c.id]!.code}</code>（10
                    分钟内有效，待办提醒只推送到私聊，绝不发往外部客户群）。
                  </InlineAlert>
                )}
                <details>
                  <summary>远程控场指令说明（仅绑定本人账号生效，非本人消息一律忽略指令）</summary>
                  <ul className={styles.muted}>
                    <li>
                      <code>状态</code> — 查看当前待回答工位、待审阅代码与待确认工作流短编号
                    </li>
                    <li>
                      <code>回答 #T1 用 Postgres</code> — 直接回复工位的提问并让它在原分支继续运行
                    </li>
                    <li>
                      <code>派发 全部</code> 或 <code>派发 1,3</code> — 将最新会议提取的行动项按沙箱档派给编码工位
                    </li>
                    <li>
                      <code>合并 #T1</code> / <code>丢弃 #T1</code> — 自动预检无冲突后远程合并或丢弃沙箱任务（全权限档任务禁止远程合并）
                    </li>
                    <li>
                      <code>继续 #W1</code> — 放行处于等待确认的工作流派发门或审阅门
                    </li>
                  </ul>
                </details>
              </div>
            )}
            <Guide connection={c} />
          </article>
        ))}
      </Panel>
      {editing && <ConnectionEditor connection={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} />}
      <Dialog
        open={!!deleting}
        onClose={() => {
          if (!busy) setDeleting(null)
        }}
        title="删除群聊连接"
        description={`删除「${deleting?.name ?? ''}」会解除它的所有群绑定，待发消息会作废。`}
      >
        {actionError && <InlineAlert tone="danger">{actionError}</InlineAlert>}
        <div className={styles.row}>
          <Button
            variant="danger"
            busy={!!busy}
            onClick={() => deleting && void act(deleting.id, () => useBridgeStore.getState().remove(deleting.id))}
          >
            删除连接
          </Button>
          <Button disabled={!!busy} onClick={() => setDeleting(null)}>
            取消
          </Button>
        </div>
      </Dialog>
    </section>
  )
}
