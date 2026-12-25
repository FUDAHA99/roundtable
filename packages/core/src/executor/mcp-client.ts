// 圆桌讨论期轻量 MCP stdio JSON-RPC 2.0 客户端（v1.1 包 A）：
// - 仅连接显式开启 allowInDiscussion 的公司级 MCP 服务器；
// - 会话在活跃讨论期间短时复用（默认空闲 45 秒自动回收子进程），单次请求严格超时保护；
// - 所有返回结果强制经过密钥脱敏（createRedactor），防止工具回显泄露环境变量凭据。
import { spawn, type ChildProcess } from 'node:child_process'
import type { LlmTool } from '../llm.js'
import { mcpKey, type ResolvedMcpServer } from './mcp.js'
import { scrubEnv } from './process.js'
import { createRedactor } from './redact.js'

type JsonRpcResponse = {
  jsonrpc?: string
  id?: number | string
  result?: unknown
  error?: { code?: number; message?: string; data?: unknown }
}

type McpToolRaw = {
  name: string
  description?: string
  inputSchema?: Record<string, unknown>
}

export type DiscussionMcpHostOptions = {
  /** 单次 RPC 请求（初始化 / 列工具 / 调工具）超时毫秒，默认 15_000 */
  requestTimeoutMs?: number
  /** 子进程空闲多久自动关闭回收，默认 45_000 */
  idleTtlMs?: number
  log?: (line: string) => void
  spawnImpl?: typeof spawn
}

function sanitizeFunctionName(raw: string): string {
  const clean = raw.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '')
  return (clean || 'tool').slice(0, 64)
}

function buildOpenAiFunctionName(server: ResolvedMcpServer, toolName: string): string {
  const srv = sanitizeFunctionName(mcpKey(server)).slice(0, 22)
  const tl = sanitizeFunctionName(toolName).slice(0, 36)
  return `mcp__${srv}__${tl}`
}

function formatMcpCallResult(result: unknown, redact: (s: string) => string): string {
  if (!result || typeof result !== 'object') {
    return redact(String(result ?? ''))
  }
  const rec = result as { content?: unknown; isError?: boolean; structuredContent?: unknown }
  const prefix = rec.isError ? '错误：' : ''
  if (Array.isArray(rec.content)) {
    const parts: string[] = []
    for (const item of rec.content) {
      if (item && typeof item === 'object') {
        const block = item as { type?: string; text?: string; uri?: string }
        if (typeof block.text === 'string') parts.push(block.text)
        else if (block.type === 'resource' && block.uri) parts.push(`[资源: ${block.uri}]`)
        else parts.push(JSON.stringify(item))
      }
    }
    if (parts.length > 0) return redact(`${prefix}${parts.join('\n')}`)
  }
  if (rec.structuredContent !== undefined) {
    return redact(`${prefix}${JSON.stringify(rec.structuredContent, null, 2)}`)
  }
  return redact(`${prefix}${JSON.stringify(result)}`)
}

class StdioMcpSession {
  private child: ChildProcess | undefined
  private nextId = 1
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>()
  private stdoutBuf = ''
  private idleTimer: NodeJS.Timeout | undefined
  private initPromise: Promise<void> | undefined
  private cachedTools: McpToolRaw[] | undefined
  private closed = false

  constructor(
    readonly server: ResolvedMcpServer,
    readonly configSignature: string,
    private readonly opts: Required<Pick<DiscussionMcpHostOptions, 'requestTimeoutMs' | 'idleTtlMs'>> & {
      log: (m: string) => void
      spawnImpl: typeof spawn
    },
  ) {}

  private touchIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    if (this.closed || this.opts.idleTtlMs <= 0) return
    this.idleTimer = setTimeout(() => this.close(), this.opts.idleTtlMs)
    this.idleTimer.unref?.()
  }

  private handleLine(line: string): void {
    const trimmed = line.trim()
    if (!trimmed.startsWith('{')) return
    let msg: JsonRpcResponse
    try {
      msg = JSON.parse(trimmed) as JsonRpcResponse
    } catch {
      return
    }
    if (typeof msg.id !== 'number') return
    const waiter = this.pending.get(msg.id)
    if (!waiter) return
    this.pending.delete(msg.id)
    clearTimeout(waiter.timer)
    if (msg.error) {
      waiter.reject(new Error(msg.error.message || `MCP JSON-RPC 错误 (${msg.error.code ?? 'unknown'})`))
    } else {
      waiter.resolve(msg.result)
    }
  }

  private onStdoutChunk(chunk: Buffer | string): void {
    this.stdoutBuf += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
    for (;;) {
      // 兼容 Content-Length 帧头或标准换行分隔 JSON-RPC
      if (this.stdoutBuf.startsWith('Content-Length:')) {
        const headerEnd = this.stdoutBuf.indexOf('\r\n\r\n')
        if (headerEnd === -1) break
        const m = this.stdoutBuf.slice(0, headerEnd).match(/Content-Length:\s*(\d+)/i)
        const byteLen = m ? Number(m[1]) : 0
        const bodyRest = Buffer.from(this.stdoutBuf.slice(headerEnd + 4), 'utf8')
        if (bodyRest.byteLength < byteLen) break
        const jsonStr = bodyRest.subarray(0, byteLen).toString('utf8')
        this.stdoutBuf = bodyRest.subarray(byteLen).toString('utf8')
        this.handleLine(jsonStr)
        continue
      }
      const nl = this.stdoutBuf.indexOf('\n')
      if (nl === -1) break
      const line = this.stdoutBuf.slice(0, nl)
      this.stdoutBuf = this.stdoutBuf.slice(nl + 1)
      this.handleLine(line)
    }
  }

  private rejectAllPending(err: Error): void {
    for (const [, w] of this.pending) {
      clearTimeout(w.timer)
      w.reject(err)
    }
    this.pending.clear()
  }

  private async ensureStarted(): Promise<void> {
    if (this.closed) throw new Error(`MCP 会话 ${this.server.name} 已关闭`)
    if (this.child && this.initPromise) {
      this.touchIdle()
      return this.initPromise
    }
    this.initPromise = (async () => {
      const useShell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(this.server.command)
      const child = this.opts.spawnImpl(this.server.command, this.server.args, {
        env: { ...scrubEnv(process.env), ...this.server.env },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        shell: useShell,
      })
      this.child = child
      child.stdout?.on('data', (c: Buffer) => this.onStdoutChunk(c))
      child.stderr?.on('data', () => {
        /* MCP 调试输出走 stderr，静默忽略以免污染主日志 */
      })
      child.on('error', (err) => {
        this.rejectAllPending(new Error(`MCP 进程启动失败（${this.server.name}）：${err.message}`))
        this.child = undefined
        this.initPromise = undefined
      })
      child.on('close', (code) => {
        this.rejectAllPending(new Error(`MCP 进程已退出（${this.server.name}，退出码 ${code ?? 'null'}）`))
        this.child = undefined
        this.initPromise = undefined
      })

      await this.request('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'roundtable-discussion', version: '1.1.0' },
      })
      this.notify('notifications/initialized', {})
      this.touchIdle()
    })()

    try {
      await this.initPromise
    } catch (e) {
      this.close()
      throw e
    }
  }

  private notify(method: string, params: Record<string, unknown>): void {
    if (!this.child?.stdin?.writable) return
    this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n')
  }

  private request(method: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (!this.child?.stdin?.writable) {
        reject(new Error(`MCP 进程管道不可写（${this.server.name}）`))
        return
      }
      if (signal?.aborted) {
        reject(new Error('请求已取消'))
        return
      }
      const id = this.nextId++
      const onAbort = () => {
        const w = this.pending.get(id)
        if (w) {
          this.pending.delete(id)
          clearTimeout(w.timer)
          reject(new Error('请求已取消'))
        }
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort)
        this.pending.delete(id)
        reject(new Error(`MCP 请求 ${method} 超时（${this.opts.requestTimeoutMs}ms）`))
      }, this.opts.requestTimeoutMs)
      timer.unref?.()

      this.pending.set(id, {
        resolve: (v) => {
          signal?.removeEventListener('abort', onAbort)
          resolve(v)
        },
        reject: (e) => {
          signal?.removeEventListener('abort', onAbort)
          reject(e)
        },
        timer,
      })

      try {
        this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
      } catch (err) {
        signal?.removeEventListener('abort', onAbort)
        clearTimeout(timer)
        this.pending.delete(id)
        reject(err as Error)
      }
    })
  }

  async listTools(): Promise<McpToolRaw[]> {
    if (this.cachedTools) {
      this.touchIdle()
      return this.cachedTools
    }
    await this.ensureStarted()
    const res = (await this.request('tools/list', {})) as { tools?: unknown } | undefined
    const tools = Array.isArray(res?.tools)
      ? (res!.tools as McpToolRaw[]).filter((t) => t && typeof t.name === 'string' && t.name.length > 0)
      : []
    this.cachedTools = tools
    this.touchIdle()
    return tools
  }

  async callTool(toolName: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<string> {
    await this.ensureStarted()
    this.touchIdle()
    const redact = createRedactor(Object.values(this.server.env).filter(Boolean))
    const result = await this.request('tools/call', { name: toolName, arguments: args }, signal)
    return formatMcpCallResult(result, redact)
  }

  close(): void {
    this.closed = true
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = undefined
    }
    this.rejectAllPending(new Error(`MCP 会话已关闭（${this.server.name}）`))
    if (this.child) {
      try {
        this.child.stdin?.end()
        this.child.kill()
      } catch {
        /* ignore */
      }
      this.child = undefined
    }
    this.initPromise = undefined
  }
}

export class DiscussionMcpHost {
  private readonly sessions = new Map<string, StdioMcpSession>()
  private readonly requestTimeoutMs: number
  private readonly idleTtlMs: number
  private readonly log: (line: string) => void
  private readonly spawnImpl: typeof spawn

  constructor(opts: DiscussionMcpHostOptions = {}) {
    this.requestTimeoutMs = opts.requestTimeoutMs ?? 15_000
    this.idleTtlMs = opts.idleTtlMs ?? 45_000
    this.log = opts.log ?? (() => {})
    this.spawnImpl = opts.spawnImpl ?? spawn
  }

  private sessionFor(server: ResolvedMcpServer): StdioMcpSession {
    const sig = JSON.stringify([server.command, server.args, server.env])
    const existing = this.sessions.get(server.id)
    if (existing && existing.configSignature === sig) {
      return existing
    }
    if (existing) existing.close()
    const created = new StdioMcpSession(server, sig, {
      requestTimeoutMs: this.requestTimeoutMs,
      idleTtlMs: this.idleTtlMs,
      log: this.log,
      spawnImpl: this.spawnImpl,
    })
    this.sessions.set(server.id, created)
    return created
  }

  /** 为已开启 allowInDiscussion 的 MCP 服务器集合发现并包装成 LlmTool[]；单个服务器异常只记日志跳过 */
  async toolsFor(servers: ResolvedMcpServer[]): Promise<LlmTool[]> {
    const activeIds = new Set(servers.map((s) => s.id))
    for (const [id, sess] of this.sessions) {
      if (!activeIds.has(id)) {
        sess.close()
        this.sessions.delete(id)
      }
    }

    const out: LlmTool[] = []
    for (const server of servers) {
      try {
        const session = this.sessionFor(server)
        const rawTools = await session.listTools()
        for (const t of rawTools) {
          const fnName = buildOpenAiFunctionName(server, t.name)
          const schema =
            t.inputSchema && typeof t.inputSchema === 'object' && t.inputSchema.type === 'object'
              ? t.inputSchema
              : { type: 'object', properties: {} }
          out.push({
            name: fnName,
            label: `MCP · ${server.name} / ${t.name}`,
            description: `[MCP ${server.name}] ${t.description ?? t.name}`.slice(0, 500),
            parameters: schema,
            execute: async (args, signal) => this.sessionFor(server).callTool(t.name, args, signal),
          })
        }
      } catch (err) {
        this.log(`MCP 服务器「${server.name}」讨论期工具发现失败，已跳过：${(err as Error).message}`)
        const broken = this.sessions.get(server.id)
        if (broken) {
          broken.close()
          this.sessions.delete(server.id)
        }
      }
    }
    return out
  }

  closeAll(): void {
    for (const sess of this.sessions.values()) sess.close()
    this.sessions.clear()
  }
}
