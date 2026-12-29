import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp, type AppMode } from '../src/app.js'
import { LocalTokenGate, LoginThrottle, SessionStore } from '../src/auth.js'
import { MemorySecretStore } from '../src/secrets.js'
import { SettingsStore } from '../src/settings.js'
import { parseGitVersion, runSystemCheck, supportsMergeTree } from '../src/system-check.js'
import { compareVersions, UpdateChecker } from '../src/update-check.js'
import { Broadcaster } from '../src/ws.js'

async function build(mode: AppMode, extra: Partial<Parameters<typeof createApp>[0]> = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'rt-v09-'))
  const sessions = new SessionStore()
  const app = createApp({
    mode,
    version: '0.9.0',
    settings: new SettingsStore(dir),
    secrets: new MemorySecretStore(),
    sessions,
    localToken: new LocalTokenGate(mode === 'desktop'),
    throttle: new LoginThrottle(3, 60_000),
    broadcaster: new Broadcaster(),
    gitVersion: async () => 'git version 2.44.0.windows.1',
    ...extra,
  })
  return { app, dir, sessions }
}

const json = (body: unknown, cookie?: string, method = 'POST') =>
  ({ method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) }) as const

function cookieOf(res: Response): string {
  const set = res.headers.get('set-cookie')
  assert.ok(set, '应有 Set-Cookie')
  return set.split(';')[0]!
}

test('改密码：旧密码错 403；改成功后当前会话保留、其它会话失效，新密码可登录、旧密码不行', async () => {
  const { app } = await build('server')
  const mine = cookieOf(await app.request('/api/auth/setup', json({ password: 'old-secret' })))
  const other = cookieOf(await app.request('/api/auth/login', json({ password: 'old-secret' })))

  const wrong = await app.request('/api/auth/password', json({ currentPassword: 'nope-nope', newPassword: 'new-secret' }, mine))
  assert.equal(wrong.status, 403)
  assert.equal((await wrong.json()).code, 'invalid_credentials')

  const ok = await app.request('/api/auth/password', json({ currentPassword: 'old-secret', newPassword: 'new-secret' }, mine))
  assert.equal(ok.status, 200)
  assert.equal((await ok.json()).revokedSessions, 1)

  assert.equal((await app.request('/api/auth/me', { headers: { cookie: mine } })).status, 200, '当前会话保留')
  assert.equal((await app.request('/api/auth/me', { headers: { cookie: other } })).status, 401, '其它会话失效')
  assert.equal((await app.request('/api/auth/login', json({ password: 'old-secret' }))).status, 403)
  assert.equal((await app.request('/api/auth/login', json({ password: 'new-secret' }))).status, 200)
})

test('改密码：连续输错当前密码会被限流（429）', async () => {
  const { app } = await build('server')
  const cookie = cookieOf(await app.request('/api/auth/setup', json({ password: 'old-secret' })))
  for (let i = 0; i < 3; i++)
    await app.request('/api/auth/password', json({ currentPassword: 'bad-bad', newPassword: 'new-secret' }, cookie))
  const locked = await app.request('/api/auth/password', json({ currentPassword: 'old-secret', newPassword: 'new-secret' }, cookie))
  assert.equal(locked.status, 429)
})

test('移除密码：服务器版拒绝；桌面版核对当前密码后移除', async () => {
  const server = await build('server')
  const sc = cookieOf(await server.app.request('/api/auth/setup', json({ password: 'old-secret' })))
  const denied = await server.app.request('/api/auth/password', json({ currentPassword: 'old-secret' }, sc, 'DELETE'))
  assert.equal(denied.status, 400)
  assert.equal((await denied.json()).code, 'password_required')

  const desktop = await build('desktop')
  const dc = cookieOf(await desktop.app.request('/api/auth/setup', json({ password: 'old-secret' })))
  assert.equal((await desktop.app.request('/api/auth/password', json({ currentPassword: 'wrong-one' }, dc, 'DELETE'))).status, 403)
  assert.equal((await desktop.app.request('/api/auth/password', json({ currentPassword: 'old-secret' }, dc, 'DELETE'))).status, 200)
  const status = await (await desktop.app.request('/api/auth/status', { headers: { cookie: dc } })).json()
  assert.equal(status.passwordSet, false)
})

test('桌面版无密码时可直接设置新密码（不需要旧密码）', async () => {
  const { app } = await build('desktop')
  const cookie = cookieOf(await app.request('/api/auth/setup', json({ password: 'first-pass' })))
  await app.request('/api/auth/password', json({ currentPassword: 'first-pass' }, cookie, 'DELETE'))
  const set = await app.request('/api/auth/password', json({ newPassword: 'second-pass' }, cookie))
  assert.equal(set.status, 200)
  assert.equal((await app.request('/api/auth/login', json({ password: 'second-pass' }))).status, 200)
})

test('环境自检：解析 git 版本、判断 merge-tree 支持、数据目录可写；找不到 git 时给出中文原因', async () => {
  assert.equal(parseGitVersion('git version 2.44.0.windows.1'), '2.44.0')
  assert.equal(parseGitVersion('git version 2.37'), '2.37')
  assert.equal(supportsMergeTree('2.38.0'), true)
  assert.equal(supportsMergeTree('2.37.9'), false)
  assert.equal(supportsMergeTree('3.0'), true)

  const dir = await mkdtemp(join(tmpdir(), 'rt-check-'))
  const ok = await runSystemCheck(dir, { gitVersion: async () => 'git version 2.44.0' })
  assert.equal(ok.git.found, true)
  assert.equal(ok.git.mergeTreeSupported, true)
  assert.equal(ok.dataDir.writable, true)

  const missing = await runSystemCheck(dir, {
    gitVersion: async () => {
      throw Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT' })
    },
  })
  assert.equal(missing.git.found, false)
  assert.match(missing.git.error ?? '', /没有找到 git/)

  const { app } = await build('desktop')
  const cookie = cookieOf(await app.request('/api/auth/setup', json({ password: 'some-pass' })))
  const res = await app.request('/api/system/check', { headers: { cookie } })
  assert.equal(res.status, 200)
  assert.equal((await res.json()).git.version, '2.44.0')
})

test('检查更新：版本比较；有新版 / 已最新 / 404 / 网络失败 / 关闭 各自正确降级', async () => {
  assert.ok(compareVersions('v0.10.0', '0.9.0') > 0)
  assert.equal(compareVersions('0.9.0', 'v0.9.0'), 0)
  assert.ok(compareVersions('0.8.9', '0.9.0') < 0)
  assert.equal(compareVersions('test', '0.9.0'), 0)

  const release = (tag: string) =>
    (async () =>
      new Response(JSON.stringify({ tag_name: tag, html_url: `https://example.test/${tag}`, body: '更新说明' }), {
        status: 200,
      })) as unknown as typeof fetch
  const newer = await new UpdateChecker({ current: '0.9.0', url: 'https://example.test', fetchImpl: release('v0.9.1') }).check()
  assert.equal(newer.hasUpdate, true)
  assert.equal(newer.latest, '0.9.1')
  assert.equal(newer.notes, '更新说明')

  const same = await new UpdateChecker({ current: '0.9.0', url: 'https://example.test', fetchImpl: release('v0.9.0') }).check()
  assert.equal(same.hasUpdate, false)
  assert.equal(same.error, undefined)

  const manifest = (async () =>
    new Response(JSON.stringify({ version: '1.0.0', url: 'https://example.test/dl' }), { status: 200 })) as unknown as typeof fetch
  const viaManifest = await new UpdateChecker({ current: '0.9.0', url: 'https://example.test/latest.json', fetchImpl: manifest }).check()
  assert.equal(viaManifest.hasUpdate, true)
  assert.equal(viaManifest.url, 'https://example.test/dl')

  const notFound = (async () => new Response('{}', { status: 404 })) as unknown as typeof fetch
  const priv = await new UpdateChecker({ current: '0.9.0', url: 'https://example.test', fetchImpl: notFound }).check()
  assert.equal(priv.hasUpdate, false)
  assert.match(priv.error ?? '', /私有/)

  const offline = (async () => {
    throw new TypeError('fetch failed')
  }) as unknown as typeof fetch
  assert.match(
    (await new UpdateChecker({ current: '0.9.0', url: 'https://example.test', fetchImpl: offline }).check()).error ?? '',
    /网络不可用/,
  )

  const disabled = await new UpdateChecker({ current: '0.9.0', url: 'off' }).check()
  assert.equal(disabled.disabled, true)
})

test('检查更新：结果有缓存，force=1 才重新请求', async () => {
  let calls = 0
  const fetchImpl = (async () => {
    calls += 1
    return new Response(JSON.stringify({ tag_name: 'v0.9.1' }), { status: 200 })
  }) as unknown as typeof fetch
  const checker = new UpdateChecker({ current: '0.9.0', url: 'https://example.test', fetchImpl })
  const { app } = await build('desktop', { updateChecker: checker })
  const cookie = cookieOf(await app.request('/api/auth/setup', json({ password: 'some-pass' })))
  await app.request('/api/system/update', { headers: { cookie } })
  await app.request('/api/system/update', { headers: { cookie } })
  assert.equal(calls, 1)
  const forced = await (await app.request('/api/system/update?force=1', { headers: { cookie } })).json()
  assert.equal(calls, 2)
  assert.equal(forced.hasUpdate, true)
})
