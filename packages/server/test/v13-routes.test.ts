import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { LlmClient } from '@roundtable/core/llm'
import { companyApp } from './helpers/company-app.js'

test('v1.3 服务端路由：远程 HTTP MCP 创建与工具探测、讨论室分叉、每日 Token 预算护栏熔断与强制放行、Embedding 探测及 Telegram 连接', async () => {
  const fakeLlm: LlmClient = {
    async chatJson(schema) {
      return schema.parse({})
    },
    async chatText() {
      return 'ok'
    },
    async chatStream() {
      return { text: '本轮推演结论已收敛。', model: 'fake-model', usage: { prompt: 100, completion: 50 } }
    },
    async ping() {},
  }

  const fakeFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    if (url.endsWith('/embeddings')) {
      return new Response(
        JSON.stringify({
          data: [{ index: 0, embedding: [0.12, -0.34, 0.56, 0.78] }],
          model: 'text-embedding-3-small',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }
    if (url === 'https://mcp.remote.test/mcp') {
      const rpc = JSON.parse(String(init?.body ?? '{}')) as { id?: number; method: string }
      if (rpc.method === 'initialize') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { capabilities: {} } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (rpc.method === 'tools/list') {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              tools: [
                { name: 'list_projects', description: '只读列出项目' },
                { name: 'delete_project', description: '删除项目' },
              ],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      return new Response('', { status: 202 })
    }
    return new Response('not found', { status: 404 })
  }

  const { json, base } = await companyApp({ llm: fakeLlm, fetchImpl: fakeFetch })

  // 1. 远程 HTTP MCP 创建、白名单持久化与现场 probe 工具探测
  await json(`${base}/secrets/REMOTE_MCP_TOKEN`, 'PUT', { value: 'sec_live_123456' })
  const createMcpRes = await json(`${base}/mcp`, 'POST', {
    name: 'Linear Remote',
    transport: 'http',
    url: 'https://mcp.remote.test/mcp',
    headers: { Authorization: 'Bearer $secret:REMOTE_MCP_TOKEN' },
    allowInDiscussion: true,
    allowedDiscussionTools: ['list_projects'],
  })
  assert.equal(createMcpRes.status, 201)
  const createdMcp = (await createMcpRes.json()) as { id: string; transport: string; allowedDiscussionTools?: string[] }
  assert.equal(createdMcp.transport, 'http')
  assert.deepEqual(createdMcp.allowedDiscussionTools, ['list_projects'])

  const probeRes = await json(`${base}/mcp/probe`, 'POST', { id: createdMcp.id })
  assert.equal(probeRes.status, 200)
  const probeBody = (await probeRes.json()) as { ok: boolean; tools: Array<{ name: string }> }
  assert.equal(probeBody.ok, true)
  assert.deepEqual(
    probeBody.tools.map((t) => t.name),
    ['list_projects', 'delete_project'],
  )

  // 2. 创建演示房并测试 POST /rooms/:id/fork 分叉推演
  const demoRes = await json(`${base}/rooms/seed-demo`, 'POST')
  assert.equal(demoRes.status, 201)
  const demoRoom = (await demoRes.json()) as { id: string; title: string }

  const forkRes = await json(`${base}/rooms/${demoRoom.id}/fork`, 'POST', {
    title: '年付定价 · 方案 B（阶梯买断制）',
    branchNote: '本分支改按终身买断制 + 年度更新包推演现金流。',
  })
  assert.equal(forkRes.status, 201)
  const forkBody = (await forkRes.json()) as { room: { id: string; forkedFrom?: { roomId: string; upToSeq: number } } }
  assert.equal(forkBody.room.forkedFrom?.roomId, demoRoom.id)
  assert.ok((forkBody.room.forkedFrom?.upToSeq ?? 0) > 0)

  // 3. 配置每日 Token 预算护栏，验证达上限返回 429 及 { force: true } 强制放行
  // seed-demo 房间含有今日岗位发言（按字数折算约数十 token），将上限设为 10 token 触发熔断
  const putSettingsRes = await json(`${base}/settings`, 'PUT', {
    budget: { dailyTokenLimit: 10, warnThresholdPercent: 80, allowManualOverride: true },
  })
  assert.equal(putSettingsRes.status, 200)

  const usageRes = await json(`${base}/usage?days=7`, 'GET')
  assert.equal(usageRes.status, 200)
  const usageBody = (await usageRes.json()) as { dailyBudget?: { status: string; dailyTokenLimit: number } }
  assert.equal(usageBody.dailyBudget?.dailyTokenLimit, 10)
  assert.equal(usageBody.dailyBudget?.status, 'exceeded')

  const blockedStart = await json(`${base}/rooms/${forkBody.room.id}/engine/start`, 'POST')
  assert.equal(blockedStart.status, 429)
  assert.equal(((await blockedStart.json()) as { code: string }).code, 'daily_budget_exceeded')

  const forcedStart = await json(`${base}/rooms/${forkBody.room.id}/engine/start`, 'POST', { force: true })
  assert.equal(forcedStart.status, 202)
  // 立即停止以免后台残余异步轮次
  await json(`${base}/rooms/${forkBody.room.id}/engine/stop`, 'POST').catch(() => undefined)

  // 4. 测试 Embedding 连通性探测接口
  const embRes = await json('/api/llm/test-embeddings', 'POST', {
    baseUrl: 'https://api.example.com/v1',
    model: 'text-embedding-3-small',
    apiKey: 'sk-test',
  })
  assert.equal(embRes.status, 200)
  const embBody = (await embRes.json()) as { ok: boolean; dimensions: number }
  assert.equal(embBody.ok, true)
  assert.equal(embBody.dimensions, 4)

  // 5. 创建 Telegram 群聊/控场连接
  await json(`${base}/secrets/TELEGRAM_BOT_TOKEN`, 'PUT', { value: '123456789:ABCdefGHIjklMNOpqrSTUvwxYZ123456' })
  const tgConnRes = await json(`${base}/bridge/connections`, 'POST', {
    platform: 'telegram',
    name: 'Telegram 控场机器人',
    secretNames: { botToken: 'TELEGRAM_BOT_TOKEN' },
    remoteControl: true,
    enabled: false,
  })
  assert.equal(tgConnRes.status, 201)
  const tgConn = (await tgConnRes.json()) as { platform: string; remoteControl?: boolean }
  assert.equal(tgConn.platform, 'telegram')
  assert.equal(tgConn.remoteControl, true)
})
