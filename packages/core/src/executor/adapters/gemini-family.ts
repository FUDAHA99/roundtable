import { dirname, join } from 'node:path'
import { oneLine, type Command, type ExecutorAdapter, type ParseState } from '../adapter.js'
import { geminiMcpConfig, qwenMcpArgs } from '../mcp.js'
import type { RunEventDraft } from '../types.js'

type GeminiFamilyOptions = { id: 'gemini'; settingsDirName: '.gemini' } | { id: 'qwen'; settingsDirName: '.qwen' }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function summaryOf(state: ParseState): string {
  return typeof state.lastAssistantText === 'string' ? state.lastAssistantText : ''
}

/** 参数和协议依据官方文档；未经真机验证，来源与限制见 gemini-qwen-notes.md。 */
export function createGeminiFamilyAdapter(options: GeminiFamilyOptions): ExecutorAdapter {
  const qwen = options.settingsDirName === '.qwen'
  return {
    id: options.id,

    buildCommand(input, entry) {
      // 非 TTY 的 stdin 本身触发无界面模式；两家的 -p 都需要字符串值。
      const mode = input.policy === 'full' ? 'yolo' : qwen ? 'auto-edit' : 'auto_edit'
      const args = [...entry.args, '--output-format', 'stream-json', '--approval-mode', mode]
      if (input.model) args.push('-m', input.model)
      if (input.resume) args.push('--resume', input.resume.agentSessionId)
      const command: Command = { bin: entry.bin, args, stdin: input.prompt }
      if (input.mcpServers?.length) {
        if (qwen) {
          args.push(...qwenMcpArgs(input.mcpServers))
        } else {
          // Gemini CLI：写入位于工作区之外的运行期临时配置，与用户本机登录凭据合并，并在进程退出后立即销毁。
          const tempSettingsPath = join(dirname(input.lastMessageFile), 'gemini-mcp-settings.json')
          const cfg = geminiMcpConfig(input.mcpServers, tempSettingsPath)
          if (cfg) {
            command.env = cfg.env
            command.files = cfg.files
            command.cleanupFiles = cfg.cleanupFiles
          }
        }
      }
      return command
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
      if (!qwen) {
        switch (event.type) {
          case 'init':
            if (typeof event.session_id !== 'string') return raw
            state.agentSessionId = event.session_id
            return []
          case 'message':
            if (typeof event.content !== 'string') return raw
            if (event.role === 'user') {
              state.messageOpen = false
              return []
            }
            if (event.role !== 'assistant') return raw
            state.lastAssistantText = event.delta === true && state.messageOpen === true ? summaryOf(state) + event.content : event.content
            state.messageOpen = true
            return [{ type: 'text', text: event.content, ...(event.delta === true ? { partial: true } : {}) }]
          case 'tool_use':
            if (typeof event.tool_name !== 'string') return raw
            state.messageOpen = false
            return [{ type: 'tool_use', tool: event.tool_name, input: oneLine(event.parameters) }]
          case 'tool_result': {
            const error = isRecord(event.error) ? event.error.message : undefined
            const output = event.output ?? error
            if (typeof output !== 'string') return raw
            state.messageOpen = false
            return [{ type: 'tool_result', output: oneLine(output) }]
          }
          case 'error':
            return typeof event.message === 'string' ? [{ type: 'error', text: event.message }] : raw
          case 'result':
            if (event.status !== 'success' && event.status !== 'error') return raw
            if (isRecord(event.stats)) state.usage = event.stats
            state.messageOpen = false
            if (event.status === 'error') {
              const error = isRecord(event.error) ? event.error : undefined
              return [{ type: 'error', text: typeof error?.message === 'string' ? error.message : 'Gemini 执行失败' }]
            }
            return [{ type: 'result', text: summaryOf(state) }]
          default:
            return raw
        }
      }

      // Qwen 已改用消息块协议；不请求 partial，避免与完整 assistant 消息重复。
      switch (event.type) {
        case 'system':
          if (event.parent_tool_use_id) return raw
          if (!['session_start', 'init'].includes(String(event.subtype)) || typeof event.session_id !== 'string') return raw
          state.agentSessionId = event.session_id
          return []
        case 'assistant':
        case 'user': {
          if (!isRecord(event.message) || !Array.isArray(event.message.content)) return raw
          const events: RunEventDraft[] = []
          const texts: string[] = []
          for (const block of event.message.content) {
            if (!isRecord(block)) return raw
            if (block.type === 'text' && typeof block.text === 'string') {
              if (event.type === 'assistant') {
                texts.push(block.text)
                events.push({ type: 'text', text: block.text })
              }
            } else if (block.type === 'tool_use' && event.type === 'assistant' && typeof block.name === 'string') {
              events.push({ type: 'tool_use', tool: block.name, input: oneLine(block.input) })
            } else if (block.type === 'tool_result' && event.type === 'user') {
              const content = Array.isArray(block.content)
                ? block.content
                    .filter((part) => isRecord(part) && part.type === 'text' && typeof part.text === 'string')
                    .map((part) => part.text)
                    .join('\n')
                : block.content
              if (typeof content !== 'string') return raw
              events.push({ type: 'tool_result', output: oneLine(content) })
            } else if (block.type !== 'thinking' && block.type !== 'redacted_thinking') {
              return raw
            }
          }
          if (!event.parent_tool_use_id) {
            if (typeof event.session_id === 'string') state.agentSessionId = event.session_id
            if (texts.length) state.lastAssistantText = texts.join('')
            if (isRecord(event.message.usage)) state.usage = event.message.usage
          }
          return events
        }
        case 'result':
          if (typeof event.subtype !== 'string') return raw
          if (event.parent_tool_use_id) return raw
          if (typeof event.session_id === 'string') state.agentSessionId = event.session_id
          if (isRecord(event.usage)) state.usage = event.usage
          if (event.is_error === true || event.subtype !== 'success') {
            const detail = typeof event.result === 'string' ? event.result : oneLine(event.error ?? event.errors)
            return [{ type: 'error', text: event.subtype + (detail ? `：${detail}` : '') }]
          }
          if (typeof event.result === 'string') state.lastAssistantText = event.result
          return [{ type: 'result', text: summaryOf(state) }]
        default:
          return raw
      }
    },

    async finalize({ state }) {
      return { summary: summaryOf(state), agentSessionId: state.agentSessionId }
    },
  }
}

export const geminiAdapter = createGeminiFamilyAdapter({ id: 'gemini', settingsDirName: '.gemini' })
export const qwenAdapter = createGeminiFamilyAdapter({ id: 'qwen', settingsDirName: '.qwen' })
