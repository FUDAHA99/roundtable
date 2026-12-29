import assert from 'node:assert/strict'
import test, { afterEach, beforeEach } from 'node:test'
import { useCompanyStore } from '../src/stores/company'
import { useSecretsStore } from '../src/stores/secrets'

const originalFetch = globalThis.fetch
const store = () => useSecretsStore.getState()
const secret = { name: 'API_KEY', updatedAt: '2026-09-30T00:00:00Z' }
beforeEach(() => {
  useCompanyStore.setState({ currentId: 'company-a' })
  store().reset()
})
afterEach(() => {
  globalThis.fetch = originalFetch
  store().reset()
})

test('load 读取公司密钥元数据', async () => {
  globalThis.fetch = async (path) => {
    assert.equal(path, '/api/companies/company-a/secrets')
    return Response.json({ secrets: [secret] })
  }
  await store().load()
  assert.deepEqual(store().secrets, [secret])
  assert.equal(store().loading, false)
  assert.equal(store().error, '')
})

test('set 使用 PUT 和 value 请求体，新增或替换元数据', async () => {
  globalThis.fetch = async (path, init) => {
    assert.equal(path, '/api/companies/company-a/secrets/API_KEY')
    assert.equal(init?.method, 'PUT')
    assert.deepEqual(JSON.parse(String(init?.body)), { value: 'private-value' })
    return Response.json(secret)
  }
  assert.deepEqual(await store().set('API_KEY', 'private-value'), secret)
  await store().set('API_KEY', 'private-value')
  assert.deepEqual(store().secrets, [secret])
})

test('remove 成功后移除密钥', async () => {
  useSecretsStore.setState({ secrets: [secret] })
  globalThis.fetch = async (path, init) => {
    assert.equal(path, '/api/companies/company-a/secrets/API_KEY')
    assert.equal(init?.method, 'DELETE')
    return Response.json({ ok: true })
  }
  await store().remove(secret.name)
  assert.deepEqual(store().secrets, [])
})

test('reset 清空状态，切公司阻止旧加载和写入回填', async () => {
  useSecretsStore.setState({ secrets: [secret], error: '旧错误' })
  const responses: ((response: Response) => void)[] = []
  globalThis.fetch = () => new Promise((resolve) => responses.push(resolve))
  const loading = store().load()
  const saving = store().set('API_KEY', 'private-value')
  useCompanyStore.getState().select('company-b')
  responses[0](Response.json({ secrets: [secret] }))
  responses[1](Response.json(secret))
  await Promise.all([loading, saving])
  assert.deepEqual(store().secrets, [])
  assert.equal(store().loading, false)
  assert.equal(store().error, '')
})

test('加载期间保存和删除不被旧列表覆盖', async () => {
  let respond!: (response: Response) => void
  globalThis.fetch = async (_path, init) =>
    init?.method === 'PUT'
      ? Response.json(secret)
      : init?.method === 'DELETE'
        ? Response.json({ ok: true })
        : new Promise((resolve) => {
            respond = resolve
          })
  const pending = store().load()
  await store().set(secret.name, 'value')
  await store().remove('OLD_KEY')
  respond(Response.json({ secrets: [{ ...secret, name: 'OLD_KEY' }] }))
  await pending
  assert.deepEqual(store().secrets, [secret])
})

test('load 和 remove 失败保留数据并报告错误', async () => {
  useSecretsStore.setState({ secrets: [secret] })
  globalThis.fetch = async () => Response.json({ message: '加载失败' }, { status: 500 })
  await store().load()
  assert.equal(store().error, '加载失败')
  assert.equal(store().loading, false)
  await assert.rejects(store().remove(secret.name))
  assert.deepEqual(store().secrets, [secret])
})
