// 执行中的求助协议（v0.2 设计 8.1）：agent 缺少只有人能提供的信息时，在最后一条消息里以固定标记开头列出问题；
// 运行器识别到标记就把任务置为 needs_input，用户回答后带着问题与回答续跑同一会话。
export const HELP_MARKER = '【需要你回答】'

/** 给任务说明用的约束条目 */
export const HELP_INSTRUCTION = `- 如果缺少只有人能提供的信息（凭据、取舍、业务规则）而无法继续，不要猜。停下来，在最后一条消息里以 ${HELP_MARKER} 开头，逐条列出问题，然后结束。`

const MARKER_RE = /^\s*[【[]\s*需要你回答\s*[】\]]\s*[:：]?\s*/u

/** 最后一条消息是否是求助；是则返回问题原文（去掉标记），否则 undefined */
export function detectHelpRequest(summary: string | undefined): string | undefined {
  if (!summary) return undefined
  const m = summary.match(MARKER_RE)
  if (!m) return undefined
  const questions = summary.slice(m[0].length).trim()
  return questions.length > 0 ? questions : '（agent 没有写出具体问题）'
}

/** 用户回答后追加给 agent 的指令 */
export function composeAnswerInstruction(questions: string, answer: string): string {
  return [
    `你上次停下来提出了以下问题：`,
    questions.trim(),
    '',
    '我的回答：',
    answer.trim(),
    '',
    '请据此继续完成任务；如果还有只有人能回答的问题，同样以标记开头列出。',
  ].join('\n')
}
