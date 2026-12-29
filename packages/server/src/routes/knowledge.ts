// 知识库接口（v0.2 设计第 7 节）：来源 CRUD、重建索引、检索测试、状态、取块正文。全部挂在 /api/companies/:cid/knowledge 下。
import { zValidator } from '@hono/zod-validator'
import type { Hono } from 'hono'
import { z } from 'zod'
import { KnowledgeError } from '@roundtable/core/knowledge/types'
import { COMPANY_PREFIX as P, rt, type CompanyEnv } from '../company-context.js'
import { ApiError } from '../errors.js'

const onInvalid = (result: { success: boolean; error?: unknown }) => {
  if (!result.success) throw ApiError.badRequest(z.prettifyError(result.error as z.ZodError))
}
const IdParam = z.object({ id: z.string().min(1) })

function toApiError(e: unknown): ApiError {
  if (e instanceof KnowledgeError) {
    const status = e.code === 'source_not_found' || e.code === 'chunk_not_found' ? 404 : e.code === 'builtin_source' ? 409 : 400
    return new ApiError(status, e.code, e.message)
  }
  if (e instanceof ApiError) return e
  return ApiError.conflict((e as Error).message, 'knowledge_failed')
}

async function jsonBody(c: { req: { json: () => Promise<unknown> } }): Promise<unknown> {
  try {
    return await c.req.json()
  } catch {
    throw ApiError.badRequest('请求体不是合法的 JSON')
  }
}

export function registerKnowledgeRoutes(app: Hono<CompanyEnv>): void {
  const K = `${P}/knowledge`

  app.get(`${K}/sources`, (c) => c.json({ sources: rt(c).knowledge.listSources() }))

  app.post(`${K}/sources`, async (c) => {
    const body = await jsonBody(c)
    try {
      return c.json(await rt(c).knowledge.createSource(body), 201)
    } catch (e) {
      throw toApiError(e)
    }
  })

  app.get(`${K}/sources/:id`, zValidator('param', IdParam, onInvalid), (c) => {
    const s = rt(c).knowledge.getSource(c.req.valid('param').id)
    if (!s) throw new ApiError(404, 'source_not_found', '没有这个知识来源')
    return c.json(s)
  })

  app.put(`${K}/sources/:id`, zValidator('param', IdParam, onInvalid), async (c) => {
    const body = await jsonBody(c)
    try {
      return c.json(await rt(c).knowledge.updateSource(c.req.valid('param').id, body))
    } catch (e) {
      throw toApiError(e)
    }
  })

  app.delete(`${K}/sources/:id`, zValidator('param', IdParam, onInvalid), async (c) => {
    try {
      await rt(c).knowledge.deleteSource(c.req.valid('param').id)
      return c.json({ ok: true })
    } catch (e) {
      throw toApiError(e)
    }
  })

  app.post(`${K}/sources/:id/reindex`, zValidator('param', IdParam, onInvalid), (c) => {
    try {
      const id = c.req.valid('param').id
      void rt(c)
        .knowledge.reindex(id)
        .catch((err: unknown) => {
          console.warn(`[roundtable] 重建知识来源 ${id} 索引失败：${(err as Error).message}`)
        })
    } catch (e) {
      throw toApiError(e)
    }
    return c.json({ ok: true }, 202)
  })

  app.post(`${K}/reindex`, (c) => {
    void rt(c)
      .knowledge.reindex()
      .catch((err: unknown) => {
        console.warn(`[roundtable] 重建全部知识来源索引失败：${(err as Error).message}`)
      })
    return c.json({ ok: true }, 202)
  })

  app.get(
    `${K}/search`,
    zValidator(
      'query',
      z.object({ q: z.string().min(1, '检索词不能为空'), limit: z.coerce.number().int().min(1).max(50).default(6) }),
      onInvalid,
    ),
    async (c) => {
      const { q, limit } = c.req.valid('query')
      const hits = await rt(c).knowledge.search(q, limit)
      return c.json({ hits: hits.map(({ id, ...rest }) => ({ chunkId: id, ...rest })) })
    },
  )

  app.get(`${K}/status`, (c) => c.json(rt(c).knowledge.status()))

  app.get(`${K}/chunks/:chunkId`, zValidator('param', z.object({ chunkId: z.string().min(1) }), onInvalid), (c) => {
    const found = rt(c).knowledge.getChunk(c.req.valid('param').chunkId)
    if (!found) throw new ApiError(404, 'chunk_not_found', '没有这个资料块（来源可能已重建）')
    return c.json(found)
  })
}
