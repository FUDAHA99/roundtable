import { test } from 'node:test'
import assert from 'node:assert/strict'
import { locateOnPath } from '../src/executor/detect.js'

test('Windows 按分号分隔 PATH，返回第二个目录中的可执行文件', async () => {
  const checked: string[] = []
  const result = await locateOnPath('codex', {
    platform: 'win32',
    env: { PATH: 'C:\\missing;D:\\agents' },
    fileExists: async (candidate) => {
      checked.push(candidate)
      return candidate === 'D:\\agents\\codex.EXE'
    },
  })
  assert.equal(result, 'D:\\agents\\codex.EXE')
  assert.deepEqual(checked, [
    'C:\\missing\\codex.COM',
    'C:\\missing\\codex.EXE',
    'C:\\missing\\codex.BAT',
    'C:\\missing\\codex.CMD',
    'D:\\agents\\codex.COM',
    'D:\\agents\\codex.EXE',
  ])
})

test('Windows 优先遍历 PATH 目录，再按默认 PATHEXT 顺序查找', async () => {
  const checked: string[] = []
  const existing = new Set(['C:\\first\\x.CMD', 'D:\\second\\x.COM'])
  const result = await locateOnPath('x', {
    platform: 'win32',
    env: { PATH: 'C:\\first;D:\\second' },
    fileExists: async (candidate) => {
      checked.push(candidate)
      return existing.has(candidate)
    },
  })
  assert.equal(result, 'C:\\first\\x.CMD')
  assert.deepEqual(checked, [
    'C:\\first\\x.COM',
    'C:\\first\\x.EXE',
    'C:\\first\\x.BAT',
    'C:\\first\\x.CMD',
  ])
})

test('Windows 同目录同时存在 EXE 和 CMD 时默认优先返回 EXE', async () => {
  const checked: string[] = []
  const existing = new Set(['C:\\agents\\x.EXE', 'C:\\agents\\x.CMD'])
  const result = await locateOnPath('x', {
    platform: 'win32',
    env: { PATH: 'C:\\agents' },
    fileExists: async (candidate) => {
      checked.push(candidate)
      return existing.has(candidate)
    },
  })
  assert.equal(result, 'C:\\agents\\x.EXE')
  assert.deepEqual(checked, ['C:\\agents\\x.COM', 'C:\\agents\\x.EXE'])
})

test('Windows 自定义 PATHEXT 决定扩展名与查找顺序', async () => {
  const checked: string[] = []
  const existing = new Set(['C:\\agents\\x.cmd', 'C:\\agents\\x.exe'])
  const result = await locateOnPath('x', {
    platform: 'win32',
    env: { PATH: 'C:\\agents', PATHEXT: '.custom;.cmd;.exe' },
    fileExists: async (candidate) => {
      checked.push(candidate)
      return existing.has(candidate)
    },
  })
  assert.equal(result, 'C:\\agents\\x.cmd')
  assert.deepEqual(checked, ['C:\\agents\\x.custom', 'C:\\agents\\x.cmd'])
})

test('Windows 不检查无扩展名的文件', async () => {
  const checked: string[] = []
  const result = await locateOnPath('codex', {
    platform: 'win32',
    env: { PATH: 'C:\\agents' },
    fileExists: async (candidate) => {
      checked.push(candidate)
      return candidate === 'C:\\agents\\codex'
    },
  })
  assert.equal(result, undefined)
  assert.deepEqual(checked, [
    'C:\\agents\\codex.COM',
    'C:\\agents\\codex.EXE',
    'C:\\agents\\codex.BAT',
    'C:\\agents\\codex.CMD',
  ])
})

for (const key of ['PATH', 'Path', 'path']) {
  test(`Windows 接受 ${key} 环境变量`, async () => {
    const result = await locateOnPath('codex', {
      platform: 'win32',
      env: { [key]: 'C:\\agents', PATHEXT: '.EXE' },
      fileExists: async (candidate) => candidate === 'C:\\agents\\codex.EXE',
    })
    assert.equal(result, 'C:\\agents\\codex.EXE')
  })
}

test('Windows 中文用户目录原样保留在查找结果中', async () => {
  const checked: string[] = []
  const result = await locateOnPath('codex', {
    platform: 'win32',
    env: { PATH: 'C:\\Users\\张明\\.local\\bin', PATHEXT: '.EXE' },
    fileExists: async (candidate) => {
      checked.push(candidate)
      return candidate === 'C:\\Users\\张明\\.local\\bin\\codex.EXE'
    },
  })
  assert.equal(result, 'C:\\Users\\张明\\.local\\bin\\codex.EXE')
  assert.deepEqual(checked, ['C:\\Users\\张明\\.local\\bin\\codex.EXE'])
})

test('非 Windows 直接拼接目录和文件名，不附加 PATHEXT', async () => {
  const checked: string[] = []
  const result = await locateOnPath('codex', {
    platform: 'linux',
    env: { PATH: '/opt/agents/', PATHEXT: '.EXE;.CMD' },
    fileExists: async (candidate) => {
      checked.push(candidate)
      return candidate === '/opt/agents/codex'
    },
  })
  assert.equal(result, '/opt/agents/codex')
  assert.deepEqual(checked, ['/opt/agents/codex'])
})

test('非 Windows 按冒号分隔 PATH，找到第一个文件后停止查找', async () => {
  const checked: string[] = []
  const result = await locateOnPath('codex', {
    platform: 'darwin',
    env: { PATH: '/missing:/usr/local/bin:/ignored' },
    fileExists: async (candidate) => {
      checked.push(candidate)
      return candidate === '/usr/local/bin/codex' || candidate === '/ignored/codex'
    },
  })
  assert.equal(result, '/usr/local/bin/codex')
  assert.deepEqual(checked, ['/missing/codex', '/usr/local/bin/codex'])
})

test('非 Windows 所有目录都找不到文件时返回 undefined', async () => {
  const checked: string[] = []
  const result = await locateOnPath('codex', {
    platform: 'linux',
    env: { PATH: '/opt/agents:/usr/local/bin' },
    fileExists: async (candidate) => {
      checked.push(candidate)
      return false
    },
  })
  assert.equal(result, undefined)
  assert.deepEqual(checked, ['/opt/agents/codex', '/usr/local/bin/codex'])
})

for (const platform of ['win32', 'linux'] as const) {
  test(`${platform} 空 PATH 返回 undefined 且不检查文件`, async () => {
    const checked: string[] = []
    const result = await locateOnPath('codex', {
      platform,
      env: { PATH: '' },
      fileExists: async (candidate) => {
        checked.push(candidate)
        return true
      },
    })
    assert.equal(result, undefined)
    assert.deepEqual(checked, [])
  })
}
