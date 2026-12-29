// 工作流与运行记录的存储（v0.2 设计第 9 节）：
//   companies/<id>/workflows/<workflowId>.json
//   companies/<id>/workflows/runs/<runId>.json
import { mkdir, readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { writeAtomic } from '../store.js'
import {
  WorkflowPresetSchema,
  WorkflowRunSchema,
  WorkflowSchema,
  WorkflowStepsSchema,
  WorkflowTriggerSchema,
  type Workflow,
  type WorkflowRun,
  type WorkflowTrigger,
} from './types.js'
import { generateWebhookToken } from './webhook.js'

export const WorkflowPatchSchema = z.object({
  name: z.string().min(1).optional(),
  description: z.string().optional(),
  trigger: WorkflowTriggerSchema.optional(),
  /** 整体替换（步骤里有缺省值，部分更新会被缺省值冲掉） */
  steps: WorkflowStepsSchema.optional(),
  enabled: z.boolean().optional(),
})

export class WorkflowError extends Error {
  constructor(
    readonly code: 'invalid_input' | 'not_found' | 'run_not_found' | 'conflict',
    message: string,
  ) {
    super(message)
    this.name = 'WorkflowError'
  }
}

function isEnoent(e: unknown): boolean {
  return (e as NodeJS.ErrnoException)?.code === 'ENOENT'
}

export class WorkflowStore {
  readonly dir: string
  private readonly now: () => Date
  private readonly newId: () => string
  private readonly newToken: () => string
  private readonly warn: (m: string) => void
  private readonly chains = new Map<string, Promise<unknown>>()

  constructor(
    companyDir: string,
    readonly companyId: string,
    opts: { now?: () => Date; newId?: () => string; newToken?: () => string; warn?: (m: string) => void } = {},
  ) {
    this.dir = join(companyDir, 'workflows')
    this.now = opts.now ?? (() => new Date())
    this.newId = opts.newId ?? (() => Math.random().toString(36).slice(2, 12))
    this.newToken = opts.newToken ?? generateWebhookToken
    this.warn = opts.warn ?? (() => {})
  }

  private async readJson<T>(file: string, schema: z.ZodType<T>, label: string): Promise<T | undefined> {
    try {
      const r = schema.safeParse(JSON.parse(await readFile(file, 'utf8')))
      if (r.success) return r.data
      this.warn(`${label} 不合法，已跳过：${z.prettifyError(r.error).split('\n')[0]}`)
      return undefined
    } catch (e) {
      if (isEnoent(e)) return undefined
      this.warn(`${label} 读取失败，已跳过：${(e as Error).message}`)
      return undefined
    }
  }

  // ---------- 工作流 ----------

  async list(): Promise<Workflow[]> {
    let names: string[]
    try {
      names = await readdir(this.dir)
    } catch (e) {
      if (isEnoent(e)) return []
      throw e
    }
    const out: Workflow[] = []
    for (const n of names.filter((x) => x.endsWith('.json')).sort()) {
      const w = await this.readJson(join(this.dir, n), WorkflowSchema, `工作流 ${n}`)
      if (w) out.push(w)
    }
    return out.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0))
  }

  async get(id: string): Promise<Workflow | undefined> {
    if (!/^[A-Za-z0-9_-]+$/.test(id)) return undefined
    return this.readJson(join(this.dir, `${id}.json`), WorkflowSchema, `工作流 ${id}`)
  }

  async mustGet(id: string): Promise<Workflow> {
    const w = await this.get(id)
    if (!w) throw new WorkflowError('not_found', '没有这个工作流')
    return w
  }

  private async save(w: Workflow): Promise<Workflow> {
    const parsed = WorkflowSchema.parse(w)
    await mkdir(this.dir, { recursive: true })
    await writeAtomic(join(this.dir, `${parsed.id}.json`), JSON.stringify(parsed, null, 2) + '\n')
    return parsed
  }

  private ensureWebhookToken(trigger: WorkflowTrigger, prev?: WorkflowTrigger): WorkflowTrigger {
    if (trigger.kind !== 'webhook') return trigger
    const token = trigger.token ?? (prev?.kind === 'webhook' ? prev.token : undefined) ?? this.newToken()
    return { ...trigger, token }
  }

  /** 从预置或表单创建；输入形状就是 WorkflowPreset */
  async create(input: unknown): Promise<Workflow> {
    const r = WorkflowPresetSchema.safeParse(input)
    if (!r.success) throw new WorkflowError('invalid_input', z.prettifyError(r.error))
    const stamp = this.now().toISOString()
    const trigger = this.ensureWebhookToken(r.data.trigger)
    return this.save({ ...r.data, trigger, id: this.newId(), companyId: this.companyId, createdAt: stamp, updatedAt: stamp })
  }

  async update(id: string, patch: unknown): Promise<Workflow> {
    const cur = await this.mustGet(id)
    const r = WorkflowPatchSchema.safeParse(patch)
    if (!r.success) throw new WorkflowError('invalid_input', z.prettifyError(r.error))
    const defined = Object.fromEntries(Object.entries(r.data).filter(([, v]) => v !== undefined))
    const trigger = r.data.trigger ? this.ensureWebhookToken(r.data.trigger, cur.trigger) : cur.trigger
    return this.save({
      ...cur,
      ...defined,
      trigger,
      id: cur.id,
      companyId: cur.companyId,
      createdAt: cur.createdAt,
      updatedAt: this.now().toISOString(),
    })
  }

  /** 轮换 Webhook 令牌；仅对 trigger.kind === 'webhook' 的工作流生效 */
  async rotateWebhookToken(id: string): Promise<Workflow> {
    const cur = await this.mustGet(id)
    if (cur.trigger.kind !== 'webhook') throw new WorkflowError('invalid_input', '该工作流未启用 Webhook 触发，无法轮换令牌')
    return this.save({ ...cur, trigger: { ...cur.trigger, token: this.newToken() }, updatedAt: this.now().toISOString() })
  }

  async remove(id: string): Promise<void> {
    await this.mustGet(id)
    await rm(join(this.dir, `${id}.json`), { force: true })
  }

  // ---------- 运行记录 ----------

  private runsDir(): string {
    return join(this.dir, 'runs')
  }

  async listRuns(workflowId?: string): Promise<WorkflowRun[]> {
    let names: string[]
    try {
      names = await readdir(this.runsDir())
    } catch (e) {
      if (isEnoent(e)) return []
      throw e
    }
    const out: WorkflowRun[] = []
    for (const n of names.filter((x) => x.endsWith('.json'))) {
      const run = await this.readJson(join(this.runsDir(), n), WorkflowRunSchema, `工作流运行 ${n}`)
      if (run && (!workflowId || run.workflowId === workflowId)) out.push(run)
    }
    return out.sort((a, b) => (a.startedAt < b.startedAt ? 1 : a.startedAt > b.startedAt ? -1 : 0))
  }

  async getRun(runId: string): Promise<WorkflowRun | undefined> {
    if (!/^[A-Za-z0-9_-]+$/.test(runId)) return undefined
    return this.readJson(join(this.runsDir(), `${runId}.json`), WorkflowRunSchema, `工作流运行 ${runId}`)
  }

  async mustGetRun(runId: string): Promise<WorkflowRun> {
    const r = await this.getRun(runId)
    if (!r) throw new WorkflowError('run_not_found', '没有这次运行')
    return r
  }

  /** 同一运行的写入串行化（运行器与接口可能并发改） */
  saveRun(run: WorkflowRun): Promise<WorkflowRun> {
    const key = run.id
    const prev = this.chains.get(key) ?? Promise.resolve()
    const next = prev.then(async () => {
      const parsed = WorkflowRunSchema.parse(run)
      await mkdir(this.runsDir(), { recursive: true })
      await writeAtomic(join(this.runsDir(), `${parsed.id}.json`), JSON.stringify(parsed, null, 2) + '\n')
      return parsed
    })
    this.chains.set(
      key,
      next.then(
        () => undefined,
        () => undefined,
      ),
    )
    return next
  }

  newRunId(): string {
    return this.newId()
  }
}
