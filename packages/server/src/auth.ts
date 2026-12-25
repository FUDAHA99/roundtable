// 单用户认证与公网安全防护：
// 1. 密码用 Node 内置 scrypt 哈希；
// 2. 会话支持可选落盘持久化（服务重启/容器升级不掉线，文件权限 0600）；
// 3. 登录防爆破按客户端 IP 独立计数并采用指数退避（防扫描器锁死主人自己）；
// 4. 提供 HTTP 写接口与 WebSocket 握手的 Origin 同源校验（防 CSRF / CSWSH）。
import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import type { IncomingMessage } from 'node:http'
import { dirname } from 'node:path'
import { promisify } from 'node:util'
import type { Context, MiddlewareHandler } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { ApiError } from './errors.js'

const scrypt = promisify(scryptCb)

const HASH_PREFIX = 'scrypt$'
const KEY_LEN = 64

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16)
  const key = (await scrypt(password, salt, KEY_LEN)) as Buffer
  return `${HASH_PREFIX}${salt.toString('base64')}$${key.toString('base64')}`
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  if (!stored.startsWith(HASH_PREFIX)) return false
  const [, saltB64, keyB64] = stored.split('$')
  if (!saltB64 || !keyB64) return false
  const expected = Buffer.from(keyB64, 'base64')
  const actual = (await scrypt(password, Buffer.from(saltB64, 'base64'), expected.length)) as Buffer
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

export const SESSION_COOKIE = 'rt_session'
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000

export type Session = { token: string; createdAt: number; expiresAt: number }

export type SessionStoreOptions = {
  now?: () => number
  /** 可选会话持久化文件路径（如 <dataDir>/sessions.json）；不传则为纯内存模式 */
  persistFile?: string
}

export class SessionStore {
  private readonly sessions = new Map<string, Session>()
  private readonly now: () => number
  private readonly persistFile?: string

  constructor(nowOrOpts?: (() => number) | SessionStoreOptions) {
    if (typeof nowOrOpts === 'function') {
      this.now = nowOrOpts
    } else {
      this.now = nowOrOpts?.now ?? Date.now
      this.persistFile = nowOrOpts?.persistFile
    }
    this.loadFromDisk()
  }

  private loadFromDisk(): void {
    if (!this.persistFile || !existsSync(this.persistFile)) return
    try {
      const raw = JSON.parse(readFileSync(this.persistFile, 'utf8')) as { sessions?: Session[] }
      const now = this.now()
      for (const item of raw.sessions ?? []) {
        if (
          item &&
          typeof item.token === 'string' &&
          typeof item.createdAt === 'number' &&
          typeof item.expiresAt === 'number' &&
          item.expiresAt > now
        ) {
          this.sessions.set(item.token, item)
        }
      }
    } catch {
      /* 损坏的会话缓存静默忽略，重新登录即可恢复 */
    }
  }

  private saveToDisk(): void {
    if (!this.persistFile) return
    try {
      const now = this.now()
      const valid: Session[] = []
      for (const [k, s] of this.sessions) {
        if (s.expiresAt <= now) this.sessions.delete(k)
        else valid.push(s)
      }
      mkdirSync(dirname(this.persistFile), { recursive: true })
      const tmp = `${this.persistFile}.${process.pid}.tmp`
      writeFileSync(tmp, JSON.stringify({ sessions: valid }), { encoding: 'utf8', mode: 0o600 })
      renameSync(tmp, this.persistFile)
    } catch {
      /* 磁盘瞬时写失败不阻断内存态认证 */
    }
  }

  create(): Session {
    const token = randomBytes(32).toString('base64url')
    const createdAt = this.now()
    const s = { token, createdAt, expiresAt: createdAt + SESSION_TTL_MS }
    this.sessions.set(token, s)
    this.saveToDisk()
    return s
  }

  get(token: string | undefined): Session | undefined {
    if (!token) return undefined
    const s = this.sessions.get(token)
    if (!s) return undefined
    if (s.expiresAt <= this.now()) {
      this.sessions.delete(token)
      this.saveToDisk()
      return undefined
    }
    return s
  }

  revoke(token: string | undefined): void {
    if (token && this.sessions.delete(token)) {
      this.saveToDisk()
    }
  }

  revokeAll(): void {
    this.sessions.clear()
    this.saveToDisk()
  }

  /** 改密码后：保留当前会话，其它设备 / 浏览器的会话全部失效 */
  revokeAllExcept(keepToken: string | undefined): number {
    let removed = 0
    for (const token of [...this.sessions.keys()]) {
      if (token !== keepToken) {
        this.sessions.delete(token)
        removed += 1
      }
    }
    if (removed > 0) this.saveToDisk()
    return removed
  }
}

type IpBucket = {
  failures: number
  strikes: number
  lockedUntil: number
}

const MAX_THROTTLE_BUCKETS = 2048
const MAX_LOCK_MS = 15 * 60_000

/** 按客户端 IP 独立计数 + 指数退避锁定，防止暴力猜密码及扫描器锁死合法主人 IP */
export class LoginThrottle {
  private readonly buckets = new Map<string, IpBucket>()

  constructor(
    private readonly maxFailures = 5,
    private readonly baseLockMs = 30_000,
    private readonly now: () => number = Date.now,
  ) {}

  private bucketOf(key: string): IpBucket {
    const existing = this.buckets.get(key)
    if (existing) {
      // 刷新插入顺序以近似 LRU
      this.buckets.delete(key)
      this.buckets.set(key, existing)
      return existing
    }
    if (this.buckets.size >= MAX_THROTTLE_BUCKETS) {
      const oldest = this.buckets.keys().next().value
      if (oldest !== undefined) this.buckets.delete(oldest)
    }
    const created: IpBucket = { failures: 0, strikes: 0, lockedUntil: 0 }
    this.buckets.set(key, created)
    return created
  }

  check(ipKey = 'local'): void {
    const b = this.buckets.get(ipKey)
    if (!b) return
    const now = this.now()
    if (b.lockedUntil > now) {
      const secs = Math.ceil((b.lockedUntil - now) / 1000)
      throw new ApiError(429, 'too_many_attempts', `密码错误次数过多，请 ${secs} 秒后再试`)
    }
  }

  fail(ipKey = 'local'): void {
    const b = this.bucketOf(ipKey)
    b.failures += 1
    if (b.failures >= this.maxFailures) {
      b.failures = 0
      const duration = Math.min(MAX_LOCK_MS, this.baseLockMs * 2 ** b.strikes)
      b.strikes += 1
      b.lockedUntil = this.now() + duration
    }
  }

  succeed(ipKey = 'local'): void {
    this.buckets.delete(ipKey)
  }
}

export function isLoopbackIp(ip: string | undefined): boolean {
  if (!ip) return false
  const clean = ip.trim().toLowerCase()
  return clean === '127.0.0.1' || clean === '::1' || clean === '::ffff:127.0.0.1' || clean === 'local'
}

/** 提取客户端标识 IP（仅在信任反向代理或回环连接时采纳 X-Forwarded-For / X-Real-IP，防止公网直连伪造请求头绕过限流） */
export function clientIpFromHeaders(headers: { get(name: string): string | null | undefined }, fallback = 'local'): string {
  const xff = headers.get('x-forwarded-for')
  if (xff) {
    const first = xff.split(',')[0]?.trim()
    if (first) return first
  }
  const realIp = headers.get('x-real-ip')?.trim()
  if (realIp) return realIp
  return fallback
}

export function resolveClientIp(opts: {
  headers: { get(name: string): string | null | undefined }
  remoteAddress?: string
  trustProxy?: boolean
}): string {
  const remote = opts.remoteAddress?.trim()
  // 显式开启 TRUST_PROXY=1、无底层 socket（内存单测）或连接来自本机回环反代（如宿主机 Caddy）时才信任转发头
  if (opts.trustProxy || !remote || isLoopbackIp(remote)) {
    return clientIpFromHeaders(opts.headers, remote || 'local')
  }
  return remote
}

export function remoteAddressOf(c: { env?: unknown }): string | undefined {
  const incoming = (c.env as { incoming?: IncomingMessage } | undefined)?.incoming
  return incoming?.socket?.remoteAddress
}

/**
 * 校验浏览器请求携带的 Origin 是否与当前服务 Host / X-Forwarded-Host 同源。
 * - 未携带 Origin 头（如 CLI、测试客户端或同源 GET）：返回 true；
 * - 携带 Origin（如 "null" 或跨站域名）：严格核对 host（含端口）一致才放行。
 */
export function isSameOriginRequest(opts: {
  origin: string | undefined | null
  host: string | undefined | null
  forwardedHost?: string | undefined | null
}): boolean {
  const rawOrigin = opts.origin?.trim()
  if (!rawOrigin) return true
  if (rawOrigin === 'null') return false
  let originHost: string
  try {
    originHost = new URL(rawOrigin).host.toLowerCase()
  } catch {
    return false
  }
  const effectiveHost = (opts.forwardedHost?.split(',')[0]?.trim() || opts.host?.trim() || '').toLowerCase()
  if (!effectiveHost) return false
  return originHost === effectiveHost
}

export function isSameOriginIncoming(req: IncomingMessage): boolean {
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined
  const host = typeof req.headers.host === 'string' ? req.headers.host : undefined
  const xfh = req.headers['x-forwarded-host']
  const forwardedHost = Array.isArray(xfh) ? xfh[0] : xfh
  return isSameOriginRequest({ origin, host, forwardedHost })
}

/** Hono 中间件：拦截跨站写请求（跳过无 Cookie 鉴权的公开 /api/webhooks/* 接口） */
export function requireSameOrigin(): MiddlewareHandler {
  return async (c, next) => {
    const method = c.req.method.toUpperCase()
    if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS' && !c.req.path.startsWith('/api/webhooks/')) {
      const ok = isSameOriginRequest({
        origin: c.req.header('origin'),
        host: c.req.header('host'),
        forwardedHost: c.req.header('x-forwarded-host'),
      })
      if (!ok) {
        throw ApiError.forbidden('拒绝跨站请求：Origin 与当前服务地址不一致', 'cross_origin_forbidden')
      }
    }
    await next()
  }
}

/** 桌面模式的一次性本地令牌 */
export class LocalTokenGate {
  private token: string | undefined
  constructor(enabled: boolean) {
    if (enabled) this.token = randomBytes(32).toString('base64url')
  }
  /** 壳进程读一次，拼进窗口 URL */
  peek(): string | undefined {
    return this.token
  }
  /** 用掉即作废 */
  consume(candidate: string | undefined): boolean {
    if (!this.token || !candidate) return false
    const ok = this.token.length === candidate.length && timingSafeEqual(Buffer.from(this.token), Buffer.from(candidate))
    if (ok) this.token = undefined
    return ok
  }
}

export type AuthOptions = {
  /** 反向代理终止 HTTPS 时设 true，Cookie 带 Secure */
  cookieSecure?: boolean
}

export function issueSessionCookie(c: Context, session: Session, opts: AuthOptions = {}): void {
  setCookie(c, SESSION_COOKIE, session.token, {
    path: '/',
    httpOnly: true,
    sameSite: 'Lax',
    secure: !!opts.cookieSecure,
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  })
}

export function clearSessionCookie(c: Context): void {
  deleteCookie(c, SESSION_COOKIE, { path: '/' })
}

export function sessionTokenOf(c: Context): string | undefined {
  return getCookie(c, SESSION_COOKIE)
}

/** 从原始 Cookie 头里取会话令牌（WebSocket 升级请求用，没有 Hono Context） */
export function sessionTokenFromCookieHeader(header: string | undefined): string | undefined {
  if (!header) return undefined
  for (const part of header.split(';')) {
    const [k, ...rest] = part.trim().split('=')
    if (k === SESSION_COOKIE) return rest.join('=')
  }
  return undefined
}

export function requireAuth(sessions: SessionStore): MiddlewareHandler {
  return async (c, next) => {
    const s = sessions.get(sessionTokenOf(c))
    if (!s) throw ApiError.unauthorized()
    c.set('session', s)
    await next()
  }
}
