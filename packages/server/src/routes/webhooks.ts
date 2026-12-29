// 公开 Webhook 接收接口（v0.4 设计第 3.2 节）：无需浏览器会话 Cookie，凭高熵工作流令牌鉴权。
import type { Hono } from 'hono'
import type { Workflow } from '@roundtable/core/workflow/types'
import { WorkflowError } from '@roundtable/core/workflow/store'
import { constantTimeTokenEquals, MAX_WEBHOOK_BYTES, parseWebhookPayload } from '@roundtable/core/workflow/webhook'
import type { CompanyRuntime, CompanyRuntimes } from '../companies.js'
import type { CompanyEnv } from '../company-context.js'
import { ApiError } from '../errors.js'

export type WebhookRouteDeps = {
  companies?: CompanyRuntimes
  llmReady?: () => Promise<boolean>
  maxTriggersPerMinute?: number
  now?: () => number
}

async function readBoundedText(req: Request, maxBytes: number): Promise<string> {
  const declared = Number(req.headers.get('content-length') ?? '0')
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new ApiError(413, 'payload_too_large', `Webhook 请求体不能超过 ${Math.floor(maxBytes / 1024)} KB`)
  }
  if (!req.body) return ''
  const reader = req.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > maxBytes) {
        try {
          await reader.cancel()
        } catch {
          // 流在超限时已被对端关闭可忽略
        }
        throw new ApiError(413, 'payload_too_large', `Webhook 请求体不能超过 ${Math.floor(maxBytes / 1024)} KB`)
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder('utf-8').decode(merged)
}

export function registerPublicWebhookRoutes(app: Hono<CompanyEnv>, deps: WebhookRouteDeps): void {
  const maxPerMinute = deps.maxTriggersPerMinute ?? 6
  const now = deps.now ?? (() => Date.now())
  const triggerHistory = new Map<string, number[]>()

  app.post('/api/webhooks/:token', async (c) => {
    if (!deps.companies) throw ApiError.notFound('没有找到对应的 Webhook')
    const token = c.req.param('token')
    const rawText = await readBoundedText(c.req.raw, MAX_WEBHOOK_BYTES)

    // 完整扫描所有公司的全部工作流，不做早退，避免时序差异泄露令牌信息
    let matched: { runtime: CompanyRuntime; workflow: Workflow } | undefined
    for (const runtime of deps.companies.all()) {
      const workflows = await runtime.workflows.list()
      for (const wf of workflows) {
        if (wf.trigger.kind !== 'webhook') continue
        const ok = constantTimeTokenEquals(wf.trigger.token, token)
        if (ok && wf.enabled && !matched) {
          matched = { runtime, workflow: wf }
        }
      }
    }
    if (!matched) throw ApiError.notFound('Webhook 不存在或对应工作流已停用')

    const { runtime, workflow } = matched
    const filter = workflow.trigger.kind === 'webhook' ? workflow.trigger.filter : 'any'
    const parsed = parseWebhookPayload({
      rawText,
      contentType: c.req.header('content-type'),
      githubEvent: c.req.header('x-github-event'),
      filter,
    })

    if (parsed.kind === 'pong') {
      return c.json({ ok: true, status: 'pong', workflowId: workflow.id })
    }
    if (parsed.kind === 'ignored') {
      return c.json({ ok: true, status: 'ignored', workflowId: workflow.id, reason: parsed.reason })
    }
    if (parsed.kind === 'bad_request') {
      throw ApiError.badRequest(parsed.message, 'invalid_webhook_payload')
    }

    // 滑窗频率限制（仅统计实际拉起讨论的请求）
    const ts = now()
    const recent = (triggerHistory.get(workflow.id) ?? []).filter((t) => ts - t < 60_000)
    if (recent.length >= maxPerMinute) {
      triggerHistory.set(workflow.id, recent)
      throw new ApiError(429, 'rate_limited', `Webhook 触发过于频繁（每分钟最多 ${maxPerMinute} 次）`)
    }

    if (deps.llmReady && !(await deps.llmReady())) {
      throw ApiError.conflict('还没有配置讨论模型，无法通过 Webhook 启动会议', 'llm_not_configured')
    }

    try {
      const run = await runtime.workflowRunner.start(workflow.id, parsed.input, { trigger: 'auto' })
      recent.push(ts)
      triggerHistory.set(workflow.id, recent)
      return c.json({ ok: true, status: 'started', workflowId: workflow.id, runId: run.id, roomId: run.roomId }, 202)
    } catch (e) {
      if (e instanceof WorkflowError && e.code === 'conflict') {
        throw ApiError.conflict(e.message, 'workflow_already_running')
      }
      throw e
    }
  })
}
