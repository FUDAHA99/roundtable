// 把讨论引擎的事件转成 WebSocket 事件：engine:delta / engine:message / engine:status / engine:turn_end / engine:error
import type { RoomEngine } from '@roundtable/core/engine/room-engine'
import type { ServerEvent } from './ws.js'

/** emit 由调用方给：多公司下是补了 companyId 的 scopedEmit */
export function attachEngine(engine: RoomEngine, emit: (e: ServerEvent) => void): () => void {
  return engine.on('*', (e) => {
    switch (e.type) {
      case 'delta':
        emit({
          type: 'engine:delta',
          roomId: e.roomId,
          messageId: e.messageId,
          senderId: e.senderId,
          senderName: e.senderName,
          text: e.text,
        })
        break
      case 'message':
        emit({ type: 'engine:message', roomId: e.roomId, message: e.message })
        break
      case 'status':
        emit({ type: 'engine:status', roomId: e.roomId, status: e.status })
        break
      case 'turn_end':
        emit({ type: 'engine:turn_end', roomId: e.roomId, turn: e.turn })
        break
      case 'error':
        emit({ type: 'engine:error', roomId: e.roomId, error: e.error })
        break
      case 'summary':
        emit({ type: 'engine:summary', roomId: e.roomId, turnId: e.turnId, summary: e.summary })
        break
      case 'tool':
        emit({
          type: 'engine:tool',
          roomId: e.roomId,
          messageId: e.messageId,
          senderId: e.senderId,
          senderName: e.senderName,
          phase: e.phase,
          toolCallId: e.toolCallId,
          toolName: e.toolName,
          label: e.label,
          argsSummary: e.argsSummary,
          ok: e.ok,
          durationMs: e.durationMs,
          resultPreview: e.resultPreview,
        })
        break
    }
  })
}
