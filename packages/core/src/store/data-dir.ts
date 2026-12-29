// 一家公司的数据目录（v0.1 设计第 5 节；v0.2 起每家公司一个，位于 companies/<id>/）。全部是本机文件：
//   profile.md                      公司档案（v0.1 叫 company.md，迁移时改名）
//   personas/<id>.json  templates/<id>.json
//   rooms/<roomId>/room.json        房间（整体原子重写）
//   rooms/<roomId>/messages.jsonl   消息，追加写，seq 单调递增
//   rooms/<roomId>/turns.jsonl      每轮的快照，追加写，同 id 以最后一条为准
//   rooms/<roomId>/sessions/<sessionId>/   一轮收敛后的产物（沿用第一阶段的会话目录）
// 坏掉的 JSON 行跳过并通过 warn 报出来，不让一条坏数据拖死整个房间。
import { randomUUID } from 'node:crypto'
import { appendFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import {
  ALLOWED_IMAGE_MIMES,
  CompanySettingsSchema,
  MAX_ATTACHMENT_BYTES,
  MessageAttachmentSchema,
  MessageSchema,
  NewMessageSchema,
  PersonaSchema,
  RoomSchema,
  TeamTemplateSchema,
  TurnSchema,
  TurnSummarySchema,
  type AllowedImageMime,
  type CompanySettings,
  type Message,
  type MessageAttachment,
  type NewMessage,
  type Persona,
  type Room,
  type TeamTemplate,
  type Turn,
  type TurnSummary,
} from '../engine/types.js'
import { createSessionDir, writeAtomic } from '../store.js'
import { messagesOfTurn } from '../engine/turn-messages.js'

export type DataDirOptions = {
  /** 坏行、坏文件的告警出口；默认 console.warn */
  warn?: (message: string) => void
  now?: () => Date
  newId?: () => string
  /** 最多在内存中缓存多少个最近活跃房间的消息流（LRU，默认 64） */
  maxCachedRooms?: number
}

const DEFAULT_MAX_CACHED_ROOMS = 64

function cloneRoom(r: Room): Room {
  return {
    ...r,
    personaIds: [...r.personaIds],
    budget: { ...r.budget },
    ...(r.workspace ? { workspace: { ...r.workspace } } : {}),
    ...(r.forkedFrom ? { forkedFrom: { ...r.forkedFrom } } : {}),
  }
}

function cloneMessage(m: Message): Message {
  return {
    ...m,
    ...(m.usage ? { usage: { ...m.usage } } : {}),
    ...(m.refs ? { refs: m.refs.map((x) => ({ ...x })) } : {}),
    ...(m.origin ? { origin: { ...m.origin } } : {}),
    ...(m.attachments ? { attachments: m.attachments.map((x) => ({ ...x })) } : {}),
    ...(m.toolCalls ? { toolCalls: m.toolCalls.map((x) => ({ ...x })) } : {}),
  }
}

const PROFILE_FILE = 'profile.md'
const ROOM_FILE = 'room.json'
const MESSAGES_FILE = 'messages.jsonl'
const TURNS_FILE = 'turns.jsonl'

function isEnoent(e: unknown): boolean {
  return (e as NodeJS.ErrnoException)?.code === 'ENOENT'
}

export class DataDir {
  private readonly warn: (message: string) => void
  private readonly now: () => Date
  private readonly newId: () => string
  /** 每个房间的最新 seq；首次访问时从文件里读 */
  private readonly lastSeq = new Map<string, number>()
  /** 每个房间的追加串行化，保证并发 append 时 seq 不重不乱 */
  private readonly appendChains = new Map<string, Promise<unknown>>()
  /** 每个房间 room.json 写入的串行化 */
  private readonly roomChains = new Map<string, Promise<unknown>>()
  /** 房间元数据内存缓存，消除高频 overview 与引擎轮询重复读盘 */
  private readonly roomCache = new Map<string, Room>()
  private roomsListLoaded = false
  /** 最近活跃房间的消息流 LRU 内存缓存 */
  private readonly maxCachedRooms: number
  private readonly messagesCache = new Map<string, Message[]>()
  private readonly messageLoads = new Map<string, Promise<Message[]>>()

  /** 绝对路径：子进程（agent）的 cwd 是工作区，传给它的文件路径必须不依赖服务进程的 cwd */
  readonly root: string

  constructor(root: string, opts: DataDirOptions = {}) {
    this.root = resolve(root)
    this.warn = opts.warn ?? ((m) => console.warn(m))
    this.now = opts.now ?? (() => new Date())
    this.newId = opts.newId ?? (() => randomUUID())
    this.maxCachedRooms = Math.max(1, opts.maxCachedRooms ?? DEFAULT_MAX_CACHED_ROOMS)
  }

  /** 当前处于消息 LRU 缓存中的房间 ID（按最近最少使用 → 最近刚使用排列，供诊断与单测核验） */
  cachedMessageRoomIds(): string[] {
    return [...this.messagesCache.keys()]
  }

  async init(): Promise<void> {
    await mkdir(join(this.root, 'personas'), { recursive: true })
    await mkdir(join(this.root, 'templates'), { recursive: true })
    await mkdir(join(this.root, 'rooms'), { recursive: true })
  }

  // ---------- 公司档案 ----------

  async readProfile(): Promise<string> {
    try {
      return await readFile(join(this.root, PROFILE_FILE), 'utf8')
    } catch (e) {
      if (isEnoent(e)) return ''
      throw e
    }
  }

  async writeProfile(text: string): Promise<void> {
    await mkdir(this.root, { recursive: true })
    await writeAtomic(join(this.root, PROFILE_FILE), text)
  }

  /** @deprecated 用 readProfile；v0.1 的名字，留一版 */
  readCompany(): Promise<string> {
    return this.readProfile()
  }
  /** @deprecated 用 writeProfile */
  writeCompany(text: string): Promise<void> {
    return this.writeProfile(text)
  }

  // ---------- 公司级设置 ----------

  async readSettings(): Promise<CompanySettings> {
    try {
      const raw: unknown = JSON.parse(await readFile(join(this.root, 'settings.json'), 'utf8'))
      const r = CompanySettingsSchema.safeParse(raw)
      if (r.success) return r.data
      this.warn(`公司 settings.json 不合法，按默认值处理：${z.prettifyError(r.error).split('\n')[0]}`)
    } catch (e) {
      if (!isEnoent(e)) throw e
    }
    return CompanySettingsSchema.parse({})
  }

  async writeSettings(next: CompanySettings): Promise<CompanySettings> {
    const parsed = CompanySettingsSchema.parse(next)
    await mkdir(this.root, { recursive: true })
    await writeAtomic(join(this.root, 'settings.json'), JSON.stringify(parsed, null, 2) + '\n')
    return parsed
  }

  // ---------- 岗位备忘（personas/<id>.memory.md，Markdown 列表，用户可编辑） ----------

  personaMemoryFile(personaId: string): string {
    return join(this.root, 'personas', `${personaId}.memory.md`)
  }

  async readPersonaMemory(personaId: string): Promise<string> {
    try {
      return await readFile(this.personaMemoryFile(personaId), 'utf8')
    } catch (e) {
      if (isEnoent(e)) return ''
      throw e
    }
  }

  async writePersonaMemory(personaId: string, text: string): Promise<void> {
    await mkdir(join(this.root, 'personas'), { recursive: true })
    if (text.trim().length === 0) {
      await rm(this.personaMemoryFile(personaId), { force: true })
      return
    }
    await writeAtomic(this.personaMemoryFile(personaId), text)
  }

  // ---------- 岗位 / 模板（同一套 JSON 文件夹 CRUD） ----------

  private async listJsonDir<T>(dir: string, schema: z.ZodType<T>, label: string): Promise<T[]> {
    let names: string[]
    try {
      names = await readdir(join(this.root, dir))
    } catch (e) {
      if (isEnoent(e)) return []
      throw e
    }
    const out: T[] = []
    for (const name of names.filter((n) => n.endsWith('.json')).sort()) {
      const file = join(this.root, dir, name)
      try {
        const parsed = schema.safeParse(JSON.parse(await readFile(file, 'utf8')))
        if (parsed.success) out.push(parsed.data)
        else this.warn(`${label} ${name} 不合法，已跳过：${z.prettifyError(parsed.error).split('\n')[0]}`)
      } catch (e) {
        this.warn(`${label} ${name} 读取失败，已跳过：${(e as Error).message}`)
      }
    }
    return out
  }

  private async getJson<T>(dir: string, id: string, schema: z.ZodType<T>): Promise<T | undefined> {
    try {
      return schema.parse(JSON.parse(await readFile(join(this.root, dir, `${id}.json`), 'utf8')))
    } catch (e) {
      if (isEnoent(e)) return undefined
      throw e
    }
  }

  private async saveJson<T extends { id: string }>(dir: string, value: T, schema: z.ZodType<T>, label: string): Promise<T> {
    const r = schema.safeParse(value)
    if (!r.success) throw new Error(`${label}不合法：\n${z.prettifyError(r.error)}`)
    await mkdir(join(this.root, dir), { recursive: true })
    await writeAtomic(join(this.root, dir, `${r.data.id}.json`), JSON.stringify(r.data, null, 2) + '\n')
    return r.data
  }

  private async deleteJson(dir: string, id: string): Promise<boolean> {
    try {
      await rm(join(this.root, dir, `${id}.json`))
      return true
    } catch (e) {
      if (isEnoent(e)) return false
      throw e
    }
  }

  listPersonas(): Promise<Persona[]> {
    return this.listJsonDir('personas', PersonaSchema, '岗位')
  }
  getPersona(id: string): Promise<Persona | undefined> {
    return this.getJson('personas', id, PersonaSchema)
  }
  savePersona(p: Persona): Promise<Persona> {
    return this.saveJson('personas', p, PersonaSchema, '岗位')
  }
  async deletePersona(id: string): Promise<boolean> {
    const ok = await this.deleteJson('personas', id)
    if (ok) await rm(this.personaMemoryFile(id), { force: true })
    return ok
  }

  listTemplates(): Promise<TeamTemplate[]> {
    return this.listJsonDir('templates', TeamTemplateSchema, '团队模板')
  }
  getTemplate(id: string): Promise<TeamTemplate | undefined> {
    return this.getJson('templates', id, TeamTemplateSchema)
  }
  saveTemplate(t: TeamTemplate): Promise<TeamTemplate> {
    return this.saveJson('templates', t, TeamTemplateSchema, '团队模板')
  }
  deleteTemplate(id: string): Promise<boolean> {
    return this.deleteJson('templates', id)
  }

  // ---------- 房间 ----------

  roomDir(roomId: string): string {
    return join(this.root, 'rooms', roomId)
  }

  async listRooms(): Promise<Room[]> {
    if (this.roomsListLoaded) {
      return [...this.roomCache.values()]
        .map(cloneRoom)
        .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))
    }
    let names: string[]
    try {
      names = await readdir(join(this.root, 'rooms'))
    } catch (e) {
      if (isEnoent(e)) return []
      throw e
    }
    const rooms: Room[] = []
    for (const name of names) {
      const room = await this.getRoom(name).catch((e: Error) => {
        this.warn(`房间 ${name} 读取失败，已跳过：${e.message}`)
        return undefined
      })
      if (room) rooms.push(room)
    }
    this.roomsListLoaded = true
    return rooms.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))
  }

  async getRoom(roomId: string): Promise<Room | undefined> {
    const cached = this.roomCache.get(roomId)
    if (cached) return cloneRoom(cached)
    try {
      const raw: unknown = JSON.parse(await readFile(join(this.roomDir(roomId), ROOM_FILE), 'utf8'))
      const r = RoomSchema.safeParse(raw)
      if (!r.success) throw new Error(`room.json 不合法：${z.prettifyError(r.error).split('\n')[0]}`)
      this.roomCache.set(roomId, cloneRoom(r.data))
      return cloneRoom(r.data)
    } catch (e) {
      if (isEnoent(e)) return undefined
      throw e
    }
  }

  /** 同一房间的 room.json 写入串行化：引擎的状态切换和接口的编辑可能并发 */
  private serializeRoom<T>(roomId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.roomChains.get(roomId) ?? Promise.resolve()
    const next = prev.then(fn, fn)
    this.roomChains.set(
      roomId,
      next.then(
        () => undefined,
        () => undefined,
      ),
    )
    return next
  }

  saveRoom(room: Room): Promise<Room> {
    const r = RoomSchema.safeParse(room)
    if (!r.success) return Promise.reject(new Error(`房间不合法：\n${z.prettifyError(r.error)}`))
    return this.serializeRoom(r.data.id, async () => {
      await mkdir(this.roomDir(r.data.id), { recursive: true })
      await writeAtomic(join(this.roomDir(r.data.id), ROOM_FILE), JSON.stringify(r.data, null, 2) + '\n')
      this.roomCache.set(r.data.id, cloneRoom(r.data))
      return cloneRoom(r.data)
    })
  }

  /** 读-改-写，updatedAt 自动更新；与其他写入串行，不会丢更新 */
  updateRoom(roomId: string, fn: (room: Room) => Room): Promise<Room> {
    return this.serializeRoom(roomId, async () => {
      const cur = await this.getRoom(roomId)
      if (!cur) throw new Error(`房间不存在：${roomId}`)
      const r = RoomSchema.safeParse({ ...fn(cur), updatedAt: this.now().toISOString() })
      if (!r.success) throw new Error(`房间不合法：\n${z.prettifyError(r.error)}`)
      await writeAtomic(join(this.roomDir(roomId), ROOM_FILE), JSON.stringify(r.data, null, 2) + '\n')
      this.roomCache.set(roomId, cloneRoom(r.data))
      return cloneRoom(r.data)
    })
  }

  async deleteRoom(roomId: string): Promise<boolean> {
    const exists =
      this.roomCache.has(roomId) ||
      (await stat(this.roomDir(roomId)).then(
        () => true,
        () => false,
      ))
    if (!exists) return false
    await rm(this.roomDir(roomId), { recursive: true, force: true })
    this.roomCache.delete(roomId)
    this.messagesCache.delete(roomId)
    this.messageLoads.delete(roomId)
    this.lastSeq.delete(roomId)
    this.appendChains.delete(roomId)
    return true
  }

  /**
   * 从源房间任意历史轮次或消息序号分叉克隆出一间平行讨论室（v1.3）：
   * 完整继承阵容、主持人、拍板人、模式、预算、工作区及截至分叉点的消息、轮次、前情提要与图片附件，
   * 并可选追加一条创始人的新分支假设引导发言。
   */
  async forkRoom(
    sourceRoomId: string,
    opts: {
      title?: string
      topic?: string
      upToTurnId?: string
      upToSeq?: number
      branchNote?: string
    } = {},
  ): Promise<Room> {
    const src = await this.getRoom(sourceRoomId)
    if (!src) throw new Error(`源房间不存在：${sourceRoomId}`)
    const [allMsgs, allTurns, allSummaries] = await Promise.all([
      this.readMessages(sourceRoomId),
      this.listTurns(sourceRoomId),
      this.listSummaries(sourceRoomId),
    ])

    let cutoffSeq: number
    if (opts.upToSeq !== undefined) {
      cutoffSeq = Math.max(0, Math.floor(opts.upToSeq))
    } else if (opts.upToTurnId) {
      const targetTurn = allTurns.find((t) => t.id === opts.upToTurnId)
      if (!targetTurn) throw new Error(`指定的分叉轮次不存在：${opts.upToTurnId}`)
      const turnMsgs = messagesOfTurn(allMsgs, targetTurn.id, { includeTrailing: false })
      if (turnMsgs.length > 0) {
        cutoffSeq = turnMsgs[turnMsgs.length - 1]!.seq
      } else {
        const before = allMsgs.filter((m) => m.createdAt <= (targetTurn.endedAt ?? targetTurn.startedAt))
        cutoffSeq = before.at(-1)?.seq ?? 0
      }
    } else {
      cutoffSeq = allMsgs.at(-1)?.seq ?? 0
    }

    const keptMsgs = allMsgs.filter((m) => m.seq <= cutoffSeq && m.kind !== 'failed_step')
    const actualUpToSeq = keptMsgs.at(-1)?.seq ?? 0
    const stamp = this.now().toISOString()
    const newRoomId = this.newId()
    const title = opts.title?.trim() || `${src.title} · 分叉推演`
    const topic = opts.topic !== undefined ? opts.topic : src.topic

    const newRoom = await this.saveRoom(
      RoomSchema.parse({
        id: newRoomId,
        title,
        topic,
        personaIds: [...src.personaIds],
        ...(src.moderatorPersonaId ? { moderatorPersonaId: src.moderatorPersonaId } : {}),
        ...(src.deciderPersonaId ? { deciderPersonaId: src.deciderPersonaId } : {}),
        mode: src.mode,
        budget: { ...src.budget },
        status: 'idle',
        ...(src.workspace ? { workspace: { ...src.workspace } } : {}),
        forkedFrom: {
          roomId: src.id,
          roomTitle: src.title,
          ...(opts.upToTurnId ? { upToTurnId: opts.upToTurnId } : {}),
          upToSeq: actualUpToSeq,
        },
        createdAt: stamp,
        updatedAt: stamp,
      }),
    )

    if (keptMsgs.length > 0) {
      await this.restoreMessages(
        newRoomId,
        keptMsgs.map((m) => ({ ...m, roomId: newRoomId })),
      )
    }

    // 复制分叉点覆盖到的历史轮次与前情提要
    const referencedTurnIds = new Set(keptMsgs.map((m) => m.turnId).filter((id): id is string => Boolean(id)))
    for (const t of allTurns) {
      if (!referencedTurnIds.has(t.id)) continue
      await this.saveTurn({
        ...t,
        roomId: newRoomId,
        endedAt: t.endedAt ?? stamp,
        endReason: t.endReason ?? 'user_stop',
        sessionId: undefined,
      })
    }
    for (const s of allSummaries) {
      if (s.upToSeq <= actualUpToSeq && referencedTurnIds.has(s.turnId)) {
        await this.saveSummary({ ...s, roomId: newRoomId })
      }
    }

    // 复制分叉历史消息中引用的图片附件，确保多模态上下文完整可阅
    const copiedAttIds = new Set<string>()
    for (const m of keptMsgs) {
      for (const att of m.attachments ?? []) {
        if (copiedAttIds.has(att.id)) continue
        copiedAttIds.add(att.id)
        const buf = await this.readAttachment(sourceRoomId, att)
        if (buf) {
          await this.saveAttachment(newRoomId, {
            id: att.id,
            name: att.name,
            mime: att.mime,
            data: buf,
          })
        }
      }
    }

    if (opts.branchNote?.trim()) {
      await this.appendMessage(newRoomId, {
        roomId: newRoomId,
        senderType: 'user',
        senderName: '你',
        content: opts.branchNote.trim(),
      })
    }

    return (await this.getRoom(newRoomId)) ?? newRoom
  }

  // ---------- 消息 ----------

  private async readJsonl<T>(file: string, schema: z.ZodType<T>, label: string): Promise<T[]> {
    let text: string
    try {
      text = await readFile(file, 'utf8')
    } catch (e) {
      if (isEnoent(e)) return []
      throw e
    }
    const out: T[] = []
    const lines = text.split('\n')
    lines.forEach((line, i) => {
      const trimmed = line.trim()
      if (!trimmed) return
      try {
        const r = schema.safeParse(JSON.parse(trimmed))
        if (r.success) out.push(r.data)
        else this.warn(`${label} 第 ${i + 1} 行不合法，已跳过：${z.prettifyError(r.error).split('\n')[0]}`)
      } catch {
        this.warn(`${label} 第 ${i + 1} 行不是 JSON，已跳过`)
      }
    })
    return out
  }

  private touchMessagesCache(roomId: string, list: Message[]): void {
    if (this.messagesCache.has(roomId)) {
      this.messagesCache.delete(roomId)
    } else if (this.messagesCache.size >= this.maxCachedRooms) {
      const oldest = this.messagesCache.keys().next().value
      if (oldest !== undefined) this.messagesCache.delete(oldest)
    }
    this.messagesCache.set(roomId, list)
  }

  private async loadMessagesCached(roomId: string): Promise<Message[]> {
    const hit = this.messagesCache.get(roomId)
    if (hit) {
      this.touchMessagesCache(roomId, hit)
      return hit
    }
    const inflight = this.messageLoads.get(roomId)
    if (inflight) return inflight
    const loadPromise = (async () => {
      try {
        const all = await this.readJsonl(join(this.roomDir(roomId), MESSAGES_FILE), MessageSchema, `messages.jsonl(${roomId})`)
        all.sort((a, b) => a.seq - b.seq)
        const existing = this.messagesCache.get(roomId)
        if (existing) return existing
        const last = all.length > 0 ? all[all.length - 1]!.seq : 0
        if (!this.lastSeq.has(roomId)) this.lastSeq.set(roomId, last)
        this.touchMessagesCache(roomId, all)
        return all
      } finally {
        this.messageLoads.delete(roomId)
      }
    })()
    this.messageLoads.set(roomId, loadPromise)
    return loadPromise
  }

  private async ensureLastSeq(roomId: string): Promise<number> {
    const cached = this.lastSeq.get(roomId)
    if (cached !== undefined) return cached
    const all = await this.loadMessagesCached(roomId)
    const last = all.length > 0 ? all[all.length - 1]!.seq : 0
    this.lastSeq.set(roomId, last)
    return last
  }

  /** 追加一条消息，补 seq / id / createdAt；同房间并发调用按到达顺序串行 */
  appendMessage(roomId: string, input: NewMessage): Promise<Message> {
    const prev = this.appendChains.get(roomId) ?? Promise.resolve()
    const next = prev.then(async () => {
      const parsedInput = NewMessageSchema.safeParse(input)
      if (!parsedInput.success) throw new Error(`消息不合法：\n${z.prettifyError(parsedInput.error)}`)
      const seq = (await this.ensureLastSeq(roomId)) + 1
      const msg: Message = MessageSchema.parse({
        ...parsedInput.data,
        id: parsedInput.data.id ?? this.newId(),
        createdAt: parsedInput.data.createdAt ?? this.now().toISOString(),
        seq,
      })
      await mkdir(this.roomDir(roomId), { recursive: true })
      await appendFile(join(this.roomDir(roomId), MESSAGES_FILE), JSON.stringify(msg) + '\n', 'utf8')
      this.lastSeq.set(roomId, seq)
      const cached = this.messagesCache.get(roomId)
      if (cached) {
        cached.push(cloneMessage(msg))
        this.touchMessagesCache(roomId, cached)
      }
      return cloneMessage(msg)
    })
    // 链上的失败不影响后来者
    this.appendChains.set(
      roomId,
      next.then(
        () => undefined,
        () => undefined,
      ),
    )
    return next
  }

  /** afterSeq 之后的消息（不含 afterSeq），按 seq 升序 */
  async readMessages(roomId: string, afterSeq = 0, limit?: number): Promise<Message[]> {
    const all = await this.loadMessagesCached(roomId)
    const filtered = afterSeq > 0 ? all.filter((m) => m.seq > afterSeq) : all
    const sliced = limit !== undefined ? filtered.slice(0, limit) : filtered
    return sliced.map(cloneMessage)
  }

  /** 迁移导入专用：按原 seq 顺序恢复整批房间消息 */
  restoreMessages(roomId: string, messages: Message[]): Promise<void> {
    const prev = this.appendChains.get(roomId) ?? Promise.resolve()
    const next = prev.then(async () => {
      const parsed = messages.map((m) => MessageSchema.parse({ ...m, roomId })).sort((a, b) => a.seq - b.seq)
      await mkdir(this.roomDir(roomId), { recursive: true })
      const content = parsed.length > 0 ? parsed.map((m) => JSON.stringify(m)).join('\n') + '\n' : ''
      await writeAtomic(join(this.roomDir(roomId), MESSAGES_FILE), content)
      const last = parsed.reduce((acc, m) => Math.max(acc, m.seq), 0)
      this.lastSeq.set(roomId, last)
      this.touchMessagesCache(roomId, parsed.map(cloneMessage))
    })
    this.appendChains.set(
      roomId,
      next.then(
        () => undefined,
        () => undefined,
      ),
    )
    return next
  }

  /** 某一轮的全部消息 */
  /** 一轮的消息：带这一轮 turnId 的，加上归属这一轮的没挂轮次的留言（规则见 engine/turn-messages.ts） */
  async readTurnMessages(roomId: string, turnId: string): Promise<Message[]> {
    const turn = await this.getTurn(roomId, turnId)
    return messagesOfTurn(await this.readMessages(roomId), turnId, { includeTrailing: !!turn && !turn.endedAt })
  }

  // ---------- 轮次 ----------

  /** 追加一条 Turn 快照；同 id 的以最后一条为准 */
  async saveTurn(turn: Turn): Promise<Turn> {
    const r = TurnSchema.safeParse(turn)
    if (!r.success) throw new Error(`轮次不合法：\n${z.prettifyError(r.error)}`)
    await mkdir(this.roomDir(r.data.roomId), { recursive: true })
    await appendFile(join(this.roomDir(r.data.roomId), TURNS_FILE), JSON.stringify(r.data) + '\n', 'utf8')
    return r.data
  }

  async listTurns(roomId: string): Promise<Turn[]> {
    const all = await this.readJsonl(join(this.roomDir(roomId), TURNS_FILE), TurnSchema, `turns.jsonl(${roomId})`)
    const byId = new Map<string, Turn>()
    for (const t of all) byId.set(t.id, t)
    return [...byId.values()].sort((a, b) => (a.startedAt < b.startedAt ? -1 : a.startedAt > b.startedAt ? 1 : 0))
  }

  async getTurn(roomId: string, turnId: string): Promise<Turn | undefined> {
    return (await this.listTurns(roomId)).find((t) => t.id === turnId)
  }

  // ---------- 滚动摘要（rooms/<id>/summaries/<turnId>.json） ----------

  async saveSummary(summary: TurnSummary): Promise<TurnSummary> {
    const r = TurnSummarySchema.safeParse(summary)
    if (!r.success) throw new Error(`前情提要不合法：\n${z.prettifyError(r.error)}`)
    const dir = join(this.roomDir(r.data.roomId), 'summaries')
    await mkdir(dir, { recursive: true })
    await writeAtomic(join(dir, `${r.data.turnId}.json`), JSON.stringify(r.data, null, 2) + '\n')
    return r.data
  }

  async getSummary(roomId: string, turnId: string): Promise<TurnSummary | undefined> {
    try {
      const r = TurnSummarySchema.safeParse(JSON.parse(await readFile(join(this.roomDir(roomId), 'summaries', `${turnId}.json`), 'utf8')))
      return r.success ? r.data : undefined
    } catch (e) {
      if (isEnoent(e)) return undefined
      throw e
    }
  }

  async listSummaries(roomId: string): Promise<TurnSummary[]> {
    let names: string[]
    try {
      names = await readdir(join(this.roomDir(roomId), 'summaries'))
    } catch (e) {
      if (isEnoent(e)) return []
      throw e
    }
    const out: TurnSummary[] = []
    for (const name of names.filter((n) => n.endsWith('.json'))) {
      const s = await this.getSummary(roomId, name.slice(0, -5))
      if (s) out.push(s)
    }
    return out.sort((a, b) => (a.updatedAt < b.updatedAt ? -1 : a.updatedAt > b.updatedAt ? 1 : 0))
  }

  // ---------- 会话目录（一轮收敛后的产物） ----------

  sessionsRoot(roomId: string): string {
    return join(this.roomDir(roomId), 'sessions')
  }

  /** 新建会话目录，目录名 `<日期>-<标题 slug>`，重名自动加序号（沿用第一阶段 createSessionDir） */
  async createSession(roomId: string, title: string): Promise<{ sessionId: string; dir: string }> {
    const dir = await createSessionDir(this.sessionsRoot(roomId), title, this.now())
    return { sessionId: dir.slice(this.sessionsRoot(roomId).length + 1), dir }
  }

  sessionDir(roomId: string, sessionId: string): string {
    return join(this.sessionsRoot(roomId), sessionId)
  }

  // ---------- 房间图片附件（rooms/<id>/attachments/<attId>.<ext>） ----------

  attachmentsDir(roomId: string): string {
    return join(this.roomDir(roomId), 'attachments')
  }

  attachmentExt(mime: AllowedImageMime): 'png' | 'jpg' | 'webp' {
    if (mime === 'image/png') return 'png'
    if (mime === 'image/jpeg') return 'jpg'
    return 'webp'
  }

  attachmentFile(roomId: string, att: Pick<MessageAttachment, 'id' | 'mime'>): string {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(att.id) || att.id.includes('..')) {
      throw new Error('附件 ID 不合法')
    }
    return join(this.attachmentsDir(roomId), `${att.id}.${this.attachmentExt(att.mime)}`)
  }

  async saveAttachment(roomId: string, input: { name: string; mime: string; data: Buffer; id?: string }): Promise<MessageAttachment> {
    if (!(ALLOWED_IMAGE_MIMES as readonly string[]).includes(input.mime)) {
      throw new Error('只支持 PNG、JPG、WebP 格式图片')
    }
    if (input.data.byteLength === 0) {
      throw new Error('图片内容不能为空')
    }
    if (input.data.byteLength > MAX_ATTACHMENT_BYTES) {
      throw new Error('单张图片不能超过 5 MB')
    }
    const mime = input.mime as AllowedImageMime
    const cleanName = (input.name.trim().replace(/[/\\:*?"<>|\x00-\x1f]+/g, '_') || `image.${this.attachmentExt(mime)}`).slice(0, 180)
    const id = input.id ?? this.newId().replace(/[^A-Za-z0-9._-]/g, '')
    const meta = MessageAttachmentSchema.parse({
      id,
      name: cleanName,
      mime,
      size: input.data.byteLength,
    })
    const dir = this.attachmentsDir(roomId)
    await mkdir(dir, { recursive: true })
    const target = this.attachmentFile(roomId, meta)
    const tmp = `${target}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`
    await writeFile(tmp, input.data)
    await rename(tmp, target)
    return meta
  }

  async readAttachment(roomId: string, att: Pick<MessageAttachment, 'id' | 'mime'>): Promise<Buffer | undefined> {
    try {
      return await readFile(this.attachmentFile(roomId, att))
    } catch (e) {
      if (isEnoent(e)) return undefined
      throw e
    }
  }

  /** 按附件 ID 在房间内查找（读取图片接口只传 :attId 时用） */
  async findAttachmentById(roomId: string, attId: string): Promise<{ mime: AllowedImageMime; data: Buffer } | undefined> {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(attId) || attId.includes('..')) return undefined
    for (const mime of ALLOWED_IMAGE_MIMES) {
      const buf = await this.readAttachment(roomId, { id: attId, mime })
      if (buf) return { mime, data: buf }
    }
    return undefined
  }
}
