// 定时触发（v0.2 设计第 9 节）：只在应用运行时生效，错过不补跑。每 tick 比对"上次 tick 之后的下一次触发时刻"是否已到。
import { nextCronRun } from './cron.js'
import type { WorkflowRunner } from './runner.js'
import type { WorkflowStore } from './store.js'

export type WorkflowSchedulerDeps = {
  store: WorkflowStore
  runner: WorkflowRunner
  now?: () => Date
  tickMs?: number
  log?: (line: string) => void
}

export class WorkflowScheduler {
  private readonly now: () => Date
  private readonly log: (line: string) => void
  private timer: NodeJS.Timeout | undefined
  private lastTick: Date | undefined
  private ticking = false

  constructor(private readonly deps: WorkflowSchedulerDeps) {
    this.now = deps.now ?? (() => new Date())
    this.log = deps.log ?? (() => {})
  }

  start(): void {
    if (this.timer) return
    this.lastTick = this.now()
    this.timer = setInterval(() => void this.tick().catch((e: Error) => this.log(`定时器出错：${e.message}`)), this.deps.tickMs ?? 30_000)
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
  }

  /** 检查一次；返回本次启动的工作流 id */
  async tick(now = this.now()): Promise<string[]> {
    if (this.ticking) return []
    this.ticking = true
    const started: string[] = []
    try {
      const since = this.lastTick ?? now
      for (const wf of await this.deps.store.list()) {
        if (!wf.enabled || wf.trigger.kind !== 'schedule') continue
        let next: Date | undefined
        try {
          next = nextCronRun(wf.trigger.cron, since, wf.trigger.timezone)
        } catch (e) {
          this.log(`工作流「${wf.name}」的 cron 不合法：${(e as Error).message}`)
          continue
        }
        if (!next || next.getTime() > now.getTime()) continue
        if (await this.deps.runner.hasOpenRun(wf.id)) {
          this.log(`工作流「${wf.name}」到点了，但上一次运行还没结束，跳过`)
          continue
        }
        try {
          await this.deps.runner.start(wf.id, undefined, { trigger: 'auto' })
          started.push(wf.id)
          this.log(`定时启动工作流「${wf.name}」`)
        } catch (e) {
          this.log(`定时启动工作流「${wf.name}」失败：${(e as Error).message}`)
        }
      }
      this.lastTick = now
    } finally {
      this.ticking = false
    }
    return started
  }
}
