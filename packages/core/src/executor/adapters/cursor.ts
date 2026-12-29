// Cursor Agent CLI（`cursor-agent`）无头适配器（v0.4 设计第 4.1 节）。
// 依据官方文档：`-p --trust --output-format stream-json` 输出 NDJSON，全权限档追加 `--force`，续跑传 `--resume <chatId>`。
import { oneLine, type ExecutorAdapter } from '../adapter.js'
import type { RunEventDraft } from '../types.js'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function extractToolDetail(event: Record<string, unknown>): { tool?: string; payload?: unknown } {
  const rawCall = isRecord(event.tool_call) ? event.tool_call : undefined
  if (rawCall) {
    for (const [key, val] of Object.entries(rawCall)) {
      if (isRecord(val)) {
        return { tool: key.replace(/ToolCall$/, '') || key, payload: val.args ?? val.result ?? val }
      }
    }
  }
  const tool = typeof event.tool_name === 'string' ? event.tool_name : typeof event.name === 'string' ? event.name : undefined
  return { tool, payload: event.input ?? event.output ?? event.parameters }
}

export const cursorAdapter: ExecutorAdapter = {
  id: 'cursor',

  buildCommand(input, entry) {
    const args = [...entry.args, '-p', '--trust', '--output-format', 'stream-json']
    if (input.policy === 'full') args.push('--force')
    if (input.model) args.push('--model', input.model)
    if (input.resume) args.push('--resume', input.resume.agentSessionId)
    return { bin: entry.bin, args, stdin: input.prompt }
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
    if (typeof event.session_id === 'string' && event.session_id) {
      state.agentSessionId ??= event.session_id
    }

    switch (event.type) {
      case 'system':
      case 'user':
        return []
      case 'assistant': {
        if (typeof event.text === 'string') {
          return [{ type: 'text', text: event.text }]
        }
        if (!isRecord(event.message) || !Array.isArray(event.message.content)) return raw
        const events: RunEventDraft[] = []
        for (const block of event.message.content) {
          if (!isRecord(block)) return raw
          if (block.type === 'text' && typeof block.text === 'string') {
            events.push({ type: 'text', text: block.text })
          } else if (block.type === 'tool_use' && typeof block.name === 'string') {
            events.push({ type: 'tool_use', tool: block.name, input: oneLine(block.input) })
          } else if (block.type === 'thinking' || block.type === 'redacted_thinking') {
            continue
          } else {
            return raw
          }
        }
        return events
      }
      case 'tool_call': {
        const { tool, payload } = extractToolDetail(event)
        if (event.subtype === 'completed') {
          return [{ type: 'tool_result', tool, output: oneLine(payload) }]
        }
        return [{ type: 'tool_use', tool, input: oneLine(payload) }]
      }
      case 'error': {
        const msg = typeof event.message === 'string' ? event.message : typeof event.error === 'string' ? event.error : undefined
        return msg ? [{ type: 'error', text: msg }] : raw
      }
      case 'result': {
        if (event.is_error === true || (typeof event.subtype === 'string' && event.subtype !== 'success')) {
          const reason =
            typeof event.result === 'string' && event.result
              ? event.result
              : typeof event.subtype === 'string'
                ? event.subtype
                : 'Cursor Agent 执行失败'
          return [{ type: 'error', text: reason }]
        }
        return typeof event.result === 'string' ? [{ type: 'result', text: event.result }] : raw
      }
      default:
        return raw
    }
  },

  async finalize({ events, state }) {
    const reversed = [...events].reverse()
    const summary = reversed.find((e) => e.type === 'result')?.text ?? reversed.find((e) => e.type === 'text')?.text ?? ''
    return { summary, agentSessionId: state.agentSessionId }
  },
}
