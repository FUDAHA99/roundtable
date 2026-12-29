// 工作流接口（v0.2 设计第 9 节）：CRUD、从预置新建、手动运行、运行记录、继续 / 取消、cron 预览。
import { zValidator } from '@hono/zod-validator'
import type { Hono } from 'hono'
import { z } from 'zod'
import { describeCron, isValidCron, nextCronRun } from '@roundtable/core/workflow/cron'
import { WorkflowError } from '@roundtable/core/workflow/store'
import { COMPANY_PREFIX as P, rt, type CompanyEnv } from '../company-context.js'
import { ApiError } from '../errors.js'
import type { PluginManager } from '../plugins.js'

const onInvalid = (result: { success: boolean; error?: unknown }) => {
  if (!result.success) throw ApiError.badRequest(z.prettifyError(result.error as z.ZodError))
}
const IdParam = z.object({ id: z.string().min(1) })
const RunParam = z.object({ runId: z.string().min(1) })

function toApiError(e: unknown): ApiError {
  if (e instanceof WorkflowError)
    return new ApiError(e.code === 'not_found' || e.code === 'run_not_found' ? 404 : e.code === 'conflict' ? 409 : 400, e.code, e.message)
  if (e instanceof ApiError) return e
  return ApiError.conflict((e as Error).message, 'workflow_failed')
}

async function jsonBody(c: { req: { json: () => Promise<unknown> } }): Promise<unknown> {
  try {
    return await c.req.json()
  } catch {
    throw ApiError.badRequest('请求体不是合法的 JSON')
  }
}

export function registerWorkflowRoutes(app: Hono<CompanyEnv>, plugins?: PluginManager): void {
  const W = `${P}/workflows`

  app.get(W, async (c) => c.json({ workflows: await rt(c).workflows.list() }))

  app.post(W, async (c) => {
    const body = await jsonBody(c)
    try {
      return c.json(await rt(c).workflows.create(body), 201)
    } catch (e) {
      throw toApiError(e)
    }
  })

  /** 从预置新建：source 是 'builtin' 或插件 id，name 是预置名 */
  app.post(
    `${W}/from-preset`,
    zValidator('json', z.object({ source: z.string().min(1), name: z.string().min(1) }), onInvalid),
    async (c) => {
      const { source, name } = c.req.valid('json')
      const entry = plugins?.catalog().workflowPresets.find((x) => x.source === source && x.preset.name === name)
      if (!entry) throw new ApiError(404, 'preset_not_found', '没有这个工作流预置')
      try {
        return c.json(await rt(c).workflows.create(entry.preset), 201)
      } catch (e) {
        throw toApiError(e)
      }
    },
  )

  /** cron 预览：合法性、下一次触发、人话 */
  app.get(
    `${W}/cron`,
    zValidator('query', z.object({ expr: z.string().min(1), tz: z.string().default('Asia/Shanghai') }), onInvalid),
    (c) => {
      const { expr, tz } = c.req.valid('query')
      if (!isValidCron(expr)) return c.json({ valid: false, description: 'cron 表达式不合法' })
      try {
        const next = nextCronRun(expr, new Date(), tz)
        return c.json({ valid: true, next: next?.toISOString(), description: describeCron(expr) })
      } catch (e) {
        return c.json({ valid: false, description: (e as Error).message })
      }
    },
  )

  /** 运行记录列表（要放在 /:id 之前，免得 runs 被当成 id） */
  app.get(`${W}/runs`, async (c) => c.json({ runs: await rt(c).workflows.listRuns() }))

  app.get(`${W}/runs/:runId`, zValidator('param', RunParam, onInvalid), async (c) => {
    try {
      return c.json(await rt(c).workflows.mustGetRun(c.req.valid('param').runId))
    } catch (e) {
      throw toApiError(e)
    }
  })

  app.post(`${W}/runs/:runId/continue`, zValidator('param', RunParam, onInvalid), async (c) => {
    try {
      return c.json(await rt(c).workflowRunner.continueRun(c.req.valid('param').runId))
    } catch (e) {
      throw toApiError(e)
    }
  })

  app.post(`${W}/runs/:runId/cancel`, zValidator('param', RunParam, onInvalid), async (c) => {
    try {
      return c.json(await rt(c).workflowRunner.cancel(c.req.valid('param').runId))
    } catch (e) {
      throw toApiError(e)
    }
  })

  app.get(`${W}/:id`, zValidator('param', IdParam, onInvalid), async (c) => {
    try {
      return c.json(await rt(c).workflows.mustGet(c.req.valid('param').id))
    } catch (e) {
      throw toApiError(e)
    }
  })

  app.put(`${W}/:id`, zValidator('param', IdParam, onInvalid), async (c) => {
    const body = await jsonBody(c)
    try {
      return c.json(await rt(c).workflows.update(c.req.valid('param').id, body))
    } catch (e) {
      throw toApiError(e)
    }
  })

  app.delete(`${W}/:id`, zValidator('param', IdParam, onInvalid), async (c) => {
    try {
      await rt(c).workflows.remove(c.req.valid('param').id)
      return c.json({ ok: true })
    } catch (e) {
      throw toApiError(e)
    }
  })

  app.get(`${W}/:id/runs`, zValidator('param', IdParam, onInvalid), async (c) => {
    try {
      const id = c.req.valid('param').id
      await rt(c).workflows.mustGet(id)
      return c.json({ runs: await rt(c).workflows.listRuns(id) })
    } catch (e) {
      throw toApiError(e)
    }
  })

  /** 轮换 Webhook 令牌 */
  app.post(`${W}/:id/rotate-token`, zValidator('param', IdParam, onInvalid), async (c) => {
    try {
      return c.json(await rt(c).workflows.rotateWebhookToken(c.req.valid('param').id))
    } catch (e) {
      throw toApiError(e)
    }
  })

  /** 手动运行；会议在后台进行，这里只返回已建立的运行记录 */
  app.post(
    `${W}/:id/run`,
    zValidator('param', IdParam, onInvalid),
    zValidator('json', z.object({ input: z.string().max(20_000).optional() }).optional(), onInvalid),
    async (c) => {
      const body = c.req.valid('json') ?? {}
      try {
        return c.json(await rt(c).workflowRunner.start(c.req.valid('param').id, body.input), 202)
      } catch (e) {
        throw toApiError(e)
      }
    },
  )
}
