// WebSocket 事件推送。客户端发 { type: 'subscribe' | 'unsubscribe', roomId } 订阅房间；
// 服务端按房间广播事件，每个连接的待发事件按 50ms 合并成一批，同一条消息的连续增量拼成一条。
import type { IncomingMessage, Server as HttpServer } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocketServer, type WebSocket } from 'ws'
import { isSameOriginIncoming, sessionTokenFromCookieHeader, type SessionStore } from './auth.js'

export type ServerEvent = { type: string; roomId?: string; [k: string]: unknown }

type ClientMessage = { type: 'subscribe'; roomId: string } | { type: 'unsubscribe'; roomId: string } | { type: 'ping' }

const FLUSH_MS = 50
const DEFAULT_HEARTBEAT_MS = 30_000
const DEFAULT_MAX_QUEUE = 2048
export const DEFAULT_WS_MAX_PAYLOAD = 1 * 1024 * 1024 // 1 MB

type Conn = {
  ws: WebSocket
  rooms: Set<string>
  queue: ServerEvent[]
  timer: NodeJS.Timeout | undefined
  alive: boolean
}

/** 事件合并：连续两条 engine:delta 若同属一条消息，文本拼接 */
export function coalesce(events: ServerEvent[]): ServerEvent[] {
  const out: ServerEvent[] = []
  for (const e of events) {
    const prev = out[out.length - 1]
    if (
      prev &&
      e.type === 'engine:delta' &&
      prev.type === 'engine:delta' &&
      prev.roomId === e.roomId &&
      prev.messageId === e.messageId &&
      typeof prev.text === 'string' &&
      typeof e.text === 'string'
    ) {
      out[out.length - 1] = { ...prev, text: prev.text + e.text }
    } else {
      out.push(e)
    }
  }
  return out
}

export type BroadcasterOptions = {
  flushMs?: number
  /** 服务端 ping 探测半开死连接的间隔（毫秒）；0 表示关闭心跳 */
  heartbeatMs?: number
  /** 单连接待发队列积压上限，防止慢消费者拖垮内存 */
  maxQueueSize?: number
}

export class Broadcaster {
  private readonly conns = new Set<Conn>()
  private readonly listeners = new Set<(event: ServerEvent) => void>()
  private readonly flushMs: number
  private readonly heartbeatMs: number
  private readonly maxQueueSize: number
  private heartbeatTimer: NodeJS.Timeout | undefined

  constructor(opts: number | BroadcasterOptions = FLUSH_MS) {
    if (typeof opts === 'number') {
      this.flushMs = opts
      this.heartbeatMs = DEFAULT_HEARTBEAT_MS
      this.maxQueueSize = DEFAULT_MAX_QUEUE
    } else {
      this.flushMs = opts.flushMs ?? FLUSH_MS
      this.heartbeatMs = opts.heartbeatMs ?? DEFAULT_HEARTBEAT_MS
      this.maxQueueSize = opts.maxQueueSize ?? DEFAULT_MAX_QUEUE
    }
  }

  private ensureHeartbeat(): void {
    if (this.heartbeatTimer || this.heartbeatMs <= 0 || this.conns.size === 0) return
    this.heartbeatTimer = setInterval(() => this.sweepDeadConnections(), this.heartbeatMs)
    this.heartbeatTimer.unref?.()
  }

  private stopHeartbeatIfIdle(): void {
    if (this.conns.size === 0 && this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = undefined
    }
  }

  /** 主动探测一次所有连接：淘汰上轮未回 pong 的半开僵尸连接 */
  sweepDeadConnections(): number {
    let terminated = 0
    for (const conn of [...this.conns]) {
      if (!conn.alive) {
        if (conn.timer) clearTimeout(conn.timer)
        this.conns.delete(conn)
        try {
          conn.ws.terminate()
        } catch {
          /* ignore */
        }
        terminated += 1
        continue
      }
      conn.alive = false
      if (conn.ws.readyState === conn.ws.OPEN) {
        try {
          conn.ws.ping()
        } catch {
          /* ignore */
        }
      }
    }
    this.stopHeartbeatIfIdle()
    return terminated
  }

  /** 进程内直接订阅全部广播事件（供桌面端原生系统通知使用） */
  subscribe(listener: (event: ServerEvent) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** 给某房间的所有订阅者；roomId 为空则给所有连接 */
  emit(event: ServerEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch {
        /* 进程内订阅者异常不影响 WebSocket 广播 */
      }
    }
    for (const conn of [...this.conns]) {
      if (event.roomId !== undefined && !conn.rooms.has(event.roomId)) continue
      if (conn.queue.length >= this.maxQueueSize) {
        if (conn.timer) clearTimeout(conn.timer)
        this.conns.delete(conn)
        try {
          conn.ws.close(1008, 'slow consumer queue overflow')
        } catch {
          /* ignore */
        }
        continue
      }
      conn.queue.push(event)
      if (!conn.timer) conn.timer = setTimeout(() => this.flush(conn), this.flushMs)
    }
  }

  private flush(conn: Conn): void {
    conn.timer = undefined
    if (conn.queue.length === 0) return
    const batch = coalesce(conn.queue)
    conn.queue = []
    if (conn.ws.readyState === conn.ws.OPEN) conn.ws.send(JSON.stringify({ type: 'batch', events: batch }))
  }

  attach(ws: WebSocket): void {
    const conn: Conn = { ws, rooms: new Set(), queue: [], timer: undefined, alive: true }
    this.conns.add(conn)
    this.ensureHeartbeat()
    ws.on('pong', () => {
      conn.alive = true
    })
    ws.on('message', (data) => {
      conn.alive = true
      let msg: ClientMessage
      try {
        msg = JSON.parse(String(data)) as ClientMessage
      } catch {
        ws.send(JSON.stringify({ type: 'error', code: 'invalid_message', message: '消息不是 JSON' }))
        return
      }
      if (msg.type === 'subscribe' && typeof msg.roomId === 'string') conn.rooms.add(msg.roomId)
      else if (msg.type === 'unsubscribe' && typeof msg.roomId === 'string') conn.rooms.delete(msg.roomId)
      else if (msg.type === 'ping') ws.send(JSON.stringify({ type: 'pong' }))
    })
    ws.on('close', () => {
      if (conn.timer) clearTimeout(conn.timer)
      this.conns.delete(conn)
      this.stopHeartbeatIfIdle()
    })
    ws.on('error', () => {
      /* 超大帧或异常连接由 ws 触发 error 并随后 close */
    })
  }

  get connectionCount(): number {
    return this.conns.size
  }

  closeAll(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = undefined
    }
    for (const conn of this.conns) {
      if (conn.timer) clearTimeout(conn.timer)
      conn.ws.close(1001, 'server shutting down')
    }
    this.conns.clear()
    this.listeners.clear()
  }
}

/** 把 WebSocket 挂到已有的 http.Server 上，升级前校验同源与 Cookie 里的会话鉴权 */
export function attachWebSocket(
  server: HttpServer,
  sessions: SessionStore,
  broadcaster: Broadcaster,
  pathOrOpts: string | { path?: string; maxPayload?: number } = '/ws',
): WebSocketServer {
  const path = typeof pathOrOpts === 'string' ? pathOrOpts : (pathOrOpts.path ?? '/ws')
  const maxPayload = typeof pathOrOpts === 'string' ? DEFAULT_WS_MAX_PAYLOAD : (pathOrOpts.maxPayload ?? DEFAULT_WS_MAX_PAYLOAD)
  const wss = new WebSocketServer({ noServer: true, maxPayload })
  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (url.pathname !== path) {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n')
      socket.destroy()
      return
    }
    if (!isSameOriginIncoming(req)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n')
      socket.destroy()
      return
    }
    const session = sessions.get(sessionTokenFromCookieHeader(req.headers.cookie))
    if (!session) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n')
      socket.destroy()
      return
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      broadcaster.attach(ws)
      wss.emit('connection', ws, req)
    })
  })
  return wss
}
