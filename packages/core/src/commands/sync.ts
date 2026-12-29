import { join } from 'node:path'
import { loadConfig, type Config } from '../config.js'
import { createLlm, type LlmClient } from '../llm.js'
import { MulticaCliError, createMulticaRunner, describeCliError, type MulticaRunner } from '../multica/cli.js'
import { describeMissingCredentials, hasQunicaCredentials, resolveQunicaToken } from '../source/qunica.js'
import { ISSUES_FILE, readIssueState, readMeta, sessionTitleOf, updateIssueState, type Meta } from '../store.js'
import { keyOf, renderDigest } from '../sync/digest.js'
import { postDigest, type PostTarget } from '../sync/post.js'
import { pullIssue, type PullResult } from '../sync/pull.js'
import type { IssueState } from '../types.js'
import { precheck } from './handoff.js'

export type SyncArgs = {
  /** 发回 qunica 房间（会话得是 extract --qunica 拉的，且有凭据；否则只落盘并说明。有凭据但登录失败或 qunica 不可达则先落盘再报错） */
  post: boolean
  /** 让 9router 把摘要压成 200 字要点，完整进度折叠在后面 */
  summarize: boolean
}

export type SyncOpts = {
  /** 配置文件路径（CLI 用），或已加载好的 Config（测试注入） */
  config?: string | Config
  /** 不传则按 cfg.multica.bin 起真实 CLI */
  runner?: MulticaRunner
  /** --summarize 用；不传则按 cfg.llm 建 */
  llm?: LlmClient
  fetchImpl?: typeof fetch
  /** qunica 凭据从这里读（默认 process.env） */
  env?: NodeJS.ProcessEnv
  now?: () => Date
  print?: (line: string) => void
}

export type SyncSummary = {
  /** 最终打印 / 落盘 / 发回的内容（--summarize 时已包好） */
  digest: string
  /** 落盘的 sync-*.md 完整路径 */
  file: string
  posted: boolean
  /** 拉取成功 / 失败（issue get 抛错）的 issue 数 */
  pulled: number
  failed: number
}

export const SUMMARIZE_SYSTEM =
  '你是会议秘书。把下面的 Multica 执行进度压缩成 200 字内的中文要点：保留 issue 编号和状态；运行失败、拉取失败、需要人拍板的事必须提到；不要编造进度。只输出要点，不要标题。'

/**
 * 读 issues.json → multica 预检 → 逐条拉已建 issue 的进展 → 模板摘要（可选 LLM 压缩）
 * → 一次写回成功项的游标和 lastSyncAt → 落盘 sync-<时间>.md，--post 时再发回原房间。
 * 单条 issue get 失败只在摘要里标注跳过（设计 §10）；碰到 auth 则整个中止，issues.json 不动。
 */
export async function syncCommand(sessionDir: string, args: SyncArgs, opts: SyncOpts = {}): Promise<SyncSummary> {
  const cfg = typeof opts.config === 'object' ? opts.config : await loadConfig(opts.config)
  const print = opts.print ?? console.log

  const state = await readState(sessionDir)
  // --post 要用的 meta.json 先读：坏文件在碰 multica 之前就报出来
  const meta: Meta | undefined = args.post ? await readMeta(sessionDir) : undefined
  const created = state.items.filter((i) => i.status === 'created')
  if (created.length === 0) {
    throw new Error(
      `这个会话还没有已创建的 issue（${ISSUES_FILE} 里没有 status 为 created 的项），先运行 npm run bridge -- handoff "${sessionDir}"`,
    )
  }

  const runner = opts.runner ?? createMulticaRunner(cfg.multica.bin)
  await precheck(runner, 'sync')

  // 串行拉：multica CLI 是子进程，并发只会让同一个错误重复 N 次
  const pulls = new Map<string, PullResult>()
  const pullErrors = new Map<string, string>()
  for (const item of created) {
    try {
      pulls.set(item.id, await pullIssue(runner, item))
    } catch (e) {
      if (e instanceof MulticaCliError && e.code === 'auth') {
        // 预检刚过就过期的情况：后面每条都会这样失败，直接中止，不写游标
        throw new Error(
          `拉取 ${keyOf(item)} 时 multica 报未登录或会话已过期，请先运行 multica login，再重新执行 sync（本次没有改动 ${ISSUES_FILE}）`,
          { cause: e },
        )
      }
      pullErrors.set(item.id, describeCliError(e, { oneLine: true }))
    }
  }

  const now = (opts.now ?? (() => new Date()))()
  const sessionTitle = await sessionTitleOf(sessionDir)
  // 用拉取前读到的 items 渲染；"有没有变化"看 PullResult 里的 previousStatus / previousRunId，与写回游标的先后无关
  let digest = renderDigest(state.items, pulls, { now, sessionTitle, pullErrors })

  if (args.summarize) {
    // 模型不可达时在写游标之前失败：下次重跑还能看到同样的新内容
    const llm = opts.llm ?? createLlm(cfg.llm)
    await llm.ping()
    const short = (await llm.chatText(SUMMARIZE_SYSTEM, digest)).trim()
    if (short) digest = withSummary(short, digest)
    else print('模型没有返回摘要，保留完整进度。')
  }

  // 只有成功拉到的项推进游标；全都失败时什么都不写（也不更新 lastSyncAt）
  if (pulls.size > 0) {
    await updateIssueState(sessionDir, (s) => ({
      ...s,
      lastSyncAt: now.toISOString(),
      items: s.items.map((i) => (pulls.has(i.id) ? { ...i, cursor: pulls.get(i.id)!.cursor } : i)),
    }))
  }

  // 先把摘要打出来：之后落盘 / 发回任一步失败，终端上也已经有完整内容
  print(digest)
  print('')
  // 有凭据但换不到 token（密码错、qunica 没开）是硬错误，但要等摘要落盘之后再抛，错误里才有文件可点名
  let qunica: PostTarget | undefined
  let tokenError: unknown
  if (meta) {
    try {
      qunica = await resolvePostTarget(cfg, meta, opts, print)
    } catch (e) {
      tokenError = e
    }
  }
  const { file, posted } = await postDigest({ sessionDir, digest, now, qunica, fetchImpl: opts.fetchImpl })
  if (tokenError) {
    throw new Error(`已保存到 ${file}，但发回 qunica 失败：${(tokenError as Error).message}`, { cause: tokenError })
  }
  print(posted ? `已发回 qunica 房间，并保存到 ${file}` : `已保存到 ${file}，可复制粘贴到讨论房间`)
  return { digest, file, posted, pulled: pulls.size, failed: pullErrors.size }
}

async function readState(sessionDir: string): Promise<IssueState> {
  try {
    return await readIssueState(sessionDir)
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') {
      throw new Error(`找不到 ${join(sessionDir, ISSUES_FILE)}：请确认会话目录正确，或先运行 npm run bridge -- extract 和 handoff 生成它`, {
        cause: e,
      })
    }
    throw e
  }
}

/**
 * --post 的目标。没有房间（不是 extract --qunica 拉的会话）或两种凭据都没有时不算错：说明原因、只落盘。
 * 有凭据但登录失败 / qunica 不可达则抛出（调用方先落盘再报错），和发回失败一样是硬错误；
 * 先用 hasQunicaCredentials 判断，resolveQunicaToken 抛出的就只剩真正的失败（它可能用 QUNICA_EMAIL / QUNICA_PASSWORD 登录一次）。
 */
async function resolvePostTarget(cfg: Config, meta: Meta, opts: SyncOpts, print: (line: string) => void): Promise<PostTarget | undefined> {
  if (!meta.groupId) {
    print('这个会话不是从 qunica 拉取的，没有房间可发回；只落盘。')
    return undefined
  }
  if (!hasQunicaCredentials(cfg, opts.env)) {
    print(`${describeMissingCredentials(cfg).replace(/。$/, '')}；只落盘。`)
    return undefined
  }
  const token = await resolveQunicaToken(cfg, opts.env, opts.fetchImpl)
  return { baseUrl: cfg.qunica.baseUrl, token, groupId: meta.groupId, threadId: meta.threadId, tokenEnv: cfg.qunica.tokenEnv }
}

/** 压缩版在前，完整进度折叠在 <details> 里；空行让 details 内的 Markdown 能正常渲染 */
function withSummary(short: string, digest: string): string {
  return `${short}\n\n<details><summary>完整进度</summary>\n\n${digest}\n\n</details>`
}
