// 改造自 Korkyzer/multica-mcp（MIT）src/lib/multica-cli.ts。原始许可见 THIRD_PARTY_NOTICES.md。
// 与上游的差异：
// - createMulticaRunner(bin) 可指定二进制路径（配置 multica.bin），RunOpts 增加 cwd / stdin / timeoutMs
// - 默认 60s 超时；超时用 SIGKILL 结束子进程，并保证 Promise 只结算一次
// - stdout / stderr 用 setEncoding('utf8') 按字符串累积，多字节字符跨 chunk 不会乱码
// - child.stdin 挂空的 error 监听，子进程提前退出时 EPIPE 不会打崩主进程
// - close 时 code 为 null（被信号杀掉）按失败处理，错误信息里说明是哪个信号
// - 命令失败的信息带退出码；什么都没打印时写"（无输出）"，不让冒号后面空着
// - diagnose 同时扫描 stderr 和 stdout；只有命中 multica 自己的未登录整句才归为 auth（multica 0.6.0 把
//   会话过期提示写到 stdout、exit 3，见 docs/probe-results.md）。不匹配零散的 unauthorized 之类，
//   因为 issue 标题常常就是"登录/会话"相关的 bug，CLI 报错回显标题时会误判
// - json() 在退出 0 但没有输出、或输出字面 null 时抛 parse_error，绝不返回 null / undefined
// - Windows 友好的错误提示：ENOENT 附带 cwd；.cmd/.bat 垫片的 EINVAL 提示改配 multica.exe 完整路径
import { spawn } from 'node:child_process'

export type MulticaCliErrorCode = 'not_found' | 'auth' | 'cli_error' | 'parse_error' | 'timeout'

export class MulticaCliError extends Error {
  constructor(message: string, readonly code: MulticaCliErrorCode, readonly stderr?: string) {
    super(message)
    this.name = 'MulticaCliError'
  }
}

export type RunOpts = { cwd?: string; stdin?: string; timeoutMs?: number }

export type MulticaRunner = {
  json<T>(args: string[], opts?: RunOpts): Promise<T>
  raw(args: string[], opts?: RunOpts): Promise<string>
}

type ExecResult = { stdout: string; stderr: string; code: number | null; signal: NodeJS.Signals | null }

/** 只认 multica 自己的未登录措辞（整句或 "run multica login"），避免命中 issue 标题里的零散词 */
const AUTH_RE = /session has expired or you are not signed in|not authenticated|run [`']?multica login/i

export function withJsonOutput(args: string[]): string[] {
  return args.includes('--output') ? args : [...args, '--output', 'json']
}

/**
 * 非零退出时把 stdout / stderr 归类成 MulticaCliError。
 * code / signal 来自子进程 close 事件：被信号杀掉时 code 为 null、signal 有值。
 */
export function diagnose(stdout: string, stderr: string, code?: number | null, signal?: NodeJS.Signals | null): MulticaCliError {
  const err = [stderr.trim(), stdout.trim()].filter(Boolean).join('\n')
  if (AUTH_RE.test(err)) {
    return new MulticaCliError('multica 未登录或会话已过期，请先运行 multica login', 'auth', err)
  }
  const how = signal ? `被信号 ${signal} 终止` : typeof code === 'number' ? `exit ${code}` : ''
  return new MulticaCliError(`multica 命令失败${how ? `（${how}）` : ''}：${err || '（无输出）'}`, 'cli_error', err)
}

/** 解析 --output json 的 stdout；空输出、坏 JSON、字面 null 都抛 parse_error，绝不返回 null */
export function parseJsonOutput<T>(stdout: string): T {
  const trimmed = stdout.trim()
  if (trimmed === '') {
    throw new MulticaCliError('multica 没有输出 JSON（该子命令可能不支持 --output json）', 'parse_error')
  }
  let value: unknown
  try {
    value = JSON.parse(trimmed)
  } catch (e) {
    throw new MulticaCliError(`multica 输出不是 JSON：${(e as Error).message}`, 'parse_error', trimmed.slice(0, 500))
  }
  if (value === null) {
    throw new MulticaCliError('multica 输出的 JSON 是 null', 'parse_error', trimmed.slice(0, 500))
  }
  return value as T
}

/** spawn 失败（同步抛出或 error 事件）时的分类；未识别的错误原样返回 */
function spawnError(err: unknown, bin: string, opts: RunOpts): Error {
  const code = (err as NodeJS.ErrnoException)?.code
  if (code === 'ENOENT') {
    const cwdHint = opts.cwd ? `；也可能是工作目录不存在：${opts.cwd}` : ''
    return new MulticaCliError(
      `找不到 ${bin}，请确认 Multica CLI 在 PATH 上，或在配置里把 multica.bin 指到 multica.exe 的完整路径${cwdHint}`,
      'not_found',
    )
  }
  if (code === 'EINVAL') {
    return new MulticaCliError(
      `无法启动 ${bin}：它看起来是 .cmd/.bat 垫片，Node 不经 shell 拒绝执行。请把配置里的 multica.bin 改成 multica.exe 的完整路径`,
      'not_found',
    )
  }
  return err instanceof Error ? err : new Error(String(err))
}

function exec(bin: string, args: string[], opts: RunOpts): Promise<ExecResult> {
  const timeoutMs = opts.timeoutMs ?? 60_000
  return new Promise((resolve, reject) => {
    let settled = false
    let timer: NodeJS.Timeout | undefined
    const settle = (fn: () => void) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      fn()
    }

    let child: ReturnType<typeof spawn>
    try {
      child = spawn(bin, args, { cwd: opts.cwd, env: process.env, stdio: ['pipe', 'pipe', 'pipe'] })
    } catch (e) {
      // Node 在 Windows 上对 .cmd/.bat 直接同步抛 EINVAL，不走 error 事件
      settle(() => reject(spawnError(e, bin, opts)))
      return
    }

    let stdout = ''
    let stderr = ''
    timer = setTimeout(() => {
      settle(() => {
        child.kill('SIGKILL')
        reject(new MulticaCliError(`multica 超过 ${timeoutMs}ms 没有返回`, 'timeout'))
      })
    }, timeoutMs)

    child.stdout!.setEncoding('utf8')
    child.stderr!.setEncoding('utf8')
    child.stdout!.on('data', (s: string) => (stdout += s))
    child.stderr!.on('data', (s: string) => (stderr += s))
    child.on('error', (err) => settle(() => reject(spawnError(err, bin, opts))))
    child.on('close', (code, signal) => settle(() => resolve({ stdout, stderr, code, signal })))

    child.stdin!.on('error', () => {})
    child.stdin!.end(opts.stdin ?? '')
  })
}

export function createMulticaRunner(bin = 'multica'): MulticaRunner {
  return {
    async raw(args, opts = {}) {
      const r = await exec(bin, args, opts)
      if (r.code !== 0) throw diagnose(r.stdout, r.stderr, r.code, r.signal)
      return r.stdout
    },
    async json<T>(args: string[], opts: RunOpts = {}) {
      const r = await exec(bin, withJsonOutput(args), opts)
      if (r.code !== 0) throw diagnose(r.stdout, r.stderr, r.code, r.signal)
      return parseJsonOutput<T>(r.stdout)
    },
  }
}

/** 预检：CLI 存在且已登录 */
export async function ensureMultica(runner: MulticaRunner): Promise<void> {
  await runner.json(['workspace', 'list'])
}

/**
 * 给人看的错误说明：MulticaCliError 的泛化提示（如 auth）后面补上 CLI 的原始输出。
 * oneLine 时压成一行、原始输出只取前 200 字（放进摘要）；否则换行接完整输出（记进 issues.json）。
 */
export function describeCliError(e: unknown, opts: { oneLine?: boolean } = {}): string {
  if (!(e instanceof Error)) return String(e)
  const flat = (s: string) => (opts.oneLine ? s.replace(/\s+/g, ' ').trim() : s)
  const msg = flat(e.message)
  if (e instanceof MulticaCliError && e.stderr && !e.message.includes(e.stderr)) {
    return opts.oneLine ? `${msg}（${flat(e.stderr).slice(0, 200)}）` : `${msg}\n${e.stderr}`
  }
  return msg
}
