import assert from 'node:assert/strict'
import { test } from 'node:test'
import { companyApp } from './helpers/company-app.js'

test('usage 路由：返回空公司零值、聚合发言与任务 Token，并校验非法 days 参数', async () => {
  const { req, json, base, rt } = await companyApp()

  const empty = await (await req(`${base}/usage`)).json()
  assert.equal(empty.totals.totalTokens, 0)
  assert.deepEqual(empty.byModel, [])

  const badDays = await req(`${base}/usage?days=abc`)
  assert.equal(badDays.status, 400)
  assert.equal((await badDays.json()).code, 'invalid_days')

  const templates = (await (await req(`${base}/templates`)).json()).templates as Array<{ id: string }>
  const room = await (
    await json(`${base}/rooms`, 'POST', {
      title: '成本复盘会',
      topic: '优化模型路由策略',
      templateId: templates[0]!.id,
    })
  ).json()

  await rt.data.appendMessage(room.id, {
    roomId: room.id,
    senderType: 'persona',
    senderName: '老周',
    content: '日常讨论用快模型即可',
    model: 'deepseek-chat',
    usage: { prompt: 300, completion: 120 },
  })

  const report = await (await req(`${base}/usage?days=30`)).json()
  assert.equal(report.windowDays, 30)
  assert.equal(report.totals.totalTokens, 420)
  assert.equal(report.byModel[0].model, 'deepseek-chat')
  assert.equal(report.byRoom[0].roomId, room.id)
})
