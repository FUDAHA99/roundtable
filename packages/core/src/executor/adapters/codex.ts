import { oneLine, type ExecutorAdapter } from '../adapter.js'
import { codexMcpArgs } from '../mcp.js'
import type { RunEventDraft } from '../types.js'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export const codexAdapter: ExecutorAdapter = {
  id: 'codex',

  buildCommand(input, entry) {
    // Codex 0.155.1：`-s` 与 `--approve-for-me` 互斥（真机 exit 2），沙箱档只传 workspace-write
    const permissions = input.policy === 'sandbox' ? ['-s', 'workspace-write'] : ['-s', 'danger-full-access']
    const output = ['--json', '-o', input.lastMessageFile, '--skip-git-repo-check']
    // Codex 0.155.1 的 resume 不接受目录和权限选项，必须放在父命令 exec 上。
    const args = input.resume
      ? [...entry.args, 'exec', '-C', input.cwd, ...permissions, 'resume', input.resume.agentSessionId, '-', ...output]
      : [...entry.args, 'exec', '-', '-C', input.cwd, ...output, ...permissions]
    if (input.model) args.push('-m', input.model)
    if (input.mcpServers?.length) args.push(...codexMcpArgs(input.mcpServers))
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
      case 'thread.started':
        if (typeof event.thread_id !== 'string') return raw
        state.agentSessionId = event.thread_id
        return []
      case 'turn.started':
      case 'item.started':
        return []
      case 'turn.completed':
        if (event.usage !== undefined) state.usage = event.usage
        return []
      case 'error':
        return typeof event.message === 'string' ? [{ type: 'error', text: event.message }] : raw
      case 'item.completed': {
        const item = event.item
        if (!isRecord(item)) return raw
        switch (item.type) {
          case 'agent_message':
          case 'message': {
            const text = item.text ?? item.content
            return typeof text === 'string' ? [{ type: 'text', text }] : raw
          }
          case 'command_execution': {
            if (typeof item.command !== 'string') return raw
            const events: RunEventDraft[] = [{ type: 'tool_use', tool: 'command', input: oneLine(item.command) }]
            const output = item.aggregated_output ?? item.output
            if (output !== undefined && output !== null) {
              events.push({ type: 'tool_result', tool: 'command', output: oneLine(output) })
            }
            return events
          }
          case 'file_change': {
            if (!Array.isArray(item.changes) || !item.changes.every((change) => isRecord(change) && typeof change.path === 'string'))
              return raw
            return [{ type: 'tool_use', tool: 'file_change', input: oneLine(item.changes.map((change) => change.path)) }]
          }
          case 'reasoning':
            return []
          case 'error':
            return typeof item.message === 'string' ? [{ type: 'error', text: item.message }] : raw
          default:
            return raw
        }
      }
      default:
        return raw
    }
  },

  async finalize({ events, state, lastMessageFile, readFile }) {
    let summary: string
    try {
      summary = (await readFile(lastMessageFile)).trim()
    } catch {
      summary = [...events].reverse().find((event) => event.type === 'text')?.text ?? ''
    }
    return { summary, agentSessionId: state.agentSessionId }
  },
}
