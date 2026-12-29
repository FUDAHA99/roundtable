import { test } from 'node:test'
import assert from 'node:assert/strict'
import { companyApp } from './helpers/company-app.js'

test('记忆接口：岗位备忘读写清空；公司设置读改；房间前情提要列表', async () => {
  const { req, json, base, rt } = await companyApp()
  const personas = (await (await req(`${base}/personas`)).json()).personas as Array<{ id: string }>
  const pid = personas[0].id

  assert.deepEqual(await (await req(`${base}/personas/${pid}/memory`)).json(), { text: '' })
  const text = '- [2026-09-30 · 支付会] 回调必须幂等\n'
  assert.deepEqual(await (await json(`${base}/personas/${pid}/memory`, 'PUT', { text })).json(), { text })
  assert.deepEqual(await rt.memory.notesFor(pid, '回调'), ['回调必须幂等（2026-09-30，支付会）'])
  assert.deepEqual(await (await json(`${base}/personas/${pid}/memory`, 'DELETE')).json(), { ok: true })
  assert.deepEqual(await (await req(`${base}/personas/${pid}/memory`)).json(), { text: '' })
  assert.equal((await req(`${base}/personas/nope/memory`)).status, 404)

  const defaultBudget = { dailyTokenLimit: 0, warnThresholdPercent: 80, allowManualOverride: true }
  assert.deepEqual(await (await req(`${base}/settings`)).json(), { memory: { personaNotes: true }, budget: defaultBudget })
  assert.deepEqual(await (await json(`${base}/settings`, 'PUT', { memory: { personaNotes: false } })).json(), {
    memory: { personaNotes: false },
    budget: defaultBudget,
  })
  assert.deepEqual(await (await req(`${base}/settings`)).json(), { memory: { personaNotes: false }, budget: defaultBudget })
  assert.equal((await json(`${base}/settings`, 'PUT', { memory: { personaNotes: 'yes' } })).status, 400)

  const room = await (await json(`${base}/rooms`, 'POST', { title: '会', personaIds: [] })).json()
  assert.deepEqual(await (await req(`${base}/rooms/${room.id}/summaries`)).json(), { summaries: [] })
  await rt.data.saveSummary({ roomId: room.id, turnId: 't1', upToSeq: 3, text: '## 已定\n- x', updatedAt: '2026-09-30T00:00:00.000Z' })
  const list = await (await req(`${base}/rooms/${room.id}/summaries`)).json()
  assert.equal(list.summaries.length, 1)
  assert.equal(list.summaries[0].upToSeq, 3)
  assert.equal((await req(`${base}/rooms/nope/summaries`)).status, 404)
})
