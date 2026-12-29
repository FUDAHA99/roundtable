// 讨论室关联工作区文件的安全扫描与结构化投喂（v0.5 M3）：
// 严格通过 realpath 校验目标文件位于工作区内部，拦截路径穿越、越界符号链接、敏感凭据文件与二进制文件。
import { open, readdir, realpath, stat } from 'node:fs/promises'
import { extname, isAbsolute, join, relative, resolve } from 'node:path'
import type { WorkspaceFileItem } from '../contracts.js'

export type { WorkspaceFileItem }

export type WorkspaceFileErrorCode =
  | 'workspace_not_found'
  | 'outside_workspace'
  | 'sensitive_file'
  | 'file_not_found'
  | 'not_a_file'
  | 'binary_file'
  | 'file_too_large'
  | 'too_many_files'

export class WorkspaceFileError extends Error {
  constructor(
    readonly code: WorkspaceFileErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'WorkspaceFileError'
  }
}

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'out',
  'build',
  '.next',
  '.nuxt',
  '.roundtable',
  '.venv',
  'venv',
  '__pycache__',
  'target',
  'coverage',
])

const SENSITIVE_DIRS = new Set(['.ssh', '.gnupg', '.aws'])

const SAFE_DOTENV_EXAMPLES = new Set(['.env.example', '.env.sample', '.env.template'])

const SENSITIVE_EXTENSIONS = new Set(['.pem', '.key', '.pfx', '.p12', '.kdbx', '.jks', '.keystore'])

const BINARY_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.bmp',
  '.avif',
  '.pdf',
  '.zip',
  '.tar',
  '.gz',
  '.tgz',
  '.7z',
  '.rar',
  '.exe',
  '.dll',
  '.so',
  '.dylib',
  '.bin',
  '.wasm',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.eot',
  '.mp3',
  '.mp4',
  '.wav',
  '.ogg',
  '.mov',
  '.avi',
  '.sqlite',
  '.sqlite3',
  '.db',
  '.pyc',
  '.class',
])

const EXT_LANG_MAP: Record<string, string> = {
  '.ts': 'ts',
  '.tsx': 'tsx',
  '.js': 'js',
  '.jsx': 'jsx',
  '.mjs': 'js',
  '.cjs': 'js',
  '.json': 'json',
  '.md': 'markdown',
  '.mdx': 'mdx',
  '.py': 'python',
  '.rs': 'rust',
  '.go': 'go',
  '.java': 'java',
  '.kt': 'kotlin',
  '.css': 'css',
  '.scss': 'scss',
  '.html': 'html',
  '.vue': 'vue',
  '.svelte': 'svelte',
  '.yml': 'yaml',
  '.yaml': 'yaml',
  '.toml': 'toml',
  '.sql': 'sql',
  '.sh': 'bash',
  '.ps1': 'powershell',
  '.xml': 'xml',
}

export function isSensitiveWorkspacePath(relPath: string): boolean {
  const parts = relPath.replace(/\\/g, '/').split('/').filter(Boolean)
  if (parts.length === 0) return false
  for (let i = 0; i < parts.length - 1; i++) {
    if (SENSITIVE_DIRS.has(parts[i]!.toLowerCase())) return true
  }
  const base = parts[parts.length - 1]!.toLowerCase()
  if (base === '.env') return true
  if (base.startsWith('.env.') && !SAFE_DOTENV_EXAMPLES.has(base)) return true
  if (
    base === 'secrets.key' ||
    base === '.npmrc' ||
    base === '.pypirc' ||
    base === '.netrc' ||
    base === 'credentials.json' ||
    base === 'id_rsa' ||
    base.startsWith('id_rsa.') ||
    base === 'id_ed25519' ||
    base.startsWith('id_ed25519.')
  ) {
    return true
  }
  const ext = extname(base)
  if (ext && SENSITIVE_EXTENSIONS.has(ext)) return true
  return false
}

function isLikelyBinaryByExt(relPath: string): boolean {
  const ext = extname(relPath).toLowerCase()
  return Boolean(ext && BINARY_EXTENSIONS.has(ext))
}

function isInsideRealRoot(realRoot: string, realTarget: string): string | null {
  const rel = relative(realRoot, realTarget)
  if (!rel || rel === '.' || rel.startsWith('..') || isAbsolute(rel)) return null
  return rel.replace(/\\/g, '/')
}

export async function listWorkspaceFiles(
  workspaceRoot: string,
  opts: { query?: string; limit?: number; maxScan?: number; maxSizeBytes?: number } = {},
): Promise<WorkspaceFileItem[]> {
  const limit = Math.max(1, Math.min(opts.limit ?? 200, 500))
  const maxScan = opts.maxScan ?? 5000
  const maxSizeBytes = opts.maxSizeBytes ?? 512 * 1024
  const q = (opts.query ?? '').trim().toLowerCase()

  const realRoot = await realpath(workspaceRoot).catch(() => null)
  if (!realRoot) throw new WorkspaceFileError('workspace_not_found', `工作区目录不存在：${workspaceRoot}`)

  const items: WorkspaceFileItem[] = []
  const queue: Array<{ absDir: string; relPrefix: string }> = [{ absDir: realRoot, relPrefix: '' }]
  let scanned = 0

  while (queue.length > 0 && scanned < maxScan) {
    const current = queue.shift()!
    let entries
    try {
      entries = await readdir(current.absDir, { withFileTypes: true })
    } catch {
      continue
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (scanned >= maxScan) break
      if (entry.isSymbolicLink()) continue
      const relPosix = current.relPrefix ? `${current.relPrefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name) || SENSITIVE_DIRS.has(entry.name.toLowerCase())) continue
        queue.push({ absDir: join(current.absDir, entry.name), relPrefix: relPosix })
        continue
      }
      if (!entry.isFile()) continue
      scanned++
      if (isSensitiveWorkspacePath(relPosix) || isLikelyBinaryByExt(relPosix)) continue
      if (q && !relPosix.toLowerCase().includes(q)) continue
      const st = await stat(join(current.absDir, entry.name)).catch(() => null)
      if (!st || !st.isFile() || st.size > maxSizeBytes) continue
      items.push({ path: relPosix, size: st.size })
    }
  }

  if (q) {
    items.sort((a, b) => {
      const aBase = a.path.split('/').pop()!.toLowerCase().includes(q)
      const bBase = b.path.split('/').pop()!.toLowerCase().includes(q)
      if (aBase !== bBase) return aBase ? -1 : 1
      return a.path.length - b.path.length || a.path.localeCompare(b.path)
    })
  } else {
    items.sort((a, b) => a.path.localeCompare(b.path))
  }

  return items.slice(0, limit)
}

function fenceFor(text: string): string {
  let maxTicks = 2
  for (const m of text.matchAll(/`+/g)) {
    if (m[0].length > maxTicks) maxTicks = m[0].length
  }
  return '`'.repeat(maxTicks + 1)
}

export async function formatWorkspaceAttachments(
  workspaceRoot: string,
  relPaths: string[],
  opts: {
    note?: string
    maxFiles?: number
    maxFileChars?: number
    maxTotalChars?: number
    maxSizeBytes?: number
  } = {},
): Promise<{ content: string; attached: Array<{ path: string; chars: number; truncated: boolean }> }> {
  const maxFiles = opts.maxFiles ?? 5
  const maxFileChars = opts.maxFileChars ?? 18_000
  const maxTotalChars = opts.maxTotalChars ?? 40_000
  const maxSizeBytes = opts.maxSizeBytes ?? 512 * 1024

  const uniquePaths = [...new Set(relPaths.map((p) => p.trim()).filter(Boolean))]
  if (uniquePaths.length === 0) {
    throw new WorkspaceFileError('file_not_found', '请至少选择一个工作区文件')
  }
  if (uniquePaths.length > maxFiles) {
    throw new WorkspaceFileError('too_many_files', `单次最多附加 ${maxFiles} 个文件`)
  }

  const realRoot = await realpath(workspaceRoot).catch(() => null)
  if (!realRoot) throw new WorkspaceFileError('workspace_not_found', `工作区目录不存在：${workspaceRoot}`)

  const blocks: string[] = []
  const attached: Array<{ path: string; chars: number; truncated: boolean }> = []
  let remainingBudget = maxTotalChars

  const note = opts.note?.trim()
  if (note) blocks.push(note, '')
  else blocks.push('请结合以下工作区文件进行讨论：', '')

  for (const rawRel of uniquePaths) {
    if (isAbsolute(rawRel)) {
      throw new WorkspaceFileError('outside_workspace', `不允许使用绝对路径：${rawRel}`)
    }
    const candidate = resolve(realRoot, rawRel)
    // 先判断请求字面路径是否直指工作区外，避免借不存在路径探测父目录
    const preRel = relative(realRoot, candidate)
    if (!preRel || preRel === '.' || preRel.startsWith('..') || isAbsolute(preRel)) {
      throw new WorkspaceFileError('outside_workspace', `文件路径超出工作区范围：${rawRel}`)
    }
    if (isSensitiveWorkspacePath(preRel)) {
      throw new WorkspaceFileError('sensitive_file', `出于安全保护，禁止附加敏感凭据文件：${rawRel}`)
    }

    const realTarget = await realpath(candidate).catch(() => null)
    if (!realTarget) {
      throw new WorkspaceFileError('file_not_found', `文件不存在：${rawRel}`)
    }
    const safeRel = isInsideRealRoot(realRoot, realTarget)
    if (!safeRel) {
      throw new WorkspaceFileError('outside_workspace', `文件符号链接超出工作区范围：${rawRel}`)
    }
    if (isSensitiveWorkspacePath(safeRel)) {
      throw new WorkspaceFileError('sensitive_file', `出于安全保护，禁止附加敏感凭据文件：${safeRel}`)
    }

    const st = await stat(realTarget)
    if (!st.isFile()) {
      throw new WorkspaceFileError('not_a_file', `目标不是普通文件：${safeRel}`)
    }
    if (st.size > maxSizeBytes) {
      throw new WorkspaceFileError('file_too_large', `文件超过 512KB 上限（${safeRel}），请精简或局部粘贴`)
    }

    const fh = await open(realTarget, 'r')
    let buf: Buffer
    try {
      buf = await fh.readFile()
    } finally {
      await fh.close()
    }

    const probeLen = Math.min(buf.length, 8192)
    for (let i = 0; i < probeLen; i++) {
      if (buf[i] === 0) {
        throw new WorkspaceFileError('binary_file', `暂不支持附加二进制文件：${safeRel}`)
      }
    }

    const rawText = buf.toString('utf8')
    const budgetForThis = Math.max(500, Math.min(maxFileChars, remainingBudget))
    const cps = [...rawText]
    const truncated = cps.length > budgetForThis
    const body = (truncated ? cps.slice(0, budgetForThis).join('') + '\n// …（文件内容较长，已截断）' : rawText).trimEnd()
    remainingBudget = Math.max(0, remainingBudget - Math.min(cps.length, budgetForThis))

    const ext = extname(safeRel).toLowerCase()
    const lang = EXT_LANG_MAP[ext] ?? ''
    const fence = fenceFor(body)

    blocks.push(`#### 📎 工作区文件：\`${safeRel}\``, '', `${fence}${lang}`, body, fence, '')
    attached.push({ path: safeRel, chars: Math.min(cps.length, budgetForThis), truncated })
  }

  return {
    content: blocks.join('\n').trimEnd(),
    attached,
  }
}
