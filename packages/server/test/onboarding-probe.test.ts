import assert from 'node:assert/strict'
import { test } from 'node:test'
import { companyApp } from './helpers/company-app.js'

test('冷启动体验：POST /api/llm/test 探测对话连通性与耗时，POST /rooms/seed-demo 一键生成完整示例房间', async () => {
  const { req, json, base, rt } = await companyApp({
    fetchImpl: async (input) => {
      const url = String(input)
      if (url.endsWith('/chat/completions')) {
        return new Response(
          JSON.stringify({
            id: 'chatcmpl-test',
            object: 'chat.completion',
            created: 1700000000,
            model: 'deepseek-chat',
            choices: [{ index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      return new Response('not found', { status: 404 })
    },
  })

  // 1. 缺少地址或模型时给出中文提示
  const missing = await json('/api/llm/test', 'POST', { baseUrl: '', model: '' })
  assert.equal(missing.status, 400)
  assert.equal((await missing.json()).code, 'llm_base_url_required')

  // 2. 连通性探测成功返回 ok、model 与 latencyMs
  const probe = await json('/api/llm/test', 'POST', {
    baseUrl: 'https://api.deepseek.com/v1',
    apiKey: 'sk-test',
    model: 'deepseek-chat',
  })
  assert.equal(probe.status, 200)
  const probeBody = await probe.json()
  assert.equal(probeBody.ok, true)
  assert.equal(probeBody.model, 'deepseek-chat')
  assert.ok(probeBody.latencyMs >= 1)

  // 3. 一键生成示例圆桌房间（含消息记录与提取决议行动项）
  const demoRes = await json(`${base}/rooms/seed-demo`, 'POST', {})
  assert.equal(demoRes.status, 201)
  const demoRoom = await demoRes.json()
  assert.match(demoRoom.title, /示例/)
  assert.equal(demoRoom.status, 'ended')

  const msgsRes = await req(`${base}/rooms/${demoRoom.id}/messages`)
  assert.equal(msgsRes.status, 200)
  const { messages } = await msgsRes.json()
  assert.ok(messages.length >= 3)
  assert.ok(messages.some((m: { kind?: string }) => m.kind === 'convergence'))

  const sessionsRes = await req(`${base}/rooms/${demoRoom.id}/sessions`)
  assert.equal(sessionsRes.status, 200)
  const { sessions } = await sessionsRes.json()
  assert.equal(sessions.length, 1)
  assert.equal(sessions[0].action_items.length, 1)

  await rt.shutdown()
})
