import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { McpStore } from '../src/executor/mcp.js'
import { applyPlugins, BUILTIN_PERSONA_PACK, builtinCatalog, clearPlugin, pluginMcpServers, summarizePlugin } from '../src/plugins/index.js'
import { PluginStore } from '../src/plugins/store.js'
import { adaptersOf, createRegistries, registerBuiltinExecutors } from '../src/registry/index.js'

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'plugins', 'acme-tools')

test('applyPlugins：启用的插件把执行者与通知器登记进注册表（带插件来源与限定 id）；停用即撤掉；内置不受影响', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rt-plugins-'))
  const store = new PluginStore(root, { warn: () => {} })
  const installed = await store.installFromDir(FIXTURE)
  const regs = createRegistries()
  registerBuiltinExecutors(regs.executors)

  applyPlugins([installed], regs)
  const ex = regs.executors.get('plugin:acme-tools:echo')
  assert.ok(ex)
  assert.equal(ex.name, '提示词回显')
  assert.equal(ex.command, 'node')
  assert.equal(ex.timeoutMinutes, 30)
  assert.deepEqual(ex.source, { kind: 'plugin', pluginId: 'acme-tools' })
  assert.equal(ex.adapter.id, 'plugin:acme-tools:echo')
  assert.ok('plugin:acme-tools:echo' in adaptersOf(regs.executors))
  const n = regs.notifiers.get('plugin:acme-tools:feishu-ops')
  assert.equal(n?.type, 'webhook')
  assert.equal(n?.url, '$secret:FEISHU_WEBHOOK')
  assert.equal(regs.executors.size, 9)

  applyPlugins([{ ...installed, enabled: false }], regs)
  assert.equal(regs.executors.get('plugin:acme-tools:echo'), undefined)
  assert.equal(regs.notifiers.size, 0)
  assert.equal(regs.executors.size, 8, '内置八家还在')

  applyPlugins([installed], regs)
  clearPlugin(regs, 'acme-tools')
  assert.equal(regs.executors.size, 8)

  const summary = summarizePlugin(installed)
  assert.equal(summary.id, 'acme-tools')
  assert.deepEqual(summary.provides.executors, [{ id: 'plugin:acme-tools:echo', name: '提示词回显', command: 'node' }])
  assert.deepEqual(summary.provides.personaPacks, [{ id: 'ecommerce', name: '电商团队', personas: 2, templates: 1 }])
  assert.deepEqual(summary.provides.workflowPresets, ['电商运营周会'])
  assert.deepEqual(pluginMcpServers(installed.manifest), [
    { id: 'plugin:acme-tools:db', name: '公司数据库', command: 'npx', args: ['-y', '@acme/db-mcp'], env: { DB_URL: '$secret:DB_URL' } },
  ])
})

test('McpStore.syncPluginServers：加新的、删多的、保留用户的启停；prune 撤掉已卸载插件的条目', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rt-mcp-sync-'))
  const store = new McpStore(dir, { newId: () => 'user1' })
  await store.create({ name: '自己加的', command: 'x' })
  const servers = [{ id: 'plugin:acme:db', name: '库', command: 'npx', args: ['db'], env: { DB_URL: '$secret:DB_URL' } }]
  let list = await store.syncPluginServers('acme', servers)
  assert.equal(list.length, 2)
  const db = list.find((s) => s.id === 'plugin:acme:db')!
  assert.deepEqual(db.source, { kind: 'plugin', pluginId: 'acme' })
  assert.equal(db.enabled, true)

  await store.update(db.id, { enabled: false })
  list = await store.syncPluginServers('acme', [...servers, { id: 'plugin:acme:fs', name: '文件', command: 'npx', args: ['fs'], env: {} }])
  assert.equal(list.length, 3)
  assert.equal(list.find((s) => s.id === 'plugin:acme:db')!.enabled, false, '用户的停用保留')

  list = await store.syncPluginServers('acme', [])
  assert.deepEqual(
    list.map((s) => s.id),
    ['user1'],
  )

  await store.syncPluginServers(
    'gone',
    servers.map((s) => ({ ...s, id: 'plugin:gone:db' })),
  )
  await store.prunePluginServers(['acme'])
  assert.deepEqual(
    (await store.list()).map((s) => s.id),
    ['user1'],
  )
})

test('内置预置与插件同一形状：14 岗位 5 模板一个岗位包，3 个工作流预置', () => {
  assert.equal(BUILTIN_PERSONA_PACK.personas.length, 14)
  assert.equal(BUILTIN_PERSONA_PACK.templates.length, 5)
  assert.ok(BUILTIN_PERSONA_PACK.templates.every((t) => t.personaIds.every((id) => BUILTIN_PERSONA_PACK.personas.some((p) => p.id === id))))
  const cat = builtinCatalog()
  assert.equal(cat.personaPacks.length, 1)
  assert.equal(cat.workflowPresets.length, 3)
  assert.deepEqual(cat.knowledgePresets, [])
})
