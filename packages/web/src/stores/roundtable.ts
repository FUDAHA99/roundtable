import { companyPath } from './company'
import { create } from 'zustand'
import { api } from '../api/client'
import type { Persona, Room, TeamTemplate } from '../api/types'

type RoundtableState = {
  reset: () => void
  personas: Persona[]
  templates: TeamTemplate[]
  rooms: Room[]
  loadPersonas: () => Promise<void>
  loadTemplates: () => Promise<void>
  loadRooms: () => Promise<void>
  upsertPersona: (persona: Persona) => void
  removePersona: (id: string) => void
  upsertTemplate: (template: TeamTemplate) => void
  removeTemplate: (id: string) => void
  upsertRoom: (room: Room) => void
  removeRoom: (id: string) => void
}

function upsert<T extends { id: string }>(items: T[], value: T): T[] {
  return items.some((item) => item.id === value.id) ? items.map((item) => (item.id === value.id ? value : item)) : [...items, value]
}
const sortRooms = (rooms: Room[]) => rooms.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
let personaRevision = 0
let templateRevision = 0
let roomRevision = 0
let roomRequest = 0
const roomChanges = new Map<string, number>()

export const useRoundtableStore = create<RoundtableState>((set) => ({
  personas: [],
  templates: [],
  rooms: [],
  reset() {
    ++personaRevision
    ++templateRevision
    ++roomRequest
    roomChanges.clear()
    set({ personas: [], templates: [], rooms: [] })
  },
  async loadPersonas() {
    const revision = ++personaRevision
    const { personas } = await api<{ personas: Persona[] }>(`${companyPath()}/personas`)
    if (revision === personaRevision) set({ personas })
  },
  async loadTemplates() {
    const revision = ++templateRevision
    const { templates } = await api<{ templates: TeamTemplate[] }>(`${companyPath()}/templates`)
    if (revision === templateRevision) set({ templates })
  },
  async loadRooms() {
    const request = ++roomRequest
    const revision = roomRevision
    const { rooms } = await api<{ rooms: Room[] }>(`${companyPath()}/rooms`)
    if (request !== roomRequest) return
    set((state) => {
      // 列表请求期间到达的消息、详情或删除只影响对应房间，不丢弃其他房间。
      const changed = (id: string) => (roomChanges.get(id) ?? 0) > revision
      const merged = rooms.filter((room) => !changed(room.id))
      merged.push(...state.rooms.filter((room) => changed(room.id)))
      return { rooms: sortRooms(merged) }
    })
  },
  upsertPersona(persona) {
    ++personaRevision
    set((state) => ({ personas: upsert(state.personas, persona) }))
  },
  removePersona(id) {
    ++personaRevision
    set((state) => ({ personas: state.personas.filter((item) => item.id !== id) }))
  },
  upsertTemplate(template) {
    ++templateRevision
    set((state) => ({ templates: upsert(state.templates, template) }))
  },
  removeTemplate(id) {
    ++templateRevision
    set((state) => ({ templates: state.templates.filter((item) => item.id !== id) }))
  },
  upsertRoom(room) {
    roomChanges.set(room.id, ++roomRevision)
    set((state) => ({ rooms: sortRooms(upsert(state.rooms, room)) }))
  },
  removeRoom(id) {
    roomChanges.set(id, ++roomRevision)
    set((state) => ({ rooms: state.rooms.filter((item) => item.id !== id) }))
  },
}))
