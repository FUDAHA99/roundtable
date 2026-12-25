// 任务与运行记录的存储（设计文档第 5 节）：
//   rooms/<roomId>/tasks/<taskId>.json               任务（整体原子重写）
//   rooms/<roomId>/tasks/<taskId>/runs/<runId>.json  一次运行的元信息
//   rooms/<roomId>/tasks/<taskId>/runs/<runId>.jsonl 统一事件流，追加写，seq 单调
//   rooms/<roomId>/tasks/<taskId>/runs/<runId>.raw.log   子进程 stderr 与解析失败的原始行
//   rooms/<roomId>/tasks/<taskId>/runs/<runId>.last.md   CLI 写出的最后一条消息（Codex 的 -o）
import { appendFile, mkdir, readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { RunEventSchema, RunSchema, TaskSchema, type Run, type RunEvent, type RunEventDraft, type Task } from '../executor/types.js'
import { writeAtomic } from '../store.js'
import type { DataDir } from './data-dir.js'

function isEnoent(e: unknown): boolean {
  return (e as NodeJS.ErrnoException)?.code === 'ENOENT'
}

export class TaskStore {
  private readonly warn: (m: string) => void
  private readonly now: () => Date
  private readonly chains = new Map<string, Promise<unknown>>()
  private readonly lastSeq = new Map<string, number>()

  constructor(
    readonly data: DataDir,
    opts: { warn?: (m: string) => void; now?: () => Date } = {},
  ) {
    this.warn = opts.warn ?? ((m) => console.warn(m))
    this.now = opts.now ?? (() => new Date())
  }

  tasksDir(roomId: string): string {
    return join(this.data.roomDir(roomId), 'tasks')
  }
  taskFile(roomId: string, taskId: string): string {
    return join(this.tasksDir(roomId), `${taskId}.json`)
  }
  runsDir(roomId: string, taskId: string): string {
    return join(this.tasksDir(roomId), taskId, 'runs')
  }
  runFile(roomId: string, taskId: string, runId: string): string {
    return join(this.runsDir(roomId, taskId), `${runId}.json`)
  }
  eventsFile(roomId: string, taskId: string, runId: string): string {
    return join(this.runsDir(roomId, taskId), `${runId}.jsonl`)
  }
  rawLogFile(roomId: string, taskId: string, runId: string): string {
    return join(this.runsDir(roomId, taskId), `${runId}.raw.log`)
  }
  lastMessageFile(roomId: string, taskId: string, runId: string): string {
    return join(this.runsDir(roomId, taskId), `${runId}.last.md`)
  }

  private serialize<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(key) ?? Promise.resolve()
    const next = prev.then(fn, fn)
    this.chains.set(
      key,
      next.then(
        () => undefined,
        () => undefined,
      ),
    )
    return next
  }

  // ---------- 任务 ----------

  async listTasks(roomId: string): Promise<Task[]> {
    let names: string[]
    try {
      names = await readdir(this.tasksDir(roomId))
    } catch (e) {
      if (isEnoent(e)) return []
      throw e
    }
    const out: Task[] = []
    for (const name of names.filter((n) => n.endsWith('.json'))) {
      try {
        const r = TaskSchema.safeParse(JSON.parse(await readFile(join(this.tasksDir(roomId), name), 'utf8')))
        if (r.success) out.push(r.data)
        else this.warn(`任务 ${name} 不合法，已跳过：${z.prettifyError(r.error).split('\n')[0]}`)
      } catch (e) {
        this.warn(`任务 ${name} 读取失败，已跳过：${(e as Error).message}`)
      }
    }
    return out.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0))
  }

  async getTask(roomId: string, taskId: string): Promise<Task | undefined> {
    try {
      return TaskSchema.parse(JSON.parse(await readFile(this.taskFile(roomId, taskId), 'utf8')))
    } catch (e) {
      if (isEnoent(e)) return undefined
      throw e
    }
  }

  /** 不知道房间时按 id 找（接口 /api/tasks/:id 用） */
  async findTask(taskId: string): Promise<Task | undefined> {
    for (const room of await this.data.listRooms()) {
      const t = await this.getTask(room.id, taskId)
      if (t) return t
    }
    return undefined
  }

  saveTask(task: Task): Promise<Task> {
    const r = TaskSchema.safeParse(task)
    if (!r.success) return Promise.reject(new Error(`任务不合法：\n${z.prettifyError(r.error)}`))
    return this.serialize(`task:${r.data.id}`, async () => {
      await mkdir(this.tasksDir(r.data.roomId), { recursive: true })
      await writeAtomic(this.taskFile(r.data.roomId, r.data.id), JSON.stringify(r.data, null, 2) + '\n')
      return r.data
    })
  }

  updateTask(roomId: string, taskId: string, fn: (t: Task) => Task): Promise<Task> {
    return this.serialize(`task:${taskId}`, async () => {
      const cur = await this.getTask(roomId, taskId)
      if (!cur) throw new Error(`任务不存在：${taskId}`)
      const r = TaskSchema.safeParse({ ...fn(cur), updatedAt: this.now().toISOString() })
      if (!r.success) throw new Error(`任务不合法：\n${z.prettifyError(r.error)}`)
      await writeAtomic(this.taskFile(roomId, taskId), JSON.stringify(r.data, null, 2) + '\n')
      return r.data
    })
  }

  async deleteTask(roomId: string, taskId: string): Promise<boolean> {
    let existed = true
    try {
      await rm(this.taskFile(roomId, taskId))
    } catch (e) {
      if (!isEnoent(e)) throw e
      existed = false
    }
    await rm(join(this.tasksDir(roomId), taskId), { recursive: true, force: true })
    return existed
  }

  // ---------- 运行 ----------

  async saveRun(roomId: string, run: Run): Promise<Run> {
    const r = RunSchema.safeParse(run)
    if (!r.success) throw new Error(`运行记录不合法：\n${z.prettifyError(r.error)}`)
    await mkdir(this.runsDir(roomId, r.data.taskId), { recursive: true })
    await writeAtomic(this.runFile(roomId, r.data.taskId, r.data.id), JSON.stringify(r.data, null, 2) + '\n')
    return r.data
  }

  async getRun(roomId: string, taskId: string, runId: string): Promise<Run | undefined> {
    try {
      return RunSchema.parse(JSON.parse(await readFile(this.runFile(roomId, taskId, runId), 'utf8')))
    } catch (e) {
      if (isEnoent(e)) return undefined
      throw e
    }
  }

  appendRunEvent(roomId: string, taskId: string, runId: string, draft: RunEventDraft): Promise<RunEvent> {
    const key = `run:${runId}`
    return this.serialize(key, async () => {
      let last = this.lastSeq.get(key)
      if (last === undefined) {
        last = (await this.readRunEvents(roomId, taskId, runId)).reduce((m, e) => Math.max(m, e.seq), 0)
      }
      const ev = RunEventSchema.parse({ ...draft, seq: last + 1, at: this.now().toISOString() })
      await mkdir(this.runsDir(roomId, taskId), { recursive: true })
      await appendFile(this.eventsFile(roomId, taskId, runId), JSON.stringify(ev) + '\n', 'utf8')
      this.lastSeq.set(key, ev.seq)
      return ev
    })
  }

  async readRunEvents(roomId: string, taskId: string, runId: string, afterSeq = 0): Promise<RunEvent[]> {
    let text: string
    try {
      text = await readFile(this.eventsFile(roomId, taskId, runId), 'utf8')
    } catch (e) {
      if (isEnoent(e)) return []
      throw e
    }
    const out: RunEvent[] = []
    text.split('\n').forEach((line, i) => {
      if (!line.trim()) return
      try {
        const r = RunEventSchema.safeParse(JSON.parse(line))
        if (r.success) {
          if (r.data.seq > afterSeq) out.push(r.data)
        } else this.warn(`运行事件第 ${i + 1} 行不合法，已跳过`)
      } catch {
        this.warn(`运行事件第 ${i + 1} 行不是 JSON，已跳过`)
      }
    })
    return out.sort((a, b) => a.seq - b.seq)
  }

  async appendRawLog(roomId: string, taskId: string, runId: string, line: string): Promise<void> {
    await mkdir(this.runsDir(roomId, taskId), { recursive: true })
    await appendFile(this.rawLogFile(roomId, taskId, runId), line.endsWith('\n') ? line : line + '\n', 'utf8')
  }
}
