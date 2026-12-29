// 群聊桥的落盘：companies/<cid>/bridge/ 下
//   connections.json   平台连接（凭据只存密钥名）
//   bindings.json      群 ↔ 房间绑定
//   inbox.jsonl        已向平台确认、待处理的入站消息；inbox.cursor 记处理到第几行，重启后接着处理
//   outbox.jsonl       外发项状态流转，追加写，同一 id 以最后一条为准
//   seen.json          入站去重：externalId → 收到时间，保留 48 小时（飞书重推窗口约 7 小时）
import { mkdir, readFile, appendFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { writeAtomic } from '../store.js'
import {
  BridgeConnectionSchema,
  ChatBindingSchema,
  InboundMessageSchema,
  OutboxItemSchema,
  type BridgeConnection,
  type ChatBinding,
  type InboundMessage,
  type OutboxItem,
} from './types.js'

const SEEN_TTL_MS = 48 * 60 * 60 * 1000
/** inbox 处理完且超过这么多行时整体清空，防止无限增长 */
const INBOX_COMPACT_LINES = 500

function isEnoent(e: unknown): boolean {
  return (e as NodeJS.ErrnoException)?.code === 'ENOENT'
}

/** message 缺省表示这一行坏了（跳过，但游标照样前移） */
export type InboxRecord = { index: number; message?: InboundMessage }

export class BridgeStore {
  private chain: Promise<unknown> = Promise.resolve()

  constructor(
    readonly dir: string,
    private readonly opts: { now?: () => Date; warn?: (line: string) => void } = {},
  ) {}

  private get now(): () => Date {
    return this.opts.now ?? (() => new Date())
  }

  /** 所有写入串行化：读-改-写不会互相覆盖 */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.then(fn, fn)
    this.chain = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  private file(name: string): string {
    return join(this.dir, name)
  }

  private async readJson<T>(name: string, schema: z.ZodType<T>, fallback: T): Promise<T> {
    try {
      const parsed = schema.safeParse(JSON.parse(await readFile(this.file(name), 'utf8')))
      if (parsed.success) return parsed.data
      this.opts.warn?.(`群聊桥 ${name} 格式不对，按空处理：${parsed.error.issues[0]?.message ?? ''}`)
      return fallback
    } catch (e) {
      if (isEnoent(e)) return fallback
      throw e
    }
  }

  private async writeJson(name: string, value: unknown): Promise<void> {
    await mkdir(this.dir, { recursive: true })
    await writeAtomic(this.file(name), JSON.stringify(value, null, 2) + '\n')
  }

  private async readLines(name: string): Promise<string[]> {
    try {
      return (await readFile(this.file(name), 'utf8')).split('\n').filter((line) => line.trim())
    } catch (e) {
      if (isEnoent(e)) return []
      throw e
    }
  }

  // ---------- 连接 ----------

  listConnections(): Promise<BridgeConnection[]> {
    return this.readJson('connections.json', z.array(BridgeConnectionSchema), [])
  }

  updateConnections(fn: (list: BridgeConnection[]) => BridgeConnection[]): Promise<BridgeConnection[]> {
    return this.serial(async () => {
      const next = z.array(BridgeConnectionSchema).parse(fn(await this.listConnections()))
      await this.writeJson('connections.json', next)
      return next
    })
  }

  // ---------- 绑定 ----------

  listBindings(): Promise<ChatBinding[]> {
    return this.readJson('bindings.json', z.array(ChatBindingSchema), [])
  }

  updateBindings(fn: (list: ChatBinding[]) => ChatBinding[]): Promise<ChatBinding[]> {
    return this.serial(async () => {
      const next = z.array(ChatBindingSchema).parse(fn(await this.listBindings()))
      await this.writeJson('bindings.json', next)
      return next
    })
  }

  // ---------- 入站 ----------

  /** 去重并落盘；已经见过返回 false */
  acceptInbound(message: InboundMessage): Promise<boolean> {
    return this.serial(async () => {
      const key = `${message.connectionId}:${message.externalId}`
      const seen = await this.readJson('seen.json', z.record(z.string(), z.string()), {})
      if (seen[key]) return false
      const cutoff = this.now().getTime() - SEEN_TTL_MS
      for (const [k, at] of Object.entries(seen)) if (Date.parse(at) < cutoff) delete seen[k]
      seen[key] = this.now().toISOString()
      await mkdir(this.dir, { recursive: true })
      await appendFile(this.file('inbox.jsonl'), JSON.stringify(InboundMessageSchema.parse(message)) + '\n', 'utf8')
      await this.writeJson('seen.json', seen)
      return true
    })
  }

  async inboxCursor(): Promise<number> {
    try {
      const n = Number((await readFile(this.file('inbox.cursor'), 'utf8')).trim())
      return Number.isInteger(n) && n >= 0 ? n : 0
    } catch (e) {
      if (isEnoent(e)) return 0
      throw e
    }
  }

  /** 游标之后还没处理的入站消息；坏行跳过并记日志 */
  async pendingInbox(): Promise<InboxRecord[]> {
    let cursor = await this.inboxCursor()
    const lines = await this.readLines('inbox.jsonl')
    // 清空 inbox 和重置游标是两次写入，中间断掉会留下比文件还长的游标：这时文件里的都是新消息，从头处理
    if (cursor > lines.length) {
      this.opts.warn?.(`群聊桥 inbox 游标（${cursor}）超出文件行数（${lines.length}），从头处理`)
      cursor = 0
    }
    const out: InboxRecord[] = []
    for (let i = cursor; i < lines.length; i++) {
      try {
        out.push({ index: i, message: InboundMessageSchema.parse(JSON.parse(lines[i]!)) })
      } catch (e) {
        this.opts.warn?.(`群聊桥 inbox 第 ${i + 1} 行无法解析，跳过：${(e as Error).message}`)
        out.push({ index: i })
      }
    }
    return out
  }

  /** 处理完第 index 行后前移游标；全部处理完且文件够长时清空 */
  advanceInbox(index: number): Promise<void> {
    return this.serial(async () => {
      const lines = await this.readLines('inbox.jsonl')
      const cursor = index + 1
      if (cursor >= lines.length && lines.length >= INBOX_COMPACT_LINES) {
        await writeAtomic(this.file('inbox.jsonl'), '')
        await writeAtomic(this.file('inbox.cursor'), '0')
        return
      }
      await mkdir(this.dir, { recursive: true })
      await writeAtomic(this.file('inbox.cursor'), String(cursor))
    })
  }

  // ---------- 外发 ----------

  async listOutbox(): Promise<OutboxItem[]> {
    const byId = new Map<string, OutboxItem>()
    for (const line of await this.readLines('outbox.jsonl')) {
      try {
        const item = OutboxItemSchema.parse(JSON.parse(line))
        byId.set(item.id, item)
      } catch (e) {
        this.opts.warn?.(`群聊桥 outbox 有一行无法解析，跳过：${(e as Error).message}`)
      }
    }
    return [...byId.values()]
  }

  async getOutbox(id: string): Promise<OutboxItem | undefined> {
    return (await this.listOutbox()).find((item) => item.id === id)
  }

  putOutbox(item: OutboxItem): Promise<OutboxItem> {
    return this.serial(async () => {
      const parsed = OutboxItemSchema.parse(item)
      await mkdir(this.dir, { recursive: true })
      await appendFile(this.file('outbox.jsonl'), JSON.stringify(parsed) + '\n', 'utf8')
      return parsed
    })
  }
}
