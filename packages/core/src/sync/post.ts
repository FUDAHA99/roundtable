// 摘要的去处：总是先落盘到会话目录（sync-<本地时间>.md），给了 qunica 目标才发回房间。
// 先写文件再发：发回失败时摘要不丢，错误里点名文件让用户自己贴。
import { join } from 'node:path'
import { postGroupMessage } from '../source/qunica.js'
import { localDateString, writeAtomic } from '../store.js'

export type PostTarget = {
  baseUrl: string
  token: string
  groupId: string
  /** 会话是从某个线程拉的就发回同一线程 */
  threadId?: string
  /** 只用于 401 提示里点名配置的环境变量 */
  tokenEnv: string
}

export type PostOpts = {
  sessionDir: string
  digest: string
  /** 注入时间，文件名才可复现 */
  now: Date
  qunica?: PostTarget
  fetchImpl?: typeof fetch
}

/** sync-<本地日期>-<HHmmss>.md：与会话目录名、摘要里的"同步时间"同用本地时间，别混 toISOString（UTC） */
export function syncFileName(now: Date): string {
  const hh = String(now.getHours()).padStart(2, '0')
  const mm = String(now.getMinutes()).padStart(2, '0')
  const ss = String(now.getSeconds()).padStart(2, '0')
  return `sync-${localDateString(now)}-${hh}${mm}${ss}.md`
}

/**
 * 摘要总是落盘；给了 qunica 才发回房间。发回失败抛出的错误点名已保存的文件。
 * 文件末尾补一个换行（Markdown 文本文件的惯例），发回房间的内容不补。
 */
export async function postDigest(opts: PostOpts): Promise<{ file: string; posted: boolean }> {
  const file = join(opts.sessionDir, syncFileName(opts.now))
  await writeAtomic(file, opts.digest.endsWith('\n') ? opts.digest : `${opts.digest}\n`)
  if (!opts.qunica) return { file, posted: false }
  try {
    await postGroupMessage({ ...opts.qunica, fetchImpl: opts.fetchImpl }, opts.digest)
  } catch (e) {
    throw new Error(`已保存到 ${file}，但发回 qunica 失败：${(e as Error).message}`, { cause: e })
  }
  return { file, posted: true }
}
