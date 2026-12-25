// 插件管理（v0.2 设计第 10 节 + v0.4 第 5 节）：支持本机文件夹、Git 远程仓库与官方内置行业包安装 / 更新 / 启停 / 卸载，
// 刷新注册表，把插件声明的 MCP 服务器同步进每家公司的清单，并提供"预置目录"给导入接口用。
import type { McpStore } from '@roundtable/core/executor/mcp'
import {
  applyPlugins,
  BUNDLED_PLUGINS,
  BUILTIN_SOURCE_ID,
  builtinCatalog,
  clonePluginRepo,
  collectSecretRefs,
  getBundledPlugin,
  parsePluginGitSpec,
  pluginMcpServers,
  summarizePlugin,
  type CloneDeps,
  type GitPluginSpec,
  type InstalledPlugin,
  type PluginInstallSource,
  type PluginStore,
  type PluginSummary,
  type PresetCatalog,
} from '@roundtable/core/plugins/index'
import type { Registries } from '@roundtable/core/registry/index'

export type PluginView = PluginSummary & {
  secretRefs: string[]
  installSource?: PluginInstallSource
}

export type BundledPluginItem = {
  id: string
  name: string
  version: string
  author?: string
  description: string
  personas: number
  templates: number
  workflows: number
  installed: boolean
}

export class PluginError extends Error {
  constructor(
    readonly code: 'plugin_not_found' | 'install_failed' | 'invalid_input',
    message: string,
  ) {
    super(message)
    this.name = 'PluginError'
  }
}

export type PluginManagerDeps = {
  store: PluginStore
  registries: Registries
  /** 当前所有公司的 MCP 清单；刷新时逐家同步 */
  companyMcpStores: () => McpStore[]
  cloneDeps?: CloneDeps
  log?: (line: string) => void
}

export class PluginManager {
  private plugins: InstalledPlugin[] = []
  private readonly log: (line: string) => void

  constructor(private readonly deps: PluginManagerDeps) {
    this.log = deps.log ?? (() => {})
  }

  list(): PluginView[] {
    return this.plugins.map((p) => this.view(p))
  }

  bundledList(): BundledPluginItem[] {
    const installedIds = new Set(this.plugins.map((p) => p.manifest.id))
    return BUNDLED_PLUGINS.map((m) => ({
      id: m.id,
      name: m.name,
      version: m.version,
      author: m.author,
      description: m.description,
      personas: m.provides.personaPacks.reduce((acc, p) => acc + p.personas.length, 0),
      templates: m.provides.personaPacks.reduce((acc, p) => acc + p.templates.length, 0),
      workflows: m.provides.workflowPresets.length,
      installed: installedIds.has(m.id),
    }))
  }

  get(id: string): InstalledPlugin | undefined {
    return this.plugins.find((p) => p.manifest.id === id)
  }

  private view(p: InstalledPlugin): PluginView {
    return { ...summarizePlugin(p), secretRefs: collectSecretRefs(p.manifest), installSource: p.installSource }
  }

  /** 重新读盘、登记注册表、同步各公司的 MCP 清单 */
  async refresh(): Promise<void> {
    this.plugins = await this.deps.store.list()
    applyPlugins(this.plugins, this.deps.registries)
    for (const mcp of this.deps.companyMcpStores()) await this.syncCompany({ mcp })
    const enabled = this.plugins.filter((p) => p.enabled).length
    if (this.plugins.length > 0) this.log(`插件：已安装 ${this.plugins.length} 个，启用 ${enabled} 个`)
  }

  /** 把插件的 MCP 服务器同步进一家公司（新建公司时也调） */
  async syncCompany(rt: { mcp: McpStore }): Promise<void> {
    for (const p of this.plugins) await rt.mcp.syncPluginServers(p.manifest.id, p.enabled ? pluginMcpServers(p.manifest) : [])
    await rt.mcp.prunePluginServers(this.plugins.map((p) => p.manifest.id))
  }

  private async installFromGitSpec(spec: GitPluginSpec, replace?: boolean): Promise<InstalledPlugin> {
    const { pluginDir, cleanup } = await clonePluginRepo(spec, this.deps.cloneDeps)
    try {
      return await this.deps.store.installFromDir(pluginDir, {
        replace,
        source: { kind: 'git', source: spec.source, url: spec.url, ...(spec.subdir ? { subdir: spec.subdir } : {}) },
      })
    } finally {
      await cleanup()
    }
  }

  async install(sourceInput: string, opts: { replace?: boolean } = {}): Promise<PluginView> {
    const raw = sourceInput.trim()
    if (!raw) throw new PluginError('invalid_input', '请给出插件路径或 Git 仓库地址')

    let installed: InstalledPlugin
    try {
      if (raw.startsWith('bundled:')) {
        const bundledId = raw.slice('bundled:'.length).trim()
        const manifest = getBundledPlugin(bundledId)
        if (!manifest) throw new Error(`没有找到官方扩展包：${bundledId}`)
        installed = await this.deps.store.installManifest(manifest, {
          replace: opts.replace,
          source: { kind: 'bundled', id: manifest.id },
        })
      } else {
        const gitSpec = parsePluginGitSpec(raw)
        if (gitSpec) {
          installed = await this.installFromGitSpec(gitSpec, opts.replace)
        } else {
          installed = await this.deps.store.installFromDir(raw, { replace: opts.replace, source: { kind: 'local' } })
        }
      }
    } catch (e) {
      throw new PluginError('install_failed', (e as Error).message)
    }

    await this.refresh()
    const p = this.get(installed.manifest.id)
    this.log(`已安装插件「${installed.manifest.name}」（${installed.manifest.id} ${installed.manifest.version}）`)
    return this.view(p ?? installed)
  }

  /** 重新拉取远程 Git 或官方内置扩展包的最新版本并覆盖安装（保留原有启停状态） */
  async updateRemote(id: string): Promise<PluginView> {
    const cur = this.get(id)
    if (!cur) throw new PluginError('plugin_not_found', '没有这个插件')
    if (cur.installSource.kind === 'git') {
      return this.install(cur.installSource.source, { replace: true })
    }
    if (cur.installSource.kind === 'bundled') {
      return this.install(`bundled:${cur.installSource.id}`, { replace: true })
    }
    throw new PluginError('invalid_input', '该插件来自本机目录，请在上方勾选“覆盖安装”后重新安装')
  }

  async setEnabled(id: string, enabled: boolean): Promise<PluginView> {
    if (!this.get(id)) throw new PluginError('plugin_not_found', '没有这个插件')
    await this.deps.store.setEnabled(id, enabled)
    await this.refresh()
    return this.view(this.get(id)!)
  }

  async remove(id: string): Promise<void> {
    if (!this.get(id)) throw new PluginError('plugin_not_found', '没有这个插件')
    await this.deps.store.remove(id)
    await this.refresh()
    this.log(`已卸载插件 ${id}`)
  }

  /** 内置预置 + 启用插件的预置 */
  catalog(): PresetCatalog {
    const out = builtinCatalog()
    for (const p of this.plugins) {
      if (!p.enabled) continue
      const source = p.manifest.id
      for (const pack of p.manifest.provides.personaPacks) out.personaPacks.push({ source, pack })
      for (const preset of p.manifest.provides.workflowPresets) out.workflowPresets.push({ source, preset })
      p.manifest.provides.knowledgePresets.forEach((preset, index) => out.knowledgePresets.push({ source, index, preset }))
    }
    return out
  }

  static readonly BUILTIN = BUILTIN_SOURCE_ID
}
