import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { z } from 'zod'
import { IssueStateSchema, type IssueState } from './types.js'

export const TRANSCRIPT_FILE = 'transcript.md'
export const EXTRACT_FILE = 'extract.json'
export const ISSUES_FILE = 'issues.json'
export const META_FILE = 'meta.json'

/** 会话来自哪个 qunica 房间（和线程）；`extract --file` 的会话写 `{}`。sync --post 据此决定摘要发回哪里 */
export const MetaSchema = z.object({ groupId: z.string().optional(), threadId: z.string().optional() })
export type Meta = z.infer<typeof MetaSchema>

/** 去掉 Windows/POSIX 路径非法字符和空白，最长 40 字符 */
export function slugify(title: string): string {
  const s = [...title.trim().replace(/[\\/:*?"<>|\x00-\x1f\s]+/g, '-')]
    .slice(0, 40)
    .join('')
    .replace(/^-+|[-.]+$/g, '')
  return s || 'session'
}

/** 本地日期 YYYY-MM-DD；会话目录名和 issue 描述里的"来源"日期都用它，别混用 toISOString（UTC） */
export function localDateString(date: Date): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export function sessionDirName(title: string, date: Date): string {
  return `${localDateString(date)}-${slugify(title)}`
}

const MAX_DIR_SUFFIX = 999

/**
 * 建会话目录。同名目录已存在时追加 -2、-3…，绝不复用已有会话目录（issues.json 里可能有已建 issue 的 multica id，
 * 覆盖掉就成了孤儿 issue）。用非递归 mkdir 的 EEXIST 当存在性检查：没有"先看后建"的竞态，
 * 上次 extract 中断留下的半成品目录也不会被复用。
 */
export async function createSessionDir(root: string, title: string, date = new Date()): Promise<string> {
  await mkdir(root, { recursive: true })
  const base = join(root, sessionDirName(title, date))
  for (let n = 1; n <= MAX_DIR_SUFFIX; n++) {
    const dir = n === 1 ? base : `${base}-${n}`
    try {
      await mkdir(dir)
      return dir
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
    }
  }
  throw new Error(`${base} 及 -2 到 -${MAX_DIR_SUFFIX} 后缀的同名目录都已存在，请先清理 ${root} 里的旧会话目录`)
}

/** 先写临时文件再 rename；Windows 上 rename 会覆盖已存在的目标 */
let atomicCounter = 0

export async function writeAtomic(file: string, content: string): Promise<void> {
  // 临时文件名必须每次调用唯一：同一进程并发写同一个文件时，只带 pid 会撞名，一个 rename 走了另一个就 ENOENT
  const tmp = `${file}.${process.pid}.${++atomicCounter}.tmp`
  await writeFile(tmp, content, 'utf8')
  // Windows 上目标文件正被别人读着时 rename 会瞬时 EPERM/EBUSY（另一处轮询读、杀毒软件扫描），退避重试几次
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(tmp, file)
      return
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      if (attempt < 6 && (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES')) {
        await new Promise((r) => setTimeout(r, 15 * (attempt + 1)))
        continue
      }
      try {
        await unlink(tmp)
      } catch {
        // 写入失败回滚临时文件，若临时文件尚未落盘可忽略
      }
      throw e
    }
  }
}

export async function readJson<T>(file: string, schema: z.ZodType<T>): Promise<T> {
  const raw = await readFile(file, 'utf8')
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch (e) {
    throw new Error(`${file}: 不是合法 JSON`, { cause: e })
  }
  const r = schema.safeParse(data)
  if (!r.success) throw new Error(`${file}: ${z.prettifyError(r.error)}`, { cause: r.error })
  return r.data
}

export async function readIssueState(dir: string): Promise<IssueState> {
  return readJson(join(dir, ISSUES_FILE), IssueStateSchema)
}

/** 读-改-写，调用方必须串行调用；不要放进 Promise.all */
export async function updateIssueState(dir: string, fn: (s: IssueState) => IssueState): Promise<IssueState> {
  const next = fn(await readIssueState(dir))
  await writeAtomic(join(dir, ISSUES_FILE), JSON.stringify(next, null, 2))
  return next
}

/** 没有 meta.json（Task 16 之前提取的会话）按 `{}` 处理，其它读取错误照常抛出 */
export async function readMeta(dir: string): Promise<Meta> {
  try {
    return await readJson(join(dir, META_FILE), MetaSchema)
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return {}
    throw e
  }
}

export async function writeMeta(dir: string, meta: Meta): Promise<void> {
  await writeAtomic(join(dir, META_FILE), JSON.stringify(meta, null, 2))
}

/**
 * 会话标题：transcript.md 第一个非空行若是一级标题就用它（renderTranscriptMarkdown 把标题写在第 1 行，
 * 正文里的 "# " 不能冒充标题）；没有文件或没有标题时用目录名去掉日期前缀。handoff 的描述来源行和 sync 的摘要标题都用它。
 */
export async function sessionTitleOf(sessionDir: string): Promise<string> {
  const base = basename(resolve(sessionDir))
  const fallback = base.replace(/^\d{4}-\d{2}-\d{2}-/, '') || base
  let md: string
  try {
    md = await readFile(join(sessionDir, TRANSCRIPT_FILE), 'utf8')
  } catch {
    return fallback
  }
  const first =
    md
      .replace(/^\uFEFF/, '')
      .split(/\r?\n/)
      .find((l) => l.trim()) ?? ''
  const m = first.match(/^#[ \t]+(\S.*?)[ \t]*$/)
  return m?.[1] ?? fallback
}
