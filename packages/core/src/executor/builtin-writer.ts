// 内置非研发岗位「文档/调研执行器」（executor = 'builtin'，v1.2 包 4）：
// 无需本机安装外部编码 CLI，也无需强制绑定代码工作区；直接由归属的圆桌 AI 岗位（产品、市场、财务、法务、架构等）
// 调用讨论模型 + 只读代码/知识库/已授权 MCP 工具现场查证，产出结构化 Markdown 交付文档，并支持带审阅意见多轮续跑修订。
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import type { Persona, Room } from '../engine/types.js'
import type { LlmClient, LlmTool } from '../llm.js'
import type { RunEventDraft, Task, TaskDeliverable } from './types.js'

export const BUILTIN_WRITER_ID = 'builtin'

const DOC_EXTENSIONS = ['.md', '.mdx', '.txt', '.csv', '.html', '.json']

function safeSlug(title: string): string {
  const clean = title
    .trim()
    .replace(/[^\p{L}\p{N}-]+/gu, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
  return [...clean].slice(0, 36).join('').replace(/-+$/, '') || 'deliverable'
}

function pickRelativeDocTarget(task: Task, datePrefix: string): string {
  if (task.result?.deliverable?.relativePath) {
    const prev = task.result.deliverable.relativePath.replace(/\\/g, '/').replace(/^\/+/, '')
    if (prev && !prev.includes('..')) return prev
  }
  for (const raw of task.targetFiles ?? []) {
    const norm = raw.trim().replace(/\\/g, '/').replace(/^\/+/, '')
    if (!norm || norm.includes('..')) continue
    const lower = norm.toLowerCase()
    if (DOC_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
      return norm
    }
  }
  return `deliverables/${datePrefix}-${safeSlug(task.title)}-${task.id.slice(0, 6)}.md`
}

export function resolveDeliverablePath(args: { task: Task; cwd?: string; roomStorageDir: string; now?: Date }): {
  absolutePath: string
  relativePath?: string
} {
  const datePrefix = (args.now ?? new Date()).toISOString().slice(0, 10)
  if (args.cwd) {
    const rel = pickRelativeDocTarget(args.task, datePrefix)
    const abs = resolve(args.cwd, rel)
    return { absolutePath: abs, relativePath: rel }
  }
  if (args.task.result?.deliverable?.path) {
    return { absolutePath: args.task.result.deliverable.path }
  }
  const filename = `${datePrefix}-${safeSlug(args.task.title)}-${args.task.id.slice(0, 8)}.md`
  return { absolutePath: join(args.roomStorageDir, 'deliverables', filename) }
}

export type BuiltinDeliverableRunInput = {
  task: Task
  room: Room
  /** 若房间绑定了工作区，则为隔离 worktree 路径或原地工作区路径；未绑定时为 undefined */
  cwd?: string
  /** 由 TaskQueue.buildPrompt 组装好的完整任务背景提示词 */
  prompt: string
  /** 用户在审阅台输入的续跑修订指令（有则在上一版交付文档基础上迭代修改） */
  instruction?: string
  onEvent: (event: RunEventDraft) => Promise<void>
  signal: AbortSignal
}

export type BuiltinDeliverableRunOutput = {
  summary: string
  deliverable: TaskDeliverable
  tokens?: number
}

export type BuiltinDeliverableRunner = (input: BuiltinDeliverableRunInput) => Promise<BuiltinDeliverableRunOutput>

export function createBuiltinDeliverableRunner(deps: {
  llm: LlmClient
  getPersonas: () => Promise<Persona[]>
  roomStorageDir: (roomId: string) => string
  toolsFor?: (args: { room: Room; persona?: Persona; cwd?: string; signal: AbortSignal }) => Promise<LlmTool[]> | LlmTool[]
  now?: () => Date
}): BuiltinDeliverableRunner {
  const nowFn = deps.now ?? (() => new Date())

  return async (input) => {
    const { task, room, cwd, prompt, instruction, onEvent, signal } = input
    const personas = await deps.getPersonas()
    const owner = task.ownerPersonaId ? personas.find((p) => p.id === task.ownerPersonaId) : undefined

    const target = resolveDeliverablePath({
      task,
      cwd,
      roomStorageDir: deps.roomStorageDir(room.id),
      now: nowFn(),
    })

    let previousContent = task.result?.deliverable?.content
    if (!previousContent) {
      try {
        previousContent = await readFile(target.absolutePath, 'utf8')
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
          throw err
        }
      }
    }

    const personaIdentity = owner
      ? [
          `你是公司岗位「${owner.name}」（职位：${owner.title}）。`,
          owner.responsibilities.length > 0 ? `你的核心职责：${owner.responsibilities.join('；')}。` : '',
          owner.concerns.length > 0 ? `你的专业关注点：${owner.concerns.join('；')}。` : '',
          owner.style ? `你的行文风格：${owner.style}。` : '',
        ]
          .filter(Boolean)
          .join('\n')
      : '你是圆桌专业方案与文档交付专家，负责将会议决议转化为高质量、可直接落地的结构化交付文档。'

    const tools = deps.toolsFor ? await deps.toolsFor({ room, persona: owner, cwd, signal }) : []
    const toolGuide =
      tools.length > 0
        ? '\n你拥有只读查证工具（可查阅工作区代码/目录、检索公司知识库或调用已授权 MCP 服务）。如任务涉及项目现状、既有规范或数据，请先调用工具查证事实再撰写文档。'
        : ''

    const system = `${personaIdentity}${toolGuide}

请针对下方分配给你的任务，直接撰写并输出**完整、正式、排版清晰的 Markdown 交付文档**：
1. 直接以文档正文开头（例如 \`# 标题\`），不要输出“好的，这是为您准备的文档”之类的对话寒暄或外层 \`\`\`markdown 围栏；
2. 内容须具体、可执行、结构严谨（善用小标题、要点列表、Markdown 表格或流程图/清单），严禁空洞套话；
3. 若收到「追加修订指令」与「上一版交付物全文」，请在保留上一版有效内容的基础上精准落实修订意见，并输出修订后的**完整新版全文**（不要只输出局部片段）。`

    const userContent =
      instruction && previousContent
        ? [
            `# 本次修订指令（请优先落实）\n${instruction.trim()}`,
            `# 上一版交付文档全文\n${previousContent}`,
            `# 原始任务背景参考\n${prompt}`,
          ].join('\n\n---\n\n')
        : prompt

    await onEvent({
      type: 'text',
      text: `${owner ? `${owner.name}（${owner.title}）` : '岗位执行器'}开始${instruction && previousContent ? '修订' : '撰写'}《${task.title}》…`,
    })

    let accumulated = ''
    const streamRes = await deps.llm.chatStream({
      system,
      messages: [{ role: 'user', content: userContent }],
      ...(tools.length > 0 ? { tools, maxToolRounds: 4 } : {}),
      model: task.model ?? owner?.model,
      temperature: owner?.temperature,
      signal,
      onDelta: (delta) => {
        accumulated += delta
      },
      onToolStart: (info) => {
        void onEvent({
          type: 'tool_use',
          tool: info.name,
          input: info.argsSummary || '{}',
        }).catch((err: unknown) => {
          console.warn(`[roundtable] 记录文档工位工具调用事件失败：${(err as Error).message}`)
        })
      },
      onToolEnd: (trace) => {
        void onEvent({
          type: 'tool_result',
          tool: trace.name,
          output: trace.resultPreview,
        }).catch((err: unknown) => {
          console.warn(`[roundtable] 记录文档工位工具结果事件失败：${(err as Error).message}`)
        })
      },
    })

    let finalDoc = (streamRes.text || accumulated).trim()
    // 如果模型不小心包了一层最外围 ```markdown ... ```，温和剥掉最外层围栏保持落盘纯净
    const outerFence = finalDoc.match(/^```(?:markdown|md)\r?\n([\s\S]*?)\r?\n```$/i)
    if (outerFence?.[1]) {
      finalDoc = outerFence[1].trim()
    }

    if (!finalDoc) {
      throw new Error('模型未返回任何有效交付文档内容')
    }

    await mkdir(dirname(target.absolutePath), { recursive: true })
    await writeFile(target.absolutePath, `${finalDoc}\n`, 'utf8')

    await onEvent({
      type: 'tool_use',
      tool: 'write_deliverable',
      input: JSON.stringify({ path: target.relativePath ?? target.absolutePath }),
    })

    const firstHeading = finalDoc
      .split(/\r?\n/)
      .find((l) => l.trim().startsWith('#'))
      ?.replace(/^#+\s*/, '')
      .trim()
    const charCount = [...finalDoc].length
    const summary = `${owner ? `${owner.name}（${owner.title}）` : '内置岗位'}已完成交付文档${firstHeading ? `《${firstHeading}》` : `《${task.title}》`}（共 ${charCount} 字${target.relativePath ? `，已写入 \`${target.relativePath}\`` : ''}）。`

    await onEvent({
      type: 'result',
      text: summary,
    })

    const tokens = streamRes.usage ? streamRes.usage.prompt + streamRes.usage.completion : undefined

    return {
      summary,
      deliverable: {
        path: target.absolutePath,
        ...(target.relativePath ? { relativePath: target.relativePath } : {}),
        content: finalDoc,
        ...(task.result?.deliverable?.archivedSourceId ? { archivedSourceId: task.result.deliverable.archivedSourceId } : {}),
      },
      ...(tokens !== undefined ? { tokens } : {}),
    }
  }
}
