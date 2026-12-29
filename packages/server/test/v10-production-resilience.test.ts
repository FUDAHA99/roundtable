import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import WebSocket from 'ws'
import { FullPolicyDisabledError } from '@roundtable/core/executor/queue'
import { gitInit, pruneDiscardedTags, runGit, tagForDiscard, worktreeAdd } from '@roundtable/core/review/git'
import { DataDir } from '@roundtable/core/store/data-dir'
import { createApp } from '../src/app.js'
import { LocalTokenGate, LoginThrottle, resolveClientIp, SessionStore } from '../src/auth.js'
import { startServer } from '../src/index.js'
import { MemorySecretStore } from '../src/secrets.js'
import { SettingsStore } from '../src/settings.js'
import { Broadcaster } from '../src/ws.js'

// 1x1 透明 PNG
const TINY_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

test('生产抗压 1：常规 API 超过 1MB 返回 413 payload_too_large，图片附件大包通道（≤30MB）正常放行', async () => {
  // 1a. Hono 流式与 Content-Length 双路径验证：常规接口 >1MB 即返回 413 payload_too_large
  const memDir = await mkdtemp(join(tmpdir(), 'rt-v10-body-app-'))
  const app = createApp({
    mode: 'desktop',
    version: '1.0.0',
    settings: new SettingsStore(memDir),
    secrets: new MemorySecretStore(),
    sessions: new SessionStore(),
    localToken: new LocalTokenGate(true),
    throttle: new LoginThrottle(),
    broadcaster: new Broadcaster(),
  })
  const localLogin = await app.request('/api/auth/local?token=' + '')
  assert.equal(localLogin.status, 403)

  const hugeJson = JSON.stringify({ password: 'a'.repeat(1_150_000) })
  const blockedDirect = await app.request('/api/auth/setup', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(hugeJson)) },
    body: hugeJson,
  })
  assert.equal(blockedDirect.status, 413)
  assert.equal(((await blockedDirect.json()) as { code: string }).code, 'payload_too_large')

  // 无 Content-Length 的流式分块传输超过 1MB 同样被流式截断返回 413
  const chunk = new TextEncoder().encode('a'.repeat(300_000))
  const stream = new ReadableStream<Uint8Array>({
    start(ctrl) {
      for (let i = 0; i < 5; i++) ctrl.enqueue(chunk)
      ctrl.close()
    },
  })
  const blockedStream = await app.request('/api/auth/setup', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: stream,
    duplex: 'half',
  } as RequestInit)
  assert.equal(blockedStream.status, 413)
  assert.equal(((await blockedStream.json()) as { code: string }).code, 'payload_too_large')

  // 1b. 真实端口下，图片附件上传接口发送 >1 MB（约 1.5 MB base64 JSON）走 30 MB 通道正常放行（201）
  const dir = await mkdtemp(join(tmpdir(), 'rt-v10-body-'))
  const srv = await startServer({ mode: 'desktop', dataDir: dir, port: 0 })
  try {
    const authRes = await fetch(`${srv.url}/api/auth/local?token=${srv.localToken}`, { redirect: 'manual' })
    const cookie = authRes.headers.get('set-cookie')!.split(';')[0]!

    // 建一个房间，向图片附件上传接口发送 >1 MB（约 1.4 MB base64 JSON）应走 30 MB 通道正常处理（大小校验在 5MB 内通过）
    const cid = srv.companies.list()[0]!.id
    const personasRes = await fetch(`${srv.url}/api/companies/${cid}/personas`, { headers: { cookie } })
    const personas = ((await personasRes.json()) as { personas: Array<{ id: string }> }).personas
    const roomRes = await fetch(`${srv.url}/api/companies/${cid}/rooms`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        title: '抗压附图房间',
        topic: '验证大包通道',
        personaIds: [personas[0]!.id],
        mode: 'round_robin',
      }),
    })
    assert.equal(roomRes.status, 201)
    const room = (await roomRes.json()) as { id: string }

    // 构造约 1.1 MB 合法 PNG 头 + 填充字节（DataDir 只检查字节上限 ≤ 5MB 与 MIME）
    const rawPng = Buffer.concat([Buffer.from(TINY_PNG_B64, 'base64'), Buffer.alloc(1_100_000, 0)])
    const uploadRes = await fetch(`${srv.url}/api/companies/${cid}/rooms/${room.id}/attachments`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        files: [{ name: 'large-shot.png', mime: 'image/png', dataBase64: rawPng.toString('base64') }],
      }),
    })
    assert.equal(uploadRes.status, 201)
  } finally {
    await srv.shutdown()
  }
})

test('生产抗压 2：未开启 TRUST_PROXY 时公网直连无法伪造 X-Forwarded-For 绕过登录防爆破限流', async () => {
  assert.equal(
    resolveClientIp({
      headers: new Headers({ 'x-forwarded-for': '1.2.3.4' }),
      remoteAddress: '198.51.100.88',
      trustProxy: false,
    }),
    '198.51.100.88',
  )
  assert.equal(
    resolveClientIp({
      headers: new Headers({ 'x-forwarded-for': '1.2.3.4, 10.0.0.1' }),
      remoteAddress: '198.51.100.88',
      trustProxy: true,
    }),
    '1.2.3.4',
  )
  assert.equal(
    resolveClientIp({
      headers: new Headers({ 'x-forwarded-for': '203.0.113.5' }),
      remoteAddress: '127.0.0.1',
      trustProxy: false,
    }),
    '203.0.113.5',
  )

  const dir = await mkdtemp(join(tmpdir(), 'rt-v10-ip-'))
  const app = createApp({
    mode: 'server',
    version: '1.0.0',
    settings: new SettingsStore(dir),
    secrets: new MemorySecretStore(),
    sessions: new SessionStore(),
    localToken: new LocalTokenGate(false),
    throttle: new LoginThrottle(2, 30_000),
    broadcaster: new Broadcaster(),
    trustProxy: false,
  })

  await app.request('/api/auth/setup', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password: 'strong-owner-pass' }),
  })

  // 模拟来自同一公网 Socket IP（198.51.100.88）的攻击者每次轮换伪造 X-Forwarded-For
  const fakeSocketEnv = { incoming: { socket: { remoteAddress: '198.51.100.88' } } }
  const attempt = (spoofedXff: string, password: string) =>
    app.request(
      '/api/auth/login',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': spoofedXff },
        body: JSON.stringify({ password }),
      },
      fakeSocketEnv,
    )

  assert.equal((await attempt('10.0.0.1', 'wrong-111')).status, 403)
  assert.equal((await attempt('10.0.0.2', 'wrong-222')).status, 403)
  // 第 3 次即使再换伪造头且输入正确密码，仍被按真实 remoteAddress 429 锁定
  const locked = await attempt('10.0.0.3', 'strong-owner-pass')
  assert.equal(locked.status, 429)
})

test('生产抗压 3：WebSocket 拒绝 >1MB 超大帧，且 Broadcaster 自动清理无响应半开连接与慢消费者积压', async () => {
  // 3a. 心跳与慢消费者内存保护（受控假连接，零抖动）
  class FakeSocket extends EventEmitter {
    OPEN = 1
    readyState = 1
    terminated = false
    closedCode: number | undefined
    sent: string[] = []
    pings = 0
    ping() {
      this.pings += 1
    }
    send(payload: string) {
      this.sent.push(payload)
    }
    terminate() {
      this.terminated = true
      this.readyState = 3
    }
    close(code?: number) {
      this.closedCode = code
      this.readyState = 3
    }
  }

  const bc = new Broadcaster({ flushMs: 500, heartbeatMs: 0, maxQueueSize: 3 })
  const healthy = new FakeSocket()
  const zombie = new FakeSocket()
  bc.attach(healthy as unknown as WebSocket)
  bc.attach(zombie as unknown as WebSocket)
  assert.equal(bc.connectionCount, 2)

  // 第 1 轮巡检：发出 ping 并把 alive 置 false
  assert.equal(bc.sweepDeadConnections(), 0)
  assert.equal(healthy.pings, 1)
  assert.equal(zombie.pings, 1)

  // healthy 正常回复 pong，zombie 断网无响应
  healthy.emit('pong')
  // 第 2 轮巡检：zombie 被 terminate 淘汰，healthy 保留
  assert.equal(bc.sweepDeadConnections(), 1)
  assert.equal(zombie.terminated, true)
  assert.equal(healthy.terminated, false)
  assert.equal(bc.connectionCount, 1)

  // 慢消费者队列溢出（maxQueueSize = 3）：连续积压第 4 条事件时自动以 1008 关闭移除
  healthy.emit('message', JSON.stringify({ type: 'subscribe', roomId: 'r1' }))
  bc.emit({ type: 'e1', roomId: 'r1' })
  bc.emit({ type: 'e2', roomId: 'r1' })
  bc.emit({ type: 'e3', roomId: 'r1' })
  assert.equal(bc.connectionCount, 1)
  bc.emit({ type: 'e4', roomId: 'r1' })
  assert.equal(healthy.closedCode, 1008)
  assert.equal(bc.connectionCount, 0)
  bc.closeAll()

  // 3b. 真实 TCP WebSocket：发送 >1 MB 超大帧立即触发 1009 关闭，不会打爆进程内存
  const dir = await mkdtemp(join(tmpdir(), 'rt-v10-ws-'))
  const srv = await startServer({ mode: 'desktop', dataDir: dir, port: 0 })
  try {
    const authRes = await fetch(`${srv.url}/api/auth/local?token=${srv.localToken}`, { redirect: 'manual' })
    const cookie = authRes.headers.get('set-cookie')!.split(';')[0]!
    const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws`, { headers: { cookie } })
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve())
      ws.once('error', reject)
    })
    const closeCode = await new Promise<number>((resolve) => {
      ws.once('close', (code) => resolve(code))
      ws.send(JSON.stringify({ type: 'subscribe', roomId: 'x'.repeat(1_200_000) }))
    })
    assert.equal(closeCode, 1009)
  } finally {
    await srv.shutdown()
  }
})

test('生产抗压 4：服务器模式全新启动默认禁用 allowFull，关闭时 API 与队列双层拦截 full 权限任务', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rt-v10-srv-'))
  const wsDir = await mkdtemp(join(tmpdir(), 'rt-v10-ws-git-'))
  await gitInit(wsDir)

  const srv = await startServer({ mode: 'server', dataDir: dir, host: '127.0.0.1', port: 0 })
  try {
    // 服务器模式首次落盘默认关闭 allowFull
    const loaded = await srv.settings.load()
    assert.equal(loaded.execution.allowFull, false)
    assert.equal(loaded.execution.defaultPolicy, 'sandbox')

    const setupRes = await fetch(`${srv.url}/api/auth/setup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'server-admin-pass' }),
    })
    assert.equal(setupRes.status, 200)
    const cookie = setupRes.headers.get('set-cookie')!.split(';')[0]!

    const cid = srv.companies.list()[0]!.id
    const runtime = srv.companies.get(cid)!
    const personas = await runtime.data.listPersonas()
    const roomRes = await fetch(`${srv.url}/api/companies/${cid}/rooms`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        title: '权限门禁房间',
        topic: '测试 full 拦截',
        personaIds: [personas[0]!.id],
        mode: 'round_robin',
      }),
    })
    assert.equal(roomRes.status, 201)
    const room = (await roomRes.json()) as { id: string }

    const bindWs = await fetch(`${srv.url}/api/companies/${cid}/rooms/${room.id}/workspace`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ path: wsDir }),
    })
    assert.equal(bindWs.status, 200)

    // HTTP 接口提交 policy: 'full' -> 403 full_policy_disabled
    const fullRes = await fetch(`${srv.url}/api/companies/${cid}/rooms/${room.id}/tasks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        items: [{ title: '危险全权限任务', description: '试图越权', executor: 'claude', policy: 'full' }],
      }),
    })
    assert.equal(fullRes.status, 403)
    assert.equal(((await fullRes.json()) as { code: string }).code, 'full_policy_disabled')

    // 内部直接调 queue.enqueue 同样被拦截，且不会半截落盘
    await assert.rejects(
      runtime.queue.enqueue(room.id, [{ title: '内部越权任务', description: '越权', executor: 'claude', policy: 'full' }]),
      (err: unknown) => err instanceof FullPolicyDisabledError,
    )
    assert.equal((await runtime.tasks.listTasks(room.id)).length, 0)

    // 沙箱档人工/常规任务正常放行
    const humanRes = await fetch(`${srv.url}/api/companies/${cid}/rooms/${room.id}/tasks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        items: [{ title: '安全待办任务', description: '人工确认', executor: 'human', policy: 'sandbox' }],
      }),
    })
    assert.equal(humanRes.status, 201)
  } finally {
    await srv.shutdown()
  }
})

test('生产抗压 5：pruneDiscardedTags 按 keepDiscardedDays 自动清理过期丢弃标签并保留近期与业务标签', async () => {
  const ws = await mkdtemp(join(tmpdir(), 'rt-v10-tags-'))
  await gitInit(ws)
  await runGit(ws, ['tag', 'v1.0.0', 'HEAD'])

  const wtOld = await worktreeAdd(ws, 'oldtask1111', '旧任务')
  const wtNew = await worktreeAdd(ws, 'newtask2222', '新任务')

  const now = new Date('2026-12-14T12:00:00.000Z')
  const fortyDaysAgo = new Date(now.getTime() - 40 * 86_400_000)
  const fiveDaysAgo = new Date(now.getTime() - 5 * 86_400_000)

  const oldTag = await tagForDiscard(ws, wtOld.branch, 'oldtask1111', fortyDaysAgo)
  const freshTag = await tagForDiscard(ws, wtNew.branch, 'newtask2222', fiveDaysAgo)

  const removed = await pruneDiscardedTags(ws, 30, now)
  assert.deepEqual(removed, [oldTag])

  const remaining = (await runGit(ws, ['tag', '-l']))
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
  assert.ok(!remaining.includes(oldTag), '超过 30 天的丢弃标签应已清理')
  assert.ok(remaining.includes(freshTag), '5 天内的丢弃标签应保留')
  assert.ok(remaining.includes('v1.0.0'), '非 roundtable/discarded 业务标签绝不触碰')
})

test('生产抗压 6：DataDir 房间与消息 LRU 缓存在容量淘汰、拷贝隔离与更新删除下完全一致', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rt-v10-cache-'))
  const data = new DataDir(root, { maxCachedRooms: 2, warn: () => {} })
  await data.init()

  const baseRoom = (id: string) => ({
    id,
    title: `房间 ${id}`,
    topic: '缓存一致性',
    personaIds: ['p1'],
    mode: 'round_robin' as const,
    budget: { maxSteps: 12, maxStepsPerPersona: 4, rounds: 2, contextChars: 12_000 },
    status: 'idle' as const,
    createdAt: '2026-12-14T00:00:00.000Z',
    updatedAt: '2026-12-14T00:00:00.000Z',
  })

  await data.saveRoom(baseRoom('r1'))
  await data.saveRoom(baseRoom('r2'))
  await data.saveRoom(baseRoom('r3'))

  // 外部篡改 getRoom 返回值不会污染内部缓存
  const r1Fetched = (await data.getRoom('r1'))!
  r1Fetched.personaIds.push('mutated')
  assert.deepEqual((await data.getRoom('r1'))!.personaIds, ['p1'])

  await data.appendMessage('r1', { roomId: 'r1', senderType: 'user', senderName: '你', content: 'r1-m1' })
  await data.appendMessage('r1', { roomId: 'r1', senderType: 'user', senderName: '你', content: 'r1-m2' })
  await data.appendMessage('r2', { roomId: 'r2', senderType: 'user', senderName: '你', content: 'r2-m1' })
  assert.deepEqual(data.cachedMessageRoomIds(), ['r1', 'r2'])

  // 访问 r1 刷新其 LRU 顺序，随后加载 r3 时应淘汰最久未用的 r2
  assert.equal((await data.readMessages('r1')).length, 2)
  assert.deepEqual(data.cachedMessageRoomIds(), ['r2', 'r1'])
  await data.appendMessage('r3', { roomId: 'r3', senderType: 'user', senderName: '你', content: 'r3-m1' })
  assert.deepEqual(data.cachedMessageRoomIds(), ['r1', 'r3'])

  // 被淘汰的 r2 再次读取与继续追加时从磁盘透明恢复，seq 连续不丢
  assert.deepEqual(
    (await data.readMessages('r2')).map((m) => m.content),
    ['r2-m1'],
  )
  const r2m2 = await data.appendMessage('r2', { roomId: 'r2', senderType: 'user', senderName: '你', content: 'r2-m2' })
  assert.equal(r2m2.seq, 2)
  assert.deepEqual(
    (await data.readMessages('r2', 1)).map((m) => m.content),
    ['r2-m2'],
  )

  // 删除房间同步清空房间缓存与消息缓存
  await data.deleteRoom('r2')
  assert.equal(await data.getRoom('r2'), undefined)
  assert.ok(!data.cachedMessageRoomIds().includes('r2'))
})
