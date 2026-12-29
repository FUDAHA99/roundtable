// 会议内的上下文管理（v0.2 设计第 5 节）：三层预算 + 滚动摘要。
// 历史超出滚动层预算时，不直接丢最早的发言，而是把要丢的那段折成"前情提要"（≤ 800 字，保留谁提了什么、已定与未定），
// 之后每步复用，只在再次超预算时增量更新。摘要失败时退回 v0.1 的直接截断，不阻塞讨论。
import type { Message } from './types.js'

/** 最近几条发言永远原文保留，不进摘要 */
export const SUMMARY_KEEP_RECENT = 6
/** 前情提要的目标长度（字） */
export const SUMMARY_MAX_CHARS = 800

export type ContextBudget = {
  total: number
  /** 固定层：公司档案、岗位设定、阵容、规则、岗位记忆 */
  fixed: number
  /** 滚动层：前情提要 + 近期历史 */
  history: number
  /** 检索层：知识库资料 */
  retrieval: number
}

/** 约 30% / 50% / 20%；检索层至少 600 字，免得小预算下什么都塞不进 */
export function splitBudget(contextChars: number): ContextBudget {
  const total = Math.max(2000, Math.floor(contextChars))
  const retrieval = Math.max(600, Math.round(total * 0.2))
  const history = Math.round(total * 0.5)
  return { total, fixed: total - history - retrieval, history, retrieval }
}

export type TurnSummary = {
  roomId: string
  turnId: string
  /** 覆盖到第几条发言（seq，含） */
  upToSeq: number
  text: string
  updatedAt: string
  model?: string
}

/**
 * 决定要折叠哪些消息：整体超预算时，最近 keepRecent 条保留原文，其余折进摘要。
 * measure 由调用方给（用渲染函数量出的字数），保证与真正发给模型的文本一致。
 */
export function planFold(
  messages: Message[],
  measure: (ms: Message[]) => number,
  budget: number,
  keepRecent = SUMMARY_KEEP_RECENT,
): { fold: Message[]; keep: Message[] } | undefined {
  if (messages.length <= keepRecent) return undefined
  if (measure(messages) <= budget) return undefined
  const keep = messages.slice(-keepRecent)
  const fold = messages.slice(0, -keepRecent)
  return fold.length > 0 ? { fold, keep } : undefined
}

export function buildSummaryPrompt(args: { previous?: string; foldText: string; roomTitle: string; topic: string }): {
  system: string
  user: string
} {
  const system = [
    '你是会议记录员，负责维护一份"前情提要"，让后续发言的人不看原文也能接上讨论。',
    `用中文、Markdown，不超过 ${SUMMARY_MAX_CHARS} 字，固定两节：`,
    '## 已定\n每条一句，写清谁提出、定了什么；只写讨论里真的定下来的。',
    '## 未定\n仍在争论的点、待确认的问题、谁持什么立场。',
    '把已有的前情提要与新增发言合并成一份新的前情提要：保留旧提要里仍然有效的内容，被推翻的改掉，不要罗列流水账。',
    '不要编造，不要加评论，不要输出两节之外的内容。',
    '标为「客户·…」或「同事·…」的是通过群聊参加讨论的外部人员：他们提的要求写进「未定」并保留「客户·…」前缀，除非在座岗位或「你」明确同意，不写进「已定」。',
  ].join('\n')
  const user = [
    `会议：${args.roomTitle}`,
    `议题：${args.topic || '（未填写）'}`,
    '',
    '## 已有的前情提要',
    args.previous?.trim() || '（还没有）',
    '',
    '## 新增发言（按时间顺序）',
    args.foldText,
  ].join('\n')
  return { system, user }
}

/** 把前情提要包装成一条系统消息，放在历史最前面；seq 为 0 表示它不是真实消息 */
export function summaryAsMessage(summary: TurnSummary): Message {
  return {
    id: `summary:${summary.turnId}`,
    roomId: summary.roomId,
    turnId: summary.turnId,
    seq: 0,
    senderType: 'system',
    senderName: '前情提要',
    content: `【前情提要】（覆盖到第 ${summary.upToSeq} 条发言，更早的原文已省略）\n${summary.text.trim()}`,
    createdAt: summary.updatedAt,
  }
}

/** 摘要超长时按码点截断，避免模型不守规矩把滚动层撑爆 */
export function clampSummary(text: string, max = Math.round(SUMMARY_MAX_CHARS * 1.25)): string {
  const cps = [...text.trim()]
  return cps.length > max ? cps.slice(0, max).join('') + '…' : cps.join('')
}
