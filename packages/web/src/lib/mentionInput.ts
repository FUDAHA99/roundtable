// 讨论室输入框 @岗位 实时补全的纯函数辅助（v0.6 M1）。
import type { Persona } from '../api/types'

export type MentionRange = {
  start: number
  end: number
  query: string
}

const ASCII_WORD_RE = /[A-Za-z0-9_]/

/**
 * 根据文本与当前光标位置，识别正在输入的 `@查询词`。
 * 若不在 `@` 补全上下文中返回 null。
 */
export function findActiveMention(text: string, caret: number): MentionRange | null {
  const pos = Math.max(0, Math.min(caret, text.length))
  const minScan = Math.max(0, pos - 24)
  for (let i = pos - 1; i >= minScan; i--) {
    const ch = text[i]!
    if (/\s/.test(ch)) return null
    if (ch === '@' || ch === '＠') {
      if (i > 0 && ASCII_WORD_RE.test(text[i - 1]!)) return null
      return {
        start: i,
        end: pos,
        query: text.slice(i + 1, pos),
      }
    }
  }
  return null
}

export function filterMentionPersonas(roster: Persona[], query: string): Persona[] {
  const q = query.trim().toLowerCase()
  if (!q) return roster
  return roster.filter(
    (p) => p.name.toLowerCase().includes(q) || p.title.toLowerCase().includes(q),
  )
}

export function applyMentionPick(
  text: string,
  range: Pick<MentionRange, 'start' | 'end'>,
  personaName: string,
): { nextText: string; nextCaret: number } {
  const before = text.slice(0, range.start)
  const after = text.slice(range.end)
  const inserted = `@${personaName} `
  const trimmedAfter = after.startsWith(' ') ? after.slice(1) : after
  return {
    nextText: `${before}${inserted}${trimmedAfter}`,
    nextCaret: before.length + inserted.length,
  }
}
