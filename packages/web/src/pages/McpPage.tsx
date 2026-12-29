import {
  PageHeader,
  Panel,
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
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { describeError } from '../api/errors'
import type { McpProbedTool, McpServer, McpTransport } from '../api/types'
import { useMcpStore, type McpInput } from '../stores/mcp'
import { useSecretsStore } from '../stores/secrets'
import styles from './McpPage.module.css'

function parseKeyValueLines(
  raw: string,
  sep: '=' | ':',
  label: string,
  keyPattern: RegExp,
  patternError: string,
): { ok: true; record: Record<string, string> } | { ok: false; error: string } {
  const entries: [string, string][] = []
  for (const line of raw.split(/\r?\n/).filter((l) => l.trim())) {
    const idx = line.indexOf(sep)
    const key = idx > 0 ? line.slice(0, idx).trim() : ''
    if (idx < 1 || !key || !keyPattern.test(key)) {
      return { ok: false, error: patternError }
    }
    if (entries.some(([k]) => k.toLowerCase() === key.toLowerCase())) {
      return { ok: false, error: `${label} ${key} 重复，请合并后保存。` }
    }
    entries.push([key, line.slice(idx + 1).trimStart()])
  }
  return { ok: true, record: Object.fromEntries(entries) }
}

function McpEditor({ server, onClose }: { server?: McpServer; onClose: () => void }) {
  const [name, setName] = useState(server?.name ?? '')
  const [transport, setTransport] = useState<McpTransport>(server?.transport ?? 'stdio')
  const [command, setCommand] = useState(server?.command ?? '')
  const [args, setArgs] = useState(server?.args.join('\n') ?? '')
  const [url, setUrl] = useState(server?.url ?? '')
  const [headers, setHeaders] = useState(
    Object.entries(server?.headers ?? {})
      .map(([k, v]) => `${k}: ${v}`)
      .join('\n'),
  )
  const [env, setEnv] = useState(
    Object.entries(server?.env ?? {})
      .map(([key, value]) => `${key}=${value}`)
      .join('\n'),
  )
  const [allowInDiscussion, setAllowInDiscussion] = useState(Boolean(server?.allowInDiscussion))
  const [whitelistMode, setWhitelistMode] = useState<'all' | 'selected'>(server?.allowedDiscussionTools !== undefined ? 'selected' : 'all')
  const [selectedTools, setSelectedTools] = useState<string[]>(server?.allowedDiscussionTools ?? [])
  const [manualToolInput, setManualToolInput] = useState('')
  const [probedTools, setProbedTools] = useState<McpProbedTool[]>([])
  const [probing, setProbing] = useState(false)
  const [probeSummary, setProbeSummary] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { secrets, error: secretsError, loading: secretsLoading } = useSecretsStore()
  const active = useRef(true)
  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [])

  function buildDraftInput(): { ok: true; input: McpInput } | { ok: false; error: string } {
    if (!name.trim()) return { ok: false, error: '请填写工具名称。' }
    if (transport === 'stdio' && !command.trim()) return { ok: false, error: '本地命令模式下命令不能为空。' }
    if (transport === 'http' && !url.trim()) return { ok: false, error: '远程模式下请填写 http:// 或 https:// 地址。' }

    const parsedEnv = parseKeyValueLines(
      env,
      '=',
      '环境变量',
      /^[A-Za-z_][A-Za-z0-9_]*$/,
      '环境变量须每行一个 KEY=VALUE，变量名只能包含字母、数字、下划线且不能以数字开头。',
    )
    if (!parsedEnv.ok) return parsedEnv

    const parsedHeaders = parseKeyValueLines(
      headers,
      ':',
      '请求头',
      /^[A-Za-z0-9-]+$/,
      '请求头须每行一个 Header-Name: Value，名称只能包含字母、数字与连字符。',
    )
    if (!parsedHeaders.ok) return parsedHeaders

    const cleanSelected = [...new Set(selectedTools.map((t) => t.trim()).filter(Boolean))]
    return {
      ok: true,
      input: {
        name: name.trim(),
        transport,
        command: transport === 'stdio' ? command.trim() : '',
        args: transport === 'stdio' ? args.split(/\r?\n/).filter((line) => line.length > 0) : [],
        url: transport === 'http' ? url.trim() : null,
        headers: transport === 'http' ? parsedHeaders.record : {},
        env: transport === 'stdio' ? parsedEnv.record : {},
        allowInDiscussion,
        allowedDiscussionTools: whitelistMode === 'selected' ? cleanSelected : null,
      },
    }
  }

  async function handleProbe() {
    if (probing || busy) return
    const built = buildDraftInput()
    if (!built.ok) {
      setError(built.error)
      return
    }
    setProbing(true)
    setError('')
    setProbeSummary('')
    try {
      const res = await useMcpStore.getState().probe({ id: server?.id, draft: built.input })
      if (!active.current) return
      setProbedTools(res.tools)
      setProbeSummary(`连通成功（${res.durationMs}ms），共发现 ${res.tools.length} 个工具`)
    } catch (cause) {
      if (active.current) setError(describeError(cause))
    } finally {
      if (active.current) setProbing(false)
    }
  }

  function addManualTool() {
    const clean = manualToolInput.trim()
    if (!clean) return
    if (!selectedTools.includes(clean)) {
      setSelectedTools((prev) => [...prev, clean])
    }
    setManualToolInput('')
  }

  async function save(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    const built = buildDraftInput()
    if (!built.ok) {
      setError(built.error)
      return
    }
    setBusy(true)
    setError('')
    try {
      if (server) await useMcpStore.getState().update(server.id, built.input)
      else await useMcpStore.getState().create(built.input)
      if (active.current) onClose()
    } catch (cause) {
      if (active.current) setError(describeError(cause))
    } finally {
      if (active.current) setBusy(false)
    }
  }

  const allKnownToolNames = [...new Set([...probedTools.map((t) => t.name), ...selectedTools])]
  const canSubmit = name.trim().length > 0 && (transport === 'http' ? url.trim().length > 0 : command.trim().length > 0)

  return (
    <Panel className={styles.editor}>
      <form onSubmit={(event) => void save(event)}>
        <h2>{server ? '编辑工具' : '新建工具'}</h2>
        <fieldset disabled={busy}>
          <Field label="名称">
            <Input required value={name} onChange={(event) => setName(event.target.value)} name="name" autoComplete="off" />
          </Field>
          <Field label="传输方式">
            <Select name="transport" value={transport} onChange={(e) => setTransport(e.target.value as McpTransport)}>
              <option value="stdio">本地命令（stdio 子进程）</option>
              <option value="http">远程服务（Streamable HTTP / SSE 自动协商）</option>
            </Select>
          </Field>
          {transport === 'stdio' ? (
            <>
              <Field label="命令">
                <Input
                  required
                  value={command}
                  onChange={(event) => setCommand(event.target.value)}
                  placeholder="npx"
                  name="command"
                  autoComplete="off"
                  spellCheck={false}
                />
              </Field>
              <Field label="参数（每行一个）">
                <Textarea
                  rows={3}
                  value={args}
                  onChange={(event) => setArgs(event.target.value)}
                  placeholder="-y&#10;@modelcontextprotocol/server-github"
                  name="args"
                  autoComplete="off"
                  spellCheck={false}
                />
              </Field>
              <Field label="环境变量（每行 KEY=VALUE）" error={error.startsWith('环境变量') ? error : undefined}>
                <Textarea
                  rows={4}
                  value={env}
                  onChange={(event) => setEnv(event.target.value)}
                  placeholder="GITHUB_PERSONAL_ACCESS_TOKEN=$secret:GITHUB_TOKEN"
                  name="env"
                  autoComplete="off"
                  spellCheck={false}
                />
              </Field>
            </>
          ) : (
            <>
              <Field label="远程 MCP 地址（URL）">
                <Input
                  required
                  value={url}
                  onChange={(event) => setUrl(event.target.value)}
                  placeholder="https://mcp.example.com/mcp 或 https://mcp.example.com/sse"
                  name="url"
                  autoComplete="off"
                  spellCheck={false}
                />
              </Field>
              <Field label="HTTP 请求头（每行 Header-Name: Value，可选）" error={error.startsWith('请求头') ? error : undefined}>
                <Textarea
                  rows={3}
                  value={headers}
                  onChange={(event) => setHeaders(event.target.value)}
                  placeholder="Authorization: Bearer $secret:MCP_TOKEN"
                  name="headers"
                  autoComplete="off"
                  spellCheck={false}
                />
              </Field>
            </>
          )}

          <div className={styles.probeBar}>
            <Button variant="secondary" size="sm" type="button" disabled={probing || !canSubmit} onClick={() => void handleProbe()}>
              {probing ? '正在连接探测…' : '探测连接与工具列表'}
            </Button>
            {probeSummary && <span className={styles.probeOk}>✓ {probeSummary}</span>}
          </div>

          <Switch
            checked={allowInDiscussion}
            onChange={() => setAllowInDiscussion((v) => !v)}
            label="允许圆桌开会讨论期直接调用（仅建议开放无写副作用的只读查询工具）"
          />

          {allowInDiscussion && (
            <div className={styles.whitelistBox}>
              <Field label="讨论期工具开放范围">
                <Select
                  name="whitelistMode"
                  value={whitelistMode}
                  onChange={(e) => {
                    const nextMode = e.target.value as 'all' | 'selected'
                    setWhitelistMode(nextMode)
                    if (nextMode === 'selected' && selectedTools.length === 0 && probedTools.length > 0) {
                      setSelectedTools(probedTools.map((t) => t.name))
                    }
                  }}
                >
                  <option value="all">允许该 MCP 的全部工具</option>
                  <option value="selected">仅允许白名单内勾选的只读工具（推荐）</option>
                </Select>
              </Field>

              {whitelistMode === 'selected' && (
                <div className={styles.whitelistTools}>
                  {allKnownToolNames.length === 0 ? (
                    <p className={styles.muted}>请先点击上方「探测连接与工具列表」拉取工具，或在下方手动添加允许的工具名。</p>
                  ) : (
                    <div className={styles.toolGrid}>
                      {allKnownToolNames.map((toolName) => {
                        const meta = probedTools.find((t) => t.name === toolName)
                        const checked = selectedTools.includes(toolName)
                        return (
                          <label key={toolName} className={styles.toolCheckItem}>
                            <Checkbox
                              checked={checked}
                              onChange={(e) =>
                                setSelectedTools((prev) => (e.target.checked ? [...prev, toolName] : prev.filter((x) => x !== toolName)))
                              }
                              label={toolName}
                            />
                            {meta?.description && <span className={styles.toolDesc}>{meta.description}</span>}
                          </label>
                        )
                      })}
                    </div>
                  )}
                  <div className={styles.manualAddRow}>
                    <Input
                      value={manualToolInput}
                      onChange={(e) => setManualToolInput(e.target.value)}
                      placeholder="手动输入工具名（如 search_issues）"
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          addManualTool()
                        }
                      }}
                    />
                    <Button size="sm" variant="secondary" type="button" onClick={addManualTool}>
                      添加
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}

          <p className={styles.muted}>
            环境变量或请求头可写 <code>$secret:NAME</code>（如 <code>Bearer $secret:API_KEY</code>）引用密钥；当前公司密钥：
            {secretsLoading ? '正在加载…' : secrets.map((secret) => secret.name).join('、') || '暂无'}
          </p>
          {secretsError && (
            <InlineAlert tone="danger">
              密钥列表加载失败：{secretsError}
              <Button variant="secondary" type="button" onClick={() => void useSecretsStore.getState().load()}>
                重试
              </Button>
            </InlineAlert>
          )}
          {error && <InlineAlert tone="danger">{error}</InlineAlert>}
          <div className={styles.actions}>
            <Button variant="primary" type="submit" disabled={!canSubmit}>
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

export function McpPage() {
  const { servers, loading, error, load } = useMcpStore()
  const [editing, setEditing] = useState<McpServer | 'new' | null>(null)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState('')
  const [cardProbes, setCardProbes] = useState<Record<string, string>>({})

  useEffect(() => {
    void load()
    void useSecretsStore.getState().load()
  }, [load])

  async function act(server: McpServer, action: 'toggle' | 'toggleDiscussion' | 'remove' | 'probe') {
    if (busy || (action === 'remove' && !window.confirm(`删除工具“${server.name}”？`))) return
    setBusy(true)
    setActionError('')
    try {
      if (action === 'toggle') await useMcpStore.getState().update(server.id, { enabled: !server.enabled })
      else if (action === 'toggleDiscussion')
        await useMcpStore.getState().update(server.id, { allowInDiscussion: !server.allowInDiscussion })
      else if (action === 'probe') {
        const res = await useMcpStore.getState().probe({ id: server.id })
        setCardProbes((prev) => ({
          ...prev,
          [server.id]: `✓ 连通（${res.durationMs}ms · ${res.tools.length} 个工具：${res.tools
            .slice(0, 5)
            .map((t) => t.name)
            .join('、')}${res.tools.length > 5 ? '…' : ''}）`,
        }))
      } else await useMcpStore.getState().remove(server.id)
    } catch (cause) {
      setActionError(describeError(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className={styles.page}>
      <PageHeader
        title="工具"
        description="登记本地 stdio 或远程 HTTP / SSE MCP 服务器：自动挂载给编码工位（Claude Code、Codex、OpenCode、Gemini CLI、Qwen Code）；开启「圆桌开会可用」并配置只读白名单后，AI 岗位也能在会议讨论中现场查询。"
        actions={
          <Button
            variant={editing !== null ? 'secondary' : 'primary'}
            icon={<Icon name="plus" />}
            type="button"
            disabled={busy || !!editing}
            onClick={() => setEditing('new')}
          >
            新建工具
          </Button>
        }
      />
      {error && (
        <InlineAlert tone="danger">
          {error}
          <Button variant="secondary" type="button" disabled={loading} onClick={() => void load()}>
            重新加载
          </Button>
        </InlineAlert>
      )}
      {actionError && <InlineAlert tone="danger">{actionError}</InlineAlert>}
      {loading && (
        <p className={styles.muted} role="status">
          正在加载工具…
        </p>
      )}
      <div className={styles.content}>
        <Panel className={styles.list}>
          {!loading && !error && !servers.length && (
            <EmptyState title="暂无工具" description="登记本地命令或远程 URL 型 MCP 服务器，让编码工位与圆桌岗位使用所需工具。" />
          )}
          {servers.map((server) => {
            const isHttp = server.transport === 'http'
            const summaryLine = isHttp ? (server.url ?? '') : [server.command, ...server.args].join(' ')
            const whitelistCount = server.allowedDiscussionTools?.length
            return (
              <article key={server.id} className={styles.card}>
                <div className={styles.row}>
                  <strong>{server.name}</strong>
                  <StatusBadge>{isHttp ? 'HTTP/SSE' : 'stdio'}</StatusBadge>
                  <StatusBadge>
                    {server.source?.kind === 'plugin' ? '插件' : server.source?.kind === 'builtin' ? '内置' : '自建'}
                  </StatusBadge>
                  {server.allowInDiscussion && server.enabled && (
                    <StatusBadge tone="info">
                      {whitelistCount !== undefined ? `圆桌白名单 (${whitelistCount})` : '圆桌全部工具'}
                    </StatusBadge>
                  )}
                  <Switch
                    aria-label={`允许圆桌开会调用 ${server.name}`}
                    checked={Boolean(server.allowInDiscussion)}
                    disabled={busy || !!editing || !server.enabled}
                    onChange={() => void act(server, 'toggleDiscussion')}
                    label="圆桌开会可用"
                  />
                  <Switch
                    aria-label={`启用 ${server.name}`}
                    checked={server.enabled}
                    disabled={busy || !!editing}
                    onChange={() => void act(server, 'toggle')}
                    label="启用"
                  />
                </div>
                <div>
                  <p className={styles.command} title={summaryLine}>
                    <code>{summaryLine}</code>
                  </p>
                  {cardProbes[server.id] && <p className={styles.probeOk}>{cardProbes[server.id]}</p>}
                </div>
                <div className={styles.actions}>
                  <Button variant="ghost" size="sm" type="button" disabled={busy || !!editing} onClick={() => void act(server, 'probe')}>
                    探测
                  </Button>
                  {server.source?.kind === 'plugin' ? (
                    <span className={styles.muted}>插件提供</span>
                  ) : (
                    <>
                      <Button variant="secondary" size="sm" type="button" disabled={busy || !!editing} onClick={() => setEditing(server)}>
                        编辑
                      </Button>
                      <Button
                        variant="danger"
                        size="sm"
                        type="button"
                        disabled={busy || !!editing}
                        onClick={() => void act(server, 'remove')}
                      >
                        删除
                      </Button>
                    </>
                  )}
                </div>
              </article>
            )
          })}
        </Panel>
        {editing && (
          <McpEditor
            key={editing === 'new' ? 'new' : editing.id}
            server={editing === 'new' ? undefined : editing}
            onClose={() => setEditing(null)}
          />
        )}
      </div>
    </section>
  )
}
