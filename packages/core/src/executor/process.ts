// 跑一次 agent 子进程（设计文档 7.5）：不经 shell 启动，提示词写 stdin，stdout 按行交给适配器解析，
// stderr 原样记日志；一段时间没有任何输出视为卡死；用户取消或超时都杀整棵进程树。
import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { Command, ExecutorAdapter, ParseState } from './adapter.js'
import type { RunEventDraft } from './types.js'

export type RunProcessArgs = {
  command: Command
  cwd: string
  adapter: ExecutorAdapter
  /** 这么久没有任何 stdout/stderr 就判卡死，杀掉 */
  idleTimeoutMs: number
  onEvent: (event: RunEventDraft) => void | Promise<void>
  onStderr?: (line: string) => void
  /** 用户取消 */
  signal?: AbortSignal
  spawn?: typeof nodeSpawn
  killTree?: (child: ChildProcess) => Promise<void>
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
}

export type RunProcessResult = {
  exitCode: number | null
  timedOut: boolean
  cancelled: boolean
  durationMs: number
  /** 起不来（ENOENT 等）时的原因 */
  spawnError?: string
  state: ParseState
  eventCount: number
}

/** 嵌套在 Claude Code 里运行时这两个变量会让 claude 拒绝启动；对别的 CLI 无害，一律剔除 */
export function scrubEnv(env: NodeJS.ProcessEnv, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(env)) {
    if (k === 'CLAUDECODE' || k === 'CLAUDE_CODE_ENTRYPOINT') continue
    out[k] = v
  }
  return { ...out, ...extra }
}

/** 杀整棵进程树：Windows 用 taskkill /T /F；其他平台杀进程组（需要 detached 启动） */
export async function defaultKillTree(child: ChildProcess, platform: NodeJS.Platform = process.platform, spawn = nodeSpawn): Promise<void> {
  if (child.pid === undefined) return
  if (platform === 'win32') {
    await new Promise<void>((resolve) => {
      const k = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
      k.on('close', () => resolve())
      k.on('error', () => resolve())
    })
  } else {
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {
      try {
        child.kill('SIGKILL')
      } catch {
        /* 已退出 */
      }
    }
  }
}

/** 把数据流切成完整的行；最后不带换行的残段留到下一次 */
export class LineSplitter {
  private rest = ''
  push(chunk: string): string[] {
    const text = this.rest + chunk
    const parts = text.split(/\r?\n/)
    this.rest = parts.pop() ?? ''
    return parts
  }
  flush(): string[] {
    const r = this.rest
    this.rest = ''
    return r ? [r] : []
  }
}

export async function runAgentProcess(args: RunProcessArgs): Promise<RunProcessResult> {
  // 声明式执行者要求的文件（提示词等）先落盘，再起进程
  try {
    for (const [file, content] of Object.entries(args.command.files ?? {})) {
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, content, 'utf8')
    }
    return await spawnAgentProcess(args)
  } finally {
    for (const file of args.command.cleanupFiles ?? []) {
      try {
        await rm(file, { force: true })
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
          args.onStderr?.(`[cleanup] 删除临时文件失败（${file}）：${(err as Error).message}`)
        }
      }
    }
  }
}

function spawnAgentProcess(args: RunProcessArgs): Promise<RunProcessResult> {
  const spawn = args.spawn ?? nodeSpawn
  const platform = args.platform ?? process.platform
  const killTree = args.killTree ?? ((c) => defaultKillTree(c, platform))
  const started = Date.now()
  const state: ParseState = {}
  let eventCount = 0

  return new Promise<RunProcessResult>((resolve) => {
    let settled = false
    let timedOut = false
    let cancelled = false
    let idleTimer: NodeJS.Timeout | undefined
    // 事件处理串行化：onEvent 可能是异步落盘，保证顺序
    let chain: Promise<void> = Promise.resolve()

    const finish = (exitCode: number | null, spawnError?: string) => {
      if (settled) return
      settled = true
      if (idleTimer) clearTimeout(idleTimer)
      args.signal?.removeEventListener('abort', onAbort)
      void chain.then(() => resolve({ exitCode, timedOut, cancelled, durationMs: Date.now() - started, spawnError, state, eventCount }))
    }

    let child: ChildProcess
    try {
      child = spawn(args.command.bin, args.command.args, {
        cwd: args.cwd,
        env: scrubEnv(args.env ?? process.env, args.command.env),
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        detached: platform !== 'win32',
      })
    } catch (e) {
      finish(null, (e as Error).message)
      return
    }

    const armIdle = () => {
      if (idleTimer) clearTimeout(idleTimer)
      idleTimer = setTimeout(() => {
        timedOut = true
        void killTree(child).finally(() => finish(null))
      }, args.idleTimeoutMs)
    }
    const onAbort = () => {
      cancelled = true
      void killTree(child).finally(() => finish(null))
    }
    if (args.signal?.aborted) {
      onAbort()
      return
    }
    args.signal?.addEventListener('abort', onAbort, { once: true })
    armIdle()

    const emit = (drafts: RunEventDraft[]) => {
      for (const d of drafts) {
        eventCount++
        chain = chain
          .then(() => args.onEvent(d))
          .catch((err: unknown) => {
            args.onStderr?.(`[event] 写入运行事件失败：${(err as Error).message}`)
          })
      }
    }

    const out = new LineSplitter()
    const err = new LineSplitter()
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      armIdle()
      for (const line of out.push(chunk)) emit(args.adapter.parseLine(line, state))
    })
    child.stderr?.on('data', (chunk: string) => {
      armIdle()
      for (const line of err.push(chunk)) args.onStderr?.(line)
    })
    child.on('error', (e) => finish(null, e.message))
    child.on('close', (code) => {
      for (const line of out.flush()) emit(args.adapter.parseLine(line, state))
      for (const line of err.flush()) args.onStderr?.(line)
      finish(code)
    })

    if (child.stdin) {
      child.stdin.on('error', () => {
        /* 子进程可能没读完就退出 */
      })
      if (args.command.stdin !== undefined) child.stdin.end(args.command.stdin, 'utf8')
      else child.stdin.end()
    }
  })
}
