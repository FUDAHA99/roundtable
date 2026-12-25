// 讨论室关联工作区文件的浏览与附加路由（v0.5 M3）。
import { zValidator } from '@hono/zod-validator'
import type { Hono } from 'hono'
import { z } from 'zod'
import {
  formatWorkspaceAttachments,
  listWorkspaceFiles,
  WorkspaceFileError,
} from '@roundtable/core/store/workspace-files'
import { COMPANY_PREFIX as P, rt, type CompanyEnv } from '../company-context.js'
import { ApiError } from '../errors.js'

const onInvalid = (result: { success: boolean; error?: unknown }) => {
  if (!result.success) throw ApiError.badRequest(z.prettifyError(result.error as z.ZodError))
}

const IdParam = z.object({ id: z.string().min(1) })

const ListFilesQuery = z.object({
  q: z.string().max(200).default(''),
  limit: z.coerce.number().int().min(1).max(500).default(200),
})

const AttachFilesBody = z.object({
  paths: z.array(z.string().min(1)).min(1, '请至少选择一个文件').max(5, '单次最多附加 5 个文件'),
  note: z.string().max(4000).optional(),
})

export function registerWorkspaceFileRoutes(
  app: Hono<CompanyEnv>,
  deps: { llmReady?: () => Promise<boolean> } = {},
): void {
  const llmReady = async () => (deps.llmReady ? deps.llmReady() : true)

  app.get(
    `${P}/rooms/:id/workspace/files`,
    zValidator('param', IdParam, onInvalid),
    zValidator('query', ListFilesQuery, onInvalid),
    async (c) => {
      const runtime = rt(c)
      const { id } = c.req.valid('param')
      const { q, limit } = c.req.valid('query')
      const room = await runtime.data.getRoom(id)
      if (!room) throw ApiError.notFound('没有这个房间')
      if (!room.workspace?.path) {
        throw ApiError.badRequest('当前房间尚未绑定工作区目录', 'workspace_required')
      }
      try {
        const files = await listWorkspaceFiles(room.workspace.path, { query: q, limit })
        return c.json({ files })
      } catch (err) {
        if (err instanceof WorkspaceFileError) {
          throw ApiError.badRequest(err.message, err.code)
        }
        throw err
      }
    },
  )

  app.post(
    `${P}/rooms/:id/workspace/attach`,
    zValidator('param', IdParam, onInvalid),
    zValidator('json', AttachFilesBody, onInvalid),
    async (c) => {
      const runtime = rt(c)
      const { id } = c.req.valid('param')
      const { paths, note } = c.req.valid('json')
      const room = await runtime.data.getRoom(id)
      if (!room) throw ApiError.notFound('没有这个房间')
      if (!room.workspace?.path) {
        throw ApiError.badRequest('当前房间尚未绑定工作区目录', 'workspace_required')
      }

      let formatted: Awaited<ReturnType<typeof formatWorkspaceAttachments>>
      try {
        formatted = await formatWorkspaceAttachments(room.workspace.path, paths, { note })
      } catch (err) {
        if (err instanceof WorkspaceFileError) {
          throw ApiError.badRequest(err.message, err.code)
        }
        throw err
      }

      const message = await runtime.engine.interject(id, formatted.content)
      const after = await runtime.data.getRoom(id)
      if (after?.status === 'paused' && runtime.engine.isRunning(id) && (await llmReady())) {
        await runtime.engine.resume(id)
      }
      return c.json({ message, attached: formatted.attached }, 201)
    },
  )
}
