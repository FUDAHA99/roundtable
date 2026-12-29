// 圆桌讨论期只读工具箱（v1.1 包 A）：
// 为开会中的 AI 岗位提供安全的工作区目录树、代码搜索、文件读取与知识库主动检索探针；
// 同时导出工作区骨架摘要供会后行动项提取（包 B）感知真实代码结构。
import { open, realpath, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
import type { LlmTool } from '../llm.js'
import { isSensitiveWorkspacePath, listWorkspaceFiles } from '../store/workspace-files.js'

const MAX_READ_LINES = 200
const MAX_READ_CHARS = 8000
const MAX_FILE_BYTES = 512 * 1024

function ensureInsideRealRoot(realRoot: string, realTarget: string): string | null {
  const rel = relative(realRoot, realTarget)
  if (!rel || rel === '.' || rel.startsWith('..') || isAbsolute(rel)) return null
  return rel.replace(/\\/g, '/')
}

/**
 * 生成紧凑的工作区目录与关键文件骨架文本（既供 workspace_tree 工具使用，也供会后拆单提示词感知项目结构）。
 */
export async function summarizeWorkspaceSkeleton(
  workspaceRoot: string,
  opts: { subpath?: string; maxDepth?: number; maxChars?: number } = {},
): Promise<string> {
  const maxDepth = Math.max(1, Math.min(opts.maxDepth ?? 3, 6))
  const maxChars = Math.max(400, Math.min(opts.maxChars ?? 2400, 10_000))
  const prefix = (opts.subpath ?? '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')
  if (prefix.includes('..')) {
    return '错误：subpath 不能包含 ..'
  }

  const files = await listWorkspaceFiles(workspaceRoot, { limit: 450, maxScan: 5000 })
  const scoped = prefix ? files.filter((f) => f.path === prefix || f.path.startsWith(`${prefix}/`)) : files

  if (scoped.length === 0) {
    return prefix ? `子目录 "${prefix}" 下没有找到可读取的源码或文档文件。` : '工作区暂无可读取的源码或文档文件。'
  }

  const lines: string[] = []
  const collapsedDirs = new Map<string, number>()

  for (const item of scoped) {
    const rel = prefix && item.path.startsWith(`${prefix}/`) ? item.path.slice(prefix.length + 1) : item.path
    const parts = rel.split('/').filter(Boolean)
    if (parts.length <= maxDepth) {
      lines.push(item.path)
    } else {
      const bucket = (prefix ? [prefix, ...parts.slice(0, maxDepth)] : parts.slice(0, maxDepth)).join('/') + '/…'
      collapsedDirs.set(bucket, (collapsedDirs.get(bucket) ?? 0) + 1)
    }
  }

  for (const [dirPattern, count] of collapsedDirs) {
    lines.push(`${dirPattern} (${count} 个文件)`)
  }
  lines.sort((a, b) => a.localeCompare(b))

  const out: string[] = []
  let used = 0
  for (const line of lines) {
    if (used + line.length + 1 > maxChars) {
      out.push(`…（其余 ${lines.length - out.length} 项已省略，可传入更具体的 subpath 查看）`)
      break
    }
    out.push(line)
    used += line.length + 1
  }
  return out.join('\n')
}

async function readWorkspaceLines(workspaceRoot: string, rawPath: string, startLine = 1, endLine?: number): Promise<string> {
  const clean = rawPath.trim().replace(/\\/g, '/').replace(/^\/+/, '')
  if (!clean) return '错误：请提供文件路径 path'
  if (isAbsolute(rawPath.trim())) return `错误：不允许使用绝对路径：${rawPath}`

  const realRoot = await realpath(workspaceRoot).catch(() => null)
  if (!realRoot) return '错误：工作区目录不存在或不可访问'

  const candidate = resolve(realRoot, clean)
  const preRel = relative(realRoot, candidate)
  if (!preRel || preRel === '.' || preRel.startsWith('..') || isAbsolute(preRel)) {
    return `错误：路径超出工作区范围：${rawPath}`
  }
  if (isSensitiveWorkspacePath(preRel)) {
    return `错误：出于安全保护，禁止读取敏感凭据文件：${clean}`
  }

  const realTarget = await realpath(candidate).catch(() => null)
  if (!realTarget) return `错误：文件不存在：${clean}`

  const safeRel = ensureInsideRealRoot(realRoot, realTarget)
  if (!safeRel) return `错误：符号链接超出工作区范围：${clean}`
  if (isSensitiveWorkspacePath(safeRel)) {
    return `错误：出于安全保护，禁止读取敏感凭据文件：${safeRel}`
  }

  const st = await stat(realTarget).catch(() => null)
  if (!st || !st.isFile()) return `错误：目标不是普通文件：${safeRel}`
  if (st.size > MAX_FILE_BYTES) return `错误：文件超过 512KB 上限（${safeRel}），请改用 workspace_search 检索关键字`

  const fh = await open(realTarget, 'r')
  let buf: Buffer
  try {
    buf = await fh.readFile()
  } finally {
    await fh.close()
  }
  const probeLen = Math.min(buf.length, 8192)
  for (let i = 0; i < probeLen; i++) {
    if (buf[i] === 0) return `错误：暂不支持读取二进制文件：${safeRel}`
  }

  const allLines = buf.toString('utf8').split(/\r?\n/)
  const total = allLines.length
  const s = Math.max(1, Math.min(Math.floor(startLine || 1), Math.max(1, total)))
  const requestedEnd = endLine !== undefined && Number.isFinite(endLine) ? Math.floor(endLine) : s + 159
  const e = Math.max(s, Math.min(total, s + MAX_READ_LINES - 1, requestedEnd))

  const numbered: string[] = [`文件：${safeRel}（共 ${total} 行，当前显示第 ${s}-${e} 行）`]
  let chars = numbered[0]!.length
  for (let idx = s; idx <= e; idx++) {
    const lineText = `${idx}: ${allLines[idx - 1] ?? ''}`
    if (chars + lineText.length + 1 > MAX_READ_CHARS) {
      numbered.push(`…（已达单次读取字符上限，可指定 startLine=${idx} 继续读取）`)
      break
    }
    numbered.push(lineText)
    chars += lineText.length + 1
  }
  return numbered.join('\n')
}

async function searchWorkspaceText(
  workspaceRoot: string,
  rawQuery: string,
  opts: { pathPrefix?: string; isRegex?: boolean; signal?: AbortSignal } = {},
): Promise<string> {
  const q = rawQuery.trim()
  if (!q) return '错误：query 不能为空'
  if (q.length > 200) return '错误：query 过长（上限 200 字符）'

  const realRoot = await realpath(workspaceRoot).catch(() => null)
  if (!realRoot) return '错误：工作区目录不存在或不可访问'

  let matcher: (line: string) => boolean
  if (opts.isRegex) {
    try {
      const re = new RegExp(q, 'i')
      matcher = (line) => re.test(line)
    } catch (err) {
      return `错误：正则表达式不合法：${(err as Error).message}`
    }
  } else {
    const needle = q.toLowerCase()
    matcher = (line) => line.toLowerCase().includes(needle)
  }

  const prefix = (opts.pathPrefix ?? '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')
  const files = await listWorkspaceFiles(realRoot, { limit: 450, maxScan: 5000 })
  const candidates = prefix ? files.filter((f) => f.path === prefix || f.path.startsWith(`${prefix}/`)) : files

  const hits: string[] = []
  const MAX_HITS = 30

  for (const item of candidates) {
    if (opts.signal?.aborted) break
    if (hits.length >= MAX_HITS) break
    const candidate = resolve(realRoot, item.path)
    const realTarget = await realpath(candidate).catch(() => null)
    if (!realTarget || !ensureInsideRealRoot(realRoot, realTarget)) continue
    let buf: Buffer
    const fh = await open(realTarget, 'r').catch(() => null)
    if (!fh) continue
    try {
      buf = await fh.readFile()
    } finally {
      await fh.close()
    }
    let binary = false
    const probeLen = Math.min(buf.length, 4096)
    for (let i = 0; i < probeLen; i++) {
      if (buf[i] === 0) {
        binary = true
        break
      }
    }
    if (binary) continue
    const lines = buf.toString('utf8').split(/\r?\n/)
    for (let i = 0; i < lines.length && hits.length < MAX_HITS; i++) {
      const line = lines[i]!
      if (matcher(line)) {
        const snippet = line.trim().slice(0, 180)
        hits.push(`${item.path}:${i + 1}: ${snippet}`)
      }
    }
  }

  if (hits.length === 0) {
    return `未在工作区中找到匹配 "${q}" 的代码或文本行。`
  }
  return [`共找到 ${hits.length}${hits.length >= MAX_HITS ? '+' : ''} 处匹配：`, ...hits].join('\n')
}

export type DiscussionToolboxOptions = {
  /** 房间绑定的工作区目录；有则挂载 3 把工作区代码探针 */
  workspacePath?: string
  /** 公司知识库主动检索回调；有则挂载 knowledge_search */
  searchKnowledge?: (query: string) => Promise<string>
  /** 额外工具（如已授权 allowInDiscussion 的公司级 MCP 工具） */
  extraTools?: LlmTool[]
}

export function createDiscussionTools(opts: DiscussionToolboxOptions): LlmTool[] {
  const tools: LlmTool[] = []

  if (opts.workspacePath) {
    const ws = opts.workspacePath
    tools.push(
      {
        name: 'workspace_tree',
        label: '浏览目录结构',
        description: '查看当前房间绑定代码工作区的目录与文件树结构。支持传入 subpath 查看子目录。',
        parameters: {
          type: 'object',
          properties: {
            subpath: { type: 'string', description: '可选相对子目录路径，例如 "packages/server/src"' },
            maxDepth: { type: 'integer', description: '展开目录深度（1~5，默认 3）' },
          },
          additionalProperties: false,
        },
        execute: async (args) =>
          summarizeWorkspaceSkeleton(ws, {
            subpath: typeof args.subpath === 'string' ? args.subpath : undefined,
            maxDepth: typeof args.maxDepth === 'number' ? args.maxDepth : 3,
            maxChars: 3800,
          }),
      },
      {
        name: 'workspace_search',
        label: '搜索工作区代码',
        description: '在绑定工作区的源码与文档中按关键词或正则表达式搜索匹配行，返回文件路径、行号与代码片段。',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: '要搜索的函数名、类型名、路由或关键字' },
            pathPrefix: { type: 'string', description: '可选：限定在某个子目录下搜索，例如 "packages/core"' },
            isRegex: { type: 'boolean', description: '是否按正则表达式匹配（默认 false 为大小写不敏感子串）' },
          },
          required: ['query'],
          additionalProperties: false,
        },
        execute: async (args, signal) =>
          searchWorkspaceText(ws, typeof args.query === 'string' ? args.query : '', {
            pathPrefix: typeof args.pathPrefix === 'string' ? args.pathPrefix : undefined,
            isRegex: Boolean(args.isRegex),
            signal,
          }),
      },
      {
        name: 'workspace_read',
        label: '读取工作区文件',
        description: '读取绑定工作区内指定相对路径文件的内容（带行号，单次最多 200 行）。',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: '相对于工作区根目录的文件路径，例如 "packages/server/src/app.ts"' },
            startLine: { type: 'integer', description: '起始行号（从 1 开始，默认 1）' },
            endLine: { type: 'integer', description: '结束行号（可选，默认读取至 startLine + 159）' },
          },
          required: ['path'],
          additionalProperties: false,
        },
        execute: async (args) =>
          readWorkspaceLines(
            ws,
            typeof args.path === 'string' ? args.path : '',
            typeof args.startLine === 'number' ? args.startLine : 1,
            typeof args.endLine === 'number' ? args.endLine : undefined,
          ),
      },
    )
  }

  if (opts.searchKnowledge) {
    const searchFn = opts.searchKnowledge
    tools.push({
      name: 'knowledge_search',
      label: '检索公司知识库',
      description: '主动输入关键词检索本公司的知识库文档、技术规范与历史会议决议。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '检索关键词或短语' },
        },
        required: ['query'],
        additionalProperties: false,
      },
      execute: async (args) => {
        const q = typeof args.query === 'string' ? args.query.trim() : ''
        if (!q) return '错误：query 不能为空'
        const res = await searchFn(q)
        return res.trim() || `知识库中未检索到与 "${q}" 相关的资料。`
      },
    })
  }

  if (opts.extraTools && opts.extraTools.length > 0) {
    tools.push(...opts.extraTools)
  }

  return tools
}
