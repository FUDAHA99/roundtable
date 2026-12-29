import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import WebSocket from 'ws'
import { createApp } from '../src/app.js'
import { LocalTokenGate, LoginThrottle, SessionStore } from '../src/auth.js'
import { startServer } from '../src/index.js'
import { MemorySecretStore } from '../src/secrets.js'
import { SettingsStore } from '../src/settings.js'
import { Broadcaster } from '../src/ws.js'

test('安全加固：HTTP 写接口拦截跨站 Origin，同源与公开 Webhook 正常放行', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rt-sec-'))
  const app = createApp({
    mode: 'server',
    version: 'test',
    settings: new SettingsStore(dir),
    secrets: new MemorySecretStore(),
    sessions: new SessionStore(),
    localToken: new LocalTokenGate(false),
    throttle: new LoginThrottle(3, 10_000),
    broadcaster: new Broadcaster(),
  })

  // 跨站 Origin 调用 setup 应被 403 拦截
  const crossSetup = await app.request('http://my.roundtable.local/api/auth/setup', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      host: 'my.roundtable.local',
      origin: 'https://evil.attacker.example',
    },
    body: JSON.stringify({ password: 'correct-horse' }),
  })
  assert.equal(crossSetup.status, 403)
  assert.equal((await crossSetup.json()).code, 'cross_origin_forbidden')

  // 同源 Origin 正常放行
  const sameSetup = await app.request('http://my.roundtable.local/api/auth/setup', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      host: 'my.roundtable.local',
      origin: 'http://my.roundtable.local',
    },
    body: JSON.stringify({ password: 'correct-horse' }),
  })
  assert.equal(sameSetup.status, 200)
  const cookie = sameSetup.headers.get('set-cookie')!.split(';')[0]

  // 已带合法会话 Cookie 的跨站写请求同样被 403 阻断（防 CSRF）
  const crossPut = await app.request('http://my.roundtable.local/api/settings', {
    method: 'PUT',
    headers: {
      'content-type': 'application/json',
      host: 'my.roundtable.local',
      origin: 'https://phishing.example',
      cookie,
    },
    body: JSON.stringify({ llm: { defaultModel: 'hacked' } }),
  })
  assert.equal(crossPut.status, 403)

  // 反向代理 X-Forwarded-Host 同源正常放行
  const proxyPut = await app.request('http://127.0.0.1:8787/api/settings', {
    method: 'PUT',
    headers: {
      'content-type': 'application/json',
      host: '127.0.0.1:8787',
      'x-forwarded-host': 'rt.company.com',
      origin: 'https://rt.company.com',
      cookie,
    },
    body: JSON.stringify({ llm: { defaultModel: 'deepseek-chat' } }),
  })
  assert.equal(proxyPut.status, 200)
})

test('安全加固：按客户端 IP 独立限流 + 指数退避，扫描器 IP 锁定不阻塞主人 IP', async () => {
  let now = 1_000_000
  const dir = await mkdtemp(join(tmpdir(), 'rt-throttle-'))
  const app = createApp({
    mode: 'server',
    version: 'test',
    settings: new SettingsStore(dir),
    secrets: new MemorySecretStore(),
    sessions: new SessionStore(() => now),
    localToken: new LocalTokenGate(false),
    throttle: new LoginThrottle(2, 10_000, () => now),
    broadcaster: new Broadcaster(),
  })

  await app.request('/api/auth/setup', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password: 'owner-password' }),
  })

  const loginAs = (ip: string, password: string) =>
    app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
      body: JSON.stringify({ password }),
    })

  // 攻击者 IP 连续错 2 次触发首次锁定（10 秒）
  assert.equal((await loginAs('203.0.113.9', 'bad-111')).status, 403)
  assert.equal((await loginAs('203.0.113.9', 'bad-222')).status, 403)
  assert.equal((await loginAs('203.0.113.9', 'owner-password')).status, 429)

  // 主人自己的 IP 完全不受影响，可正常登录
  assert.equal((await loginAs('198.51.100.1', 'owner-password')).status, 200)

  // 11 秒后攻击者解锁，但继续爆破 2 次将触发指数退避（20 秒锁定）
  now += 11_000
  assert.equal((await loginAs('203.0.113.9', 'bad-333')).status, 403)
  assert.equal((await loginAs('203.0.113.9', 'bad-444')).status, 403)
  now += 15_000
  // 15 秒时仍处于第 2 轮 20 秒锁定期内
  assert.equal((await loginAs('203.0.113.9', 'owner-password')).status, 429)
})

test('安全加固：SessionStore 落盘持久化后重启仍保持登录态，且跨站 WebSocket 握手返回 403', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rt-persist-ws-'))
  const srv1 = await startServer({ mode: 'desktop', dataDir: dir, port: 0 })
  let cookie: string
  try {
    const login = await fetch(`${srv1.url}/api/auth/local?token=${srv1.localToken}`, { redirect: 'manual' })
    cookie = login.headers.get('set-cookie')!.split(';')[0]

    // 携带跨站 Origin 的 WebSocket 握手必须被 403 拒绝（防 CSWSH）
    const evilWs = new WebSocket(`ws://127.0.0.1:${srv1.port}/ws`, {
      headers: { cookie, origin: 'https://evil.site.example' },
    })
    const wsStatus = await new Promise<number>((resolve) => {
      evilWs.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0))
      evilWs.on('open', () => resolve(200))
    })
    assert.equal(wsStatus, 403)
  } finally {
    await srv1.shutdown()
  }

  // 模拟升级或重启服务（复用同一 dataDir）：原会话 Cookie 仍然有效！
  const srv2 = await startServer({ mode: 'desktop', dataDir: dir, port: 0 })
  try {
    const me = await fetch(`${srv2.url}/api/auth/me`, { headers: { cookie } })
    assert.equal(me.status, 200)
    assert.equal(((await me.json()) as { authenticated: boolean }).authenticated, true)
  } finally {
    await srv2.shutdown()
  }
})
