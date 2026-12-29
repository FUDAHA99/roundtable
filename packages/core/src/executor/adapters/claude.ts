import { oneLine, type ExecutorAdapter } from '../adapter.js'
import { claudeMcpArgs } from '../mcp.js'
import type { RunEventDraft } from '../types.js'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export const claudeAdapter: ExecutorAdapter = {
  id: 'claude',

  buildCommand(input, entry) {
    const permissions =
      input.policy === 'sandbox'
        ? [
            '--permission-mode',
            'acceptEdits',
            '--allowedTools',
            'Read',
            'Edit',
            'Write',
            'MultiEdit',
            'Glob',
            'Grep',
            'Bash(npm *)',
            'Bash(pnpm *)',
            'Bash(node *)',
            'Bash(npx *)',
            'Bash(git status*)',
            'Bash(git diff*)',
            'Bash(git log*)',
          ]
        : ['--permission-mode', 'bypassPermissions']
    const args = [...entry.args, '-p', '--output-format', 'stream-json', '--verbose', ...permissions]
    if (input.model) args.push('--model', input.model)
    if (input.resume) args.push('--resume', input.resume.agentSessionId)
    if (input.mcpServers?.length) args.push(...claudeMcpArgs(input.mcpServers))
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
    switch (event.type) {
      case 'system':
        if (typeof event.session_id === 'string') state.agentSessionId = event.session_id
        return []
      case 'assistant': {
        if (!isRecord(event.message) || !Array.isArray(event.message.content)) return raw
        const events: RunEventDraft[] = []
        for (const block of event.message.content) {
          if (!isRecord(block)) return raw
          switch (block.type) {
            case 'text':
              if (typeof block.text !== 'string') return raw
              events.push({ type: 'text', text: block.text })
              break
            case 'tool_use':
              if (typeof block.name !== 'string') return raw
              events.push({ type: 'tool_use', tool: block.name, input: oneLine(block.input) })
              break
            case 'thinking':
            case 'redacted_thinking':
              break
            default:
              return raw
          }
        }
        return events
      }
      case 'user': {
        if (!isRecord(event.message) || !Array.isArray(event.message.content)) return raw
        const events: RunEventDraft[] = []
        for (const block of event.message.content) {
          if (!isRecord(block)) return raw
          if (block.type !== 'tool_result') continue
          const content = Array.isArray(block.content)
            ? block.content
                .filter((part) => isRecord(part) && part.type === 'text' && typeof part.text === 'string')
                .map((part) => part.text)
                .join('\n')
            : block.content
          if (typeof content !== 'string') return raw
          events.push({ type: 'tool_result', output: oneLine(content) })
        }
        return events
      }
      case 'result':
        if (typeof event.session_id === 'string') state.agentSessionId ??= event.session_id
        if (typeof event.total_cost_usd === 'number') state.costUsd = event.total_cost_usd
        if (typeof event.subtype !== 'string') return raw
        if (event.subtype === 'success') {
          return typeof event.result === 'string' ? [{ type: 'result', text: event.result }] : raw
        }
        return [{ type: 'error', text: event.subtype + (typeof event.result === 'string' && event.result ? '：' + event.result : '') }]
      case 'rate_limit_event':
        return []
      default:
        return raw
    }
  },

  async finalize({ events, state }) {
    const reversed = [...events].reverse()
    const summary = reversed.find((event) => event.type === 'result')?.text ?? reversed.find((event) => event.type === 'text')?.text ?? ''
    return { summary, agentSessionId: state.agentSessionId }
  },
}
