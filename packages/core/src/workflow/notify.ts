// 通知渠道（v0.2 设计 10.2 的 notifiers）：通用 webhook、飞书、企微机器人。url 可以是 $secret:NAME，发送前从公司密钥库解出。
import type { NotifierDefinition } from '../registry/types.js'

export type NotifyResult = { ok: boolean; status?: number; error?: string }

export type NotifyDeps = {
  fetchImpl?: typeof fetch
  /** 解 $secret:NAME；返回 undefined 表示没有这个密钥 */
  resolveSecret: (name: string) => Promise<string | undefined>
  timeoutMs?: number
}

const SECRET_REF_RE = /^\$secret:([A-Z][A-Z0-9_]*)$/

export function notificationBody(type: NotifierDefinition['type'], text: string): unknown {
  switch (type) {
    case 'feishu':
      return { msg_type: 'text', content: { text } }
    case 'wecom':
      return { msgtype: 'text', text: { content: text } }
    default:
      return { text, source: 'roundtable' }
  }
}

export async function sendNotification(def: NotifierDefinition, text: string, deps: NotifyDeps): Promise<NotifyResult> {
  if (!def.url) return { ok: false, error: `通知渠道 ${def.name} 没有配置地址` }
  let url = def.url
  const m = url.match(SECRET_REF_RE)
  if (m) {
    const v = await deps.resolveSecret(m[1]!)
    if (!v) return { ok: false, error: `缺少密钥：${m[1]}` }
    url = v
  }
  const fetchImpl = deps.fetchImpl ?? fetch
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), deps.timeoutMs ?? 10_000)
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(notificationBody(def.type, text)),
      signal: ac.signal,
    })
    return res.ok ? { ok: true, status: res.status } : { ok: false, status: res.status, error: `HTTP ${res.status}` }
  } catch (e) {
    return { ok: false, error: (e as Error).name === 'AbortError' ? '发送超时' : (e as Error).message }
  } finally {
    clearTimeout(timer)
  }
}
