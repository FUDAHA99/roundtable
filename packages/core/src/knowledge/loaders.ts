// 三种外部来源的读取：文件夹（按 include / exclude 走目录树，跳过超大文件）、网址（抓取并把 HTML 压成带标题的纯文本）、文本。
// 只产出 { docId, text }，切块与索引在 service.ts。
import { readdir, readFile, stat } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { directoryExcluded, matchesAny } from './glob.js'
import type { FolderConfigSchema } from './types.js'
import type { z } from 'zod'

export type LoadedDoc = { docId: string; text: string }

export type LoadLimits = {
  /** 单文件上限，默认 1 MB */
  maxFileBytes: number
  /** 一个来源的总量上限，默认 20 MB */
  maxTotalBytes: number
}
export const DEFAULT_LIMITS: LoadLimits = { maxFileBytes: 1_000_000, maxTotalBytes: 20_000_000 }

type FolderConfig = z.infer<typeof FolderConfigSchema>

async function safeStat(path: string, warn: (m: string) => void) {
  try {
    return await stat(path)
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      warn(`访问路径状态失败（${path}）：${(err as Error).message}`)
    }
    return undefined
  }
}

export async function loadFolderDocs(
  cfg: FolderConfig,
  opts: { limits?: Partial<LoadLimits>; warn?: (m: string) => void } = {},
): Promise<LoadedDoc[]> {
  const limits = { ...DEFAULT_LIMITS, ...(opts.limits ?? {}) }
  const warn = opts.warn ?? (() => {})
  const root = cfg.path
  const s = await safeStat(root, warn)
  if (!s || !s.isDirectory()) throw new Error(`文件夹不存在或不是目录：${root}`)

  const docs: LoadedDoc[] = []
  let total = 0
  let stop = false
  const walk = async (dir: string): Promise<void> => {
    if (stop) return
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch (e) {
      warn(`读取目录失败，已跳过 ${dir}：${(e as Error).message}`)
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const ent of entries) {
      if (stop) return
      const full = join(dir, ent.name)
      const rel = relative(root, full).replace(/\\/g, '/')
      if (ent.isDirectory()) {
        if (directoryExcluded(rel, cfg.exclude)) continue
        await walk(full)
      } else if (ent.isFile()) {
        if (matchesAny(rel, cfg.exclude) || !matchesAny(rel, cfg.include)) continue
        const st = await safeStat(full, warn)
        if (!st) continue
        if (st.size > limits.maxFileBytes) {
          warn(`跳过超大文件（${Math.round(st.size / 1024)} KB）：${rel}`)
          continue
        }
        if (total + st.size > limits.maxTotalBytes) {
          warn(`来源总量超过上限（${Math.round(limits.maxTotalBytes / 1_000_000)} MB），其余文件未收录`)
          stop = true
          return
        }
        total += st.size
        try {
          docs.push({ docId: rel, text: await readFile(full, 'utf8') })
        } catch (e) {
          warn(`读取失败，已跳过 ${rel}：${(e as Error).message}`)
        }
      }
    }
  }
  await walk(root)
  return docs
}

/** 抓一个网页；HTML 压成带 Markdown 标题的纯文本，其他类型按文本收 */
export async function loadUrlDoc(
  href: string,
  opts: { fetchImpl?: typeof fetch; timeoutMs?: number; limits?: Partial<LoadLimits> } = {},
): Promise<LoadedDoc & { contentType: string }> {
  const fetchImpl = opts.fetchImpl ?? fetch
  const limits = { ...DEFAULT_LIMITS, ...(opts.limits ?? {}) }
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), opts.timeoutMs ?? 15_000)
  try {
    const res = await fetchImpl(href, {
      signal: ac.signal,
      headers: { accept: 'text/html, text/plain, text/markdown;q=0.9, */*;q=0.5', 'user-agent': 'Roundtable-Knowledge/0.2' },
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const contentType = res.headers.get('content-type') ?? ''
    const raw = await res.text()
    if (raw.length > limits.maxTotalBytes) throw new Error(`页面过大（${Math.round(raw.length / 1_000_000)} MB）`)
    const text = /html/i.test(contentType) || /^\s*<(!doctype|html)/i.test(raw) ? htmlToText(raw) : raw
    return { docId: href, text, contentType }
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw new Error(`抓取超时（${opts.timeoutMs ?? 15_000} ms）：${href}`, { cause: e })
    throw e
  } finally {
    clearTimeout(timer)
  }
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" }

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, code: string) => {
    const lower = code.toLowerCase()
    if (lower.startsWith('#x')) return String.fromCodePoint(parseInt(lower.slice(2), 16))
    if (lower.startsWith('#')) return String.fromCodePoint(parseInt(lower.slice(1), 10))
    return ENTITIES[lower] ?? m
  })
}

/** HTML → 近似 Markdown 的纯文本：标题保留为 #，段落 / 列表 / 换行变成换行，其余标签去掉 */
export function htmlToText(html: string): string {
  let s = html
  s = s.replace(/<!--[\s\S]*?-->/g, '')
  s = s.replace(/<(script|style|noscript|svg|head)[^>]*>[\s\S]*?<\/\1>/gi, '')
  s = s.replace(/<h([1-6])[^>]*>/gi, (_m, n: string) => `\n\n${'#'.repeat(Number(n))} `)
  s = s.replace(/<\/h[1-6]>/gi, '\n\n')
  s = s.replace(/<li[^>]*>/gi, '\n- ')
  s = s.replace(/<(p|div|section|article|br|tr|blockquote|pre|ul|ol|table)[^>]*>/gi, '\n')
  s = s.replace(/<\/(p|div|section|article|tr|blockquote|pre|ul|ol|table)>/gi, '\n')
  s = s.replace(/<\/li>/gi, '')
  s = s.replace(/<[^>]+>/g, '')
  s = decodeEntities(s)
  s = s
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
  return s.trim()
}
