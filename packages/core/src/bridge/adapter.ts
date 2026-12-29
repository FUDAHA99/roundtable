// 平台适配器接口：飞书 / 企业微信 / 测试用假平台各实现一份。适配器只管协议，不碰房间和存储。
import type { BridgeConnection, Health, InboundMessage, Platform } from './types.js'

export type OutboundMessage = {
  chatId: string
  /** 纯文本（v1 不发富文本）；已按平台上限切好 */
  text: string
  /** 同一外发项同一分片的幂等键：飞书映射成 uuid（≤50 字符），重试不重复发 */
  idempotencyKey: string
  /** 企微：24 小时内用回调帧直接回复 */
  replyRef?: unknown
}

export type SendErrorCode =
  'rate_limited' | 'not_in_chat' | 'forbidden' | 'muted' | 'content_rejected' | 'too_long' | 'auth' | 'network' | 'unknown'
export type SendResult = { ok: true } | { ok: false; code: SendErrorCode; message: string; retryAfterMs?: number; platformCode?: number }

/** 这些错误重试也没用，说明群绑定坏了（机器人被移出群、没权限、凭据失效），要主人处理 */
export const BINDING_BREAKING_ERRORS: ReadonlySet<SendErrorCode> = new Set(['not_in_chat', 'forbidden', 'auth'])

export type AdapterLimits = {
  /** 单条消息的 UTF-8 字节上限（留足余量） */
  maxBytes: number
  /** 同一个群两条消息之间的最小间隔 */
  minIntervalMs: number
  perMinute?: number
  perHour?: number
}

export type AdapterSink = {
  /** 只做"去重 + 落盘"，resolve 之后适配器才向平台确认（飞书要求 3 秒内处理完） */
  onMessage(message: InboundMessage): Promise<void>
  onHealth(health: Health): void
}

export interface ChatAdapter {
  readonly platform: Platform
  readonly limits: AdapterLimits
  connect(sink: AdapterSink): Promise<void>
  disconnect(): Promise<void>
  health(): Health
  send(message: OutboundMessage): Promise<SendResult>
  /** 可选：群成员显示名（飞书 GET /im/v1/chats/:chat_id/members） */
  listMembers?(chatId: string): Promise<Array<{ id: string; name: string; internal?: boolean }>>
  /** 凭据的稳定标识（飞书 app_id / 企微 bot_id），用来拦住同一进程里两家公司启用同一个应用 */
  credentialKey?(): string | undefined
}

export type AdapterFactory = (
  connection: BridgeConnection,
  resolveSecret: (name: string) => Promise<string | undefined>,
) => Promise<ChatAdapter>

export class AdapterConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AdapterConfigError'
  }
}

/** 按连接的 secretNames 解出凭据；缺哪个就明确报哪个 */
export async function resolveConnectionSecrets(
  connection: BridgeConnection,
  keys: readonly string[],
  resolveSecret: (name: string) => Promise<string | undefined>,
): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  const missing: string[] = []
  for (const key of keys) {
    const name = connection.secretNames[key]
    const value = name ? await resolveSecret(name) : undefined
    if (!value) missing.push(name ? `${key}（密钥 ${name} 未设置）` : `${key}（未指定密钥名）`)
    else out[key] = value
  }
  if (missing.length > 0) throw new AdapterConfigError(`缺少凭据：${missing.join('、')}`)
  return out
}
