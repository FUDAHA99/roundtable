import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { cp, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PluginStore } from '../src/plugins/index.js'

const fixture = fileURLToPath(new URL('./fixtures/plugins/acme-tools', import.meta.url))

async function setup(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'rt-plugins-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const warnings: string[] = []
  let tick = 0
  const store = new PluginStore(root, { now: () => new Date(Date.UTC(2026, 8, 30, 0, 0, tick++)), warn: (m) => warnings.push(m) })
  return { root, store, warnings }
}

test('从夹具目录安装后 list/get 一致，安装时间持久化', async (t) => {
  const { root, store } = await setup(t)
  assert.equal(store.pluginsDir(), join(root, 'plugins'))
  assert.deepEqual(await store.list(), [])
  assert.equal(await store.get('missing'), undefined)
  const installed = await store.installFromDir(fixture)
  assert.equal(installed.manifest.id, 'acme-tools')
  assert.equal(installed.enabled, true)
  assert.equal(installed.installedAt, '2026-09-30T00:00:00.000Z')
  assert.equal(installed.dir, join(root, 'plugins', 'acme-tools'))
  assert.equal(await readFile(join(installed.dir, 'plugin.json'), 'utf8'), await readFile(join(fixture, 'plugin.json'), 'utf8'))
  assert.deepEqual(await store.get('acme-tools'), installed)
  assert.deepEqual(await store.list(), [installed])
  assert.deepEqual(await new PluginStore(root).get('acme-tools'), installed)
})

test('重复安装须显式 replace，覆盖清单与资源并清除旧文件，保留禁用状态', async (t) => {
  const { root, store } = await setup(t)
  const installed = await store.installFromDir(fixture)
  await assert.rejects(store.installFromDir(fixture), /已存在/)
  await store.setEnabled('acme-tools', false)
  await writeFile(join(installed.dir, 'old.txt'), '旧资源')
  const source = join(root, 'source')
  await cp(fixture, source, { recursive: true })
  const manifest = JSON.parse(await readFile(join(source, 'plugin.json'), 'utf8'))
  manifest.version = '2.0.0'
  await writeFile(join(source, 'plugin.json'), JSON.stringify(manifest))
  await mkdir(join(source, 'prompts'))
  await writeFile(join(source, 'prompts', 'task.md'), '新提示词')
  const replaced = await store.installFromDir(source, { replace: true })
  assert.equal(replaced.manifest.version, '2.0.0')
  assert.equal(replaced.enabled, false)
  assert.equal(replaced.installedAt, '2026-09-30T00:00:01.000Z')
  assert.equal(await readFile(join(replaced.dir, 'prompts', 'task.md'), 'utf8'), '新提示词')
  await assert.rejects(stat(join(replaced.dir, 'old.txt')), { code: 'ENOENT' })
  assert.deepEqual(await store.get('acme-tools'), replaced)
})

test('禁用与启用跨实例持久化，重复设置不产生重复 id', async (t) => {
  const { root, store } = await setup(t)
  await store.installFromDir(fixture)
  assert.equal((await store.setEnabled('acme-tools', false)).enabled, false)
  await store.setEnabled('acme-tools', false)
  const restarted = new PluginStore(root)
  assert.equal((await restarted.get('acme-tools'))?.enabled, false)
  assert.equal((await restarted.list())[0].enabled, false)
  assert.deepEqual(JSON.parse(await readFile(join(store.pluginsDir(), 'state.json'), 'utf8')), { disabled: ['acme-tools'] })
  assert.equal((await restarted.setEnabled('acme-tools', true)).enabled, true)
  assert.equal((await store.get('acme-tools'))?.enabled, true)
  await assert.rejects(store.setEnabled('missing', false), /不存在/)
})

test('卸载删除整个目录并清理 disabled，保留其他 id，重复删除返回 false', async (t) => {
  const { store } = await setup(t)
  const installed = await store.installFromDir(fixture)
  const stateFile = join(store.pluginsDir(), 'state.json')
  await writeFile(stateFile, JSON.stringify({ disabled: ['acme-tools', 'other-plugin'] }))
  assert.equal(await store.remove('acme-tools'), true)
  await assert.rejects(stat(installed.dir), { code: 'ENOENT' })
  assert.equal(await store.get('acme-tools'), undefined)
  assert.deepEqual(await store.list(), [])
  assert.deepEqual(JSON.parse(await readFile(stateFile, 'utf8')), { disabled: ['other-plugin'] })
  assert.equal(await store.remove('acme-tools'), false)
  assert.equal(await store.remove('other-plugin'), false)
  assert.deepEqual(JSON.parse(await readFile(stateFile, 'utf8')), { disabled: [] })
})

test('坏 JSON、坏清单、缺清单与 id 不匹配的目录被跳过并 warn', async (t) => {
  const { store, warnings } = await setup(t)
  await store.installFromDir(fixture)
  for (const [id, raw] of [
    ['bad-json', '{broken'],
    ['bad-schema', '{"id":"bad-schema"}'],
    ['wrong-id', '{"id":"another-id","name":"错误目录","version":"1"}'],
    ['missing-manifest', undefined],
  ]) {
    const dir = join(store.pluginsDir(), id!)
    await mkdir(dir)
    if (raw !== undefined) await writeFile(join(dir, 'plugin.json'), raw)
  }
  assert.deepEqual(
    (await store.list()).map((plugin) => plugin.manifest.id),
    ['acme-tools'],
  )
  assert.equal(warnings.length, 4)
  for (const id of ['bad-json', 'bad-schema', 'wrong-id', 'missing-manifest']) assert.ok(warnings.some((warning) => warning.includes(id)))
  await assert.rejects(store.get('bad-json'), /JSON/)
})

test('无效来源校验在替换前完成，拒绝路径穿越和目录自我覆盖', async (t) => {
  const { root, store } = await setup(t)
  const installed = await store.installFromDir(fixture)
  const source = join(root, 'source')
  await mkdir(source)
  await writeFile(join(source, 'plugin.json'), '{"id":"acme-tools"}')
  await assert.rejects(store.installFromDir(source, { replace: true }), /不合法/)
  await assert.rejects(store.installFromDir(installed.dir, { replace: true }), /不能重叠/)
  const nested = join(installed.dir, 'nested')
  await cp(fixture, nested, { recursive: true })
  await assert.rejects(store.installFromDir(nested, { replace: true }), /不能重叠/)
  await writeFile(join(root, 'plugin.json'), await readFile(join(fixture, 'plugin.json')))
  await assert.rejects(store.installFromDir(root, { replace: true }), /不能重叠/)
  assert.deepEqual(await store.get('acme-tools'), installed)
  assert.equal(await store.get('../outside'), undefined)
  await assert.rejects(store.remove('../outside'), /不合法/)
  await assert.rejects(store.setEnabled('../outside', false), /不存在/)
  await writeFile(join(source, 'plugin.json'), '{"id":"../outside","name":"坏插件","version":"1"}')
  await assert.rejects(store.installFromDir(source), /不合法/)
})

test('手工放入的插件用清单 mtime 作为安装时间', async (t) => {
  const { store } = await setup(t)
  const dir = join(store.pluginsDir(), 'acme-tools')
  await cp(fixture, dir, { recursive: true })
  assert.equal((await store.get('acme-tools'))?.installedAt, (await stat(join(dir, 'plugin.json'))).mtime.toISOString())
})

test('损坏的启停状态不会被静默覆盖或退回启用', async (t) => {
  const { store } = await setup(t)
  const installed = await store.installFromDir(fixture)
  const stateFile = join(store.pluginsDir(), 'state.json')
  await writeFile(stateFile, '{broken')
  await assert.rejects(store.get('acme-tools'), /state.json/)
  await assert.rejects(store.setEnabled('acme-tools', true), /state.json/)
  await assert.rejects(store.installFromDir(fixture, { replace: true }), /state.json/)
  await assert.rejects(store.remove('acme-tools'), /state.json/)
  assert.ok((await stat(join(installed.dir, 'plugin.json'))).isFile())
  assert.equal(await readFile(stateFile, 'utf8'), '{broken')
})
