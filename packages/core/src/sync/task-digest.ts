// 任务进度摘要（设计文档 7.7）：把自上次摘要以来状态有变化的任务汇成中文 Markdown，贴回房间；
// 无变化的折叠一行。沿用 digest.ts 的口径：只播报新内容，别刷屏。
import { localDateString } from '../store.js'
import type { Persona } from '../engine/types.js'
import type { Task } from '../executor/types.js'

const STATUS_LABEL: Record<Task['status'], string> = {
  queued: '排队中',
  running: '执行中',
  needs_review: '待审阅',
  merged: '已合并',
  discarded: '已丢弃',
  failed: '失败',
  cancelled: '已取消',
  todo: '人工待办',
  done: '已完成',
  needs_input: '等待回答',
}

const SUMMARY_MAX = 200

function localTime(d: Date): string {
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${localDateString(d)} ${hh}:${mm}`
}

function oneLine(s: string, max: number): string {
  const flat = s.replace(/\s+/g, ' ').trim()
  const cps = [...flat]
  return cps.length > max ? cps.slice(0, max).join('') + '…' : flat
}

export type TaskDigestOpts = {
  now: Date
  roomTitle: string
  /** 上次摘要的时间；之后 updatedAt 晚于它的任务算"有变化"。没有则全部算 */
  since?: string
  personas?: Map<string, Persona>
}

export function renderTaskDigest(tasks: Task[], opts: TaskDigestOpts): string {
  const lines: string[] = [`## 「${oneLine(opts.roomTitle, 80)}」任务进度`, `同步时间：${localTime(opts.now)}`, '']
  if (tasks.length === 0) {
    lines.push('还没有任务。', '')
    return lines.join('\n')
  }
  const changed = tasks.filter((t) => !opts.since || t.updatedAt > opts.since)
  const unchanged = tasks.filter((t) => !changed.includes(t))
  const owner = (t: Task) => {
    const p = t.ownerPersonaId ? opts.personas?.get(t.ownerPersonaId) : undefined
    return p ? `${p.name}·${p.title}` : t.executor === 'human' ? '人工' : t.executor
  }

  if (changed.length === 0) lines.push(`自上次摘要以来 ${tasks.length} 个任务都没有变化。`, '')
  for (const t of changed) {
    lines.push(`### ${t.title}`)
    lines.push(`- 状态：${STATUS_LABEL[t.status]}${t.executor === 'human' ? '' : `（${owner(t)}）`}`)
    if (t.result?.summary) lines.push(`- 结果：${oneLine(t.result.summary, SUMMARY_MAX)}`)
    if (t.result && t.result.diffStat.files > 0)
      lines.push(`- 改动：${t.result.diffStat.files} 个文件，+${t.result.diffStat.insertions}/-${t.result.diffStat.deletions}`)
    if (t.result?.error) lines.push(`- 原因：${oneLine(t.result.error, SUMMARY_MAX)}`)
    if (t.mergeSha) lines.push(`- 已合并到主分支（${t.mergeSha.slice(0, 8)}）`)
    lines.push('')
  }
  if (unchanged.length > 0 && changed.length > 0) {
    lines.push(
      `其余 ${unchanged.length} 个任务无变化：${unchanged.map((t) => `${oneLine(t.title, 30)}（${STATUS_LABEL[t.status]}）`).join('、')}`,
      '',
    )
  }
  lines.push('—— Roundtable 自动汇总，只播报上次摘要之后的变化')
  return lines.join('\n')
}
