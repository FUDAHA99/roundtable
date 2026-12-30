// Telegram Bot 双向长轮询适配器（v1.3）：
// - 无需公网域名与企业审核，通过 @BotFather 获取 Token 即可直连；
// - 基于标准 HTTP getMe / getUpdates 长轮询与 sendMessage，支持 AbortController 毫秒级断连；
// - 精准识别 401（auth_failed）、409（另一处同时长轮询或已绑定 Webhook → kicked）、429（rate_limited + retry_after）；
// - 支持私聊远程控场、群组 @bot / 回复机器人消息 / 全量群消息（关闭 Bot Privacy 后）。
import {
  AdapterConfigError,
  resolveConnectionSecrets,
  type AdapterFactory,
  type AdapterLimits,
  type AdapterSink,
  type ChatAdapter,
  type OutboundMessage,
  type SendResult,
} from '../adapter.js'
import { parseBindCommand } from '../outbound.js'
import type { BridgeConnection, Health, InboundMessage } from '../types.js'

export type TelegramAdapterOptions = {
  fetchImpl?: typeof fetch
  /** 默认 https://api.telegram.org；企业内网代理或测试可覆盖 */
  apiBaseUrl?: string
  /** getUpdates 服务端挂起秒数，默认 25 */
  pollTimeoutSec?: number
  /** 重连初始退避毫秒，默认 2000（测试可设小） */
  reconnectBaseMs?: number
  log?: (line: string) => void
  now?: () => Date
}

type TgApiEnvelope<T> = {
  ok: boolean
  result?: T
  error_code?: number
  description?: string
  parameters?: { retry_after?: number }
}

type TgUser = {
  id: number
  is_bot?: boolean
  first_name?: string
  last_name?: string
  username?: string
}

type TgEntity = {
  type: string
  offset: number
  length: number
}

type TgMessage = {
  message_id: number
  date: number
  chat: { id: number; type: 'private' | 'group' | 'supergroup' | 'channel'; title?: string }
  from?: TgUser
  text?: string
  caption?: string
  entities?: TgEntity[]
  caption_entities?: TgEntity[]
  photo?: unknown[]
  document?: unknown
  voice?: unknown
  video?: unknown
  sticker?: unknown
  reply_to_message?: { from?: TgUser }
}

type TgUpdate = {
  update_id: number
  message?: TgMessage
}

export const TELEGRAM_LIMITS: AdapterLimits = {
  // Telegram 单条上限 4096 字符，UTF-8 3800 字节留足安全余量
  maxBytes: 3800,
  minIntervalMs: 350,
  perMinute: 20,
}

const BOT_TOKEN_RE = /^\d{5,16}:[A-Za-z0-9_-]{20,80}$/

function displayNameOf(u: TgUser | undefined): string | undefined {
  if (!u) return undefined
  const full = [u.first_name?.trim(), u.last_name?.trim()].filter(Boolean).join(' ')
  return full || u.username?.trim() || undefined
}

function stripBotMention(raw: string, botUsername: string | undefined): { cleaned: string; mentioned: boolean } {
  if (!botUsername) return { cleaned: raw.trim(), mentioned: false }
  const escaped = botUsername.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const mentionRe = new RegExp(`@${escaped}\\b`, 'gi')
  const mentioned = mentionRe.test(raw)
  // 保留斜杠命令本身（例如 `/bind@MyBot 123456` → `/bind 123456`），移除普通 @MyBot
  const cleaned = raw
    .replace(new RegExp(`@${escaped}\\b`, 'gi'), '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
  return { cleaned, mentioned }
}

function extractMessageContent(msg: TgMessage): string | undefined {
  if (typeof msg.text === 'string') return msg.text
  if (typeof msg.caption === 'string' && msg.caption.trim()) return msg.caption
  if (msg.photo) return '[图片]'
  if (msg.document) return '[文件]'
  if (msg.voice) return '[语音]'
  if (msg.video) return '[视频]'
  if (msg.sticker) return '[贴纸]'
  return undefined
}

export function telegramAdapterFactory(opts: TelegramAdapterOptions = {}): AdapterFactory {
  const fetchImpl = opts.fetchImpl ?? fetch
  const base = (opts.apiBaseUrl ?? process.env.ROUNDTABLE_TELEGRAM_API_BASE ?? 'https://api.telegram.org').replace(/\/+$/, '')
  const pollTimeoutSec = opts.pollTimeoutSec ?? 25
  const reconnectBaseMs = opts.reconnectBaseMs ?? 2000
  const log = opts.log ?? (() => {})
  const now = opts.now ?? (() => new Date())

  return async (connection: BridgeConnection, resolveSecret) => {
    const { botToken } = await resolveConnectionSecrets(connection, ['botToken'], resolveSecret)
    const token = botToken.trim()
    if (!BOT_TOKEN_RE.test(token)) {
      throw new AdapterConfigError('Telegram Bot Token 格式不正确（应类似 123456789:ABCdef...，从 @BotFather 获取）')
    }

    const tokenIdPrefix = token.split(':')[0]!
    let botUserId: number | undefined
    let botUsername: string | undefined
    let currentHealth: Health = { state: 'stopped', since: now().toISOString() }
    let sinkRef: AdapterSink | undefined
    let stopped = true
    let pollAbort: AbortController | undefined
    let retryTimer: NodeJS.Timeout | undefined
    let pollTask: Promise<void> | undefined
    let nextOffset = 0

    const setHealth = (state: Health['state'], detail?: string, lastEventAt?: string) => {
      const stamp = now().toISOString()
      const since = currentHealth.state === state ? currentHealth.since : stamp
      currentHealth = {
        state,
        since,
        ...((lastEventAt ?? currentHealth.lastEventAt) ? { lastEventAt: lastEventAt ?? currentHealth.lastEventAt } : {}),
        ...(detail ? { detail } : {}),
      }
      sinkRef?.onHealth(currentHealth)
    }

    const apiUrl = (method: string) => `${base}/bot${token}/${method}`

    const callTelegram = async <T>(
      method: string,
      body?: Record<string, unknown>,
      signal?: AbortSignal,
      timeoutMs = 15_000,
    ): Promise<{ status: number; data: TgApiEnvelope<T> }> => {
      const ctrl = new AbortController()
      const onAbort = () => ctrl.abort()
      signal?.addEventListener('abort', onAbort, { once: true })
      const timer = setTimeout(() => ctrl.abort(), timeoutMs)
      timer.unref?.()
      try {
        const res = await fetchImpl(apiUrl(method), {
          method: body ? 'POST' : 'GET',
          ...(body
            ? {
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
              }
            : {}),
          signal: ctrl.signal,
        })
        const json = (await res.json().catch(() => ({ ok: false, description: `HTTP ${res.status}` }))) as TgApiEnvelope<T>
        return { status: res.status, data: json }
      } finally {
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
      }
    }

    const sleepAbortable = (ms: number): Promise<void> =>
      new Promise((resolve) => {
        if (stopped) {
          resolve()
          return
        }
        retryTimer = setTimeout(() => {
          retryTimer = undefined
          resolve()
        }, ms)
        retryTimer.unref?.()
      })

    const handleUpdate = async (u: TgUpdate): Promise<void> => {
      const msg = u.message
      if (!msg || !sinkRef) return
      if (msg.chat.type === 'channel') return
      if (msg.from?.is_bot) return

      const rawText = extractMessageContent(msg)
      if (!rawText) return

      const chatType: 'p2p' | 'group' = msg.chat.type === 'private' ? 'p2p' : 'group'
      const { cleaned, mentioned } = stripBotMention(rawText, botUsername)
      const repliedToBot = Boolean(botUserId !== undefined && msg.reply_to_message?.from?.id === botUserId)
      const isSlashToThisBot =
        /^\/[A-Za-z_]+(?:\s|$)/.test(rawText.trim()) ||
        Boolean(botUsername && new RegExp(`^\\/[A-Za-z_]+@${botUsername}\\b`, 'i').test(rawText.trim()))
      const mentionsBot = chatType === 'p2p' || mentioned || repliedToBot || isSlashToThisBot

      // mention 模式下群聊仅接收明确 @机器人、回复机器人或斜杠命令（如 /bind 123456）
      if (chatType === 'group' && connection.inboundMode === 'mention' && !mentionsBot && !parseBindCommand(cleaned)) {
        return
      }

      const eventStamp = new Date((msg.date || Math.floor(now().getTime() / 1000)) * 1000).toISOString()
      const inbound: InboundMessage = {
        platform: 'telegram',
        connectionId: connection.id,
        externalId: String(msg.message_id ? `${msg.chat.id}:${msg.message_id}` : u.update_id),
        chatId: String(msg.chat.id),
        chatType,
        sender: {
          id: String(msg.from?.id ?? msg.chat.id),
          name: displayNameOf(msg.from),
          internal: false,
          isBot: false,
        },
        text: cleaned,
        mentionsBot,
        sentAt: eventStamp,
      }
      await sinkRef.onMessage(inbound)
      setHealth('connected', undefined, now().toISOString())
    }

    const runPollLoop = async (): Promise<void> => {
      let attempt = 0
      while (!stopped) {
        const ctrl = new AbortController()
        pollAbort = ctrl
        try {
          const { status, data } = await callTelegram<TgUpdate[]>(
            'getUpdates',
            {
              offset: nextOffset,
              timeout: pollTimeoutSec,
              allowed_updates: ['message'],
            },
            ctrl.signal,
            (pollTimeoutSec + 12) * 1000,
          )
          if (stopped) break

          if (status === 401 || data.error_code === 401) {
            setHealth('auth_failed', 'Telegram Bot Token 已失效或被重置，请在 @BotFather 重新获取并更新连接')
            stopped = true
            break
          }
          if (status === 409 || data.error_code === 409) {
            setHealth('kicked', '该 Telegram 机器人正在另一处运行长轮询或已绑定外部 Webhook，当前连接已被顶下线')
            stopped = true
            break
          }
          if (!data.ok || !Array.isArray(data.result)) {
            throw new Error(data.description || `getUpdates 返回异常 (${status})`)
          }

          if (currentHealth.state !== 'connected') setHealth('connected')
          attempt = 0

          for (const u of data.result) {
            if (stopped) break
            await handleUpdate(u)
            nextOffset = Math.max(nextOffset, u.update_id + 1)
          }
        } catch (err) {
          if (stopped || ctrl.signal.aborted) break
          attempt++
          const delay = Math.min(30_000, reconnectBaseMs * Math.pow(2, Math.min(attempt - 1, 4)))
          const msg = (err as Error).message || '网络波动'
          log(`[telegram:${connection.name}] 长轮询中断，${delay}ms 后重连：${msg}`)
          setHealth('reconnecting', `连接中断，正在自动重连：${msg}`)
          await sleepAbortable(delay)
        } finally {
          if (pollAbort === ctrl) pollAbort = undefined
        }
      }
    }

    const adapter: ChatAdapter = {
      platform: 'telegram',
      limits: TELEGRAM_LIMITS,

      credentialKey() {
        return `telegram:${botUserId ?? tokenIdPrefix}`
      },

      health() {
        return currentHealth
      },

      async connect(sink) {
        sinkRef = sink
        stopped = false
        setHealth('connecting')
        let meRes: { status: number; data: TgApiEnvelope<TgUser> }
        try {
          meRes = await callTelegram<TgUser>('getMe')
        } catch (err) {
          setHealth('failed', `无法连接 Telegram API：${(err as Error).message}`)
          throw err
        }
        if (meRes.status === 401 || meRes.status === 404 || !meRes.data.ok || !meRes.data.result) {
          const detail = meRes.data.description || 'Telegram Bot Token 无效'
          setHealth('auth_failed', detail)
          throw new AdapterConfigError(`Telegram 鉴权失败：${detail}`)
        }
        botUserId = meRes.data.result.id
        botUsername = meRes.data.result.username
        setHealth('connected', botUsername ? `已连接 @${botUsername}` : undefined)
        pollTask = runPollLoop()
      },

      async disconnect() {
        stopped = true
        if (retryTimer) {
          clearTimeout(retryTimer)
          retryTimer = undefined
        }
        if (pollAbort) {
          pollAbort.abort()
          pollAbort = undefined
        }
        if (pollTask) {
          const [settled] = await Promise.allSettled([pollTask])
          if (settled.status === 'rejected') {
            log(`Telegram 轮询停止时出错：${(settled.reason as Error)?.message ?? String(settled.reason)}`)
          }
        }
        pollTask = undefined
        setHealth('stopped')
      },

      async send(message: OutboundMessage): Promise<SendResult> {
        try {
          const { status, data } = await callTelegram<TgMessage>('sendMessage', {
            chat_id: message.chatId,
            text: message.text,
            link_preview_options: { is_disabled: true },
          })
          if (data.ok) return { ok: true }
          const code = data.error_code ?? status
          const desc = data.description ?? `Telegram HTTP ${status}`
          if (code === 429) {
            const retrySec = data.parameters?.retry_after ?? 5
            return { ok: false, code: 'rate_limited', message: desc, retryAfterMs: retrySec * 1000, platformCode: code }
          }
          if (code === 401) {
            return { ok: false, code: 'auth', message: desc, platformCode: code }
          }
          if (code === 403) {
            const kicked = /kicked|not a member|blocked|deactivated/i.test(desc)
            return { ok: false, code: kicked ? 'not_in_chat' : 'forbidden', message: desc, platformCode: code }
          }
          if (code === 400 && /chat not found|group chat was upgraded/i.test(desc)) {
            return { ok: false, code: 'not_in_chat', message: desc, platformCode: code }
          }
          if (code === 400 && /too long/i.test(desc)) {
            return { ok: false, code: 'too_long', message: desc, platformCode: code }
          }
          return { ok: false, code: 'unknown', message: desc, platformCode: code }
        } catch (err) {
          return { ok: false, code: 'network', message: (err as Error).message || 'Telegram 发送网络错误' }
        }
      },
    }

    return adapter
  }
}
