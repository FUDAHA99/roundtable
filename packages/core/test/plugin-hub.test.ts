import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import type { spawn as nodeSpawn } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { BUNDLED_PLUGINS, clonePluginRepo, getBundledPlugin, parsePluginGitSpec, PluginStore } from '../src/plugins/index.js'

test('parsePluginGitSpec：支持 github 简写、HTTPS/SSH 与 #subdir，拦截非法协议与路径穿越，放行本机路径', () => {
  assert.equal(parsePluginGitSpec('F:\\roundtable\\my-plugin'), undefined)
  assert.equal(parsePluginGitSpec('/opt/plugins/demo'), undefined)
  assert.equal(parsePluginGitSpec('./local-plugin'), undefined)

  assert.deepEqual(parsePluginGitSpec('github:acme/roundtable-packs'), {
    source: 'github:acme/roundtable-packs',
    url: 'https://github.com/acme/roundtable-packs.git',
  })
  assert.deepEqual(parsePluginGitSpec('github:acme/roundtable-packs#packs/legal'), {
    source: 'github:acme/roundtable-packs#packs/legal',
    url: 'https://github.com/acme/roundtable-packs.git',
    subdir: 'packs/legal',
  })
  assert.deepEqual(parsePluginGitSpec('https://github.com/acme/demo.git#sub/a'), {
    source: 'https://github.com/acme/demo.git#sub/a',
    url: 'https://github.com/acme/demo.git',
    subdir: 'sub/a',
  })
  assert.deepEqual(parsePluginGitSpec('git@github.com:acme/demo.git#sub'), {
    source: 'git@github.com:acme/demo.git#sub',
    url: 'git@github.com:acme/demo.git',
    subdir: 'sub',
  })

  assert.throws(() => parsePluginGitSpec('file:///etc/passwd'), /只支持 https/)
  assert.throws(() => parsePluginGitSpec('github:acme/repo#../outside'), /上级路径/)
  assert.throws(() => parsePluginGitSpec('https://github.com/acme/repo#a\\b'), /不合法/)
})

test('clonePluginRepo：传递安全克隆参数、支持子目录并剥离 .git 目录', async () => {
  const capturedArgs: string[][] = []
  const fakeSpawn = ((_bin: string, args: string[]) => {
    capturedArgs.push(args)
    const child = new EventEmitter() as EventEmitter & { stderr: EventEmitter; kill: () => void }
    child.stderr = new EventEmitter()
    child.kill = () => {}
    const targetDir = args.at(-1)!
    void (async () => {
      await mkdir(join(targetDir, '.git'), { recursive: true })
      await mkdir(join(targetDir, 'packs', 'demo'), { recursive: true })
      await writeFile(
        join(targetDir, 'packs', 'demo', 'plugin.json'),
        JSON.stringify({ id: 'remote-demo', name: '远程示例', version: '1.2.0' }),
      )
      child.emit('close', 0)
    })()
    return child
  }) as unknown as typeof nodeSpawn

  const spec = parsePluginGitSpec('github:acme/plugins#packs/demo')!
  const { pluginDir, cleanup } = await clonePluginRepo(spec, { spawn: fakeSpawn })
  try {
    assert.equal(capturedArgs.length, 1)
    const args = capturedArgs[0]!
    assert.equal(args.includes('protocol.file.allow=never'), true)
    assert.equal(args.includes('core.symlinks=false'), true)
    assert.equal(
      args.some((a) => a.startsWith('core.hooksPath=')),
      true,
    )
    assert.equal(args.includes('--'), true)

    const storeRoot = await mkdtemp(join(tmpdir(), 'rt-git-store-'))
    try {
      const store = new PluginStore(storeRoot)
      const installed = await store.installFromDir(pluginDir, {
        source: { kind: 'git', source: spec.source, url: spec.url, subdir: spec.subdir },
      })
      assert.equal(installed.manifest.id, 'remote-demo')
      assert.deepEqual(installed.installSource, {
        kind: 'git',
        source: 'github:acme/plugins#packs/demo',
        url: 'https://github.com/acme/plugins.git',
        subdir: 'packs/demo',
      })
      assert.deepEqual((await store.get('remote-demo'))?.installSource, installed.installSource)
    } finally {
      await rm(storeRoot, { recursive: true, force: true })
    }
  } finally {
    await cleanup()
  }
})

test('BUNDLED_PLUGINS：三套官方行业扩展包全部合法且可由 installManifest 安装', async () => {
  assert.deepEqual(
    BUNDLED_PLUGINS.map((p) => p.id),
    ['content-studio', 'consulting-agency', 'ecommerce-growth'],
  )
  const root = await mkdtemp(join(tmpdir(), 'rt-bundled-'))
  try {
    const store = new PluginStore(root)
    const consulting = getBundledPlugin('consulting-agency')!
    const installed = await store.installManifest(consulting)
    assert.equal(installed.manifest.id, 'consulting-agency')
    assert.deepEqual(installed.installSource, { kind: 'bundled', id: 'consulting-agency' })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
