import assert from 'node:assert/strict'
import test, { afterEach, beforeEach } from 'node:test'
import { useCompanyStore } from '../src/stores/company'
import { useCompanySettingsStore } from '../src/stores/companySettings'

const originalFetch = globalThis.fetch
const store = () => useCompanySettingsStore.getState()
beforeEach(() => {
  useCompanyStore.setState({ currentId: 'company-a' })
  store().reset()
})
afterEach(() => {
  globalThis.fetch = originalFetch
  store().reset()
})

test('load 请求公司设置并维护 loading', async () => {
  globalThis.fetch = async (path) => {
    assert.equal(String(path), '/api/companies/company-a/settings')
    assert.equal(store().loading, true)
    return Response.json({ memory: { personaNotes: true } })
  }
  await store().load()
  assert.deepEqual(store().settings, { memory: { personaNotes: true } })
  assert.equal(store().loading, false)
})

test('update 仅发送补丁并采用服务端合并结果，空补丁保留原设置', async () => {
  let settings = { memory: { personaNotes: true } }
  const bodies: unknown[] = []
  globalThis.fetch = async (path, init) => {
    assert.equal(String(path), '/api/companies/company-a/settings')
    assert.equal(init?.method, 'PUT')
    const patch = JSON.parse(String(init?.body))
    bodies.push(patch)
    settings = { memory: { ...settings.memory, ...patch.memory } }
    return Response.json(settings)
  }
  await store().update({ memory: { personaNotes: false } })
  await store().update({ memory: {} })
  await store().update({})
  assert.deepEqual(bodies, [{ memory: { personaNotes: false } }, { memory: {} }, {}])
  assert.deepEqual(store().settings, { memory: { personaNotes: false } })
  assert.equal(store().loading, false)
})

test('切公司 reset 清空设置并忽略旧公司加载及更新响应', async () => {
  for (const operation of [() => store().load(), () => store().update({ memory: { personaNotes: true } })]) {
    let resolve!: (response: Response) => void
    globalThis.fetch = () =>
      new Promise((done) => {
        resolve = done
      })
    const pending = operation()
    useCompanyStore.getState().select('company-b')
    assert.equal(store().settings, null)
    assert.equal(store().loading, false)
    resolve(Response.json({ memory: { personaNotes: true } }))
    await pending
    assert.equal(store().settings, null)
  }
})

test('加载失败释放 loading，更新失败保留已保存设置', async () => {
  useCompanySettingsStore.setState({
    settings: {
      memory: { personaNotes: true },
      budget: { dailyTokenLimit: 0, warnThresholdPercent: 80, allowManualOverride: true },
    },
  })
  globalThis.fetch = async () => Response.json({ message: '保存失败' }, { status: 500 })
  await assert.rejects(store().load())
  await assert.rejects(store().update({ memory: { personaNotes: false } }))
  assert.equal(store().loading, false)
  assert.equal(store().settings?.memory.personaNotes, true)
})

test('先发出的 load 不能覆盖后完成的 update', async () => {
  let resolve!: (response: Response) => void
  globalThis.fetch = (_path, init) =>
    init?.method === 'PUT'
      ? Promise.resolve(Response.json({ memory: { personaNotes: false } }))
      : new Promise((done) => {
          resolve = done
        })
  const pending = store().load()
  await store().update({ memory: { personaNotes: false } })
  resolve(Response.json({ memory: { personaNotes: true } }))
  await pending
  assert.equal(store().settings?.memory.personaNotes, false)
})
