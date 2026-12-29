import assert from 'node:assert/strict'
import test, { afterEach, beforeEach } from 'node:test'
import type { PluginView, PresetCatalog } from '../src/api/types'
import { usePluginsStore } from '../src/stores/plugins'
import { useMcpStore } from '../src/stores/mcp'
import { useSettingsStore } from '../src/stores/settings'
import { useCompanyStore } from '../src/stores/company'

const originalFetch = globalThis.fetch
const store = () => usePluginsStore.getState()
const plugin: PluginView = {
  id: 'tools/a',
  name: '工具包',
  version: '1.0.0',
  description: '扩展',
  enabled: true,
  installedAt: '2026-09-30T00:00:00Z',
  secretRefs: ['KEY'],
  provides: { executors: [], mcpServers: [], personaPacks: [], workflowPresets: [], knowledgePresets: [], notifiers: [] },
}
const catalog: PresetCatalog = {
  personaPacks: [{ source: 'builtin', id: 'default', name: '内置', description: '', personas: 14, templates: 5 }],
  workflowPresets: [],
  knowledgePresets: [],
}
beforeEach(() => {
  usePluginsStore.setState({ plugins: [], catalog: null, loading: false, error: '' })
  useMcpStore.getState().reset()
  useSettingsStore.setState({ executors: [] })
  useCompanyStore.setState({ currentId: 'company-a' })
})
afterEach(() => {
  globalThis.fetch = originalFetch
  useMcpStore.getState().reset()
})

function refreshResponse(path: unknown): Response | undefined {
  if (path === '/api/plugins/catalog') return Response.json(catalog)
  if (path === '/api/executors?probeLogin=0')
    return Response.json({
      executors: [{ id: 'plugin:tools:a', name: '插件执行者', source: { kind: 'plugin', pluginId: 'tools' }, found: true }],
    })
}

test('load 同时读取插件列表与预置目录', async () => {
  const paths: unknown[] = []
  globalThis.fetch = async (path) => {
    paths.push(path)
    return path === '/api/plugins' ? Response.json({ plugins: [plugin] }) : refreshResponse(path)!
  }
  await store().load()
  assert.deepEqual(paths.sort(), ['/api/plugins', '/api/plugins/catalog'])
  assert.deepEqual(store().plugins, [plugin])
  assert.deepEqual(store().catalog, catalog)
  assert.equal(store().loading, false)
  assert.equal(store().error, '')
})

for (const replace of [undefined, true])
  test(`install 发送路径与覆盖选项 ${replace}，201 后插入并刷新执行者`, async () => {
    globalThis.fetch = async (path, init) => {
      const response = refreshResponse(path)
      if (response) return response
      assert.equal(path, '/api/plugins/install')
      assert.equal(init?.method, 'POST')
      assert.deepEqual(JSON.parse(String(init?.body)), { dir: 'C:/plugins/tools', ...(replace ? { replace } : {}) })
      return Response.json(plugin, { status: 201 })
    }
    assert.deepEqual(await store().install('C:/plugins/tools', replace), plugin)
    assert.deepEqual(store().plugins, [plugin])
    assert.deepEqual(store().catalog, catalog)
    assert.equal(useSettingsStore.getState().executors[0].name, '插件执行者')
    assert.equal(store().error, '')
  })

for (const enabled of [true, false])
  test(`setEnabled ${enabled} 替换插件并刷新已加载的空 MCP 列表`, async () => {
    usePluginsStore.setState({ plugins: [plugin] })
    useMcpStore.setState({ loaded: true })
    let refreshed = false
    globalThis.fetch = async (path, init) => {
      const response = refreshResponse(path)
      if (response) return response
      if (path === '/api/companies/company-a/mcp') {
        refreshed = true
        return Response.json({ servers: [] })
      }
      assert.equal(path, `/api/plugins/tools%2Fa/${enabled ? 'enable' : 'disable'}`)
      assert.equal(init?.method, 'POST')
      return Response.json({ ...plugin, enabled })
    }
    await store().setEnabled(plugin.id, enabled)
    assert.deepEqual(store().plugins, [{ ...plugin, enabled }])
    assert.equal(refreshed, true)
  })

test('remove 请求成功后移除插件', async () => {
  usePluginsStore.setState({ plugins: [plugin] })
  globalThis.fetch = async (path, init) => {
    const response = refreshResponse(path)
    if (response) return response
    assert.equal(path, '/api/plugins/tools%2Fa')
    assert.equal(init?.method, 'DELETE')
    return Response.json({ ok: true })
  }
  await store().remove(plugin.id)
  assert.deepEqual(store().plugins, [])
})

test('install_failed 保留后端可读错误原文与现有列表', async () => {
  usePluginsStore.setState({ plugins: [plugin] })
  globalThis.fetch = async () => Response.json({ code: 'install_failed', message: '插件已经安装，请选择覆盖安装' }, { status: 400 })
  await assert.rejects(store().install('C:/plugins/tools'), { message: '插件已经安装，请选择覆盖安装' })
  assert.deepEqual(store().plugins, [plugin])
})

test('load 失败显示错误并结束加载', async () => {
  globalThis.fetch = async () => Response.json({ message: '读取失败' }, { status: 500 })
  await store().load()
  assert.equal(store().error, '读取失败')
  assert.equal(store().loading, false)
})

test('刷新失败不把已完成的安装报告为安装失败', async () => {
  globalThis.fetch = async (path) =>
    path === '/api/plugins/install' ? Response.json(plugin, { status: 201 }) : Response.json({ message: '刷新失败' }, { status: 500 })
  await store().install('C:/plugins/tools')
  assert.deepEqual(store().plugins, [plugin])
  assert.match(store().error, /插件已更新，但刷新失败/)
})

test('loadBundled 与 updateRemote：同步官方包安装标记并支持远程更新', async () => {
  const bundledItem = {
    id: 'content-studio',
    name: '内容工作室',
    version: '1.0.0',
    description: '内容扩展',
    personas: 6,
    templates: 2,
    workflows: 1,
    installed: false,
  }
  const installedBundled: PluginView = { ...plugin, id: 'content-studio', installSource: { kind: 'bundled', id: 'content-studio' } }
  globalThis.fetch = async (path, init) => {
    const response = refreshResponse(path)
    if (response) return response
    if (path === '/api/plugins/bundled') return Response.json({ bundled: [bundledItem] })
    if (path === '/api/plugins/install') return Response.json(installedBundled, { status: 201 })
    if (path === '/api/plugins/content-studio/update') {
      assert.equal(init?.method, 'POST')
      return Response.json({ ...installedBundled, version: '1.0.1' })
    }
    if (path === '/api/plugins/content-studio' && init?.method === 'DELETE') return Response.json({ ok: true })
    throw new Error(`unexpected ${String(path)}`)
  }
  await store().loadBundled()
  assert.equal(store().bundled[0]?.installed, false)

  await store().install('bundled:content-studio')
  assert.equal(store().bundled[0]?.installed, true)

  const updated = await store().updateRemote('content-studio')
  assert.equal(updated.version, '1.0.1')

  await store().remove('content-studio')
  assert.equal(store().bundled[0]?.installed, false)
})
