// 公司密钥库与 MCP 工具清单的接口（v0.2 设计 8.2 / 8.3；v1.3 新增 MCP 连通性与工具清单探测）。密钥只写不读。
import { zValidator } from '@hono/zod-validator'
import type { Hono } from 'hono'
import { z } from 'zod'
import { McpError, McpServerInputSchema, resolveMcpServerRecord } from '@roundtable/core/executor/mcp'
import { DiscussionMcpHost } from '@roundtable/core/executor/mcp-client'
import { COMPANY_PREFIX as P, rt, type CompanyEnv } from '../company-context.js'
import { CompanySecretsError } from '../company-secrets.js'
import { ApiError } from '../errors.js'

const onInvalid = (result: { success: boolean; error?: unknown }) => {
  if (!result.success) throw ApiError.badRequest(z.prettifyError(result.error as z.ZodError))
}
const NameParam = z.object({ name: z.string().min(1) })
const IdParam = z.object({ id: z.string().min(1) })

const ProbeBodySchema = z.object({
  id: z.string().min(1).optional(),
  draft: z.unknown().optional(),
})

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

export function registerSecretsAndMcpRoutes(app: Hono<CompanyEnv>, opts: { fetchImpl?: typeof fetch } = {}): void {
  // ---------- 密钥 ----------
  app.get(`${P}/secrets`, async (c) => c.json({ secrets: await rt(c).secrets.list(), encrypted: rt(c).secrets.encrypted }))

  app.put(
    `${P}/secrets/:name`,
    zValidator('param', NameParam, onInvalid),
    zValidator('json', z.object({ value: z.string() }), onInvalid),
    async (c) => {
      try {
        return c.json(await rt(c).secrets.set(c.req.valid('param').name, c.req.valid('json').value))
      } catch (e) {
        throw toApiError(e)
      }
    },
  )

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

  /** 现场探测 MCP 服务器连通性并返回它提供的工具列表（支持已保存服务器 id 或未保存编辑草稿 draft） */
  app.post(`${P}/mcp/probe`, zValidator('json', ProbeBodySchema, onInvalid), async (c) => {
    const { id, draft } = c.req.valid('json')
    const runtime = rt(c)
    let rawServer: {
      id: string
      name: string
      transport?: 'stdio' | 'http'
      command: string
      args: string[]
      url?: string
      headers?: Record<string, string>
      env: Record<string, string>
    }
    if (draft !== undefined) {
      const parsed = McpServerInputSchema.safeParse(draft)
      if (!parsed.success) throw ApiError.badRequest(z.prettifyError(parsed.error), 'invalid_input')
      rawServer = { id: id ?? 'probe', ...parsed.data }
    } else if (id) {
      const existing = await runtime.mcp.get(id)
      if (!existing) throw ApiError.notFound('没有这个 MCP 服务器')
      rawServer = existing
    } else {
      throw ApiError.badRequest('请提供要探测的服务器 id 或配置草稿 draft', 'invalid_input')
    }

    const secretsMap = await runtime.secrets.all()
    let resolved
    try {
      resolved = resolveMcpServerRecord(rawServer, secretsMap)
    } catch (e) {
      throw ApiError.badRequest((e as Error).message, 'missing_secrets')
    }

    const host = new DiscussionMcpHost({
      requestTimeoutMs: 12_000,
      idleTtlMs: 1_000,
      fetchImpl: opts.fetchImpl,
    })
    const started = Date.now()
    try {
      const tools = await host.probeServer(resolved)
      return c.json({ ok: true, durationMs: Date.now() - started, tools })
    } catch (e) {
      throw ApiError.badRequest(`MCP 探测失败：${(e as Error).message}`, 'mcp_probe_failed')
    } finally {
      host.closeAll()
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
