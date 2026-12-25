// 插件整目录存储；启停状态单独持久化，替换插件时保留启停选择。
import { cp, lstat, mkdir, readdir, readFile, realpath, rm, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { z } from 'zod'
import { writeAtomic } from '../store.js'
import { isValidPluginId, parseManifest, type PluginManifest } from './manifest.js'

export const PluginInstallSourceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('local') }),
  z.object({ kind: z.literal('bundled'), id: z.string().min(1) }),
  z.object({ kind: z.literal('git'), source: z.string().min(1), url: z.string().min(1), subdir: z.string().optional() }),
])
export type PluginInstallSource = z.infer<typeof PluginInstallSourceSchema>

export type InstalledPlugin = {
  manifest: PluginManifest
  dir: string
  enabled: boolean
  installedAt: string
  installSource: PluginInstallSource
}

const StateSchema = z.object({ disabled: z.array(z.string()).default([]) })

function isEnoent(e: unknown): boolean {
  return (e as NodeJS.ErrnoException)?.code === 'ENOENT'
}

function contains(parent: string, child: string): boolean {
  const path = relative(parent, child)
  return path === '' || (!isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`))
}

export class PluginStore {
  readonly root: string
  private readonly now: () => Date
  private readonly warn: (m: string) => void

  constructor(root: string, opts: { now?: () => Date; warn?: (m: string) => void } = {}) {
    this.root = resolve(root)
    this.now = opts.now ?? (() => new Date())
    this.warn = opts.warn ?? ((m) => console.warn(m))
  }

  pluginsDir(): string {
    return join(this.root, 'plugins')
  }

  private dirOf(id: string): string {
    if (!isValidPluginId(id)) throw new Error(`插件 id 不合法：${id}`)
    return join(this.pluginsDir(), id)
  }

  private async readState(): Promise<z.infer<typeof StateSchema>> {
    try {
      return StateSchema.parse(JSON.parse(await readFile(join(this.pluginsDir(), 'state.json'), 'utf8')))
    } catch (e) {
      if (isEnoent(e)) return { disabled: [] }
      // 状态损坏不能退回全部启用，否则会意外启用用户停用的插件。
      throw new Error('插件启停状态 state.json 读取失败', { cause: e })
    }
  }

  private async writeState(disabled: string[]): Promise<void> {
    await mkdir(this.pluginsDir(), { recursive: true })
    await writeAtomic(join(this.pluginsDir(), 'state.json'), JSON.stringify({ disabled: [...new Set(disabled)].sort() }, null, 2) + '\n')
  }

  async list(): Promise<InstalledPlugin[]> {
    let entries
    try {
      entries = await readdir(this.pluginsDir(), { withFileTypes: true })
    } catch (e) {
      if (isEnoent(e)) return []
      throw e
    }
    const plugins: InstalledPlugin[] = []
    for (const entry of entries) {
      if (!entry.isDirectory() || !isValidPluginId(entry.name)) continue
      try {
        const plugin = await this.get(entry.name)
        if (plugin) plugins.push(plugin)
        else this.warn(`插件 ${entry.name} 缺少 plugin.json，已跳过`)
      } catch (e) {
        this.warn(`插件 ${entry.name} 读取失败，已跳过：${(e as Error).message}`)
      }
    }
    return plugins.sort((a, b) => a.manifest.id.localeCompare(b.manifest.id))
  }

  async get(id: string): Promise<InstalledPlugin | undefined> {
    if (!isValidPluginId(id)) return undefined
    const dir = this.dirOf(id)
    let raw: string
    try {
      const info = await lstat(dir)
      if (!info.isDirectory()) throw new Error(`插件目录不合法：${id}`)
      raw = await readFile(join(dir, 'plugin.json'), 'utf8')
    } catch (e) {
      if (isEnoent(e)) return undefined
      throw e
    }
    const result = parseManifest(raw)
    if (!result.ok) throw new Error(`plugin.json 不合法：${result.errors.join('；')}`)
    if (result.manifest.id !== id) throw new Error(`plugin.json 的 id 与目录名不一致：${id}`)
    // 安装时写独立时间戳，避免资源或清单编辑改变安装时间；兼容手动放入的目录。
    let installedAt: string
    try {
      installedAt = (await readFile(join(dir, '.installed'), 'utf8')).trim()
    } catch (e) {
      if (!isEnoent(e)) throw e
      installedAt = (await stat(join(dir, 'plugin.json'))).mtime.toISOString()
    }
    let installSource: PluginInstallSource = { kind: 'local' }
    try {
      const parsedSource = PluginInstallSourceSchema.safeParse(JSON.parse(await readFile(join(dir, '.source.json'), 'utf8')))
      if (parsedSource.success) installSource = parsedSource.data
    } catch (e) {
      if (!isEnoent(e)) this.warn(`插件 ${id} 的 .source.json 损坏，按本地来源处理`)
    }
    const state = await this.readState()
    return { manifest: result.manifest, dir, enabled: !state.disabled.includes(id), installedAt, installSource }
  }

  async installFromDir(dir: string, opts: { replace?: boolean; source?: PluginInstallSource } = {}): Promise<InstalledPlugin> {
    const source = await realpath(dir)
    const result = parseManifest(await readFile(join(source, 'plugin.json'), 'utf8'))
    if (!result.ok) throw new Error(`plugin.json 不合法：${result.errors.join('；')}`)
    const target = this.dirOf(result.manifest.id)
    await mkdir(this.pluginsDir(), { recursive: true })
    const realTarget = join(await realpath(this.pluginsDir()), result.manifest.id)
    // 在删除前拒绝来源与目标重叠，防止自我覆盖或递归复制。
    if (contains(source, realTarget) || contains(realTarget, source)) throw new Error('插件安装来源与目标目录不能重叠')
    const existing = await lstat(target).catch((e: unknown) => {
      if (isEnoent(e)) return undefined
      throw e
    })
    if (existing && !opts.replace) throw new Error(`插件已存在：${result.manifest.id}`)
    const state = await this.readState()
    if (existing) await rm(target, { recursive: true, force: true })
    await cp(source, target, {
      recursive: true,
      filter: (src) => src === source || !src.split(/[\\/]/).includes('.git'),
    })
    const installedAt = this.now().toISOString()
    const installSource: PluginInstallSource = opts.source ?? { kind: 'local' }
    await writeAtomic(join(target, '.installed'), installedAt + '\n')
    await writeAtomic(join(target, '.source.json'), JSON.stringify(installSource, null, 2) + '\n')
    return { manifest: result.manifest, dir: target, enabled: !state.disabled.includes(result.manifest.id), installedAt, installSource }
  }

  async installManifest(manifest: PluginManifest, opts: { replace?: boolean; source?: PluginInstallSource } = {}): Promise<InstalledPlugin> {
    const checked = parseManifest(manifest)
    if (!checked.ok) throw new Error(`plugin.json 不合法：${checked.errors.join('；')}`)
    const target = this.dirOf(checked.manifest.id)
    await mkdir(this.pluginsDir(), { recursive: true })
    const existing = await lstat(target).catch((e: unknown) => {
      if (isEnoent(e)) return undefined
      throw e
    })
    if (existing && !opts.replace) throw new Error(`插件已存在：${checked.manifest.id}`)
    const state = await this.readState()
    if (existing) await rm(target, { recursive: true, force: true })
    await mkdir(target, { recursive: true })
    const installedAt = this.now().toISOString()
    const installSource: PluginInstallSource = opts.source ?? { kind: 'bundled', id: checked.manifest.id }
    await writeAtomic(join(target, 'plugin.json'), JSON.stringify(checked.manifest, null, 2) + '\n')
    await writeAtomic(join(target, '.installed'), installedAt + '\n')
    await writeAtomic(join(target, '.source.json'), JSON.stringify(installSource, null, 2) + '\n')
    return { manifest: checked.manifest, dir: target, enabled: !state.disabled.includes(checked.manifest.id), installedAt, installSource }
  }

  async remove(id: string): Promise<boolean> {
    const dir = this.dirOf(id)
    const state = await this.readState()
    let removed = true
    try {
      await rm(dir, { recursive: true })
    } catch (e) {
      if (!isEnoent(e)) throw e
      removed = false
    }
    if (state.disabled.includes(id)) await this.writeState(state.disabled.filter((item) => item !== id))
    return removed
  }

  async setEnabled(id: string, enabled: boolean): Promise<InstalledPlugin> {
    const plugin = await this.get(id)
    if (!plugin) throw new Error(`插件不存在：${id}`)
    const state = await this.readState()
    const disabled = state.disabled.filter((item) => item !== id)
    if (!enabled) disabled.push(id)
    await this.writeState(disabled)
    return { ...plugin, enabled }
  }
}
