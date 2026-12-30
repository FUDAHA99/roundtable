// 审阅与回流接口：diff、合并、批量拓扑合并、推送建 PR、岗位 AI 交叉预审、丢弃、进度摘要。
import { zValidator } from '@hono/zod-validator'
import type { Hono } from 'hono'
import { z } from 'zod'
import { listRoomExtracts } from '@roundtable/core/engine/session'
import type { LlmClient } from '@roundtable/core/llm'
import { reviewTaskWithPersona, runWorktreePersonaReview, selectReviewerPersona } from '@roundtable/core/review/ai-review'
import { pushAndCreateTaskPr } from '@roundtable/core/review/pr'
import { batchMergeTasks, checkTaskMerge, discardTask, mergeTask, ReviewError, taskDiff } from '@roundtable/core/review/review'
import { verifyTaskWorktree } from '@roundtable/core/review/verify'
import { renderTaskDigest } from '@roundtable/core/sync/task-digest'
import { COMPANY_PREFIX as P, rt, type CompanyEnv } from '../company-context.js'
import { ApiError } from '../errors.js'

const onInvalid = (result: { success: boolean; error?: unknown }) => {
  if (!result.success) throw ApiError.badRequest(z.prettifyError(result.error as z.ZodError))
}
const IdParam = z.object({ id: z.string().min(1) })
const VerifyBody = z.object({
  command: z.string().trim().min(1, '请填写要运行的验证命令').max(500),
  timeoutSec: z.number().int().min(5).max(600).optional(),
})
const AiReviewBody = z.object({
  personaId: z.string().min(1).optional(),
})
const BatchMergeBody = z.object({
  taskIds: z.array(z.string().min(1)).optional(),
})
const CreatePrBody = z.object({
  baseBranch: z.string().trim().max(120).optional(),
  title: z.string().trim().max(240).optional(),
  body: z.string().max(40_000).optional(),
})

export type ReviewRouteDeps = {
  now?: () => Date
  llmReady?: () => Promise<boolean>
  llm?: Pick<LlmClient, 'chatJson'>
  fetchImpl?: typeof fetch
}

function toApiError(e: unknown): ApiError {
  if (e instanceof ReviewError) {
    const status = e.code === 'merge_conflict' || e.code === 'workspace_dirty' || e.code === 'not_reviewable' ? 409 : 400
    return new ApiError(status, e.code, e.message)
  }
  return ApiError.conflict((e as Error).message, 'review_failed')
}

export function registerReviewRoutes(app: Hono<CompanyEnv>, deps: ReviewRouteDeps = {}): void {
  const now = deps.now ?? (() => new Date())
  const verifying = new Set<string>()
  const aiReviewing = new Set<string>()

  app.post(`${P}/tasks/:id/verify`, zValidator('param', IdParam, onInvalid), zValidator('json', VerifyBody, onInvalid), async (c) => {
    const { tasks, queue, emit } = rt(c)
    const t = await tasks.findTask(c.req.valid('param').id)
    if (!t) throw ApiError.notFound('没有这个任务')
    if (queue.isRunning(t.id)) throw ApiError.conflict('任务还在执行中', 'task_running')
    if (verifying.has(t.id)) throw ApiError.conflict('该任务正在运行验证命令，请稍候', 'verify_running')

    const { command, timeoutSec } = c.req.valid('json')
    verifying.add(t.id)
    try {
      const res = await verifyTaskWorktree(t, command, {
        timeoutMs: timeoutSec ? timeoutSec * 1000 : undefined,
        now,
      })
      const prevAttempts = t.result?.verification?.attempts ?? 0
      const updated = await tasks.updateTask(t.roomId, t.id, (cur) => ({
        ...cur,
        result: {
          ...(cur.result ?? {
            summary: '',
            diffStat: { files: 0, insertions: 0, deletions: 0 },
            changedFiles: [],
            exitCode: 0,
            durationMs: 0,
          }),
          verification: {
            ok: res.ok,
            command: res.command,
            exitCode: res.exitCode,
            durationMs: res.durationMs,
            timedOut: res.timedOut,
            truncated: res.truncated,
            output: res.output,
            ranAt: res.ranAt,
            attempts: prevAttempts + 1,
          },
        },
      }))
      emit({ type: 'task:status', roomId: t.roomId, task: updated })
      return c.json(res)
    } catch (e) {
      throw toApiError(e)
    } finally {
      verifying.delete(t.id)
    }
  })

  /** 邀请房间内的圆桌岗位（可指定 personaId 或自动挑选交叉审阅官）对当前工位产出做 AI 预审（v1.2 包 2） */
  app.post(`${P}/tasks/:id/ai-review`, zValidator('param', IdParam, onInvalid), zValidator('json', AiReviewBody, onInvalid), async (c) => {
    const { data, tasks, queue, emit } = rt(c)
    if (!deps.llm || (deps.llmReady && !(await deps.llmReady()))) {
      throw ApiError.conflict('尚未配置讨论模型，无法运行圆桌岗位 AI 预审', 'llm_not_configured')
    }
    const t = await tasks.findTask(c.req.valid('param').id)
    if (!t) throw ApiError.notFound('没有这个任务')
    if (t.status !== 'needs_review' && t.status !== 'failed') {
      throw ApiError.conflict(`任务当前状态为 ${t.status}，仅待审阅或失败的任务可运行 AI 预审`, 'not_reviewable')
    }
    if (queue.isRunning(t.id)) throw ApiError.conflict('任务还在执行中', 'task_running')
    if (aiReviewing.has(t.id)) throw ApiError.conflict('该任务正在生成岗位预审意见，请稍候', 'ai_review_running')

    const room = await data.getRoom(t.roomId)
    if (!room) throw ApiError.notFound('没有这个房间')
    const { personaId } = c.req.valid('json')

    aiReviewing.add(t.id)
    try {
      const personas = await data.listPersonas()
      const extracts = await listRoomExtracts(data, room.id).catch((err: unknown) => {
        console.warn(`[roundtable] 读取房间 ${room.id} 决议提取记录失败：${(err as Error).message}`)
        return []
      })
      const matchedExtract = (t.sessionId ? extracts.find((e) => e.sessionId === t.sessionId) : undefined) ?? extracts[0]
      let review
      if (!t.inPlace && t.worktreePath) {
        review = await runWorktreePersonaReview({
          worktreePath: t.worktreePath,
          task: t,
          room,
          llm: deps.llm,
          personas,
          preferredPersonaId: personaId,
          decisions: matchedExtract?.decisions,
          verification: t.result?.verification,
          now,
        })
      } else if (t.result?.deliverable?.content) {
        const reviewer = selectReviewerPersona(room, t, personas, personaId)
        const pseudoPatch = t.result.deliverable.content
          .split(/\r?\n/)
          .map((l) => `+${l}`)
          .join('\n')
        review = await reviewTaskWithPersona({
          task: t,
          room,
          llm: deps.llm,
          reviewer,
          decisions: matchedExtract?.decisions,
          patch: pseudoPatch,
          changedFiles: [t.result.deliverable.relativePath ?? t.result.deliverable.path],
          model: reviewer?.model,
          now,
        })
      } else {
        throw ApiError.badRequest('原地执行且无文档产物的任务无法提取隔离 Diff 进行 AI 预审', 'in_place')
      }

      if (!review) {
        throw ApiError.badRequest('当前工位没有任何文件变更可供审阅', 'empty_diff')
      }

      const updated = await tasks.updateTask(t.roomId, t.id, (cur) => ({
        ...cur,
        result: {
          ...(cur.result ?? {
            summary: '',
            diffStat: { files: 0, insertions: 0, deletions: 0 },
            changedFiles: [],
            exitCode: 0,
            durationMs: 0,
          }),
          aiReview: review,
        },
      }))
      emit({ type: 'task:status', roomId: t.roomId, task: updated })
      return c.json({ task: updated, aiReview: review })
    } catch (e) {
      if (e instanceof ApiError) throw e
      throw toApiError(e)
    } finally {
      aiReviewing.delete(t.id)
    }
  })

  app.get(`${P}/tasks/:id/diff`, zValidator('param', IdParam, onInvalid), async (c) => {
    const { tasks, queue } = rt(c)
    const t = await tasks.findTask(c.req.valid('param').id)
    if (!t) throw ApiError.notFound('没有这个任务')
    if (queue.isRunning(t.id)) throw ApiError.conflict('任务还在执行中', 'task_running')
    try {
      return c.json(await taskDiff(t, { tasks }))
    } catch (e) {
      throw toApiError(e)
    }
  })

  app.get(`${P}/tasks/:id/merge-check`, zValidator('param', IdParam, onInvalid), async (c) => {
    const { data, tasks, queue } = rt(c)
    const t = await tasks.findTask(c.req.valid('param').id)
    if (!t) throw ApiError.notFound('没有这个任务')
    const room = await data.getRoom(t.roomId)
    if (!room) throw ApiError.notFound('没有这个房间')
    if (queue.isRunning(t.id)) throw ApiError.conflict('任务还在执行中', 'task_running')
    try {
      const siblings: (typeof t)[] = []
      if (room.workspace?.path) {
        const allRooms = await data.listRooms()
        for (const r of allRooms) {
          if (r.workspace?.path === room.workspace.path) {
            siblings.push(...(await tasks.listTasks(r.id)))
          }
        }
      } else {
        siblings.push(...(await tasks.listTasks(room.id)))
      }
      return c.json(await checkTaskMerge(t, room, siblings, { tasks, now }))
    } catch (e) {
      throw toApiError(e)
    }
  })

  app.post(`${P}/tasks/:id/merge`, zValidator('param', IdParam, onInvalid), async (c) => {
    const { data, tasks, queue, emit } = rt(c)
    const t = await tasks.findTask(c.req.valid('param').id)
    if (!t) throw ApiError.notFound('没有这个任务')
    const room = await data.getRoom(t.roomId)
    if (!room) throw ApiError.notFound('没有这个房间')
    if (queue.isRunning(t.id)) throw ApiError.conflict('任务还在执行中', 'task_running')
    try {
      const out = await mergeTask(t, room, { tasks, now })
      emit({ type: 'task:status', roomId: t.roomId, task: out.task })
      return c.json({ task: out.task, sha: out.sha })
    } catch (e) {
      const err = toApiError(e)
      if (e instanceof ReviewError && e.code === 'merge_conflict')
        return c.json({ code: err.code, message: err.message, files: e.details.files }, 409)
      throw err
    }
  })

  /** 按依赖拓扑顺序一键批量合并房间内所有待审阅任务（v1.2 包 3） */
  app.post(
    `${P}/rooms/:id/tasks/batch-merge`,
    zValidator('param', IdParam, onInvalid),
    zValidator('json', BatchMergeBody, onInvalid),
    async (c) => {
      const { data, tasks, queue, emit } = rt(c)
      const roomId = c.req.valid('param').id
      const room = await data.getRoom(roomId)
      if (!room) throw ApiError.notFound('没有这个房间')
      const { taskIds } = c.req.valid('json')
      const allTasks = await tasks.listTasks(roomId)
      const outcome = await batchMergeTasks(room, allTasks, {
        tasks,
        now,
        taskIds,
        isRunning: (tid) => queue.isRunning(tid),
        onTaskMerged: (m) => emit({ type: 'task:status', roomId, task: m.task }),
      })
      return c.json({
        merged: outcome.merged.map((m) => ({ task: m.task, sha: m.sha })),
        skippedBlocked: outcome.skippedBlocked,
        ...(outcome.stoppedOnError ? { stoppedOnError: outcome.stoppedOnError } : {}),
      })
    },
  )

  /** 推送工位隔离分支到远端并创建 GitHub PR / GitLab MR 链接（v1.2 包 3） */
  app.post(`${P}/tasks/:id/pr`, zValidator('param', IdParam, onInvalid), zValidator('json', CreatePrBody, onInvalid), async (c) => {
    const { data, tasks, queue, secrets, emit } = rt(c)
    const t = await tasks.findTask(c.req.valid('param').id)
    if (!t) throw ApiError.notFound('没有这个任务')
    if (queue.isRunning(t.id)) throw ApiError.conflict('任务还在执行中', 'task_running')
    const room = await data.getRoom(t.roomId)
    if (!room) throw ApiError.notFound('没有这个房间')

    const body = c.req.valid('json')
    const extracts = await listRoomExtracts(data, room.id).catch(() => [])
    const matchedExtract = (t.sessionId ? extracts.find((e) => e.sessionId === t.sessionId) : undefined) ?? extracts[0]
    const ghSecret = (await secrets.get('GITHUB_TOKEN')) ?? (await secrets.get('GH_TOKEN'))

    try {
      const res = await pushAndCreateTaskPr(t, room, {
        tasks,
        baseBranch: body.baseBranch,
        title: body.title,
        body: body.body,
        decisions: matchedExtract?.decisions,
        githubToken: ghSecret,
        fetchImpl: deps.fetchImpl,
      })
      emit({ type: 'task:status', roomId: t.roomId, task: res.task })
      return c.json(res)
    } catch (e) {
      throw toApiError(e)
    }
  })

  app.post(`${P}/tasks/:id/discard`, zValidator('param', IdParam, onInvalid), async (c) => {
    const { data, tasks, queue, emit } = rt(c)
    const t = await tasks.findTask(c.req.valid('param').id)
    if (!t) throw ApiError.notFound('没有这个任务')
    const room = await data.getRoom(t.roomId)
    if (!room) throw ApiError.notFound('没有这个房间')
    if (queue.isRunning(t.id)) throw ApiError.conflict('任务还在执行中', 'task_running')
    try {
      const task = await discardTask(t, room, { tasks, now })
      emit({ type: 'task:status', roomId: t.roomId, task })
      return c.json({
        task,
        note: t.inPlace && t.executor !== 'builtin' ? '这个任务是原地执行的，改动无法自动回退，请自行检查工作区' : undefined,
      })
    } catch (e) {
      throw toApiError(e)
    }
  })

  /** 生成进度摘要并贴回房间（系统消息 kind=digest）；下一轮讨论会把它作为开场 */
  app.post(`${P}/rooms/:id/digest`, zValidator('param', IdParam, onInvalid), async (c) => {
    const { data, tasks, engine, emit } = rt(c)
    const id = c.req.valid('param').id
    const room = await data.getRoom(id)
    if (!room) throw ApiError.notFound('没有这个房间')
    const all = await tasks.listTasks(id)
    const messages = await data.readMessages(id)
    const lastDigest = [...messages].reverse().find((m) => m.kind === 'digest')
    const personas = new Map((await data.listPersonas()).map((p) => [p.id, p]))
    const content = renderTaskDigest(all, { now: now(), roomTitle: room.title, since: lastDigest?.createdAt, personas })
    const message = await data.appendMessage(id, {
      roomId: id,
      turnId: room.currentTurnId,
      senderType: 'system',
      senderName: '系统',
      content,
      kind: 'digest',
    })
    emit({ type: 'engine:message', roomId: id, message })
    return c.json({ message, canStartNextTurn: !engine.isRunning(id) }, 201)
  })
}
