/**
 * qunica 房间作为讨论记录来源，以及把摘要发回房间。
 *
 * ⚠️ 未经实机验证：写这份代码时 qunica 没装在本机，R3 探测（probes/qunica-api.mjs）没有跑过，
 * 下面所有端点路径和字段名都来自阅读 qunica 前端源码。若实际响应不同，只需改
 * 「字段读取（集中在这里）」那一段和 `endpoints`，其余逻辑不用动。字段名对不上时会 console.warn 点名字段。
 *
 * 目前假定的 REST（base http://127.0.0.1:8765，前缀 /api/v2，Bearer JWT）：
 *   POST /auth/login {email,password}                  → {access_token}
 *   GET  /groups/{id}                                  → {id, name|title}
 *   GET  /groups/{id}/members                          → [{user_id, display_name}]
 *   GET  /agents                                       → [{id, name}]
 *   GET  /groups/{id}/messages?limit=&before=&thread_id= → 一页消息；before=某条 id 翻更早的一页
 *        消息：{id, group_id, thread_id, sender_type 'user'|'agent'|'system', sender_id, message_type, content, created_at}
 *        翻页不依赖页内是升序还是降序、before 是开区间还是闭区间：按 created_at 找每页最旧一条当游标，按 id 去重。
 *        后端源码（sligter/qunica backend-rs api/messages.rs）里 limit 会被悄悄夹到 [1,100]、before 是 rowid < 的开区间，
 *        所以这里不按"页不满"判断最后一页，一直翻到空页（或整页都已读过）为止；请求的 pageSize 大于 100 也不会漏。
 *   POST /groups/{id}/messages {content, attachments: [], thread_id?}   （thread_id 放 body 属猜测）
 */
import type { Transcript, TranscriptMessage } from '../types.js'
import { inferRole } from './roles.js'
import type { TranscriptSource } from './types.js'

export const QUNICA_EMAIL_ENV = 'QUNICA_EMAIL'
export const QUNICA_PASSWORD_ENV = 'QUNICA_PASSWORD'
const DEFAULT_TOKEN_ENV = 'QUNICA_TOKEN'
const DEFAULT_PAGE_SIZE = 100
const DEFAULT_TIMEOUT_MS = 30_000
const BODY_EXCERPT = 200
const FIELDS_HINT = '若字段名有变请修改 src/source/qunica.ts 的字段读取部分'

/**
 * 所有 qunica HTTP 层的错误：message 已是中文且点名端点；status 为空表示连接层失败（没拿到响应头），
 * 有 status 表示已收到响应（非 2xx、读响应体失败、或响应不是预期形状）。
 */
export class QunicaError extends Error {
  constructor(
    message: string,
    readonly endpoint: string,
    readonly status?: number,
    options?: ErrorOptions,
  ) {
    super(message, options)
    this.name = 'QunicaError'
  }
}

// ---------- 端点 ----------
const endpoints = {
  login: () => '/auth/login',
  group: (groupId: string) => `/groups/${encodeURIComponent(groupId)}`,
  members: (groupId: string) => `/groups/${encodeURIComponent(groupId)}/members`,
  agents: () => '/agents',
  messages: (groupId: string) => `/groups/${encodeURIComponent(groupId)}/messages`,
}

// ---------- 字段读取（集中在这里，方便按实际响应修正） ----------
type QunicaMessage = {
  id: string
  senderType?: string
  senderId?: string
  messageType?: string
  /** 原样保留：不是字串时要能提醒"内容是结构化的" */
  content: unknown
  createdAt?: string
}

function str(v: unknown): string | undefined {
  if (typeof v === 'string') return v
  if (typeof v === 'number') return String(v)
  return undefined
}

function asRecord(v: unknown): Record<string, unknown> | undefined {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined
}

const keysOf = (v: unknown): string => Object.keys(asRecord(v) ?? {}).join(', ') || '（空对象）'

/** 房间名：name，其次 title */
function readGroupName(raw: unknown): string | undefined {
  const r = asRecord(raw)
  return str(r?.name)?.trim() || str(r?.title)?.trim() || undefined
}

/** 成员 → user_id → display_name */
function readMemberNames(list: unknown[]): Map<string, string> {
  const out = new Map<string, string>()
  for (const item of list) {
    const r = asRecord(item)
    const id = str(r?.user_id)
    const name = str(r?.display_name)?.trim()
    if (id && name) out.set(id, name)
  }
  return out
}

/** agent → id → name */
function readAgentNames(list: unknown[]): Map<string, string> {
  const out = new Map<string, string>()
  for (const item of list) {
    const r = asRecord(item)
    const id = str(r?.id)
    const name = str(r?.name)?.trim()
    if (id && name) out.set(id, name)
  }
  return out
}

function readMessage(raw: unknown, endpoint: string): QunicaMessage {
  const r = asRecord(raw)
  const id = str(r?.id)
  if (!r || !id) {
    throw new QunicaError(`qunica GET ${endpoint} 返回的消息缺少 id 字段，无法翻页：${excerpt(JSON.stringify(raw))}`, endpoint)
  }
  return {
    id,
    senderType: str(r.sender_type),
    senderId: str(r.sender_id),
    messageType: str(r.message_type),
    content: r.content,
    createdAt: str(r.created_at),
  }
}

function readAccessToken(raw: unknown): string | undefined {
  return str(asRecord(raw)?.access_token)?.trim() || undefined
}

/**
 * 列表接口有时直接返回数组，有时包成 {items|data|messages|members|agents: []}。
 * 两种都不是时报错并列出顶层字段，方便对照实际响应改字段名。
 */
function unwrapList(raw: unknown, endpoint: string): unknown[] {
  if (Array.isArray(raw)) return raw
  const r = asRecord(raw)
  if (r) {
    for (const k of ['items', 'data', 'messages', 'members', 'agents', 'results']) {
      if (Array.isArray(r[k])) return r[k] as unknown[]
    }
    throw new QunicaError(`qunica GET ${endpoint} 返回的不是数组，顶层字段：${keysOf(r)}`, endpoint)
  }
  throw new QunicaError(`qunica GET ${endpoint} 返回的不是数组：${excerpt(JSON.stringify(raw))}`, endpoint)
}

// ---------- HTTP ----------
type ApiInit = { method?: 'GET' | 'POST'; token?: string; body?: unknown; tokenEnv?: string; timeoutMs?: number }

function excerpt(text: string | undefined): string {
  const t = (text ?? '').replace(/\s+/g, ' ').trim()
  return t.length > BODY_EXCERPT ? `${t.slice(0, BODY_EXCERPT)}…` : t || '（空响应）'
}

function describeFailure(status: number, method: string, path: string, body: string, tokenEnv: string): string {
  const where = `${method} ${path}`
  if (status === 401 && path === endpoints.login()) {
    return `qunica 登录失败（${where} 返回 401）：邮箱或密码不正确，请检查环境变量 ${QUNICA_EMAIL_ENV} / ${QUNICA_PASSWORD_ENV}。响应：${excerpt(body)}`
  }
  if (status === 401) {
    return `qunica ${where} 返回 401：token 无效或已过期。请重新设置环境变量 ${tokenEnv}=<access_token>（可用 npm run probe:qunica 登录后获得），或设置 ${QUNICA_EMAIL_ENV} / ${QUNICA_PASSWORD_ENV} 让程序自动登录。响应：${excerpt(body)}`
  }
  return `qunica ${where} 返回 ${status}：${excerpt(body)}`
}

const isTimeout = (e: unknown): boolean => (e as { name?: unknown } | null)?.name === 'TimeoutError'
const reasonOf = (e: unknown): string => (e as Error)?.message || String(e)

async function api(baseUrl: string, path: string, init: ApiInit, fetchImpl: typeof fetch): Promise<unknown> {
  const method = init.method ?? 'GET'
  const timeoutMs = init.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const url = `${baseUrl.replace(/\/+$/, '')}/api/v2${path}`
  const headers: Record<string, string> = { accept: 'application/json' }
  if (init.body !== undefined) headers['content-type'] = 'application/json'
  if (init.token) headers.authorization = `Bearer ${init.token}`
  let res: Response
  try {
    res = await fetchImpl(url, {
      method,
      headers,
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (e) {
    // 服务在但卡住了和根本没启动是两回事，提示分开说
    const hint = isTimeout(e)
      ? `超过 ${timeoutMs}ms 未响应。请确认 qunica 桌面版没有卡住，或调大超时（timeoutMs）。`
      : `请确认 qunica 桌面版已启动，且 qunica.baseUrl 配置正确。`
    throw new QunicaError(`无法连接 qunica：${method} ${path}（${url}）：${reasonOf(e)}。${hint}`, path, undefined, { cause: e })
  }
  // 超时信号也管到读响应体这一步；连接中途断开也在这里冒出来，同样要变成点名端点的中文错误
  let text: string
  try {
    text = await res.text()
  } catch (e) {
    const hint = isTimeout(e) ? `：超过 ${timeoutMs}ms 未读完响应` : ''
    throw new QunicaError(`qunica ${method} ${path} 读取响应失败（已收到 ${res.status}）：${reasonOf(e)}${hint}`, path, res.status, {
      cause: e,
    })
  }
  if (!res.ok) {
    throw new QunicaError(describeFailure(res.status, method, path, text, init.tokenEnv ?? DEFAULT_TOKEN_ENV), path, res.status)
  }
  if (!text.trim()) return undefined
  try {
    return JSON.parse(text)
  } catch {
    throw new QunicaError(`qunica ${method} ${path} 返回的不是合法 JSON：${excerpt(text)}`, path, res.status)
  }
}

// ---------- 登录与 token ----------
export async function qunicaLogin(baseUrl: string, email: string, password: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  const path = endpoints.login()
  const raw = await api(baseUrl, path, { method: 'POST', body: { email, password } }, fetchImpl)
  const token = readAccessToken(raw)
  if (!token) throw new QunicaError(`qunica POST ${path} 的响应里没有 access_token：${excerpt(JSON.stringify(raw))}`, path)
  return token
}

/** 没有凭据时的两种办法（resolveQunicaToken 的报错和 sync --post 的只落盘提示共用，措辞只在这里维护） */
export function describeMissingCredentials(cfg: { qunica: { baseUrl: string; tokenEnv: string } }): string {
  return (
    `没有 qunica 凭据。请任选一种：` +
    `1）设置环境变量 ${cfg.qunica.tokenEnv}=<access_token>（可用 npm run probe:qunica 登录后获得）；` +
    `2）同时设置 ${QUNICA_EMAIL_ENV} 和 ${QUNICA_PASSWORD_ENV}（qunica 桌面版的本地账号），程序会自动向 ${cfg.qunica.baseUrl} 登录。`
  )
}

/** 有没有可用的 qunica 凭据（token 环境变量，或邮箱 + 密码）；sync --post 据此决定是发到房间还是只打印并落盘 */
export function hasQunicaCredentials(cfg: { qunica: { tokenEnv: string } }, env: NodeJS.ProcessEnv = process.env): boolean {
  if (env[cfg.qunica.tokenEnv]?.trim()) return true
  return Boolean(env[QUNICA_EMAIL_ENV]?.trim() && env[QUNICA_PASSWORD_ENV])
}

/**
 * 优先用环境变量 cfg.qunica.tokenEnv 里的 token；没有则用 QUNICA_EMAIL / QUNICA_PASSWORD 登录换一个；
 * 两者都没有时报错说明两种办法（先用 hasQunicaCredentials 判断就不会走到这个错误）。
 */
export async function resolveQunicaToken(
  cfg: { qunica: { baseUrl: string; tokenEnv: string } },
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const direct = env[cfg.qunica.tokenEnv]?.trim()
  if (direct) return direct
  const email = env[QUNICA_EMAIL_ENV]?.trim()
  const password = env[QUNICA_PASSWORD_ENV]
  if (email && password) return qunicaLogin(cfg.qunica.baseUrl, email, password, fetchImpl)
  throw new Error(describeMissingCredentials(cfg))
}

// ---------- 读房间 ----------
export type QunicaSourceOpts = {
  baseUrl: string
  token: string
  groupId: string
  threadId?: string
  /** 只取此时间之后（含）的消息，ISO 8601 字符串；解析不了在 createQunicaSource 时就报错 */
  since?: string
  /** 每页请求多少条；服务端可能夹小，翻页逻辑不依赖它 */
  pageSize?: number
  fetchImpl?: typeof fetch
  /** 只用于 401 错误提示里点名环境变量 */
  tokenEnv?: string
  timeoutMs?: number
}

/** 时间比较：两边都能解析成日期就按时间比，否则退回字符串比较 */
function compareTime(a: string, b: string): number {
  const ta = Date.parse(a)
  const tb = Date.parse(b)
  if (!Number.isNaN(ta) && !Number.isNaN(tb)) return ta - tb
  return a < b ? -1 : a > b ? 1 : 0
}

const parseMs = (s: string | undefined): number => (s === undefined ? NaN : Date.parse(s))

/** 一页里最旧的一条：created_at 都能解析时按时间挑（页内升序、降序都行），否则信任页内升序取第一条 */
function oldestOf(page: QunicaMessage[]): QunicaMessage {
  const times = page.map((m) => parseMs(m.createdAt))
  if (times.some(Number.isNaN)) return page[0]
  let best = 0
  times.forEach((t, i) => {
    if (t < times[best]) best = i
  })
  return page[best]
}

/** --since 必须能解析成时间；extract 在登录之前、createQunicaSource 在构造时各查一次，参数错误不花网络请求 */
export function assertValidSince(since: string | undefined): void {
  if (since !== undefined && Number.isNaN(Date.parse(since))) {
    throw new Error(`since 不是合法的 ISO 8601 时间：${since}（例如 2026-09-28T00:00:00+08:00）`)
  }
}

export function createQunicaSource(opts: QunicaSourceOpts): TranscriptSource {
  assertValidSince(opts.since)
  const fetchImpl = opts.fetchImpl ?? fetch
  const limit = Math.max(1, Math.floor(opts.pageSize ?? DEFAULT_PAGE_SIZE))
  const auth: ApiInit = { token: opts.token, tokenEnv: opts.tokenEnv, timeoutMs: opts.timeoutMs }
  const get = (path: string) => api(opts.baseUrl, path, auth, fetchImpl)

  // 每个 source 实例每种问题只提醒一次（一次 CLI 运行就是一个实例），不刷屏也不会跨实例吞掉提醒
  const warned = new Set<string>()
  const warnOnce = (key: string, message: string): void => {
    if (warned.has(key)) return
    warned.add(key)
    console.warn(message)
  }

  async function fetchPage(before: string | undefined): Promise<QunicaMessage[]> {
    const params = new URLSearchParams({ limit: String(limit) })
    if (before !== undefined) params.set('before', before)
    if (opts.threadId) params.set('thread_id', opts.threadId)
    const endpoint = endpoints.messages(opts.groupId)
    const raw = await get(`${endpoint}?${params}`)
    return unwrapList(raw, endpoint).map((m) => readMessage(m, endpoint))
  }

  return {
    async load(): Promise<Transcript> {
      // 先取房间：token 不对时三个请求都会 401，先单独发这一个，报错点名的端点才是确定的
      const groupRaw = await get(endpoints.group(opts.groupId))
      const [membersRaw, agentsRaw] = await Promise.all([get(endpoints.members(opts.groupId)), get(endpoints.agents())])
      const name = readGroupName(groupRaw)
      if (name === undefined) {
        warnOnce('group_name', `qunica 房间对象里没有 name / title 字段（顶层字段：${keysOf(groupRaw)}），标题改用 groupId；${FIELDS_HINT}`)
      }
      const title = name ?? opts.groupId
      const memberName = readMemberNames(unwrapList(membersRaw, endpoints.members(opts.groupId)))
      const agentName = readAgentNames(unwrapList(agentsRaw, endpoints.agents()))

      // 从最新一页往前翻：before=本页最旧一条 id。停止条件只有两个：翻到头（空页，或 before 为闭区间时只剩游标那一条），
      // 或最旧一条已早于 since。不按"页不满"提前停（服务端会悄悄夹小 limit，见头部注释）。
      const pages: QunicaMessage[][] = []
      const seen = new Set<string>()
      let before: string | undefined
      for (;;) {
        const raw = await fetchPage(before)
        const fresh = raw.filter((m) => !seen.has(m.id))
        if (fresh.length === 0) {
          // 整页都是读过的别的消息 = 服务端没理会 before，再翻也不会有进展；悄悄停下就是截断记录，必须报出来
          if (before !== undefined && raw.some((m) => m.id !== before)) {
            const endpoint = endpoints.messages(opts.groupId)
            throw new QunicaError(
              `qunica GET ${endpoint} 翻页无进展：before=${before} 返回的 ${raw.length} 条消息全都读过了。` +
                `服务端可能不理会 before 参数，无法读取更早的消息；请核对 src/source/qunica.ts 头部注释里的分页假设`,
              endpoint,
            )
          }
          break
        }
        for (const m of fresh) seen.add(m.id)
        pages.unshift(fresh)
        const oldest = oldestOf(fresh)
        if (opts.since && oldest.createdAt && compareTime(oldest.createdAt, opts.since) < 0) break
        before = oldest.id
      }

      const messages: TranscriptMessage[] = []
      for (const m of pages.flat()) {
        if (m.senderType === undefined || !['user', 'agent', 'system'].includes(m.senderType)) {
          const got = m.senderType === undefined ? '缺失' : `是 ${JSON.stringify(m.senderType)}`
          warnOnce(
            `sender_type:${m.senderType}`,
            `qunica 消息的 sender_type ${got}（预期 user / agent / system），按 agent 处理；${FIELDS_HINT}`,
          )
        }
        if (m.senderType === 'system') continue
        if (m.messageType === undefined) {
          warnOnce('message_type', `qunica 消息缺少 message_type 字段，按文本处理；${FIELDS_HINT}`)
        } else if (m.messageType !== 'text') continue
        if (m.content !== undefined && m.content !== null && typeof m.content !== 'string') {
          warnOnce(
            'content',
            `qunica 文本消息的 content 不是字串（${excerpt(JSON.stringify(m.content))}），已跳过；若内容是结构化的，${FIELDS_HINT}`,
          )
        }
        const text = typeof m.content === 'string' ? m.content.trim() : ''
        if (!text) continue
        if (opts.since && m.createdAt && compareTime(m.createdAt, opts.since) < 0) continue
        let speaker: string
        let role: TranscriptMessage['role']
        if (m.senderType === 'user') {
          speaker = (m.senderId && memberName.get(m.senderId)) || m.senderId || '用户'
          role = 'human'
        } else {
          speaker = (m.senderId && agentName.get(m.senderId)) || m.senderId || 'agent'
          role = inferRole(speaker)
        }
        messages.push({ speaker, role, text, ...(m.createdAt ? { at: m.createdAt } : {}) })
      }
      // 页已按时间拼好；每条都带可解析的 at 时再按时间排一次，防服务端页内顺序与预期不符。
      // 有消息缺 at 时比较器不成总序，会把顺序搅乱，那就信任页序
      const times = messages.map((m) => parseMs(m.at))
      if (messages.length > 0 && !times.some(Number.isNaN)) {
        messages.sort((a, b) => Date.parse(a.at!) - Date.parse(b.at!))
      }
      return { source: 'qunica', title, messages }
    },
  }
}

// ---------- 发消息 ----------
export type QunicaPostOpts = {
  baseUrl: string
  token: string
  groupId: string
  threadId?: string
  fetchImpl?: typeof fetch
  tokenEnv?: string
  timeoutMs?: number
}

/** 以当前用户身份往房间发一条文本；非 2xx 抛 QunicaError */
export async function postGroupMessage(opts: QunicaPostOpts, content: string): Promise<void> {
  const body: Record<string, unknown> = { content, attachments: [] }
  if (opts.threadId) body.thread_id = opts.threadId
  await api(
    opts.baseUrl,
    endpoints.messages(opts.groupId),
    { method: 'POST', token: opts.token, body, tokenEnv: opts.tokenEnv, timeoutMs: opts.timeoutMs },
    opts.fetchImpl ?? fetch,
  )
}
