// 讨论引擎（设计文档第 6 节）。一个房间一轮（Turn）的循环：
//   检查暂停/停止 → 调度器选人或收敛 → 流式发言（增量事件）→ 预算检查 → 收敛陈述 → Turn 结束。
// 引擎只认接口：数据目录、LLM 客户端、提示词构造器、调度器都注入，所以能用假实现在 node:test 里跑完整流程。
// 提示词的具体措辞在 prompt.ts（T10），这里通过 PromptBuilders 接口调用。
import { randomUUID } from 'node:crypto'
import type { ImagePart, LlmClient, LlmTool, StreamResult } from '../llm.js'
import type { DataDir } from '../store/data-dir.js'
import { EngineEmitter, type EngineEvent, type EngineEventType, type EngineHandler } from './events.js'
import { nextMentionedPersona } from './mentions.js'
import { createModeratorScheduler } from './moderator.js'
import { convergenceSpeaker, roundRobinDecide, type Decision, type SchedulerState } from './scheduler.js'
import type { KnowledgeRef } from '../knowledge/types.js'
import { buildSummaryPrompt, clampSummary, planFold, splitBudget, summaryAsMessage } from './summary.js'
import { messagesOfTurn } from './turn-messages.js'
import type { Message, MessageAttachment, MessageOrigin, Persona, Room, RoomStatus, Turn, TurnSummary } from './types.js'

export type PromptContext = {
  company: string
  room: Pick<Room, 'title' | 'topic' | 'mode'>
  roster: Persona[]
  moderator?: Persona
  decider?: Persona
}

/** 提示词构造器接口；默认实现在 prompt.ts */
export type PromptBuilders = {
  persona(persona: Persona, ctx: PromptContext, opts: { spokenCount: number; instruction?: string; memory?: string[] }): string
  convergence(speaker: Persona, ctx: PromptContext): string
  history(messages: Message[], personas: Map<string, Persona>, maxChars: number): string
  /** 主持人决策提示词；不给时主持人模式退回轮转 */
  moderator?(moderator: Persona, ctx: PromptContext, opts: { stepsLeft: number; hasDecider: boolean }): string
}

/** 调度器接口：主持人模式（T14）实现同一个签名 */
export type Scheduler = (args: {
  room: Room
  roster: Persona[]
  state: SchedulerState
  ctx: PromptContext
  history: Message[]
  llm: LlmClient
  signal: AbortSignal
}) => Promise<Decision> | Decision

export type EngineDeps = {
  data: DataDir
  llm: LlmClient
  prompts: PromptBuilders
  /** 不给时按 room.mode 选：round_robin 用内置轮转；moderator 模式在 T14 接入，之前退回轮转 */
  scheduler?: Scheduler
  now?: () => Date
  newId?: () => string
  /** 单步失败重试前等待，默认 1500ms；测试注 0 */
  retryDelayMs?: number
  /** 连续失败多少步结束本轮，默认 3 */
  maxConsecutiveFailures?: number
  /** 没有 usage 时按字数估 token：字数 / 2 */
  log?: (line: string) => void
  /** 知识库检索（v0.2）：给岗位发言补"相关资料"；maxChars 是检索层预算；返回 undefined 或空文本表示没有可注入的 */
  retrieve?: (args: {
    room: Room
    persona: Persona
    history: Message[]
    signal: AbortSignal
    maxChars: number
  }) => Promise<{ text: string; refs: KnowledgeRef[] } | undefined>
  /** 岗位备忘（v0.2）：开会时给该岗位挑几条过去的备忘进固定层 */
  personaMemory?: (args: { room: Room; persona: Persona; history: Message[] }) => Promise<string[]>
  /** 滚动摘要（v0.2）：历史超出滚动层预算时折成前情提要；默认开，测试可关 */
  rollingSummary?: boolean
  /** 可选看图模型名（v0.9）：配置后，含截图附件的讨论会向使用该模型（或未绑定专有模型）的岗位发送多模态 image_url；未配置时仅发文字占位 */
  visionModel?: () => Promise<string | undefined> | string | undefined
  /** 讨论期只读工具箱（v1.1）：按房间与岗位动态装配可用的工作区代码探针、知识库检索与已授权 MCP 工具 */
  toolsFor?: (args: { room: Room; persona: Persona; signal: AbortSignal }) => Promise<LlmTool[]> | LlmTool[]
}

type RunState = {
  room: Room
  turn: Turn
  roster: Persona[]
  personas: Map<string, Persona>
  abort: AbortController
  paused: boolean
  pauseWaiters: Array<() => void>
  stopRequested: boolean
  convergeRequested: boolean
  spoken: Map<string, number>
  speakSteps: number
  consecutiveFailures: number
  done: Promise<void>
  /** 本轮的前情提要（有则历史只保留 upToSeq 之后的原文） */
  summary?: TurnSummary
  /** 上次尝试折叠时的最新 seq；同一位置失败过就不再重试，等新发言来了再说 */
  foldAttemptSeq?: number
}

const FIRST_TURN_OPENING = '（讨论刚开始，还没有人发言。请你先就议题发表看法。）'

/**
 * 模型偶尔把历史渲染格式抄进自己的话，开头出现 `[陈工·技术负责人]：` 或 `陈工：`。
 * 只剥掉指向本人的前缀（名字或职位匹配），别人的引用保留。
 */
export function stripSelfLabel(text: string, persona: Pick<Persona, 'name' | 'title'>): string {
  const t = text.trimStart()
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const who = `(?:${esc(persona.name)}|${esc(persona.title)})`
  const re = new RegExp(`^(?:\\[[^\\]\\n]*${who}[^\\]\\n]*\\]|${who}(?:·[^：:\\n]{0,40})?)\\s*[：:]\\s*`, 'u')
  const stripped = t.replace(re, '')
  return stripped.length > 0 ? stripped : text
}

export class RoomEngine {
  private readonly emitter: EngineEmitter
  private readonly runs = new Map<string, RunState>()
  /** 正在开始、还没登记运行态的房间（start 的并发保护） */
  private readonly starting = new Set<string>()
  private readonly now: () => Date
  private readonly newId: () => string
  private readonly retryDelayMs: number
  private readonly maxConsecutiveFailures: number
  private readonly log: (line: string) => void

  constructor(private readonly deps: EngineDeps) {
    this.now = deps.now ?? (() => new Date())
    this.newId = deps.newId ?? (() => randomUUID())
    this.retryDelayMs = deps.retryDelayMs ?? 1500
    this.maxConsecutiveFailures = deps.maxConsecutiveFailures ?? 3
    this.log = deps.log ?? (() => {})
    this.emitter = new EngineEmitter((e) => this.log(`事件处理函数出错：${(e as Error).message}`))
  }

  on(type: '*', handler: (e: EngineEvent) => void): () => void
  on<T extends EngineEventType>(type: T, handler: EngineHandler<T>): () => void
  on(type: EngineEventType | '*', handler: (e: never) => void): () => void {
    return type === '*'
      ? this.emitter.on('*', handler as (e: EngineEvent) => void)
      : this.emitter.on(type, handler as EngineHandler<typeof type>)
  }

  /** 正在讨论，或者正在开始（还没登记运行态）：都算占用，路由和群聊桥据此不再重复开会 */
  isRunning(roomId: string): boolean {
    return this.runs.has(roomId) || this.starting.has(roomId)
  }

  runningRooms(): string[] {
    return [...this.runs.keys()]
  }

  /** 关闭前：停掉所有进行中的讨论并等它们落盘 */
  async stopAll(): Promise<void> {
    const runs = [...this.runs.values()]
    for (const run of runs) this.stop(run.room.id)
    await Promise.all(runs.map((r) => r.done))
  }

  /** 开一轮。返回的 Promise 在本轮结束（收敛 / 预算 / 停止 / 出错）时才完成。 */
  async start(roomId: string): Promise<Turn> {
    // 在第一次 await 之前占住房间：两个几乎同时的 start（例如群里连着两条消息触发自动开会）只有一个能开
    if (this.runs.has(roomId) || this.starting.has(roomId)) throw new Error('这个房间正在讨论中')
    this.starting.add(roomId)
    let running: Promise<Turn>
    try {
      const room = await this.mustRoom(roomId)
      if (room.status !== 'idle' && room.status !== 'ended' && room.status !== 'paused') {
        throw new Error(`房间当前状态是 ${room.status}，不能开始新一轮`)
      }
      // 阵容先查：岗位都被删了时直接报错，不留下一条永远不会结束的轮次记录
      await this.loadRoster(room)
      const turn: Turn = {
        id: this.newId(),
        roomId,
        startedAt: this.now().toISOString(),
        steps: 0,
        moderatorCalls: 0,
        tokens: 0,
      }
      await this.deps.data.saveTurn(turn)
      running = this.runTurn(room, turn, new Map())
    } catch (e) {
      this.starting.delete(roomId)
      throw e
    }
    return running
  }

  /** 继续一轮：进程重启后房间停在 paused、没有内存态时用。按已有消息恢复计数。 */
  async resume(roomId: string): Promise<void> {
    const run = this.runs.get(roomId)
    if (run) {
      if (!run.paused) return
      run.paused = false
      await this.setStatus(run, 'running')
      for (const w of run.pauseWaiters.splice(0)) w()
      return
    }
    const room = await this.mustRoom(roomId)
    if (room.status !== 'paused' || !room.currentTurnId) throw new Error('房间没有可以继续的讨论')
    const turn = await this.deps.data.getTurn(roomId, room.currentTurnId)
    if (!turn || turn.endedAt) throw new Error('上一轮已经结束，请开始新一轮')
    const spoken = new Map<string, number>()
    for (const m of await this.deps.data.readTurnMessages(roomId, turn.id)) {
      if (m.senderType === 'persona' && m.senderId && !m.kind) spoken.set(m.senderId, (spoken.get(m.senderId) ?? 0) + 1)
    }
    const summary = await this.deps.data.getSummary(roomId, turn.id)
    void this.runTurn(room, turn, spoken, summary)
  }

  async pause(roomId: string): Promise<void> {
    const run = this.runs.get(roomId)
    if (!run || run.paused) return
    run.paused = true
    await this.setStatus(run, 'paused')
  }

  /** 立即结束本轮：取消进行中的请求，已收到的增量丢弃 */
  stop(roomId: string): void {
    const run = this.runs.get(roomId)
    if (!run) return
    run.stopRequested = true
    run.abort.abort()
    if (run.paused) {
      run.paused = false
      for (const w of run.pauseWaiters.splice(0)) w()
    }
  }

  /** 用户要求收敛：下一步直接进收敛 */
  requestConvergence(roomId: string): void {
    const run = this.runs.get(roomId)
    if (run) run.convergeRequested = true
  }

  /** 用户插话：立即落盘并广播，下一位发言前自然进入历史；房间没在讨论时也能留言（留到下一轮开头）。支持附带截图图片 */
  async interject(roomId: string, text: string, attachments?: MessageAttachment[]): Promise<Message> {
    const content = text.trim()
    const cleanAtts = attachments && attachments.length > 0 ? attachments : undefined
    if (!content && !cleanAtts) throw new Error('插话内容不能为空')
    const run = this.runs.get(roomId)
    const msg = await this.deps.data.appendMessage(roomId, {
      roomId,
      turnId: run?.turn.id,
      senderType: 'user',
      senderName: '你',
      content,
      ...(cleanAtts ? { attachments: cleanAtts } : {}),
    })
    this.emitter.emit({ type: 'message', roomId, message: msg })
    return msg
  }

  /**
   * 群聊桥带进来的客人发言（v0.3）。讨论进行中（含暂停）并入当前轮，下一位发言前就能看到；
   * 收敛、提取中或房间空闲时不挂轮次，作为待处理留言进入下一轮的开头。不会自己开会。
   */
  async ingestGuest(roomId: string, input: { name: string; content: string; origin: MessageOrigin }): Promise<Message> {
    const content = input.content.trim()
    if (!content) throw new Error('客人发言不能为空')
    await this.mustRoom(roomId)
    // 同一条平台消息只进一次（桥在写游标失败后重试时会再交一遍）
    const existing = (await this.deps.data.readMessages(roomId)).find(
      (m) => m.origin?.bindingId === input.origin.bindingId && m.origin.externalId === input.origin.externalId,
    )
    if (existing) return existing
    const run = this.runs.get(roomId)
    const joinTurn = run && run.room.status !== 'converging' && !run.stopRequested
    const msg = await this.deps.data.appendMessage(roomId, {
      roomId,
      turnId: joinTurn ? run.turn.id : undefined,
      senderType: 'guest',
      senderName: input.name.trim() || '客人',
      content,
      origin: input.origin,
    })
    this.emitter.emit({ type: 'message', roomId, message: msg })
    return msg
  }

  /** 进程启动时调用：上次没跑完的房间置为 paused，未完成的那一步不恢复 */
  async recoverOnBoot(): Promise<string[]> {
    const touched: string[] = []
    for (const room of await this.deps.data.listRooms()) {
      if (room.status === 'running' || room.status === 'converging') {
        await this.deps.data.updateRoom(room.id, (r) => ({ ...r, status: 'paused' }))
        touched.push(room.id)
      }
    }
    return touched
  }

  // ---------- 内部 ----------

  private async mustRoom(roomId: string): Promise<Room> {
    const room = await this.deps.data.getRoom(roomId)
    if (!room) throw new Error(`房间不存在：${roomId}`)
    return room
  }

  private async setStatus(run: RunState, status: RoomStatus, patch: Partial<Room> = {}): Promise<void> {
    run.room = await this.deps.data.updateRoom(run.room.id, (r) => ({ ...r, ...patch, status }))
    this.emitter.emit({ type: 'status', roomId: run.room.id, status })
  }

  private async loadRoster(room: Room): Promise<{ roster: Persona[]; personas: Map<string, Persona> }> {
    const all = await this.deps.data.listPersonas()
    const personas = new Map(all.map((p) => [p.id, p]))
    const roster = room.personaIds.map((id) => personas.get(id)).filter((p): p is Persona => !!p)
    if (roster.length === 0) throw new Error('房间阵容为空，或阵容里的岗位都已被删除')
    return { roster, personas }
  }

  private async runTurn(room: Room, turn: Turn, spoken: Map<string, number>, summary?: TurnSummary): Promise<Turn> {
    let loaded: Awaited<ReturnType<RoomEngine['loadRoster']>>
    try {
      loaded = await this.loadRoster(room)
    } catch (e) {
      this.starting.delete(room.id)
      throw e
    }
    const { roster, personas } = loaded
    const abort = new AbortController()
    let resolveDone!: () => void
    const done = new Promise<void>((r) => (resolveDone = r))
    const run: RunState = {
      room,
      turn,
      roster,
      personas,
      abort,
      paused: false,
      pauseWaiters: [],
      stopRequested: false,
      convergeRequested: false,
      spoken,
      summary,
      speakSteps: turn.steps,
      consecutiveFailures: 0,
      done,
    }
    this.runs.set(room.id, run)
    // 运行态已登记，开始阶段的占位可以撤了（本轮结束时 isRunning 立即为 false，可以马上开下一轮）
    this.starting.delete(room.id)
    try {
      await this.setStatus(run, 'running', { currentTurnId: turn.id })
      const endReason = await this.loop(run)
      return await this.endTurn(run, endReason)
    } catch (e) {
      this.emitter.emit({ type: 'error', roomId: room.id, error: (e as Error).message })
      return await this.endTurn(run, 'error')
    } finally {
      this.runs.delete(room.id)
      resolveDone()
    }
  }

  /** 按房间模式选调度器：主持人模式需要主持人岗位和主持人提示词，否则退回轮转并告警 */
  private defaultScheduler(room: Room, hasModerator: boolean): Scheduler {
    if (room.mode === 'moderator') {
      const builder = this.deps.prompts.moderator
      if (!builder) this.emitter.emit({ type: 'error', roomId: room.id, error: '没有主持人提示词构造器，改用固定轮转' })
      else if (!hasModerator) this.emitter.emit({ type: 'error', roomId: room.id, error: '房间没有设主持人，改用固定轮转' })
      else
        return createModeratorScheduler({
          buildPrompt: builder,
          renderHistory: (m, p, max) => this.deps.prompts.history(m, p, splitBudget(max).history),
          log: this.log,
        })
    }
    return ({ room: r, roster, state }) => roundRobinDecide(r, roster, state)
  }

  private async waitIfPaused(run: RunState): Promise<void> {
    while (run.paused && !run.stopRequested) {
      await new Promise<void>((r) => run.pauseWaiters.push(r))
    }
  }

  private async buildContext(run: RunState): Promise<PromptContext> {
    return {
      company: await this.deps.data.readCompany(),
      room: { title: run.room.title, topic: run.room.topic, mode: run.room.mode },
      roster: run.roster,
      moderator: run.room.moderatorPersonaId ? run.personas.get(run.room.moderatorPersonaId) : undefined,
      decider: run.room.deciderPersonaId ? run.personas.get(run.room.deciderPersonaId) : undefined,
    }
  }

  /**
   * 本轮历史：本轮全部消息；开新一轮时把上一轮的最后一条进度摘要放在最前面。
   * v0.2：超出滚动层预算时把早期发言折成前情提要（一条 seq 为 0 的系统消息放在最前），只保留之后的原文。
   * v0.3：没挂轮次的你和客人的留言（房间空闲、提取中或进程重启后留下的）按 messagesOfTurn 的规则并入本轮，按 seq 排在一起。
   */
  private async loadHistory(run: RunState): Promise<Message[]> {
    const all = await this.deps.data.readMessages(run.room.id)
    const mine = messagesOfTurn(all, run.turn.id, { includeTrailing: true })
    const lastDigest = [...all].reverse().find((m) => m.kind === 'digest' && m.turnId !== run.turn.id)
    const base = lastDigest ? [lastDigest, ...mine] : mine
    if (this.deps.rollingSummary !== false) await this.maybeFold(run, base)
    const visible = run.summary ? base.filter((m) => m.seq > run.summary!.upToSeq) : base
    return run.summary ? [summaryAsMessage(run.summary), ...visible] : visible
  }

  /** 滚动摘要：最近 6 条原文保留，其余折进前情提要；失败退回直接截断并记日志 */
  private async maybeFold(run: RunState, base: Message[]): Promise<void> {
    const budget = splitBudget(run.room.budget.contextChars).history
    const visible = run.summary ? base.filter((m) => m.seq > run.summary!.upToSeq) : base
    const measure = (ms: Message[]) =>
      this.deps.prompts.history(run.summary ? [summaryAsMessage(run.summary), ...ms] : ms, run.personas, Number.MAX_SAFE_INTEGER).length
    const plan = planFold(visible, measure, budget)
    if (!plan) return
    const lastSeq = plan.fold[plan.fold.length - 1]!.seq
    if (run.foldAttemptSeq === lastSeq) return
    run.foldAttemptSeq = lastSeq
    const foldText = this.deps.prompts.history(plan.fold, run.personas, Number.MAX_SAFE_INTEGER)
    const { system, user } = buildSummaryPrompt({ previous: run.summary?.text, foldText, roomTitle: run.room.title, topic: run.room.topic })
    try {
      const text = clampSummary(await this.deps.llm.chatText(system, user))
      if (!text) throw new Error('模型返回了空的前情提要')
      run.summary = await this.deps.data.saveSummary({
        roomId: run.room.id,
        turnId: run.turn.id,
        upToSeq: lastSeq,
        text,
        updatedAt: this.now().toISOString(),
      })
      this.emitter.emit({ type: 'summary', roomId: run.room.id, turnId: run.turn.id, summary: run.summary })
      this.log(`房间 ${run.room.title}：前情提要已更新，覆盖到第 ${lastSeq} 条`)
    } catch (e) {
      this.log(`滚动摘要失败，本步退回直接截断：${(e as Error).message}`)
    }
  }

  private async loop(run: RunState): Promise<Turn['endReason']> {
    const ctx = await this.buildContext(run)
    const scheduler: Scheduler = this.deps.scheduler ?? this.defaultScheduler(run.room, !!ctx.moderator)

    for (;;) {
      await this.waitIfPaused(run)
      if (run.stopRequested) return 'user_stop'

      const budget = run.room.budget
      if (run.speakSteps + run.turn.moderatorCalls >= budget.maxSteps) return await this.converge(run, ctx, 'budget')
      if (budget.maxTokens !== undefined && run.turn.tokens >= budget.maxTokens) return await this.converge(run, ctx, 'budget')

      const history = await this.loadHistory(run)
      const state: SchedulerState = { speakSteps: run.speakSteps, spoken: run.spoken, convergeRequested: run.convergeRequested }
      const mentionedPersona = !run.convergeRequested
        ? nextMentionedPersona({
            history,
            roster: run.roster,
            spoken: run.spoken,
            maxStepsPerPersona: budget.maxStepsPerPersona,
          })
        : undefined
      let decision: Decision
      if (mentionedPersona) {
        decision = {
          kind: 'speak',
          personaId: mentionedPersona.id,
          instruction: '用户在最新发言中直接 @点名了你，请优先针对用户的提问或观点给出明确回应。',
          viaModerator: false,
        }
      } else {
        try {
          decision = await scheduler({
            room: run.room,
            roster: run.roster,
            state,
            ctx,
            history,
            llm: this.deps.llm,
            signal: run.abort.signal,
          })
        } catch (e) {
          if (run.stopRequested) return 'user_stop'
          this.emitter.emit({ type: 'error', roomId: run.room.id, error: `调度失败，改用轮转：${(e as Error).message}` })
          decision = roundRobinDecide(run.room, run.roster, state)
        }
      }
      if (run.stopRequested) return 'user_stop'
      if (decision.viaModerator) {
        run.turn = { ...run.turn, moderatorCalls: run.turn.moderatorCalls + 1 }
        await this.deps.data.saveTurn(run.turn)
      }

      if (decision.kind === 'converge') return await this.converge(run, ctx, 'converged')

      if (decision.kind === 'ask_user') {
        const moderator = ctx.moderator
        const msg = await this.deps.data.appendMessage(run.room.id, {
          roomId: run.room.id,
          turnId: run.turn.id,
          senderType: 'moderator',
          senderId: moderator?.id,
          senderName: moderator?.name ?? '主持人',
          content: decision.question,
          kind: 'moderator_question',
        })
        this.emitter.emit({ type: 'message', roomId: run.room.id, message: msg })
        run.paused = true
        await this.setStatus(run, 'paused')
        continue
      }

      const persona = run.personas.get(decision.personaId)
      if (!persona) {
        this.emitter.emit({ type: 'error', roomId: run.room.id, error: `调度选了不在阵容里的岗位 ${decision.personaId}，跳过` })
        run.speakSteps += 1
        continue
      }
      const perPersona = run.spoken.get(persona.id) ?? 0
      if (perPersona >= budget.maxStepsPerPersona) {
        // 该岗位已到上限：轮转模式下计为一步跳过，主持人模式下由调度器自己避免
        run.speakSteps += 1
        continue
      }

      const ok = await this.speak(run, ctx, persona, history, decision.instruction)
      if (run.stopRequested) return 'user_stop'
      run.speakSteps += 1
      run.turn = { ...run.turn, steps: run.speakSteps }
      await this.deps.data.saveTurn(run.turn)
      if (ok) {
        run.spoken.set(persona.id, perPersona + 1)
        run.consecutiveFailures = 0
      } else {
        run.consecutiveFailures += 1
        if (run.consecutiveFailures >= this.maxConsecutiveFailures) return 'error'
      }
    }
  }

  /** 一次流式发言；失败重试一次；再失败落一条 failed_step 系统消息并返回 false */
  private async speak(run: RunState, ctx: PromptContext, persona: Persona, history: Message[], instruction?: string): Promise<boolean> {
    const budget = splitBudget(run.room.budget.contextChars)
    let memory: string[] | undefined
    if (this.deps.personaMemory) {
      try {
        const notes = await this.deps.personaMemory({ room: run.room, persona, history })
        memory = notes.length > 0 ? notes : undefined
      } catch (e) {
        this.log(`读取岗位备忘失败，本步不注入：${(e as Error).message}`)
      }
    }
    let system = this.deps.prompts.persona(persona, ctx, { spokenCount: run.spoken.get(persona.id) ?? 0, instruction, memory })
    let refs: KnowledgeRef[] | undefined
    if (this.deps.retrieve) {
      try {
        const r = await this.deps.retrieve({ room: run.room, persona, history, signal: run.abort.signal, maxChars: budget.retrieval })
        if (r?.text) {
          system = `${system}

${r.text}`
          refs = r.refs
        }
      } catch (e) {
        this.log(`知识库检索失败，本步不注入：${(e as Error).message}`)
      }
    }
    let tools: LlmTool[] | undefined
    if (this.deps.toolsFor) {
      try {
        const resolvedTools = await this.deps.toolsFor({ room: run.room, persona, signal: run.abort.signal })
        if (resolvedTools.length > 0) {
          tools = resolvedTools
          system = `${system}\n\n工具使用准则：你配备了只读查证工具（${resolvedTools.map((t) => t.name).join('、')}）。当发言涉及具体代码实现、模块路径、接口定义或外部事实且上下文尚未给出时，请先调用工具核实再给出结论；无需查证时直接发言，不要为了调工具而调工具。`
        }
      } catch (e) {
        this.log(`装配讨论期工具失败，本步不挂载工具：${(e as Error).message}`)
      }
    }
    const historyText = this.deps.prompts.history(history, run.personas, budget.history)
    const { images, model: chosenModel } = await this.resolveVisionPayload(run.room.id, persona.model, history)
    const messages = [{ role: 'user' as const, content: historyText || FIRST_TURN_OPENING }]
    let lastError = ''
    for (let attempt = 0; attempt < 2; attempt++) {
      if (run.stopRequested) return false
      const messageId = this.newId()
      try {
        const result = await this.deps.llm.chatStream({
          system,
          messages,
          ...(images ? { images } : {}),
          ...(tools ? { tools } : {}),
          model: chosenModel,
          temperature: persona.temperature,
          signal: run.abort.signal,
          onDelta: (text) =>
            this.emitter.emit({ type: 'delta', roomId: run.room.id, messageId, senderId: persona.id, senderName: persona.name, text }),
          onToolStart: (info) =>
            this.emitter.emit({
              type: 'tool',
              roomId: run.room.id,
              messageId,
              senderId: persona.id,
              senderName: persona.name,
              phase: 'start',
              toolCallId: info.id,
              toolName: info.name,
              label: info.label,
              argsSummary: info.argsSummary,
            }),
          onToolEnd: (trace) =>
            this.emitter.emit({
              type: 'tool',
              roomId: run.room.id,
              messageId,
              senderId: persona.id,
              senderName: persona.name,
              phase: 'end',
              toolCallId: trace.id,
              toolName: trace.name,
              label: trace.label,
              argsSummary: trace.argsSummary,
              ok: trace.ok,
              durationMs: trace.durationMs,
              resultPreview: trace.resultPreview,
            }),
        })
        if (run.stopRequested) return false
        await this.recordSpeech(run, persona, messageId, result, undefined, refs)
        return true
      } catch (e) {
        if (run.stopRequested) return false
        lastError = (e as Error).message
        this.emitter.emit({
          type: 'error',
          roomId: run.room.id,
          error: `${persona.name} 发言失败${attempt === 0 ? '，重试一次' : ''}：${lastError}`,
        })
        if (attempt === 0 && this.retryDelayMs > 0) await new Promise((r) => setTimeout(r, this.retryDelayMs))
      }
    }
    const failed = await this.deps.data.appendMessage(run.room.id, {
      roomId: run.room.id,
      turnId: run.turn.id,
      senderType: 'system',
      senderName: '系统',
      content: `（${persona.name} 本步失败：${lastError}）`,
      kind: 'failed_step',
    })
    this.emitter.emit({ type: 'message', roomId: run.room.id, message: failed })
    return false
  }

  private async recordSpeech(
    run: RunState,
    persona: Persona,
    messageId: string,
    result: StreamResult,
    kind?: Message['kind'],
    refs?: KnowledgeRef[],
  ): Promise<Message> {
    const tokens = result.usage ? result.usage.prompt + result.usage.completion : Math.ceil(result.text.length / 2)
    run.turn = { ...run.turn, tokens: run.turn.tokens + tokens }
    const msg = await this.deps.data.appendMessage(run.room.id, {
      id: messageId,
      roomId: run.room.id,
      turnId: run.turn.id,
      senderType: 'persona',
      senderId: persona.id,
      senderName: persona.name,
      content: stripSelfLabel(result.text, persona).trim(),
      model: result.model,
      usage: result.usage,
      kind,
      refs: refs && refs.length > 0 ? refs : undefined,
      toolCalls: result.toolCalls && result.toolCalls.length > 0 ? result.toolCalls : undefined,
    })
    this.emitter.emit({ type: 'message', roomId: run.room.id, message: msg })
    return msg
  }

  /** 收敛陈述：拍板人（或主持人）写；没有合适的人就直接结束 */
  private async converge(run: RunState, ctx: PromptContext, reason: Turn['endReason']): Promise<Turn['endReason']> {
    await this.setStatus(run, 'converging')
    const speaker = convergenceSpeaker(run.room, run.roster)
    if (!speaker) return reason
    const history = await this.loadHistory(run)
    const system = this.deps.prompts.convergence(speaker, ctx)
    const historyText = this.deps.prompts.history(history, run.personas, splitBudget(run.room.budget.contextChars).history)
    const { images, model: chosenModel } = await this.resolveVisionPayload(run.room.id, speaker.model, history)
    const messageId = this.newId()
    try {
      const result = await this.deps.llm.chatStream({
        system,
        messages: [{ role: 'user', content: historyText || FIRST_TURN_OPENING }],
        ...(images ? { images } : {}),
        model: chosenModel,
        temperature: speaker.temperature,
        signal: run.abort.signal,
        onDelta: (text) =>
          this.emitter.emit({ type: 'delta', roomId: run.room.id, messageId, senderId: speaker.id, senderName: speaker.name, text }),
      })
      if (run.stopRequested) return 'user_stop'
      await this.recordSpeech(run, speaker, messageId, result, 'convergence')
    } catch (e) {
      if (run.stopRequested) return 'user_stop'
      this.emitter.emit({ type: 'error', roomId: run.room.id, error: `收敛陈述失败：${(e as Error).message}` })
    }
    return reason
  }

  /**
   * 按设置中的 visionModel 组装发送给岗位的消息内容：
   * - 未配 visionModel，或该岗位指定了其它专有模型，或本轮无图片 → 返回纯字符串（[附图：xxx] 已在文本里）；
   * - 配了 visionModel 且该岗位可用（未绑专有模型或专有模型即 visionModel） → 附上最近最多 4 张图片的 base64 image_url。
   */
  private async resolveVisionPayload(
    roomId: string,
    personaModel: string | undefined,
    history: Message[],
  ): Promise<{ images?: ImagePart[]; model: string | undefined }> {
    const visionModel = (await this.deps.visionModel?.())?.trim() || undefined
    if (!visionModel) return { model: personaModel }
    if (personaModel && personaModel !== visionModel) return { model: personaModel }

    const recentAtts: MessageAttachment[] = []
    for (let i = history.length - 1; i >= 0 && recentAtts.length < 4; i--) {
      const atts = history[i]!.attachments
      if (!atts || atts.length === 0) continue
      for (let j = atts.length - 1; j >= 0 && recentAtts.length < 4; j--) {
        recentAtts.push(atts[j]!)
      }
    }
    if (recentAtts.length === 0) return { model: personaModel }
    recentAtts.reverse()

    const images: ImagePart[] = []
    for (const att of recentAtts) {
      const buf = await this.deps.data.readAttachment(roomId, att).catch((err: unknown) => {
        this.log(`读取讨论附图失败（${att.name}）：${(err as Error).message}`)
        return undefined
      })
      if (!buf || buf.byteLength === 0) continue
      images.push({ url: `data:${att.mime};base64,${buf.toString('base64')}` })
    }
    if (images.length === 0) return { model: personaModel }
    return { images, model: personaModel ?? visionModel }
  }

  private async endTurn(run: RunState, endReason: Turn['endReason']): Promise<Turn> {
    run.turn = { ...run.turn, endedAt: this.now().toISOString(), endReason, steps: run.speakSteps }
    await this.deps.data.saveTurn(run.turn)
    await this.setStatus(run, 'ended')
    // 先摘掉运行态再广播结束：收到 turn_end 的人此时看到 isRunning 为 false，可以立刻开下一轮
    this.runs.delete(run.room.id)
    this.emitter.emit({ type: 'turn_end', roomId: run.room.id, turn: run.turn })
    return run.turn
  }
}
