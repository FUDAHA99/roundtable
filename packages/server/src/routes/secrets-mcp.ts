// 公司密钥库与 MCP 工具清单的接口（v0.2 设计 8.2 / 8.3）。密钥只写不读。
import { zValidator } from '@hono/zod-validator'
import type { Hono } from 'hono'
import { z } from 'zod'
import { McpError } from '@roundtable/core/executor/mcp'
import { COMPANY_PREFIX as P, rt, type CompanyEnv } from '../company-context.js'
import { CompanySecretsError } from '../company-secrets.js'
import { ApiError } from '../errors.js'

const onInvalid = (result: { success: boolean; error?: unknown }) => {
  if (!result.success) throw ApiError.badRequest(z.prettifyError(result.error as z.ZodError))
}
const NameParam = z.object({ name: z.string().min(1) })
const IdParam = z.object({ id: z.string().min(1) })

function toApiError(e: unknown): ApiError {
  if (e instanceof CompanySecretsError) return new ApiError(e.code === 'not_found' ? 404 : 400, e.code, e.message)
  if (e instanceof McpError) return new ApiError(e.code === 'not_found' ? 404 : e.code === 'plugin_managed' ? 409 : 400, e.code, e.message)
  if (e instanceof ApiError) return e
  return ApiError.conflict((e as Error).message, 'request_failed')
}

async function jsonBody(c: { req: { json: () => Promise<unknown> } }): Promise<unknown> {
  try {
    return await c.req.json()
  } catch {
    throw ApiError.badRequest('请求体不是合法的 JSON')
  }
}

export function registerSecretsAndMcpRoutes(app: Hono<CompanyEnv>): void {
  // ---------- 密钥 ----------
  app.get(`${P}/secrets`, async (c) => c.json({ secrets: await rt(c).secrets.list(), encrypted: rt(c).secrets.encrypted }))

  app.put(`${P}/secrets/:name`, zValidator('param', NameParam, onInvalid), zValidator('json', z.object({ value: z.string() }), onInvalid), async (c) => {
    try {
      return c.json(await rt(c).secrets.set(c.req.valid('param').name, c.req.valid('json').value))
    } catch (e) {
      throw toApiError(e)
    }
  })

  app.delete(`${P}/secrets/:name`, zValidator('param', NameParam, onInvalid), async (c) => {
    try {
      await rt(c).secrets.remove(c.req.valid('param').name)
      return c.json({ ok: true })
    } catch (e) {
      throw toApiError(e)
    }
  })

  // ---------- MCP ----------
  app.get(`${P}/mcp`, async (c) => c.json({ servers: await rt(c).mcp.list() }))

  app.post(`${P}/mcp`, async (c) => {
    const body = await jsonBody(c)
    try {
      return c.json(await rt(c).mcp.create(body), 201)
    } catch (e) {
      throw toApiError(e)
    }
  })

  app.put(`${P}/mcp/:id`, zValidator('param', IdParam, onInvalid), async (c) => {
    const body = await jsonBody(c)
    try {
      return c.json(await rt(c).mcp.update(c.req.valid('param').id, body))
    } catch (e) {
      throw toApiError(e)
    }
  })

  app.delete(`${P}/mcp/:id`, zValidator('param', IdParam, onInvalid), async (c) => {
    try {
      await rt(c).mcp.remove(c.req.valid('param').id)
      return c.json({ ok: true })
    } catch (e) {
      throw toApiError(e)
    }
  })
}
