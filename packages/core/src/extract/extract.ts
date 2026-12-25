import type { LlmClient } from '../llm.js'
import { ExtractLlmSchema, type Extract, type IssueState, type Transcript } from '../types.js'

/** 行动项优先级的分档标准：只写 high / medium / low 时模型几乎全标 high（v0.2 真机两场讨论 14 条全是 high） */
export const PRIORITY_GUIDE = `  - priority: high / medium / low，按相对轻重分档，不要全标 high：
    - high：不先做就会卡住其他行动项或本轮目标，或讨论里明确要求今天、马上先做；一般不超过总数的三分之一
    - medium：本轮要完成、但不挡别人的
    - low：可以往后放、锦上添花，或依赖还没定下来的事
    行动项多于两条时，至少要有一条不是 high`

export const EXTRACT_SYSTEM = `你是一场产品/技术讨论的会议秘书。阅读完整讨论记录，用中文输出一个 JSON 对象，字段：
- summary: 一段话总结讨论走向（200 字内）
- decisions: 已达成共识的决定，每条一句话，只写讨论里真的定下来的
- disagreements: 仍有分歧的点
- open_questions: 需要人来拍板或补信息的问题
- action_items: 可以直接派给一个执行者的任务，每项含
  - title: 一句话标题（30 字内，动词开头）
  - description: 给执行者看的完整说明：背景、要做什么、验收标准。执行者没有参加讨论，写清楚
  - rationale: 讨论中为什么这样定
  - suggested_role: 最合适的角色，从 engineer / product / design / ops / qa 里选一个
${PRIORITY_GUIDE}
规则：行动项必须是讨论里明确要做的事，不要自己发明；没有行动项就返回空数组；只输出 JSON。`

export function buildExtractUser(t: Transcript): string {
  const lines = t.messages.map((m, i) => `${i + 1}. [${m.role}] ${m.speaker}：${m.text.replace(/\s*\n\s*/g, ' ')}`)
  return `讨论标题：${t.title}\n共 ${t.messages.length} 条发言。\n\n${lines.join('\n')}`
}

/** 超过这个长度的提示词大概率撑爆模型上下文，只警告不拦截 */
export const LONG_PROMPT_CHARS = 60_000

export async function runExtract(llm: LlmClient, t: Transcript, model: string, now = new Date()): Promise<Extract> {
  const user = buildExtractUser(t)
  if (user.length > LONG_PROMPT_CHARS) {
    console.warn(`转录很长（${user.length} 字符），可能超出模型上下文，考虑用 --since 缩小范围`)
  }
  const raw = await llm.chatJson(ExtractLlmSchema, EXTRACT_SYSTEM, user)
  return {
    ...raw,
    action_items: raw.action_items.map((a, i) => ({ ...a, id: `a${i + 1}` })),
    model,
    extracted_at: now.toISOString(),
  }
}

export function initialIssueState(e: Extract, resolveAgent: (role: string) => string): IssueState {
  return {
    items: e.action_items.map((a) => ({
      id: a.id,
      title: a.title,
      status: 'proposed' as const,
      assignee: resolveAgent(a.suggested_role),
    })),
  }
}
