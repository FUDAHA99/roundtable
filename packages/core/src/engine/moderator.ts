// 主持人调度器（设计文档 6.3）：主持人岗位每步用 JSON 决定下一步。护栏由这里强制，不靠提示词：
//   - 选的人必须在阵容里、不是主持人自己、没到每人步数上限；无效则重试一次，再无效退回轮转选择
//   - 同一人不能连续发言超过 2 次
//   - 剩余步数为 0 时直接收敛；用户要求收敛时直接收敛
//   - ask_decider：有拍板人则点名拍板人表态；没有则收敛
//   - ask_user：把问题交给引擎，引擎暂停等用户回复
import { z } from 'zod'
import type { LlmClient } from '../llm.js'
import type { Scheduler } from './room-engine.js'
import { roundRobinDecide, type Decision, type SchedulerState } from './scheduler.js'
import type { Message, Persona, Room } from './types.js'

export const ModeratorDecisionSchema = z.object({
  action: z.enum(['speak', 'converge', 'ask_user', 'ask_decider']),
  personaId: z.string().optional(),
  instruction: z.string().optional(),
  reason: z.string().default(''),
})
export type ModeratorDecision = z.infer<typeof ModeratorDecisionSchema>

export type ModeratorPromptBuilder = (
  moderator: Persona,
  ctx: Parameters<Scheduler>[0]['ctx'],
  opts: { stepsLeft: number; hasDecider: boolean },
) => string

export type ModeratorSchedulerDeps = {
  buildPrompt: ModeratorPromptBuilder
  renderHistory: (messages: Message[], personas: Map<string, Persona>, maxChars: number) => string
  /** 同一岗位最多连续发言几次 */
  maxConsecutive?: number
  log?: (line: string) => void
}

const ASK_NEXT = '\n\n请给出下一步决策，只输出 JSON。'

/** 历史末尾同一岗位连续发言了几次 */
export function trailingRun(history: Message[]): { personaId?: string; count: number } {
  let personaId: string | undefined
  let count = 0
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i]
    if (m.senderType !== 'persona' || m.kind) {
      if (m.senderType === 'user' || m.senderType === 'guest' || m.senderType === 'system') break
      continue
    }
    if (personaId === undefined) personaId = m.senderId
    if (m.senderId !== personaId) break
    count++
  }
  return { personaId, count }
}

/** 轮转里"下一个不是 exclude 的人" */
function nextSpeakerExcluding(room: Room, roster: Persona[], state: SchedulerState, exclude: Set<string>): Decision {
  const speakers = roster.filter(
    (p) => p.id !== room.moderatorPersonaId && !exclude.has(p.id) && (state.spoken.get(p.id) ?? 0) < room.budget.maxStepsPerPersona,
  )
  if (speakers.length === 0) return { kind: 'converge', reason: '没有还能发言的岗位', viaModerator: true }
  const pick = speakers[state.speakSteps % speakers.length]
  return { kind: 'speak', personaId: pick.id, reason: '主持人选择无效，按轮转补位', viaModerator: true }
}

export function createModeratorScheduler(deps: ModeratorSchedulerDeps): Scheduler {
  const maxConsecutive = deps.maxConsecutive ?? 2
  const log = deps.log ?? (() => {})

  return async ({ room, roster, state, ctx, history, llm }) => {
    const moderator = ctx.moderator
    if (!moderator) return roundRobinDecide(room, roster, state)
    if (state.convergeRequested) return { kind: 'converge', reason: '用户要求收敛', viaModerator: false }

    const stepsLeft = Math.max(0, room.budget.maxSteps - state.speakSteps)
    if (stepsLeft <= 0) return { kind: 'converge', reason: '步数用尽', viaModerator: false }

    const personas = new Map(roster.map((p) => [p.id, p]))
    const system = deps.buildPrompt(moderator, ctx, { stepsLeft, hasDecider: !!ctx.decider })
    const historyText = deps.renderHistory(history, personas, room.budget.contextChars)
    const baseUser = (historyText || '（讨论刚开始，还没有人发言。）') + ASK_NEXT

    const validSpeaker = (id: string | undefined): Persona | undefined => {
      if (!id) return undefined
      const p = personas.get(id)
      if (!p || p.id === room.moderatorPersonaId) return undefined
      if ((state.spoken.get(p.id) ?? 0) >= room.budget.maxStepsPerPersona) return undefined
      return p
    }

    const run = trailingRun(history)
    let decision = await decide(llm, system, baseUser)
    log(`主持人决策：${JSON.stringify(decision)}`)

    // 无效人选重试一次，带上阵容 id 列表
    if (decision.action === 'speak' && !validSpeaker(decision.personaId)) {
      const ids = roster
        .filter((p) => p.id !== room.moderatorPersonaId)
        .map((p) => `${p.id}（${p.name}·${p.title}）`)
        .join('、')
      decision = await decide(
        llm,
        system,
        `${baseUser}\n\n上一次你选的 personaId「${decision.personaId ?? ''}」无效（不在阵容里、是主持人自己、或已到发言上限）。可选：${ids}。`,
      )
      log(`主持人重试决策：${JSON.stringify(decision)}`)
    }

    switch (decision.action) {
      case 'converge':
        return { kind: 'converge', reason: decision.reason, viaModerator: true }
      case 'ask_user':
        return {
          kind: 'ask_user',
          question: decision.instruction?.trim() || decision.reason?.trim() || '主持人需要你补充信息后再继续。',
          reason: decision.reason,
          viaModerator: true,
        }
      case 'ask_decider': {
        const decider = ctx.decider && validSpeaker(ctx.decider.id) ? ctx.decider : undefined
        if (!decider) return { kind: 'converge', reason: decision.reason || '没有可表态的拍板人，直接收敛', viaModerator: true }
        return {
          kind: 'speak',
          personaId: decider.id,
          instruction: decision.instruction || '分歧已经充分，请你表态并给出决定。',
          reason: decision.reason,
          viaModerator: true,
        }
      }
      case 'speak': {
        const p = validSpeaker(decision.personaId)
        if (!p) return nextSpeakerExcluding(room, roster, state, new Set())
        if (run.personaId === p.id && run.count >= maxConsecutive) {
          log(`主持人连续点了 ${p.name} ${run.count} 次，改点别人`)
          return nextSpeakerExcluding(room, roster, state, new Set([p.id]))
        }
        return { kind: 'speak', personaId: p.id, instruction: decision.instruction, reason: decision.reason, viaModerator: true }
      }
    }
  }
}

async function decide(llm: LlmClient, system: string, user: string): Promise<ModeratorDecision> {
  return llm.chatJson(ModeratorDecisionSchema, system, user)
}
