import { create } from 'zustand'
import { api } from '../api/client'
import type { TurnSummary } from '../api/types'
import type { ServerEvent } from '../api/ws'
import { companyPath, useCompanyStore } from './company'
import { useRoundtableStore } from './roundtable'

type SummariesState = {
  rooms: Record<string, TurnSummary | undefined>
  load(roomId: string): Promise<void>
  applyEvents(events: ServerEvent[]): void
  reset(): void
}

const currentTurn = (roomId: string) => useRoundtableStore.getState().rooms.find((room) => room.id === roomId)?.currentTurnId
let generation = 0
// 与消息分开缓存，每间房只保留当前轮提要；HTTP 补拉不能覆盖更新的 WS 提要。
export const useSummariesStore = create<SummariesState>((set, get) => {
  function accept(roomId: string, summary?: TurnSummary) {
    const previous = get().rooms[roomId]
    const turnId = currentTurn(roomId)
    if (previous && previous.turnId === turnId && (!summary || Date.parse(previous.updatedAt) >= Date.parse(summary.updatedAt))) return
    set((state) => ({ rooms: { ...state.rooms, [roomId]: summary } }))
  }
  return {
    rooms: {},
    reset() {
      ++generation
      set({ rooms: {} })
    },
    async load(roomId) {
      const current = generation
      const turnId = currentTurn(roomId)
      const { summaries } = await api<{ summaries: TurnSummary[] }>(`${companyPath()}/rooms/${encodeURIComponent(roomId)}/summaries`)
      if (current !== generation || turnId !== currentTurn(roomId)) return
      accept(
        roomId,
        summaries.find((summary) => summary.roomId === roomId && summary.turnId === turnId),
      )
    },
    applyEvents(events) {
      for (const event of events) {
        if (event.type !== 'engine:summary' || !event.roomId || event.companyId !== useCompanyStore.getState().currentId) continue
        const summary = event.summary as TurnSummary | undefined
        if (summary && summary.roomId === event.roomId && summary.turnId === event.turnId && summary.turnId === currentTurn(event.roomId))
          accept(event.roomId, summary)
      }
    },
  }
})
