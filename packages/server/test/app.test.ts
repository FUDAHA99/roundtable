import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp, type AppMode } from '../src/app.js'
import { LocalTokenGate, LoginThrottle, SessionStore } from '../src/auth.js'
import { MemorySecretStore } from '../src/secrets.js'
import { SettingsSchema, SettingsPutSchema, SettingsStore } from '../src/settings.js'
import { Broadcaster } from '../src/ws.js'

async function build(mode: AppMode, extra: Partial<Parameters<typeof createApp>[0]> = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'rt-server-'))
  const localToken = new LocalTokenGate(mode === 'desktop')
  const secrets = new MemorySecretStore()
  const app = createApp({
    mode,
    version: 'test',
    settings: new SettingsStore(dir),
    secrets,
    sessions: new SessionStore(),
    localToken,
    throttle: new LoginThrottle(3, 60_000),
    broadcaster: new Broadcaster(),
    ...extra,
  })
  return { app, localToken, secrets, dir }
}

const json = (body: unknown, cookie?: string) =>
  ({ method: 'POST', headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) }) as const

function cookieOf(res: Response): string {
  const set = res.headers.get('set-cookie')
  assert.ok(set, '应有 Set-Cookie')
  return set.split(';')[0]
}

test('health 公开可访问，带模式与版本', async () => {
  const { app } = await build('server')
  const res = await app.request('/api/health')
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { status: 'ok', mode: 'server', version: 'test' })
})

test('服务器模式未设密码：受保护接口 423 setup_required，status 说 passwordSet=false', async () => {
  const { app } = await build('server')
  const res = await app.request('/api/settings')
  assert.equal(res.status, 423)
  assert.deepEqual(await res.json(), { code: 'setup_required', message: '服务尚未初始化，请先设置密码' })
  const st = await (await app.request('/api/auth/status')).json()
  assert.deepEqual(st, { mode: 'server', passwordSet: false, authenticated: false })
})

test('setup：弱密码 400；成功后发会话 Cookie；再 setup 409；错密码 403；正确密码 200', async () => {
  const { app } = await build('server')
  const weak = await app.request('/api/auth/setup', json({ password: '123' }))
  assert.equal(weak.status, 400)
  assert.equal((await weak.json()).code, 'invalid_input')

  const ok = await app.request('/api/auth/setup', json({ password: 'correct-horse' }))
  assert.equal(ok.status, 200)
  const cookie = cookieOf(ok)
  assert.match(cookie, /^rt_session=/)

  const again = await app.request('/api/auth/setup', json({ password: 'another-one' }))
  assert.equal(again.status, 409)

  const bad = await app.request('/api/auth/login', json({ password: 'wrong-wrong' }))
  assert.equal(bad.status, 403)
  assert.equal((await bad.json()).code, 'invalid_credentials')

  const good = await app.request('/api/auth/login', json({ password: 'correct-horse' }))
  assert.equal(good.status, 200)
  assert.match(cookieOf(good), /^rt_session=/)
})

test('me：无 Cookie 401；有 Cookie 200；logout 后 401', async () => {
  const { app } = await build('server')
  const setup = await app.request('/api/auth/setup', json({ password: 'correct-horse' }))
  const cookie = cookieOf(setup)
  assert.equal((await app.request('/api/auth/me')).status, 401)
  const me = await app.request('/api/auth/me', { headers: { cookie } })
  assert.equal(me.status, 200)
  assert.equal((await me.json()).authenticated, true)
  await app.request('/api/auth/logout', json({}, cookie))
  assert.equal((await app.request('/api/auth/me', { headers: { cookie } })).status, 401)
})

test('连续错 3 次密码后 429，带秒数', async () => {
  const { app } = await build('server')
  await app.request('/api/auth/setup', json({ password: 'correct-horse' }))
  for (let i = 0; i < 3; i++) await app.request('/api/auth/login', json({ password: 'wrong-wrong' }))
  const locked = await app.request('/api/auth/login', json({ password: 'correct-horse' }))
  assert.equal(locked.status, 429)
  assert.match((await locked.json()).message, /秒后再试/)
})

test('settings：读到默认值与 apiKeySet=false；PUT 部分字段合并；apiKey 只进密钥库不回显；空串清除', async () => {
  const { app, secrets } = await build('server')
  const cookie = cookieOf(await app.request('/api/auth/setup', json({ password: 'correct-horse' })))
  const before = await (await app.request('/api/settings', { headers: { cookie } })).json()
  assert.equal(before.llm.baseUrl, '')
  assert.equal(before.llm.apiKeySet, false)
  assert.deepEqual(before.auth, { passwordSet: true })

  const put = await app.request('/api/settings', {
    method: 'PUT',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ llm: { defaultModel: 'ocg/glm-5.3', apiKey: 'sk-secret' }, execution: { timeoutMinutes: 45 } }),
  })
  assert.equal(put.status, 200)
  const after = await put.json()
  assert.equal(after.llm.defaultModel, 'ocg/glm-5.3')
  assert.equal(after.llm.baseUrl, '', '没传的字段保留')
  assert.equal(after.llm.apiKeySet, true)
  assert.equal(JSON.stringify(after).includes('sk-secret'), false, '密钥不回显')
  assert.equal(after.execution.timeoutMinutes, 45)
  assert.equal(after.execution.defaultPolicy, 'sandbox')
  assert.equal(await secrets.get('llm.apiKey'), 'sk-secret')

  await app.request('/api/settings', {
    method: 'PUT',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ llm: { apiKey: '' } }),
  })
  assert.equal(await secrets.get('llm.apiKey'), undefined)

  const badPut = await app.request('/api/settings', {
    method: 'PUT',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ execution: { timeoutMinutes: 0 } }),
  })
  assert.equal(badPut.status, 400)
})

test('discover-models 走注入的 fetch，返回排序去重的 id；端点不可达报 llm_unreachable', async () => {
  const fetchImpl = (async (url: string | URL | Request) => {
    if (String(url).includes('bad')) throw new Error('ECONNREFUSED')
    return new Response(JSON.stringify({ data: [{ id: 'b' }, { id: 'a' }, { id: 'b' }] }), { status: 200 })
  }) as unknown as typeof fetch
  const { app } = await build('server', { fetchImpl })
  const cookie = cookieOf(await app.request('/api/auth/setup', json({ password: 'correct-horse' })))
  const res = await app.request('/api/llm/discover-models', json({ baseUrl: 'http://x:1/v1' }, cookie))
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { baseUrl: 'http://x:1/v1', models: ['a', 'b'] })
  const bad = await app.request('/api/llm/discover-models', json({ baseUrl: 'http://bad:1/v1' }, cookie))
  assert.equal(bad.status, 400)
  assert.equal((await bad.json()).code, 'llm_unreachable')

  const empty = await app.request('/api/llm/discover-models', json({ baseUrl: '   ' }, cookie))
  assert.equal(empty.status, 400)
  assert.equal((await empty.json()).code, 'llm_base_url_required')

  const unconfigured = await app.request('/api/llm/discover-models', json({}, cookie))
  assert.equal(unconfigured.status, 400)
  assert.equal((await unconfigured.json()).code, 'llm_base_url_required')

  const invalid = await app.request('/api/llm/discover-models', json({ baseUrl: 'api.deepseek.com' }, cookie))
  assert.equal(invalid.status, 400)
  assert.equal((await invalid.json()).code, 'llm_invalid_url')

  const badProto = await app.request('/api/llm/discover-models', json({ baseUrl: 'ftp://api.deepseek.com' }, cookie))
  assert.equal(badProto.status, 400)
  assert.equal((await badProto.json()).code, 'llm_invalid_url')
})

test('executors：未注入检测器时返回空数组；注入后透传 probeLogin', async () => {
  const calls: boolean[] = []
  const { app } = await build('server', {
    detectExecutors: async ({ probeLogin }) => (calls.push(probeLogin), [{ id: 'codex', found: true }]),
  })
  const cookie = cookieOf(await app.request('/api/auth/setup', json({ password: 'correct-horse' })))
  const res = await app.request('/api/executors?probeLogin=1', { headers: { cookie } })
  assert.deepEqual(await res.json(), { executors: [{ id: 'codex', found: true }] })
  assert.deepEqual(calls, [true])
  const { app: bare } = await build('server')
  const c2 = cookieOf(await bare.request('/api/auth/setup', json({ password: 'correct-horse' })))
  assert.deepEqual(await (await bare.request('/api/executors', { headers: { cookie: c2 } })).json(), { executors: [] })
})

test('Gemini/Qwen settings 默认停用，schema、PUT 持久化和检测接口保留两家', async () => {
  const defaults = SettingsSchema.parse({})
  assert.deepEqual(defaults.executors.gemini, { enabled: false, path: 'auto' })
  assert.deepEqual(defaults.executors.qwen, { enabled: false, path: 'auto' })
  assert.deepEqual(defaults.executors.cursor, { enabled: false, path: 'auto' })
  assert.deepEqual(defaults.executors.copilot, { enabled: false, path: 'auto' })
  assert.deepEqual(defaults.executors.aider, { enabled: false, path: 'auto' })
  const patch = {
    executors: {
      default: 'gemini',
      gemini: { enabled: true, path: 'C:/工具/gemini.cmd' },
      qwen: { enabled: true, path: 'auto' },
      cursor: { enabled: true, path: 'auto' },
    },
  }
  assert.deepEqual(SettingsPutSchema.parse(patch), patch)
  const detected = [
    { id: 'gemini', found: true, loggedIn: true, loginProbe: 'local' as const },
    { id: 'qwen', found: true, loggedIn: false, loginProbe: 'local' as const },
  ]
  const { app, dir } = await build('server', { detectExecutors: async () => detected })
  const cookie = cookieOf(await app.request('/api/auth/setup', json({ password: 'correct-horse' })))
  const response = await app.request('/api/settings', {
    method: 'PUT',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify(patch),
  })
  assert.equal(response.status, 200)
  const settings = await new SettingsStore(dir).load()
  assert.deepEqual(settings.executors.gemini, patch.executors.gemini)
  assert.deepEqual(settings.executors.qwen, patch.executors.qwen)
  assert.equal(settings.executors.default, 'gemini')
  assert.equal(settings.executors.claude.enabled, true)
  await app.request('/api/settings', {
    method: 'PUT',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ executors: { claude: { enabled: false, path: 'auto' } } }),
  })
  const retained = await new SettingsStore(dir).load()
  assert.deepEqual(retained.executors.gemini, patch.executors.gemini, '只改 Claude 不能重置 Gemini')
  assert.deepEqual(retained.executors.qwen, patch.executors.qwen, '只改 Claude 不能重置 Qwen')
  assert.equal(retained.executors.default, 'gemini')
  assert.equal(SettingsSchema.parse({ executors: { default: 'qwen' } }).executors.default, 'qwen')
  const result = await app.request('/api/executors?probeLogin=1', { headers: { cookie } })
  assert.deepEqual(await result.json(), { executors: detected })
})

test('未知接口 404 JSON；没有前端时首页给提示页', async () => {
  const { app } = await build('server')
  const cookie = cookieOf(await app.request('/api/auth/setup', json({ password: 'correct-horse' })))
  const res = await app.request('/api/nope', { headers: { cookie } })
  assert.equal(res.status, 404)
  assert.equal((await res.json()).code, 'not_found')
  const home = await app.request('/')
  assert.equal(home.status, 200)
  assert.match(await home.text(), /前端尚未构建/)
})

test('桌面模式：本地令牌换会话只能用一次；错令牌 403；不设密码也能用受保护接口', async () => {
  const { app, localToken } = await build('desktop')
  const token = localToken.peek()!
  const bad = await app.request('/api/auth/local?token=nope')
  assert.equal(bad.status, 403)
  const ok = await app.request(`/api/auth/local?token=${token}`)
  assert.equal(ok.status, 302)
  assert.equal(ok.headers.get('location'), '/')
  const cookie = cookieOf(ok)
  const again = await app.request(`/api/auth/local?token=${token}`)
  assert.equal(again.status, 403, '令牌一次性')
  const settings = await app.request('/api/settings', { headers: { cookie } })
  assert.equal(settings.status, 200)
})

test('服务器模式没有 /api/auth/local', async () => {
  const { app } = await build('server')
  assert.equal((await app.request('/api/auth/local?token=x')).status, 404)
})
