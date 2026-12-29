import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { opencodeAdapter } from '../src/executor/adapters/opencode.js'
import { oneLine, type BuildCommandInput, type ParseState } from '../src/executor/adapter.js'
import { TaskSchema, type RunEvent } from '../src/executor/types.js'

const input: BuildCommandInput = {
  task: TaskSchema.parse({
    id: 't1',
    roomId: 'r1',
    title: '创建文件',
    executor: 'opencode',
    status: 'queued',
    createdAt: '2026-09-30T00:00:00Z',
    updatedAt: '2026-09-30T00:00:00Z',
  }),
  cwd: 'C:/工作区/round table',
  prompt: '创建 hello.txt\n写入你好，圆桌。',
  policy: 'sandbox',
  lastMessageFile: 'C:/运行记录/last message.txt',
}
const entry = { bin: 'node', args: ['C:/编码工具/opencode.mjs'] }

test('OpenCode sandbox 命令保留入口、目录、提示词和 stdin', () => {
  assert.equal(opencodeAdapter.id, 'opencode')
  assert.deepEqual(opencodeAdapter.buildCommand(input, entry), {
    bin: 'node',
    args: ['C:/编码工具/opencode.mjs', 'run', '--format', 'json', '--dir', input.cwd, '--auto', input.prompt],
    stdin: input.prompt,
  })
  assert.deepEqual(entry.args, ['C:/编码工具/opencode.mjs'])
})

test('OpenCode full 命令同样使用 auto，包含指定模型', () => {
  assert.deepEqual(opencodeAdapter.buildCommand({ ...input, policy: 'full', model: 'provider/model' }, { bin: 'opencode', args: [] }), {
    bin: 'opencode',
    args: ['run', '--format', 'json', '--dir', input.cwd, '--auto', '--model', 'provider/model', input.prompt],
    stdin: input.prompt,
  })
})

test('OpenCode 两档续跑精确保留模型和会话，提示词放在最后', () => {
  for (const policy of ['sandbox', 'full'] as const) {
    assert.deepEqual(
      opencodeAdapter.buildCommand({ ...input, policy, model: 'provider/model', resume: { agentSessionId: 'session-1' } }, entry),
      {
        bin: 'node',
        args: [
          'C:/编码工具/opencode.mjs',
          'run',
          '--format',
          'json',
          '--dir',
          input.cwd,
          '--auto',
          '--model',
          'provider/model',
          '-s',
          'session-1',
          input.prompt,
        ],
        stdin: input.prompt,
      },
    )
  }
})

test('OpenCode 真实七行夹具解析无 raw，最后完整文本作为总结', async () => {
  const fixture = await readFile(new URL('./fixtures/executors/opencode-hello.jsonl', import.meta.url), 'utf8')
  const lines = fixture.trim().split(/\r?\n/)
  assert.equal(lines.length, 7)
  const state: ParseState = {}
  const events = lines.flatMap((line) => opencodeAdapter.parseLine(line, state))
  assert.deepEqual(events, [
    { type: 'text', text: JSON.parse(lines[1]).part.text },
    { type: 'tool_use', tool: 'write', input: oneLine(JSON.parse(lines[2]).part.state.input) },
    { type: 'tool_result', tool: 'write', output: 'Wrote file successfully.' },
    { type: 'text', text: JSON.parse(lines[5]).part.text },
  ])
  assert.ok(events.every((event) => event.type !== 'raw'))
  assert.equal(state.agentSessionId, JSON.parse(lines[0]).sessionID)
  assert.deepEqual(
    await opencodeAdapter.finalize({
      events: events.map((event, index) => ({ ...event, seq: index + 1, at: '2026-09-30T00:00:00Z' })),
      state,
      lastMessageFile: input.lastMessageFile,
      readFile: async () => {
        throw new Error('不应读取消息文件')
      },
    }),
    { summary: JSON.parse(lines[5]).part.text, agentSessionId: JSON.parse(lines[0]).sessionID },
  )
})

test('OpenCode 文本缺少结束时间时标为 partial，完成时保留空文本', () => {
  for (const part of [{ text: '生成中' }, { text: '生成中', time: { start: 1 } }]) {
    assert.deepEqual(opencodeAdapter.parseLine(JSON.stringify({ type: 'text', part }), {}), [
      { type: 'text', text: '生成中', partial: true },
    ])
  }
  assert.deepEqual(opencodeAdapter.parseLine('{"type":"text","part":{"text":"","time":{"end":0}}}', {}), [{ type: 'text', text: '' }])
})

test('OpenCode 只为已完成且带输出的工具事件补结果，保留空输出', () => {
  const parse = (state?: Record<string, unknown>) =>
    opencodeAdapter.parseLine(
      JSON.stringify({
        type: 'tool_use',
        part: { tool: 'write', state },
      }),
      {},
    )
  assert.deepEqual(parse(), [{ type: 'tool_use', tool: 'write', input: '' }])
  for (const state of [
    { status: 'running', input: '第一行\n 第二行', output: '尚未完成' },
    { status: 'completed', input: '第一行\n 第二行' },
  ])
    assert.deepEqual(parse(state), [{ type: 'tool_use', tool: 'write', input: '第一行 第二行' }])
  assert.deepEqual(parse({ status: 'completed', input: {}, output: '' }), [
    { type: 'tool_use', tool: 'write', input: '{}' },
    { type: 'tool_result', tool: 'write', output: '' },
  ])
  assert.deepEqual(parse({ status: 'completed', output: ' 第一行\n第二行 ' }), [
    { type: 'tool_use', tool: 'write', input: '' },
    { type: 'tool_result', tool: 'write', output: '第一行 第二行' },
  ])
})

test('OpenCode 任意对象事件记住首个会话 id，忽略步骤生命周期', () => {
  const state: ParseState = {}
  for (const event of [
    { type: 'step_start' },
    { type: 'step_finish', sessionID: 'session-1' },
    { type: 'step_start', sessionID: 'session-2' },
  ])
    assert.deepEqual(opencodeAdapter.parseLine(JSON.stringify(event), state), [])
  assert.equal(state.agentSessionId, 'session-1')
  const unknownState: ParseState = {}
  opencodeAdapter.parseLine('{"type":"future.event","sessionID":"session-3"}', unknownState)
  assert.equal(unknownState.agentSessionId, 'session-3')
})

test('OpenCode 错误提取嵌套或顶层消息', () => {
  for (const fields of [
    { error: { name: 'UnknownError', data: { message: '执行失败' } } },
    { error: { message: '执行失败' } },
    { message: '执行失败' },
    { error: '执行失败' },
  ])
    assert.deepEqual(opencodeAdapter.parseLine(JSON.stringify({ type: 'error', ...fields }), {}), [{ type: 'error', text: '执行失败' }])
})

test('OpenCode 空行忽略，非 JSON、未知事件和未知形状保留 raw', () => {
  for (const line of ['', ' \t\r']) assert.deepEqual(opencodeAdapter.parseLine(line, {}), [])
  for (const line of [
    'warning: 普通输出',
    'null',
    '42',
    '[]',
    '{}',
    '{"type":"future.event"}',
    '{"type":"text"}',
    '{"type":"text","part":{"text":[]}}',
    '{"type":"tool_use","part":{}}',
    '{"type":"error"}',
  ])
    assert.deepEqual(opencodeAdapter.parseLine(line, {}), [{ type: 'raw', text: line }])
})

test('OpenCode finalize 选最后一条完整文本，忽略增量和末尾错误且不改顺序', async () => {
  const events: RunEvent[] = [
    { seq: 1, at: '2026-09-30T00:00:00Z', type: 'text', text: '第一条完整文本' },
    { seq: 2, at: '2026-09-30T00:00:01Z', type: 'text', text: '最后完整文本', partial: false },
    { seq: 3, at: '2026-09-30T00:00:02Z', type: 'text', text: '生成中', partial: true },
    { seq: 4, at: '2026-09-30T00:00:03Z', type: 'error', text: '末尾错误' },
  ]
  assert.deepEqual(
    await opencodeAdapter.finalize({
      events,
      state: { agentSessionId: 'session-1' },
      lastMessageFile: input.lastMessageFile,
      readFile: async () => {
        throw new Error('不应读取消息文件')
      },
    }),
    { summary: '最后完整文本', agentSessionId: 'session-1' },
  )
  assert.deepEqual(
    events.map((event) => event.seq),
    [1, 2, 3, 4],
  )
})

test('OpenCode finalize 没有完整文本时返回空总结', async () => {
  for (const events of [[], [{ seq: 1, at: '2026-09-30T00:00:00Z', type: 'text' as const, text: '生成中', partial: true }]]) {
    assert.deepEqual(
      await opencodeAdapter.finalize({
        events,
        state: {},
        lastMessageFile: input.lastMessageFile,
        readFile: async () => {
          throw new Error('不应读取消息文件')
        },
      }),
      { summary: '', agentSessionId: undefined },
    )
  }
})
