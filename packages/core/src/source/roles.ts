import type { TranscriptMessage } from '../types.js'

/** 按发言人名字猜角色：file 来源和 qunica 来源共用同一套启发式 */
export function inferRole(speaker: string): TranscriptMessage['role'] {
  const s = speaker.trim()
  if (/^(我|user|human|你)$/i.test(s)) return 'human'
  if (/主持/.test(s) || /moderator/i.test(s)) return 'moderator'
  return 'agent'
}
