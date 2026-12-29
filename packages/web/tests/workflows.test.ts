import assert from 'node:assert/strict'
import test, { afterEach, beforeEach } from 'node:test'
import type { Workflow, WorkflowRun } from '../src/api/types'
import { useCompanyStore } from '../src/stores/company'
import { useWorkflowsStore } from '../src/stores/workflows'

const originalFetch = globalThis.fetch
const store = () => useWorkflowsStore.getState()
const workflow = (id = 'workflow'): Workflow => ({
  id,
  companyId: 'company-a',
  name: '研发周会',
  description: '',
  enabled: true,
  trigger: { kind: 'manual' },
  steps: {
    meeting: { templateId: 'team', topicTemplate: '{{input}}' },
    extract: { enabled: true },
    enqueue: { mode: 'confirm' },
    review: { mode: 'manual' },
    digest: { enabled: true },
  },
  createdAt: '2026-10-01T00:00:00Z',
  updatedAt: '2026-10-01T00:00:00Z',
})
const run = (id = 'run', patch: Partial<WorkflowRun> = {}): WorkflowRun => ({
  id,
  workflowId: 'workflow',
  workflowName: '研发周会',
  startedAt: '2026-10-01T00:00:00Z',
  status: 'running',
  phase: 'meeting',
  roomId: 'room',
  taskIds: [],
  log: [],
  ...patch,
})
const event = (value: WorkflowRun) => ({ type: 'workflow:run', companyId: 'company-a', run: value })
beforeEach(() => {
  useCompanyStore.setState({ currentId: 'company-a' })
  store().reset()
})
afterEach(() => {
  globalThis.fetch = originalFetch
  store().reset()
})

test('load 请求公司工作流与运行记录，按开始时间倒序', async () => {
  const paths: string[] = []
  globalThis.fetch = async (path) => {
    paths.push(String(path))
    return Response.json(
      String(path).endsWith('/runs')
        ? { runs: [run('old'), run('new', { startedAt: '2026-10-02T00:00:00Z' })] }
        : { workflows: [workflow()] },
    )
  }
  await store().load()
  assert.deepEqual(paths, ['/api/companies/company-a/workflows', '/api/companies/company-a/workflows/runs'])
  assert.deepEqual(store().workflows, [workflow()])
  assert.deepEqual(
    store().runs.map((item) => item.id),
    ['new', 'old'],
  )
  assert.equal(store().loading, false)
  assert.equal(store().error, '')
})

test('applyEvents 插入、替换和排序，不重复运行记录', () => {
  store().applyEvents([event(run('old')), event(run('new', { startedAt: '2026-10-02T00:00:00Z' }))])
  store().applyEvents([event(run('old', { status: 'waiting_approval', phase: 'enqueue', log: ['等待派发'] }))])
  assert.deepEqual(
    store().runs.map((item) => item.id),
    ['new', 'old'],
  )
  assert.equal(store().runs[1].status, 'waiting_approval')
  assert.deepEqual(store().runs[1].log, ['等待派发'])
})

test('applyEvents 忽略无关、无公司与其他公司的事件', () => {
  store().applyEvents([
    { ...event(run()), companyId: 'company-b' },
    { type: 'workflow:run', run: run() },
    { ...event(run()), type: 'task:updated' },
    { type: 'workflow:run', companyId: 'company-a' },
  ])
  assert.deepEqual(store().runs, [])
})

test('run 编码路径、提交输入并在 202 后插入', async () => {
  globalThis.fetch = async (path, init) => {
    assert.equal(path, '/api/companies/company-a/workflows/a%2Fb/run')
    assert.equal(init?.method, 'POST')
    assert.deepEqual(JSON.parse(String(init?.body)), { input: '议题' })
    return Response.json(run(), { status: 202 })
  }
  assert.deepEqual(await store().run('a/b', '议题'), run())
  assert.deepEqual(store().runs, [run()])
})

test('run 可省略输入，409 保持原记录', async () => {
  store().applyEvents([event(run())])
  globalThis.fetch = async (_path, init) => {
    assert.deepEqual(JSON.parse(String(init?.body)), {})
    return Response.json({ code: 'conflict', message: '已有未结束运行' }, { status: 409 })
  }
  await assert.rejects(store().run('workflow'))
  assert.deepEqual(store().runs, [run()])
})

test('continueRun 替换运行，cancelRun 更新为已取消', async () => {
  store().applyEvents([event(run('a/b', { status: 'waiting_approval' }))])
  globalThis.fetch = async (path, init) => {
    assert.equal(init?.method, 'POST')
    assert.equal(init?.body, undefined)
    const cancel = String(path).endsWith('/cancel')
    assert.equal(path, `/api/companies/company-a/workflows/runs/a%2Fb/${cancel ? 'cancel' : 'continue'}`)
    return Response.json(run('a/b', { status: cancel ? 'cancelled' : 'running', phase: 'tasks' }))
  }
  await store().continueRun('a/b')
  assert.equal(store().runs.length, 1)
  assert.equal(store().runs[0].phase, 'tasks')
  assert.equal(store().runs[0].status, 'running')
  await store().cancelRun('a/b')
  assert.equal(store().runs[0].status, 'cancelled')
})

test('create、createFromPreset、update 提交契约并合并响应', async () => {
  const { id: _id, companyId: _companyId, createdAt: _createdAt, updatedAt: _updatedAt, ...input } = workflow()
  const requests: unknown[] = []
  globalThis.fetch = async (path, init) => {
    requests.push([path, init?.method, JSON.parse(String(init?.body))])
    return Response.json(workflow(), { status: 201 })
  }
  await store().create(input)
  await store().createFromPreset('builtin', '研发周会')
  await store().update('a/b', { steps: input.steps, enabled: false })
  assert.deepEqual(requests, [
    ['/api/companies/company-a/workflows', 'POST', input],
    ['/api/companies/company-a/workflows/from-preset', 'POST', { source: 'builtin', name: '研发周会' }],
    ['/api/companies/company-a/workflows/a%2Fb', 'PUT', { steps: input.steps, enabled: false }],
  ])
  assert.deepEqual(store().workflows, [workflow()])
})

test('remove 成功移除工作流，保留运行历史', async () => {
  useWorkflowsStore.setState({ workflows: [workflow('a/b')], runs: [run()] })
  globalThis.fetch = async (path, init) => {
    assert.equal(path, '/api/companies/company-a/workflows/a%2Fb')
    assert.equal(init?.method, 'DELETE')
    return Response.json({ ok: true })
  }
  await store().remove('a/b')
  assert.deepEqual(store().workflows, [])
  assert.deepEqual(store().runs, [run()])
})

test('remove 失败保留工作流', async () => {
  useWorkflowsStore.setState({ workflows: [workflow()] })
  globalThis.fetch = async () => Response.json({ code: 'conflict' }, { status: 409 })
  await assert.rejects(store().remove('workflow'))
  assert.equal(store().workflows.length, 1)
})

test('轮询期间的事件和删除不被旧响应覆盖', async () => {
  const responses: ((response: Response) => void)[] = []
  globalThis.fetch = async (_path, init) =>
    init?.method === 'DELETE' ? Response.json({ ok: true }) : new Promise((resolve) => responses.push(resolve))
  const pending = store().load()
  store().applyEvents([event(run('run', { phase: 'review', status: 'waiting_approval' }))])
  await store().remove('workflow')
  responses[0](Response.json({ workflows: [workflow()] }))
  responses[1](Response.json({ runs: [run()] }))
  await pending
  assert.deepEqual(store().workflows, [])
  assert.equal(store().runs[0].phase, 'review')
})

test('运行 HTTP 响应不会覆盖请求期间更新的 WS 记录', async () => {
  let respond!: (response: Response) => void
  globalThis.fetch = () =>
    new Promise((resolve) => {
      respond = resolve
    })
  const pending = store().run('workflow')
  const newer = run('run', { phase: 'enqueue', status: 'waiting_approval' })
  store().applyEvents([event(newer)])
  respond(Response.json(run(), { status: 202 }))
  await pending
  assert.deepEqual(store().runs, [newer])
})

test('切公司 reset 清空状态，并阻止旧加载、更新、运行回填', async () => {
  const responses: ((response: Response) => void)[] = []
  globalThis.fetch = () => new Promise((resolve) => responses.push(resolve))
  useWorkflowsStore.setState({ workflows: [workflow()], runs: [run()], error: '旧错误' })
  const pending = [store().load(), store().update('workflow', { enabled: false }), store().run('workflow')]
  useCompanyStore.getState().select('company-b')
  responses[0](Response.json({ workflows: [workflow()] }))
  responses[1](Response.json({ runs: [run()] }))
  responses[2](Response.json(workflow()))
  responses[3](Response.json(run(), { status: 202 }))
  await Promise.all(pending)
  assert.deepEqual(store().workflows, [])
  assert.deepEqual(store().runs, [])
  assert.equal(store().error, '')
  assert.equal(store().loading, false)
})

test('load 失败显示错误并允许重试', async () => {
  globalThis.fetch = async () => Response.json({ message: '加载失败' }, { status: 500 })
  await store().load()
  assert.equal(store().error, '加载失败')
  assert.equal(store().loading, false)
  globalThis.fetch = async (path) => Response.json(String(path).endsWith('/runs') ? { runs: [] } : { workflows: [] })
  await store().load()
  assert.equal(store().error, '')
})

test('rotateWebhookToken 调用轮换接口并替换对应工作流', async () => {
  const initial: Workflow = { ...workflow('wf-hook'), trigger: { kind: 'webhook', token: 'old-token-12345678', filter: 'any' } }
  const rotated: Workflow = { ...initial, trigger: { kind: 'webhook', token: 'new-token-87654321', filter: 'any' } }
  useWorkflowsStore.setState({ workflows: [initial] })
  globalThis.fetch = async (path, init) => {
    assert.equal(path, '/api/companies/company-a/workflows/wf-hook/rotate-token')
    assert.equal(init?.method, 'POST')
    return Response.json(rotated)
  }
  const res = await store().rotateWebhookToken('wf-hook')
  assert.deepEqual(res, rotated)
  assert.deepEqual(store().workflows, [rotated])
})
