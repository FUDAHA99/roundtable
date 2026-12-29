import { create } from 'zustand'
import { api } from '../api/client'
import { describeError } from '../api/errors'
import type { SecretMeta } from '../api/types'
import { companyPath } from './company'

type SecretsState = {
  secrets: SecretMeta[]
  loading: boolean
  error: string
  load(): Promise<void>
  set(name: string, value: string): Promise<SecretMeta>
  remove(name: string): Promise<void>
  reset(): void
}

export const useSecretsStore = create<SecretsState>((set) => {
  let generation = 0
  let request = 0
  // 加载期间保留已完成的修改与删除，切公司时丢弃旧响应。
  const changes = new Map<string, SecretMeta | null>()
  function accept(key: string, item: SecretMeta | null) {
    changes.set(key, item)
    set((state) => ({
      secrets: item ? [...state.secrets.filter((value) => value.name !== key), item] : state.secrets.filter((value) => value.name !== key),
    }))
  }
  return {
    secrets: [],
    loading: false,
    error: '',
    reset() {
      ++generation
      ++request
      changes.clear()
      set({ secrets: [], loading: false, error: '' })
    },
    async load() {
      const current = ++request
      changes.clear()
      set({ loading: true, error: '' })
      try {
        const result = await api<{ secrets: SecretMeta[] }>(`${companyPath()}/secrets`)
        if (current !== request) return
        const merged = new Map(result.secrets.map((item) => [item.name, item]))
        for (const [key, item] of changes) {
          if (item) merged.set(key, item)
          else merged.delete(key)
        }
        set({ secrets: [...merged.values()] })
      } catch (cause) {
        if (current === request) set({ error: describeError(cause) })
      } finally {
        if (current === request) set({ loading: false })
      }
    },
    async set(name, value) {
      const current = generation
      const secret = await api<SecretMeta>(`${companyPath()}/secrets/${encodeURIComponent(name)}`, {
        method: 'PUT',
        body: JSON.stringify({ value }),
      })
      if (current === generation) accept(name, secret)
      return secret
    },
    async remove(name) {
      const current = generation
      await api(`${companyPath()}/secrets/${encodeURIComponent(name)}`, { method: 'DELETE' })
      if (current === generation) accept(name, null)
    },
  }
})
