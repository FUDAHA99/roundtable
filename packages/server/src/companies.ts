// 多公司运行时（v0.2 设计第 4 节）：每家公司一套 DataDir / TaskStore / TaskQueue / RoomEngine / SessionOrchestrator。
// CompanyRuntimes 负责按需装配、改名、删除（挪进 trash）与集中关闭；每家公司的事件出口统一补 companyId，
// 客户端据此过滤，避免两家公司同时开会时串台。
import type { BridgeService } from '@roundtable/core/bridge/service'
import type { RoomEngine } from '@roundtable/core/engine/room-engine'
import type { McpStore } from '@roundtable/core/executor/mcp'
import type { TaskQueue } from '@roundtable/core/executor/queue'
import type { WorkflowRunner } from '@roundtable/core/workflow/runner'
import type { WorkflowScheduler } from '@roundtable/core/workflow/scheduler'
import type { WorkflowStore } from '@roundtable/core/workflow/store'
import type { KnowledgeService } from '@roundtable/core/knowledge/service'
import type { PersonaMemoryService } from '@roundtable/core/memory/persona-notes'
import { CompanySchema, type Company, type CompanyStore } from '@roundtable/core/store/company-store'
import type { DataDir } from '@roundtable/core/store/data-dir'
import type { TaskStore } from '@roundtable/core/store/task-store'
import type { CompanySecrets } from './company-secrets.js'
import type { SessionOrchestrator } from './sessions.js'
import type { Broadcaster, ServerEvent } from './ws.js'

export type CompanyRuntime = {
  company: Company
  data: DataDir
  tasks: TaskStore
  queue: TaskQueue
  engine: RoomEngine
  orchestrator: SessionOrchestrator
  knowledge: KnowledgeService
  memory: PersonaMemoryService
  secrets: CompanySecrets
  mcp: McpStore
  workflows: WorkflowStore
  workflowRunner: WorkflowRunner
  scheduler: WorkflowScheduler
  /** 群聊桥（v0.3）：飞书 / 企业微信群 ↔ 房间 */
  bridge: BridgeService
  /** 广播事件，自动补 companyId */
  emit: (e: ServerEvent) => void
  /** 停讨论、杀任务进程、解绑事件监听 */
  shutdown: () => Promise<void>
}

/** 由 index.ts 提供：拿到公司与它的数据目录，装配出整套运行时 */
export type RuntimeFactory = (company: Company, dataDir: string) => Promise<CompanyRuntime>

export type CompanyErrorCode = 'company_not_found' | 'confirm_mismatch' | 'last_company' | 'invalid_name'

export class CompanyError extends Error {
  constructor(
    readonly code: CompanyErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'CompanyError'
  }
}

/** 把广播器包成只会给某公司的事件打标 */
export function scopedEmit(broadcaster: Pick<Broadcaster, 'emit'>, companyId: string): (e: ServerEvent) => void {
  return (e) => broadcaster.emit({ ...e, companyId })
}

export type CompanyRuntimesDeps = {
  store: CompanyStore
  build: RuntimeFactory
  log?: (line: string) => void
}

export class CompanyRuntimes {
  private readonly runtimes = new Map<string, CompanyRuntime>()
  private readonly log: (line: string) => void

  constructor(private readonly deps: CompanyRuntimesDeps) {
    this.log = deps.log ?? (() => {})
  }

  /** 启动时把已有的公司全部装配起来（含恢复上次未结束的讨论与任务） */
  async init(): Promise<Company[]> {
    const companies = await this.deps.store.list()
    for (const c of companies) {
      if (this.runtimes.has(c.id)) continue
      this.runtimes.set(c.id, await this.deps.build(c, this.deps.store.dirOf(c.id)))
    }
    return companies
  }

  list(): Company[] {
    return [...this.runtimes.values()]
      .map((r) => r.company)
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id.localeCompare(b.id)))
  }

  all(): CompanyRuntime[] {
    return [...this.runtimes.values()]
  }

  get(id: string): CompanyRuntime | undefined {
    return this.runtimes.get(id)
  }

  must(id: string): CompanyRuntime {
    const rt = this.runtimes.get(id)
    if (!rt) throw new CompanyError('company_not_found', '没有这家公司')
    return rt
  }

  get size(): number {
    return this.runtimes.size
  }

  async create(name: string): Promise<CompanyRuntime> {
    const parsed = CompanySchema.shape.name.safeParse(name)
    if (!parsed.success) throw new CompanyError('invalid_name', parsed.error.issues[0]?.message ?? '公司名称不合法')
    const company = await this.deps.store.create(parsed.data)
    const rt = await this.deps.build(company, this.deps.store.dirOf(company.id))
    this.runtimes.set(company.id, rt)
    this.log(`已新建公司「${company.name}」（${company.id}）`)
    return rt
  }

  async rename(id: string, name: string): Promise<Company> {
    const rt = this.must(id)
    const parsed = CompanySchema.shape.name.safeParse(name)
    if (!parsed.success) throw new CompanyError('invalid_name', parsed.error.issues[0]?.message ?? '公司名称不合法')
    rt.company = await this.deps.store.rename(id, parsed.data)
    return rt.company
  }

  /** 删除要输入公司名确认；最后一家不能删；目录挪进 trash */
  async remove(id: string, confirmName: string): Promise<void> {
    const rt = this.must(id)
    if (confirmName.trim() !== rt.company.name) throw new CompanyError('confirm_mismatch', '输入的名称与公司名称不一致')
    if (this.runtimes.size <= 1) throw new CompanyError('last_company', '至少保留一家公司')
    await rt.shutdown()
    this.runtimes.delete(id)
    const target = await this.deps.store.remove(id)
    this.log(`已删除公司「${rt.company.name}」，数据挪到 ${target ?? '（目录已不存在）'}`)
  }

  async shutdown(): Promise<void> {
    for (const rt of this.runtimes.values()) {
      try {
        await rt.shutdown()
      } catch (e) {
        this.log(`关闭公司 ${rt.company.id} 的运行时出错：${(e as Error).message}`)
      }
    }
    this.runtimes.clear()
  }
}
