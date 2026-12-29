import assert from 'node:assert/strict'
import test, { afterEach, beforeEach } from 'node:test'
import type { McpServer } from '../src/api/types'
import { useCompanyStore } from '../src/stores/company'
import { useMcpStore } from '../src/stores/mcp'

const originalFetch = globalThis.fetch
const store = () => useMcpStore.getState()
const server: McpServer = {
  id: 'tool/a',
  name: '工具',
  transport: 'stdio',
  command: 'node',
  args: ['tool.js'],
  headers: {},
  env: { KEY: '$secret:API_KEY' },
  enabled: true,
  allowInDiscussion: false,
  createdAt: '2026-09-30T00:00:00Z',
  updatedAt: '2026-09-30T00:00:00Z',
}
beforeEach(() => {
  useCompanyStore.setState({ currentId: 'company-a' })
  store().reset()
})
afterEach(() => {
  globalThis.fetch = originalFetch
  store().reset()
})

test('load 读取公司工具列表', async () => {
  globalThis.fetch = async (path) => {
    assert.equal(path, '/api/companies/company-a/mcp')
    return Response.json({ servers: [server] })
  }
  await store().load()
  assert.deepEqual(store().servers, [server])
  assert.equal(store().loading, false)
})

test('create 使用 POST 创建后插入列表', async () => {
  const input = { name: server.name, command: server.command, args: server.args, env: server.env }
  globalThis.fetch = async (path, init) => {
    assert.equal(path, '/api/companies/company-a/mcp')
    assert.equal(init?.method, 'POST')
    assert.deepEqual(JSON.parse(String(init?.body)), input)
    return Response.json(server, { status: 201 })
  }
  assert.deepEqual(await store().create(input), server)
  assert.deepEqual(store().servers, [server])
})

test('update 使用 PUT 替换对应工具', async () => {
  const updated = { ...server, enabled: false }
  useMcpStore.setState({ servers: [server] })
  globalThis.fetch = async (path, init) => {
    assert.equal(path, '/api/companies/company-a/mcp/tool%2Fa')
    assert.equal(init?.method, 'PUT')
    assert.deepEqual(JSON.parse(String(init?.body)), { enabled: false })
    return Response.json(updated)
  }
  assert.deepEqual(await store().update(server.id, { enabled: false }), updated)
  assert.deepEqual(store().servers, [updated])
})

test('remove 使用 DELETE 后移除列表项', async () => {
  useMcpStore.setState({ servers: [server] })
  globalThis.fetch = async (path, init) => {
    assert.equal(path, '/api/companies/company-a/mcp/tool%2Fa')
    assert.equal(init?.method, 'DELETE')
    return Response.json({ ok: true })
  }
  await store().remove(server.id)
  assert.deepEqual(store().servers, [])
})

test('插件删除被拒绝时保留条目', async () => {
  const plugin: McpServer = { ...server, source: { kind: 'plugin', pluginId: 'plugin-a' } }
  useMcpStore.setState({ servers: [plugin] })
  globalThis.fetch = async () => Response.json({ code: 'plugin_managed' }, { status: 409 })
  await assert.rejects(store().remove(server.id))
  assert.deepEqual(store().servers, [plugin])
})

test('reset 阻止切公司前的加载和更新回填', async () => {
  const responses: ((response: Response) => void)[] = []
  globalThis.fetch = () => new Promise((resolve) => responses.push(resolve))
  const loading = store().load()
  const updating = store().update(server.id, { enabled: false })
  useCompanyStore.getState().select('company-b')
  responses[0](Response.json({ servers: [server] }))
  responses[1](Response.json(server))
  await Promise.all([loading, updating])
  assert.deepEqual(store().servers, [])
  assert.equal(store().loading, false)
  assert.equal(store().error, '')
})

test('加载期间修改和删除不被旧列表覆盖', async () => {
  const updated = { ...server, enabled: false }
  let respond!: (response: Response) => void
  globalThis.fetch = async (_path, init) =>
    init?.method === 'PUT'
      ? Response.json(updated)
      : init?.method === 'DELETE'
        ? Response.json({ ok: true })
        : new Promise((resolve) => {
            respond = resolve
          })
  const pending = store().load()
  await store().update(server.id, { enabled: false })
  await store().remove('deleted')
  respond(Response.json({ servers: [server, { ...server, id: 'deleted' }] }))
  await pending
  assert.deepEqual(store().servers, [updated])
})

test('load 失败结束加载并显示错误', async () => {
  globalThis.fetch = async () => Response.json({ message: '加载失败' }, { status: 500 })
  await store().load()
  assert.equal(store().error, '加载失败')
  assert.equal(store().loading, false)
})
