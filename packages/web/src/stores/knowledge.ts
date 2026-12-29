import { create } from 'zustand'
import { api } from '../api/client'
import { describeError } from '../api/errors'
import type { KnowledgeHit, KnowledgeSource, KnowledgeStatus } from '../api/types'
import type { ServerEvent } from '../api/ws'
import { companyPath, useCompanyStore } from './company'

export type KnowledgeInput = Pick<KnowledgeSource, 'name' | 'folder' | 'enabled' | 'text'> & {
  kind: Exclude<KnowledgeSource['kind'], 'meetings'>
  url?: { href: string }
}
export type KnowledgePatch = Partial<Omit<KnowledgeInput, 'kind'>>
type SourceEvent = KnowledgeSource & { deleted?: boolean }
type KnowledgeState = {
  sources: KnowledgeSource[]
  status: KnowledgeStatus | null
  loading: boolean
  error: string
  load(): Promise<void>
  create(input: Omit<KnowledgeInput, 'enabled'> & { enabled?: boolean }): Promise<KnowledgeSource>
  fromPreset(source: string, index: number): Promise<KnowledgeSource>
  update(id: string, patch: KnowledgePatch): Promise<KnowledgeSource>
  remove(id: string): Promise<void>
  reindex(id?: string): Promise<void>
  search(q: string, limit?: number): Promise<KnowledgeHit[]>
  applyEvents(events: ServerEvent[]): void
  reset(): void
}

const sort = (sources: KnowledgeSource[]) => sources.sort((a, b) => Number(b.kind === 'meetings') - Number(a.kind === 'meetings'))
function summarize(sources: KnowledgeSource[], status: KnowledgeStatus | null): KnowledgeStatus | null {
  if (!status) return null
  return {
    ...status,
    chunkCount: sources.reduce((sum, source) => sum + source.chunkCount, 0),
    indexing: sources.filter((source) => source.indexing).map((source) => source.id),
    lastIndexedAt: sources
      .map((source) => source.lastIndexedAt)
      .filter((date): date is string => !!date)
      .sort()
      .at(-1),
  }
}
let generation = 0
let request = 0
// 保留加载期间的变更和删除，避免列表响应覆盖实时事件。
const changes = new Map<string, SourceEvent>()

export const useKnowledgeStore = create<KnowledgeState>((set, get) => {
  function accept(source: SourceEvent) {
    const previous = changes.get(source.id) ?? get().sources.find((item) => item.id === source.id)
    if (previous && Date.parse(previous.updatedAt) > Date.parse(source.updatedAt)) return
    changes.set(source.id, source)
    set((state) => {
      const sources = state.sources.filter((item) => item.id !== source.id)
      if (!source.deleted) sources.push(source)
      return { sources: sort(sources), status: summarize(sources, state.status) }
    })
  }
  return {
    sources: [],
    status: null,
    loading: false,
    error: '',
    reset() {
      ++generation
      ++request
      changes.clear()
      set({ sources: [], status: null, loading: false, error: '' })
    },
    async load() {
      const current = ++request
      changes.clear()
      set({ loading: true, error: '' })
      try {
        const path = companyPath()
        const [result, status] = await Promise.all([
          api<{ sources: KnowledgeSource[] }>(`${path}/knowledge/sources`),
          api<KnowledgeStatus>(`${path}/knowledge/status`),
        ])
        if (current !== request) return
        const merged = new Map(result.sources.map((source) => [source.id, source]))
        for (const source of changes.values()) {
          const previous = merged.get(source.id)
          if (previous && Date.parse(previous.updatedAt) > Date.parse(source.updatedAt)) continue
          if (source.deleted) merged.delete(source.id)
          else merged.set(source.id, source)
        }
        const sources = sort([...merged.values()])
        set({ sources, status: changes.size ? summarize(sources, status) : status })
      } catch (cause) {
        if (current === request) set({ error: describeError(cause) })
      } finally {
        if (current === request) set({ loading: false })
      }
    },
    async create(input) {
      const current = generation
      const source = await api<KnowledgeSource>(`${companyPath()}/knowledge/sources`, { method: 'POST', body: JSON.stringify(input) })
      if (current === generation) accept(source)
      return source
    },
    async fromPreset(source, index) {
      const current = generation
      const result = await api<KnowledgeSource>(`${companyPath()}/knowledge/sources/from-preset`, {
        method: 'POST',
        body: JSON.stringify({ source, index }),
      })
      if (current === generation) accept(result)
      return result
    },
    async update(id, patch) {
      const current = generation
      const source = await api<KnowledgeSource>(`${companyPath()}/knowledge/sources/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: JSON.stringify(patch),
      })
      if (current === generation) accept(source)
      return source
    },
    async remove(id) {
      const current = generation
      await api(`${companyPath()}/knowledge/sources/${encodeURIComponent(id)}`, { method: 'DELETE' })
      if (current !== generation) return
      const source = get().sources.find((item) => item.id === id)
      if (source) accept({ ...source, deleted: true })
    },
    async reindex(id) {
      const path = id === undefined ? '/knowledge/reindex' : `/knowledge/sources/${encodeURIComponent(id)}/reindex`
      await api(`${companyPath()}${path}`, { method: 'POST' })
    },
    async search(q, limit = 6) {
      const current = generation
      const { hits } = await api<{ hits: KnowledgeHit[] }>(`${companyPath()}/knowledge/search?q=${encodeURIComponent(q)}&limit=${limit}`)
      return current === generation ? hits : []
    },
    applyEvents(events) {
      for (const event of events) {
        if (
          event.type !== 'knowledge:source' ||
          (event.companyId !== undefined && event.companyId !== useCompanyStore.getState().currentId)
        )
          continue
        const source = event.source as SourceEvent | undefined
        if (source && typeof source.id === 'string' && typeof source.updatedAt === 'string') accept(source)
      }
    },
  }
})
