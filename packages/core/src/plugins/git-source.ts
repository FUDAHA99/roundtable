// 插件 Git 远程地址解析与安全浅克隆（v0.4 设计第 5.1 节）。
// 防护要点：拒绝 `-` 开头参数注入与 `file:` 协议；禁用 Git Hooks 与符号链接；校验工作树不含 symlink；克隆后剥离 `.git`。
import { spawn as nodeSpawn } from 'node:child_process'
import { lstat, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, posix, relative, resolve, sep } from 'node:path'

export type GitPluginSpec = {
  /** 用户输入的原始串 */
  source: string
  /** 传给 git clone 的远程 URL */
  url: string
  /** 可选仓库内子目录（POSIX 相对路径，不含 `..`） */
  subdir?: string
}

const GITHUB_SHORTHAND_RE = /^github:([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?(?:#(.+))?$/i
const SCP_GIT_RE = /^git@[A-Za-z0-9.-]+:[A-Za-z0-9_./-]+?(?:#(.+))?$/

function sanitizeSubdir(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined
  const trimmed = raw.trim().replace(/^\/+|\/+$/g, '')
  if (!trimmed) return undefined
  if (trimmed.includes('\\') || isAbsolute(trimmed)) {
    throw new Error(`插件仓库子目录不合法：${raw}`)
  }
  const normalized = posix.normalize(trimmed)
  if (normalized === '.' || normalized === '..' || normalized.startsWith('../') || normalized.includes('/../')) {
    throw new Error(`插件仓库子目录不允许包含上级路径：${raw}`)
  }
  return normalized
}

/** 识别输入是否为远程 Git 地址；若是本地路径则返回 undefined */
export function parsePluginGitSpec(input: string): GitPluginSpec | undefined {
  const source = input.trim()
  if (!source) return undefined

  // Windows 盘符路径（如 F:\foo 或 C:/foo）直接归为本地路径
  if (/^[A-Za-z]:[\\/]/.test(source)) return undefined

  const ghMatch = GITHUB_SHORTHAND_RE.exec(source)
  if (ghMatch) {
    const subdir = sanitizeSubdir(ghMatch[2])
    return { source, url: `https://github.com/${ghMatch[1]}.git`, ...(subdir ? { subdir } : {}) }
  }

  if (/^git@/i.test(source)) {
    if (!SCP_GIT_RE.test(source)) throw new Error(`Git SSH 地址格式不合法：${source}`)
    const hashIdx = source.indexOf('#')
    const url = hashIdx === -1 ? source : source.slice(0, hashIdx)
    const subdir = hashIdx === -1 ? undefined : sanitizeSubdir(source.slice(hashIdx + 1))
    if (url.startsWith('-')) throw new Error('Git 地址不能以连字符开头')
    return { source, url, ...(subdir ? { subdir } : {}) }
  }

  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(source)) {
    let parsed: URL
    try {
      parsed = new URL(source)
    } catch {
      throw new Error(`Git 仓库地址格式不合法：${source}`)
    }
    if (!['https:', 'http:', 'ssh:'].includes(parsed.protocol)) {
      throw new Error(`插件远程安装只支持 https://、http:// 或 ssh:// 协议（收到 ${parsed.protocol}）`)
    }
    const rawHash = parsed.hash.startsWith('#') ? decodeURIComponent(parsed.hash.slice(1)) : undefined
    const subdir = sanitizeSubdir(rawHash)
    parsed.hash = ''
    const url = parsed.toString()
    if (url.startsWith('-')) throw new Error('Git 地址不能以连字符开头')
    return { source, url, ...(subdir ? { subdir } : {}) }
  }

  return undefined
}

async function assertNoSymlinks(dir: string): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    const full = join(dir, entry.name)
    const st = await lstat(full)
    if (st.isSymbolicLink()) {
      throw new Error(`安全拦截：插件目录不允许包含符号链接（${entry.name}）`)
    }
    if (st.isDirectory()) {
      await assertNoSymlinks(full)
    }
  }
}

export type CloneDeps = {
  spawn?: typeof nodeSpawn
  timeoutMs?: number
}

function execGitClone(url: string, targetDir: string, emptyHooksDir: string, deps: CloneDeps): Promise<void> {
  const timeoutMs = deps.timeoutMs ?? 60_000
  return new Promise((resolvePromise, rejectPromise) => {
    const stderr: Buffer[] = []
    let settled = false
    const finish = (err?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (err) rejectPromise(err)
      else resolvePromise()
    }
    const args = [
      'clone',
      '--depth',
      '1',
      '--single-branch',
      '-c',
      'protocol.file.allow=never',
      '-c',
      'core.symlinks=false',
      '-c',
      `core.hooksPath=${emptyHooksDir}`,
      '--',
      url,
      targetDir,
    ]
    const child = (deps.spawn ?? nodeSpawn)('git', args, {
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe'],
    })
    child.stderr?.on('data', (chunk: Buffer | string) => stderr.push(Buffer.from(chunk)))
    child.on('error', (e) => finish(new Error(`无法调用 git 克隆插件：${e.message}`)))
    child.on('close', (code) => {
      if (code === 0) return finish()
      const detail = Buffer.concat(stderr).toString('utf8').trim().slice(-400)
      finish(new Error(`克隆插件仓库失败（退出码 ${code}）${detail ? `：${detail}` : ''}`))
    })
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        /* ignore */
      }
      finish(new Error(`克隆插件仓库超时（>${Math.floor(timeoutMs / 1000)} 秒）`))
    }, timeoutMs)
  })
}

export async function clonePluginRepo(
  spec: GitPluginSpec,
  deps: CloneDeps = {},
): Promise<{ pluginDir: string; cleanup: () => Promise<void> }> {
  const scratch = await mkdtemp(join(tmpdir(), 'rt-plugin-git-'))
  const cleanup = async () => {
    try {
      await rm(scratch, { recursive: true, force: true })
    } catch {
      // 临时克隆目录若被系统杀毒进程瞬时占用，保留给 OS tmpdir 回收
    }
  }
  try {
    const emptyHooks = join(scratch, 'empty-hooks')
    const repoDir = join(scratch, 'repo')
    await mkdir(emptyHooks, { recursive: true })
    await execGitClone(spec.url, repoDir, emptyHooks, deps)
    await rm(join(repoDir, '.git'), { recursive: true, force: true })

    const pluginDir = spec.subdir ? resolve(repoDir, spec.subdir) : repoDir
    const rel = relative(repoDir, pluginDir)
    if (rel.startsWith(`..${sep}`) || rel === '..' || isAbsolute(rel)) {
      throw new Error('插件仓库子目录越出仓库根目录')
    }
    let st
    try {
      st = await lstat(pluginDir)
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err
    }
    if (!st || !st.isDirectory()) {
      throw new Error(spec.subdir ? `仓库中不存在子目录：${spec.subdir}` : '克隆结果不是有效目录')
    }
    await assertNoSymlinks(pluginDir)
    return { pluginDir, cleanup }
  } catch (e) {
    await cleanup()
    throw e
  }
}
