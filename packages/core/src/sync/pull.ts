// 把一条 issue 在 multica 里的进展拉下来：当前状态、新评论、最近一次运行、新执行消息，并推进游标。
//
// 用到的四个子命令在 multica 0.6.0 上核对过存在（见任务说明），但因为探测时会话已过期，
// 它们 --output json 的**形状没有核实过**。这里的假设：
// - `issue get <id>`：对象，status 在顶层；也兼容包一层 {issue: {...}} 的形状。
// - `issue comment list <id> --since <RFC3339> --compact`：数组或 {comments|items: []}，每条有 id 和 created_at。
// - `issue runs <id>`：数组或 {runs|tasks|items: []}，最新在前；每条有 id / status / error / result。
// - `issue run-messages <run-id> --issue <id> --since <seq>`：数组或 {messages|items: []}，每条有 seq（数字或数字字串）。
// - `--since` 是开区间还是闭区间、时间精度是秒还是更细都不清楚。评论的 --since 比游标早 1 秒发出，早于游标的评论
//   丢掉，恰好等于游标那一刻的评论按 cursor.lastCommentIds 去重：两种语义下同一秒内的多条评论都不会漏，也不会重复播报。
//   run-messages 的 seq 是整数，不会撞，等于游标的直接丢。
// 列表为空时 CLI 可能什么都不打印，或者打印字面 null（Go 的 nil slice 就是这样序列化的），
// 而 runner.json() 对这两种输出都抛 parse_error，所以列表类命令一律走 jsonOrEmpty。
// 形状对不上（包装对象没有预期的键、整个列表都没有 created_at / seq）时抛 parse_error，走各步的失败隔离：
// 记进 warnings（摘要里会显示）、这一步返回空、游标不动，而不是把同样的内容当作新内容每次都播报一遍。
import { MulticaCliError, describeCliError, parseJsonOutput, withJsonOutput, type MulticaRunner, type RunOpts } from '../multica/cli.js'
import { asList, type AgentTask, type Comment, type RunMessage } from '../multica/types.js'
import type { IssueItem } from '../types.js'

export type Cursor = NonNullable<IssueItem['cursor']>

/** 最近一次运行的摘要；output / prUrl 只在 CLI 给了非空值时才有 */
export type RunSummary = {
  id: string
  status: string
  error: string | null
  output?: string
  prUrl?: string
}

export type PullResult = {
  /** issue get 返回的当前状态（todo / in_progress / in_review / done …，措辞以 multica 为准） */
  status: string
  /** 拉取前 cursor.lastStatus 里记的状态；第一次同步没有。摘要据此显示"旧 → 新" */
  previousStatus?: string
  /** 拉取前 cursor.lastRunId；摘要据此判断是否出现了新的 run，不依赖调用方何时把 cursor 写回 items */
  previousRunId?: string
  /** 游标之后的新评论，按 CLI 返回顺序 */
  newComments: Comment[]
  /** 最近一次运行；没有运行记录或 runs 拉取失败时为 null */
  latestRun: RunSummary | null
  /** 最近一次运行里游标之后的新消息，按 CLI 返回顺序 */
  newRunMessages: RunMessage[]
  /** 推进后的游标：只前进不后退；什么都没新增、状态也没变时与传入的完全一致 */
  cursor: Cursor
  /** 评论 / runs / run-messages 单步失败或形状对不上的说明；issue get 失败则直接抛出 */
  warnings: string[]
}

const asRecord = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined

/** RFC3339 字串转毫秒；不是字串或解析不了返回 NaN，调用方按"不可比较"处理 */
const ms = (s: unknown): number => (typeof s === 'string' ? Date.parse(s) : NaN)

/** 条目的 seq：数字，或纯数字字串（int64 经 JSON 常被序列化成字串）；其它 NaN */
export function seqOf(m: unknown): number {
  const v = asRecord(m)?.seq
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string' && /^\d+$/.test(v)) return Number(v)
  return NaN
}

const idOf = (v: unknown): string | undefined => {
  const id = asRecord(v)?.id
  return typeof id === 'string' ? id : undefined
}

const keysOf = (v: unknown): string => Object.keys(asRecord(v) ?? {}).join(', ') || '（空对象）'

/** 单行、给人看的错误说明；放进摘要 */
const describe = (e: unknown): string => describeCliError(e, { oneLine: true })

/**
 * 跑一个 --output json 命令，空输出和字面 null 都返回 null，其它按 JSON 解析（坏 JSON 仍抛 parse_error）。
 * 用 raw 而不是 json：json() 把空输出当错误，而列表类命令为空时打印空是正常情况。
 */
export async function jsonOrEmpty(runner: MulticaRunner, args: string[], opts?: RunOpts): Promise<unknown> {
  const out = await runner.raw(withJsonOutput(args), opts)
  const trimmed = out.trim()
  if (trimmed === '' || trimmed === 'null') return null
  return parseJsonOutput<unknown>(trimmed)
}

/** 读列表：数组或 {key: []}。包了一层却没有任何预期的键、或根本不是数组 / 对象时抛 parse_error 并列出顶层字段 */
async function readList<T>(runner: MulticaRunner, args: string[], keys: string[]): Promise<T[]> {
  const raw = await jsonOrEmpty(runner, args)
  if (raw === null || Array.isArray(raw)) return asList<T>(raw, ...keys)
  const rec = asRecord(raw)
  if (!rec) {
    throw new MulticaCliError(
      `${args.slice(0, 3).join(' ')} 返回的不是数组也不是对象（${typeof raw}）`,
      'parse_error',
      JSON.stringify(raw)?.slice(0, 500),
    )
  }
  if (!keys.some((k) => Array.isArray(rec[k]))) {
    throw new MulticaCliError(
      `${args.slice(0, 3).join(' ')} 返回的对象里没有 ${keys.join(' / ')} 数组（顶层字段：${keysOf(rec)}）`,
      'parse_error',
      JSON.stringify(raw)?.slice(0, 500),
    )
  }
  return asList<T>(raw, ...keys)
}

/**
 * 列表条目形状检查：一条都没有可用的 `field` 时是形状对不上，抛 parse_error（调用方走失败隔离，游标不动）；
 * 只有部分没有时记一条警告，这些条目按"保守地算新"处理，会重复播报，警告里说明。
 */
function checkShape(list: unknown[], usable: (x: unknown) => boolean, command: string, field: string, warnings: string[]): void {
  const bad = list.filter((x) => !usable(x))
  if (bad.length === 0) return
  if (bad.length === list.length) {
    throw new MulticaCliError(
      `${command} 返回的条目没有${field}字段（顶层字段：${keysOf(list[0])}），无法推进游标`,
      'parse_error',
      JSON.stringify(list[0])?.slice(0, 500),
    )
  }
  warnings.push(
    `${command} 有 ${bad.length}/${list.length} 条没有${field}字段（首条缺失项的顶层字段：${keysOf(bad[0])}），这些条目每次同步都会重复播报`,
  )
}

/** issue get 的 status；顶层没有就看 {issue: {...}}；都没有则抛 parse_error 并列出顶层字段，方便对照 CLI 输出 */
function extractStatus(raw: unknown): string {
  const top = asRecord(raw)
  if (typeof top?.status === 'string') return top.status
  const inner = asRecord(top?.issue)
  if (typeof inner?.status === 'string') return inner.status
  const shape = top ? `顶层字段：${keysOf(top)}` : `返回值是 ${typeof raw}`
  throw new MulticaCliError(`issue get 返回的 JSON 里没有 status 字段（${shape}）`, 'parse_error', JSON.stringify(raw)?.slice(0, 500))
}

/**
 * 拉游标之后的评论并推进 lastCommentAt / lastCommentIds；失败记警告、游标不动。
 * 早于游标的不算新（补发的旧评论）；等于游标那一刻的只有 id 不在 lastCommentIds 里才算新；
 * created_at 解析不了的保守地当作新。
 */
async function pullComments(runner: MulticaRunner, issueId: string, cursor: Cursor, warnings: string[]): Promise<Comment[]> {
  const since = ms(cursor.lastCommentAt)
  const args = ['issue', 'comment', 'list', issueId]
  if (cursor.lastCommentAt) {
    // 比游标早 1 秒：服务端若按开区间过滤且只有秒级精度，与游标同一秒的其它评论才拿得到；重复返回的靠下面的过滤去掉
    args.push('--since', Number.isNaN(since) ? cursor.lastCommentAt : new Date(since - 1000).toISOString())
  }
  args.push('--compact')
  let list: Comment[]
  try {
    list = await readList<Comment>(runner, args, ['comments', 'items'])
    checkShape(list, (c) => !Number.isNaN(ms(asRecord(c)?.created_at)), 'issue comment list', '可解析的 created_at ', warnings)
  } catch (e) {
    warnings.push(`拉取评论失败：${describe(e)}`)
    return []
  }

  const seen = new Set(cursor.lastCommentIds ?? [])
  const fresh = list.filter((c) => {
    const t = ms(c.created_at)
    if (Number.isNaN(since) || Number.isNaN(t) || t > since) return true
    const id = idOf(c)
    return t === since && id !== undefined && !seen.has(id)
  })

  const times = fresh.map((c) => ms(c.created_at)).filter((t) => !Number.isNaN(t))
  if (times.length) {
    const newMax = Math.max(...times)
    const idsAt = (t: number) =>
      list
        .filter((c) => ms(c.created_at) === t)
        .map(idOf)
        .filter((id): id is string => id !== undefined)
    if (Number.isNaN(since) || newMax > since) {
      cursor.lastCommentAt = fresh.find((c) => ms(c.created_at) === newMax)!.created_at
      setIds(cursor, idsAt(newMax))
    } else {
      // 只有与游标同一时刻的新评论：时间不动，把它们的 id 记进去
      setIds(cursor, [...seen, ...idsAt(newMax)])
    }
  }
  return fresh
}

function setIds(cursor: Cursor, ids: string[]): void {
  const unique = [...new Set(ids)]
  if (unique.length) cursor.lastCommentIds = unique
  else delete cursor.lastCommentIds
}

/** issue runs；失败返回 null（与"没有运行记录"的 [] 区分开） */
async function pullRuns(runner: MulticaRunner, issueId: string, warnings: string[]): Promise<AgentTask[] | null> {
  try {
    return await readList<AgentTask>(runner, ['issue', 'runs', issueId], ['runs', 'tasks', 'items'])
  } catch (e) {
    warnings.push(`拉取运行记录（issue runs）失败：${describe(e)}`)
    return null
  }
}

/** 0.6.0 上 issue runs 最新在前；每条都有可解析的 created_at 时按它挑最新，否则信任顺序取第一条 */
function pickLatest(runs: AgentTask[]): AgentTask | undefined {
  if (runs.length === 0) return undefined
  const times = runs.map((r) => ms(asRecord(r)?.created_at))
  if (times.some(Number.isNaN)) return runs[0]
  let best = 0
  times.forEach((t, i) => {
    if (t > times[best]) best = i
  })
  return runs[best]
}

function summarizeRun(task: AgentTask): RunSummary {
  const rec = asRecord(task) ?? {}
  const out: RunSummary = {
    id: typeof rec.id === 'string' ? rec.id : '',
    status: typeof rec.status === 'string' ? rec.status : '未知',
    error: typeof rec.error === 'string' ? rec.error : null,
  }
  if (typeof rec.result === 'string') {
    if (rec.result.trim()) out.output = rec.result
  } else {
    const result = asRecord(rec.result)
    if (typeof result?.output === 'string' && result.output.trim()) out.output = result.output
    if (typeof result?.pr_url === 'string' && result.pr_url.trim()) out.prUrl = result.pr_url
  }
  return out
}

/**
 * 最近一次运行的新消息，并推进 lastRunId / lastRunSeq。
 * 同一个 run：带 --since <lastRunSeq>，只前进 seq。换了 run：不带 --since 全量拉，seq 从新 run 重新计。
 * 失败或形状对不上：记警告，run 游标完全不动，下次同步原样重试。
 */
async function pullRunMessages(
  runner: MulticaRunner,
  issueId: string,
  run: RunSummary,
  cursor: Cursor,
  warnings: string[],
): Promise<RunMessage[]> {
  const sameRun = cursor.lastRunId === run.id
  const args = ['issue', 'run-messages', run.id, '--issue', issueId]
  if (sameRun && cursor.lastRunSeq !== undefined) args.push('--since', String(cursor.lastRunSeq))
  let list: RunMessage[]
  try {
    list = await readList<RunMessage>(runner, args, ['messages', 'items'])
    checkShape(list, (m) => !Number.isNaN(seqOf(m)), 'issue run-messages', '数字 seq ', warnings)
  } catch (e) {
    warnings.push(`拉取 run ${run.id} 的执行消息失败：${describe(e)}`)
    return []
  }
  const floor = sameRun ? cursor.lastRunSeq : undefined
  const fresh = list.filter((m) => {
    const s = seqOf(m)
    return Number.isNaN(s) || floor === undefined || s > floor
  })
  const seqs = fresh.map(seqOf).filter((s) => !Number.isNaN(s))
  if (!sameRun) {
    cursor.lastRunId = run.id
    // 换 run 后旧的 seq 没有意义；用 delete 而不是赋 undefined，游标对象里才不会多出一个键
    delete cursor.lastRunSeq
  }
  if (seqs.length) cursor.lastRunSeq = Math.max(cursor.lastRunSeq ?? -Infinity, ...seqs)
  return fresh
}

/**
 * 拉一条 issue 的进展。issue get 失败直接抛出（sync 命令据此标注并跳过这条，设计 §10）；
 * 评论 / runs / run-messages 任一步失败只记 warnings，返回已经拿到的部分，对应游标不动。
 * 只有确实拿到最近一次 run 时才查 run-messages。
 */
export async function pullIssue(runner: MulticaRunner, item: IssueItem): Promise<PullResult> {
  const issueId = item.multica?.issueId
  if (!issueId) {
    throw new Error(`「${item.title}」（${item.id}）在 issues.json 里没有 multica.issueId，无法同步；请先用 handoff 建好 issue`)
  }
  const cursor: Cursor = { ...(item.cursor ?? {}) }
  const previousStatus = cursor.lastStatus
  const previousRunId = cursor.lastRunId
  const warnings: string[] = []

  const status = extractStatus(await runner.json<unknown>(['issue', 'get', issueId]))
  cursor.lastStatus = status
  const newComments = await pullComments(runner, issueId, cursor, warnings)

  const runs = await pullRuns(runner, issueId, warnings)
  const latest = runs ? pickLatest(runs) : undefined
  let latestRun: RunSummary | null = null
  let newRunMessages: RunMessage[] = []
  if (latest) {
    latestRun = summarizeRun(latest)
    if (latestRun.id) {
      newRunMessages = await pullRunMessages(runner, issueId, latestRun, cursor, warnings)
    } else {
      warnings.push(`issue runs 返回的最新一条没有 id 字段（顶层字段：${keysOf(latest)}），跳过执行消息`)
    }
  }

  return { status, previousStatus, previousRunId, newComments, latestRun, newRunMessages, cursor, warnings }
}
