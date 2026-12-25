import { create } from 'zustand'
import { api } from '../api/client'

export type AuthStatus = {
  mode: 'desktop' | 'server'
  passwordSet: boolean
  authenticated: boolean
}

type SessionState = {
  status: AuthStatus | null
  refresh: () => Promise<AuthStatus>
  logout: () => Promise<void>
}

export const useSessionStore = create<SessionState>((set) => ({
  status: null,
  async refresh() {
    const status = await api<AuthStatus>('/api/auth/status')
    set({ status })
    return status
  },
  async logout() {
    await api<{ ok: true }>('/api/auth/logout', { method: 'POST' })
    set((state) => ({ status: state.status ? { ...state.status, authenticated: false } : null }))
  },
}))
