// 日志脱敏（v0.2 设计 8.2）：注入给 agent 的密钥值不能出现在事件流、原始日志和总结里。
// 只替换长度 ≥ 8 的值（太短的值到处都是，替换会把正常文字打烂）。
export const REDACTED = '***'
export const MIN_REDACT_LENGTH = 8

export type Redactor = (text: string) => string

export function createRedactor(values: Iterable<string>): Redactor {
  const secrets = [...new Set([...values].filter((v) => typeof v === 'string' && v.length >= MIN_REDACT_LENGTH))].sort(
    (a, b) => b.length - a.length,
  )
  if (secrets.length === 0) return (t) => t
  return (text) => {
    let out = text
    for (const s of secrets) if (out.includes(s)) out = out.split(s).join(REDACTED)
    return out
  }
}

/** 对统一事件的文本字段脱敏 */
export function redactEvent<T extends { text?: string; input?: string; output?: string }>(event: T, redact: Redactor): T {
  const out = { ...event }
  if (out.text !== undefined) out.text = redact(out.text)
  if (out.input !== undefined) out.input = redact(out.input)
  if (out.output !== undefined) out.output = redact(out.output)
  return out
}
