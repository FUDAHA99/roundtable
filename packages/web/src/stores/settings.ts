import { create } from 'zustand'
import { api } from '../api/client'
import type { ExecutorInfo } from '../api/types'
import type { ExecutorId } from '../executors'

export type { ExecutorId }
export type { ExecutorInfo } from '../api/types'

export type Settings = {
  auth: { passwordSet: boolean }
  llm: { baseUrl: string; defaultModel: string; visionModel?: string; models: string[]; apiKeySet: boolean }
  executors: { default: ExecutorId } & Record<ExecutorId, { enabled: boolean; path: string }>
  execution: {
    defaultPolicy: 'sandbox' | 'full'
    allowFull: boolean
    timeoutMinutes: number
    keepDiscardedDays: number
    maxParallel?: number
    autoVerifyMaxRetries?: number
    autoAiReview?: boolean
  }
  ui: { theme: 'system' | 'light' | 'dark'; locale: 'zh-CN' }
  knowledge?: { embeddings: { enabled: boolean; baseUrl: string; model: string } }
  desktop?: { closeToTray: boolean; notifications: boolean }
  updates?: { autoCheck: boolean }
  secretsEncrypted: boolean
}

export type SettingsPatch = {
  llm?: Partial<Omit<Settings['llm'], 'apiKeySet'>> & { apiKey?: string }
  executors?: Partial<Settings['executors']>
  execution?: Partial<Settings['execution']>
  ui?: Partial<Settings['ui']>
  knowledge?: { embeddings?: { enabled?: boolean; baseUrl?: string; model?: string } }
  desktop?: { closeToTray?: boolean; notifications?: boolean }
  updates?: { autoCheck?: boolean }
}

type DiscoverInput = { baseUrl?: string; apiKey?: string }
type DiscoveredModels = { baseUrl: string; models: string[] }
type SettingsState = {
  settings: Settings | null
  executors: ExecutorInfo[]
  load: () => Promise<Settings>
  save: (patch: SettingsPatch) => Promise<Settings>
  discoverModels: (input?: DiscoverInput) => Promise<DiscoveredModels>
  loadExecutors: (probeLogin: boolean) => Promise<ExecutorInfo[]>
}

let settingsRequest = 0
let executorsRequest = 0

export const useSettingsStore = create<SettingsState>((set) => ({
  settings: null,
  executors: [],
  async load() {
    const request = ++settingsRequest
    const settings = await api<Settings>('/api/settings')
    if (request === settingsRequest) set({ settings })
    return settings
  },
  async save(patch) {
    const request = ++settingsRequest
    const settings = await api<Settings>('/api/settings', { method: 'PUT', body: JSON.stringify(patch) })
    if (request === settingsRequest) set({ settings })
    return settings
  },
  async discoverModels(input = {}) {
    return api<DiscoveredModels>('/api/llm/discover-models', { method: 'POST', body: JSON.stringify(input) })
  },
  async loadExecutors(probeLogin) {
    const request = ++executorsRequest
    const { executors } = await api<{ executors: ExecutorInfo[] }>(`/api/executors?probeLogin=${probeLogin ? '1' : '0'}`)
    if (request === executorsRequest) set({ executors })
    return executors
  },
}))
