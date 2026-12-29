import { oneLine, type ExecutorAdapter } from '../adapter.js'
import { opencodeMcpEnv } from '../mcp.js'
import type { RunEventDraft } from '../types.js'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export const opencodeAdapter: ExecutorAdapter = {
  id: 'opencode',

  buildCommand(input, entry) {
    const args = [...entry.args, 'run', '--format', 'json', '--dir', input.cwd, '--auto']
    if (input.model) args.push('--model', input.model)
    if (input.resume) args.push('-s', input.resume.agentSessionId)
    // 本机 run --help 只列出 message 位置参数，按该入口传入提示词。
    args.push(input.prompt)
    const env = input.mcpServers?.length ? opencodeMcpEnv(input.mcpServers) : undefined
    return { bin: entry.bin, args, stdin: input.prompt, ...(env && Object.keys(env).length > 0 ? { env } : {}) }
  },

  parseLine(line, state) {
    if (!line.trim()) return []
    const raw: RunEventDraft[] = [{ type: 'raw', text: line }]
    let event: unknown
    try {
      event = JSON.parse(line)
    } catch {
      return raw
    }
    if (!isRecord(event)) return raw
    if (typeof event.sessionID === 'string') state.agentSessionId ??= event.sessionID
    switch (event.type) {
      case 'step_start':
      case 'step_finish':
        return []
      case 'text': {
        const part = event.part
        if (!isRecord(part) || typeof part.text !== 'string') return raw
        return [{ type: 'text', text: part.text, ...(!isRecord(part.time) || part.time.end === undefined ? { partial: true } : {}) }]
      }
      case 'tool_use': {
        const part = event.part
        if (!isRecord(part) || typeof part.tool !== 'string') return raw
        const toolState = isRecord(part.state) ? part.state : undefined
        const events: RunEventDraft[] = [{ type: 'tool_use', tool: part.tool, input: oneLine(toolState?.input) }]
        if (toolState?.status === 'completed' && toolState.output !== undefined) {
          events.push({ type: 'tool_result', tool: part.tool, output: oneLine(toolState.output) })
        }
        return events
      }
      case 'error': {
        const error = isRecord(event.error) ? event.error : undefined
        const data = isRecord(error?.data) ? error.data : undefined
        const message = data?.message ?? error?.message ?? event.message ?? event.error
        return typeof message === 'string' ? [{ type: 'error', text: message }] : raw
      }
      default:
        return raw
    }
  },

  async finalize({ events, state }) {
    const summary = [...events].reverse().find((event) => event.type === 'text' && !event.partial)?.text ?? ''
    return { summary, agentSessionId: state.agentSessionId }
  },
}
