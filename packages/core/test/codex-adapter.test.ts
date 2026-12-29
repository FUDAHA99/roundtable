import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { codexAdapter } from '../src/executor/adapters/codex.js'
import { oneLine, type BuildCommandInput, type ParseState } from '../src/executor/adapter.js'
import { TaskSchema, type RunEvent } from '../src/executor/types.js'

const input: BuildCommandInput = {
  task: TaskSchema.parse({
    id: 't1',
    roomId: 'r1',
    title: '创建文件',
    executor: 'codex',
    status: 'queued',
    createdAt: '2026-09-30T00:00:00Z',
    updatedAt: '2026-09-30T00:00:00Z',
  }),
  cwd: 'C:/工作区/round table',
  prompt: '创建 hello.txt\n写入你好，圆桌。',
  policy: 'sandbox',
  lastMessageFile: 'C:/运行记录/last message.txt',
}
const entry = { bin: 'node', args: ['C:/编码工具/codex.mjs'] }

test('Codex sandbox 命令精确保留入口、路径和 stdin', () => {
  assert.equal(codexAdapter.id, 'codex')
  assert.deepEqual(codexAdapter.buildCommand(input, entry), {
    bin: 'node',
    args: [
      'C:/编码工具/codex.mjs',
      'exec',
      '-',
      '-C',
      input.cwd,
      '--json',
      '-o',
      input.lastMessageFile,
      '--skip-git-repo-check',
      '-s',
      'workspace-write',
    ],
    stdin: input.prompt,
  })
  assert.deepEqual(entry.args, ['C:/编码工具/codex.mjs'])
})

test('Codex full 命令包含指定模型', () => {
  assert.deepEqual(codexAdapter.buildCommand({ ...input, policy: 'full', model: 'test-model' }, { bin: 'codex', args: [] }), {
    bin: 'codex',
    args: [
      'exec',
      '-',
      '-C',
      input.cwd,
      '--json',
      '-o',
      input.lastMessageFile,
      '--skip-git-repo-check',
      '-s',
      'danger-full-access',
      '-m',
      'test-model',
    ],
    stdin: input.prompt,
  })
})

test('Codex sandbox 续跑把目录和权限放在 resume 前，保留模型和 stdin', () => {
  assert.deepEqual(codexAdapter.buildCommand({ ...input, model: 'test-model', resume: { agentSessionId: 'thread-1' } }, entry), {
    bin: 'node',
    args: [
      'C:/编码工具/codex.mjs',
      'exec',
      '-C',
      input.cwd,
      '-s',
      'workspace-write',
      'resume',
      'thread-1',
      '-',
      '--json',
      '-o',
      input.lastMessageFile,
      '--skip-git-repo-check',
      '-m',
      'test-model',
    ],
    stdin: input.prompt,
  })
})

test('Codex full 续跑精确保留权限和会话 id', () => {
  assert.deepEqual(codexAdapter.buildCommand({ ...input, policy: 'full', resume: { agentSessionId: 'thread-2' } }, entry), {
    bin: 'node',
    args: [
      'C:/编码工具/codex.mjs',
      'exec',
      '-C',
      input.cwd,
      '-s',
      'danger-full-access',
      'resume',
      'thread-2',
      '-',
      '--json',
      '-o',
      input.lastMessageFile,
      '--skip-git-repo-check',
    ],
    stdin: input.prompt,
  })
})

test('Codex 真实八行夹具解析无 raw，最后的文本与消息文件一致', async () => {
  const fixture = await readFile(new URL('./fixtures/executors/codex-hello.jsonl', import.meta.url), 'utf8')
  const lastMessage = await readFile(new URL('./fixtures/executors/codex-hello.last.txt', import.meta.url), 'utf8')
  const lines = fixture.trim().split(/\r?\n/)
  assert.equal(lines.length, 8)
  const state: ParseState = {}
  const events = lines.flatMap((line) => codexAdapter.parseLine(line, state))
  assert.deepEqual(events, [
    { type: 'error', text: JSON.parse(lines[2]).item.message },
    { type: 'text', text: '我会在当前目录创建 hello.txt，写入指定的一行内容。\n' },
    { type: 'tool_use', tool: 'command', input: oneLine(JSON.parse(lines[5]).item.command) },
    { type: 'tool_result', tool: 'command', output: '你好，圆桌。' },
    { type: 'text', text: lastMessage.trim() },
  ])
  assert.ok(events.every((event) => event.type !== 'raw'))
  assert.equal(state.agentSessionId, JSON.parse(lines[0]).thread_id)
  assert.deepEqual(state.usage, JSON.parse(lines[7]).usage)
})

test('Codex 空行忽略，非 JSON、未知事件和未知形状保留 raw', () => {
  for (const line of ['', ' \t\r']) assert.deepEqual(codexAdapter.parseLine(line, {}), [])
  for (const line of [
    'warning: 普通输出',
    'null',
    '42',
    '[]',
    '{}',
    '{"type":"future.event"}',
    '{"type":"item.completed"}',
    '{"type":"item.completed","item":{"type":"future.item"}}',
    '{"type":"item.completed","item":{"type":"message","content":[]}}',
    '{"type":"item.completed","item":{"type":"command_execution"}}',
  ]) {
    assert.deepEqual(codexAdapter.parseLine(line, {}), [{ type: 'raw', text: line }])
  }
})

test('Codex 顶层错误保留消息，忽略思考和生命周期事件', () => {
  assert.deepEqual(codexAdapter.parseLine('{"type":"error","message":"执行失败"}', {}), [{ type: 'error', text: '执行失败' }])
  for (const event of [
    { type: 'turn.started' },
    { type: 'item.started' },
    { type: 'item.completed', item: { type: 'reasoning', text: '内部思考' } },
  ])
    assert.deepEqual(codexAdapter.parseLine(JSON.stringify(event), {}), [])
  const state: ParseState = { usage: { input_tokens: 1 } }
  assert.deepEqual(codexAdapter.parseLine('{"type":"turn.completed"}', state), [])
  assert.deepEqual(state.usage, { input_tokens: 1 })
})

test('Codex 文本兼容 message/content，优先 text 并保留空文本', () => {
  for (const item of [
    { type: 'message', content: '兼容消息' },
    { type: 'agent_message', text: '兼容消息', content: '忽略' },
    { type: 'message', text: null, content: '兼容消息' },
  ])
    assert.deepEqual(codexAdapter.parseLine(JSON.stringify({ type: 'item.completed', item }), {}), [{ type: 'text', text: '兼容消息' }])
  assert.deepEqual(codexAdapter.parseLine('{"type":"item.completed","item":{"type":"agent_message","text":"","content":"忽略"}}', {}), [
    { type: 'text', text: '' },
  ])
})

test('Codex 命令输出兼容 output，保留空输出且没有输出时不添加结果', () => {
  const parse = (fields: Record<string, unknown>) =>
    codexAdapter.parseLine(
      JSON.stringify({
        type: 'item.completed',
        item: { type: 'command_execution', command: 'echo\n  你好', ...fields },
      }),
      {},
    )
  const tool = { type: 'tool_use', tool: 'command', input: 'echo 你好' }
  assert.deepEqual(parse({ output: '  第一行\n第二行  ' }), [tool, { type: 'tool_result', tool: 'command', output: '第一行 第二行' }])
  assert.deepEqual(parse({ aggregated_output: '', output: '忽略' }), [tool, { type: 'tool_result', tool: 'command', output: '' }])
  assert.deepEqual(parse({}), [tool])
  assert.deepEqual(parse({ output: '字'.repeat(301) }), [tool, { type: 'tool_result', tool: 'command', output: '字'.repeat(300) + '…' }])
})

test('Codex 文件变更只展示路径列表', () => {
  const line = JSON.stringify({
    type: 'item.completed',
    item: {
      type: 'file_change',
      changes: [
        { path: 'src/你好.ts', kind: 'add' },
        { path: 'hello.txt', kind: 'update' },
      ],
    },
  })
  assert.deepEqual(codexAdapter.parseLine(line, {}), [{ type: 'tool_use', tool: 'file_change', input: '["src/你好.ts","hello.txt"]' }])
})

const events: RunEvent[] = [
  { seq: 1, at: '2026-09-30T00:00:00Z', type: 'text', text: '第一条文本' },
  { seq: 2, at: '2026-09-30T00:00:01Z', type: 'text', text: '最后一条文本' },
  { seq: 3, at: '2026-09-30T00:00:02Z', type: 'error', text: '末尾错误' },
]

test('Codex finalize 优先读并 trim 最后消息文件，保留会话 id', async () => {
  const result = await codexAdapter.finalize({
    events,
    state: { agentSessionId: 'thread-1' },
    lastMessageFile: input.lastMessageFile,
    readFile: async (path) => {
      assert.equal(path, input.lastMessageFile)
      return ' \n 文件里的总结\r\n '
    },
  })
  assert.deepEqual(result, { summary: '文件里的总结', agentSessionId: 'thread-1' })
})

test('Codex finalize 文件不存在时回退最后一条文本，不修改事件顺序', async () => {
  const result = await codexAdapter.finalize({
    events,
    state: { agentSessionId: 'thread-2' },
    lastMessageFile: fileURLToPath(new URL('./fixtures/executors/codex-missing.last.txt', import.meta.url)),
    readFile: (path) => readFile(path, 'utf8'),
  })
  assert.deepEqual(result, { summary: '最后一条文本', agentSessionId: 'thread-2' })
  assert.deepEqual(
    events.map((event) => event.seq),
    [1, 2, 3],
  )
})

test('Codex finalize 可读取的空文件优先，无文件和文本时返回空总结', async () => {
  assert.deepEqual(
    await codexAdapter.finalize({
      events,
      state: {},
      lastMessageFile: input.lastMessageFile,
      readFile: async () => ' \n ',
    }),
    { summary: '', agentSessionId: undefined },
  )
  assert.deepEqual(
    await codexAdapter.finalize({
      events: [],
      state: {},
      lastMessageFile: input.lastMessageFile,
      readFile: async () => {
        throw new Error('文件无法读取')
      },
    }),
    { summary: '', agentSessionId: undefined },
  )
})
