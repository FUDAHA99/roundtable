// GitHub Copilot CLI（`copilot`）无头适配器（v0.4 设计第 4.1 节）。
// 依据官方文档：`-s` 静默输出正文，`--allow-all-tools`（sandbox）或 `--allow-all`（full）免交互审批；
// 超长提示词自动落盘至工作区外临时文件引用，规避 Windows 命令行 32KB 长度上限。
import { HELP_MARKER } from '../help.js'
import { type Command, type ExecutorAdapter } from '../adapter.js'
import { promptFileFor } from './declarative.js'

const MAX_INLINE_PROMPT_CHARS = 6_000

export function summarizePlainOutput(lines: string[]): string {
  const joined = lines.join('\n').trim()
  if (!joined) return ''
  const helpIdx = joined.lastIndexOf(HELP_MARKER)
  if (helpIdx !== -1) return joined.slice(helpIdx).trim()
  const paragraphs = joined
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0)
  return paragraphs.at(-1) ?? joined
}

export const copilotAdapter: ExecutorAdapter = {
  id: 'copilot',

  buildCommand(input, entry) {
    const perm = input.policy === 'full' ? '--allow-all' : '--allow-all-tools'
    const args = [...entry.args, '-s', perm]
    if (input.model) args.push('--model', input.model)
    if ([...input.prompt].length <= MAX_INLINE_PROMPT_CHARS) {
      args.push('-p', input.prompt)
      return { bin: entry.bin, args }
    }
    const promptFile = promptFileFor(input.lastMessageFile)
    args.push('-p', `请完整阅读文件 ${promptFile} 中的任务要求并在当前工作区执行，完成后给出总结。`)
    const cmd: Command = { bin: entry.bin, args, files: { [promptFile]: input.prompt } }
    return cmd
  },

  parseLine(line) {
    if (!line.trim()) return [{ type: 'text', text: '' }]
    return [{ type: 'text', text: line }]
  },

  async finalize({ events }) {
    const lines = events.filter((e) => e.type === 'text').map((e) => e.text ?? '')
    return { summary: summarizePlainOutput(lines) }
  },
}
