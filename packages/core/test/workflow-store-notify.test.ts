import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { notificationBody, sendNotification } from '../src/workflow/notify.js'
import { WORKFLOW_PRESETS } from '../src/workflow/presets.js'
import { WorkflowError, WorkflowStore } from '../src/workflow/store.js'

test('WorkflowStore：从预置创建、部分更新不丢步骤、删除、运行记录读写', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rt-wf-'))
  let n = 0
  const store = new WorkflowStore(dir, 'c1', { newId: () => `w${++n}`, now: () => new Date('2026-09-30T00:00:00Z') })
  assert.deepEqual(await store.list(), [])
  const wf = await store.create(WORKFLOW_PRESETS[0])
  assert.equal(wf.id, 'w1')
  assert.equal(wf.companyId, 'c1')
  assert.equal(wf.steps.enqueue.mode, 'auto')
  assert.equal(wf.steps.review.mode, 'manual')
  assert.equal(wf.steps.digest.enabled, true)

  const upd = await store.update(wf.id, { name: '改名', enabled: false })
  assert.equal(upd.name, '改名')
  assert.equal(upd.enabled, false)
  assert.deepEqual(upd.steps, wf.steps, '没传 steps 时原样保留')
  await assert.rejects(
    store.update(wf.id, { trigger: { kind: 'schedule', cron: '', timezone: 'x' } }),
    (e: WorkflowError) => e.code === 'invalid_input',
  )
  await assert.rejects(store.update('nope', { name: 'x' }), (e: WorkflowError) => e.code === 'not_found')
  await assert.rejects(store.create({ name: '缺步骤' }), (e: WorkflowError) => e.code === 'invalid_input')

  const run = await store.saveRun({
    id: 'r1',
    workflowId: wf.id,
    workflowName: wf.name,
    startedAt: '2026-09-30T00:00:00Z',
    status: 'running',
    phase: 'meeting',
    roomId: 'room',
    taskIds: [],
    log: [],
  })
  assert.equal(run.phase, 'meeting')
  await store.saveRun({ ...run, id: 'r2', startedAt: '2026-09-30T01:00:00Z', status: 'done' })
  assert.deepEqual(
    (await store.listRuns()).map((r) => r.id),
    ['r2', 'r1'],
    '新的在前',
  )
  assert.deepEqual((await store.listRuns('other')).length, 0)
  assert.equal((await store.getRun('r1'))?.status, 'running')
  await assert.rejects(store.mustGetRun('nope'), (e: WorkflowError) => e.code === 'run_not_found')

  await store.remove(wf.id)
  assert.deepEqual(await store.list(), [])
})

test('通知：三种消息体；$secret 解引用；缺密钥、HTTP 错误、超时都返回 ok=false', async () => {
  assert.deepEqual(notificationBody('feishu', 'hi'), { msg_type: 'text', content: { text: 'hi' } })
  assert.deepEqual(notificationBody('wecom', 'hi'), { msgtype: 'text', text: { content: 'hi' } })
  assert.deepEqual(notificationBody('webhook', 'hi'), { text: 'hi', source: 'roundtable' })
  const calls: Array<{ url: string; body: string }> = []
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), body: String(init?.body) })
    if (String(url).includes('bad')) return new Response('x', { status: 500 })
    if (String(url).includes('slow'))
      return new Promise<Response>((_, reject) =>
        init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('a'), { name: 'AbortError' }))),
      )
    return new Response('{}', { status: 200 })
  }) as unknown as typeof fetch
  const resolveSecret = async (name: string) => (name === 'HOOK' ? 'https://hook.test/ok' : undefined)
  const base = { id: 'n', name: '群', source: { kind: 'builtin' as const } }
  const ok = await sendNotification({ ...base, type: 'feishu', url: '$secret:HOOK' }, '你好', { fetchImpl, resolveSecret })
  assert.deepEqual(ok, { ok: true, status: 200 })
  assert.equal(calls[0].url, 'https://hook.test/ok')
  assert.match(calls[0].body, /"msg_type":"text"/)
  assert.deepEqual(await sendNotification({ ...base, type: 'webhook', url: '$secret:NOPE' }, 'x', { fetchImpl, resolveSecret }), {
    ok: false,
    error: '缺少密钥：NOPE',
  })
  assert.deepEqual(await sendNotification({ ...base, type: 'webhook', url: 'https://hook.test/bad' }, 'x', { fetchImpl, resolveSecret }), {
    ok: false,
    status: 500,
    error: 'HTTP 500',
  })
  assert.deepEqual(
    await sendNotification({ ...base, type: 'webhook', url: 'https://hook.test/slow' }, 'x', { fetchImpl, resolveSecret, timeoutMs: 20 }),
    { ok: false, error: '发送超时' },
  )
  assert.equal((await sendNotification({ ...base }, 'x', { fetchImpl, resolveSecret })).ok, false)
})
