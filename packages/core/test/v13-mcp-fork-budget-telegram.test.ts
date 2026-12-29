import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { telegramAdapterFactory } from '../src/bridge/adapters/telegram.js'
import { parseBindCommand } from '../src/bridge/outbound.js'
import { parseControlBindCommand, parseControlCommand } from '../src/bridge/remote-control.js'
import type { BridgeConnection, Health, InboundMessage } from '../src/bridge/types.js'
import { RoomSchema } from '../src/engine/types.js'
import {
  claudeMcpArgs,
  codexMcpArgs,
  geminiMcpConfig,
  opencodeMcpEnv,
  qwenMcpArgs,
  resolveMcpServerRecord,
  type ResolvedMcpServer,
} from '../src/executor/mcp.js'
import { DiscussionMcpHost } from '../src/executor/mcp-client.js'
import { chunkDocument } from '../src/knowledge/chunk.js'
import { DataDir } from '../src/store/data-dir.js'
import { TaskStore } from '../src/store/task-store.js'
import { evaluateDailyBudget } from '../src/store/usage-stats.js'

describe('v1.3: 远程 HTTP/SSE MCP、单工具讨论白名单与五家 CLI 透传', () => {
  it('Streamable HTTP 协商 + 单工具白名单过滤 + Authorization Bearer 密钥脱敏', async () => {
    const resolved = resolveMcpServerRecord(
      {
        id: 'remote-gh',
        name: 'GitHub Remote',
        transport: 'http',
        command: '',
        args: [],
        url: 'https://mcp.example.com/mcp',
        headers: { Authorization: 'Bearer $secret:GH_MCP_SECRET' },
        env: {},
        allowedDiscussionTools: ['search_issues'],
      },
      { GH_MCP_SECRET: 'ghp_TopSecretToken998877' },
    )
    assert.equal(resolved.headers?.Authorization, 'Bearer ghp_TopSecretToken998877')

    const seenSessions: Array<string | null> = []
    const fakeFetch: typeof fetch = async (_input, init) => {
      const headers = new Headers(init?.headers)
      assert.equal(headers.get('authorization'), 'Bearer ghp_TopSecretToken998877')
      seenSessions.push(headers.get('mcp-session-id'))
      const body = JSON.parse(String(init?.body ?? '{}')) as { id?: number; method: string; params?: Record<string, unknown> }
      if (body.method === 'initialize') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-03-26', capabilities: {} } }), {
          status: 200,
          headers: { 'content-type': 'application/json', 'mcp-session-id': 'sess-abc-123' },
        })
      }
      if (body.method === 'notifications/initialized') {
        return new Response('', { status: 202 })
      }
      if (body.method === 'tools/list') {
        return new Response(
          [
            'event: message',
            `data: ${JSON.stringify({
              jsonrpc: '2.0',
              id: body.id,
              result: {
                tools: [
                  {
                    name: 'search_issues',
                    description: '只读搜索 Issue',
                    inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
                  },
                  { name: 'merge_pull_request', description: '危险写操作合并 PR', inputSchema: { type: 'object', properties: {} } },
                ],
              },
            })}`,
            '',
          ].join('\n'),
          { status: 200, headers: { 'content-type': 'text/event-stream' } },
        )
      }
      if (body.method === 'tools/call') {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: {
              content: [{ type: 'text', text: '命中 Issue #42，调试回显凭据 ghp_TopSecretToken998877 已拦截' }],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      return new Response('not found', { status: 404 })
    }

    const host = new DiscussionMcpHost({ fetchImpl: fakeFetch, idleTtlMs: 5_000 })
    try {
      const probed = await host.probeServer(resolved)
      assert.equal(probed.length, 2)

      const tools = await host.toolsFor([resolved])
      // 白名单只勾选了 search_issues，merge_pull_request 必须被严格挡在讨论室外
      assert.equal(tools.length, 1)
      assert.match(tools[0]!.name, /search_issues/)

      const output = await tools[0]!.execute({ q: 'login bug' })
      assert.match(output, /Issue #42/)
      assert.ok(!output.includes('ghp_TopSecretToken998877'), '返回内容中的 Bearer 裸密钥必须被脱敏')
      assert.ok(seenSessions.includes('sess-abc-123'), '后续请求应自动携带协商好的 Mcp-Session-Id')
    } finally {
      host.closeAll()
    }
  })

  it('当目标端点仅支持传统 HTTP+SSE（POST 返回 405）时自动降级握手并调用成功', async () => {
    const server: ResolvedMcpServer = {
      id: 'legacy-sse',
      name: 'LegacySseMcp',
      transport: 'http',
      command: '',
      args: [],
      url: 'https://legacy-mcp.example.com/sse',
      headers: {},
      env: {},
    }

    let sseCtrl: ReadableStreamDefaultController<Uint8Array> | undefined
    const enc = new TextEncoder()

    const fakeFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const method = (init?.method ?? 'GET').toUpperCase()
      if (url.endsWith('/sse') && method === 'POST') {
        return new Response('Method Not Allowed', { status: 405 })
      }
      if (url.endsWith('/sse') && method === 'GET') {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            sseCtrl = controller
            controller.enqueue(enc.encode('event: endpoint\ndata: /messages?session=s1\n\n'))
          },
        })
        return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } })
      }
      if (url === 'https://legacy-mcp.example.com/messages?session=s1' && method === 'POST') {
        const rpc = JSON.parse(String(init?.body ?? '{}')) as { id?: number; method: string }
        if (rpc.method === 'initialize') {
          sseCtrl?.enqueue(
            enc.encode(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { capabilities: {} } })}\n\n`),
          )
        } else if (rpc.method === 'tools/list') {
          sseCtrl?.enqueue(
            enc.encode(
              `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { tools: [{ name: 'ping_legacy' }] } })}\n\n`,
            ),
          )
        } else if (rpc.method === 'tools/call') {
          sseCtrl?.enqueue(
            enc.encode(
              `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { content: [{ type: 'text', text: 'legacy_pong' }] } })}\n\n`,
            ),
          )
        }
        return new Response('Accepted', { status: 202 })
      }
      return new Response('Not Found', { status: 404 })
    }

    const host = new DiscussionMcpHost({ fetchImpl: fakeFetch, idleTtlMs: 5_000 })
    try {
      const tools = await host.toolsFor([server])
      assert.equal(tools.length, 1)
      const res = await tools[0]!.execute({})
      assert.equal(res, 'legacy_pong')
    } finally {
      host.closeAll()
    }
  })

  it('五家编码 CLI（Claude / Codex / Qwen / OpenCode / Gemini）均支持本地与远程 MCP 透传', () => {
    const servers: ResolvedMcpServer[] = [
      { id: '1', name: 'local-fs', transport: 'stdio', command: 'npx', args: ['-y', 'mcp-fs'], env: { K: 'V' } },
      {
        id: '2',
        name: 'remote-linear',
        transport: 'http',
        command: '',
        args: [],
        url: 'https://mcp.linear.app/sse',
        headers: { Authorization: 'Bearer tok' },
        env: {},
      },
    ]
    const claude = JSON.parse(claudeMcpArgs(servers)[1]!) as { mcpServers: Record<string, Record<string, unknown>> }
    assert.equal(claude.mcpServers['local-fs']?.command, 'npx')
    assert.equal(claude.mcpServers['remote-linear']?.type, 'http')
    assert.equal(claude.mcpServers['remote-linear']?.url, 'https://mcp.linear.app/sse')

    const codex = codexMcpArgs(servers).join(' ')
    assert.match(codex, /mcp_servers\.local-fs\.command="npx"/)
    assert.match(codex, /mcp_servers\.remote-linear\.url="https:\/\/mcp\.linear\.app\/sse"/)

    const qwen = JSON.parse(qwenMcpArgs(servers)[1]!) as { mcpServers: Record<string, Record<string, unknown>> }
    assert.equal(qwen.mcpServers['remote-linear']?.httpUrl, 'https://mcp.linear.app/sse')

    const opencode = JSON.parse(opencodeMcpEnv(servers).OPENCODE_CONFIG_CONTENT!) as { mcp: Record<string, Record<string, unknown>> }
    assert.equal(opencode.mcp['local-fs']?.type, 'local')
    assert.equal(opencode.mcp['remote-linear']?.type, 'remote')

    const gemini = geminiMcpConfig(servers, '/tmp/run-1/gemini-mcp.json')
    assert.ok(gemini)
    assert.equal(gemini.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH, '/tmp/run-1/gemini-mcp.json')
    assert.deepEqual(gemini.cleanupFiles, ['/tmp/run-1/gemini-mcp.json'])
  })
})

describe('v1.3: 圆桌分叉平行推演与每日 Token 预算熔断护栏', () => {
  it('forkRoom 支持按历史轮次精准截断克隆消息、图片附件并注入新分支假设发言', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rt-v13-fork-'))
    try {
      const data = new DataDir(dir)
      await data.init()
      const now = '2026-12-28T10:00:00.000Z'
      await data.saveRoom(
        RoomSchema.parse({
          id: 'room-src',
          title: '存储架构选型',
          topic: '选择云端 Postgres 还是本地 SQLite',
          personaIds: ['p1', 'p2'],
          mode: 'moderator',
          status: 'ended',
          createdAt: now,
          updatedAt: now,
        }),
      )
      await data.saveTurn({
        id: 't1',
        roomId: 'room-src',
        startedAt: now,
        endedAt: now,
        endReason: 'converged',
        steps: 2,
        moderatorCalls: 1,
        tokens: 1200,
      })
      const att = await data.saveAttachment('room-src', {
        id: 'arch-png',
        name: 'arch.png',
        mime: 'image/png',
        data: Buffer.from('89504e470d0a1a0a', 'hex'),
      })
      await data.appendMessage('room-src', {
        roomId: 'room-src',
        turnId: 't1',
        senderType: 'user',
        senderName: '你',
        content: '这是初版架构草图',
        attachments: [att],
      })
      await data.appendMessage('room-src', {
        roomId: 'room-src',
        turnId: 't1',
        senderType: 'persona',
        senderId: 'p1',
        senderName: '陈工',
        kind: 'convergence',
        content: '第一轮结论：先比较成本。',
      })
      // 第二轮消息（分叉到 t1 时不应带入）
      await data.saveTurn({
        id: 't2',
        roomId: 'room-src',
        startedAt: now,
        endedAt: now,
        endReason: 'converged',
        steps: 1,
        moderatorCalls: 0,
        tokens: 600,
      })
      await data.appendMessage('room-src', {
        roomId: 'room-src',
        turnId: 't2',
        senderType: 'persona',
        senderId: 'p2',
        senderName: '阿坤',
        content: '第二轮：我们全上云端 Postgres 吧。',
      })

      const forked = await data.forkRoom('room-src', {
        title: '存储架构选型 · 纯本地 SQLite 推演',
        upToTurnId: 't1',
        branchNote: '假设完全不上云，走纯本地 SQLite 路线重推。',
      })

      assert.equal(forked.forkedFrom?.roomId, 'room-src')
      assert.equal(forked.forkedFrom?.upToSeq, 2)
      assert.equal(forked.status, 'idle')

      const forkedMsgs = await data.readMessages(forked.id)
      assert.equal(forkedMsgs.length, 3)
      assert.match(forkedMsgs[2]!.content, /纯本地 SQLite/)
      assert.ok(!forkedMsgs.some((m) => m.content.includes('全上云端 Postgres')))

      const copiedImg = await data.findAttachmentById(forked.id, 'arch-png')
      assert.ok(copiedImg, '分叉节点内的图片附件应一并拷贝到新房间')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('evaluateDailyBudget 准确区分软告警、自动触发硬熔断与手动强制放行', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rt-v13-budget-'))
    try {
      const data = new DataDir(dir)
      await data.init()
      const tasks = new TaskStore(data)
      const now = new Date()
      const iso = now.toISOString()

      await data.saveRoom(
        RoomSchema.parse({
          id: 'r1',
          title: '预算测试房',
          topic: '测试',
          personaIds: [],
          status: 'ended',
          createdAt: iso,
          updatedAt: iso,
        }),
      )
      await data.appendMessage('r1', {
        roomId: 'r1',
        senderType: 'persona',
        senderId: 'p1',
        senderName: '陈工',
        content: '发言消耗',
        usage: { prompt: 60_000, completion: 30_000 },
        createdAt: iso,
      })

      await data.writeSettings({
        memory: { personaNotes: true },
        budget: { dailyTokenLimit: 100_000, warnThresholdPercent: 80, allowManualOverride: true },
      })

      // 90K / 100K → warning 但不阻断
      const warnEval = await evaluateDailyBudget({ data, tasks, trigger: 'auto', now: () => now })
      assert.equal(warnEval.status, 'warning')
      assert.equal(warnEval.blocked, false)

      // 再加 20K → 110K / 100K → exceeded
      await data.appendMessage('r1', {
        roomId: 'r1',
        senderType: 'persona',
        senderId: 'p1',
        senderName: '陈工',
        content: '再消耗',
        usage: { prompt: 15_000, completion: 5_000 },
        createdAt: iso,
      })

      const autoBlocked = await evaluateDailyBudget({ data, tasks, trigger: 'auto', now: () => now })
      assert.equal(autoBlocked.status, 'exceeded')
      assert.equal(autoBlocked.blocked, true)

      const manualDefault = await evaluateDailyBudget({ data, tasks, trigger: 'manual', now: () => now })
      assert.equal(manualDefault.blocked, true)

      const manualForced = await evaluateDailyBudget({ data, tasks, trigger: 'manual', force: true, now: () => now })
      assert.equal(manualForced.blocked, false)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('v1.3: Telegram 零门槛控场适配器与知识库源码符号级切块', () => {
  it('Telegram 适配器支持 getMe 鉴权、getUpdates 长轮询收发、@bot 斜杠命令解析与 409 互踢检测', async () => {
    assert.equal(parseBindCommand('/bind@RoundtableBot 884812'), '884812')
    assert.equal(parseControlBindCommand('/control@RoundtableBot 667788'), '667788')
    assert.deepEqual(parseControlCommand('/merge@RoundtableBot #T3'), { kind: 'merge', target: 'T3' })

    const inboundReceived: InboundMessage[] = []
    const healthHistory: Health[] = []
    let pollCall = 0

    const fakeTgFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      if (url.endsWith('/getMe')) {
        return new Response(JSON.stringify({ ok: true, result: { id: 99001, is_bot: true, username: 'RoundtableBot' } }), { status: 200 })
      }
      if (url.endsWith('/getUpdates')) {
        pollCall++
        if (pollCall === 1) {
          return new Response(
            JSON.stringify({
              ok: true,
              result: [
                {
                  update_id: 10,
                  message: {
                    message_id: 501,
                    date: 1790000000,
                    chat: { id: -100888, type: 'supergroup', title: '产品群' },
                    from: { id: 42, is_bot: false, first_name: 'Alice' },
                    text: '@RoundtableBot 请评估一下登录页改版方案',
                  },
                },
              ],
            }),
            { status: 200 },
          )
        }
        return new Response(
          JSON.stringify({ ok: false, error_code: 409, description: 'Conflict: terminated by other getUpdates request' }),
          {
            status: 409,
          },
        )
      }
      if (url.endsWith('/sendMessage')) {
        const payload = JSON.parse(String(init?.body ?? '{}')) as { chat_id: string; text: string }
        if (payload.chat_id === 'rate-limit-chat') {
          return new Response(
            JSON.stringify({ ok: false, error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 3 } }),
            {
              status: 429,
            },
          )
        }
        return new Response(JSON.stringify({ ok: true, result: { message_id: 777 } }), { status: 200 })
      }
      return new Response('not found', { status: 404 })
    }

    const conn: BridgeConnection = {
      id: 'tg-1',
      platform: 'telegram',
      name: '个人控场 Bot',
      enabled: true,
      secretNames: { botToken: 'TELEGRAM_BOT_TOKEN' },
      inboundMode: 'mention',
      createdAt: '2026-12-28T00:00:00.000Z',
      updatedAt: '2026-12-28T00:00:00.000Z',
    }
    const factory = telegramAdapterFactory({ fetchImpl: fakeTgFetch, pollTimeoutSec: 1, reconnectBaseMs: 20 })
    const adapter = await factory(conn, async (name) =>
      name === 'TELEGRAM_BOT_TOKEN' ? '99001:ABCDEFGHIJKLMNOPQRSTUVWXYZ123456' : undefined,
    )

    await adapter.connect({
      onMessage: async (m) => {
        inboundReceived.push(m)
      },
      onHealth: (h) => {
        healthHistory.push(h)
      },
    })

    // 等待两轮快速模拟 poll 完成（第一轮收消息，第二轮遇 409 变 kicked）
    for (let i = 0; i < 30 && adapter.health().state !== 'kicked'; i++) {
      await new Promise((r) => setTimeout(r, 15))
    }

    assert.equal(adapter.credentialKey?.(), 'telegram:99001')
    assert.equal(inboundReceived.length, 1)
    assert.equal(inboundReceived[0]!.text, '请评估一下登录页改版方案')
    assert.equal(inboundReceived[0]!.mentionsBot, true)
    assert.equal(adapter.health().state, 'kicked')

    const sendOk = await adapter.send({ chatId: '-100888', text: '收到', idempotencyKey: 'k1' })
    assert.deepEqual(sendOk, { ok: true })

    const sendLimited = await adapter.send({ chatId: 'rate-limit-chat', text: '限流测试', idempotencyKey: 'k2' })
    assert.equal(sendLimited.ok, false)
    if (!sendLimited.ok) {
      assert.equal(sendLimited.code, 'rate_limited')
      assert.equal(sendLimited.retryAfterMs, 3000)
    }

    await adapter.disconnect()
  })

  it('chunkDocument 对源码按函数与类边界结构化切块并写入符号 headingPath', () => {
    const tsCode = [
      '// 计费核心模块',
      'export interface PlanTier {',
      '  id: string',
      '  monthlyCents: number',
      '}',
      '',
      '/** 计算老用户月付升级年付的抵扣后应付金额 */',
      'export function calcAnnualUpgrade(monthlyCents: number, remainingDays: number): number {',
      '  const annual = Math.round(monthlyCents * 12 * 0.8)',
      '  const credit = Math.round((monthlyCents * remainingDays) / 30)',
      '  return Math.max(0, annual - credit)',
      '}',
      '',
      'export class BillingAuditor {',
      '  verify(amount: number): boolean {',
      '    return Number.isFinite(amount) && amount >= 0',
      '  }',
      '}',
    ].join('\n')

    const chunks = chunkDocument(tsCode, {
      sourceId: 'src:billing.ts',
      docId: 'src/billing.ts',
      targetChars: 120,
      maxChars: 500,
    })
    assert.ok(chunks.length >= 2)
    const allHeadings = chunks.flatMap((c) => c.headingPath).join(' | ')
    assert.match(allHeadings, /function calcAnnualUpgrade/)
    assert.match(allHeadings, /class BillingAuditor/)
    const fnChunk = chunks.find((c) => c.headingPath.some((h) => h.includes('calcAnnualUpgrade')))
    assert.ok(fnChunk)
    assert.match(fnChunk.text, /计算老用户月付升级年付/)
    assert.match(fnChunk.text, /return Math\.max/)
  })
})
