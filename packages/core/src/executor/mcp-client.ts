// 圆桌讨论期轻量 MCP JSON-RPC 2.0 客户端（v1.1 包 A + v1.3 远程 Streamable HTTP / SSE 与单工具白名单）：
// - 仅连接显式开启 allowInDiscussion 的公司级 MCP 服务器，支持按 allowedDiscussionTools 精确过滤暴露给岗位的工具；
// - 支持本地 stdio 子进程与远程 HTTP（自动协商现代 Streamable HTTP 与传统 HTTP+SSE 双协议）；
// - 会话在活跃讨论期间短时复用（默认空闲 45 秒自动回收），单次请求严格超时保护；
// - 所有返回结果强制经过密钥脱敏（createRedactor），防止工具回显泄露环境变量或 Authorization 请求头凭据。
import { spawn, type ChildProcess } from 'node:child_process'
import type { LlmTool } from '../llm.js'
import { extractSensitiveMcpValues, mcpKey, type ResolvedMcpServer } from './mcp.js'
import { scrubEnv } from './process.js'
import { createRedactor } from './redact.js'

type JsonRpcResponse = {
  jsonrpc?: string
  id?: number | string
  result?: unknown
  error?: { code?: number; message?: string; data?: unknown }
}

export type McpToolRaw = {
  name: string
  description?: string
  inputSchema?: Record<string, unknown>
}

export type DiscussionMcpHostOptions = {
  /** 单次 RPC 请求（初始化 / 列工具 / 调工具）超时毫秒，默认 15_000 */
  requestTimeoutMs?: number
  /** 会话空闲多久自动关闭回收，默认 45_000 */
  idleTtlMs?: number
  log?: (line: string) => void
  spawnImpl?: typeof spawn
  fetchImpl?: typeof fetch
}

interface McpSession {
  readonly server: ResolvedMcpServer
  readonly configSignature: string
  listTools(): Promise<McpToolRaw[]>
  callTool(toolName: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<string>
  close(): void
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

class StdioMcpSession implements McpSession {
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
    private readonly opts: {
      requestTimeoutMs: number
      idleTtlMs: number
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
        clientInfo: { name: 'roundtable-discussion', version: '1.3.0' },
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
    const redact = createRedactor(extractSensitiveMcpValues([this.server]))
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

/** 从 Streamable HTTP 返回的 SSE 文本或流中提取对应 requestId 的 JSON-RPC 响应 */
function extractJsonRpcFromSseText(sseText: string, expectedId: number): JsonRpcResponse | undefined {
  let dataLines: string[] = []
  let lastParsed: JsonRpcResponse | undefined
  const flushEvent = (): JsonRpcResponse | undefined => {
    if (dataLines.length === 0) return undefined
    const raw = dataLines.join('\n').trim()
    dataLines = []
    if (!raw.startsWith('{')) return undefined
    try {
      const msg = JSON.parse(raw) as JsonRpcResponse
      if (msg.id === expectedId) return msg
      if (msg.result !== undefined || msg.error !== undefined) lastParsed = msg
    } catch {
      /* ignore non-json event */
    }
    return undefined
  }
  for (const rawLine of sseText.split(/\r?\n/)) {
    if (rawLine === '') {
      const hit = flushEvent()
      if (hit) return hit
      continue
    }
    if (rawLine.startsWith('data:')) {
      dataLines.push(rawLine.slice(5).trimStart())
    }
  }
  return flushEvent() ?? lastParsed
}

/**
 * 远程 HTTP MCP 会话（v1.3）：
 * 1. 默认优先按现代 MCP Streamable HTTP（2025-03-26）直接 POST JSON-RPC（自动维护 Mcp-Session-Id，支持 JSON 或内联 SSE 响应）；
 * 2. 若目标端点对 POST initialize 返回 404/405（传统 2024-11-05 HTTP+SSE `/sse` 端点），自动无缝回退为 GET SSE 订阅 `event: endpoint` 再向会话 POST 地址发送请求。
 */
class HttpMcpSession implements McpSession {
  private nextId = 1
  private mode: 'streamable' | 'legacy_sse' = 'streamable'
  private sessionId: string | undefined
  private legacyPostUrl: string | undefined
  private sseAbort: AbortController | undefined
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>()
  private idleTimer: NodeJS.Timeout | undefined
  private initPromise: Promise<void> | undefined
  private cachedTools: McpToolRaw[] | undefined
  private closed = false

  constructor(
    readonly server: ResolvedMcpServer,
    readonly configSignature: string,
    private readonly opts: {
      requestTimeoutMs: number
      idleTtlMs: number
      log: (m: string) => void
      fetchImpl: typeof fetch
    },
  ) {}

  private touchIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    if (this.closed || this.opts.idleTtlMs <= 0) return
    this.idleTimer = setTimeout(() => this.close(), this.opts.idleTtlMs)
    this.idleTimer.unref?.()
  }

  private baseHeaders(extra: Record<string, string> = {}): Record<string, string> {
    return {
      ...(this.server.headers ?? {}),
      ...(this.sessionId ? { 'Mcp-Session-Id': this.sessionId } : {}),
      ...extra,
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
    if (!this.server.url) throw new Error(`远程 MCP「${this.server.name}」未配置 URL`)
    if (this.initPromise) {
      this.touchIdle()
      return this.initPromise
    }
    this.initPromise = (async () => {
      const initParams = {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'roundtable-discussion', version: '1.3.0' },
      }
      try {
        await this.streamableRequest('initialize', initParams)
        await this.streamableNotify('notifications/initialized', {})
        this.mode = 'streamable'
        this.touchIdle()
        return
      } catch (err) {
        if (!(err instanceof FallbackToLegacySseError)) throw err
      }
      // 自动回退到传统 HTTP + SSE 传输
      this.mode = 'legacy_sse'
      await this.startLegacySseStream()
      await this.legacySseRequest('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'roundtable-discussion', version: '1.3.0' },
      })
      await this.legacySseNotify('notifications/initialized', {})
      this.touchIdle()
    })()

    try {
      await this.initPromise
    } catch (e) {
      this.close()
      throw e
    }
  }

  private async streamableRequest(method: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    const id = this.nextId++
    const ctrl = new AbortController()
    const onExtAbort = () => ctrl.abort()
    signal?.addEventListener('abort', onExtAbort, { once: true })
    const timer = setTimeout(() => ctrl.abort(), this.opts.requestTimeoutMs)
    timer.unref?.()
    try {
      const res = await this.opts.fetchImpl(this.server.url!, {
        method: 'POST',
        headers: this.baseHeaders({
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        }),
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
        signal: ctrl.signal,
      })
      if (method === 'initialize' && (res.status === 404 || res.status === 405)) {
        throw new FallbackToLegacySseError()
      }
      if (!res.ok) {
        const detail = (await res.text().catch(() => '')).slice(0, 200)
        throw new Error(`远程 MCP HTTP ${res.status}${detail ? `：${detail}` : ''}`)
      }
      const sid = res.headers.get('mcp-session-id')
      if (sid) this.sessionId = sid
      const ct = (res.headers.get('content-type') ?? '').toLowerCase()
      let rpc: JsonRpcResponse | undefined
      if (ct.includes('text/event-stream')) {
        const text = await res.text()
        rpc = extractJsonRpcFromSseText(text, id)
      } else {
        const text = await res.text()
        const trimmed = text.trim()
        if (trimmed.startsWith('event:') || trimmed.startsWith('data:')) {
          rpc = extractJsonRpcFromSseText(trimmed, id)
        } else {
          rpc = JSON.parse(trimmed) as JsonRpcResponse
        }
      }
      if (!rpc) throw new Error(`远程 MCP 未返回有效的 JSON-RPC 响应（${method}）`)
      if (rpc.error) throw new Error(rpc.error.message || `MCP JSON-RPC 错误 (${rpc.error.code ?? 'unknown'})`)
      return rpc.result
    } catch (err) {
      if (err instanceof FallbackToLegacySseError) throw err
      if (signal?.aborted) throw new Error('请求已取消', { cause: err })
      if (ctrl.signal.aborted) throw new Error(`远程 MCP 请求 ${method} 超时（${this.opts.requestTimeoutMs}ms）`, { cause: err })
      throw err
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onExtAbort)
    }
  }

  private async streamableNotify(method: string, params: Record<string, unknown>): Promise<void> {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), Math.min(5_000, this.opts.requestTimeoutMs))
    timer.unref?.()
    try {
      const res = await this.opts.fetchImpl(this.server.url!, {
        method: 'POST',
        headers: this.baseHeaders({
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        }),
        body: JSON.stringify({ jsonrpc: '2.0', method, params }),
        signal: ctrl.signal,
      })
      const sid = res.headers.get('mcp-session-id')
      if (sid) this.sessionId = sid
    } catch {
      /* 通知帧允许静默忽略 */
    } finally {
      clearTimeout(timer)
    }
  }

  private startLegacySseStream(): Promise<void> {
    return new Promise((resolve, reject) => {
      const ctrl = new AbortController()
      this.sseAbort = ctrl
      let endpointResolved = false
      const handshakeTimer = setTimeout(() => {
        if (!endpointResolved) {
          ctrl.abort()
          reject(new Error(`远程 MCP SSE 握手超时（${this.opts.requestTimeoutMs}ms）`))
        }
      }, this.opts.requestTimeoutMs)
      handshakeTimer.unref?.()

      const dispatchSseEvent = (eventName: string, data: string) => {
        if (eventName === 'endpoint') {
          try {
            this.legacyPostUrl = new URL(data.trim(), this.server.url!).toString()
            if (!endpointResolved) {
              endpointResolved = true
              clearTimeout(handshakeTimer)
              resolve()
            }
          } catch (e) {
            if (!endpointResolved) {
              endpointResolved = true
              clearTimeout(handshakeTimer)
              reject(new Error(`远程 MCP SSE endpoint 地址非法：${(e as Error).message}`))
            }
          }
          return
        }
        const trimmed = data.trim()
        if (!trimmed.startsWith('{')) return
        try {
          const msg = JSON.parse(trimmed) as JsonRpcResponse
          if (typeof msg.id !== 'number') return
          const waiter = this.pending.get(msg.id)
          if (!waiter) return
          this.pending.delete(msg.id)
          clearTimeout(waiter.timer)
          if (msg.error) waiter.reject(new Error(msg.error.message || `MCP JSON-RPC 错误 (${msg.error.code ?? 'unknown'})`))
          else waiter.resolve(msg.result)
        } catch {
          /* ignore */
        }
      }

      void (async () => {
        try {
          const res = await this.opts.fetchImpl(this.server.url!, {
            method: 'GET',
            headers: this.baseHeaders({ Accept: 'text/event-stream' }),
            signal: ctrl.signal,
          })
          if (!res.ok || !res.body) {
            throw new Error(`远程 MCP SSE 连接失败（HTTP ${res.status}）`)
          }
          const reader = res.body.getReader()
          const decoder = new TextDecoder()
          let buf = ''
          let curEvent = 'message'
          let curData: string[] = []
          for (;;) {
            const { value, done } = await reader.read()
            if (done) break
            buf += decoder.decode(value, { stream: true })
            let nl: number
            while ((nl = buf.indexOf('\n')) !== -1) {
              const line = buf.slice(0, nl).replace(/\r$/, '')
              buf = buf.slice(nl + 1)
              if (line === '') {
                if (curData.length > 0) dispatchSseEvent(curEvent, curData.join('\n'))
                curEvent = 'message'
                curData = []
              } else if (line.startsWith('event:')) {
                curEvent = line.slice(6).trim()
              } else if (line.startsWith('data:')) {
                curData.push(line.slice(5).trimStart())
              }
            }
          }
          if (curData.length > 0) dispatchSseEvent(curEvent, curData.join('\n'))
          if (!this.closed) {
            this.rejectAllPending(new Error(`远程 MCP SSE 连接已断开（${this.server.name}）`))
            this.initPromise = undefined
          }
        } catch (err) {
          clearTimeout(handshakeTimer)
          if (!endpointResolved) {
            endpointResolved = true
            reject(err as Error)
          } else if (!this.closed) {
            this.rejectAllPending(err as Error)
            this.initPromise = undefined
          }
        }
      })()
    })
  }

  private legacySseRequest(method: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    if (!this.legacyPostUrl) return Promise.reject(new Error('远程 MCP SSE 尚未协商 endpoint'))
    if (signal?.aborted) return Promise.reject(new Error('请求已取消'))
    const id = this.nextId++
    return new Promise((resolve, reject) => {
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
        reject(new Error(`远程 MCP SSE 请求 ${method} 超时（${this.opts.requestTimeoutMs}ms）`))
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

      void this.opts
        .fetchImpl(this.legacyPostUrl!, {
          method: 'POST',
          headers: this.baseHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
          signal,
        })
        .then(async (res) => {
          if (!res.ok) {
            const detail = (await res.text().catch(() => '')).slice(0, 200)
            const w = this.pending.get(id)
            if (w) {
              this.pending.delete(id)
              clearTimeout(w.timer)
              signal?.removeEventListener('abort', onAbort)
              w.reject(new Error(`远程 MCP SSE POST 返回 HTTP ${res.status}${detail ? `：${detail}` : ''}`))
            }
            return
          }
          // 部分实现直接在 POST 响应体返回 JSON-RPC，同时兼容
          const ct = (res.headers.get('content-type') ?? '').toLowerCase()
          if (ct.includes('application/json')) {
            const text = (await res.text().catch(() => '')).trim()
            if (text.startsWith('{')) {
              const rpc = JSON.parse(text) as JsonRpcResponse
              if (rpc.id === id) {
                const w = this.pending.get(id)
                if (w) {
                  this.pending.delete(id)
                  clearTimeout(w.timer)
                  signal?.removeEventListener('abort', onAbort)
                  if (rpc.error) w.reject(new Error(rpc.error.message || 'MCP 错误'))
                  else w.resolve(rpc.result)
                }
              }
            }
          }
        })
        .catch((err: Error) => {
          const w = this.pending.get(id)
          if (w) {
            this.pending.delete(id)
            clearTimeout(w.timer)
            signal?.removeEventListener('abort', onAbort)
            w.reject(err)
          }
        })
    })
  }

  private async legacySseNotify(method: string, params: Record<string, unknown>): Promise<void> {
    if (!this.legacyPostUrl) return
    try {
      await this.opts.fetchImpl(this.legacyPostUrl, {
        method: 'POST',
        headers: this.baseHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ jsonrpc: '2.0', method, params }),
      })
    } catch {
      /* ignore */
    }
  }

  private dispatchRequest(method: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    return this.mode === 'legacy_sse' ? this.legacySseRequest(method, params, signal) : this.streamableRequest(method, params, signal)
  }

  async listTools(): Promise<McpToolRaw[]> {
    if (this.cachedTools) {
      this.touchIdle()
      return this.cachedTools
    }
    await this.ensureStarted()
    const res = (await this.dispatchRequest('tools/list', {})) as { tools?: unknown } | undefined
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
    const redact = createRedactor(extractSensitiveMcpValues([this.server]))
    const result = await this.dispatchRequest('tools/call', { name: toolName, arguments: args }, signal)
    return formatMcpCallResult(result, redact)
  }

  close(): void {
    this.closed = true
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = undefined
    }
    this.rejectAllPending(new Error(`MCP 会话已关闭（${this.server.name}）`))
    if (this.sseAbort) {
      this.sseAbort.abort()
      this.sseAbort = undefined
    }
    this.initPromise = undefined
  }
}

class FallbackToLegacySseError extends Error {}

export class DiscussionMcpHost {
  private readonly sessions = new Map<string, McpSession>()
  private readonly requestTimeoutMs: number
  private readonly idleTtlMs: number
  private readonly log: (line: string) => void
  private readonly spawnImpl: typeof spawn
  private readonly fetchImpl: typeof fetch

  constructor(opts: DiscussionMcpHostOptions = {}) {
    this.requestTimeoutMs = opts.requestTimeoutMs ?? 15_000
    this.idleTtlMs = opts.idleTtlMs ?? 45_000
    this.log = opts.log ?? (() => {})
    this.spawnImpl = opts.spawnImpl ?? spawn
    this.fetchImpl = opts.fetchImpl ?? fetch
  }

  private createSession(server: ResolvedMcpServer, sig: string): McpSession {
    if (server.transport === 'http') {
      return new HttpMcpSession(server, sig, {
        requestTimeoutMs: this.requestTimeoutMs,
        idleTtlMs: this.idleTtlMs,
        log: this.log,
        fetchImpl: this.fetchImpl,
      })
    }
    return new StdioMcpSession(server, sig, {
      requestTimeoutMs: this.requestTimeoutMs,
      idleTtlMs: this.idleTtlMs,
      log: this.log,
      spawnImpl: this.spawnImpl,
    })
  }

  private sessionFor(server: ResolvedMcpServer): McpSession {
    const sig = JSON.stringify([
      server.transport ?? 'stdio',
      server.command,
      server.args,
      server.url ?? '',
      server.headers ?? {},
      server.env,
    ])
    const existing = this.sessions.get(server.id)
    if (existing && existing.configSignature === sig) {
      return existing
    }
    if (existing) existing.close()
    const created = this.createSession(server, sig)
    this.sessions.set(server.id, created)
    return created
  }

  /** 现场连接单台 MCP 服务器并返回它提供的全部工具（供工具页连接测试与勾选只读白名单使用） */
  async probeServer(server: ResolvedMcpServer): Promise<Array<{ name: string; description?: string }>> {
    const session = this.createSession(server, 'probe')
    try {
      const tools = await session.listTools()
      return tools.map((t) => ({ name: t.name, ...(t.description ? { description: t.description } : {}) }))
    } finally {
      session.close()
    }
  }

  /** 为已开启 allowInDiscussion 的 MCP 服务器集合发现并按单工具白名单过滤包装成 LlmTool[] */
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
        const whitelist = server.allowedDiscussionTools ? new Set(server.allowedDiscussionTools) : undefined
        for (const t of rawTools) {
          if (whitelist && !whitelist.has(t.name)) continue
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
