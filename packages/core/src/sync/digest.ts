// 把一次 sync 的结果拼成给聊天室看的中文 Markdown（之后会发到 qunica）。纯模板，不调模型。
// 有变化的 issue 各成一段；没变化的归到末尾一行一个；全都没变化时只给一行说明加当前状态列表，别刷屏。
// "有没有变化"只看 PullResult（previousStatus / previousRunId 由 pullIssue 从拉取前的 cursor 读出），
// 不看 items 上的 cursor：调用方先写回 issues.json 再渲染也不会把新 run 判成没变化。
import { localDateString } from '../store.js'
import type { Comment, RunMessage } from '../multica/types.js'
import type { IssueItem } from '../types.js'
import { seqOf, type PullResult, type RunSummary } from './pull.js'

export type DigestOpts = {
  /** 注入时间，输出才可复现 */
  now: Date
  sessionTitle: string
  /** id → 上次同步时的 multica 状态。不给则用 PullResult.previousStatus（cursor.lastStatus）；给了以这里为准 */
  previousStatus?: ReadonlyMap<string, string>
  /** id → 拉取失败原因（issue get 抛错等）。这些 issue 标注"拉取失败，已跳过"（设计 §10） */
  pullErrors?: ReadonlyMap<string, string>
}

const TITLE_MAX = 80
const COMMENT_MAX = 200
const OUTPUT_MAX = 300
const LOG_MAX = 150
const SHOW_COMMENTS = 3
const SHOW_LOG = 3

/** 压成一行并按码点截断，别把 emoji / 生僻字切成半个 */
function oneLine(s: string, max: number): string {
  const flat = s.replace(/\s+/g, ' ').trim()
  const cps = [...flat]
  return cps.length > max ? `${cps.slice(0, max).join('')}…` : flat
}

function localTime(d: Date): string {
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${localDateString(d)} ${hh}:${mm}`
}

/** issue 在摘要和错误提示里的叫法：multica key，其次 issueId，最后本地 id（sync 的中止提示也用它，别再复制一份） */
export const keyOf = (it: IssueItem): string => it.multica?.key ?? it.multica?.issueId ?? it.id
// 标题来自模型输出，压成一行再放进 Markdown 标题，换行才撑不出新的标题
const heading = (it: IssueItem): string => `### ${keyOf(it)} ${oneLine(it.title, TITLE_MAX)}`

/** 有没有值得单独成段的新东西：状态变了、有新评论 / 新消息、或出现了新的 run */
function hasChanges(r: PullResult, prev: string | undefined): boolean {
  if (prev !== undefined && prev !== r.status) return true
  if (r.newComments.length > 0 || r.newRunMessages.length > 0) return true
  if (r.latestRun?.id && r.latestRun.id !== r.previousRunId) return true
  return false
}

/** 每条都有可解析的键时按键升序（CLI 可能最新在前），否则信任 CLI 顺序；不打乱只部分可解析的列表 */
function sortedBy<T>(list: T[], key: (x: T) => number): T[] {
  const keys = list.map(key)
  if (keys.some(Number.isNaN)) return list
  return list
    .map((x, i) => ({ x, k: keys[i] }))
    .sort((a, b) => a.k - b.k)
    .map((p) => p.x)
}
const chronological = (comments: Comment[]): Comment[] =>
  sortedBy(comments, (c) => (typeof c.created_at === 'string' ? Date.parse(c.created_at) : NaN))
const bySeq = (messages: RunMessage[]): RunMessage[] => sortedBy(messages, seqOf)

/**
 * run-messages 里 type=text 的条目是流式分片：一句话会拆成相邻的两条（multica 0.6.0 实测 seq 23 "现" + seq 24 "有代码已有…"），
 * 段尾以换行结束。相邻的文本分片先按 seq 顺序拼回去，再按换行切成段；中间隔着 tool_use / tool_result 的两段文本不拼。
 * 没有文本的条目（工具调用只有 input / output）跳过。
 */
export function logParagraphs(messages: RunMessage[]): string[] {
  const chunks: string[] = []
  let prevWasText = false
  for (const m of bySeq(messages)) {
    const t = m.content ?? m.text
    if (typeof t !== 'string') {
      prevWasText = false
      continue
    }
    if (prevWasText) chunks[chunks.length - 1] += t
    else chunks.push(t)
    prevWasText = true
  }
  return chunks
    .flatMap((c) => c.split('\n'))
    .map((s) => s.trim())
    .filter(Boolean)
}

function runLines(run: RunSummary | null): string[] {
  if (!run) return ['- 还没有运行记录']
  const id = run.id ? ` ${run.id}` : ''
  const lines: string[] = []
  if (run.status === 'failed') {
    lines.push(`- 最近运行${id} 失败：${run.error ? oneLine(run.error, OUTPUT_MAX) : '（无错误信息）'}`)
  } else {
    let line = `- 最近运行${id}：${run.status}`
    if (run.output) line += `，结果：${oneLine(run.output, OUTPUT_MAX)}`
    if (run.error) line += `，错误：${oneLine(run.error, OUTPUT_MAX)}`
    lines.push(line)
  }
  if (run.prUrl) lines.push(`- PR：${run.prUrl}`)
  return lines
}

function section(it: IssueItem, r: PullResult, prev: string | undefined): string[] {
  const lines = [heading(it)]
  lines.push(prev !== undefined && prev !== r.status ? `- 状态：${prev} → ${r.status}` : `- 状态：${r.status}`)

  if (r.newComments.length > 0) {
    const n = r.newComments.length
    lines.push(`- 新评论 ${n} 条${n > SHOW_COMMENTS ? `（显示最近 ${SHOW_COMMENTS} 条）` : ''}：`)
    for (const c of chronological(r.newComments).slice(-SHOW_COMMENTS)) {
      lines.push(`  - (${c.author_type ?? '?'}) ${oneLine(c.content ?? '', COMMENT_MAX)}`)
    }
  }

  lines.push(...runLines(r.latestRun))

  const logs = logParagraphs(r.newRunMessages).slice(-SHOW_LOG)
  if (logs.length > 0) {
    lines.push('- 执行日志末尾：')
    for (const t of logs) lines.push(`  - ${oneLine(t, LOG_MAX)}`)
  }

  for (const w of r.warnings) lines.push(`- 注意：${w}`)
  return lines
}

/**
 * 渲染摘要。只看 items 里已经建了 issue 的项（status = created），以及调用方明确给了结果或错误的项；
 * proposed / skipped 的项不在 multica 里，不出现。顺序跟 items 一致。
 */
export function renderDigest(items: IssueItem[], pulls: ReadonlyMap<string, PullResult>, opts: DigestOpts): string {
  const out: string[] = [`## 「${oneLine(opts.sessionTitle, TITLE_MAX)}」Multica 执行进度`, `同步时间：${localTime(opts.now)}`, '']

  const shown = items.filter((it) => pulls.has(it.id) || opts.pullErrors?.has(it.id) || it.status === 'created')
  const sections: string[][] = []
  const quiet: string[] = []
  for (const it of shown) {
    const r = pulls.get(it.id)
    if (!r) {
      const why = opts.pullErrors?.get(it.id)
      sections.push([heading(it), `- 本次拉取失败，已跳过${why ? `：${oneLine(why, OUTPUT_MAX)}` : ''}`])
      continue
    }
    const prev = opts.previousStatus?.get(it.id) ?? r.previousStatus
    if (hasChanges(r, prev) || r.warnings.length > 0) sections.push(section(it, r, prev))
    else quiet.push(`- ${keyOf(it)} ${oneLine(it.title, TITLE_MAX)}：${r.status}`)
  }

  if (shown.length === 0) {
    out.push('还没有建好的 issue，无需同步。', '')
  } else if (sections.length === 0) {
    out.push(`本次同步全部无变化（${quiet.length} 个 issue）。`, '')
  }
  for (const s of sections) out.push(...s, '')
  if (quiet.length > 0) out.push(sections.length > 0 ? `无变化（${quiet.length} 个）：` : '当前状态：', ...quiet, '')

  out.push('—— roundtable-bridge 自动同步，只播报上次同步之后的新内容，完整记录见 Multica')
  return out.join('\n')
}
