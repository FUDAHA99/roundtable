import { create } from 'zustand'
import { api } from '../api/client'
import type { CompanySettings } from '../api/types'
import { companyPath } from './company'

type SettingsPatch = { memory?: { personaNotes?: boolean } }
type SettingsState = {
  settings: CompanySettings | null
  loading: boolean
  load(): Promise<void>
  update(patch: SettingsPatch): Promise<void>
  reset(): void
}

let revision = 0
export const useCompanySettingsStore = create<SettingsState>((set) => ({
  settings: null,
  loading: false,
  reset() {
    ++revision
    set({ settings: null, loading: false })
  },
  async load() {
    const current = ++revision
    set({ loading: true })
    try {
      const settings = await api<CompanySettings>(`${companyPath()}/settings`)
      if (current === revision) set({ settings })
    } finally {
      if (current === revision) set({ loading: false })
    }
  },
  async update(patch) {
    const current = ++revision
    set({ loading: true })
    try {
      // 接口返回合并后的完整设置，以服务端结果为准。
      const settings = await api<CompanySettings>(`${companyPath()}/settings`, { method: 'PUT', body: JSON.stringify(patch) })
      if (current === revision) set({ settings })
    } finally {
      if (current === revision) set({ loading: false })
    }
  },
}))
