import { spawn as nodeSpawn } from 'node:child_process'
import { access, readFile as nodeReadFile } from 'node:fs/promises'
import { posix, win32 } from 'node:path'
import { homedir } from 'node:os'
import { BUILTIN_EXECUTOR_IDS, type ExecutorCliId } from './adapter.js'

export type ExecutorId = ExecutorCliId

export const EXECUTOR_BIN_NAMES: Record<ExecutorId, string> = {
  claude: 'claude',
  codex: 'codex',
  opencode: 'opencode',
  gemini: 'gemini',
  qwen: 'qwen',
  cursor: 'cursor-agent',
  copilot: 'copilot',
  aider: 'aider',
}

export type ExecutorInfo = {
  id: ExecutorId
  found: boolean
  /** PATH 上找到的文件，或 overridePath 本身。 */
  path?: string
  /** 普通可执行文件直接启动；npm 的 JS 垫片通过 node 启动。 */
  entry?: { bin: string; args: string[] }
  /** 三段版本号；无法解析时将原文放入 error。 */
  version?: string
  /** 仅在 probeLogin 为 true 且找到路径时提供。 */
  loggedIn?: boolean
  /** local 仅表示找到本地认证线索，不能证明凭据仍有效。 */
  loginProbe?: 'local'
  /** 失败原因原文，最多 300 字。 */
  error?: string
}

export type DetectDeps = {
  spawn?: typeof nodeSpawn
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  /** 用户设置的路径，优先于 PATH 查找。 */
  overridePath?: Partial<Record<ExecutorId, string>>
  /** 默认关闭；原三家实际调用模型，Gemini/Qwen 只检查本地认证线索。 */
  probeLogin?: boolean
  /** 查找与 --version 子进程的超时，默认 8000 毫秒。 */
  timeoutMs?: number
  /** 登录探测（真调一次模型）的超时；不给时：显式给了 timeoutMs 就沿用它，否则 45000 毫秒（真机一次要 15–25 秒） */
  loginTimeoutMs?: number
  readFile?: (path: string, encoding: 'utf8') => Promise<string>
  /** 文件是否存在（PATH 查找用）；测试注入 */
  fileExists?: (path: string) => Promise<boolean>
}

/**
 * 在进程内按 PATH（Windows 再按 PATHEXT）找可执行文件，返回第一个存在的完整路径。
 * 不用 where.exe / which：它们的 stdout 是控制台代码页（中文 Windows 是 GBK），
 * 按 UTF-8 解码后含中文的用户目录会变成乱码，拿去 spawn 直接 ENOENT（2026-09-30 本机实测）。
 */
export async function locateOnPath(name: string, deps: DetectDeps = {}): Promise<string | undefined> {
  const windows = (deps.platform ?? process.platform) === 'win32'
  const env = deps.env ?? process.env
  const exists = deps.fileExists ?? defaultFileExists
  const pathValue = windows ? (env.PATH ?? env.Path ?? env.path ?? '') : (env.PATH ?? '')
  const dirs = pathValue.split(windows ? ';' : ':').filter(Boolean)
  const exts = windows ? (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : ['']
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = windows ? win32.join(dir, name + ext) : posix.join(dir, name)
      if (await exists(candidate)) return candidate
    }
  }
  return undefined
}

async function defaultFileExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

const loginArgs = {
  claude: ['-p', '回复ok', '--output-format', 'text', '--max-turns', '1'],
  codex: ['exec', '回复ok', '-s', 'read-only', '--skip-git-repo-check', '--ephemeral'],
  opencode: ['run', '回复ok', '--format', 'json'],
}

type LocalProbeId = 'gemini' | 'qwen' | 'cursor' | 'copilot' | 'aider'

function isLocalProbeId(id: ExecutorId): id is LocalProbeId {
  return id === 'gemini' || id === 'qwen' || id === 'cursor' || id === 'copilot' || id === 'aider'
}

/** 新增五家离线检查，不启动模型请求；不复刻 CLI 的全部 provider/设置合并逻辑。 */
async function hasLocalCredentials(id: LocalProbeId, deps: DetectDeps): Promise<boolean> {
  const env = deps.env ?? process.env
  const envKeys: Record<LocalProbeId, readonly string[]> = {
    gemini: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
    qwen: ['OPENAI_API_KEY'],
    cursor: ['CURSOR_API_KEY'],
    copilot: ['COPILOT_GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN'],
    aider: ['DEEPSEEK_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'DASHSCOPE_API_KEY', 'GEMINI_API_KEY'],
  }
  if (envKeys[id].some((key) => !!env[key]?.trim())) return true
  const windows = (deps.platform ?? process.platform) === 'win32'
  const paths = windows ? win32 : posix
  const home = (windows ? env.USERPROFILE : env.HOME) || homedir()
  const readText = deps.readFile ?? nodeReadFile

  if (id === 'cursor') {
    for (const rel of [
      ['.cursor', 'cli-config.json'],
      ['.cursor', 'auth.json'],
    ] as const) {
      try {
        const raw: unknown = JSON.parse(await readText(paths.join(home, ...rel), 'utf8'))
        if (raw && typeof raw === 'object') {
          const obj = raw as Record<string, unknown>
          if (['accessToken', 'apiKey', 'authToken', 'token'].some((k) => typeof obj[k] === 'string' && !!(obj[k] as string).trim()))
            return true
          if (obj.auth && typeof obj.auth === 'object' && Object.keys(obj.auth as object).length > 0) return true
        }
      } catch {
        /* 继续检查下一个候选文件 */
      }
    }
    return false
  }

  if (id === 'copilot') {
    try {
      const raw: unknown = JSON.parse(await readText(paths.join(home, '.copilot', 'config.json'), 'utf8'))
      if (raw && typeof raw === 'object') {
        const obj = raw as Record<string, unknown>
        if (typeof obj.oauth_token === 'string' && !!obj.oauth_token.trim()) return true
        if (Array.isArray(obj.logged_in_users) && obj.logged_in_users.length > 0) return true
      }
    } catch {
      /* 无配置 */
    }
    return false
  }

  if (id === 'aider') {
    try {
      const text = await readText(paths.join(home, '.aider.conf.yml'), 'utf8')
      return /(?:^|\n)\s*(?:api-key|openai-api-key|anthropic-api-key|deepseek-api-key)\s*:\s*\S+/i.test(text)
    } catch {
      return false
    }
  }

  const directory =
    id === 'gemini'
      ? paths.join(env.GEMINI_CLI_HOME || home, '.gemini')
      : env.QWEN_HOME
        ? paths.resolve(env.QWEN_HOME.replace(/^~(?=[/\\]|$)/, home))
        : paths.join(home, '.qwen')
  try {
    const credentials: unknown = JSON.parse(await readText(paths.join(directory, 'oauth_creds.json'), 'utf8'))
    if (!credentials || typeof credentials !== 'object') return false
    const value = credentials as Record<string, unknown>
    if (typeof value.refresh_token === 'string' && value.refresh_token.trim()) return true
    return (
      typeof value.access_token === 'string' &&
      !!value.access_token.trim() &&
      typeof value.expiry_date === 'number' &&
      value.expiry_date > Date.now()
    )
  } catch {
    return false
  }
}

/** 只解析 npm 垫片中交给 node 的脚本参数，不执行批处理内容。 */
export function parseCmdShim(cmdText: string, cmdPath: string): string | null {
  const match = cmdText.match(
    /(?:^|[&|])\s*(?:"(?:%_prog%|(?:%(?:dp0%|~dp0)[\\/]?)?node(?:\.exe)?)"|node(?:\.exe)?)\s+"(%(?:dp0%|~dp0)[^"\r\n]+)"\s+%\*/im,
  )
  if (!match) return null
  const script = match[1].replace(/^%(?:dp0%|~dp0)[\\/]?/i, '')
  if (/\.(?:exe|cmd|bat)$/i.test(script)) return null
  return win32.resolve(win32.dirname(cmdPath), script)
}

type RunResult = { stdout: string; stderr: string; code: number | null; error?: string }

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function recordError(info: ExecutorInfo, error: string): void {
  info.error = [info.error, error].filter(Boolean).join('\n').slice(-300)
}

function run(bin: string, args: string[], label: string, deps: DetectDeps): Promise<RunResult> {
  return new Promise((resolve) => {
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    let settled = false
    let timer: NodeJS.Timeout | undefined
    const finish = (code: number | null, error?: string) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8'), code, error })
    }

    try {
      const child = (deps.spawn ?? nodeSpawn)(bin, args, {
        env: deps.env ?? process.env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      child.stdout?.on('data', (chunk: Buffer | string) => stdout.push(Buffer.from(chunk)))
      child.stderr?.on('data', (chunk: Buffer | string) => stderr.push(Buffer.from(chunk)))
      child.on('error', (error) => finish(null, message(error)))
      child.on('close', (code) => finish(code))
      const timeoutMs = deps.timeoutMs ?? 8000
      timer = setTimeout(() => {
        // 先结算，避免 kill 触发的 close 覆盖超时原因，也不依赖 close 到达。
        finish(null, `${label} 超时（${timeoutMs}ms）`)
        try {
          child.kill()
        } catch {
          // 保留已经记录的超时原因。
        }
      }, timeoutMs)
    } catch (error) {
      finish(null, message(error))
    }
  })
}

/** 找到的路径 → 可执行入口：Windows 上 npm 的 .cmd 垫片解析成 node + 脚本，或直接指向 EXE */
export async function entryForPath(path: string, deps: DetectDeps = {}): Promise<{ bin: string; args: string[] }> {
  const windows = (deps.platform ?? process.platform) === 'win32'
  let cmdPath: string | undefined
  let cmdText: string | undefined
  const readFile = deps.readFile ?? nodeReadFile
  if (windows && /\.cmd$/i.test(path)) {
    cmdPath = path
    cmdText = await readFile(cmdPath, 'utf8')
  } else if (windows && !win32.extname(path)) {
    try {
      cmdText = await readFile(`${path}.cmd`, 'utf8')
      cmdPath = `${path}.cmd`
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error
    }
  }
  if (cmdPath !== undefined && cmdText !== undefined) {
    const script = parseCmdShim(cmdText, cmdPath)
    // 当前 OpenCode 的 npm 垫片直接调用 EXE，不能交给 node 执行。
    const executable = cmdText.match(/^\s*"%(?:dp0%|~dp0)[\\/]?([^"\r\n]+\.exe)"\s+%\*\s*$/im)?.[1]
    if (script) return { bin: 'node', args: [script] }
    if (executable) return { bin: win32.resolve(win32.dirname(cmdPath), executable), args: [] }
    throw new Error(`无法解析 ${cmdPath} 的 npm .cmd 垫片`)
  }
  return { bin: path, args: [] }
}

export type CommandInfo = { found: boolean; path?: string; entry?: { bin: string; args: string[] }; error?: string }

/** 插件声明的执行者：命令名在 PATH 上找，或绝对路径直接用；不探测版本与登录 */
export async function detectCommand(command: string, deps: DetectDeps = {}): Promise<CommandInfo> {
  try {
    const isPath = /[\\/]/.test(command)
    const path = isPath ? command : await locateOnPath(command, deps)
    if (!path) return { found: false, error: `PATH 上没有 ${command}` }
    if (isPath) {
      const exists = deps.fileExists
        ? await deps.fileExists(path)
        : await access(path).then(
            () => true,
            () => false,
          )
      if (!exists) return { found: false, error: `文件不存在：${path}` }
    }
    return { found: true, path, entry: await entryForPath(path, deps) }
  } catch (error) {
    return { found: false, error: message(error) }
  }
}

export async function detectExecutor(id: ExecutorId, deps: DetectDeps = {}): Promise<ExecutorInfo> {
  const info: ExecutorInfo = { id, found: false }
  const binName = EXECUTOR_BIN_NAMES[id]
  try {
    let path = deps.overridePath?.[id]
    if (path === undefined) path = (await locateOnPath(binName, deps)) ?? ''
    if (!path) {
      recordError(info, `PATH 上没有 ${binName}`)
      return info
    }
    info.found = true
    info.path = path
    if (deps.probeLogin) info.loggedIn = false

    info.entry = await entryForPath(path, deps)

    const version = await run(info.entry.bin, [...info.entry.args, '--version'], `${binName} --version`, deps)
    const output = [version.stdout, version.stderr].filter(Boolean).join('\n')
    info.version = output.match(/\d+\.\d+\.\d+/)?.[0]
    if (version.error || version.code !== 0 || !info.version) {
      recordError(info, version.error || output || `${binName} --version 未返回版本号（退出码 ${version.code}）`)
    }
    if (deps.probeLogin) {
      if (isLocalProbeId(id)) {
        info.loginProbe = 'local'
        info.loggedIn = await hasLocalCredentials(id, deps)
        return info
      }
      const loginTimeoutMs = deps.loginTimeoutMs ?? deps.timeoutMs ?? 45_000
      const login = await run(info.entry.bin, [...info.entry.args, ...loginArgs[id]], `${binName} 登录探测`, {
        ...deps,
        timeoutMs: loginTimeoutMs,
      })
      info.loggedIn = !login.error && login.code === 0
      if (!info.loggedIn) {
        recordError(info, login.error || login.stderr || login.stdout || `${id} 登录探测失败（退出码 ${login.code}）`)
      }
    }
  } catch (error) {
    recordError(info, message(error))
  }
  return info
}

export async function detectExecutors(deps: DetectDeps = {}): Promise<ExecutorInfo[]> {
  return Promise.all(BUILTIN_EXECUTOR_IDS.map((id) => detectExecutor(id, deps)))
}
