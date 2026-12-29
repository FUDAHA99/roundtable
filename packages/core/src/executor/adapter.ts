// 执行者适配器接口（设计文档 7.4）：把任务拼成命令、把各家事件流解析成统一事件、收尾取总结与会话 id。
// 运行器（process.ts / queue.ts）只认这个接口，测试用假适配器 + 假进程。
import type { ResolvedMcpServer } from './mcp.js'
import type { Policy, RunEvent, RunEventDraft, Task } from './types.js'

/** 内置 CLI 的 id；执行者 id 本身是开放字符串（插件可以再加），见 registry/ */
export type ExecutorCliId = 'claude' | 'codex' | 'opencode' | 'gemini' | 'qwen' | 'cursor' | 'copilot' | 'aider'
export const BUILTIN_EXECUTOR_IDS: readonly ExecutorCliId[] = [
  'claude', 'codex', 'opencode', 'gemini', 'qwen', 'cursor', 'copilot', 'aider',
]
export function isBuiltinExecutorId(id: string): id is ExecutorCliId {
  return (BUILTIN_EXECUTOR_IDS as readonly string[]).includes(id)
}

/** 检测到的可执行入口（来自 detect.ts 的 ExecutorInfo.entry） */
export type ExecutorEntry = { bin: string; args: string[] }

export type BuildCommandInput = {
  task: Task
  /** 子进程工作目录（worktree 或原地执行的工作区） */
  cwd: string
  /** 完整提示词；三家都从 stdin 读，避免命令行长度与编码问题 */
  prompt: string
  policy: Policy
  model?: string
  /** 运行器给的、位于工作区之外的文件路径，适配器可以让 CLI 把最后一条消息写到这里（Codex 的 -o） */
  lastMessageFile: string
  /** 续跑：上一次运行记下的会话 id 与用户的追加指令 */
  resume?: { agentSessionId: string }
  /** 公司启用的 MCP 服务器（密钥已解出）；适配器不支持时忽略 */
  mcpServers?: ResolvedMcpServer[]
}

export type Command = {
  bin: string
  args: string[]
  /** 写进子进程 stdin 后关闭 */
  stdin?: string
  /** 额外环境变量（运行器会先剔除 CLAUDECODE / CLAUDE_CODE_ENTRYPOINT，避免嵌套检测）；值可为 "$secret:NAME"，队列启动前解出 */
  env?: Record<string, string>
  /** 启动前要写好的文件（路径 → 内容），声明式执行者用它把提示词落成文件 */
  files?: Record<string, string>
  /** 子进程退出后立即销毁的临时文件路径（例如含已解出凭据的临时 MCP 配置文件） */
  cleanupFiles?: string[]
}

/** 适配器解析时可跨行携带的状态（例如拼接流式分片、记住会话 id） */
export type ParseState = { agentSessionId?: string; [k: string]: unknown }

export interface ExecutorAdapter {
  readonly id: string
  buildCommand(input: BuildCommandInput, entry: ExecutorEntry): Command
  /** 一行 stdout → 0 到多条统一事件；不是 JSON 或不认识的形状 → [{ type: 'raw', text: line }] */
  parseLine(line: string, state: ParseState): RunEventDraft[]
  /** 进程退出后：从事件流 / 最后一条消息文件里取总结与会话 id */
  finalize(input: { events: RunEvent[]; state: ParseState; lastMessageFile: string; readFile: (p: string) => Promise<string> }): Promise<{ summary: string; agentSessionId?: string }>
}

/** 三家通用：压成一行、截断，用于 tool_use 的 input / tool_result 的 output 摘要 */
export function oneLine(s: unknown, max = 300): string {
  const text = typeof s === 'string' ? s : s === undefined ? '' : JSON.stringify(s)
  const flat = text.replace(/\s+/g, ' ').trim()
  const cps = [...flat]
  return cps.length > max ? cps.slice(0, max).join('') + '…' : flat
}
