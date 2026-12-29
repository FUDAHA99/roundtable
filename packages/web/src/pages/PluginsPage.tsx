import { PageHeader, Panel, EmptyState, StatusBadge, Button, Checkbox, Field, InlineAlert, Input, Switch } from '../components/ui'
import { useEffect, useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { describeError } from '../api/errors'
import type { PluginView } from '../api/types'
import { useShell } from '../components/shell/ShellContext'
import { DirectoryPickerButton } from '../components/DirectoryPickerButton'
import { usePluginsStore } from '../stores/plugins'
import styles from './PluginsPage.module.css'

function Provides({ plugin }: { plugin: PluginView }) {
  const { provides } = plugin
  const groups: [string, string[]][] = [
    ['执行者', provides.executors.map((item) => item.name)],
    ['MCP 服务器', provides.mcpServers.map((item) => item.name)],
    ['岗位包', provides.personaPacks.map((item) => `${item.name}（${item.personas} 岗位 / ${item.templates} 模板）`)],
    ['工作流预置', provides.workflowPresets],
    ['知识来源预置', provides.knowledgePresets.map((item) => item.name)],
    ['通知渠道', provides.notifiers.map((item) => item.name)],
  ]
  return (
    <details>
      <summary>查看提供的扩展</summary>
      <table className={styles.provides}>
        <caption className={styles.srOnly}>插件提供的扩展</caption>
        <tbody>
          {groups.map(([label, names]) => (
            <tr key={label}>
              <th scope="row">
                {label} <span className="tabular">{names.length}</span>
              </th>
              <td>{names.join('、') || '无'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  )
}

function sourceBadgeLabel(plugin: PluginView): string {
  if (plugin.installSource?.kind === 'git') return 'Git 仓库'
  if (plugin.installSource?.kind === 'bundled') return '官方扩展'
  return '本机目录'
}

export function PluginsPage() {
  const { plugins, bundled, loading, error, load, loadBundled, install, updateRemote, setEnabled, remove } = usePluginsStore()
  const { onToast: setToast } = useShell()
  const [dir, setDir] = useState('')
  const [replace, setReplace] = useState(false)
  const [busy, setBusy] = useState(false)
  const [installError, setInstallError] = useState('')
  const [actionError, setActionError] = useState('')

  useEffect(() => {
    void load()
    void loadBundled()
  }, [load, loadBundled])

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy || !dir.trim()) return
    setBusy(true)
    setInstallError('')
    try {
      const installed = await install(dir.trim(), replace)
      setDir('')
      setReplace(false)
      setToast(`已安装插件「${installed.name}」`)
    } catch (cause) {
      setInstallError(describeError(cause))
    } finally {
      setBusy(false)
    }
  }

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

  const installedIds = new Set(plugins.map((p) => p.id))

  return (
    <section className={styles.page}>
      <PageHeader
        title="插件"
        description="管理所有公司共享的扩展包、执行者与工作流预置。执行者与 MCP 类插件会在本机执行命令，请只安装信任的来源。"
      />

      <Panel title="安装插件">
        <form className={styles.install} onSubmit={(event) => void submit(event)}>
          <Field
            label="本地文件夹路径或 Git 仓库地址"
            hint="支持本机文件夹绝对路径、https:// 仓库地址、github:owner/repo 简写及 #子目录（例如 github:org/repo#pack-a）。"
            error={installError || undefined}
          >
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <Input
                required
                value={dir}
                disabled={busy}
                onChange={(event) => setDir(event.target.value)}
                placeholder="github:owner/repo#subdir 、 https://... 或本机插件文件夹完整路径"
                name="dir"
                autoComplete="off"
                spellCheck={false}
              />
              <DirectoryPickerButton
                currentPath={dir.startsWith('http') || dir.startsWith('github:') ? '' : dir}
                disabled={busy}
                onPick={(picked) => setDir(picked)}
              />
            </div>
          </Field>
          <div className={styles.row}>
            <Checkbox checked={replace} disabled={busy} onChange={(event) => setReplace(event.target.checked)} label="覆盖已安装同名插件" />
            <Button variant="primary" busy={busy} type="submit" disabled={busy || loading || !dir.trim()}>
              安装
            </Button>
          </div>
        </form>
      </Panel>

      {bundled.length > 0 && (
        <Panel title="官方精选行业扩展包">
          <p className={styles.muted}>
            安装后可前往<Link to="/team">团队页</Link>导入该行业岗位与会议模板，或在<Link to="/workflows">工作流页</Link>
            从预置创建行业流程。
          </p>
          <div className={styles.bundledGrid}>
            {bundled.map((item) => {
              const isInstalled = item.installed || installedIds.has(item.id)
              return (
                <article key={item.id} className={styles.bundledCard}>
                  <div className={styles.row}>
                    <h3>{item.name}</h3>
                    <StatusBadge tone={isInstalled ? 'success' : 'neutral'}>{isInstalled ? '已安装' : `v${item.version}`}</StatusBadge>
                  </div>
                  <p className={styles.muted}>{item.description}</p>
                  <div className={styles.bundledFooter}>
                    <span className={styles.muted}>
                      {item.personas} 个岗位 · {item.templates} 个模板 · {item.workflows} 个工作流
                    </span>
                    {!isInstalled && (
                      <Button
                        size="sm"
                        variant="secondary"
                        type="button"
                        disabled={busy || loading}
                        onClick={() =>
                          void action(async () => {
                            await install(`bundled:${item.id}`)
                            setToast(`已安装「${item.name}」，可前往团队页导入岗位包`)
                          })
                        }
                      >
                        一键安装
                      </Button>
                    )}
                  </div>
                </article>
              )
            })}
          </div>
        </Panel>
      )}

      {error && (
        <InlineAlert tone="danger">
          {error}
          <Button variant="secondary" disabled={loading || busy} onClick={() => void load()}>
            重新加载
          </Button>
        </InlineAlert>
      )}
      {actionError && <InlineAlert tone="danger">{actionError}</InlineAlert>}
      {loading && <p role="status">正在加载插件…</p>}

      <Panel title="已安装插件" className={styles.list}>
        {!loading && !error && !plugins.length && (
          <EmptyState title="尚未安装插件" description="可从上方官方精选行业包一键安装，或输入 Git 仓库地址 / 本机插件文件夹安装。" />
        )}
        {plugins.map((plugin) => (
          <article className={styles.card} key={plugin.id}>
            <div className={styles.row}>
              <h2>{plugin.name}</h2>
              <span className="tabular">{plugin.version}</span>
              <StatusBadge tone={plugin.enabled ? 'success' : 'neutral'}>{plugin.enabled ? '已启用' : '已停用'}</StatusBadge>
              <StatusBadge tone="neutral">{sourceBadgeLabel(plugin)}</StatusBadge>
              {plugin.author && <span className={styles.muted}>{plugin.author}</span>}
              <div className={styles.cardActions}>
                <Switch
                  aria-label={`启用 ${plugin.name}`}
                  checked={plugin.enabled}
                  disabled={busy || loading}
                  onChange={(event) => void action(() => setEnabled(plugin.id, event.target.checked))}
                  label="启用"
                />
                {(plugin.installSource?.kind === 'git' || plugin.installSource?.kind === 'bundled') && (
                  <Button
                    size="sm"
                    variant="secondary"
                    type="button"
                    disabled={busy || loading}
                    onClick={() =>
                      void action(async () => {
                        await updateRemote(plugin.id)
                        setToast(`已更新「${plugin.name}」`)
                      })
                    }
                  >
                    {plugin.installSource.kind === 'git' ? '拉取更新' : '重装内置版'}
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="danger"
                  disabled={busy || loading}
                  onClick={() => {
                    if (window.confirm(`卸载插件“${plugin.name}”？`)) void action(() => remove(plugin.id))
                  }}
                >
                  卸载
                </Button>
              </div>
            </div>
            <p>{plugin.description}</p>
            {plugin.installSource?.kind === 'git' && <p className={styles.muted}>来源：{plugin.installSource.source}</p>}
            {!!plugin.secretRefs.length && (
              <InlineAlert tone="warning">
                这个插件用到密钥：{plugin.secretRefs.join(', ')}，请到<Link to="/secrets">密钥页</Link>设置
              </InlineAlert>
            )}
            <Provides plugin={plugin} />
          </article>
        ))}
      </Panel>
    </section>
  )
}
