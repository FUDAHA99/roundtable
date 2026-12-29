import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { companyApp } from './helpers/company-app.js'

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'core', 'test', 'fixtures', 'plugins', 'acme-tools')

test('插件接口：安装 → 执行者登记、MCP 同步进公司清单、目录含预置；停用撤回；导入岗位包；从预置加知识来源；卸载', async () => {
  const fetchImpl = (async () =>
    new Response('<h1>文档</h1><p>内容</p>', { headers: { 'content-type': 'text/html' } })) as unknown as typeof fetch
  const { req, json, base, rt, registries } = await companyApp({ fetchImpl })

  assert.deepEqual(await (await req('/api/plugins')).json(), { plugins: [] })
  const catalog0 = await (await req('/api/plugins/catalog')).json()
  assert.equal(catalog0.personaPacks.length, 1)
  assert.equal(catalog0.personaPacks[0].source, 'builtin')
  assert.equal(catalog0.personaPacks[0].personas, 14)
  assert.equal(catalog0.workflowPresets.length, 3)

  assert.equal((await json('/api/plugins/install', 'POST', { dir: join(FIXTURE, 'nope') })).status, 400)
  const installed = await json('/api/plugins/install', 'POST', { dir: FIXTURE })
  assert.equal(installed.status, 201)
  const view = await installed.json()
  assert.equal(view.id, 'acme-tools')
  assert.equal(view.enabled, true)
  assert.deepEqual(view.secretRefs, ['DB_URL', 'FEISHU_WEBHOOK'])
  assert.equal(view.provides.executors[0].id, 'plugin:acme-tools:echo')
  assert.ok(registries.executors.has('plugin:acme-tools:echo'))
  assert.equal((await json('/api/plugins/install', 'POST', { dir: FIXTURE })).status, 400, '重复安装不带 replace 报错')

  const mcp = await (await req(`${base}/mcp`)).json()
  const pluginServer = mcp.servers.find((s: { id: string }) => s.id === 'plugin:acme-tools:db')
  assert.ok(pluginServer, '插件的 MCP 服务器同步进公司清单')
  assert.deepEqual(pluginServer.source, { kind: 'plugin', pluginId: 'acme-tools' })
  const del = await json(`${base}/mcp/plugin:acme-tools:db`, 'DELETE')
  assert.equal(del.status, 409)
  assert.equal((await del.json()).code, 'plugin_managed')

  const catalog = await (await req('/api/plugins/catalog')).json()
  assert.ok(catalog.personaPacks.some((p: { source: string; id: string }) => p.source === 'acme-tools' && p.id === 'ecommerce'))
  assert.ok(catalog.knowledgePresets.some((k: { source: string; name: string }) => k.source === 'acme-tools' && k.name === '产品文档'))

  const imported = await (await json(`${base}/personas/import`, 'POST', { source: 'acme-tools', packId: 'ecommerce' })).json()
  assert.deepEqual(imported, { imported: { personas: 2, templates: 1 }, skipped: [] })
  const personas = (await (await req(`${base}/personas`)).json()).personas as Array<{ id: string; defaultExecutor?: string }>
  assert.equal(personas.find((p) => p.id === 'acme-tools.engineer')?.defaultExecutor, 'plugin:acme-tools:echo', '插件包的 id 加了前缀')
  assert.ok(personas.some((p) => p.id === 'ops') && personas.some((p) => p.id === 'acme-tools.ops'), '不与内置 ops 撞名')
  const templates = (await (await req(`${base}/templates`)).json()).templates as Array<{
    id: string
    personaIds: string[]
    moderatorPersonaId?: string
  }>
  const imp = templates.find((t) => t.id === 'acme-tools.ecommerce-review')!
  assert.deepEqual(imp.personaIds, ['acme-tools.ops', 'acme-tools.engineer'])
  assert.equal(imp.moderatorPersonaId, 'acme-tools.ops')
  const again = await (await json(`${base}/personas/import`, 'POST', { source: 'acme-tools', packId: 'ecommerce' })).json()
  assert.deepEqual(again.imported, { personas: 0, templates: 0 })
  assert.equal(again.skipped.length, 3)
  assert.equal((await json(`${base}/personas/import`, 'POST', { source: 'acme-tools', packId: 'nope' })).status, 404)

  const preset = await json(`${base}/knowledge/sources/from-preset`, 'POST', { source: 'acme-tools', index: 0 })
  assert.equal(preset.status, 201)
  const src = await preset.json()
  assert.equal(src.kind, 'url')
  assert.equal(src.name, '产品文档')
  await rt.knowledge.idle()
  assert.ok((rt.knowledge.getSource(src.id)?.chunkCount ?? 0) > 0)

  const disabled = await (await json('/api/plugins/acme-tools/disable', 'POST')).json()
  assert.equal(disabled.enabled, false)
  assert.equal(registries.executors.has('plugin:acme-tools:echo'), false)
  assert.equal(
    (await (await req(`${base}/mcp`)).json()).servers.some((s: { id: string }) => s.id === 'plugin:acme-tools:db'),
    false,
    '停用后 MCP 条目撤掉',
  )
  assert.equal((await (await req('/api/plugins/catalog')).json()).personaPacks.length, 1, '停用的插件不出现在预置目录')
  await json('/api/plugins/acme-tools/enable', 'POST')
  assert.ok(registries.executors.has('plugin:acme-tools:echo'))

  const other = await (await json('/api/companies', 'POST', { name: '新公司' })).json()
  assert.ok(
    (await (await req(`/api/companies/${other.id}/mcp`)).json()).servers.some((s: { id: string }) => s.id === 'plugin:acme-tools:db'),
    '新建公司也同步插件 MCP',
  )

  assert.deepEqual(await (await json('/api/plugins/acme-tools', 'DELETE')).json(), { ok: true })
  assert.equal((await json('/api/plugins/acme-tools', 'DELETE')).status, 404)
  assert.equal(registries.executors.has('plugin:acme-tools:echo'), false)
  assert.equal((await (await req(`${base}/mcp`)).json()).servers.length, 0)
  assert.deepEqual(await (await req('/api/plugins')).json(), { plugins: [] })
})

test('官方精选行业包与更新接口：一键安装 bundled:consulting-agency、导入岗位包、创建联动 Webhook 工作流并支持保留禁用态更新', async () => {
  const { req, json, base } = await companyApp()

  const bundled0 = (await (await req('/api/plugins/bundled')).json()).bundled as Array<{ id: string; installed: boolean }>
  assert.equal(bundled0.length, 3)
  assert.equal(
    bundled0.every((b) => !b.installed),
    true,
  )

  const res = await json('/api/plugins/install', 'POST', { dir: 'bundled:consulting-agency' })
  assert.equal(res.status, 201)
  const view = await res.json()
  assert.equal(view.id, 'consulting-agency')
  assert.deepEqual(view.installSource, { kind: 'bundled', id: 'consulting-agency' })

  const bundled1 = (await (await req('/api/plugins/bundled')).json()).bundled as Array<{ id: string; installed: boolean }>
  assert.equal(bundled1.find((b) => b.id === 'consulting-agency')?.installed, true)

  // 导入该行业岗位包（5 岗位 + 2 模板），再从该包预置创建 Webhook 工作流，核对模板 ID 精确衔接
  const imported = await (await json(`${base}/personas/import`, 'POST', { source: 'consulting-agency', packId: 'client-delivery' })).json()
  assert.deepEqual(imported.imported, { personas: 5, templates: 2 })
  const templates = (await (await req(`${base}/templates`)).json()).templates as Array<{ id: string }>
  assert.equal(
    templates.some((t) => t.id === 'consulting-agency.client_discovery'),
    true,
  )

  const wfRes = await json(`${base}/workflows/from-preset`, 'POST', { source: 'consulting-agency', name: '新客户线索 Webhook 评估' })
  assert.equal(wfRes.status, 201)
  const wf = await wfRes.json()
  assert.equal(wf.steps.meeting.templateId, 'consulting-agency.client_discovery')
  assert.equal(wf.trigger.kind, 'webhook')
  assert.ok(wf.trigger.token && wf.trigger.token.length >= 24)

  // 停用后执行 /update 重装更新，保留停用状态
  await json('/api/plugins/consulting-agency/disable', 'POST')
  const updated = await (await json('/api/plugins/consulting-agency/update', 'POST', {})).json()
  assert.equal(updated.enabled, false)
})
