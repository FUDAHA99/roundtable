// 公司的 MCP 工具清单（v0.2 设计 8.3；v1.3 扩展远程 Streamable HTTP / SSE、单工具讨论白名单及 5 家 CLI 透传）：
//   companies/<id>/tools/mcp.json。起 agent 时按适配器把启用的服务器传给 CLI；
//   env / headers / url 里的 "$secret:NAME" 在启动前从公司密钥库解出。
//   五家内置编码 CLI 传参：
//     Claude Code：--mcp-config <JSON 字符串> --strict-mcp-config（支持 stdio 与 type:"http"）
//     Codex：      -c mcp_servers.<id>.*（支持 command/args/env 与 url/http_headers）
//     Qwen Code：  --mcp-config <JSON 字符串>（支持 command/args/env 与 httpUrl/headers）
//     Gemini CLI： GEMINI_CLI_SYSTEM_SETTINGS_PATH 指向运行期临时配置（退出即销毁，不污染工作区与用户登录态）
//     OpenCode：   OPENCODE_CONFIG_CONTENT 内联环境变量注入（local / remote，完全不落盘）
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { writeAtomic } from '../store.js'

const IsoDate = z.string().min(1)

export const McpSourceSchema = z.union([z.object({ kind: z.literal('builtin') }), z.object({ kind: z.literal('plugin'), pluginId: z.string().min(1) })])

export const McpTransportSchema = z.enum(['stdio', 'http'])
export type McpTransport = z.infer<typeof McpTransportSchema>

const EnvRecordSchema = z
  .record(z.string(), z.string())
  .refine((env) => Object.keys(env).every((k) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k)), '环境变量名只能是字母、数字、下划线，且不能以数字开头')

const HeadersRecordSchema = z
  .record(z.string(), z.string())
  .refine((headers) => Object.keys(headers).every((k) => /^[A-Za-z0-9-]+$/.test(k)), 'HTTP 请求头名称只能包含字母、数字和连字符')

function isValidHttpUrl(raw: string | undefined): boolean {
  if (!raw) return false
  try {
    const u = new URL(raw)
    return u.protocol === 'http:' || u.protocol === 'https:'
  } catch {
    return false
  }
}

const McpServerBaseSchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1, '名称不能为空').max(80),
  /** 传输协议：stdio（本地子进程，默认）或 http（远程 Streamable HTTP / SSE 自动协商） */
  transport: McpTransportSchema.default('stdio'),
  command: z.string().trim().default(''),
  args: z.array(z.string()).default([]),
  /** 远程 MCP 地址（transport === 'http' 时必填，支持内嵌 $secret:NAME） */
  url: z.string().trim().optional(),
  /** 远程 MCP HTTP 请求头（支持 "Bearer $secret:TOKEN" 等密钥引用） */
  headers: HeadersRecordSchema.default({}),
  /** 值可以是 "$secret:NAME" 或含 "$secret:NAME"，启动时解出 */
  env: EnvRecordSchema.default({}),
  enabled: z.boolean().default(true),
  /** 是否允许圆桌讨论期的 AI 岗位直接调用该 MCP（默认 false，仅建议对无写副作用的只读查询类 MCP 开启） */
  allowInDiscussion: z.boolean().default(false),
  /**
   * 讨论期单工具级只读白名单（v1.3）：
   * - undefined：允许该 MCP 暴露的全部工具（保持 v1.1/v1.2 向后兼容）；
   * - string[]：仅允许圆桌岗位在开会时调用列表内的工具名（编码工位执行任务不受此限制）。
   */
  allowedDiscussionTools: z.array(z.string().trim().min(1)).optional(),
  source: McpSourceSchema.optional(),
  createdAt: IsoDate,
  updatedAt: IsoDate,
})

function validateTransportFields(
  val: { transport?: McpTransport; command?: string; url?: string },
  ctx: z.RefinementCtx,
): void {
  const transport = val.transport ?? 'stdio'
  if (transport === 'stdio') {
    if (!val.command || val.command.trim().length === 0) {
      ctx.addIssue({ code: 'custom', path: ['command'], message: '命令不能为空' })
    }
  } else if (transport === 'http') {
    const candidate = (val.url ?? '').replace(/\$secret:[A-Z][A-Z0-9_]*/g, 'placeholder')
    if (!val.url || !isValidHttpUrl(candidate)) {
      ctx.addIssue({ code: 'custom', path: ['url'], message: '远程 MCP 须填写合法的 http:// 或 https:// 地址' })
    }
  }
}

export const McpServerSchema = McpServerBaseSchema.superRefine(validateTransportFields)
export type McpServer = z.infer<typeof McpServerSchema>

export const McpServerInputSchema = McpServerBaseSchema.omit({ id: true, createdAt: true, updatedAt: true, source: true }).superRefine(
  validateTransportFields,
)

/** 修改用的 schema 不能带默认值：partial 后默认值仍会填进来，把没传的 args / env / headers 清空 */
export const McpServerPatchSchema = z.object({
  name: McpServerBaseSchema.shape.name.optional(),
  transport: McpTransportSchema.optional(),
  command: z.string().trim().optional(),
  args: z.array(z.string()).optional(),
  url: z.string().trim().nullable().optional(),
  headers: HeadersRecordSchema.optional(),
  env: EnvRecordSchema.optional(),
  enabled: z.boolean().optional(),
  allowInDiscussion: z.boolean().optional(),
  allowedDiscussionTools: z.array(z.string().trim().min(1)).nullable().optional(),
})

/** 已把 $secret: 解出、只含启用项的清单，交给适配器或讨论期客户端 */
export type ResolvedMcpServer = {
  id: string
  name: string
  transport?: McpTransport
  command: string
  args: string[]
  url?: string
  headers?: Record<string, string>
  env: Record<string, string>
  allowedDiscussionTools?: string[]
}

export const SECRET_REF_RE = /^\$secret:([A-Z][A-Z0-9_]*)$/
const SECRET_REF_INLINE_RE = /\$secret:([A-Z][A-Z0-9_]*)/g

/** 解出单个字符串中的全部 $secret:NAME 引用（既支持整值引用，也支持 "Bearer $secret:TOKEN" 内嵌引用） */
export function resolveSecretString(value: string, secrets: Record<string, string | undefined>): string {
  const missing = new Set<string>()
  const replaced = value.replace(SECRET_REF_INLINE_RE, (_full, name: string) => {
    const resolved = secrets[name]
    if (resolved === undefined) {
      missing.add(name)
      return ''
    }
    return resolved
  })
  if (missing.size > 0) throw new Error(`缺少密钥：${[...missing].join(', ')}`)
  return replaced
}

/** 把键值表里的 $secret:NAME 换成真实值；缺的密钥汇总抛错 */
export function resolveSecretRefs(env: Record<string, string>, secrets: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {}
  const missing = new Set<string>()
  for (const [k, v] of Object.entries(env)) {
    out[k] = v.replace(SECRET_REF_INLINE_RE, (_full, name: string) => {
      const val = secrets[name]
      if (val === undefined) {
        missing.add(name)
        return ''
      }
      return val
    })
  }
  if (missing.size > 0) throw new Error(`缺少密钥：${[...missing].join(', ')}`)
  return out
}

/** 清单里引用到的密钥名（汇总 env / headers / url，去重排序） */
export function secretRefsOf(servers: Array<Pick<McpServer, 'env'> & { headers?: Record<string, string>; url?: string }>): string[] {
  const names = new Set<string>()
  const collect = (raw: string | undefined) => {
    if (!raw) return
    for (const m of raw.matchAll(SECRET_REF_INLINE_RE)) {
      if (m[1]) names.add(m[1])
    }
  }
  for (const s of servers) {
    for (const v of Object.values(s.env)) collect(v)
    for (const v of Object.values(s.headers ?? {})) collect(v)
    collect(s.url)
  }
  return [...names].sort()
}

/** 提取已解析 MCP 服务器中的潜在敏感凭据值（含剥离 Bearer/Basic 前缀后的裸 Token），供日志与回显脱敏使用 */
export function extractSensitiveMcpValues(servers: ResolvedMcpServer[]): string[] {
  const vals = new Set<string>()
  const add = (v: string | undefined) => {
    const trimmed = v?.trim()
    if (!trimmed || trimmed.length < 4) return
    vals.add(trimmed)
    const authMatch = trimmed.match(/^(?:Bearer|Basic|Token)\s+(.+)$/i)
    if (authMatch?.[1] && authMatch[1].trim().length >= 4) vals.add(authMatch[1].trim())
  }
  for (const s of servers) {
    for (const v of Object.values(s.env)) add(v)
    for (const v of Object.values(s.headers ?? {})) add(v)
  }
  return [...vals]
}

export function resolveMcpServerRecord(
  s: Pick<McpServer, 'id' | 'name' | 'command' | 'args' | 'env'> &
    Partial<Pick<McpServer, 'transport' | 'url' | 'headers' | 'allowedDiscussionTools'>>,
  secrets: Record<string, string | undefined>,
): ResolvedMcpServer {
  const missing = new Set<string>()
  const resolveMap = (rec: Record<string, string> | undefined): Record<string, string> => {
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(rec ?? {})) {
      out[k] = v.replace(SECRET_REF_INLINE_RE, (_full, name: string) => {
        const val = secrets[name]
        if (val === undefined) {
          missing.add(name)
          return ''
        }
        return val
      })
    }
    return out
  }
  const env = resolveMap(s.env)
  const headers = resolveMap(s.headers)
  const url = s.url
    ? s.url.replace(SECRET_REF_INLINE_RE, (_full, name: string) => {
        const val = secrets[name]
        if (val === undefined) {
          missing.add(name)
          return ''
        }
        return val
      })
    : undefined
  if (missing.size > 0) throw new Error(`缺少密钥：${[...missing].join(', ')}`)
  const transport: McpTransport = s.transport ?? 'stdio'
  return {
    id: s.id,
    name: s.name,
    transport,
    command: s.command,
    args: s.args,
    ...(url ? { url } : {}),
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
    env,
    ...(s.allowedDiscussionTools !== undefined ? { allowedDiscussionTools: [...s.allowedDiscussionTools] } : {}),
  }
}

// ---------- 各家 CLI 的传参 ----------

/** Claude Code：整份配置作为 JSON 字符串传给 --mcp-config，并用 --strict-mcp-config 只认这份 */
export function claudeMcpArgs(servers: ResolvedMcpServer[]): string[] {
  if (servers.length === 0) return []
  const mcpServers: Record<string, Record<string, unknown>> = {}
  for (const s of servers) {
    if (s.transport === 'http' && s.url) {
      mcpServers[mcpKey(s)] = {
        type: 'http',
        url: s.url,
        ...(s.headers && Object.keys(s.headers).length > 0 ? { headers: s.headers } : {}),
      }
    } else {
      mcpServers[mcpKey(s)] = {
        command: s.command,
        args: s.args,
        ...(Object.keys(s.env).length > 0 ? { env: s.env } : {}),
      }
    }
  }
  return ['--mcp-config', JSON.stringify({ mcpServers }), '--strict-mcp-config']
}

/** Codex：每个字段一个 -c 覆盖，值按 TOML 写（字符串与数组的 JSON 写法与 TOML 兼容） */
export function codexMcpArgs(servers: ResolvedMcpServer[]): string[] {
  const args: string[] = []
  for (const s of servers) {
    const key = `mcp_servers.${mcpKey(s)}`
    if (s.transport === 'http' && s.url) {
      args.push('-c', `${key}.url=${JSON.stringify(s.url)}`)
      if (s.headers && Object.keys(s.headers).length > 0) {
        const inline = Object.entries(s.headers)
          .map(([k, v]) => `${JSON.stringify(k)}=${JSON.stringify(v)}`)
          .join(', ')
        args.push('-c', `${key}.http_headers={${inline}}`)
      }
    } else {
      args.push('-c', `${key}.command=${JSON.stringify(s.command)}`)
      args.push('-c', `${key}.args=${JSON.stringify(s.args)}`)
      if (Object.keys(s.env).length > 0) {
        const inline = Object.entries(s.env)
          .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
          .join(', ')
        args.push('-c', `${key}.env={${inline}}`)
      }
    }
  }
  return args
}

/** Qwen Code：内联 --mcp-config JSON（支持本地 command 与远程 httpUrl） */
export function qwenMcpArgs(servers: ResolvedMcpServer[]): string[] {
  if (servers.length === 0) return []
  const mcpServers: Record<string, Record<string, unknown>> = {}
  for (const s of servers) {
    if (s.transport === 'http' && s.url) {
      mcpServers[mcpKey(s)] = {
        httpUrl: s.url,
        ...(s.headers && Object.keys(s.headers).length > 0 ? { headers: s.headers } : {}),
      }
    } else {
      mcpServers[mcpKey(s)] = {
        command: s.command,
        args: s.args,
        env: s.env,
      }
    }
  }
  return ['--mcp-config', JSON.stringify({ mcpServers })]
}

/** OpenCode：通过 OPENCODE_CONFIG_CONTENT 环境变量内联注入 MCP 清单，零文件落盘 */
export function opencodeMcpEnv(servers: ResolvedMcpServer[]): Record<string, string> {
  if (servers.length === 0) return {}
  const mcp: Record<string, Record<string, unknown>> = {}
  for (const s of servers) {
    if (s.transport === 'http' && s.url) {
      mcp[mcpKey(s)] = {
        type: 'remote',
        url: s.url,
        ...(s.headers && Object.keys(s.headers).length > 0 ? { headers: s.headers } : {}),
        enabled: true,
      }
    } else {
      mcp[mcpKey(s)] = {
        type: 'local',
        command: [s.command, ...s.args],
        ...(Object.keys(s.env).length > 0 ? { environment: s.env } : {}),
        enabled: true,
      }
    }
  }
  return { OPENCODE_CONFIG_CONTENT: JSON.stringify({ mcp }) }
}

/**
 * Gemini CLI：通过 GEMINI_CLI_SYSTEM_SETTINGS_PATH 挂载位于工作区之外的运行期临时配置，
 * 既与用户本机 ~/.gemini 登录凭据自动合并，又在进程结束时由 cleanupFiles 立即销毁。
 */
export function geminiMcpConfig(
  servers: ResolvedMcpServer[],
  tempSettingsPath: string,
): { env: Record<string, string>; files: Record<string, string>; cleanupFiles: string[] } | undefined {
  if (servers.length === 0) return undefined
  const mcpServers: Record<string, Record<string, unknown>> = {}
  for (const s of servers) {
    if (s.transport === 'http' && s.url) {
      mcpServers[mcpKey(s)] = {
        httpUrl: s.url,
        ...(s.headers && Object.keys(s.headers).length > 0 ? { headers: s.headers } : {}),
      }
    } else {
      mcpServers[mcpKey(s)] = {
        command: s.command,
        args: s.args,
        ...(Object.keys(s.env).length > 0 ? { env: s.env } : {}),
      }
    }
  }
  return {
    env: { GEMINI_CLI_SYSTEM_SETTINGS_PATH: tempSettingsPath },
    files: { [tempSettingsPath]: JSON.stringify({ mcpServers }, null, 2) + '\n' },
    cleanupFiles: [tempSettingsPath],
  }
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
    const merged: Record<string, unknown> = { ...cur }
    for (const [k, v] of Object.entries(r.data)) {
      if (v === undefined) continue
      if (v === null && (k === 'url' || k === 'allowedDiscussionTools')) {
        delete merged[k]
      } else {
        merged[k] = v
      }
    }
    const parsed = McpServerSchema.safeParse({
      ...merged,
      id: cur.id,
      source: cur.source,
      createdAt: cur.createdAt,
      updatedAt: this.now().toISOString(),
    })
    if (!parsed.success) throw new McpError('invalid_input', z.prettifyError(parsed.error))
    servers[i] = parsed.data
    await this.save(servers)
    return parsed.data
  }

  async remove(id: string): Promise<void> {
    const servers = await this.list()
    const cur = servers.find((s) => s.id === id)
    if (!cur) throw new McpError('not_found', '没有这个 MCP 服务器')
    if (cur.source?.kind === 'plugin') throw new McpError('plugin_managed', '这个服务器由插件提供，只能启停，不能删除')
    await this.save(servers.filter((s) => s.id !== id))
  }

  /**
   * 同步某插件声明的服务器：同 id 的保留用户的启停选择与白名单，多出来的删掉，新的加上（默认启用）。
   * 传空数组等于撤掉该插件的全部条目（插件停用或卸载）。
   */
  async syncPluginServers(
    pluginId: string,
    incoming: Array<{
      id: string
      name: string
      transport?: McpTransport
      command?: string
      args?: string[]
      url?: string
      headers?: Record<string, string>
      env?: Record<string, string>
    }>,
  ): Promise<McpServer[]> {
    const servers = await this.list()
    const keep = servers.filter((s) => !(s.source?.kind === 'plugin' && s.source.pluginId === pluginId))
    const stamp = this.now().toISOString()
    for (const s of incoming) {
      const prev = servers.find((x) => x.id === s.id && x.source?.kind === 'plugin' && x.source.pluginId === pluginId)
      keep.push(
        McpServerSchema.parse({
          id: s.id,
          name: s.name,
          transport: s.transport ?? 'stdio',
          command: s.command ?? '',
          args: s.args ?? [],
          ...(s.url ? { url: s.url } : {}),
          headers: s.headers ?? {},
          env: s.env ?? {},
          enabled: prev?.enabled ?? true,
          allowInDiscussion: prev?.allowInDiscussion ?? false,
          ...(prev?.allowedDiscussionTools ? { allowedDiscussionTools: prev.allowedDiscussionTools } : {}),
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
    return (await this.list()).filter((s) => s.enabled).map((s) => resolveMcpServerRecord(s, secrets))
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
        out.push(resolveMcpServerRecord(s, secrets))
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
