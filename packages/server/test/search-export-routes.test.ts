import assert from 'node:assert/strict'
import { test } from 'node:test'
import { companyApp } from './helpers/company-app.js'

test('search-export 路由：导出房间纪要（完整与不含发言记录）并跨房间检索', async () => {
  const { req, json, base } = await companyApp()

  const missing = await req(`${base}/rooms/nope/export`)
  assert.equal(missing.status, 404)

  const templates = (await (await req(`${base}/templates`)).json()).templates as Array<{ id: string }>
  const room = await (
    await json(`${base}/rooms`, 'POST', {
      title: '冷启动增长策略会',
      topic: '首月种子用户获取渠道',
      templateId: templates[0]!.id,
    })
  ).json()

  await json(`${base}/rooms/${room.id}/engine/interject`, 'POST', {
    text: '优先在独立开发者社区发布深度复盘长文',
  })

  const fullRes = await req(`${base}/rooms/${room.id}/export?transcript=1`)
  assert.equal(fullRes.status, 200)
  const fullBody = await fullRes.json()
  assert.equal(fullBody.filename, '冷启动增长策略会-纪要.md')
  assert.match(fullBody.markdown, /# 冷启动增长策略会 — 会议纪要/)
  assert.match(fullBody.markdown, /优先在独立开发者社区发布深度复盘长文/)

  const briefBody = await (await req(`${base}/rooms/${room.id}/export?transcript=0`)).json()
  assert.doesNotMatch(briefBody.markdown, /## 讨论记录/)

  const searchRes = await req(`${base}/search?q=${encodeURIComponent('独立开发者社区')}`)
  assert.equal(searchRes.status, 200)
  const searchBody = await searchRes.json()
  assert.equal(searchBody.hits.length, 1)
  assert.equal(searchBody.hits[0].kind, 'message')
  assert.equal(searchBody.hits[0].roomId, room.id)
})
