// 一轮讨论包含哪些消息（v0.3）。
//   - 带这一轮 turnId 的消息；
//   - 没挂轮次的「你」和客人留言（房间空闲、提取中、进程重启后暂停时留下的）：归属它之后第一条带轮次的消息所在的那一轮；
//     后面已经没有带轮次的消息时，归属正在进行（还没结束）的那一轮。
// 进度摘要（digest）可能事后挂着旧轮次追加，不拿来判断归属；收敛陈述也不拿来判断：收敛进行中（已读完历史、正在等模型）
// 留下的话，收敛陈述看不到，应该归下一轮。
import type { Message } from './types.js'

function isLoose(m: Message): boolean {
  return !m.turnId && (m.senderType === 'user' || m.senderType === 'guest')
}

/** messages 须按 seq 升序（readMessages 的返回就是）；includeTrailing：这一轮还没结束，末尾的留言也算它的 */
export function messagesOfTurn(messages: Message[], turnId: string, opts: { includeTrailing: boolean }): Message[] {
  const owner = new Map<string, string | undefined>()
  let next: string | undefined
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!
    if (m.turnId && m.kind !== 'digest' && m.kind !== 'convergence') next = m.turnId
    else if (isLoose(m)) owner.set(m.id, next ?? (opts.includeTrailing ? turnId : undefined))
  }
  return messages.filter((m) => m.turnId === turnId || (isLoose(m) && owner.get(m.id) === turnId))
}
