// 公司的 MCP 工具清单（v0.2 设计 8.3）：companies/<id>/tools/mcp.json。起 agent 时按适配器把启用的服务器传给 CLI；
// env 里的 "$secret:NAME" 在启动前从公司密钥库解出。三家传参写法以真机核实为准（K6），目前按各家文档：
//   Claude Code：--mcp-config <JSON 字符串> --strict-mcp-config
//   Codex：      -c mcp_servers.<id>.command=... -c mcp_servers.<id>.args=[...] -c mcp_servers.<id>.env={...}
//   OpenCode：   暂不支持（配置文件挂载方式待核实）
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { writeAtomic } from '../store.js'

const IsoDate = z.string().min(1)

export const McpSourceSchema = z.union([z.object({ kind: z.literal('builtin') }), z.object({ kind: z.literal('plugin'), pluginId: z.string().min(1) })])

export const McpServerSchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1, '名称不能为空').max(80),
  command: z.string().trim().min(1, '命令不能为空'),
  args: z.array(z.string()).default([]),
  /** 值可以是 "$secret:NAME"，启动时解出；键名按环境变量规则校验（zod 的 record 不校验键，用 refine） */
  env: z
    .record(z.string(), z.string())
    .default({})
    .refine((env) => Object.keys(env).every((k) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k)), '环境变量名只能是字母、数字、下划线，且不能以数字开头'),
  enabled: z.boolean().default(true),
  /** 是否允许圆桌讨论期的 AI 岗位直接调用该 MCP（默认 false，仅建议对无写副作用的只读查询类 MCP 开启） */
  allowInDiscussion: z.boolean().default(false),
  source: McpSourceSchema.optional(),
  createdAt: IsoDate,
  updatedAt: IsoDate,
})
export type McpServer = z.infer<typeof McpServerSchema>

export const McpServerInputSchema = McpServerSchema.omit({ id: true, createdAt: true, updatedAt: true, source: true })
/** 修改用的 schema 不能带默认值：partial 后默认值仍会填进来，把没传的 args / env 清空 */
export const McpServerPatchSchema = z.object({
  name: McpServerSchema.shape.name.optional(),
  command: McpServerSchema.shape.command.optional(),
  args: z.array(z.string()).optional(),
  env: z
    .record(z.string(), z.string())
    .refine((env) => Object.keys(env).every((k) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k)), '环境变量名只能是字母、数字、下划线，且不能以数字开头')
    .optional(),
  enabled: z.boolean().optional(),
  allowInDiscussion: z.boolean().optional(),
})

/** 已把 $secret: 解出、只含启用项的清单，交给适配器 */
export type ResolvedMcpServer = { id: string; name: string; command: string; args: string[]; env: Record<string, string> }

export const SECRET_REF_RE = /^\$secret:([A-Z][A-Z0-9_]*)$/

/** 把 env 里的 $secret:NAME 换成值；缺的密钥抛错，名字列在错误里 */
export function resolveSecretRefs(env: Record<string, string>, secrets: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {}
  const missing: string[] = []
  for (const [k, v] of Object.entries(env)) {
    const m = v.match(SECRET_REF_RE)
    if (!m) {
      out[k] = v
      continue
    }
    const val = secrets[m[1]!]
    if (val === undefined) missing.push(m[1]!)
    else out[k] = val
  }
  if (missing.length > 0) throw new Error(`缺少密钥：${missing.join(', ')}`)
  return out
}

/** 清单里引用到的密钥名（去重） */
export function secretRefsOf(servers: Pick<McpServer, 'env'>[]): string[] {
  const names = new Set<string>()
  for (const s of servers) for (const v of Object.values(s.env)) {
    const m = v.match(SECRET_REF_RE)
    if (m) names.add(m[1]!)
  }
  return [...names].sort()
}

// ---------- 各家 CLI 的传参 ----------

/** Claude Code：整份配置作为 JSON 字符串传给 --mcp-config，并用 --strict-mcp-config 只认这份 */
export function claudeMcpArgs(servers: ResolvedMcpServer[]): string[] {
  if (servers.length === 0) return []
  const mcpServers: Record<string, { command: string; args: string[]; env?: Record<string, string> }> = {}
  for (const s of servers) mcpServers[mcpKey(s)] = { command: s.command, args: s.args, ...(Object.keys(s.env).length > 0 ? { env: s.env } : {}) }
  return ['--mcp-config', JSON.stringify({ mcpServers }), '--strict-mcp-config']
}

/** Codex：每个字段一个 -c 覆盖，值按 TOML 写（字符串与数组的 JSON 写法与 TOML 兼容） */
export function codexMcpArgs(servers: ResolvedMcpServer[]): string[] {
  const args: string[] = []
  for (const s of servers) {
    const key = `mcp_servers.${mcpKey(s)}`
    args.push('-c', `${key}.command=${JSON.stringify(s.command)}`)
    args.push('-c', `${key}.args=${JSON.stringify(s.args)}`)
    if (Object.keys(s.env).length > 0) {
      const inline = Object.entries(s.env)
        .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
        .join(', ')
      args.push('-c', `${key}.env={${inline}}`)
    }
  }
  return args
}

/** CLI 配置里的键名：只留字母数字下划线连字符 */
export function mcpKey(s: Pick<ResolvedMcpServer, 'id' | 'name'>): string {
  const base = s.name.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '')
  return base.length > 0 ? base : `mcp_${s.id}`
}

// ---------- 存储 ----------

const ListSchema = z.object({ servers: z.array(McpServerSchema) })

export class McpStore {
  readonly file: string
  private readonly now: () => Date
  private readonly newId: () => string
  private readonly warn: (m: string) => void

  constructor(companyDir: string, opts: { now?: () => Date; newId?: () => string; warn?: (m: string) => void } = {}) {
    this.file = join(companyDir, 'tools', 'mcp.json')
    this.now = opts.now ?? (() => new Date())
    this.newId = opts.newId ?? (() => Math.random().toString(36).slice(2, 12))
    this.warn = opts.warn ?? (() => {})
  }

  async list(): Promise<McpServer[]> {
    try {
      const r = ListSchema.safeParse(JSON.parse(await readFile(this.file, 'utf8')))
      if (r.success) return r.data.servers
      this.warn(`tools/mcp.json 不合法，按空处理：${z.prettifyError(r.error).split('\n')[0]}`)
      return []
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw e
    }
  }

  private async save(servers: McpServer[]): Promise<void> {
    await mkdir(join(this.file, '..'), { recursive: true })
    await writeAtomic(this.file, JSON.stringify({ servers }, null, 2) + '\n')
  }

  async get(id: string): Promise<McpServer | undefined> {
    return (await this.list()).find((s) => s.id === id)
  }

  async create(input: unknown, source?: McpServer['source']): Promise<McpServer> {
    const r = McpServerInputSchema.safeParse(input)
    if (!r.success) throw new McpError('invalid_input', z.prettifyError(r.error))
    const stamp = this.now().toISOString()
    const server: McpServer = { ...r.data, id: this.newId(), source, createdAt: stamp, updatedAt: stamp }
    const servers = await this.list()
    servers.push(server)
    await this.save(servers)
    return server
  }

  async update(id: string, patch: unknown): Promise<McpServer> {
    const r = McpServerPatchSchema.safeParse(patch)
    if (!r.success) throw new McpError('invalid_input', z.prettifyError(r.error))
    const servers = await this.list()
    const i = servers.findIndex((s) => s.id === id)
    if (i < 0) throw new McpError('not_found', '没有这个 MCP 服务器')
    const cur = servers[i]!
    const patchDefined = Object.fromEntries(Object.entries(r.data).filter(([, v]) => v !== undefined))
    const next = McpServerSchema.parse({ ...cur, ...patchDefined, id: cur.id, source: cur.source, createdAt: cur.createdAt, updatedAt: this.now().toISOString() })
    servers[i] = next
    await this.save(servers)
    return next
  }

  async remove(id: string): Promise<void> {
    const servers = await this.list()
    const cur = servers.find((s) => s.id === id)
    if (!cur) throw new McpError('not_found', '没有这个 MCP 服务器')
    if (cur.source?.kind === 'plugin') throw new McpError('plugin_managed', '这个服务器由插件提供，只能启停，不能删除')
    await this.save(servers.filter((s) => s.id !== id))
  }

  /**
   * 同步某插件声明的服务器：同 id 的保留用户的启停选择，多出来的删掉，新的加上（默认启用）。
   * 传空数组等于撤掉该插件的全部条目（插件停用或卸载）。
   */
  async syncPluginServers(pluginId: string, incoming: Array<{ id: string; name: string; command: string; args: string[]; env: Record<string, string> }>): Promise<McpServer[]> {
    const servers = await this.list()
    const keep = servers.filter((s) => !(s.source?.kind === 'plugin' && s.source.pluginId === pluginId))
    const stamp = this.now().toISOString()
    for (const s of incoming) {
      const prev = servers.find((x) => x.id === s.id && x.source?.kind === 'plugin' && x.source.pluginId === pluginId)
      keep.push(
        McpServerSchema.parse({
          ...s,
          enabled: prev?.enabled ?? true,
          allowInDiscussion: prev?.allowInDiscussion ?? false,
          source: { kind: 'plugin', pluginId },
          createdAt: prev?.createdAt ?? stamp,
          updatedAt: stamp,
        }),
      )
    }
    await this.save(keep)
    return keep
  }

  /** 撤掉不在 keepPluginIds 里的插件条目（插件已卸载） */
  async prunePluginServers(keepPluginIds: string[]): Promise<void> {
    const servers = await this.list()
    const keep = servers.filter((s) => !(s.source?.kind === 'plugin' && !keepPluginIds.includes(s.source.pluginId)))
    if (keep.length !== servers.length) await this.save(keep)
  }

  /** 启用的服务器，解出密钥引用 */
  async resolved(secrets: Record<string, string | undefined>): Promise<ResolvedMcpServer[]> {
    return (await this.list()).filter((s) => s.enabled).map((s) => ({ id: s.id, name: s.name, command: s.command, args: s.args, env: resolveSecretRefs(s.env, secrets) }))
  }

  /** 讨论期显式授权启用（enabled && allowInDiscussion）的服务器；单条缺密钥时仅告警跳过，不阻塞整场圆桌开会 */
  async resolvedForDiscussion(
    secrets: Record<string, string | undefined>,
    onSkip?: (reason: string) => void,
  ): Promise<ResolvedMcpServer[]> {
    const out: ResolvedMcpServer[] = []
    for (const s of await this.list()) {
      if (!s.enabled || !s.allowInDiscussion) continue
      try {
        out.push({ id: s.id, name: s.name, command: s.command, args: s.args, env: resolveSecretRefs(s.env, secrets) })
      } catch (err) {
        onSkip?.(`MCP「${s.name}」讨论期跳过：${(err as Error).message}`)
      }
    }
    return out
  }
}

export class McpError extends Error {
  constructor(
    readonly code: 'invalid_input' | 'not_found' | 'plugin_managed',
    message: string,
  ) {
    super(message)
    this.name = 'McpError'
  }
}
