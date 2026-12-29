// 测试用：装一个带一家公司的完整应用（多公司运行时 + 路由），并提供把 v0.1 风格路径改写到
// /api/companies/<cid>/... 的 req/json 助手，让路由测试的主体不用逐条改路径。
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PRESET_PERSONAS, PRESET_TEMPLATES } from '@roundtable/core/engine/presets'
import { RoomEngine, type PromptBuilders } from '@roundtable/core/engine/room-engine'
import { McpStore } from '@roundtable/core/executor/mcp'
import { TaskQueue } from '@roundtable/core/executor/queue'
import { KnowledgeService } from '@roundtable/core/knowledge/service'
import type { LlmClient } from '@roundtable/core/llm'
import { PersonaMemoryService } from '@roundtable/core/memory/persona-notes'
import { CompanyStore } from '@roundtable/core/store/company-store'
import { PluginStore } from '@roundtable/core/plugins/index'
import { adaptersOf, createRegistries, registerBuiltinExecutors, type Registries } from '@roundtable/core/registry/index'
import { DataDir } from '@roundtable/core/store/data-dir'
import { TaskStore } from '@roundtable/core/store/task-store'
import { WorkflowRunner } from '@roundtable/core/workflow/runner'
import { WorkflowScheduler } from '@roundtable/core/workflow/scheduler'
import { WorkflowStore } from '@roundtable/core/workflow/store'
import { createApp, type AppMode } from '../../src/app.js'
import { LocalTokenGate, LoginThrottle, SessionStore } from '../../src/auth.js'
import { CompanyRuntimes, scopedEmit, type CompanyRuntime, type RuntimeFactory } from '../../src/companies.js'
import { CompanySecrets } from '../../src/company-secrets.js'
import { attachEngine } from '../../src/engine-bridge.js'
import { PluginManager } from '../../src/plugins.js'
import { MemorySecretStore } from '../../src/secrets.js'
import { SessionOrchestrator } from '../../src/sessions.js'
import { SettingsStore } from '../../src/settings.js'
import { Broadcaster, type ServerEvent } from '../../src/ws.js'
import { BridgeService } from '@roundtable/core/bridge/service'
import { BridgeStore } from '@roundtable/core/bridge/store'
import { fakeAdapterFactory } from '@roundtable/core/bridge/adapters/fake'

export const stubLlm: LlmClient = {
  async chatJson() {
    throw new Error('no')
  },
  async chatText() {
    throw new Error('no')
  },
  async chatStream() {
    throw new Error('no')
  },
  async ping() {},
}

const stubPrompts: PromptBuilders = { persona: () => '', convergence: () => '', history: () => '' }

export type MakeQueue = (args: {
  data: DataDir
  tasks: TaskStore
  emit: (e: ServerEvent) => void
  secrets: CompanySecrets
  mcp: McpStore
}) => TaskQueue

export type HarnessOptions = {
  mode?: AppMode
  llm?: LlmClient
  prompts?: PromptBuilders
  retryDelayMs?: number
  /** 默认 true：新公司导入预置岗位与模板 */
  presets?: boolean
  makeQueue?: MakeQueue
  companyName?: string
  fetchImpl?: typeof fetch
  /** 通知发送的替身 */
  notify?: (def: import('@roundtable/core/registry/types').NotifierDefinition, text: string) => Promise<{ ok: boolean; error?: string }>
  /** 群聊桥测试平台的工厂（测试里注入消息、读发送记录）；不给就用一个默认的 */
  bridgeFake?: ReturnType<typeof fakeAdapterFactory>
  /** 群聊桥自动开会 */
  bridgeStartTurn?: (roomId: string) => Promise<{ ok: true } | { ok: false; reason: string }>
  /** 讨论模型是否已配置；不给就不检查 */
  llmReady?: () => Promise<boolean>
  /** 假执行者适配器，按 id 登记进注册表（默认队列用） */
  adapters?: Record<string, import('@roundtable/core/executor/adapter').ExecutorAdapter>
}

export type Harness = {
  app: ReturnType<typeof createApp>
  dir: string
  sessions: SessionStore
  broadcaster: Broadcaster
  emitted: ServerEvent[]
  companies: CompanyRuntimes
  registries: Registries
  plugins: PluginManager
  cid: string
  base: string
  rt: CompanyRuntime
  data: DataDir
  engine: RoomEngine
  queue: TaskQueue
  cookie: string
  /** 请求；/api/company、/api/personas|templates|rooms|tasks 开头的路径自动改写到当前公司下 */
  req: (path: string, init?: RequestInit) => Promise<Response>
  json: (path: string, method: string, body?: unknown) => Promise<Response>
  /** 把 v0.1 路径改写成公司范围路径 */
  scoped: (path: string) => string
}

export function makeRuntimeFactory(
  opts: { broadcaster: Broadcaster; settings: SettingsStore; registries?: Registries; plugins?: PluginManager } & HarnessOptions,
): RuntimeFactory {
  return async (company, dir) => {
    const data = new DataDir(dir, { warn: () => {} })
    await data.init()
    if (opts.presets !== false && (await data.listPersonas()).length === 0) {
      for (const p of PRESET_PERSONAS) await data.savePersona(p)
      for (const t of PRESET_TEMPLATES) await data.saveTemplate(t)
    }
    const emit = scopedEmit(opts.broadcaster, company.id)
    const llm = opts.llm ?? stubLlm
    const knowledge = new KnowledgeService({
      companyDir: dir,
      data,
      fetchImpl: opts.fetchImpl,
      onEvent: (e) => emit({ type: 'knowledge:source', source: e.source }),
    })
    await knowledge.init()
    const memory = new PersonaMemoryService({ data, llm, enabled: async () => (await data.readSettings()).memory.personaNotes })
    const secrets = new CompanySecrets(new MemorySecretStore(), join(dir, 'secrets.meta.json'))
    const mcp = new McpStore(dir)
    if (opts.plugins) await opts.plugins.syncCompany({ mcp })
    const engine = new RoomEngine({
      data,
      llm,
      prompts: opts.prompts ?? stubPrompts,
      retryDelayMs: opts.retryDelayMs,
      rollingSummary: false,
      retrieve: ({ room, history, maxChars }) =>
        knowledge.retrieve([room.topic, ...history.slice(-3).map((m) => m.content)].join('\n'), { limit: 6, maxChars }),
      personaMemory: ({ room, persona }) => memory.notesFor(persona.id, room.topic),
    })
    const offEngine = attachEngine(engine, emit)
    const bridge = new BridgeService({
      store: new BridgeStore(join(dir, 'bridge')),
      engine,
      getRoom: (id) => data.getRoom(id),
      readTurnMessages: (roomId, turnId) => data.readTurnMessages(roomId, turnId),
      getTurn: (roomId, turnId) => data.getTurn(roomId, turnId),
      adapters: { fake: opts.bridgeFake ?? fakeAdapterFactory() },
      resolveSecret: (name) => secrets.get(name),
      chatText: (system, user) => llm.chatText(system, user),
      startTurn: opts.bridgeStartTurn,
      emit: (e) => emit(e),
      retryDelayMs: 20,
    })
    const orchestrator = new SessionOrchestrator({
      data,
      engine,
      llm,
      settings: opts.settings,
      broadcaster: { emit },
      onExtracted: async ({ room, turn, extract }) => {
        await knowledge.appendMeeting(room, extract)
        const roster = (await data.listPersonas()).filter((p) => room.personaIds.includes(p.id))
        await memory.afterTurn({ room, turnId: turn.id, roster, messages: await data.readTurnMessages(room.id, turn.id) })
        await bridge.onExtracted(room.id, extract).catch((err: unknown) => {
          console.warn(`[test] bridge.onExtracted 异常：${(err as Error).message}`)
        })
      },
    })
    const offOrchestrator = orchestrator.attach()
    const tasks = new TaskStore(data, { warn: () => {} })
    const queue =
      opts.makeQueue?.({ data, tasks, emit, secrets, mcp }) ??
      new TaskQueue({
        data,
        tasks,
        adapters: opts.registries ? () => adaptersOf(opts.registries!.executors) : {},
        resolveSecrets: (names) => secrets.resolve(names),
        mcpServers: async () => mcp.resolved(await secrets.all()),
        resolveEntry: async (id) => {
          throw new Error(`测试里没有执行者 ${id}`)
        },
        buildPrompt: ({ task }) => task.title,
        emit: (e) =>
          emit(
            e.type === 'task:status'
              ? { type: 'task:status', roomId: e.roomId, task: e.task }
              : { type: 'task:event', roomId: e.roomId, taskId: e.taskId, runId: e.runId, event: e.event },
          ),
      })
    const workflows = new WorkflowStore(dir, company.id)
    const workflowRunner = new WorkflowRunner({
      company: { id: company.id, name: company.name },
      data,
      tasks,
      queue,
      engine,
      store: workflows,
      notifiers: (opts.registries ?? { notifiers: { get: () => undefined } }).notifiers,
      notify: opts.notify ?? (async () => ({ ok: true })),
      emit: (run) => emit({ type: 'workflow:run', run }),
      emitMessage: (roomId, message) => emit({ type: 'engine:message', roomId, message }),
      pollMs: 30,
      extractTimeoutMs: 15_000,
      tasksTimeoutMs: 30_000,
    })
    const scheduler = new WorkflowScheduler({ store: workflows, runner: workflowRunner })
    await bridge.start()
    return {
      company,
      data,
      tasks,
      queue,
      engine,
      orchestrator,
      knowledge,
      memory,
      secrets,
      mcp,
      workflows,
      workflowRunner,
      scheduler,
      bridge,
      emit,
      async shutdown() {
        await bridge.stop()
        offEngine()
        offOrchestrator()
        await engine.stopAll()
        await queue.shutdown()
        await knowledge.idle()
        await memory.idle()
      },
    }
  }
}

export function scopedPath(base: string, path: string): string {
  if (path.startsWith('/api/company') && !path.startsWith('/api/companies')) return `${base}/profile${path.slice('/api/company'.length)}`
  return /^\/api\/(personas|templates|rooms|tasks)(\/|\?|$)/.test(path) ? `${base}${path.slice('/api'.length)}` : path
}

export async function companyApp(opts: HarnessOptions = {}): Promise<Harness> {
  const dir = await mkdtemp(join(tmpdir(), 'rt-company-app-'))
  const settings = new SettingsStore(dir)
  const sessions = new SessionStore()
  const broadcaster = new Broadcaster()
  const emitted: ServerEvent[] = []
  const origEmit = broadcaster.emit.bind(broadcaster)
  broadcaster.emit = (e) => {
    emitted.push(e)
    origEmit(e)
  }
  const registries = createRegistries()
  registerBuiltinExecutors(registries.executors)
  for (const [id, adapter] of Object.entries(opts.adapters ?? {}))
    registries.executors.register({ id, name: id, adapter, source: { kind: 'builtin' } }, { replace: true })
  const refs: { companies?: CompanyRuntimes } = {}
  const plugins = new PluginManager({
    store: new PluginStore(dir, { warn: () => {} }),
    registries,
    companyMcpStores: () => (refs.companies ? refs.companies.list().map((c) => refs.companies!.get(c.id)!.mcp) : []),
  })
  const companies = new CompanyRuntimes({
    store: new CompanyStore(dir, { warn: () => {} }),
    build: makeRuntimeFactory({ broadcaster, settings, registries, plugins, ...opts }),
  })
  refs.companies = companies
  await companies.init()
  await plugins.refresh()
  const rt = await companies.create(opts.companyName ?? '测试公司')
  const app = createApp({
    mode: opts.mode ?? 'desktop',
    version: 'test',
    settings,
    secrets: new MemorySecretStore(),
    sessions,
    localToken: new LocalTokenGate(false),
    throttle: new LoginThrottle(),
    broadcaster,
    companies,
    plugins,
    llmReady: opts.llmReady,
    llm: opts.llm,
    fetchImpl: opts.fetchImpl,
    devFakeBridge: true,
  })
  const cookie = `rt_session=${sessions.create().token}`
  const base = `/api/companies/${rt.company.id}`
  const scoped = (path: string) => scopedPath(base, path)
  const req = async (path: string, init: RequestInit = {}) =>
    app.request(scoped(path), { ...init, headers: { cookie, 'content-type': 'application/json', ...(init.headers ?? {}) } })
  const json = (path: string, method: string, body?: unknown) =>
    req(path, { method, body: body === undefined ? undefined : JSON.stringify(body) })
  return {
    app,
    dir,
    sessions,
    broadcaster,
    emitted,
    companies,
    registries,
    plugins,
    cid: rt.company.id,
    base,
    rt,
    data: rt.data,
    engine: rt.engine,
    queue: rt.queue,
    cookie,
    req,
    json,
    scoped,
  }
}
