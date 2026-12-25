// 会议纪要 Markdown 导出与跨房间全局历史检索路由（v0.5 M2）。
import { zValidator } from '@hono/zod-validator'
import type { Hono } from 'hono'
import { z } from 'zod'
import { renderRoomMarkdown, roomExportFilename } from '@roundtable/core/engine/export-markdown'
import { listRoomExtracts } from '@roundtable/core/engine/session'
import type { Persona } from '@roundtable/core/engine/types'
import { searchCompanyHistory } from '@roundtable/core/store/search-rooms'
import { COMPANY_PREFIX as P, rt, type CompanyEnv } from '../company-context.js'
import { ApiError } from '../errors.js'

const onInvalid = (result: { success: boolean; error?: unknown }) => {
  if (!result.success) throw ApiError.badRequest(z.prettifyError(result.error as z.ZodError))
}

const IdParam = z.object({ id: z.string().min(1) })
const ExportQuery = z.object({
  transcript: z.string().optional(),
})
const SearchQuery = z.object({
  q: z.string().max(200).default(''),
  limit: z.coerce.number().int().min(1).max(100).default(30),
})

export function registerSearchExportRoutes(app: Hono<CompanyEnv>): void {
  app.get(`${P}/rooms/:id/export`, zValidator('param', IdParam, onInvalid), zValidator('query', ExportQuery, onInvalid), async (c) => {
    const runtime = rt(c)
    const { id } = c.req.valid('param')
    const { transcript } = c.req.valid('query')
    const room = await runtime.data.getRoom(id)
    if (!room) throw ApiError.notFound('没有这个房间')

    const [allPersonas, turns, messages, extracts, tasks] = await Promise.all([
      runtime.data.listPersonas(),
      runtime.data.listTurns(id),
      runtime.data.readMessages(id),
      listRoomExtracts(runtime.data, id),
      runtime.tasks.listTasks(id),
    ])

    const byId = new Map(allPersonas.map((p) => [p.id, p]))
    const roster: Persona[] = []
    const seen = new Set<string>()
    for (const pid of room.personaIds) {
      const p = byId.get(pid)
      if (p && !seen.has(p.id)) {
        roster.push(p)
        seen.add(p.id)
      }
    }
    // 兼容曾在房间发言但后来移出阵容的岗位，使纪要仍能还原其头衔
    for (const m of messages) {
      if (m.senderId && !seen.has(m.senderId)) {
        const p = byId.get(m.senderId)
        if (p) {
          roster.push(p)
          seen.add(p.id)
        }
      }
    }

    const includeTranscript = transcript !== '0' && transcript !== 'false'
    const markdown = renderRoomMarkdown({
      companyName: runtime.company.name,
      room,
      roster,
      turns,
      messages,
      extracts,
      tasks,
      includeTranscript,
      exportedAt: new Date().toISOString(),
    })

    return c.json({
      filename: roomExportFilename(room),
      markdown,
    })
  })

  app.get(`${P}/search`, zValidator('query', SearchQuery, onInvalid), async (c) => {
    const runtime = rt(c)
    const { q, limit } = c.req.valid('query')
    const hits = await searchCompanyHistory({
      data: runtime.data,
      tasks: runtime.tasks,
      query: q,
      limit,
    })
    return c.json({ hits })
  })
}
