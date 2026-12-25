import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig, resolveAgent } from '../src/config.js'

const good = {
  llm: { baseUrl: 'http://localhost:20128/v1', model: 'cc/claude-sonnet-4-6' },
  multica: { projectId: 'p1', roleToAgent: { Engineer: 'codex-dev' }, defaultAgent: 'pm-agent' },
}

test('loadConfig 读取并补默认值', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rt-'))
  const file = join(dir, 'c.json')
  await writeFile(file, JSON.stringify(good))
  const cfg = await loadConfig(file)
  assert.equal(cfg.multica.bin, 'multica')
  assert.equal(cfg.sessionsDir, 'sessions')
  assert.equal(cfg.llm.apiKeyEnv, 'ROUNDTABLE_LLM_KEY')
})

test('loadConfig 缺 defaultAgent 时报错指明字段', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rt-'))
  const file = join(dir, 'c.json')
  await writeFile(file, JSON.stringify({ ...good, multica: { projectId: 'p1' } }))
  await assert.rejects(loadConfig(file), /defaultAgent/)
})

test('resolveAgent 不区分大小写，找不到用默认', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rt-'))
  const file = join(dir, 'c.json')
  await writeFile(file, JSON.stringify(good))
  const cfg = await loadConfig(file)
  assert.equal(resolveAgent(cfg, 'engineer'), 'codex-dev')
  assert.equal(resolveAgent(cfg, 'designer'), 'pm-agent')
})

test('loadConfig 对 JSON 语法错误不提示复制示例', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rt-'))
  const file = join(dir, 'c.json')
  await writeFile(file, '{oops')
  await assert.rejects(loadConfig(file), (e: Error) => /不是合法 JSON/.test(e.message) && !/example/.test(e.message))
})

test('loadConfig 透传 llm.temperature，越界报错', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rt-'))
  const file = join(dir, 'c.json')
  await writeFile(file, JSON.stringify({ ...good, llm: { ...good.llm, temperature: 1 } }))
  assert.equal((await loadConfig(file)).llm.temperature, 1)
  await writeFile(file, JSON.stringify(good))
  assert.equal('temperature' in (await loadConfig(file)).llm, false)
  await writeFile(file, JSON.stringify({ ...good, llm: { ...good.llm, temperature: 3 } }))
  await assert.rejects(loadConfig(file), /temperature/)
})
