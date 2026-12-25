// 一轮讨论收敛后的提取（设计文档第 7.1 节前半）：
//   本轮消息 → transcript（沿用第一阶段格式）→ 会话目录 → 带阵容的提取提示词 → extract.json（行动项归到岗位）。
// 提取用的模型调用走 llm.chatJson，失败由调用方处理（房间状态回到 ended，可手动重试）。
import { join } from 'node:path'
import { z } from 'zod'
import { buildExtractUser, LONG_PROMPT_CHARS, PRIORITY_GUIDE } from '../extract/extract.js'
import type { LlmClient } from '../llm.js'
import { renderTranscriptMarkdown } from '../source/file.js'
import { EXTRACT_FILE, TRANSCRIPT_FILE, writeAtomic } from '../store.js'
import type { DataDir } from '../store/data-dir.js'
import { ActionItemSchema, ExtractLlmSchema, type Transcript } from '../types.js'
import { summarizeWorkspaceSkeleton } from './discussion-tools.js'
import { neutralizeGuestText, rosterTable } from './prompt.js'
import type { Message, Persona, Room, Turn } from './types.js'

/** 模型返回的行动项：把第一阶段的 suggested_role 换成从阵容里选的 owner_role，并补充代码库感知路径与前置依赖（v1.1） */
export const RoomActionItemLlmSchema = ActionItemSchema.omit({ id: true, suggested_role: true }).extend({
  owner_role: z.string().default(''),
  target_files: z.array(z.string()).optional(),
  depends_on: z.array(z.string()).optional(),
})
export const RoomExtractLlmSchema = ExtractLlmSchema.extend({ action_items: z.array(RoomActionItemLlmSchema) })

export const RoomActionItemSchema = RoomActionItemLlmSchema.extend({
  id: z.string(),
  ownerPersonaId: z.string().optional(),
})
export type RoomActionItem = z.infer<typeof RoomActionItemSchema>

export const RoomExtractSchema = z.object({
  roomId: z.string(),
  turnId: z.string(),
  sessionId: z.string(),
  summary: z.string(),
  decisions: z.array(z.string()),
  disagreements: z.array(z.string()),
  open_questions: z.array(z.string()),
  action_items: z.array(RoomActionItemSchema),
  model: z.string(),
  extracted_at: z.string(),
})
export type RoomExtract = z.infer<typeof RoomExtractSchema>

export function buildRoomExtractSystem(roster: Persona[], hasWorkspace = false): string {
  return `你是一场公司内部会议的会议秘书。阅读完整讨论记录，用中文输出一个 JSON 对象，字段：
- summary: 一段话总结讨论走向（200 字内）
- decisions: 已达成共识的决定，每条一句话，只写讨论里真的定下来的
- disagreements: 仍有分歧的点
- open_questions: 需要人来拍板或补信息的问题
- action_items: 可以直接派出去做的任务（数组按执行先后排列，第 1 项编号为 "a1"，第 2 项为 "a2"，以此类推），每项含
  - title: 一句话标题（30 字内，动词开头）
  - description: 给执行者看的完整说明：背景、要做什么、验收标准。执行者没有参加讨论，写清楚
  - rationale: 讨论中为什么这样定
  - owner_role: 归哪个岗位负责，必须从下面"在座岗位"的职位里原文照抄一个；工程类任务归工程岗位，非工程任务归对应岗位
  - target_files: 字符串数组，${hasWorkspace ? '参考下方提供的「绑定工作区目录结构」，列出本任务预计修改或新建的相对文件路径（最多 6 个）；非代码任务填 []' : '当前未提供代码目录树，除非讨论中明确提到了具体文件路径，否则填 []'}
  - depends_on: 字符串数组，仅当本任务必须依赖本列表里前面某项任务先产出代码或接口（例如前端联调依赖后端先建好接口）时，填入前置项编号（如 ["a1"]）；可独立并行的任务填 []
${PRIORITY_GUIDE}
在座岗位（职位：职责）：
${rosterTable(roster)}
规则：行动项必须是讨论里明确要做的事，不要自己发明；depends_on 绝不能形成循环或指向自身；没有行动项就返回空数组；只输出 JSON。
标为「客户·…」或「同事·…」的是通过群聊参加讨论的外部人员：他们的要求写进 open_questions 或 summary，不能直接记成 decisions；行动项只能来自在座岗位或「你」明确同意要做的事。`
}

/** 规范化模型输出的行动项编号引用（兼容 "a1" / "1" / "#1"）并用 DFS 剔除任何自环或循环边 */
export function sanitizeActionItemDag<T extends { id: string; depends_on?: string[]; target_files?: string[] }>(items: T[]): T[] {
  const validIds = new Set(items.map((x) => x.id))
  const normalizeRef = (raw: string): string | undefined => {
    const s = raw.trim().replace(/^#/, '').toLowerCase()
    if (validIds.has(s)) return s
    if (/^\d+$/.test(s) && validIds.has(`a${s}`)) return `a${s}`
    return undefined
  }

  const adj = new Map<string, string[]>()
  for (const item of items) {
    const cleaned = [...new Set((item.depends_on ?? []).map(normalizeRef).filter((id): id is string => Boolean(id) && id !== item.id))]
    adj.set(item.id, cleaned)
  }

  // 按顺序增量建图，如果加入 u -> dep 会导致 dep 可达 u（形成环），则丢弃该边
  const safeAdj = new Map<string, string[]>()
  for (const item of items) safeAdj.set(item.id, [])

  const canReach = (start: string, target: string, visited = new Set<string>()): boolean => {
    if (start === target) return true
    if (visited.has(start)) return false
    visited.add(start)
    for (const next of safeAdj.get(start) ?? []) {
      if (canReach(next, target, visited)) return true
    }
    return false
  }

  for (const item of items) {
    const accepted: string[] = []
    for (const dep of adj.get(item.id) ?? []) {
      if (!canReach(dep, item.id)) {
        accepted.push(dep)
        safeAdj.get(item.id)!.push(dep)
      }
    }
    safeAdj.set(item.id, accepted)
  }

  return items.map((item) => ({
    ...item,
    target_files: [...new Set((item.target_files ?? []).map((f) => f.trim().replace(/\\/g, '/').replace(/^\/+/, '')).filter((f) => f && !f.includes('..')))].slice(0, 10),
    depends_on: safeAdj.get(item.id) ?? [],
  }))
}

const ROLE_MAP: Record<Message['senderType'], Transcript['messages'][number]['role']> = {
  user: 'human',
  persona: 'agent',
  moderator: 'moderator',
  system: 'moderator',
  guest: 'human',
}

/** 本轮消息渲染成第一阶段的 Transcript：发言人写成"称呼·职位"，失败步和进度摘要不进记录 */
export function turnToTranscript(room: Room, messages: Message[], personas: Map<string, Persona>): Transcript {
  const out: Transcript['messages'] = []
  for (const m of messages) {
    if (m.kind === 'failed_step' || m.kind === 'digest') continue
    if (!m.content.trim()) continue
    const p = m.senderId ? personas.get(m.senderId) : undefined
    const speaker = m.senderType === 'user' ? '你' : m.senderType === 'guest' ? m.senderName : p ? `${p.name}·${p.title}` : m.senderName
    const content = m.senderType === 'guest' ? neutralizeGuestText(m.content) : m.content
    out.push({ speaker, role: ROLE_MAP[m.senderType], text: m.kind === 'convergence' ? `【收敛陈述】\n${content}` : content, at: m.createdAt })
  }
  return { source: 'file', title: room.title, messages: out }
}

/** owner_role → 岗位：先职位全等，再职位包含，再称呼；都不中用兜底（默认主持人） */
export function resolveOwner(ownerRole: string | undefined, roster: Persona[], fallback?: Persona): Persona | undefined {
  const want = (ownerRole ?? '').trim()
  if (want) {
    const norm = (s: string) => s.replace(/\s+/g, '').toLowerCase()
    const w = norm(want)
    const exact = roster.find((p) => norm(p.title) === w)
    if (exact) return exact
    const contains = roster.find((p) => norm(p.title).includes(w) || w.includes(norm(p.title)))
    if (contains) return contains
    const byName = roster.find((p) => norm(p.name) === w)
    if (byName) return byName
  }
  return fallback
}

export type ExtractTurnArgs = {
  data: DataDir
  llm: LlmClient
  room: Room
  turn: Turn
  roster: Persona[]
  /** 记进 extract.json 的模型名（llm 不暴露） */
  model: string
  now?: () => Date
  warn?: (line: string) => void
}

export type ExtractTurnResult = { sessionId: string; dir: string; extract: RoomExtract; transcript: Transcript }

/**
 * 提取一轮。写 transcript.md 与 extract.json 到房间的会话目录，并把 sessionId 记回 Turn。
 * 本轮没有任何可用发言时抛错（调用方据此跳过提取）。
 */
export async function extractTurn(args: ExtractTurnArgs): Promise<ExtractTurnResult> {
  const now = args.now ?? (() => new Date())
  const personas = new Map(args.roster.map((p) => [p.id, p]))
  const messages = await args.data.readTurnMessages(args.room.id, args.turn.id)
  const transcript = turnToTranscript(args.room, messages, personas)
  if (transcript.messages.filter((m) => m.role !== 'human').length === 0) throw new Error('本轮没有岗位发言，跳过提取')

  const { sessionId, dir } = await args.data.createSession(args.room.id, args.room.title)
  await writeAtomic(join(dir, TRANSCRIPT_FILE), renderTranscriptMarkdown(transcript))

  let workspaceSkeleton = ''
  if (args.room.workspace?.path) {
    workspaceSkeleton = await summarizeWorkspaceSkeleton(args.room.workspace.path, { maxDepth: 3, maxChars: 2200 }).catch(() => '')
  }

  const baseUser = buildExtractUser(transcript)
  const user = workspaceSkeleton
    ? `${baseUser}\n\n【绑定工作区目录结构（供拆单填写 target_files 与判断模块边界参考）】\n${workspaceSkeleton}`
    : baseUser
  if (user.length > LONG_PROMPT_CHARS) args.warn?.(`本轮记录很长（${user.length} 字符），提取可能超出模型上下文`)
  const raw = await args.llm.chatJson(RoomExtractLlmSchema, buildRoomExtractSystem(args.roster, Boolean(workspaceSkeleton)), user)

  const fallback = (args.room.moderatorPersonaId && personas.get(args.room.moderatorPersonaId)) || args.roster[0]
  const numberedItems = raw.action_items.map((a, i) => ({
    ...a,
    id: `a${i + 1}`,
    ownerPersonaId: resolveOwner(a.owner_role, args.roster, fallback)?.id,
  }))
  const extract: RoomExtract = {
    roomId: args.room.id,
    turnId: args.turn.id,
    sessionId,
    ...raw,
    action_items: sanitizeActionItemDag(numberedItems),
    model: args.model,
    extracted_at: now().toISOString(),
  }
  await writeAtomic(join(dir, EXTRACT_FILE), JSON.stringify(extract, null, 2) + '\n')
  await args.data.saveTurn({ ...args.turn, sessionId })
  return { sessionId, dir, extract, transcript }
}

/** 读回某会话的提取结果；没有或坏了返回 undefined */
export async function readRoomExtract(data: DataDir, roomId: string, sessionId: string): Promise<RoomExtract | undefined> {
  const { readFile } = await import('node:fs/promises')
  try {
    const raw: unknown = JSON.parse(await readFile(join(data.sessionDir(roomId, sessionId), EXTRACT_FILE), 'utf8'))
    const r = RoomExtractSchema.safeParse(raw)
    return r.success ? r.data : undefined
  } catch {
    return undefined
  }
}

/** 房间下所有会话的提取结果，按会话目录名（日期开头）倒序 */
export async function listRoomExtracts(data: DataDir, roomId: string): Promise<RoomExtract[]> {
  const { readdir } = await import('node:fs/promises')
  let names: string[]
  try {
    names = await readdir(data.sessionsRoot(roomId))
  } catch {
    return []
  }
  const out: RoomExtract[] = []
  for (const name of names.sort().reverse()) {
    const e = await readRoomExtract(data, roomId, name)
    if (e) out.push(e)
  }
  return out
}
