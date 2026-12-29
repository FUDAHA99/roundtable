// 给 agent 的任务提示词（设计文档 7.4）：标题、说明、验收标准、本轮决议与待定、公司档案摘要、固定约束。
// agent 不 commit：改动由应用在审阅通过后合并，diff 边界才干净。
import type { Room } from '../engine/types.js'
import { HELP_INSTRUCTION } from './help.js'
import type { Task } from './types.js'

export type StagedTaskAttachment = {
  name: string
  /** 相对于工位工作目录的路径，如 .roundtable/attachments/att1-ui.png */
  relativePath: string
}

export type BriefContext = {
  task: Task
  room: Room
  /** 公司档案原文（可空） */
  company?: string
  /** 本轮提取里的决议 / 待定，给 agent 背景 */
  decisions?: string[]
  openQuestions?: string[]
  /** 续跑时用户追加的话 */
  instruction?: string
  /** 工作区是否有 git 隔离；原地执行时提示更谨慎 */
  inPlace?: boolean
  /** 知识库检索到的相关资料（已排版，v0.2） */
  knowledge?: string
  /** 讨论室同步到工位目录的截图与图片（v0.9） */
  attachments?: StagedTaskAttachment[]
  /** 已完成的前置依赖任务摘要（v1.1 DAG 接力：告知当前工位前置任务已改了哪些文件） */
  prerequisites?: Array<{ title: string; summary?: string; changedFiles?: string[]; inheritedInWorktree: boolean }>
}

const COMPANY_MAX = 1200

export function buildTaskPrompt(ctx: BriefContext): string {
  const { task, room } = ctx
  const parts: string[] = []

  if (ctx.instruction) {
    parts.push(
      '# 追加指令',
      ctx.instruction.trim(),
      '',
      '以下是这个任务原本的说明，供你回顾；请在已有改动的基础上继续，不要推翻已完成的部分。',
      '',
    )
  }

  parts.push(`# 任务：${task.title}`, '')
  parts.push('## 要做什么', task.description.trim() || '（没有更多说明，按标题理解）', '')
  if (task.acceptance?.trim()) parts.push('## 验收标准', task.acceptance.trim(), '')
  if (task.targetFiles && task.targetFiles.length > 0) {
    parts.push('## 预计涉及的文件或模块（供定位参考）', ...task.targetFiles.map((f) => `- \`${f}\``), '')
  }
  if (ctx.prerequisites && ctx.prerequisites.length > 0) {
    parts.push('## 已完成的前置依赖任务')
    for (const pre of ctx.prerequisites) {
      const note = pre.inheritedInWorktree ? '（其代码改动已包含在你当前的工作目录中，可直接基于它开发）' : ''
      parts.push(`- **${pre.title}**${note}`)
      if (pre.changedFiles && pre.changedFiles.length > 0) {
        parts.push(
          `  变更文件：${pre.changedFiles
            .slice(0, 8)
            .map((f) => `\`${f}\``)
            .join('、')}`,
        )
      }
      if (pre.summary?.trim()) {
        parts.push(`  完成摘要：${pre.summary.trim().replace(/\s+/g, ' ').slice(0, 260)}`)
      }
    }
    parts.push('')
  }

  if ((ctx.decisions?.length ?? 0) > 0 || (ctx.openQuestions?.length ?? 0) > 0) {
    parts.push(`## 讨论背景（来自「${room.title}」的会议）`)
    if (room.topic.trim()) parts.push(`议题：${room.topic.trim()}`)
    if (ctx.decisions?.length) parts.push('已定的事：', ...ctx.decisions.map((d) => `- ${d}`))
    if (ctx.openQuestions?.length)
      parts.push('还没定的事（遇到时按最合理的方式处理并在总结里说明）：', ...ctx.openQuestions.map((q) => `- ${q}`))
    parts.push('')
  }

  if (ctx.knowledge?.trim()) parts.push('## 相关背景', ctx.knowledge.trim(), '')

  if (ctx.attachments && ctx.attachments.length > 0) {
    parts.push(
      '## 讨论附图（已同步到当前工作目录，需要时可直接打开查看）',
      ...ctx.attachments.map((a) => `- ${a.name}：\`${a.relativePath}\``),
      '',
    )
  }

  const company = (ctx.company ?? '').trim()
  if (company) {
    const cps = [...company]
    parts.push('## 公司档案', cps.length > COMPANY_MAX ? cps.slice(0, COMPANY_MAX).join('') + '…' : company, '')
  }

  parts.push(
    '## 约束',
    '- 只改与本任务相关的文件，不做顺手的重构。',
    '- 不要执行 git commit / push / checkout / reset；改动留在工作目录里，由应用审阅后合并。',
    ctx.inPlace
      ? '- 这个目录没有版本控制隔离，改动直接落在用户的项目上：每次改文件前先读懂，不删不相关的东西。'
      : '- 你在一个独立的 git worktree 里，主分支不受影响。',
    HELP_INSTRUCTION,
    '- 完成后用三到五句话总结：改了什么文件、怎么验证的、有什么没做完或没把握的。',
  )
  return parts.join('\n')
}
