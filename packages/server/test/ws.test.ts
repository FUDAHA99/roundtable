import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'
import { startServer } from '../src/index.js'
import { coalesce } from '../src/ws.js'

test('coalesce：同一条消息的连续增量拼接，别的事件不动', () => {
  const out = coalesce([
    { type: 'engine:delta', roomId: 'r', messageId: 'm1', text: '你' },
    { type: 'engine:delta', roomId: 'r', messageId: 'm1', text: '好' },
    { type: 'engine:status', roomId: 'r', status: 'running' },
    { type: 'engine:delta', roomId: 'r', messageId: 'm1', text: '！' },
    { type: 'engine:delta', roomId: 'r', messageId: 'm2', text: 'x' },
  ])
  assert.deepEqual(out, [
    { type: 'engine:delta', roomId: 'r', messageId: 'm1', text: '你好' },
    { type: 'engine:status', roomId: 'r', status: 'running' },
    { type: 'engine:delta', roomId: 'r', messageId: 'm1', text: '！' },
    { type: 'engine:delta', roomId: 'r', messageId: 'm2', text: 'x' },
  ])
})

test('真实端口：本地令牌换 Cookie，WS 订阅房间后只收到该房间的事件；无 Cookie 升级被拒', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rt-ws-'))
  const running = await startServer({ mode: 'desktop', dataDir: dir, port: 0 })
  try {
    const login = await fetch(`${running.url}/api/auth/local?token=${running.localToken}`, { redirect: 'manual' })
    assert.equal(login.status, 302)
    const cookie = login.headers.get('set-cookie')!.split(';')[0]

    const denied = new WebSocket(`ws://127.0.0.1:${running.port}/ws`)
    const deniedResult = await new Promise<string>((resolve) => {
      denied.on('unexpected-response', (_req, res) => resolve(`http ${res.statusCode}`))
      denied.on('error', (e) => resolve(`error ${e.message}`))
      denied.on('open', () => resolve('open'))
    })
    assert.match(deniedResult, /401/)

    const ws = new WebSocket(`ws://127.0.0.1:${running.port}/ws`, { headers: { cookie } })
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve())
      ws.once('error', reject)
    })
    const received: unknown[] = []
    ws.on('message', (d) => received.push(JSON.parse(String(d))))
    ws.send(JSON.stringify({ type: 'subscribe', roomId: 'r1' }))
    ws.send(JSON.stringify({ type: 'ping' }))
    await new Promise((r) => setTimeout(r, 30))

    running.broadcaster.emit({ type: 'engine:delta', roomId: 'r1', messageId: 'm', text: '甲' })
    running.broadcaster.emit({ type: 'engine:delta', roomId: 'r1', messageId: 'm', text: '乙' })
    running.broadcaster.emit({ type: 'engine:status', roomId: 'r2', status: 'running' })
    running.broadcaster.emit({ type: 'server:notice', text: '全体' })
    await new Promise((r) => setTimeout(r, 120))

    assert.ok(
      received.some((m) => (m as { type: string }).type === 'pong'),
      '收到 pong',
    )
    const batches = received.filter((m) => (m as { type: string }).type === 'batch') as Array<{ events: Array<Record<string, unknown>> }>
    const events = batches.flatMap((b) => b.events)
    assert.deepEqual(
      events.map((e) => [e.type, e.roomId, e.text]),
      [
        ['engine:delta', 'r1', '甲乙'],
        ['server:notice', undefined, '全体'],
      ],
      'r2 的事件不该收到；两条增量合并为一条',
    )
    ws.close()
  } finally {
    await running.shutdown()
  }
})
