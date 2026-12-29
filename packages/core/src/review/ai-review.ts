// 圆桌岗位 AI Diff 交叉预审（v1.2 包 2）：
// 当编码工位执行完成后，自动或按需邀请房间内的技术/质量/拍板岗位（回避执行者本人）
// 对照「本轮会议决议 + 任务说明与验收标准 + 自动质检结果 + Git Diff」生成结构化预审清单，辅助创始人快速拍板。
import { z } from 'zod'
import type { Persona, Room } from '../engine/types.js'
import type { Task, TaskAiReview, TaskVerification } from '../executor/types.js'
import type { LlmClient } from '../llm.js'
import * as git from './git.js'

const MAX_REVIEW_PATCH_CHARS = 18_000

const AiReviewLlmSchema = z.object({
  verdict: z.enum(['approve', 'concern', 'reject']),
  summary: z.string().min(1),
  highlights: z.array(z.string()).default([]),
  concerns: z
    .array(
      z.object({
        file: z.string().optional(),
        severity: z.enum(['high', 'medium', 'low']).default('medium'),
        comment: z.string().min(1),
      }),
    )
    .default([]),
})

/**
 * 为指定任务挑选房间内最合适的交叉预审岗位：
 * 1. 若调用方显式指定了 preferredPersonaId，直接采用；
 * 2. 否则在房间阵容中排除任务归属人（避免既当运动员又当裁判），按以下优先级挑选：
 *    - 质量/测试部门（quality）或技术部门（engineering）中的拍板人（decide）；
 *    - 质量/测试部门（quality）岗位；
 *    - 技术部门（engineering）岗位；
 *    - 房间指定的拍板人（deciderPersonaId）或主持人（moderatorPersonaId）；
 * 3. 若房间只有 1 位岗位，退回该岗位以独立审阅视角复核。
 */
export function selectReviewerPersona(
  room: Room,
  task: Pick<Task, 'ownerPersonaId'>,
  personas: Persona[],
  preferredPersonaId?: string,
): Persona | undefined {
  if (preferredPersonaId) {
    const picked = personas.find((p) => p.id === preferredPersonaId)
    if (picked) return picked
  }
  const roster = room.personaIds.map((id) => personas.find((p) => p.id === id)).filter((p): p is Persona => Boolean(p))
  if (roster.length === 0) return undefined

  const others = roster.filter((p) => p.id !== task.ownerPersonaId)
  const pool = others.length > 0 ? others : roster

  const techDecider = pool.find((p) => (p.department === 'quality' || p.department === 'engineering') && p.authority === 'decide')
  if (techDecider) return techDecider

  const qa = pool.find((p) => p.department === 'quality')
  if (qa) return qa

  const eng = pool.find((p) => p.department === 'engineering')
  if (eng) return eng

  if (room.deciderPersonaId) {
    const dec = pool.find((p) => p.id === room.deciderPersonaId)
    if (dec) return dec
  }
  if (room.moderatorPersonaId) {
    const mod = pool.find((p) => p.id === room.moderatorPersonaId)
    if (mod) return mod
  }
  return pool[0]
}

export type ReviewTaskWithPersonaInput = {
  task: Task
  room: Room
  llm: Pick<LlmClient, 'chatJson'>
  reviewer?: Persona
  decisions?: string[]
  patch: string
  changedFiles: string[]
  verification?: TaskVerification
  model?: string
  now?: () => Date
}

export async function reviewTaskWithPersona(input: ReviewTaskWithPersonaInput): Promise<TaskAiReview> {
  const { task, room, llm, reviewer, decisions, patch, changedFiles, verification } = input
  const reviewerName = reviewer?.name ?? '审阅官'
  const reviewerTitle = reviewer?.title ?? '代码审阅顾问'
  const now = input.now ?? (() => new Date())

  const personaContext = reviewer
    ? [
        `你是「${reviewer.name}」（职位：${reviewer.title}）。`,
        reviewer.responsibilities.length > 0 ? `你的核心职责：${reviewer.responsibilities.join('；')}。` : '',
        reviewer.concerns.length > 0 ? `你审阅时重点盯防：${reviewer.concerns.join('；')}。` : '',
        reviewer.style ? `你的评价风格：${reviewer.style}。` : '',
      ]
        .filter(Boolean)
        .join('\n')
    : '你是公司资深技术与质量审阅官，负责在代码合入主分支前把关变更质量与需求一致性。'

  const system = `${personaContext}

请严格对照「会议决议」「任务要求与验收标准」「质检命令运行结果」审阅下方编码工位产出的 Git Diff，只输出一个 JSON 对象，包含以下字段：
- verdict: 只能取 "approve" | "concern" | "reject" 之一：
  - "approve": 代码完整落实了任务要求与会议决议，无明显缺陷或安全隐患，可放心合入主分支；
  - "concern": 核心目标已实现，但存在边界情况、测试覆盖缺口或轻微风险，需创始人在合并前留意；
  - "reject": 明显偏离任务目标/会议决议、未修好关键错误、引入明显 Bug / 安全漏洞或误删无关代码，建议打回工位修复。
- summary: 一句话给出直截了当的审阅结论（80 字以内，不要空话套话）。
- highlights: 字符串数组（1~3 条），简明列出本次改动已确认落实到位的关键点。
- concerns: 对象数组（0~5 条；approve 时可为空数组 []），每项含：
  - file: 可选字符串，问题所在的相对文件路径（如 "src/auth.ts"）；
  - severity: "high" | "medium" | "low"；
  - comment: 具体指出什么地方有什么问题、建议怎么改（一针见血，可直接转作修复指令）。

只输出合法 JSON，不要任何额外说明。`

  const clippedPatch =
    patch.length > MAX_REVIEW_PATCH_CHARS
      ? `${patch.slice(0, MAX_REVIEW_PATCH_CHARS)}\n…（Diff 过长，后半部分已截断，请结合变更文件清单审阅）`
      : patch

  const userParts: string[] = [
    `# 讨论室：${room.title}`,
    room.topic ? `议题：${room.topic}` : '',
    decisions && decisions.length > 0 ? `## 本轮会议决议\n${decisions.map((d) => `- ${d}`).join('\n')}` : '',
    `## 任务要求：${task.title}`,
    task.description.trim() || '（无详细说明）',
    task.acceptance?.trim() ? `## 验收标准\n${task.acceptance.trim()}` : '',
    task.result?.summary?.trim() ? `## 执行工位自述总结\n${task.result.summary.trim().slice(0, 1200)}` : '',
    verification
      ? `## 隔离分支质检命令结果\n命令：\`${verification.command}\` → ${verification.ok ? '通过 (exit 0)' : `未通过 (${verification.timedOut ? '超时' : `exit ${verification.exitCode}`})`}${!verification.ok && verification.output ? `\n报错摘要：\n\`\`\`text\n${verification.output.slice(-1500)}\n\`\`\`` : ''}`
      : '',
    `## 变更文件清单（共 ${changedFiles.length} 个）\n${changedFiles.map((f) => `- ${f}`).join('\n') || '（无文件变更）'}`,
    `## Unified Diff\n\`\`\`diff\n${clippedPatch || '（空 Diff）'}\n\`\`\``,
  ].filter(Boolean)

  const parsed = await llm.chatJson(AiReviewLlmSchema, system, userParts.join('\n\n'))

  return {
    verdict: parsed.verdict,
    reviewerName,
    reviewerTitle,
    ...(reviewer?.id ? { reviewerPersonaId: reviewer.id } : {}),
    summary: parsed.summary.trim(),
    highlights: parsed.highlights
      .map((h) => h.trim())
      .filter(Boolean)
      .slice(0, 5),
    concerns: parsed.concerns
      .map((c) => ({
        ...(c.file?.trim() ? { file: c.file.trim() } : {}),
        severity: c.severity,
        comment: c.comment.trim(),
      }))
      .filter((c) => Boolean(c.comment))
      .slice(0, 6),
    reviewedAt: now().toISOString(),
    ...(input.model ? { model: input.model } : {}),
  }
}

/** 从任务隔离 worktree 提取已暂存改动并执行岗位交叉预审 */
export async function runWorktreePersonaReview(args: {
  worktreePath: string
  task: Task
  room: Room
  llm: Pick<LlmClient, 'chatJson'>
  personas: Persona[]
  preferredPersonaId?: string
  decisions?: string[]
  verification?: TaskVerification
  model?: string
  gitDeps?: git.GitDeps
  now?: () => Date
}): Promise<TaskAiReview | undefined> {
  await git.stageAllAndStat(args.worktreePath, args.gitDeps)
  const changedFiles = (await git.stagedFiles(args.worktreePath, args.gitDeps)).map((f) => f.path)
  const patch = await git.stagedPatch(args.worktreePath, args.gitDeps)
  if (changedFiles.length === 0 && !patch.trim()) return undefined

  const reviewer = selectReviewerPersona(args.room, args.task, args.personas, args.preferredPersonaId)
  return reviewTaskWithPersona({
    task: args.task,
    room: args.room,
    llm: args.llm,
    reviewer,
    decisions: args.decisions,
    patch,
    changedFiles,
    verification: args.verification,
    model: reviewer?.model ?? args.model,
    now: args.now,
  })
}

/** 将 AI 预审发现的风险项组装为可直接派回工位续跑修复的清晰指令 */
export function buildAiReviewFixInstruction(review: TaskAiReview): string {
  const header = `${review.reviewerName}（${review.reviewerTitle}）对当前分支改动进行了代码预审（结论：${review.summary}），请针对以下审阅意见逐项完善代码：`
  const items = review.concerns.map((c, idx) => {
    const loc = c.file ? `[\`${c.file}\`] ` : ''
    const sev = c.severity === 'high' ? '【高优】' : c.severity === 'medium' ? '【中优】' : '【建议】'
    return `${idx + 1}. ${sev}${loc}${c.comment}`
  })
  return [header, '', ...(items.length > 0 ? items : [`1. ${review.summary}`])].join('\n')
}
