// 声明式执行者（v0.2 设计 10.2）：插件用一段 JSON 描述"怎么把提示词交给命令、怎么读它的输出"，这里把它变成 ExecutorAdapter。
//   promptVia: stdin（写进标准输入）/ file（写到运行目录下的 .prompt.md，参数里用 {prompt_file}）/ arg（参数里用 {prompt}）
//   output:    text（每行一条 text 事件，最后一段当总结）/ jsonl（每行 JSON，认 type 为 text / tool_use / tool_result / result / error 的形状）
import type { PluginExecutor } from '../../plugins/manifest.js'
import { oneLine, type Command, type ExecutorAdapter } from '../adapter.js'
import type { RunEventDraft } from '../types.js'

const PLACEHOLDER_RE = /\{(prompt_file|cwd|model|prompt)\}/g

export function promptFileFor(lastMessageFile: string): string {
  return lastMessageFile.replace(/\.last\.md$/i, '') + '.prompt.md'
}

export function createDeclarativeAdapter(id: string, def: PluginExecutor): ExecutorAdapter {
  return {
    id,

    buildCommand(input, entry) {
      const promptFile = promptFileFor(input.lastMessageFile)
      const vars: Record<string, string> = { prompt_file: promptFile, cwd: input.cwd, model: input.model ?? '', prompt: input.prompt }
      const args = [...entry.args, ...def.args.map((a) => a.replace(PLACEHOLDER_RE, (_m, k: string) => vars[k] ?? ''))]
      const cmd: Command = { bin: entry.bin, args, env: { ...def.env } }
      if (def.promptVia === 'stdin') cmd.stdin = input.prompt
      if (def.promptVia === 'file') cmd.files = { [promptFile]: input.prompt }
      return cmd
    },

    parseLine(line): RunEventDraft[] {
      // text 模式下空行也要留下：它是段落边界，finalize 靠它找"最后一段"
      if (!line.trim()) return def.output === 'text' ? [{ type: 'text', text: '' }] : []
      if (def.output === 'text') return [{ type: 'text', text: line }]
      let j: unknown
      try {
        j = JSON.parse(line)
      } catch {
        return [{ type: 'raw', text: line }]
      }
      if (!j || typeof j !== 'object') return [{ type: 'raw', text: line }]
      const o = j as Record<string, unknown>
      const type = typeof o.type === 'string' ? o.type : ''
      const text =
        typeof o.text === 'string'
          ? o.text
          : typeof o.content === 'string'
            ? o.content
            : typeof o.message === 'string'
              ? o.message
              : undefined
      switch (type) {
        case 'text':
        case 'result':
        case 'error':
          return [{ type, text: text ?? '' }]
        case 'tool_use':
          return [
            {
              type: 'tool_use',
              tool: typeof o.tool === 'string' ? o.tool : typeof o.name === 'string' ? o.name : undefined,
              input: oneLine(o.input),
            },
          ]
        case 'tool_result':
          return [{ type: 'tool_result', tool: typeof o.tool === 'string' ? o.tool : undefined, output: oneLine(o.output ?? text) }]
        default:
          return text !== undefined ? [{ type: 'text', text }] : [{ type: 'raw', text: line }]
      }
    },

    async finalize({ events, lastMessageFile, readFile }) {
      // 命令若自己把最后一条消息写到了 lastMessageFile，以它为准
      try {
        const fromFile = (await readFile(lastMessageFile)).trim()
        if (fromFile) return { summary: fromFile }
      } catch {
        /* 没写文件很正常 */
      }
      if (def.output === 'jsonl') {
        const last = [...events].reverse().find((e) => e.type === 'result') ?? [...events].reverse().find((e) => e.type === 'text')
        return { summary: last?.text ?? '' }
      }
      const all = events
        .filter((e) => e.type === 'text')
        .map((e) => e.text ?? '')
        .join('\n')
      const paragraphs = all
        .split(/\n\s*\n/)
        .map((p) => p.trim())
        .filter((p) => p.length > 0)
      return { summary: paragraphs.at(-1) ?? '' }
    },
  }
}
