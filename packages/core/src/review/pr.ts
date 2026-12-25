// 一键推送工位隔离分支并创建 GitHub Pull Request / GitLab Merge Request（v1.2 包 3）：
// 核心巧思：利用无副作用的 snapshotWorktreeCommit 生成完整提交对象并直接 push 到远端分支，
// 完全不移动本地 worktree 的 HEAD，从而保持本地暂存区（staged diff）不变量 100% 完好，
// 用户推送 PR 后依然可以继续在审阅台查看 Diff、续跑追加修改并再次推送更新 PR，或改在本地直接合并。
import { spawn as nodeSpawn } from 'node:child_process'
import type { Room } from '../engine/types.js'
import type { Task } from '../executor/types.js'
import type { TaskStore } from '../store/task-store.js'
import * as git from './git.js'
import { ReviewError } from './review.js'

export type ParsedRemoteRepo = {
  provider: 'github' | 'gitlab' | 'other'
  host: string
  owner: string
  repo: string
  webBaseUrl: string
  apiBaseUrl?: string
}

/** 解析 git remote URL（支持 HTTPS 与 SSH git@host:owner/repo.git 语法） */
export function parseGitRemoteRepo(rawUrl: string): ParsedRemoteRepo | null {
  const url = rawUrl.trim()
  if (!url) return null

  let host = ''
  let pathPart = ''

  const sshMatch = url.match(/^(?:ssh:\/\/)?git@([^:/]+)(?::\d+)?[:/](.+)$/i)
  if (sshMatch) {
    host = sshMatch[1]!.toLowerCase()
    pathPart = sshMatch[2]!
  } else {
    try {
      const u = new URL(url)
      if (u.protocol !== 'http:' && u.protocol !== 'https:' && u.protocol !== 'ssh:') return null
      host = u.hostname.toLowerCase()
      pathPart = u.pathname.replace(/^\/+/, '')
    } catch {
      return null
    }
  }

  const cleanPath = pathPart.replace(/\.git$/i, '').replace(/^\/+|\/+$/g, '')
  const segs = cleanPath.split('/').filter(Boolean)
  if (segs.length < 2) return null

  const repo = segs[segs.length - 1]!
  const owner = segs.slice(0, -1).join('/')
  const isGithub = host === 'github.com' || host.includes('github')
  const isGitlab = host === 'gitlab.com' || host.includes('gitlab')

  const webBaseUrl = `https://${host}/${owner}/${repo}`
  const apiBaseUrl =
    host === 'github.com'
      ? 'https://api.github.com'
      : isGithub
        ? `https://${host}/api/v3`
        : undefined

  return {
    provider: isGithub ? 'github' : isGitlab ? 'gitlab' : 'other',
    host,
    owner,
    repo,
    webBaseUrl,
    ...(apiBaseUrl ? { apiBaseUrl } : {}),
  }
}

export function buildPullRequestBody(args: {
  task: Task
  room: Room
  decisions?: string[]
}): string {
  const { task, room, decisions } = args
  const parts: string[] = [
    `## 任务背景（来自圆桌「${room.title}」）`,
    task.description.trim() || '（按任务标题执行）',
  ]

  if (task.acceptance?.trim()) {
    parts.push('', '## 验收标准', task.acceptance.trim())
  }

  if (decisions && decisions.length > 0) {
    parts.push('', '## 关联会议决议', ...decisions.map((d) => `- ${d}`))
  }

  if (task.result?.summary?.trim()) {
    parts.push('', '## 工位变更总结', task.result.summary.trim())
  }

  if (task.result?.verification) {
    const v = task.result.verification
    parts.push(
      '',
      '## 隔离分支质检记录',
      `- 命令：\`${v.command}\``,
      `- 结果：${v.ok ? `✅ 通过（耗时 ${(v.durationMs / 1000).toFixed(1)}s）` : `❌ 未通过（退出码 ${v.exitCode ?? '超时'}）`}`,
    )
  }

  if (task.result?.aiReview) {
    const r = task.result.aiReview
    const badge = r.verdict === 'approve' ? '✅ 建议合入' : r.verdict === 'concern' ? '⚠️ 需留意边界' : '❌ 建议修改'
    parts.push(
      '',
      `## 圆桌岗位交叉预审（${r.reviewerName} · ${r.reviewerTitle}）`,
      `- 结论：**${badge}** — ${r.summary}`,
      ...r.highlights.map((h) => `- ✓ ${h}`),
      ...r.concerns.map((c) => `- ⚠ ${c.file ? `\`${c.file}\`: ` : ''}${c.comment}`),
    )
  }

  parts.push('', `---`, `*由 Roundtable（圆桌）工位任务 \`${task.id}\` 自动生成*`)
  return parts.join('\n')
}

export type CreateTaskPrResult = {
  task: Task
  pushed: boolean
  branch: string
  baseBranch: string
  /** 正式创建的 PR 链接（若无 Token / gh CLI 则为空，此时使用 compareUrl 在浏览器一键打开建 PR 页） */
  prUrl?: string
  prNumber?: number
  compareUrl?: string
  createdVia: 'github_api' | 'gh_cli' | 'compare_url' | 'push_only'
}

export type PushAndCreatePrDeps = {
  tasks: TaskStore
  remote?: string
  baseBranch?: string
  title?: string
  body?: string
  decisions?: string[]
  githubToken?: string
  fetchImpl?: typeof fetch
  /** 测试时可禁用本机 gh CLI 探测以确保确定性 */
  allowGhCli?: boolean
  gitDeps?: git.GitDeps
}

function runGhPrCreate(cwd: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    let stdout = ''
    let settled = false
    const finish = (url: string | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(url)
    }
    const timer = setTimeout(() => finish(null), 25_000)
    try {
      const child = nodeSpawn('gh', args, {
        cwd,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      child.stdout?.on('data', (chunk: Buffer | string) => {
        stdout += chunk.toString()
      })
      child.on('error', () => finish(null))
      child.on('close', (code) => {
        if (code !== 0) return finish(null)
        const urlMatch = stdout.trim().match(/https?:\/\/\S+\/pull\/\d+/)
        finish(urlMatch ? urlMatch[0] : null)
      })
    } catch {
      finish(null)
    }
  })
}

export async function pushAndCreateTaskPr(
  task: Task,
  room: Room,
  deps: PushAndCreatePrDeps,
): Promise<CreateTaskPrResult> {
  if (task.status !== 'needs_review' && task.status !== 'failed') {
    throw new ReviewError('not_reviewable', `任务当前状态为 ${task.status}，只有待审阅或失败的任务能推送创建 PR`)
  }
  if (!room.workspace || !room.workspace.isGit) {
    throw new ReviewError('no_workspace', '房间没有绑定 Git 工作区，无法推送远端分支')
  }
  if (task.inPlace || !task.worktreePath || !task.branch) {
    throw new ReviewError('in_place', '原地执行的任务没有独立隔离分支，无法推送创建 PR')
  }

  const workspace = room.workspace.path
  const remote = deps.remote?.trim() || 'origin'

  let remoteUrl = ''
  try {
    remoteUrl = await git.runGit(workspace, ['remote', 'get-url', remote], deps.gitDeps)
  } catch {
    throw new ReviewError('no_workspace', `当前 Git 仓库尚未配置名为 "${remote}" 的远端地址（请先执行 git remote add origin <url>）`)
  }

  const baseBranch = (deps.baseBranch?.trim() || (await git.currentBranch(workspace, deps.gitDeps))).trim()
  if (!baseBranch || baseBranch === 'HEAD') {
    throw new ReviewError('no_workspace', '主工作区当前处于游离 HEAD 状态，无法确定 PR 目标基线分支')
  }

  const commitMsg = [
    task.title,
    '',
    task.result?.summary?.trim() || '（Roundtable 工位提交）',
    '',
    `Roundtable 任务 ${task.id}`,
  ].join('\n')

  const headRefSha = await git.runGit(task.worktreePath, ['rev-parse', 'HEAD'], deps.gitDeps)
  const snapSha = await git.snapshotWorktreeCommit(task.worktreePath, commitMsg, deps.gitDeps)
  if (snapSha === headRefSha) {
    throw new ReviewError('not_reviewable', '当前工位没有任何文件改动可推送')
  }

  // 直接将无副作用快照提交推送到远端任务专属分支
  try {
    await git.runGit(workspace, ['push', '--force', remote, `${snapSha}:refs/heads/${task.branch}`], {
      ...deps.gitDeps,
      timeoutMs: deps.gitDeps?.timeoutMs ?? 120_000,
    })
  } catch (e) {
    throw new ReviewError('no_workspace', `推送分支 ${task.branch} 到远端 ${remote} 失败：${(e as Error).message}`)
  }

  const parsedRemote = parseGitRemoteRepo(remoteUrl)
  const prTitle = deps.title?.trim() || task.title
  const prBody = deps.body?.trim() || buildPullRequestBody({ task, room, decisions: deps.decisions })
  const fetchImpl = deps.fetchImpl ?? fetch

  let prUrl: string | undefined
  let prNumber: number | undefined
  let compareUrl: string | undefined
  let createdVia: CreateTaskPrResult['createdVia'] = 'push_only'

  if (parsedRemote?.provider === 'github') {
    compareUrl = `${parsedRemote.webBaseUrl}/compare/${encodeURIComponent(baseBranch)}...${encodeURIComponent(task.branch)}?expand=1`
    const token = deps.githubToken?.trim() || process.env.GITHUB_TOKEN?.trim() || process.env.GH_TOKEN?.trim()

    if (token && parsedRemote.apiBaseUrl) {
      const headers = {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'content-type': 'application/json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'roundtable-pr-publisher',
      }
      const repoApi = `${parsedRemote.apiBaseUrl}/repos/${parsedRemote.owner}/${parsedRemote.repo}`
      // 先查同分支是否已有 open PR
      const existingRes = await fetchImpl(
        `${repoApi}/pulls?head=${encodeURIComponent(`${parsedRemote.owner}:${task.branch}`)}&state=open`,
        { headers },
      ).catch(() => null)
      if (existingRes?.ok) {
        const list = (await existingRes.json()) as Array<{ number: number; html_url: string }>
        if (list.length > 0 && list[0]) {
          prNumber = list[0].number
          prUrl = list[0].html_url
          await fetchImpl(`${repoApi}/pulls/${prNumber}`, {
            method: 'PATCH',
            headers,
            body: JSON.stringify({ title: prTitle, body: prBody }),
          }).catch(() => null)
          createdVia = 'github_api'
        }
      }
      if (!prUrl) {
        const createRes = await fetchImpl(`${repoApi}/pulls`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            title: prTitle,
            head: task.branch,
            base: baseBranch,
            body: prBody,
          }),
        }).catch(() => null)
        if (createRes?.ok) {
          const created = (await createRes.json()) as { number: number; html_url: string }
          prNumber = created.number
          prUrl = created.html_url
          createdVia = 'github_api'
        }
      }
    }

    if (!prUrl && deps.allowGhCli !== false) {
      const ghUrl = await runGhPrCreate(workspace, [
        'pr',
        'create',
        '--repo',
        `${parsedRemote.owner}/${parsedRemote.repo}`,
        '--head',
        task.branch,
        '--base',
        baseBranch,
        '--title',
        prTitle,
        '--body',
        prBody,
      ])
      if (ghUrl) {
        prUrl = ghUrl
        const numMatch = ghUrl.match(/\/pull\/(\d+)/)
        if (numMatch) prNumber = Number(numMatch[1])
        createdVia = 'gh_cli'
      }
    }

    if (!prUrl && compareUrl) {
      createdVia = 'compare_url'
    }
  } else if (parsedRemote?.provider === 'gitlab') {
    compareUrl = `${parsedRemote.webBaseUrl}/-/merge_requests/new?merge_request[source_branch]=${encodeURIComponent(task.branch)}&merge_request[target_branch]=${encodeURIComponent(baseBranch)}&merge_request[title]=${encodeURIComponent(prTitle)}`
    createdVia = 'compare_url'
  }

  const savedUrl = prUrl ?? compareUrl
  const updatedTask = savedUrl
    ? await deps.tasks.updateTask(task.roomId, task.id, (cur) => ({
        ...cur,
        prUrl: savedUrl,
        ...(prNumber ? { prNumber } : {}),
      }))
    : task

  return {
    task: updatedTask,
    pushed: true,
    branch: task.branch,
    baseBranch,
    ...(prUrl ? { prUrl } : {}),
    ...(prNumber ? { prNumber } : {}),
    ...(compareUrl ? { compareUrl } : {}),
    createdVia,
  }
}
