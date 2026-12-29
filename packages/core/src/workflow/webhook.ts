// 工作流外部 Webhook 令牌生成、常量时间校验与请求体解析（v0.4 设计第 3 节）。
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { WebhookFilter } from './types.js'

export const MAX_WEBHOOK_BYTES = 256 * 1024
export const MAX_WEBHOOK_INPUT_CHARS = 20_000

export function generateWebhookToken(): string {
  return randomBytes(24).toString('base64url')
}

/** 用 SHA-256 归一化为定长 32 字节后再做常量时间比对，避免长度与前缀耗时泄露 */
export function constantTimeTokenEquals(expected: string | undefined, actual: string): boolean {
  if (!expected || !actual) return false
  const left = createHash('sha256').update(expected, 'utf8').digest()
  const right = createHash('sha256').update(actual, 'utf8').digest()
  return timingSafeEqual(left, right)
}

export type ParsedWebhookPayload =
  { kind: 'pong' } | { kind: 'ignored'; reason: string } | { kind: 'trigger'; input: string } | { kind: 'bad_request'; message: string }

function truncateInput(text: string): string {
  const trimmed = text.trim()
  const cps = [...trimmed]
  return cps.length > MAX_WEBHOOK_INPUT_CHARS ? cps.slice(0, MAX_WEBHOOK_INPUT_CHARS).join('') : trimmed
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function formatGithubIssue(payload: Record<string, unknown>): string | undefined {
  const issue = payload.issue
  if (!isRecord(issue) || typeof issue.title !== 'string') return undefined
  const num = typeof issue.number === 'number' ? `#${issue.number}` : ''
  const repo = isRecord(payload.repository) && typeof payload.repository.full_name === 'string' ? payload.repository.full_name : ''
  const header = `[GitHub Issue${repo ? ` ${repo}` : ''}${num ? ` ${num}` : ''}] ${issue.title.trim()}`
  const meta: string[] = []
  if (typeof issue.html_url === 'string' && issue.html_url) meta.push(`链接：${issue.html_url}`)
  if (isRecord(issue.user) && typeof issue.user.login === 'string' && issue.user.login) meta.push(`提交人：@${issue.user.login}`)
  const body = typeof issue.body === 'string' && issue.body.trim() ? `\n\n${issue.body.trim()}` : ''
  return [header, ...(meta.length ? [meta.join(' · ')] : [])].join('\n') + body
}

export function parseWebhookPayload(opts: {
  rawText: string
  contentType?: string
  githubEvent?: string
  filter?: WebhookFilter
}): ParsedWebhookPayload {
  const githubEvent = opts.githubEvent?.trim().toLowerCase()
  const filter = opts.filter ?? 'any'
  const contentType = (opts.contentType ?? '').toLowerCase()
  const raw = opts.rawText ?? ''

  if (githubEvent === 'ping') return { kind: 'pong' }

  const isExplicitJson = contentType.includes('application/json') || contentType.includes('+json')
  const looksLikeJson = !contentType.includes('text/plain') && /^[\s]*[{[]/.test(raw)

  if (filter === 'github_issue_opened') {
    if (githubEvent && githubEvent !== 'issues') {
      return { kind: 'ignored', reason: `已忽略非 issues 的 GitHub 事件：${githubEvent}` }
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      return { kind: 'bad_request', message: 'GitHub Issue Webhook 请求体必须是合法的 JSON' }
    }
    if (!isRecord(parsed)) return { kind: 'bad_request', message: 'GitHub Issue Webhook 请求体必须是 JSON 对象' }
    const action = typeof parsed.action === 'string' ? parsed.action : ''
    if (action !== 'opened' && action !== 'reopened') {
      return { kind: 'ignored', reason: `已忽略 GitHub Issue 动作：${action || '未知'}` }
    }
    const formatted = formatGithubIssue(parsed)
    if (!formatted) return { kind: 'bad_request', message: 'GitHub Issue Webhook 缺少 issue.title 字段' }
    return { kind: 'trigger', input: truncateInput(formatted) }
  }

  // 通用模式（any）
  if (!raw.trim()) return { kind: 'trigger', input: '' }

  if (isExplicitJson || looksLikeJson) {
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      if (isExplicitJson) return { kind: 'bad_request', message: '请求体声明为 JSON 但无法解析' }
      return { kind: 'trigger', input: truncateInput(raw) }
    }
    if (typeof parsed === 'string') return { kind: 'trigger', input: truncateInput(parsed) }
    if (isRecord(parsed)) {
      if (githubEvent === 'issues' || isRecord(parsed.issue)) {
        const formatted = formatGithubIssue(parsed)
        if (formatted) return { kind: 'trigger', input: truncateInput(formatted) }
      }
      for (const key of ['input', 'text', 'content'] as const) {
        if (typeof parsed[key] === 'string' && parsed[key].trim()) {
          return { kind: 'trigger', input: truncateInput(parsed[key]) }
        }
      }
      const title = typeof parsed.title === 'string' ? parsed.title.trim() : typeof parsed.subject === 'string' ? parsed.subject.trim() : ''
      const detail =
        typeof parsed.body === 'string'
          ? parsed.body.trim()
          : typeof parsed.description === 'string'
            ? parsed.description.trim()
            : typeof parsed.message === 'string'
              ? parsed.message.trim()
              : ''
      if (title || detail) {
        return { kind: 'trigger', input: truncateInput([title, detail].filter(Boolean).join('\n\n')) }
      }
    }
    return { kind: 'trigger', input: truncateInput(JSON.stringify(parsed, null, 2)) }
  }

  return { kind: 'trigger', input: truncateInput(raw) }
}
