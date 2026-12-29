// 工位工具调用与子步骤实时进度提炼（v1.1 包 C）：
// 将各家编码 CLI（Claude Code / Codex / Qwen / Gemini / OpenCode 等）输出的 tool_use 事件
// 归一化为中文可读的子步骤时间线、已触及文件列表与当前动作摘要。
import type { RunEvent } from './types.js'

export type TaskStepKind = 'read' | 'edit' | 'command' | 'search' | 'mcp' | 'other'

export type TaskStepItem = {
  seq: number
  kind: TaskStepKind
  label: string
  detail: string
  at: string
}

export type TaskLiveProgress = {
  toolCalls: number
  touchedFiles: string[]
  lastActivity?: string
  steps: TaskStepItem[]
}

function tryExtractField(rawInput: string | undefined, keys: string[]): string | undefined {
  if (!rawInput) return undefined
  const trimmed = rawInput.trim()
  if (trimmed.startsWith('{')) {
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>
      for (const k of keys) {
        const val = obj[k]
        if (typeof val === 'string' && val.trim()) return val.trim()
        if (Array.isArray(val) && val.every((x) => typeof x === 'string')) return val.join(' ')
      }
    } catch {
      /* 非完整 JSON 时继续走正则兜底 */
    }
  }
  for (const k of keys) {
    const re = new RegExp(`"${k}"\\s*:\\s*"([^"]+)"`)
    const m = trimmed.match(re)
    if (m?.[1]) return m[1].trim()
  }
  return trimmed.slice(0, 120)
}

function shortenPath(p: string): string {
  const clean = p.replace(/\\/g, '/').trim()
  const parts = clean.split('/').filter(Boolean)
  if (parts.length <= 3) return clean
  return parts.slice(-3).join('/')
}

export function classifyToolEvent(
  toolName: string,
  rawInput?: string,
): { kind: TaskStepKind; label: string; detail: string; editedFile?: string } {
  const name = toolName.trim()
  const lower = name.toLowerCase()

  if (lower.startsWith('mcp__') || lower.startsWith('mcp:') || lower.includes('mcp_')) {
    const pretty = name.replace(/^mcp__/i, '').replace(/__/g, ' / ')
    const detail = (rawInput ?? '').trim().slice(0, 90)
    return { kind: 'mcp', label: `调用 MCP · ${pretty}`, detail }
  }

  if (lower === 'autoverify') {
    const cmd = tryExtractField(rawInput, ['command', 'cmd']) ?? ''
    return { kind: 'command', label: '自动质检', detail: cmd.slice(0, 90) }
  }

  if (
    ['edit', 'multiedit', 'write', 'write_file', 'replace', 'apply_patch', 'create_file', 'notebookedit', 'write_deliverable'].includes(
      lower,
    )
  ) {
    const file = tryExtractField(rawInput, ['file_path', 'path', 'filePath', 'target_file']) ?? ''
    const short = file ? shortenPath(file) : ''
    return {
      kind: 'edit',
      label: lower === 'write_deliverable' ? '生成交付文档' : lower.includes('write') || lower.includes('create') ? '写入文件' : '修改代码',
      detail: short,
      ...(short ? { editedFile: short } : {}),
    }
  }

  if (['read', 'read_file', 'view', 'cat', 'workspace_read'].includes(lower)) {
    const file = tryExtractField(rawInput, ['file_path', 'path', 'filePath']) ?? ''
    return { kind: 'read', label: '阅读文件', detail: file ? shortenPath(file) : '' }
  }

  if (
    [
      'grep',
      'glob',
      'ls',
      'search',
      'find',
      'list_dir',
      'list_directory',
      'workspace_search',
      'workspace_tree',
      'knowledge_search',
    ].includes(lower)
  ) {
    const pattern = tryExtractField(rawInput, ['pattern', 'query', 'path', 'subpath']) ?? ''
    const label = lower === 'knowledge_search' ? '检索知识库' : lower === 'workspace_tree' ? '浏览目录' : '检索代码'
    return { kind: 'search', label, detail: pattern.slice(0, 80) }
  }

  if (['bash', 'shell', 'local_shell', 'run_shell_command', 'exec_command', 'command'].includes(lower)) {
    const cmd = tryExtractField(rawInput, ['command', 'cmd']) ?? ''
    const cleanCmd = cmd.replace(/\s+/g, ' ').slice(0, 90)
    const isTest = /\b(test|vitest|jest|pytest|tsc|typecheck|build)\b/i.test(cleanCmd)
    return {
      kind: 'command',
      label: isTest ? '运行测试/检查' : '执行命令',
      detail: cleanCmd,
    }
  }

  const fallbackDetail = (rawInput ?? '').trim().slice(0, 80)
  return { kind: 'other', label: `调用 ${name || '工具'}`, detail: fallbackDetail }
}

export function summarizeRunEvents(events: RunEvent[], maxSteps = 24): TaskLiveProgress {
  let toolCalls = 0
  const touchedSet = new Set<string>()
  const steps: TaskStepItem[] = []

  for (const ev of events) {
    if (ev.type !== 'tool_use') continue
    toolCalls += 1
    const classified = classifyToolEvent(ev.tool ?? 'tool', ev.input)
    if (classified.editedFile) touchedSet.add(classified.editedFile)
    steps.push({
      seq: ev.seq,
      kind: classified.kind,
      label: classified.label,
      detail: classified.detail,
      at: ev.at,
    })
  }

  const last = steps.at(-1)
  const lastActivity = last ? `${last.label}${last.detail ? ` ${last.detail}` : ''}` : undefined

  return {
    toolCalls,
    touchedFiles: [...touchedSet],
    ...(lastActivity ? { lastActivity } : {}),
    steps: steps.length > maxSteps ? steps.slice(-maxSteps) : steps,
  }
}
