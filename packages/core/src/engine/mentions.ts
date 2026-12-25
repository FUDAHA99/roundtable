// 讨论室 @岗位 点名解析与优先回应队列（v0.6 M1）：
// 从用户插话中识别被 @ 的在座岗位（称呼或职位），并在常规调度前优先安排尚未回应的被点名岗位依次发言。
import type { Message, Persona } from './types.js'

const ASCII_WORD_RE = /[A-Za-z0-9_]/

/** 剥离围栏代码块与行内代码，避免代码中的 @decorator 或 @scope/pkg 被误判为点名 */
export function stripCodeSpans(text: string): string {
  return text
    .replace(/`{3,}[\s\S]*?`{3,}/g, ' ')
    .replace(/`[^`\r\n]+`/g, ' ')
}

function isAsciiToken(token: string): boolean {
  return /^[A-Za-z0-9_.-]+$/.test(token)
}

/**
 * 按文本中首次出现的顺序返回被 @ 点名的在座岗位（去重）。
 * 支持半角 `@` 与全角 `＠`，支持按岗位称呼（`name`）或职位（`title`）匹配。
 */
export function extractMentionedPersonas(text: string, roster: Persona[]): Persona[] {
  if (!text || roster.length === 0) return []
  const cleaned = stripCodeSpans(text)
  if (!cleaned.includes('@') && !cleaned.includes('＠')) return []

  type Candidate = { persona: Persona; token: string; tokenLower: string; ascii: boolean }
  const candidates: Candidate[] = []
  for (const persona of roster) {
    for (const raw of [persona.name, persona.title]) {
      const token = raw.trim()
      if (!token) continue
      candidates.push({
        persona,
        token,
        tokenLower: token.toLowerCase(),
        ascii: isAsciiToken(token),
      })
    }
  }
  // 长词优先，防止较短前缀抢先匹配更长称呼
  candidates.sort((a, b) => b.token.length - a.token.length)

  const lowerText = cleaned.toLowerCase()
  const found: Persona[] = []
  const seenIds = new Set<string>()

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i]!
    if (ch !== '@' && ch !== '＠') continue
    // 排除邮箱等前置 ASCII 单词字符（如 user@domain.com）
    if (i > 0 && ASCII_WORD_RE.test(cleaned[i - 1]!)) continue

    const restLower = lowerText.slice(i + 1)
    for (const cand of candidates) {
      if (!restLower.startsWith(cand.tokenLower)) continue
      const afterIdx = i + 1 + cand.token.length
      if (cand.ascii && afterIdx < cleaned.length && ASCII_WORD_RE.test(cleaned[afterIdx]!)) {
        continue
      }
      if (!seenIds.has(cand.persona.id)) {
        seenIds.add(cand.persona.id)
        found.push(cand.persona)
      }
      i = afterIdx - 1
      break
    }
  }

  return found
}

export type NextMentionArgs = {
  history: Message[]
  roster: Persona[]
  spoken: ReadonlyMap<string, number>
  maxStepsPerPersona: number
}

/**
 * 查看当前轮次历史中最新一条用户发言：若其中 @ 了在座岗位且该岗位在该条用户发言之后尚未回应、
 * 同时未达单人步数上限，则返回首位待回应岗位。
 */
export function nextMentionedPersona(args: NextMentionArgs): Persona | undefined {
  const { history, roster, spoken, maxStepsPerPersona } = args
  if (history.length === 0 || roster.length === 0) return undefined

  let lastUserIdx = -1
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i]!.senderType === 'user') {
      lastUserIdx = i
      break
    }
  }
  if (lastUserIdx < 0) return undefined

  const mentioned = extractMentionedPersonas(history[lastUserIdx]!.content, roster)
  if (mentioned.length === 0) return undefined

  const repliedAfter = new Set<string>()
  for (let i = lastUserIdx + 1; i < history.length; i++) {
    const m = history[i]!
    if (m.senderType === 'persona' && !m.kind && m.senderId) {
      repliedAfter.add(m.senderId)
    }
  }

  return mentioned.find(
    (p) => !repliedAfter.has(p.id) && (spoken.get(p.id) ?? 0) < maxStepsPerPersona,
  )
}
