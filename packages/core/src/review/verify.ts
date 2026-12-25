// 审阅阶段在任务隔离 worktree 内执行验证命令（单测 / 类型检查 / 构建）（v0.6 M2）：
//   - 经 scrubEnv 净化环境变量；
//   - 严格超时保护并通过进程树清理（Windows taskkill /T /F、POSIX 进程组 SIGKILL）杜绝孤儿进程；
//   - 滑动窗口截断输出，避免异常刷屏撑爆内存。
import { spawn as nodeSpawn } from 'node:child_process'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { defaultKillTree, scrubEnv } from '../executor/process.js'
import type { Task } from '../executor/types.js'
import { ReviewError } from './review.js'

export type TaskVerifyResult = {
  ok: boolean
  command: string
  exitCode: number | null
  durationMs: number
  timedOut: boolean
  truncated: boolean
  output: string
  ranAt: string
}

export type VerifyTaskOptions = {
  timeoutMs?: number
  maxOutputChars?: number
  env?: NodeJS.ProcessEnv
  now?: () => Date
  signal?: AbortSignal
}

const DEFAULT_TIMEOUT_MS = 120_000
const DEFAULT_MAX_OUTPUT_CHARS = 24_000

async function fileExists(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isFile()
  } catch {
    return false
  }
}

/**
 * 探测工作区常用的质检命令（按推荐优先级排列），供房间工作区设置与审阅台一键选用（v1.2）。
 */
export async function detectWorkspaceVerifyCommands(workspacePath: string): Promise<string[]> {
  const candidates: string[] = []
  const pkgPath = join(workspacePath, 'package.json')
  if (await fileExists(pkgPath)) {
    try {
      const pkg = JSON.parse(await readFile(pkgPath, 'utf8')) as { scripts?: Record<string, string> }
      const scripts = pkg.scripts ?? {}
      const pm = (await fileExists(join(workspacePath, 'pnpm-lock.yaml')))
        ? 'pnpm'
        : (await fileExists(join(workspacePath, 'yarn.lock')))
          ? 'yarn'
          : (await fileExists(join(workspacePath, 'bun.lockb'))) || (await fileExists(join(workspacePath, 'bun.lock')))
            ? 'bun'
            : 'npm'
      const run = (name: string) => (pm === 'npm' || pm === 'bun' ? `${pm} run ${name}` : `${pm} ${name}`)
      const testCmd = pm === 'yarn' ? 'yarn test' : `${pm} test`

      const hasValidTest = Boolean(scripts.test && !scripts.test.includes('no test specified'))
      const typeScriptKey = ['typecheck', 'check', 'type-check', 'lint'].find((k) => Boolean(scripts[k]))

      if (typeScriptKey && hasValidTest) {
        candidates.push(`${run(typeScriptKey)} && ${testCmd}`)
      }
      if (typeScriptKey) candidates.push(run(typeScriptKey))
      if (hasValidTest) candidates.push(testCmd)
      if (scripts.build) candidates.push(run('build'))
    } catch {
      /* package.json 解析失败忽略 */
    }
  }

  if (await fileExists(join(workspacePath, 'Cargo.toml'))) {
    candidates.push('cargo test', 'cargo check')
  }
  if (await fileExists(join(workspacePath, 'go.mod'))) {
    candidates.push('go test ./...')
  }
  if ((await fileExists(join(workspacePath, 'pyproject.toml'))) || (await fileExists(join(workspacePath, 'pytest.ini')))) {
    candidates.push('pytest')
  }

  return [...new Set(candidates)]
}

/**
 * 在指定工作目录内安全运行一条验证命令（支持超时与 AbortSignal 杀进程树）。
 * 既供审阅台手动运行（verifyTaskWorktree），也供 TaskQueue 编码完成后自动质检与自愈循环调用。
 */
export async function runVerifyInDir(
  cwd: string,
  rawCommand: string,
  opts: VerifyTaskOptions = {},
): Promise<TaskVerifyResult> {
  const dirStat = await stat(cwd).catch(() => null)
  if (!dirStat?.isDirectory()) {
    throw new ReviewError('worktree_missing', `隔离工作目录不存在或已被清理：${cwd}`)
  }

  const command = rawCommand.trim()
  if (!command) {
    throw new ReviewError('not_reviewable', '验证命令不能为空')
  }

  const timeoutMs = Math.max(1_000, Math.min(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS, 600_000))
  const maxOutputChars = opts.maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS
  const windowLimit = maxOutputChars * 2
  const started = Date.now()
  const ranAt = (opts.now ?? (() => new Date()))().toISOString()

  if (opts.signal?.aborted) {
    return {
      ok: false,
      command,
      exitCode: null,
      durationMs: 0,
      timedOut: false,
      truncated: false,
      output: '质检已被取消',
      ranAt,
    }
  }

  return new Promise<TaskVerifyResult>((resolve) => {
    let buffer = ''
    let totalSeen = 0
    let timedOut = false
    let aborted = false
    let settled = false

    const child = nodeSpawn(command, {
      cwd,
      shell: true,
      windowsHide: true,
      detached: process.platform !== 'win32',
      env: scrubEnv(opts.env ?? process.env, { CI: 'true' }),
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    const append = (chunk: Buffer | string) => {
      const str = typeof chunk === 'string' ? chunk : chunk.toString('utf8')
      totalSeen += str.length
      buffer += str
      if (buffer.length > windowLimit) {
        buffer = buffer.slice(buffer.length - maxOutputChars)
      }
    }

    child.stdout?.on('data', append)
    child.stderr?.on('data', append)

    const onAbort = () => {
      aborted = true
      void defaultKillTree(child)
    }
    opts.signal?.addEventListener('abort', onAbort, { once: true })

    const timer = setTimeout(() => {
      timedOut = true
      void defaultKillTree(child)
    }, timeoutMs)

    const finish = (exitCode: number | null, errText?: string) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      opts.signal?.removeEventListener('abort', onAbort)
      if (errText) append(`\n${errText}`)
      const cps = [...buffer]
      const truncated = totalSeen > maxOutputChars || cps.length > maxOutputChars
      const output = (truncated ? cps.slice(cps.length - maxOutputChars).join('') : buffer).trim()
      resolve({
        ok: !aborted && !timedOut && exitCode === 0,
        command,
        exitCode,
        durationMs: Math.max(0, Date.now() - started),
        timedOut,
        truncated,
        output,
        ranAt,
      })
    }

    child.on('error', (err) => finish(null, err.message))
    child.on('close', (code) => finish(code))
  })
}

export async function verifyTaskWorktree(
  task: Task,
  rawCommand: string,
  opts: VerifyTaskOptions = {},
): Promise<TaskVerifyResult> {
  if (task.status !== 'needs_review' && task.status !== 'failed') {
    throw new ReviewError('not_reviewable', `任务当前状态为 ${task.status}，只有待审阅或失败的任务能运行验证`)
  }
  if (task.inPlace || !task.worktreePath) {
    throw new ReviewError('in_place', '原地执行的任务没有独立隔离分支，无法在审阅台运行隔离验证')
  }
  return runVerifyInDir(task.worktreePath, rawCommand, opts)
}

export function buildVerifyFixInstruction(
  result: Pick<TaskVerifyResult, 'command' | 'exitCode' | 'timedOut' | 'output'>,
): string {
  const statusDesc = result.timedOut
    ? '执行超时'
    : `退出码 ${result.exitCode ?? '未知'}`
  const tail = [...result.output].slice(-6000).join('').trim()
  const lines = [
    `在隔离分支运行验证命令 \`${result.command}\` 未通过（${statusDesc}），请根据以下报错修复代码并确保该验证命令通过：`,
  ]
  if (tail) {
    lines.push('', '```text', tail, '```')
  }
  return lines.join('\n')
}
