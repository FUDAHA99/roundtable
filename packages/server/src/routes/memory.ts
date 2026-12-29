// 记忆相关接口（v0.2 设计第 5、6 节）：岗位备忘读写清空、公司级设置（岗位备忘开关）、房间的前情提要。
import { zValidator } from '@hono/zod-validator'
import type { Hono } from 'hono'
import { z } from 'zod'
import { CompanySettingsSchema } from '@roundtable/core/engine/types'
import { COMPANY_PREFIX as P, rt, type CompanyEnv } from '../company-context.js'
import { ApiError } from '../errors.js'

const onInvalid = (result: { success: boolean; error?: unknown }) => {
  if (!result.success) throw ApiError.badRequest(z.prettifyError(result.error as z.ZodError))
}
const IdParam = z.object({ id: z.string().min(1) })

export function registerMemoryRoutes(app: Hono<CompanyEnv>): void {
  // ---------- 岗位备忘 ----------
  app.get(`${P}/personas/:id/memory`, zValidator('param', IdParam, onInvalid), async (c) => {
    const { data, memory } = rt(c)
    const id = c.req.valid('param').id
    if (!(await data.getPersona(id))) throw ApiError.notFound('没有这个岗位')
    return c.json({ text: await memory.read(id) })
  })

  app.put(
    `${P}/personas/:id/memory`,
    zValidator('param', IdParam, onInvalid),
    zValidator('json', z.object({ text: z.string().max(200_000) }), onInvalid),
    async (c) => {
      const { data, memory } = rt(c)
      const id = c.req.valid('param').id
      if (!(await data.getPersona(id))) throw ApiError.notFound('没有这个岗位')
      await memory.write(id, c.req.valid('json').text)
      return c.json({ text: await memory.read(id) })
    },
  )

  app.delete(`${P}/personas/:id/memory`, zValidator('param', IdParam, onInvalid), async (c) => {
    const { data, memory } = rt(c)
    const id = c.req.valid('param').id
    if (!(await data.getPersona(id))) throw ApiError.notFound('没有这个岗位')
    await memory.clear(id)
    return c.json({ ok: true })
  })

  // ---------- 公司级设置 ----------
  app.get(`${P}/settings`, async (c) => c.json(await rt(c).data.readSettings()))

  app.put(
    `${P}/settings`,
    zValidator(
      'json',
      z.object({
        memory: CompanySettingsSchema.shape.memory.unwrap().partial().optional(),
        budget: CompanySettingsSchema.shape.budget.unwrap().partial().optional(),
      }),
      onInvalid,
    ),
    async (c) => {
      const { data } = rt(c)
      const cur = await data.readSettings()
      const patch = c.req.valid('json')
      const next = await data.writeSettings({
        ...cur,
        memory: { ...cur.memory, ...(patch.memory ?? {}) },
        budget: { ...cur.budget, ...(patch.budget ?? {}) },
      })
      return c.json(next)
    },
  )

  // ---------- 前情提要 ----------
  app.get(`${P}/rooms/:id/summaries`, zValidator('param', IdParam, onInvalid), async (c) => {
    const { data } = rt(c)
    const id = c.req.valid('param').id
    if (!(await data.getRoom(id))) throw ApiError.notFound('没有这个房间')
    return c.json({ summaries: await data.listSummaries(id) })
  })
}
