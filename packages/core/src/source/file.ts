import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'
import { z } from 'zod'
import { TranscriptMessageSchema, type Transcript, type TranscriptMessage } from '../types.js'
import { inferRole } from './roles.js'
import type { TranscriptSource } from './types.js'

export const DEFAULT_TITLE = '未命名讨论'

/** Windows 记事本等编辑器保存的 UTF-8 文件常带 BOM */
function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

/**
 * 格式：可选首行 "# 标题"；之后每条发言以 "## 发言者" 开头，正文延续到下一个 "## "。
 * 只有空白的 "## " 行不算发言人，归入当前正文。
 */
export function parseMarkdownTranscript(md: string): Transcript {
  const lines = stripBom(md).replace(/\r\n/g, '\n').split('\n')
  let title = DEFAULT_TITLE
  const messages: TranscriptMessage[] = []
  let current: { speaker: string; body: string[] } | null = null
  const flush = () => {
    if (!current) return
    const text = current.body.join('\n').trim()
    if (text) messages.push({ speaker: current.speaker, role: inferRole(current.speaker), text })
    current = null
  }
  for (const line of lines) {
    if (/^#\s+/.test(line) && !current && messages.length === 0) {
      title = line.replace(/^#\s+/, '').trim() || DEFAULT_TITLE
      continue
    }
    const m = line.match(/^##[ \t]+(\S.*?)\s*$/)
    if (m) {
      flush()
      current = { speaker: m[1], body: [] }
      continue
    }
    if (current) current.body.push(line)
  }
  flush()
  return { source: 'file', title, messages }
}

/**
 * 每行一个 JSON：首行可为 {"title": ...}，其余为 {speaker, role, text, at?}。
 * 出错时报 "<file>:<行号>"，行号从 1 起、空行也计数。
 */
export function parseJsonlTranscript(text: string, file = '<jsonl>'): Transcript {
  let title = DEFAULT_TITLE
  const messages: TranscriptMessage[] = []
  const lines = stripBom(text).split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim()
    if (!line) continue
    const where = `${file}:${i + 1}`
    let obj: unknown
    try {
      obj = JSON.parse(line)
    } catch (e) {
      throw new Error(`${where}: 不是合法 JSON：${(e as Error).message}`, { cause: e })
    }
    const rec = obj !== null && typeof obj === 'object' ? (obj as Record<string, unknown>) : {}
    if (typeof rec.title === 'string' && messages.length === 0 && rec.speaker === undefined) {
      title = rec.title
      continue
    }
    const parsed = TranscriptMessageSchema.safeParse(obj)
    if (!parsed.success) {
      throw new Error(`${where}: 发言格式不对\n${z.prettifyError(parsed.error)}`)
    }
    messages.push(parsed.data)
  }
  return { source: 'file', title, messages }
}

export function renderTranscriptMarkdown(t: Transcript): string {
  const parts = [`# ${t.title}`, '']
  for (const m of t.messages) {
    parts.push(`## ${m.speaker}`, m.text, '')
  }
  return parts.join('\n')
}

export function createFileSource(path: string): TranscriptSource {
  return {
    async load() {
      const text = await readFile(path, 'utf8')
      return extname(path).toLowerCase() === '.jsonl' ? parseJsonlTranscript(text, path) : parseMarkdownTranscript(text)
    },
  }
}
