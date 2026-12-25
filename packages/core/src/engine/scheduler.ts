// 调度器：决定下一步谁说、还是收敛。两种模式共用同一个决策类型，引擎不关心里面怎么选。
import type { Persona, Room } from './types.js'

export type Decision =
  | { kind: 'speak'; personaId: string; instruction?: string; reason?: string; viaModerator?: boolean }
  | { kind: 'converge'; reason?: string; viaModerator?: boolean }
  | { kind: 'ask_user'; question: string; reason?: string; viaModerator?: boolean }

export type SchedulerState = {
  /** 本轮已完成的发言步数（含失败的步，不含主持人决策） */
  speakSteps: number
  /** 每个岗位本轮已发言次数 */
  spoken: Map<string, number>
  /** 用户要求收敛 */
  convergeRequested: boolean
}

/**
 * 固定轮转：按阵容顺序每人一步为一轮，跑 budget.rounds 轮后收敛。
 * 阵容里的主持人不发言（它只在主持人模式调度），拍板人正常发言。
 */
export function roundRobinDecide(room: Room, roster: Persona[], state: SchedulerState): Decision {
  const speakers = roster.filter((p) => p.id !== room.moderatorPersonaId)
  if (speakers.length === 0) return { kind: 'converge', reason: '阵容里没有可发言的岗位' }
  if (state.convergeRequested) return { kind: 'converge', reason: '用户要求收敛' }
  const round = Math.floor(state.speakSteps / speakers.length)
  if (round >= room.budget.rounds) return { kind: 'converge', reason: `已跑完 ${room.budget.rounds} 轮` }
  const persona = speakers[state.speakSteps % speakers.length]
  return { kind: 'speak', personaId: persona.id }
}

/** 收敛陈述由谁写：拍板人 → 主持人 → 职位含"主持"的岗位 → 没有 */
export function convergenceSpeaker(room: Room, roster: Persona[]): Persona | undefined {
  const byId = (id: string | undefined) => (id ? roster.find((p) => p.id === id) : undefined)
  return byId(room.deciderPersonaId) ?? byId(room.moderatorPersonaId) ?? roster.find((p) => p.title.includes('主持'))
}
