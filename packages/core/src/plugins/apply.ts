// 把已安装、已启用的声明式插件登记进注册表（v0.2 设计 10.2 / 10.4）：
//   executors → 声明式适配器；notifiers → 通知器定义；mcpServers 由公司的 McpStore.syncPluginServers 接（每家公司可单独启停）；
//   personaPacks / workflowPresets / knowledgePresets 是"导入用的预置"，不进注册表，按需读 manifest。
import { createDeclarativeAdapter } from '../executor/adapters/declarative.js'
import type { ResolvedMcpServer } from '../executor/mcp.js'
import type { Registries } from '../registry/index.js'
import type { RegistrySource } from '../registry/types.js'
import { qualifiedId, type PluginManifest } from './manifest.js'
import type { InstalledPlugin } from './store.js'

export function pluginSource(pluginId: string): RegistrySource {
  return { kind: 'plugin', pluginId }
}

/** 撤掉某个插件（或全部插件）在各注册表里的条目 */
export function clearPlugin(regs: Registries, pluginId?: string): void {
  const hit = (s: RegistrySource) => s.kind === 'plugin' && (pluginId === undefined || s.pluginId === pluginId)
  for (const reg of [regs.executors, regs.knowledgeLoaders, regs.triggers, regs.workflowSteps, regs.notifiers]) {
    for (const item of reg.list()) if (hit(item.source)) reg.unregister(item.id)
  }
}

export function applyPlugin(plugin: InstalledPlugin, regs: Registries): void {
  const m = plugin.manifest
  clearPlugin(regs, m.id)
  if (!plugin.enabled) return
  for (const ex of m.provides.executors) {
    const id = qualifiedId(m.id, ex.id)
    regs.executors.register(
      {
        id,
        name: ex.name,
        adapter: createDeclarativeAdapter(id, ex),
        command: ex.command,
        timeoutMinutes: ex.timeoutMinutes,
        source: pluginSource(m.id),
      },
      { replace: true },
    )
  }
  for (const n of m.provides.notifiers) {
    regs.notifiers.register(
      { id: qualifiedId(m.id, n.id), name: n.name, type: n.type, url: n.url, template: n.template, source: pluginSource(m.id) },
      { replace: true },
    )
  }
}

/** 全量刷新：先清掉所有插件条目，再按启用状态登记 */
export function applyPlugins(plugins: InstalledPlugin[], regs: Registries): void {
  clearPlugin(regs)
  for (const p of plugins) applyPlugin(p, regs)
}

/** 插件声明的 MCP 服务器，转成公司清单里的条目形状（env 里的 $secret 引用原样保留，运行时再解） */
export function pluginMcpServers(manifest: PluginManifest): Array<Omit<ResolvedMcpServer, 'env'> & { env: Record<string, string> }> {
  return manifest.provides.mcpServers.map((s) => ({
    id: qualifiedId(manifest.id, s.id),
    name: s.name,
    command: s.command,
    args: s.args,
    env: s.env,
  }))
}

/** 界面用的插件概览：提供了什么，各多少 */
export function summarizePlugin(plugin: InstalledPlugin) {
  const m = plugin.manifest
  return {
    id: m.id,
    name: m.name,
    version: m.version,
    author: m.author,
    description: m.description,
    enabled: plugin.enabled,
    installedAt: plugin.installedAt,
    provides: {
      executors: m.provides.executors.map((e) => ({ id: qualifiedId(m.id, e.id), name: e.name, command: e.command })),
      mcpServers: m.provides.mcpServers.map((s) => ({ id: qualifiedId(m.id, s.id), name: s.name })),
      personaPacks: m.provides.personaPacks.map((p) => ({
        id: p.id,
        name: p.name,
        personas: p.personas.length,
        templates: p.templates.length,
      })),
      workflowPresets: m.provides.workflowPresets.map((w) => w.name),
      knowledgePresets: m.provides.knowledgePresets.map((k) => ({ kind: k.kind, name: k.name })),
      notifiers: m.provides.notifiers.map((n) => ({ id: qualifiedId(m.id, n.id), name: n.name, type: n.type })),
    },
  }
}
export type PluginSummary = ReturnType<typeof summarizePlugin>
