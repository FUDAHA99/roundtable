import { api } from './client'

export type SystemCheck = {
  platform: string
  arch: string
  node: string
  git: { found: boolean; version?: string; mergeTreeSupported: boolean; error?: string }
  dataDir: { path: string; writable: boolean; error?: string }
}

export type UpdateInfo = {
  current: string
  latest?: string
  hasUpdate: boolean
  url?: string
  notes?: string
  publishedAt?: string
  checkedAt: string
  disabled?: boolean
  error?: string
}

export type LlmProbe = { ok: boolean; model: string; latencyMs: number; reply: string }

export const GIT_DOWNLOAD_URL = 'https://git-scm.com/downloads'

export function fetchSystemCheck(): Promise<SystemCheck> {
  return api<SystemCheck>('/api/system/check')
}

export function fetchUpdateInfo(force = false): Promise<UpdateInfo> {
  return api<UpdateInfo>(`/api/system/update${force ? '?force=1' : ''}`)
}

export function probeLlm(input: { baseUrl?: string; model?: string; apiKey?: string }): Promise<LlmProbe> {
  return api<LlmProbe>('/api/llm/test', { method: 'POST', body: JSON.stringify(input) })
}

export function changePassword(input: { currentPassword?: string; newPassword: string }): Promise<{ ok: true; revokedSessions: number }> {
  return api('/api/auth/password', { method: 'POST', body: JSON.stringify(input) })
}

export function removePassword(currentPassword: string): Promise<{ ok: true }> {
  return api('/api/auth/password', { method: 'DELETE', body: JSON.stringify({ currentPassword }) })
}

/** 已提示过的最新版本号，避免每次打开都弹 */
export const UPDATE_NOTIFIED_KEY = 'rt.updateNotified'
