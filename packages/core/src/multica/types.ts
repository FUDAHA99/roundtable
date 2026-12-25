// multica --output json 的类型子集（字段名来自 Korkyzer/multica-mcp src/lib/types.ts）
import { z } from 'zod'

/**
 * issue create --output json 里我们真正依赖的两个字段。0.6.0 的实际形状没探测过（R2 时会话已过期），
 * 所以建 issue 后先用它校验，对不上就干净地失败，不把 undefined 写进 issues.json。
 */
export const IssueCreatedSchema = z.object({ id: z.string().min(1), identifier: z.string().optional() })
export type IssueCreated = z.infer<typeof IssueCreatedSchema>

export type Issue = {
  id: string
  identifier: string
  title: string
  description: string | null
  status: string
  priority: string
  assignee_id: string | null
  project_id: string | null
  created_at: string
  updated_at: string
}

export type Comment = {
  id: string
  issue_id?: string
  author_id: string
  author_type: 'agent' | 'member'
  content: string
  created_at: string
}

export type AgentTask = {
  id: string
  agent_id: string
  issue_id: string
  status: string
  created_at: string
  completed_at: string | null
  error: string | null
  result: { output?: string; pr_url?: string; work_dir?: string } | null
}

/** run-messages 的每一条；字段以探测 R2 记录为准，这里只依赖 seq 和几个可选文本字段 */
export type RunMessage = {
  seq: number
  type?: string
  role?: string
  content?: string
  text?: string
}

/**
 * multica 的 list 类命令有时返回数组，有时返回 {items|comments|runs|messages: []}。
 * 对象里一个请求的键都没有时警告一次并列出顶层字段，方便发现 CLI 输出结构变了。
 */
export function asList<T>(raw: unknown, ...keys: string[]): T[] {
  if (Array.isArray(raw)) return raw as T[]
  if (raw && typeof raw === 'object') {
    for (const k of keys) {
      const v = (raw as Record<string, unknown>)[k]
      if (Array.isArray(v)) return v as T[]
    }
    console.warn(`multica 返回的对象里没有 ${keys.join(' / ')} 数组，顶层字段：${Object.keys(raw).join(', ') || '（空对象）'}`)
  }
  return []
}
