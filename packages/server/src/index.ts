// 启动后端：迁移旧数据、装配每家公司的运行时、监听端口、挂 WebSocket。桌面壳和命令行入口都从这里进。
import { existsSync } from 'node:fs'
import type { Server as HttpServer } from 'node:http'
import { join } from 'node:path'
import { serve } from '@hono/node-server'
import { createDiscussionTools } from '@roundtable/core/engine/discussion-tools'
import { PRESET_PERSONAS, PRESET_TEMPLATES } from '@roundtable/core/engine/presets'
import { buildConvergencePrompt, buildModeratorPrompt, buildPersonaSystemPrompt, renderHistory } from '@roundtable/core/engine/prompt'
import { RoomEngine } from '@roundtable/core/engine/room-engine'
import { readRoomExtract } from '@roundtable/core/engine/session'
import { BUILTIN_EXECUTOR_IDS, isBuiltinExecutorId, type ExecutorAdapter, type ExecutorEntry } from '@roundtable/core/executor/adapter'
import { buildTaskPrompt } from '@roundtable/core/executor/brief'
import { createBuiltinDeliverableRunner } from '@roundtable/core/executor/builtin-writer'
import { detectCommand, detectExecutor, detectExecutors, type ExecutorId } from '@roundtable/core/executor/detect'
import { McpStore } from '@roundtable/core/executor/mcp'
import { DiscussionMcpHost } from '@roundtable/core/executor/mcp-client'
import { TaskQueue } from '@roundtable/core/executor/queue'
import { KnowledgeService } from '@roundtable/core/knowledge/service'
import { createOpenAiEmbedder, type Embedder } from '@roundtable/core/knowledge/vectors'
import { PluginStore } from '@roundtable/core/plugins/index'
import { PersonaMemoryService } from '@roundtable/core/memory/persona-notes'
import { runWorktreePersonaReview } from '@roundtable/core/review/ai-review'
import { pruneDiscardedTags } from '@roundtable/core/review/git'
import { adaptersOf, createRegistries, registerBuiltinExecutors, type Registries } from '@roundtable/core/registry/index'
import { CompanyStore } from '@roundtable/core/store/company-store'
import { DataDir } from '@roundtable/core/store/data-dir'
import { migrateToCompanies } from '@roundtable/core/store/migrate'
import { TaskStore } from '@roundtable/core/store/task-store'
import { evaluateDailyBudget } from '@roundtable/core/store/usage-stats'
import { sendNotification } from '@roundtable/core/workflow/notify'
import { WorkflowRunner } from '@roundtable/core/workflow/runner'
import { WorkflowScheduler } from '@roundtable/core/workflow/scheduler'
import { WorkflowStore } from '@roundtable/core/workflow/store'
import { createApp, type AppContext, type AppMode } from './app.js'
import { LocalTokenGate, LoginThrottle, SessionStore } from './auth.js'
import { CompanyRuntimes, scopedEmit, type CompanyRuntime, type RuntimeFactory } from './companies.js'
import { CompanySecrets } from './company-secrets.js'
import { attachEngine } from './engine-bridge.js'
import { BridgeService } from '@roundtable/core/bridge/service'
import { RemoteController } from '@roundtable/core/bridge/remote-control'
import { BridgeStore } from '@roundtable/core/bridge/store'
import { feishuAdapterFactory } from '@roundtable/core/bridge/adapters/feishu'
import { wecomAdapterFactory } from '@roundtable/core/bridge/adapters/wecom'
import { telegramAdapterFactory } from '@roundtable/core/bridge/adapters/telegram'
import { fakeAdapterFactory } from '@roundtable/core/bridge/adapters/fake'
import type { AdapterFactory } from '@roundtable/core/bridge/adapter'
import type { Platform } from '@roundtable/core/bridge/types'
import { createLiveLlm } from './llm-live.js'
import { PluginManager } from './plugins.js'
import { PlainFileSecretStore, type SecretStore } from './secrets.js'
import { SessionOrchestrator } from './sessions.js'
import { SettingsStore } from './settings.js'
import { attachWebSocket, Broadcaster } from './ws.js'

export const SERVER_VERSION = '1.3.0'

/** 首次启动没有任何公司时自动建的那家 */
export const FIRST_COMPANY_NAME = '我的公司'

export type StartOptions = {
  mode: AppMode
  dataDir: string
  /** 0 表示随机端口（桌面模式默认） */
  port?: number
  host?: string
  webDist?: string
  secretStore?: SecretStore
  /** 每家公司的密钥库怎么建（桌面 safeStorage / 服务器 DATA_KEY）；不给时用明文文件 */
  secretStoreFactory?: (file: string) => SecretStore
  cookieSecure?: boolean
  detectExecutors?: AppContext['detectExecutors']
  /** 额外或替换的执行者适配器（测试注入假适配器），按 id 覆盖注册表 */
  adapters?: Record<string, ExecutorAdapter>
  fetchImpl?: typeof fetch
  log?: (line: string) => void
}

export type RunningServer = {
  url: string
  port: number
  host: string
  mode: AppMode
  /** 桌面模式的一次性令牌；把 `${url}/api/auth/local?token=...` 交给窗口加载 */
  localToken?: string
  broadcaster: Broadcaster
  sessions: SessionStore
  settings: SettingsStore
  secrets: SecretStore
  companies: CompanyRuntimes
  registries: Registries
  plugins: PluginManager
  /** 关闭前要跑的钩子（引擎、执行器在这里登记杀进程等清理） */
  onShutdown(fn: () => Promise<void> | void): void
  shutdown(): Promise<void>
}

export async function startServer(opts: StartOptions): Promise<RunningServer> {
  const host = opts.host ?? (opts.mode === 'server' ? '0.0.0.0' : '127.0.0.1')
  const port = opts.port ?? (opts.mode === 'server' ? 8787 : 0)
  const log = opts.log ?? (() => {})

  const isFreshSettings = !existsSync(join(opts.dataDir, 'settings.json'))
  const settings = new SettingsStore(opts.dataDir)
  await settings.load()
  // 服务器模式全新首次启动默认关闭「全权限」执行档，需主人在设置中显式开启
  if (isFreshSettings && opts.mode === 'server') {
    await settings.update((cur) => ({
      ...cur,
      execution: { ...cur.execution, defaultPolicy: 'sandbox', allowFull: false },
    }))
  }
  const secrets = opts.secretStore ?? new PlainFileSecretStore(join(opts.dataDir, 'settings.key'))
  const secretStoreFactory = opts.secretStoreFactory ?? ((file: string) => new PlainFileSecretStore(file))
  const sessions = new SessionStore({ persistFile: join(opts.dataDir, 'sessions.json') })
  const localToken = new LocalTokenGate(opts.mode === 'desktop')
  const broadcaster = new Broadcaster()

  // 注册表：内置三家执行者 + 测试注入的替换
  const registries = createRegistries()
  registerBuiltinExecutors(registries.executors)
  for (const [id, adapter] of Object.entries(opts.adapters ?? {}))
    registries.executors.register({ id, name: id, adapter, source: { kind: 'builtin' } }, { replace: true })
  // 适配器表每次取最新：插件安装后无需重启
  const adapters = () => adaptersOf(registries.executors)

  // 插件：数据目录根下 plugins/；公司列表在 companies 建好后才有
  const runtimeRefs: { companies?: CompanyRuntimes } = {}
  const plugins = new PluginManager({
    store: new PluginStore(opts.dataDir, { warn: log }),
    registries,
    companyMcpStores: () => (runtimeRefs.companies ? runtimeRefs.companies.list().map((c) => runtimeRefs.companies!.get(c.id)!.mcp) : []),
    log,
  })

  // 默认的执行者检测：设置里手填的路径（不是 auto）作为覆盖
  const defaultDetect: AppContext['detectExecutors'] = async ({ probeLogin }) => {
    const s = await settings.load()
    const overridePath: Partial<Record<ExecutorId, string>> = {}
    for (const id of BUILTIN_EXECUTOR_IDS) {
      const p = s.executors[id].path
      if (p && p !== 'auto') overridePath[id] = p
    }
    const builtin = await detectExecutors({ probeLogin, overridePath })
    const fromPlugins = await Promise.all(
      registries.executors
        .list()
        .filter((d) => d.source.kind === 'plugin' && d.command)
        .map(async (d) => ({ id: d.id, name: d.name, source: d.source, ...(await detectCommand(d.command!)) })),
    )
    return [...builtin, ...fromPlugins]
  }
  const resolveEntry = async (id: string): Promise<ExecutorEntry> => {
    if (!isBuiltinExecutorId(id)) {
      const def = registries.executors.get(id)
      if (!def?.command) throw new Error(`未知的执行者 ${id}（插件可能已停用或卸载）`)
      const info = await detectCommand(def.command)
      if (!info.found || !info.entry) throw new Error(info.error ?? `找不到 ${def.command}`)
      return info.entry
    }
    const s = await settings.load()
    if (!s.executors[id].enabled) throw new Error(`执行者 ${id} 在设置里已停用`)
    const p = s.executors[id].path
    const info = await detectExecutor(id, p && p !== 'auto' ? { overridePath: { [id]: p } } : {})
    if (!info.found || !info.entry) throw new Error(info.error ?? `PATH 上没有 ${id}`)
    return info.entry
  }

  const llm = createLiveLlm(settings, secrets, opts.fetchImpl)
  const initialSettings = await settings.load()

  // 可选的 embedding：设置里开了才用，跟着设置变
  let embedderKey = ''
  let embedderCached: Embedder | undefined
  const embedderFor = async (): Promise<Embedder | undefined> => {
    const s = await settings.load()
    const cfg = s.knowledge.embeddings
    if (!cfg.enabled || !cfg.model) return undefined
    const baseUrl = cfg.baseUrl || s.llm.baseUrl
    const apiKey = await secrets.get('llm.apiKey')
    const key = JSON.stringify([baseUrl, cfg.model, apiKey ?? ''])
    if (!embedderCached || key !== embedderKey) {
      embedderCached = createOpenAiEmbedder({ baseUrl, model: cfg.model, apiKey, fetchImpl: opts.fetchImpl })
      embedderKey = key
    }
    return embedderCached
  }

  // 讨论模型是否已配置（与 createLiveLlm 的前置条件一致）：开始 / 继续讨论的路由守卫和群聊桥自动开会共用
  const llmReady = async () => {
    const s = await settings.load()
    return Boolean(s.llm.baseUrl && s.llm.defaultModel)
  }
  // 群聊桥的平台适配器：飞书 / 企业微信用官方 SDK 的长连接；开发模式多一个不连网的测试平台
  const devFakeBridge = process.env.ROUNDTABLE_DEV_FAKE_BRIDGE === '1'
  const bridgeAdapters: Partial<Record<Platform, AdapterFactory>> = {
    feishu: feishuAdapterFactory({ log }),
    wecom: wecomAdapterFactory({ log }),
    telegram: telegramAdapterFactory({ log, fetchImpl: opts.fetchImpl }),
    ...(devFakeBridge ? { fake: fakeAdapterFactory() } : {}),
  }

  // 每家公司一套：数据目录、引擎、提取编排、任务存储与队列；事件统一补 companyId
  const build: RuntimeFactory = async (company, dir): Promise<CompanyRuntime> => {
    const tag = `[${company.name}]`
    const data = new DataDir(dir, { warn: (m) => log(`${tag} ${m}`) })
    await data.init()
    if ((await data.listPersonas()).length === 0 && (await data.listTemplates()).length === 0) {
      for (const p of PRESET_PERSONAS) await data.savePersona(p)
      for (const t of PRESET_TEMPLATES) await data.saveTemplate(t)
      log(`${tag} 已导入 ${PRESET_PERSONAS.length} 个预置岗位、${PRESET_TEMPLATES.length} 个团队模板`)
    }
    const emit = scopedEmit(broadcaster, company.id)
    const knowledge = new KnowledgeService({
      companyDir: dir,
      data,
      fetchImpl: opts.fetchImpl,
      embedder: embedderFor,
      log: (m) => log(`${tag} ${m}`),
      onEvent: (e) => emit({ type: 'knowledge:source', source: e.source }),
    })
    await knowledge.init()
    const memory = new PersonaMemoryService({
      data,
      llm,
      log: (m) => log(`${tag} ${m}`),
      enabled: async () => (await data.readSettings()).memory.personaNotes,
    })
    const companySecrets = new CompanySecrets(secretStoreFactory(join(dir, 'secrets.key')), join(dir, 'secrets.meta.json'))
    const mcp = new McpStore(dir, { warn: (m) => log(`${tag} ${m}`) })
    const discussionMcp = new DiscussionMcpHost({ log: (m) => log(`${tag} ${m}`), fetchImpl: opts.fetchImpl })
    await plugins.syncCompany({ mcp })
    const engine = new RoomEngine({
      data,
      llm,
      prompts: {
        persona: buildPersonaSystemPrompt,
        convergence: buildConvergencePrompt,
        history: renderHistory,
        moderator: buildModeratorPrompt,
      },
      log: (m) => log(`${tag} ${m}`),
      // 岗位发言前按议题 + 最近三条发言检索知识库；预算按三层切分
      retrieve: ({ room, history, maxChars }) =>
        knowledge.retrieve([room.topic, ...history.slice(-3).map((m) => m.content)].join('\n'), { limit: 6, maxChars }),
      // 岗位备忘：按议题 + 最近一条发言挑几条
      personaMemory: async ({ room, persona, history }) =>
        (await data.readSettings()).memory.personaNotes
          ? memory.notesFor(persona.id, [room.topic, history.at(-1)?.content ?? ''].join(' '))
          : [],
      visionModel: async () => (await settings.load()).llm.visionModel || undefined,
      toolsFor: async ({ room }) => {
        const secretsMap = await companySecrets.all()
        const allowedMcp = await mcp.resolvedForDiscussion(secretsMap, (m) => log(`${tag} ${m}`))
        const mcpTools = allowedMcp.length > 0 ? await discussionMcp.toolsFor(allowedMcp) : []
        return createDiscussionTools({
          workspacePath: room.workspace?.path,
          searchKnowledge: async (q) => {
            const r = await knowledge.retrieve(q, { limit: 5, maxChars: 2400 })
            return r.text
          },
          extraTools: mcpTools,
        })
      },
    })
    const offEngine = attachEngine(engine, emit)
    const tasks = new TaskStore(data, { warn: (m) => log(`${tag} ${m}`) })
    const checkDailyBudget = (trigger: 'manual' | 'auto') => evaluateDailyBudget({ data, tasks, trigger })
    const ctrlRef: { current?: RemoteController } = {}
    // 群聊桥：飞书 / 企业微信 / Telegram 群里的客人发言进房间，对外摘要（默认待你确认）发回群里；支持主人远程控场（v0.9 D 包）
    const bridge = new BridgeService({
      store: new BridgeStore(join(dir, 'bridge'), { warn: (m) => log(`${tag} ${m}`) }),
      engine,
      getRoom: (id) => data.getRoom(id),
      readTurnMessages: (roomId, turnId) => data.readTurnMessages(roomId, turnId),
      getTurn: (roomId, turnId) => data.getTurn(roomId, turnId),
      adapters: bridgeAdapters,
      resolveSecret: (name) => companySecrets.get(name),
      chatText: (system, user) => llm.chatText(system, user),
      executeControl: (cmd, ctx) =>
        ctrlRef.current ? ctrlRef.current.execute(cmd, ctx) : Promise.resolve('远程控场尚未就绪，请稍后再试。'),
      // 和「开始」接口一样：等讨论真正进入 running 才算开成（开不成就返回原因，不占每日次数、不给群里错误的回执）
      startTurn: async (roomId) => {
        if (!(await llmReady())) return { ok: false, reason: '还没有配置讨论模型' }
        if (engine.isRunning(roomId)) return { ok: false, reason: '房间正在讨论中' }
        const budgetRes = await checkDailyBudget('auto')
        if (budgetRes.blocked) return { ok: false, reason: budgetRes.reason ?? '已触发每日 Token 预算熔断' }
        return new Promise((resolve) => {
          let settled = false
          const finish = (result: { ok: true } | { ok: false; reason: string }) => {
            if (settled) return
            settled = true
            off()
            clearTimeout(timer)
            resolve(result)
          }
          const off = engine.on('status', (e) => {
            if (e.roomId === roomId && e.status === 'running') finish({ ok: true })
          })
          const timer = setTimeout(() => finish({ ok: false, reason: '讨论没能在 30 秒内开始' }), 30_000)
          timer.unref?.()
          engine.start(roomId).catch((e: Error) => {
            log(`${tag} 群聊触发的讨论没能开始：${e.message}`)
            finish({ ok: false, reason: e.message })
          })
        })
      },
      emit: (e) => emit(e),
      log: (m) => log(`${tag} ${m}`),
    })
    const orchestrator = new SessionOrchestrator({
      data,
      engine,
      llm,
      settings,
      broadcaster: { emit },
      log: (m) => log(`${tag} ${m}`),
      onExtracted: async ({ room, turn, extract }) => {
        await knowledge.appendMeeting(room, extract)
        const roster = (await data.listPersonas()).filter((p) => room.personaIds.includes(p.id))
        await memory.afterTurn({ room, turnId: turn.id, roster, messages: await data.readTurnMessages(room.id, turn.id) })
        await bridge.onExtracted(room.id, extract).catch((e: Error) => log(`${tag} 群聊对外摘要失败：${e.message}`))
      },
    })
    const offOrchestrator = orchestrator.attach()
    const queue = new TaskQueue({
      data,
      tasks,
      adapters,
      resolveEntry,
      buildPrompt: async ({ task, room, instruction, attachments, prerequisites }) => {
        const extract = task.sessionId ? await readRoomExtract(data, room.id, task.sessionId) : undefined
        const retrieval = await knowledge
          .retrieve(`${task.title}\n${task.description}`, { limit: 4, maxChars: 1500, title: '以下资料来自公司知识库，仅供参考：' })
          .catch(() => ({ text: '', refs: [] }))
        return {
          prompt: buildTaskPrompt({
            task,
            room,
            instruction,
            company: await data.readProfile(),
            decisions: extract?.decisions,
            openQuestions: extract?.open_questions,
            inPlace: task.inPlace,
            knowledge: retrieval.text,
            attachments,
            prerequisites,
          }),
          refs: retrieval.refs,
        }
      },
      emit: (e) => {
        if (e.type === 'task:status') {
          emit({ type: 'task:status', roomId: e.roomId, task: e.task })
          if (ctrlRef.current && (e.task.status === 'needs_input' || e.task.status === 'needs_review')) {
            void ctrlRef.current
              .buildTaskPushNotice(e.task)
              .then((notice) => (notice ? bridge.pushControlNotice(notice) : 0))
              .catch((err: Error) => log(`${tag} 推送控场待办失败：${err.message}`))
          }
        } else {
          emit({ type: 'task:event', roomId: e.roomId, taskId: e.taskId, runId: e.runId, event: e.event })
        }
      },
      resolveSecrets: (names) => companySecrets.resolve(names),
      mcpServers: async () => mcp.resolved(await companySecrets.all()),
      idleTimeoutFor: (executorId) => {
        const m = registries.executors.get(executorId)?.timeoutMinutes
        return m ? m * 60_000 : undefined
      },
      idleTimeoutMs: initialSettings.execution.timeoutMinutes * 60_000,
      maxParallel: () => settings.peek()?.execution.maxParallel ?? initialSettings.execution.maxParallel,
      autoVerifyMaxRetries: () => settings.peek()?.execution.autoVerifyMaxRetries ?? initialSettings.execution.autoVerifyMaxRetries,
      allowFullPolicy: async () => (await settings.load()).execution.allowFull,
      aiReviewTask: async ({ task, room, cwd, verification }) => {
        const s = await settings.load()
        if (!s.execution.autoAiReview || !(await llmReady())) return undefined
        const extract = task.sessionId ? await readRoomExtract(data, room.id, task.sessionId) : undefined
        const personas = await data.listPersonas()
        return runWorktreePersonaReview({
          worktreePath: cwd,
          task,
          room,
          llm,
          personas,
          decisions: extract?.decisions,
          verification,
        })
      },
      builtinRunner: createBuiltinDeliverableRunner({
        llm,
        getPersonas: () => data.listPersonas(),
        roomStorageDir: (rid) => join(data.root, 'rooms', rid),
        toolsFor: async ({ room, cwd }) => {
          const secretsMap = await companySecrets.all()
          const allowedMcp = await mcp.resolvedForDiscussion(secretsMap, (m) => log(`${tag} ${m}`))
          const mcpTools = allowedMcp.length > 0 ? await discussionMcp.toolsFor(allowedMcp) : []
          return createDiscussionTools({
            workspacePath: cwd ?? room.workspace?.path,
            searchKnowledge: async (q) => {
              const r = await knowledge.retrieve(q, { limit: 5, maxChars: 2400 })
              return r.text
            },
            extraTools: mcpTools,
          })
        },
      }),
      log: (m) => log(`${tag} ${m}`),
    })
    await queue.recoverOnBoot()
    const recovered = await engine.recoverOnBoot()
    if (recovered.length > 0) log(`${tag} 上次未结束的讨论已置为暂停：${recovered.join(', ')}`)
    // 连接在后台建立，不阻塞启动；处理停机前已确认但没处理完的群消息
    await bridge.start()

    // 工作流：存储 + 运行器 + 定时器（只在应用运行时生效）
    const workflows = new WorkflowStore(dir, company.id, { warn: (m) => log(`${tag} ${m}`) })
    const workflowRunner = new WorkflowRunner({
      company: { id: company.id, name: company.name },
      data,
      tasks,
      queue,
      engine,
      store: workflows,
      notifiers: registries.notifiers,
      notify: (def, text) => sendNotification(def, text, { fetchImpl: opts.fetchImpl, resolveSecret: (name) => companySecrets.get(name) }),
      checkBudget: checkDailyBudget,
      log: (m) => log(`${tag} ${m}`),
      emit: (run) => {
        emit({ type: 'workflow:run', run })
        if (ctrlRef.current && run.status === 'waiting_approval') {
          void ctrlRef.current
            .buildWorkflowPushNotice(run)
            .then((notice) => (notice ? bridge.pushControlNotice(notice) : 0))
            .catch((err: Error) => log(`${tag} 推送工作流控场提醒失败：${err.message}`))
        }
      },
      emitMessage: (roomId, message) => emit({ type: 'engine:message', roomId, message }),
    })
    ctrlRef.current = new RemoteController({
      data,
      tasks,
      queue,
      workflows,
      workflowRunner,
      defaultExecutor: async () => (await settings.load()).executors.default,
      onTaskChanged: (roomId, task) => emit({ type: 'task:status', roomId, task }),
      onSystemMessage: (roomId, message) => emit({ type: 'engine:message', roomId, message }),
    })
    await workflowRunner.recoverOnBoot()
    const scheduler = new WorkflowScheduler({ store: workflows, runner: workflowRunner, log: (m) => log(`${tag} ${m}`) })
    scheduler.start()
    return {
      company,
      data,
      tasks,
      queue,
      engine,
      orchestrator,
      knowledge,
      memory,
      secrets: companySecrets,
      mcp,
      workflows,
      workflowRunner,
      scheduler,
      bridge,
      emit,
      async shutdown() {
        // 先停群聊桥，不再接新的客人消息，再停讨论
        await bridge.stop()
        scheduler.stop()
        offEngine()
        offOrchestrator()
        await engine.stopAll()
        discussionMcp.closeAll()
        await queue.shutdown()
        await knowledge.idle()
        await memory.idle()
      },
    }
  }

  // v0.1 的单公司数据先搬进 companies/default/，再装配所有公司；一家都没有就建一家
  const migration = await migrateToCompanies(opts.dataDir, { log })
  if (migration.migrated) log(`旧数据已迁移到多公司布局（备份：${migration.backupDir ?? '无'}）`)
  const companyStore = new CompanyStore(opts.dataDir, { warn: log })
  const companies = new CompanyRuntimes({ store: companyStore, build, log })
  await companies.init()
  if (companies.size === 0) await companies.create(FIRST_COMPANY_NAME)
  runtimeRefs.companies = companies
  await plugins.refresh()

  const app = createApp({
    mode: opts.mode,
    version: SERVER_VERSION,
    settings,
    secrets,
    sessions,
    localToken,
    throttle: new LoginThrottle(),
    broadcaster,
    webDist: opts.webDist,
    cookieSecure: opts.cookieSecure,
    detectExecutors: opts.detectExecutors ?? defaultDetect,
    // 与 createLiveLlm 的前置条件一致：端点地址与默认模型都要有
    llmReady,
    llm,
    devFakeBridge,
    fetchImpl: opts.fetchImpl,
    companies,
    plugins,
  })

  const { server, actualPort } = await new Promise<{ server: HttpServer; actualPort: number }>((resolve, reject) => {
    const s = serve({ fetch: app.fetch, port, hostname: host }, (info) => resolve({ server: s as HttpServer, actualPort: info.port }))
    s.once('error', reject)
  })
  attachWebSocket(server, sessions, broadcaster)

  const displayHost = host === '0.0.0.0' ? '127.0.0.1' : host
  const url = `http://${displayHost}:${actualPort}`
  log(`Roundtable 后端已启动：${url}（模式 ${opts.mode}，数据目录 ${opts.dataDir}，${companies.size} 家公司）`)

  const sweepAllDiscardedTags = async () => {
    try {
      const keepDays = (await settings.load()).execution.keepDiscardedDays
      const seenWorkspaces = new Set<string>()
      for (const summary of companies.list()) {
        const runtime = companies.get(summary.id)
        if (!runtime) continue
        for (const room of await runtime.data.listRooms()) {
          const wsPath = room.workspace?.isGit ? room.workspace.path : undefined
          if (!wsPath || seenWorkspaces.has(wsPath)) continue
          seenWorkspaces.add(wsPath)
          const pruned = await pruneDiscardedTags(wsPath, keepDays).catch(() => [] as string[])
          if (pruned.length > 0) log(`已自动清理工作区 ${wsPath} 中 ${pruned.length} 个过期丢弃标签（保留 ${keepDays} 天）`)
        }
      }
    } catch (e) {
      log(`巡检清理丢弃标签失败：${(e as Error).message}`)
    }
  }
  const initialPruneTimer = setTimeout(() => void sweepAllDiscardedTags(), 1000)
  initialPruneTimer.unref?.()
  const periodicPruneTimer = setInterval(() => void sweepAllDiscardedTags(), 12 * 60 * 60_000)
  periodicPruneTimer.unref?.()

  const hooks: Array<() => Promise<void> | void> = [
    () => {
      clearTimeout(initialPruneTimer)
      clearInterval(periodicPruneTimer)
    },
    () => companies.shutdown(),
  ]
  let closed = false
  return {
    url,
    port: actualPort,
    host,
    mode: opts.mode,
    localToken: localToken.peek(),
    broadcaster,
    sessions,
    settings,
    secrets,
    companies,
    registries,
    plugins,
    onShutdown(fn) {
      hooks.push(fn)
    },
    async shutdown() {
      if (closed) return
      closed = true
      for (const fn of hooks.reverse()) {
        try {
          await fn()
        } catch (e) {
          log(`关闭钩子出错：${(e as Error).message}`)
        }
      }
      broadcaster.closeAll()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      log('Roundtable 后端已关闭')
    },
  }
}

export { createApp } from './app.js'
export type { AppContext, AppMode } from './app.js'
export { CompanyRuntimes, CompanyError, scopedEmit } from './companies.js'
export type { CompanyRuntime, RuntimeFactory } from './companies.js'
export { AesGcmSecretStore, MemorySecretStore, PlainFileSecretStore } from './secrets.js'
export type { SecretStore } from './secrets.js'
export { SettingsSchema, SettingsStore } from './settings.js'
export type { Settings } from './settings.js'
export { Broadcaster } from './ws.js'
export type { ServerEvent } from './ws.js'
