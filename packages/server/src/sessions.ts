// 一轮结束后的编排：房间置 extracting → 提取 → 置 ended，并把结果推给界面；提供手动重提取与会话列表接口。
import { zValidator } from '@hono/zod-validator'
import type { Hono } from 'hono'
import { z } from 'zod'
import type { RoomEngine } from '@roundtable/core/engine/room-engine'
import { extractTurn, listRoomExtracts, readRoomExtract, type RoomExtract } from '@roundtable/core/engine/session'
import type { Persona, Room, Turn } from '@roundtable/core/engine/types'
import type { LlmClient } from '@roundtable/core/llm'
import type { DataDir } from '@roundtable/core/store/data-dir'
import { COMPANY_PREFIX as P, rt, type CompanyEnv } from './company-context.js'
import { ApiError } from './errors.js'
import type { SettingsStore } from './settings.js'
import type { Broadcaster } from './ws.js'

export type SessionOrchestratorDeps = {
  data: DataDir
  engine: RoomEngine
  llm: LlmClient
  settings: SettingsStore
  /** 事件出口；多公司下是补了 companyId 的 scopedEmit */
  broadcaster: Pick<Broadcaster, 'emit'>
  log?: (line: string) => void
  /** 提取成功后的钩子（v0.2：写进知识库的"过往会议"）；失败只记日志 */
  onExtracted?: (args: { room: Room; turn: Turn; extract: RoomExtract }) => Promise<void> | void
}

const onInvalid = (result: { success: boolean; error?: unknown }) => {
  if (!result.success) throw ApiError.badRequest(z.prettifyError(result.error as z.ZodError))
}

export class SessionOrchestrator {
  private readonly log: (line: string) => void
  /** 正在提取的房间，避免重复触发 */
  private readonly extracting = new Set<string>()

  constructor(private readonly deps: SessionOrchestratorDeps) {
    this.log = deps.log ?? (() => {})
  }

  /** 挂到引擎上：每轮结束自动提取（用户中途停止的轮也提，只要有岗位发言） */
  attach(): () => void {
    return this.deps.engine.on('turn_end', (e) => {
      void this.extract(e.roomId, e.turn.id).catch((err: Error) => this.log(`自动提取失败：${err.message}`))
    })
  }

  isExtracting(roomId: string): boolean {
    return this.extracting.has(roomId)
  }

  /** 提取某一轮；成功广播 session:extracted，失败广播 session:extract_failed；房间状态围绕提取切换 */
  async extract(roomId: string, turnId: string): Promise<void> {
    if (this.extracting.has(roomId)) throw new Error('这个房间正在提取中')
    const { data } = this.deps
    const room = await data.getRoom(roomId)
    if (!room) throw new Error(`房间不存在：${roomId}`)
    const turn = await data.getTurn(roomId, turnId)
    if (!turn) throw new Error(`轮次不存在：${turnId}`)
    if (this.deps.engine.isRunning(roomId)) throw new Error('讨论进行中不能提取')

    this.extracting.add(roomId)
    const setStatus = async (status: Room['status']) => {
      await data.updateRoom(roomId, (r) => ({ ...r, status }))
      this.deps.broadcaster.emit({ type: 'engine:status', roomId, status })
    }
    try {
      await setStatus('extracting')
      const roster = await this.rosterOf(room)
      const s = await this.deps.settings.load()
      const { sessionId, extract } = await extractTurn({
        data,
        llm: this.deps.llm,
        room,
        turn,
        roster,
        model: s.llm.defaultModel,
        warn: this.log,
      })
      await setStatus('ended')
      this.deps.broadcaster.emit({ type: 'session:extracted', roomId, turnId, sessionId, extract })
      if (this.deps.onExtracted) {
        try {
          await this.deps.onExtracted({ room, turn, extract })
        } catch (e) {
          this.log(`提取后的钩子出错：${(e as Error).message}`)
        }
      }
      this.log(`房间 ${room.title} 第 ${turnId.slice(0, 8)} 轮提取完成：${extract.action_items.length} 条行动项`)
    } catch (e) {
      await setStatus('ended').catch((err: unknown) => this.log(`恢复房间 ${roomId} 结束状态失败：${(err as Error).message}`))
      const error = (e as Error).message
      this.deps.broadcaster.emit({ type: 'session:extract_failed', roomId, turnId, error })
      throw e
    } finally {
      this.extracting.delete(roomId)
    }
  }

  private async rosterOf(room: Room): Promise<Persona[]> {
    const all = new Map((await this.deps.data.listPersonas()).map((p) => [p.id, p]))
    return room.personaIds.map((id) => all.get(id)).filter((p): p is Persona => !!p)
  }

  /** 供路由用：找某房间最近一轮（默认当前/最后一轮） */
  async latestTurn(roomId: string): Promise<Turn | undefined> {
    const room = await this.deps.data.getRoom(roomId)
    if (!room) return undefined
    if (room.currentTurnId) return this.deps.data.getTurn(roomId, room.currentTurnId)
    const turns = await this.deps.data.listTurns(roomId)
    return turns.at(-1)
  }
}

const IdParam = z.object({ id: z.string().min(1) })

export function registerSessionRoutes(app: Hono<CompanyEnv>): void {
  /** 房间下所有会话的提取结果，最新在前 */
  app.get(`${P}/rooms/:id/sessions`, zValidator('param', IdParam, onInvalid), async (c) => {
    const id = c.req.valid('param').id
    if (!(await rt(c).data.getRoom(id))) throw ApiError.notFound('没有这个房间')
    return c.json({ sessions: await listRoomExtracts(rt(c).data, id), extracting: rt(c).orchestrator.isExtracting(id) })
  })

  app.get(
    `${P}/rooms/:id/sessions/:sessionId`,
    zValidator('param', IdParam.extend({ sessionId: z.string().min(1) }), onInvalid),
    async (c) => {
      const { id, sessionId } = c.req.valid('param')
      const extract = await readRoomExtract(rt(c).data, id, sessionId)
      if (!extract) throw ApiError.notFound('没有这个会话或提取结果')
      return c.json(extract)
    },
  )

  /** 手动（重新）提取：默认最近一轮；结果走 WebSocket，这里只返回已受理 */
  app.post(
    `${P}/rooms/:id/extract`,
    zValidator('param', IdParam, onInvalid),
    zValidator('json', z.object({ turnId: z.string().min(1).optional() }).optional(), onInvalid),
    async (c) => {
      const id = c.req.valid('param').id
      const body = c.req.valid('json') ?? {}
      const turn = body.turnId ? await rt(c).data.getTurn(id, body.turnId) : await rt(c).orchestrator.latestTurn(id)
      if (!turn) throw ApiError.notFound('这个房间还没有讨论过')
      if (!turn.endedAt) throw ApiError.conflict('这一轮还没结束', 'turn_not_ended')
      if (rt(c).orchestrator.isExtracting(id)) throw ApiError.conflict('正在提取中', 'extracting')
      void rt(c)
        .orchestrator.extract(id, turn.id)
        .catch((err: unknown) => {
          console.warn(`[roundtable] 手动提取房间 ${id} 行动项失败：${(err as Error).message}`)
        })
      return c.json({ ok: true, turnId: turn.id }, 202)
    },
  )
}
