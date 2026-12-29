import { create } from 'zustand'
import { api } from '../api/client'
import { describeError } from '../api/errors'
import type { McpProbedTool, McpServer, McpTransport } from '../api/types'
import { companyPath } from './company'

export type McpInput = {
  name: string
  transport?: McpTransport
  command?: string
  args?: string[]
  url?: string | null
  headers?: Record<string, string>
  env?: Record<string, string>
  enabled?: boolean
  allowInDiscussion?: boolean
  allowedDiscussionTools?: string[] | null
}

type McpState = {
  servers: McpServer[]
  loaded: boolean
  loading: boolean
  error: string
  load(): Promise<void>
  create(input: McpInput): Promise<McpServer>
  update(id: string, patch: Partial<McpInput>): Promise<McpServer>
  remove(id: string): Promise<void>
  probe(params: { id?: string; draft?: McpInput }): Promise<{ ok: boolean; durationMs: number; tools: McpProbedTool[] }>
  reset(): void
}

export const useMcpStore = create<McpState>((set) => {
  let generation = 0
  let request = 0
  // 加载期间保留已完成的修改与删除，切公司时丢弃旧响应。
  const changes = new Map<string, McpServer | null>()
  function accept(key: string, item: McpServer | null) {
    changes.set(key, item)
    set((state) => ({
      servers: item
        ? [...state.servers.filter((value) => value.id !== key), item]
        : state.servers.filter((value) => value.id !== key),
    }))
  }
  return {
    servers: [],
    loaded: false,
    loading: false,
    error: '',
    reset() {
      ++generation
      ++request
      changes.clear()
      set({ servers: [], loaded: false, loading: false, error: '' })
    },
    async load() {
      const current = ++request
      changes.clear()
      set({ loading: true, error: '' })
      try {
        const result = await api<{ servers: McpServer[] }>(`${companyPath()}/mcp`)
        if (current !== request) return
        const merged = new Map(result.servers.map((item) => [item.id, item]))
        for (const [key, item] of changes) {
          if (item) merged.set(key, item)
          else merged.delete(key)
        }
        set({ servers: [...merged.values()], loaded: true })
      } catch (cause) {
        if (current === request) set({ error: describeError(cause) })
      } finally {
        if (current === request) set({ loading: false })
      }
    },
    async create(input) {
      const current = generation
      const server = await api<McpServer>(`${companyPath()}/mcp`, { method: 'POST', body: JSON.stringify(input) })
      if (current === generation) accept(server.id, server)
      return server
    },
    async update(id, patch) {
      const current = generation
      const server = await api<McpServer>(`${companyPath()}/mcp/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: JSON.stringify(patch),
      })
      if (current === generation) accept(id, server)
      return server
    },
    async remove(id) {
      const current = generation
      await api(`${companyPath()}/mcp/${encodeURIComponent(id)}`, { method: 'DELETE' })
      if (current === generation) accept(id, null)
    },
    async probe(params) {
      return api<{ ok: boolean; durationMs: number; tools: McpProbedTool[] }>(`${companyPath()}/mcp/probe`, {
        method: 'POST',
        body: JSON.stringify(params),
      })
    },
  }
})
