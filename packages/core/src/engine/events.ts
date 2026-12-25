// 引擎对外的事件。后端把它们转成 WebSocket 事件推给界面（engine:delta / engine:message / …）。
import type { Message, RoomStatus, Turn, TurnSummary } from './types.js'

export type EngineEvent =
  | { type: 'status'; roomId: string; status: RoomStatus }
  | { type: 'delta'; roomId: string; messageId: string; senderId?: string; senderName: string; text: string }
  | { type: 'message'; roomId: string; message: Message }
  | { type: 'turn_end'; roomId: string; turn: Turn }
  | { type: 'error'; roomId: string; error: string }
  /** 前情提要更新（v0.2 滚动摘要） */
  | { type: 'summary'; roomId: string; turnId: string; summary: TurnSummary }
  /** 讨论期岗位调用只读工具 / MCP 的实时状态（v1.1） */
  | {
      type: 'tool'
      roomId: string
      messageId: string
      senderId?: string
      senderName: string
      phase: 'start' | 'end'
      toolCallId: string
      toolName: string
      label?: string
      argsSummary: string
      ok?: boolean
      durationMs?: number
      resultPreview?: string
    }

export type EngineEventType = EngineEvent['type']
export type EngineHandler<T extends EngineEventType = EngineEventType> = (event: Extract<EngineEvent, { type: T }>) => void

/** 极简的类型化事件发射器；处理函数抛错不影响引擎，只打到 onHandlerError */
export class EngineEmitter {
  private readonly handlers = new Map<EngineEventType | '*', Set<(e: EngineEvent) => void>>()
  constructor(private readonly onHandlerError: (e: unknown) => void = () => {}) {}

  on(type: '*', handler: (e: EngineEvent) => void): () => void
  on<T extends EngineEventType>(type: T, handler: EngineHandler<T>): () => void
  on(type: EngineEventType | '*', handler: (e: never) => void): () => void {
    const set = this.handlers.get(type) ?? new Set()
    set.add(handler as (e: EngineEvent) => void)
    this.handlers.set(type, set)
    return () => set.delete(handler as (e: EngineEvent) => void)
  }

  emit(event: EngineEvent): void {
    for (const key of [event.type, '*'] as const) {
      for (const h of this.handlers.get(key) ?? []) {
        try {
          h(event)
        } catch (e) {
          this.onHandlerError(e)
        }
      }
    }
  }
}
