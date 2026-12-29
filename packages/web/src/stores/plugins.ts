import { create } from 'zustand'
import { api } from '../api/client'
import { describeError } from '../api/errors'
import type { BundledPluginItem, PluginView, PresetCatalog } from '../api/types'
import { useMcpStore } from './mcp'
import { useSettingsStore } from './settings'

type PluginsState = {
  plugins: PluginView[]
  bundled: BundledPluginItem[]
  catalog: PresetCatalog | null
  loading: boolean
  error: string
  load(): Promise<void>
  loadBundled(): Promise<void>
  install(dir: string, replace?: boolean): Promise<PluginView>
  updateRemote(id: string): Promise<PluginView>
  setEnabled(id: string, on: boolean): Promise<PluginView>
  remove(id: string): Promise<void>
}

export const usePluginsStore = create<PluginsState>((set) => {
  let request = 0
  async function refresh() {
    const results = await Promise.allSettled([
      api<PresetCatalog>('/api/plugins/catalog').then((catalog) => set({ catalog })),
      useSettingsStore.getState().loadExecutors(false),
      ...(useMcpStore.getState().loaded || useMcpStore.getState().loading ? [useMcpStore.getState().load()] : []),
    ])
    const errors = results.filter((result) => result.status === 'rejected').map((result) => describeError(result.reason))
    set({ error: errors.length ? `插件已更新，但刷新失败：${errors.join('；')}` : '' })
  }
  function accept(plugin: PluginView) {
    ++request
    set((state) => ({
      plugins: [...state.plugins.filter((item) => item.id !== plugin.id), plugin],
      bundled: state.bundled.map((item) => (item.id === plugin.id ? { ...item, installed: true } : item)),
      loading: false,
    }))
  }
  return {
    plugins: [],
    bundled: [],
    catalog: null,
    loading: false,
    error: '',
    async load() {
      const current = ++request
      set({ loading: true, error: '' })
      try {
        const [result, catalog] = await Promise.all([
          api<{ plugins: PluginView[] }>('/api/plugins'),
          api<PresetCatalog>('/api/plugins/catalog'),
        ])
        if (current === request) set({ plugins: result.plugins, catalog })
      } catch (cause) {
        if (current === request) set({ error: describeError(cause) })
      } finally {
        if (current === request) set({ loading: false })
      }
    },
    async loadBundled() {
      try {
        const { bundled } = await api<{ bundled: BundledPluginItem[] }>('/api/plugins/bundled')
        set({ bundled })
      } catch {
        /* 官方目录读取失败不阻塞已安装插件管理 */
      }
    },
    async install(dir, replace) {
      const plugin = await api<PluginView>('/api/plugins/install', {
        method: 'POST',
        body: JSON.stringify({ dir, ...(replace === undefined ? {} : { replace }) }),
      })
      accept(plugin)
      await refresh()
      return plugin
    },
    async updateRemote(id) {
      const plugin = await api<PluginView>(`/api/plugins/${encodeURIComponent(id)}/update`, { method: 'POST' })
      accept(plugin)
      await refresh()
      return plugin
    },
    async setEnabled(id, on) {
      const plugin = await api<PluginView>(`/api/plugins/${encodeURIComponent(id)}/${on ? 'enable' : 'disable'}`, { method: 'POST' })
      accept(plugin)
      await refresh()
      return plugin
    },
    async remove(id) {
      await api(`/api/plugins/${encodeURIComponent(id)}`, { method: 'DELETE' })
      ++request
      set((state) => ({
        plugins: state.plugins.filter((item) => item.id !== id),
        bundled: state.bundled.map((item) => (item.id === id ? { ...item, installed: false } : item)),
        loading: false,
      }))
      await refresh()
    },
  }
})
