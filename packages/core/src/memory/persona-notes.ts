// 岗位备忘（v0.2 设计 6.3）：每轮提取完成后，对本轮发过言的岗位各提炼 1–3 条"我在这场会里学到或坚持的事"，
// 追加到 personas/<id>.memory.md；开会时按议题做 BM25 检索，取前几条进固定层的"你记得"。
// 文件是人能读的 Markdown 列表，用户可改可删；超过上限时把最早的一批压成一段总结。
import { z } from 'zod'
import { Bm25Index } from '../knowledge/bm25.js'
import type { LlmClient } from '../llm.js'
import type { DataDir } from '../store/data-dir.js'
import type { Message, Persona, Room } from '../engine/types.js'

export const NOTE_MAX_CHARS = 60
export const NOTES_MAX_COUNT = 200
export const NOTES_MAX_CHARS = 20_000
export const NOTES_COMPRESS_BATCH = 50
export const NOTES_INJECT_LIMIT = 5
export const NOTES_INJECT_MAX_CHARS = 600

export type PersonaNote = { date: string; room: string; text: string }

const LINE_RE = /^- \[(\d{4}-\d{2}-\d{2})(?: · (.*?))?\] (.+)$/

/** 解析备忘文件：列表行是条目，其余行（压缩后的总结段）原样保留在 preface 里 */
export function parseNotes(text: string): { preface: string; notes: PersonaNote[] } {
  const notes: PersonaNote[] = []
  const preface: string[] = []
  for (const raw of text.replace(/\r\n/g, '\n').split('\n')) {
    const m = raw.match(LINE_RE)
    if (m) notes.push({ date: m[1]!, room: m[2] ?? '', text: m[3]!.trim() })
    else if (raw.trim()) preface.push(raw)
  }
  return { preface: preface.join('\n'), notes }
}

export function renderNotes(preface: string, notes: PersonaNote[]): string {
  const lines = notes.map((n) => `- [${n.date}${n.room ? ` · ${n.room}` : ''}] ${n.text}`)
  return [preface.trim(), lines.join('\n')].filter((s) => s.length > 0).join('\n\n') + (notes.length > 0 || preface.trim() ? '\n' : '')
}

/** 按议题挑最相关的几条；没有匹配就取最近的 */
export function pickNotes(
  notes: PersonaNote[],
  query: string,
  limit = NOTES_INJECT_LIMIT,
  maxChars = NOTES_INJECT_MAX_CHARS,
): PersonaNote[] {
  if (notes.length === 0) return []
  const index = new Bm25Index()
  notes.forEach((n, i) => index.add({ id: String(i), text: n.text }))
  const hits = index.search(query, limit).map((h) => notes[Number(h.id)]!)
  const chosen = hits.length > 0 ? hits : notes.slice(-limit)
  const out: PersonaNote[] = []
  let used = 0
  for (const n of chosen) {
    const len = [...n.text].length + 16
    if (out.length > 0 && used + len > maxChars) break
    out.push(n)
    used += len
  }
  return out
}

export const NotesLlmSchema = z.object({ notes: z.array(z.string().min(1).max(200)).max(3) })

export function buildNotesPrompt(args: {
  persona: Persona
  room: Pick<Room, 'title' | 'topic'>
  speeches: string[]
  convergence?: string
}): { system: string; user: string } {
  const system = [
    `你是${args.persona.name}（${args.persona.title}）。会议刚结束，请提炼你在这场会里"学到或坚持的事"，供以后开会时提醒自己。`,
    `输出 JSON：{"notes": string[]}，0 到 3 条，每条不超过 ${NOTE_MAX_CHARS} 字，第一人称，具体到这家公司的事实、取舍或立场。`,
    '只写对下次开会有用的：达成的共识、被推翻的判断、需要盯住的风险。寒暄、流程、重复公司档案里已有的内容不要写。',
    '没有值得记的就返回 {"notes": []}。只输出 JSON。',
  ].join('\n')
  const user = [
    `会议：${args.room.title}`,
    `议题：${args.room.topic || '（未填写）'}`,
    '',
    '## 你本场的发言',
    ...args.speeches.map((s, i) => `${i + 1}. ${s}`),
    '',
    '## 收敛陈述',
    args.convergence?.trim() || '（没有）',
  ].join('\n')
  return { system, user }
}

export type PersonaMemoryDeps = {
  data: DataDir
  llm: LlmClient
  now?: () => Date
  log?: (line: string) => void
  /** 公司级开关；默认开 */
  enabled?: () => Promise<boolean> | boolean
}

export class PersonaMemoryService {
  private readonly now: () => Date
  private readonly log: (line: string) => void
  private chain: Promise<unknown> = Promise.resolve()

  constructor(private readonly deps: PersonaMemoryDeps) {
    this.now = deps.now ?? (() => new Date())
    this.log = deps.log ?? (() => {})
  }

  async read(personaId: string): Promise<string> {
    return this.deps.data.readPersonaMemory(personaId)
  }

  async write(personaId: string, text: string): Promise<void> {
    await this.deps.data.writePersonaMemory(personaId, text)
  }

  async clear(personaId: string): Promise<void> {
    await this.deps.data.writePersonaMemory(personaId, '')
  }

  /** 开会时给某岗位挑几条相关备忘 */
  async notesFor(personaId: string, query: string): Promise<string[]> {
    const { notes } = parseNotes(await this.deps.data.readPersonaMemory(personaId))
    return pickNotes(notes, query).map((n) => `${n.text}（${n.date}${n.room ? `，${n.room}` : ''}）`)
  }

  /** 一轮结束后：对本轮发过言的岗位各提炼备忘并追加；串行执行，失败只记日志 */
  afterTurn(args: { room: Room; turnId: string; roster: Persona[]; messages: Message[] }): Promise<void> {
    const step = this.chain.then(async () => {
      if (!(await this.isEnabled())) return
      const mine = args.messages.filter((m) => m.turnId === args.turnId)
      const convergence = [...mine].reverse().find((m) => m.kind === 'convergence')?.content
      const date = this.now().toISOString().slice(0, 10)
      for (const persona of args.roster) {
        const speeches = mine.filter((m) => m.senderType === 'persona' && m.senderId === persona.id && !m.kind).map((m) => m.content)
        if (speeches.length === 0) continue
        try {
          const { system, user } = buildNotesPrompt({ persona, room: args.room, speeches, convergence })
          const out = await this.deps.llm.chatJson(NotesLlmSchema, system, user)
          const notes = out.notes
            .map((t) => t.trim())
            .filter((t) => t.length > 0)
            .map((t) => ([...t].length > NOTE_MAX_CHARS * 2 ? [...t].slice(0, NOTE_MAX_CHARS * 2).join('') + '…' : t))
          if (notes.length === 0) continue
          await this.append(
            persona.id,
            notes.map((text) => ({ date, room: args.room.title, text })),
          )
        } catch (e) {
          this.log(`${persona.name} 的岗位备忘提炼失败：${(e as Error).message}`)
        }
      }
    })
    this.chain = step.then(
      () => undefined,
      () => undefined,
    )
    return step
  }

  /** 追加条目；超过上限时把最早的一批压成一段总结（压缩失败就只丢最早的） */
  async append(personaId: string, incoming: PersonaNote[]): Promise<void> {
    const parsed = parseNotes(await this.deps.data.readPersonaMemory(personaId))
    let { preface, notes } = parsed
    notes = [...notes, ...incoming]
    const totalChars = () => renderNotes(preface, notes).length
    if (notes.length > NOTES_MAX_COUNT || totalChars() > NOTES_MAX_CHARS) {
      const batch = notes.slice(0, NOTES_COMPRESS_BATCH)
      notes = notes.slice(NOTES_COMPRESS_BATCH)
      try {
        const summary = await this.deps.llm.chatText(
          '把下面这些会议备忘压成一段不超过 300 字的总结，保留仍然有效的事实、立场与风险，去掉重复。用中文，只输出总结正文。',
          [preface ? `## 已有总结\n${preface}` : '', '## 要压缩的备忘', ...batch.map((n) => `- [${n.date}] ${n.text}`)]
            .filter(Boolean)
            .join('\n'),
        )
        preface = `> 早期备忘总结（${batch[0]?.date} 至 ${batch.at(-1)?.date}）：${summary.trim().replace(/\s+/g, ' ')}`
      } catch (e) {
        this.log(`岗位备忘压缩失败，丢弃最早 ${batch.length} 条：${(e as Error).message}`)
      }
    }
    await this.deps.data.writePersonaMemory(personaId, renderNotes(preface, notes))
  }

  /** 等排队中的提炼结束（测试与关闭时用） */
  async idle(): Promise<void> {
    await this.chain
  }

  private async isEnabled(): Promise<boolean> {
    const e = this.deps.enabled
    return e ? await e() : true
  }
}
