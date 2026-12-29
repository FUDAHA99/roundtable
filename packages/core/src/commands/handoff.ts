import { join } from 'node:path'
import { loadConfig, type Config } from '../config.js'
import { createOne as defaultCreateOne } from '../handoff/create.js'
import { createConsoleIo, reviewItems, type ReviewIo } from '../handoff/review.js'
import { MulticaCliError, createMulticaRunner, ensureMultica, type MulticaRunner } from '../multica/cli.js'
import { EXTRACT_FILE, ISSUES_FILE, readIssueState, readJson, sessionTitleOf, updateIssueState } from '../store.js'
import { ExtractSchema, type ActionItem, type IssueItem, type IssueState } from '../types.js'

// sessionTitleOf 住在 store.ts（会话目录的事）；这里再导出一份，老的引用不用改
export { sessionTitleOf }

export type HandoffOpts = {
  /** 配置文件路径（CLI 用），或已加载好的 Config（测试注入） */
  config?: string | Config
  /** 交互 IO；不传则用 readline，交互结束或命令结束时关闭。注入的 io 由调用方自己关 */
  io?: ReviewIo & { close?(): void }
  /** 不传则按 cfg.multica.bin 起真实 CLI */
  runner?: MulticaRunner
  createOne?: typeof defaultCreateOne
  now?: () => Date
}

/** created / failed / skipped 是命令结束时 issues.json 里的总数；attempted 是这次实际交给 createOne 的项数 */
export type HandoffSummary = { attempted: number; created: number; failed: number; skipped: number }

/**
 * 读会话文件 → multica 预检 → 终端确认 → 逐项三步建 issue，每项完成立即写回 issues.json。
 * created 的项不再动；failed 的项选中后由 createOne 从记录的 step 续做；skipped 的项选中后重新建。
 * 用户按编号只选了一部分时，没选中的 proposed 项记为 skipped，下次仍可重新选中。
 */
export async function handoffCommand(sessionDir: string, opts: HandoffOpts = {}): Promise<HandoffSummary> {
  const cfg = typeof opts.config === 'object' ? opts.config : await loadConfig(opts.config)
  const state = await readSessionFile(sessionDir, ISSUES_FILE, () => readIssueState(sessionDir))
  const extract = await readSessionFile(sessionDir, EXTRACT_FILE, () => readJson(join(sessionDir, EXTRACT_FILE), ExtractSchema))
  const actions = new Map(extract.action_items.map((a) => [a.id, a]))
  for (const it of state.items) {
    if (it.status !== 'created' && !actions.has(it.id)) {
      throw new Error(
        `${ISSUES_FILE} 里的 [${it.id}]「${it.title}」在 ${EXTRACT_FILE} 中找不到对应行动项，两个文件不一致，请核对会话目录 ${sessionDir}`,
      )
    }
  }
  const sessionTitle = await sessionTitleOf(sessionDir)

  const io = opts.io ?? createConsoleIo()
  // 自己建的 readline 在交互一结束就释放：建 issue 期间不占着终端（raw 模式），Ctrl+C 才能直接中止而不是被 readline 吃掉
  const release = () => {
    if (!opts.io) io.close?.()
  }
  try {
    io.print(`会话：${sessionDir}`)
    io.print(`标题：${sessionTitle}`)

    if (state.items.length === 0) {
      io.print(`这个会话没有行动项（${ISSUES_FILE} 的 items 为空），无需 handoff。`)
      return summarize(state, 0)
    }
    if (state.items.every((i) => i.status === 'created')) {
      io.print('所有行动项都已创建，无需再次 handoff。')
      io.print(`下一步：npm run bridge -- sync "${sessionDir}"`)
      return summarize(state, 0)
    }

    printHistory(state, io)

    const runner = opts.runner ?? createMulticaRunner(cfg.multica.bin)
    await precheck(runner)

    // reviewItems 只让 proposed 的项可选；failed / skipped 也要能选中，所以先按 proposed 展示，选中后再按 id 找回原项
    const candidates: IssueItem[] = state.items.map((i) => (i.status === 'created' ? i : { ...i, status: 'proposed' }))
    const { selected } = await reviewItems(candidates, extract.action_items, io)
    release()
    if (selected.length === 0) {
      io.print('没有选中任何行动项，未创建 issue。')
      return summarize(state, 0)
    }

    const chosen = new Set(selected.map((s) => s.id))
    const original = new Map(state.items.map((i) => [i.id, i]))
    // 用户明确只选了一部分：没选中的 proposed 记为 skipped，留下"看过但没建"的痕迹
    const toSkip = state.items.filter((i) => i.status === 'proposed' && !chosen.has(i.id)).map((i) => i.id)
    if (toSkip.length) {
      await updateIssueState(sessionDir, (s) => ({
        ...s,
        items: s.items.map((i) => (toSkip.includes(i.id) ? { ...i, status: 'skipped' as const } : i)),
      }))
    }

    const createOne = opts.createOne ?? defaultCreateOne
    io.print('')
    for (const sel of selected) {
      const orig = original.get(sel.id)!
      const item = resumeFrom(orig, sel)
      const action = actions.get(sel.id)!
      const verb = item.status === 'failed' ? `从 ${item.step} 一步续做` : '创建'
      io.print(`${verb} [${sel.id}] ${item.title} → ${item.assignee ?? cfg.multica.defaultAgent} ...`)
      if (orig.status === 'failed' && orig.multica && sel.title !== orig.title) {
        // 续做不走 issue create，也没有 issue update：multica 里还是旧标题
        io.print(`  注意：[${sel.id}] 已在 multica 建好（${orig.multica.key}），改的标题只写进 ${ISSUES_FILE}，不会改 multica 里的标题`)
      }
      const result = await createOne({ runner, cfg, sessionDir, sessionTitle, now: opts.now }, item, action)
      // 每项一落盘：中途崩溃时前面的结果不丢
      await updateIssueState(sessionDir, (s) => ({ ...s, items: s.items.map((i) => (i.id === result.id ? result : i)) }))
      if (result.status === 'created') io.print(`  ✓ ${result.multica?.key ?? ''}`)
      else io.print(`  ✗ 在 ${result.step} 一步失败：${firstLine(result.error)}`)
    }

    const final = await readIssueState(sessionDir)
    printResult(final, extract.action_items, sessionDir, io)
    return summarize(final, selected.length)
  } finally {
    release()
  }
}

async function readSessionFile<T>(sessionDir: string, name: string, read: () => Promise<T>): Promise<T> {
  try {
    return await read()
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') {
      throw new Error(`找不到 ${join(sessionDir, name)}：请确认会话目录正确，或先运行 npm run bridge -- extract 生成它`, { cause: e })
    }
    throw e
  }
}

/**
 * multica 预检（workspace list）：失败即退出。auth 的提示不依赖 CLI 层的措辞，一定告诉用户去 multica login。
 * sync 命令复用它，只是提示里的命令名不同。
 */
export async function precheck(runner: MulticaRunner, command: 'handoff' | 'sync' = 'handoff'): Promise<void> {
  try {
    await ensureMultica(runner)
  } catch (e) {
    if (!(e instanceof MulticaCliError)) throw e
    if (e.code === 'auth') {
      throw new Error(`multica 预检失败：未登录或会话已过期，请先运行 multica login，再重新执行 ${command}`, { cause: e })
    }
    throw new Error(`multica 预检失败（multica workspace list）：${e.message}`, { cause: e })
  }
}

/**
 * 选中的项带回用户在交互里改过的标题和指派；failed 的项保留 status / step / multica，
 * createOne 据此从失败那一步续做；其余（proposed / skipped）从头建。
 */
function resumeFrom(orig: IssueItem, sel: IssueItem): IssueItem {
  if (orig.status === 'failed') return { ...orig, title: sel.title, assignee: sel.assignee }
  return { ...orig, status: 'proposed', title: sel.title, assignee: sel.assignee, error: undefined }
}

function printHistory(state: IssueState, io: ReviewIo): void {
  const failed = state.items.map((it, i) => ({ it, n: i + 1 })).filter((x) => x.it.status === 'failed')
  if (failed.length) {
    io.print(`上次失败 ${failed.length} 项，选中后从失败的那一步续做：`)
    for (const { it, n } of failed) io.print(`  [${n}] ${it.title} — 停在 ${it.step ?? 'create'}：${firstLine(it.error)}`)
  }
  const skipped = state.items.map((it, i) => ({ it, n: i + 1 })).filter((x) => x.it.status === 'skipped')
  if (skipped.length) io.print(`上次跳过 ${skipped.length} 项，可重新选中：${skipped.map((x) => `[${x.n}]`).join(' ')}`)
}

function printResult(state: IssueState, actions: ActionItem[], sessionDir: string, io: ReviewIo): void {
  io.print('')
  io.print('结果：')
  state.items.forEach((it, i) => {
    const a = actions.find((x) => x.id === it.id)
    const head = `[${i + 1}] ${(a?.priority ?? '').padEnd(6)} ${it.title}  → ${it.assignee ?? '-'}`
    switch (it.status) {
      case 'created':
        io.print(`  ✓ ${head}  ${it.multica?.key ?? ''}`)
        break
      case 'failed':
        io.print(`  ✗ ${head}  在 ${it.step ?? 'create'} 一步失败：${firstLine(it.error)}`)
        break
      case 'skipped':
        io.print(`  – ${head}  已跳过`)
        break
      default:
        io.print(`  – ${head}  未选中`)
    }
  })
  const s = summarize(state, 0)
  io.print(`\n完成：${s.created} 个已创建，${s.failed} 个失败，${s.skipped} 个跳过。`)
  if (s.created) io.print(`下一步：npm run bridge -- sync "${sessionDir}"`)
  if (s.failed) io.print(`失败的项可重新运行 npm run bridge -- handoff "${sessionDir}"，从失败的那一步续做。`)
}

function summarize(state: IssueState, attempted: number): HandoffSummary {
  const count = (status: IssueItem['status']) => state.items.filter((i) => i.status === status).length
  return { attempted, created: count('created'), failed: count('failed'), skipped: count('skipped') }
}

function firstLine(text: string | undefined): string {
  return (text ?? '').split(/\r?\n/, 1)[0] || '（无错误信息）'
}
