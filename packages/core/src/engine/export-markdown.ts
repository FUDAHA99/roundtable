// 将讨论室的议题、参会阵容、历轮提取结论、任务进展与发言记录渲染为可直接归档或发到外部协作工具的 Markdown 纪要（v0.5 M2）。
import type { Task } from '../executor/types.js'
import type { RoomExtract } from './session.js'
import { DEPARTMENT_LABELS, type Message, type Persona, type Room, type Turn } from './types.js'

export type RenderRoomMarkdownArgs = {
  companyName?: string
  room: Room
  roster: Persona[]
  turns?: Turn[]
  messages: Message[]
  extracts: RoomExtract[]
  tasks: Task[]
  includeTranscript?: boolean
  exportedAt?: string
}

const ROOM_STATUS_TEXT: Record<Room['status'], string> = {
  idle: '未开始',
  running: '进行中',
  paused: '已暂停',
  converging: '收敛中',
  extracting: '提取结论中',
  ended: '已结束',
}

const TASK_STATUS_TEXT: Record<Task['status'], string> = {
  queued: '排队中',
  running: '执行中',
  needs_input: '待回答问题',
  needs_review: '待审阅',
  merged: '已合并',
  discarded: '已丢弃',
  failed: '失败',
  cancelled: '已取消',
  todo: '人工待办',
  done: '已完成',
}

const PRIORITY_TEXT: Record<string, string> = {
  high: '高',
  medium: '中',
  low: '低',
}

function escapeCell(value: string | undefined): string {
  if (!value) return '—'
  const flat = value.replace(/\r?\n+/g, ' ').replace(/\|/g, '\\|').trim()
  return flat || '—'
}

export function roomExportFilename(room: Pick<Room, 'title'>): string {
  const cleaned = room.title
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s-]+|[.\s-]+$/g, '')
  const base = [...cleaned].slice(0, 60).join('').trim() || '讨论室'
  return `${base}-纪要.md`
}

export function renderRoomMarkdown(args: RenderRoomMarkdownArgs): string {
  const { room, roster, messages, tasks, includeTranscript = true } = args
  const personaById = new Map(roster.map((p) => [p.id, p]))
  const lines: string[] = []

  lines.push(`# ${room.title} — 会议纪要`, '')

  const meta: string[] = []
  if (args.companyName) meta.push(`- **公司**：${args.companyName}`)
  meta.push(`- **状态**：${ROOM_STATUS_TEXT[room.status] ?? room.status}`)
  meta.push(
    `- **讨论模式**：${
      room.mode === 'round_robin' ? `固定轮转（${room.budget.rounds} 轮）` : `主持人调度（最多 ${room.budget.maxSteps} 步）`
    }`,
  )
  if (room.workspace?.path) meta.push(`- **工作区**：\`${room.workspace.path}\`${room.workspace.isGit ? '（Git）' : ''}`)
  meta.push(`- **创建时间**：${room.createdAt}`)
  if (args.exportedAt) meta.push(`- **导出时间**：${args.exportedAt}`)
  lines.push(...meta, '')

  lines.push('## 议题', '', room.topic.trim() || '（未填写议题）', '')

  lines.push('## 参会阵容', '')
  if (roster.length === 0) {
    lines.push('（尚未配置岗位）', '')
  } else {
    for (const p of roster) {
      const badges: string[] = []
      if (room.moderatorPersonaId === p.id) badges.push('主持人')
      if (room.deciderPersonaId === p.id) badges.push('拍板人')
      const badgeSuffix = badges.length > 0 ? `（${badges.join(' · ')}）` : ''
      const dept = DEPARTMENT_LABELS[p.department] ?? p.department
      lines.push(`- **${p.name} · ${p.title}** [${dept}]${badgeSuffix}`)
    }
    lines.push('')
  }

  // 按提取时间正序展示每一轮结论，方便顺着会议推进阅读
  const orderedExtracts = [...args.extracts].sort((a, b) => a.extracted_at.localeCompare(b.extracted_at))
  lines.push('## 会议结论与行动项', '')
  if (orderedExtracts.length === 0) {
    lines.push('（当前暂无已提取的收敛结论）', '')
  } else {
    orderedExtracts.forEach((ex, idx) => {
      const heading = orderedExtracts.length > 1 ? `### 第 ${idx + 1} 轮结论（${ex.extracted_at}）` : `### 结论摘要（${ex.extracted_at}）`
      lines.push(heading, '', ex.summary.trim() || '（无摘要）', '')

      if (ex.decisions.length > 0) {
        lines.push('#### 已达成决议', '')
        for (const d of ex.decisions) lines.push(`- ${d}`)
        lines.push('')
      }
      if (ex.disagreements.length > 0) {
        lines.push('#### 仍存分歧', '')
        for (const d of ex.disagreements) lines.push(`- ${d}`)
        lines.push('')
      }
      if (ex.open_questions.length > 0) {
        lines.push('#### 待拍板问题', '')
        for (const q of ex.open_questions) lines.push(`- ${q}`)
        lines.push('')
      }
      if (ex.action_items.length > 0) {
        lines.push(
          '#### 行动项清单',
          '',
          '| 编号 | 标题 | 负责岗位 | 优先级 | 说明 |',
          '| --- | --- | --- | --- | --- |',
        )
        for (const item of ex.action_items) {
          const owner = (item.ownerPersonaId && personaById.get(item.ownerPersonaId))
            ? `${personaById.get(item.ownerPersonaId)!.name}·${personaById.get(item.ownerPersonaId)!.title}`
            : item.owner_role || '—'
          const prio = PRIORITY_TEXT[item.priority] ?? item.priority
          lines.push(
            `| ${escapeCell(item.id)} | ${escapeCell(item.title)} | ${escapeCell(owner)} | ${escapeCell(prio)} | ${escapeCell(item.description)} |`,
          )
        }
        lines.push('')
      }
    })
  }

  if (tasks.length > 0) {
    const sortedTasks = [...tasks].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    lines.push(
      '## 任务执行进展',
      '',
      '| 任务标题 | 执行者 | 状态 | 结果摘要 |',
      '| --- | --- | --- | --- |',
    )
    for (const t of sortedTasks) {
      const detail = t.result?.summary || t.result?.questions || t.result?.error || t.description
      lines.push(
        `| ${escapeCell(t.title)} | ${escapeCell(t.executor)} | ${escapeCell(TASK_STATUS_TEXT[t.status] ?? t.status)} | ${escapeCell(detail)} |`,
      )
    }
    lines.push('')
  }

  if (includeTranscript) {
    const visible = [...messages]
      .filter((m) => m.kind !== 'failed_step' && m.content.trim().length > 0)
      .sort((a, b) => a.seq - b.seq)
    lines.push('## 讨论记录', '')
    if (visible.length === 0) {
      lines.push('（暂无发言记录）', '')
    } else {
      for (const m of visible) {
        const p = m.senderId ? personaById.get(m.senderId) : undefined
        const speaker = m.senderType === 'user'
          ? '你'
          : p
            ? `${p.name} · ${p.title}`
            : m.senderName
        const tag = m.kind === 'convergence'
          ? ' 【收敛陈述】'
          : m.kind === 'moderator_question'
            ? ' 【主持人提问】'
            : m.kind === 'digest'
              ? ' 【进度摘要】'
              : ''
        lines.push(`### ${speaker}${tag}（${m.createdAt}）`, '', m.content.trim(), '')
      }
    }
  }

  return lines.join('\n').trimEnd() + '\n'
}
