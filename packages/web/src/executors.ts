export type ExecutorId = 'claude' | 'codex' | 'opencode' | 'gemini' | 'qwen' | 'cursor' | 'copilot' | 'aider'

export const BUILTIN_EXECUTOR_IDS: readonly ExecutorId[] = [
  'claude',
  'codex',
  'opencode',
  'gemini',
  'qwen',
  'cursor',
  'copilot',
  'aider',
]

export const executorNames: Record<ExecutorId, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  opencode: 'OpenCode',
  gemini: 'Gemini CLI',
  qwen: 'Qwen Code',
  cursor: 'Cursor Agent',
  copilot: 'GitHub Copilot CLI',
  aider: 'Aider',
}

export const loginCommands: Record<ExecutorId, string> = {
  claude: 'claude（首次运行会引导登录）',
  codex: 'codex login',
  opencode: 'opencode auth',
  gemini: 'gemini（首次运行会引导登录或设 GEMINI_API_KEY）',
  qwen: 'qwen（首次运行会引导登录或设 OPENAI_API_KEY）',
  cursor: 'cursor-agent login（或设置 CURSOR_API_KEY）',
  copilot: 'copilot（首次运行引导登录，或设置 COPILOT_GITHUB_TOKEN）',
  aider: '设置 DEEPSEEK_API_KEY / OPENAI_API_KEY 或配置 ~/.aider.conf.yml',
}

export const executorLabels: Record<ExecutorId | 'builtin' | 'human', string> = {
  ...executorNames,
  claude: 'Claude',
  builtin: '岗位直出（文档/方案）',
  human: '人工',
}

export function getExecutorLabel(id: string): string {
  return (executorLabels as Record<string, string>)[id] ?? id
}
