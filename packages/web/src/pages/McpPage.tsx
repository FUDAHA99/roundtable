import { PageHeader, Panel, EmptyState, Icon, Button, Field, InlineAlert, Input, StatusBadge, Switch, Textarea } from '../components/ui'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { describeError } from '../api/errors'
import type { McpServer } from '../api/types'
import { useMcpStore, type McpInput } from '../stores/mcp'
import { useSecretsStore } from '../stores/secrets'
import styles from './McpPage.module.css'

function McpEditor({ server, onClose }: { server?: McpServer; onClose: () => void }) {
  const [name, setName] = useState(server?.name ?? '')
  const [command, setCommand] = useState(server?.command ?? '')
  const [args, setArgs] = useState(server?.args.join('\n') ?? '')
  const [env, setEnv] = useState(Object.entries(server?.env ?? {}).map(([key, value]) => `${key}=${value}`).join('\n'))
  const [allowInDiscussion, setAllowInDiscussion] = useState(Boolean(server?.allowInDiscussion))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { secrets, error: secretsError, loading: secretsLoading } = useSecretsStore()
  const active = useRef(true)
  useEffect(() => { active.current = true; return () => { active.current = false } }, [])
  async function save(event: FormEvent) {
    event.preventDefault()
    if (busy || !name.trim() || !command.trim()) return
    const entries: [string, string][] = []
    for (const line of env.split(/\r?\n/).filter((line) => line.trim())) {
      const separator = line.indexOf('=')
      const key = line.slice(0, separator).trim()
      if (separator < 1 || !key || /\s/.test(key)) { setError('环境变量须每行一个 KEY=VALUE，变量名不能包含空白。'); return }
      if (entries.some(([name]) => name === key)) { setError(`环境变量 ${key} 重复，请合并后保存。`); return }
      entries.push([key, line.slice(separator + 1)])
    }
    const input: McpInput = { name: name.trim(), command: command.trim(), args: args.split(/\r?\n/).filter((line) => line.length > 0), env: Object.fromEntries(entries), allowInDiscussion }
    setBusy(true); setError('')
    try {
      if (server) await useMcpStore.getState().update(server.id, input)
      else await useMcpStore.getState().create(input)
      if (active.current) onClose()
    } catch (cause) { if (active.current) setError(describeError(cause)) }
    finally { if (active.current) setBusy(false) }
  }
  return <Panel className={styles.editor}><form onSubmit={(event) => void save(event)}>
    <h2>{server ? '编辑工具' : '新建工具'}</h2>
    <fieldset disabled={busy}>
      <Field label="名称"><Input required value={name} onChange={(event) => setName(event.target.value)} name="name" autoComplete="off" /></Field>
      <Field label="命令"><Input required value={command} onChange={(event) => setCommand(event.target.value)} name="command" autoComplete="off" spellCheck={false} /></Field>
      <Field label="参数（每行一个）"><Textarea rows={4} value={args} onChange={(event) => setArgs(event.target.value)} name="args" autoComplete="off" spellCheck={false} /></Field>
      <Field label="环境变量（每行 KEY=VALUE）" error={error.startsWith('环境变量') ? error : undefined}><Textarea rows={5} value={env} onChange={(event) => setEnv(event.target.value)} placeholder="API_KEY=$secret:API_KEY" name="env" autoComplete="off" spellCheck={false} /></Field>
      <Switch checked={allowInDiscussion} onChange={() => setAllowInDiscussion((v) => !v)} label="允许圆桌开会讨论期直接调用（仅建议只读查询工具）" />
      <p className={styles.muted}>值可写 $secret:NAME 引用密钥；当前公司的密钥：{secretsLoading ? '正在加载…' : secrets.map((secret) => secret.name).join('、') || '暂无'}</p>
      {secretsError && <InlineAlert tone="danger">密钥列表加载失败：{secretsError}<Button variant="secondary" type="button" onClick={() => void useSecretsStore.getState().load()}>重试</Button></InlineAlert>}
      {error && <InlineAlert tone="danger">{error}</InlineAlert>}
      <div className={styles.actions}><Button variant="primary" type="submit" disabled={!name.trim() || !command.trim()}>{busy ? '正在保存…' : '保存'}</Button><Button variant="ghost" type="button" onClick={onClose}>取消</Button></div>
    </fieldset>
  </form></Panel>
}

export function McpPage() {
  const { servers, loading, error, load } = useMcpStore()
  const [editing, setEditing] = useState<McpServer | 'new' | null>(null)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState('')
  useEffect(() => { void load(); void useSecretsStore.getState().load() }, [load])
  async function act(server: McpServer, action: 'toggle' | 'toggleDiscussion' | 'remove') {
    if (busy || (action === 'remove' && !window.confirm(`删除工具“${server.name}”？`))) return
    setBusy(true); setActionError('')
    try {
      if (action === 'toggle') await useMcpStore.getState().update(server.id, { enabled: !server.enabled })
      else if (action === 'toggleDiscussion') await useMcpStore.getState().update(server.id, { allowInDiscussion: !server.allowInDiscussion })
      else await useMcpStore.getState().remove(server.id)
    } catch (cause) { setActionError(describeError(cause)) }
    finally { setBusy(false) }
  }
  return <section className={styles.page}>
    <PageHeader title="工具" description="这里登记的 MCP 服务器默认交给编码工位执行者（Claude Code、Codex、Qwen Code）；勾选「圆桌开会可用」后，在座 AI 岗位也能在讨论时直接调用查询。" actions={<><Button variant={editing !== null ? "secondary" : "primary"} icon={<Icon name="plus" />} type="button" disabled={busy || !!editing} onClick={() => setEditing('new')}>新建工具</Button></>} />
    {error && <InlineAlert tone="danger">{error}<Button variant="secondary" type="button" disabled={loading} onClick={() => void load()}>重新加载</Button></InlineAlert>}
    {actionError && <InlineAlert tone="danger">{actionError}</InlineAlert>}
    {loading && <p className={styles.muted} role="status">正在加载工具…</p>}
    <div className={styles.content}><Panel className={styles.list}>
      {!loading && !error && !servers.length && <EmptyState title="暂无工具" description="登记 MCP 服务器，让任务执行者使用需要的工具。" />}
      {servers.map((server) => <article key={server.id} className={styles.card}>
        <div className={styles.row}><strong>{server.name}</strong><StatusBadge>{server.source?.kind === 'plugin' ? '插件' : server.source?.kind === 'builtin' ? '内置' : '自建'}</StatusBadge>{server.allowInDiscussion && server.enabled && <StatusBadge tone="info">圆桌可用</StatusBadge>}<Switch aria-label={`允许圆桌开会调用 ${server.name}`} checked={Boolean(server.allowInDiscussion)} disabled={busy || !!editing || !server.enabled} onChange={() => void act(server, 'toggleDiscussion')} label="圆桌开会可用" /><Switch aria-label={`启用 ${server.name}`} checked={server.enabled} disabled={busy || !!editing} onChange={() => void act(server, 'toggle')} label="启用" /></div>
        <p className={styles.command} title={[server.command, ...server.args].join(' ')}><code>{[server.command, ...server.args].join(' ')}</code></p>
        {server.source?.kind === 'plugin' ? <p className={styles.muted}>插件提供，只能启停。</p> : <div className={styles.actions}><Button variant="secondary" type="button" disabled={busy || !!editing} onClick={() => setEditing(server)}>编辑</Button><Button variant="danger" type="button" disabled={busy || !!editing} onClick={() => void act(server, 'remove')}>删除</Button></div>}
      </article>)}
    </Panel>{editing && <McpEditor key={editing === 'new' ? 'new' : editing.id} server={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} />}</div>
  </section>
}
