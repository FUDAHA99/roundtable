import { create } from 'zustand'
import { api } from '../api/client'
import type { Company } from '../api/types'
import { useRoundtableStore } from './roundtable'
import { useDiscussionMessages } from './discussion'
import { useTasksStore } from './tasks'
import { useWorkflowsStore } from './workflows'
import { useKnowledgeStore } from './knowledge'
import { useSecretsStore } from './secrets'
import { useMcpStore } from './mcp'
import { useCompanySettingsStore } from './companySettings'
import { useSummariesStore } from './summaries'
import { useBridgeStore } from './bridge'

type CompanyState = {
  companies: Company[]
  currentId: string | null
  loaded: boolean
  load(): Promise<void>
  select(id: string): void
  create(name: string): Promise<Company>
  rename(id: string, name: string): Promise<Company>
  remove(id: string, confirmName: string): Promise<void>
}

function remember(id: string | null) {
  try {
    if (id === null) localStorage.removeItem('rt.companyId')
    else localStorage.setItem('rt.companyId', id)
  } catch {
    /* 存储不可用时仍允许切换公司。 */
  }
}

function clearCompanyData() {
  useRoundtableStore.getState().reset()
  useDiscussionMessages.setState({ rooms: {}, focus: null })
  useTasksStore.getState().reset()
  useKnowledgeStore.getState().reset()
  useWorkflowsStore.getState().reset()
  useSecretsStore.getState().reset()
  useMcpStore.getState().reset()
  useCompanySettingsStore.getState().reset()
  useSummariesStore.getState().reset()
  useBridgeStore.getState().reset()
}

export const useCompanyStore = create<CompanyState>((set, get) => ({
  companies: [],
  currentId: null,
  loaded: false,
  async load() {
    const { companies } = await api<{ companies: Company[] }>('/api/companies')
    let saved = get().currentId
    try {
      saved = localStorage.getItem('rt.companyId')
    } catch {
      /* 使用内存中的选择。 */
    }
    const currentId = companies.find((company) => company.id === saved)?.id ?? companies[0]?.id ?? null
    const changed = currentId !== get().currentId
    set({ companies, currentId, loaded: true })
    remember(currentId)
    if (changed) clearCompanyData()
  },
  select(id) {
    remember(id)
    set({ currentId: id })
    clearCompanyData()
  },
  async create(name) {
    const company = await api<Company>('/api/companies', { method: 'POST', body: JSON.stringify({ name }) })
    set((state) => ({ companies: [...state.companies, company] }))
    get().select(company.id)
    return company
  },
  async rename(id, name) {
    const company = await api<Company>(`/api/companies/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify({ name }) })
    set((state) => ({ companies: state.companies.map((item) => (item.id === id ? company : item)) }))
    return company
  },
  async remove(id, confirmName) {
    await api(`/api/companies/${encodeURIComponent(id)}`, { method: 'DELETE', body: JSON.stringify({ confirmName }) })
    set((state) => ({ companies: state.companies.filter((company) => company.id !== id) }))
    if (get().currentId === id) {
      const next = get().companies[0]?.id ?? null
      if (next !== null) get().select(next)
      else {
        set({ currentId: null })
        remember(null)
        clearCompanyData()
      }
    }
  },
}))

export function companyPath(): string {
  const id = useCompanyStore.getState().currentId
  if (id === null) throw new Error('尚未选择公司')
  return `/api/companies/${encodeURIComponent(id)}`
}
