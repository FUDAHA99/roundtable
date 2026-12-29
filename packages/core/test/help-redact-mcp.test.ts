import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { composeAnswerInstruction, detectHelpRequest, HELP_MARKER } from '../src/executor/help.js'
import { claudeMcpArgs, codexMcpArgs, McpError, mcpKey, McpStore, resolveSecretRefs, secretRefsOf } from '../src/executor/mcp.js'
import { createRedactor, redactEvent } from '../src/executor/redact.js'
import { buildTaskPrompt } from '../src/executor/brief.js'
import type { Task } from '../src/executor/types.js'
import type { Room } from '../src/engine/types.js'

test('求助标记：识别中英文括号与冒号变体，取出问题；普通总结不算；任务说明里带着协议', () => {
  assert.equal(detectHelpRequest(`${HELP_MARKER}\n1. 用哪个数据库？\n2. 需要 Stripe 密钥`), '1. 用哪个数据库？\n2. 需要 Stripe 密钥')
  assert.equal(detectHelpRequest('  [需要你回答]：要不要保留旧接口？'), '要不要保留旧接口？')
  assert.equal(detectHelpRequest('【需要你回答】'), '（agent 没有写出具体问题）')
  assert.equal(detectHelpRequest('改了三个文件，测试通过。'), undefined)
  assert.equal(detectHelpRequest('文中提到【需要你回答】但不在开头'), undefined)
  assert.equal(detectHelpRequest(undefined), undefined)
  const inst = composeAnswerInstruction('1. 用哪个库？', '用 Postgres')
  assert.match(inst, /上次停下来提出了以下问题：\n1\. 用哪个库？\n\n我的回答：\n用 Postgres/)
  const task: Task = {
    id: 't',
    roomId: 'r',
    title: 'x',
    description: '',
    executor: 'codex',
    policy: 'sandbox',
    status: 'queued',
    inPlace: false,
    runs: [],
    createdAt: 'a',
    updatedAt: 'a',
  }
  const room: Room = {
    id: 'r',
    title: '会',
    topic: '',
    personaIds: [],
    mode: 'round_robin',
    budget: { maxSteps: 1, maxStepsPerPersona: 1, rounds: 1, contextChars: 1000 },
    status: 'idle',
    createdAt: 'a',
    updatedAt: 'a',
  }
  assert.match(buildTaskPrompt({ task, room }), /以 【需要你回答】 开头，逐条列出问题/)
})

test('脱敏：只替换长度 ≥ 8 的值，长的先替换；事件三个文本字段都处理', () => {
  const redact = createRedactor(['supersecret123', 'short', 'supersecret123-extended'])
  assert.equal(redact('token=supersecret123-extended and supersecret123 and short'), 'token=*** and *** and short')
  assert.equal(createRedactor([])('nothing'), 'nothing')
  const ev = redactEvent({ type: 'tool_use' as const, text: 'x supersecret123', input: 'curl -H supersecret123', output: 'ok' }, redact)
  assert.deepEqual(ev, { type: 'tool_use', text: 'x ***', input: 'curl -H ***', output: 'ok' })
})

test('MCP：$secret 解引用与缺失报错；Claude 与 Codex 的参数形状；键名清洗', () => {
  assert.deepEqual(resolveSecretRefs({ A: 'plain', B: '$secret:DB_URL' }, { DB_URL: 'postgres://x' }), { A: 'plain', B: 'postgres://x' })
  assert.throws(() => resolveSecretRefs({ B: '$secret:DB_URL', C: '$secret:TOKEN' }, {}), /缺少密钥：DB_URL, TOKEN/)
  assert.deepEqual(secretRefsOf([{ env: { A: '$secret:Z', B: '$secret:A' } }, { env: { C: '$secret:A' } }]), ['A', 'Z'])

  const servers = [{ id: 's1', name: '公司数据库', command: 'npx', args: ['-y', '@acme/db-mcp'], env: { DB_URL: 'postgres://x' } }]
  const claude = claudeMcpArgs(servers)
  assert.equal(claude[0], '--mcp-config')
  assert.deepEqual(JSON.parse(claude[1]!), {
    mcpServers: { mcp_s1: { command: 'npx', args: ['-y', '@acme/db-mcp'], env: { DB_URL: 'postgres://x' } } },
  })
  assert.equal(claude[2], '--strict-mcp-config')
  assert.deepEqual(claudeMcpArgs([]), [])

  const codex = codexMcpArgs([{ ...servers[0]!, name: 'db-tools' }])
  assert.deepEqual(codex, [
    '-c',
    'mcp_servers.db-tools.command="npx"',
    '-c',
    'mcp_servers.db-tools.args=["-y","@acme/db-mcp"]',
    '-c',
    'mcp_servers.db-tools.env={DB_URL="postgres://x"}',
  ])
  assert.equal(mcpKey({ id: 'x1', name: 'My Server!' }), 'My_Server')
  assert.equal(mcpKey({ id: 'x1', name: '数据库' }), 'mcp_x1')
})

test('McpStore：增改删、插件提供的不可删、解出启用项', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rt-mcp-'))
  let n = 0
  const store = new McpStore(dir, { newId: () => `m${++n}`, now: () => new Date('2026-09-30T00:00:00Z') })
  assert.deepEqual(await store.list(), [])
  const a = await store.create({ name: '数据库', command: 'npx', args: ['-y', 'db'], env: { DB_URL: '$secret:DB_URL' } })
  assert.equal(a.id, 'm1')
  assert.equal(a.enabled, true)
  const b = await store.create({ name: '插件的', command: 'node', args: [] }, { kind: 'plugin', pluginId: 'acme' })
  await assert.rejects(store.create({ name: '', command: 'x' }), (e: McpError) => e.code === 'invalid_input')
  await assert.rejects(store.create({ name: 'x', command: 'x', env: { 'bad-name': 'v' } }), (e: McpError) => e.code === 'invalid_input')

  const upd = await store.update(a.id, { enabled: false, args: ['-y', 'db2'] })
  assert.equal(upd.enabled, false)
  assert.deepEqual(upd.args, ['-y', 'db2'])
  assert.deepEqual(await store.resolved({ DB_URL: 'postgres://x' }), [
    { id: 'm2', name: '插件的', transport: 'stdio', command: 'node', args: [], env: {} },
  ])
  await store.update(a.id, { enabled: true })
  await assert.rejects(store.resolved({}), /缺少密钥：DB_URL/)
  assert.equal((await store.resolved({ DB_URL: 'p' })).length, 2)

  await assert.rejects(store.remove(b.id), (e: McpError) => e.code === 'plugin_managed')
  await store.remove(a.id)
  await assert.rejects(store.remove(a.id), (e: McpError) => e.code === 'not_found')
  assert.equal((await store.list()).length, 1)
})
