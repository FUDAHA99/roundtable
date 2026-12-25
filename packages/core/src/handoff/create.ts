import { join } from 'node:path'
import { z } from 'zod'
import type { Config } from '../config.js'
import { MulticaCliError, describeCliError, type MulticaRunner } from '../multica/cli.js'
import { IssueCreatedSchema } from '../multica/types.js'
import { localDateString, writeAtomic } from '../store.js'
import type { ActionItem, IssueItem } from '../types.js'

export type CreateDeps = {
  runner: MulticaRunner
  cfg: Config
  sessionDir: string
  sessionTitle: string
  now?: () => Date
}

export function renderDescription(a: ActionItem, sessionTitle: string, date: string): string {
  return [
    a.description.trim(),
    '',
    '## 为什么这样定',
    a.rationale.trim(),
    '',
    `来源：roundtable 讨论「${sessionTitle}」${date}`,
    '',
  ].join('\n')
}

export function buildCreateArgs(item: IssueItem, a: ActionItem, cfg: Config, descFile: string): string[] {
  const args = ['issue', 'create', '--title', item.title, '--description-file', descFile, '--priority', a.priority, '--status', 'backlog']
  if (cfg.multica.projectId) args.push('--project', cfg.multica.projectId)
  return args
}

export function buildAssignArgs(issueId: string, agent: string): string[] {
  return ['issue', 'assign', issueId, '--to', agent, '--no-start']
}

export function buildTodoArgs(issueId: string): string[] {
  return ['issue', 'status', issueId, 'todo']
}

type Step = NonNullable<IssueItem['step']>
const ORDER: Step[] = ['create', 'assign', 'todo']

/** issue create 的 JSON 对不上 IssueCreatedSchema 时抛 parse_error；issue 可能已经建好，提示用户先核对再重试 */
function parseCreated(raw: unknown): z.infer<typeof IssueCreatedSchema> {
  const r = IssueCreatedSchema.safeParse(raw)
  if (r.success) return r.data
  const shape = raw && typeof raw === 'object'
    ? `顶层字段：${Object.keys(raw).join(', ') || '（空对象）'}`
    : `返回值是 ${typeof raw}`
  throw new MulticaCliError(
    `issue create 返回的 JSON 里没有可用的 id 字段（${shape}）：${z.prettifyError(r.error)}。issue 可能已在 multica 建好，重试前请先到 multica 里核对，避免重复创建`,
    'parse_error',
    JSON.stringify(raw)?.slice(0, 500),
  )
}

/**
 * 三步：create（不带 assignee，状态 backlog）→ assign（--no-start）→ status todo。
 * 失败的项从 item.step 记录的那一步续做。
 * 只有 create 需要解析返回的 issue（json）；assign / status 可能什么都不打印，
 * 用 raw 以免 json() 因空输出抛 parse_error，导致下次重试重复建 issue。
 * 返回的 IssueItem 必须始终符合 IssueItemSchema：它会被原样写进 issues.json。
 */
export async function createOne(deps: CreateDeps, item: IssueItem, a: ActionItem): Promise<IssueItem> {
  const now = deps.now ?? (() => new Date())
  const agent = item.assignee ?? deps.cfg.multica.defaultAgent
  let state: IssueItem = { ...item, error: undefined }
  const startAt = item.status === 'failed' && item.step ? ORDER.indexOf(item.step) : 0

  if (startAt > 0 && !item.multica) {
    return {
      ...state,
      status: 'failed',
      step: item.step,
      error: `这一项停在 ${item.step} 步，但 issues.json 里没有 multica.issueId，请手工补上，或把 step 改回 create 重新建 issue`,
    }
  }

  for (const step of ORDER.slice(startAt)) {
    try {
      if (step === 'create') {
        const descFile = `desc-${item.id}.md`
        await writeAtomic(join(deps.sessionDir, descFile), renderDescription(a, deps.sessionTitle, localDateString(now())))
        const raw = await deps.runner.json<unknown>(buildCreateArgs(state, a, deps.cfg, descFile), { cwd: deps.sessionDir })
        const issue = parseCreated(raw)
        state = { ...state, multica: { issueId: issue.id, key: issue.identifier ?? issue.id } }
      } else if (step === 'assign') {
        // 上面的守卫保证续做时 multica 一定在；create 一步成功后也一定在
        await deps.runner.raw(buildAssignArgs(state.multica!.issueId, agent))
        state = { ...state, assignee: agent }
      } else {
        await deps.runner.raw(buildTodoArgs(state.multica!.issueId))
      }
    } catch (e) {
      // 记进 issues.json：泛化提示后面接 CLI 的完整原始输出
      return { ...state, status: 'failed', step, error: describeCliError(e) }
    }
  }
  return { ...state, status: 'created', step: undefined, createdAt: now().toISOString() }
}
