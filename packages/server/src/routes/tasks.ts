// 任务接口（设计文档第 8 节）：入队、列表、详情、取消 / 重试 / 完成 / 继续、运行事件。
// v0.2 起挂在 /api/companies/:cid 下，任务存储与队列从 rt(c) 取。
import { readFile } from 'node:fs/promises'
import { zValidator } from '@hono/zod-validator'
import type { Hono } from 'hono'
import { z } from 'zod'
import { BUILTIN_WRITER_ID } from '@roundtable/core/executor/builtin-writer'
import { FullPolicyDisabledError } from '@roundtable/core/executor/queue'
import { TaskDraftSchema } from '@roundtable/core/executor/types'
import { COMPANY_PREFIX as P, rt, type CompanyEnv } from '../company-context.js'
import type { CompanyRuntime } from '../companies.js'
import { ApiError } from '../errors.js'
import type { SettingsStore } from '../settings.js'

const onInvalid = (result: { success: boolean; error?: unknown }) => {
  if (!result.success) throw ApiError.badRequest(z.prettifyError(result.error as z.ZodError))
}

const IdParam = z.object({ id: z.string().min(1) })

export function registerTaskRoutes(app: Hono<CompanyEnv>, settings?: SettingsStore): void {
  app.get(`${P}/rooms/:id/tasks`, zValidator('param', IdParam, onInvalid), async (c) => {
    const { data, tasks } = rt(c)
    const id = c.req.valid('param').id
    if (!(await data.getRoom(id))) throw ApiError.notFound('没有这个房间')
    return c.json({ tasks: await tasks.listTasks(id) })
  })

  app.post(
    `${P}/rooms/:id/tasks`,
    zValidator('param', IdParam, onInvalid),
    zValidator('json', z.object({ items: z.array(TaskDraftSchema).min(1, '至少一条任务') }), onInvalid),
    async (c) => {
      const { data, queue } = rt(c)
      const id = c.req.valid('param').id
      const room = await data.getRoom(id)
      if (!room) throw ApiError.notFound('没有这个房间')
      const { items } = c.req.valid('json')
      if (!room.workspace && items.some((i) => i.executor !== 'human' && i.executor !== BUILTIN_WRITER_ID)) {
        throw ApiError.badRequest('房间没有绑定工作区，只能派发「岗位直出文档」或加入人工待办', 'workspace_required')
      }
      if (settings && items.some((i) => i.policy === 'full') && !(await settings.load()).execution.allowFull) {
        throw ApiError.forbidden('当前已禁用「全权限」执行档，请改选「沙箱权限」或在设置中开启允许全权限', 'full_policy_disabled')
      }
      try {
        const created = await queue.enqueue(id, items)
        return c.json({ tasks: created }, 201)
      } catch (e) {
        if (e instanceof FullPolicyDisabledError || (e as { code?: string })?.code === 'full_policy_disabled') {
          throw ApiError.forbidden((e as Error).message, 'full_policy_disabled')
        }
        throw e
      }
    },
  )

  app.get(`${P}/tasks/:id`, zValidator('param', IdParam, onInvalid), async (c) => {
    const t = await rt(c).tasks.findTask(c.req.valid('param').id)
    if (!t) throw ApiError.notFound('没有这个任务')
    return c.json(t)
  })

  const action = (name: 'cancel' | 'retry' | 'done', fn: (runtime: CompanyRuntime, id: string) => Promise<unknown>) =>
    app.post(`${P}/tasks/:id/${name}`, zValidator('param', IdParam, onInvalid), async (c) => {
      const runtime = rt(c)
      const id = c.req.valid('param').id
      if (!(await runtime.tasks.findTask(id))) throw ApiError.notFound('没有这个任务')
      try {
        return c.json(await fn(runtime, id))
      } catch (e) {
        throw ApiError.conflict((e as Error).message, `${name}_failed`)
      }
    })
  action('cancel', (r, id) => r.queue.cancel(id))
  action('retry', (r, id) => r.queue.retry(id))
  action('done', (r, id) => r.queue.markDone(id))

  app.post(
    `${P}/tasks/:id/continue`,
    zValidator('param', IdParam, onInvalid),
    zValidator('json', z.object({ instruction: z.string().min(1, '追加指令不能为空').max(20_000) }), onInvalid),
    async (c) => {
      const { tasks, queue } = rt(c)
      const id = c.req.valid('param').id
      if (!(await tasks.findTask(id))) throw ApiError.notFound('没有这个任务')
      try {
        return c.json(await queue.continueTask(id, c.req.valid('json').instruction))
      } catch (e) {
        throw ApiError.conflict((e as Error).message, 'continue_failed')
      }
    },
  )

  /** 回答 agent 的求助（v0.2）：任务从 needs_input 回到队列，带着问题与回答续跑 */
  app.post(
    `${P}/tasks/:id/answer`,
    zValidator('param', IdParam, onInvalid),
    zValidator('json', z.object({ answer: z.string().min(1, '回答不能为空').max(20_000) }), onInvalid),
    async (c) => {
      const { tasks, queue } = rt(c)
      const id = c.req.valid('param').id
      if (!(await tasks.findTask(id))) throw ApiError.notFound('没有这个任务')
      try {
        return c.json(await queue.answer(id, c.req.valid('json').answer))
      } catch (e) {
        throw ApiError.conflict((e as Error).message, 'answer_failed')
      }
    },
  )

  /** 将内置岗位产出的交付文档一键归档到公司知识库（已归档过则原地更新该知识源，v1.2 包 4） */
  app.post(`${P}/tasks/:id/archive-knowledge`, zValidator('param', IdParam, onInvalid), async (c) => {
    const { tasks, knowledge, emit } = rt(c)
    const id = c.req.valid('param').id
    const t = await tasks.findTask(id)
    if (!t) throw ApiError.notFound('没有这个任务')
    const deliv = t.result?.deliverable
    if (!deliv) throw ApiError.badRequest('该任务没有可归档的岗位文档交付物', 'no_deliverable')

    let content = deliv.content
    if (deliv.path) {
      const latestOnDisk = await readFile(deliv.path, 'utf8').catch(() => '')
      if (latestOnDisk.trim()) content = latestOnDisk.trim()
    }
    if (!content.trim()) throw ApiError.badRequest('交付文档内容为空，无法归档')

    const sourceName = `交付物 · ${t.title}`.slice(0, 120)
    const existingId = deliv.archivedSourceId
    let sourceId: string
    if (existingId && knowledge.getSource(existingId)) {
      const updatedSource = await knowledge.updateSource(existingId, {
        name: sourceName,
        text: { content },
      })
      sourceId = updatedSource.id
    } else {
      const createdSource = await knowledge.createSource({
        kind: 'text',
        name: sourceName,
        text: { content },
      })
      sourceId = createdSource.id
    }

    const updatedTask = await tasks.updateTask(t.roomId, t.id, (cur) => ({
      ...cur,
      result: cur.result
        ? {
            ...cur.result,
            deliverable: cur.result.deliverable ? { ...cur.result.deliverable, content, archivedSourceId: sourceId } : undefined,
          }
        : cur.result,
    }))
    emit({ type: 'task:status', roomId: t.roomId, task: updatedTask })
    return c.json({ task: updatedTask, sourceId })
  })

  app.get(
    `${P}/tasks/:id/runs/:runId/events`,
    zValidator('param', IdParam.extend({ runId: z.string().min(1) }), onInvalid),
    zValidator('query', z.object({ afterSeq: z.coerce.number().int().min(0).default(0) }), onInvalid),
    async (c) => {
      const { tasks } = rt(c)
      const { id, runId } = c.req.valid('param')
      const t = await tasks.findTask(id)
      if (!t) throw ApiError.notFound('没有这个任务')
      if (!t.runs.includes(runId)) throw ApiError.notFound('没有这次运行')
      const run = await tasks.getRun(t.roomId, id, runId)
      const events = await tasks.readRunEvents(t.roomId, id, runId, c.req.valid('query').afterSeq)
      return c.json({ run, events })
    },
  )
}
