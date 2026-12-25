// Aider CLI（`aider`）无头适配器（v0.4 设计第 4.1 节）。
// 关键约束：必须传 `--no-auto-commits` 让改动留在工作树中，交由 Roundtable 审阅面板统一查看 diff、合并或丢弃；
// 提示词通过 `Command.files` 写入工作区外的 `.prompt.md` 并经 `--message-file` 读取。
import type { ExecutorAdapter } from '../adapter.js'
import { summarizePlainOutput } from './copilot.js'
import { promptFileFor } from './declarative.js'

const NOISE_PREFIX = /^(Aider v\d|Main model:|Weak model:|Git repo:|Repo-map:|Tokens:\s)/i

export const aiderAdapter: ExecutorAdapter = {
  id: 'aider',

  buildCommand(input, entry) {
    const promptFile = promptFileFor(input.lastMessageFile)
    const args = [
      ...entry.args,
      '--yes-always',
      '--no-auto-commits',
      '--no-pretty',
      '--no-stream',
      '--no-check-update',
      '--message-file',
      promptFile,
    ]
    if (input.model) args.push('--model', input.model)
    return {
      bin: entry.bin,
      args,
      files: { [promptFile]: input.prompt },
    }
  },

  parseLine(line) {
    if (!line.trim()) return [{ type: 'text', text: '' }]
    if (NOISE_PREFIX.test(line.trim())) return [{ type: 'raw', text: line }]
    return [{ type: 'text', text: line }]
  },

  async finalize({ events }) {
    const lines = events.filter((e) => e.type === 'text').map((e) => e.text ?? '')
    return { summary: summarizePlainOutput(lines) }
  },
}
