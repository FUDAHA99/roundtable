import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { claudeAdapter } from '../src/executor/adapters/claude.js'
import { oneLine, type BuildCommandInput, type ParseState } from '../src/executor/adapter.js'
import { TaskSchema, type RunEvent } from '../src/executor/types.js'

const input: BuildCommandInput = {
  task: TaskSchema.parse({
    id: 't1',
    roomId: 'r1',
    title: '创建文件',
    executor: 'claude',
    status: 'queued',
    createdAt: '2026-09-30T00:00:00Z',
    updatedAt: '2026-09-30T00:00:00Z',
  }),
  cwd: 'C:/工作区/round table',
  prompt: '创建 hello.txt\n写入你好，圆桌。',
  policy: 'sandbox',
  lastMessageFile: 'C:/运行记录/last message.txt',
}
const entry = { bin: 'node', args: ['C:/编码工具/claude.js'] }

test('Claude sandbox 命令精确保留入口、工具白名单和 stdin', () => {
  assert.equal(claudeAdapter.id, 'claude')
  assert.deepEqual(claudeAdapter.buildCommand(input, entry), {
    bin: 'node',
    args: [
      'C:/编码工具/claude.js',
      '-p',
      '--output-format',
      'stream-json',
      '--verbose',
      '--permission-mode',
      'acceptEdits',
      '--allowedTools',
      'Read',
      'Edit',
      'Write',
      'MultiEdit',
      'Glob',
      'Grep',
      'Bash(npm *)',
      'Bash(pnpm *)',
      'Bash(node *)',
      'Bash(npx *)',
      'Bash(git status*)',
      'Bash(git diff*)',
      'Bash(git log*)',
    ],
    stdin: input.prompt,
  })
  assert.deepEqual(entry.args, ['C:/编码工具/claude.js'])
})

test('Claude full 命令包含指定模型', () => {
  assert.deepEqual(claudeAdapter.buildCommand({ ...input, policy: 'full', model: 'test-model' }, { bin: 'claude', args: [] }), {
    bin: 'claude',
    args: ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'bypassPermissions', '--model', 'test-model'],
    stdin: input.prompt,
  })
})

test('Claude sandbox 续跑保留权限、模型和会话 id', () => {
  assert.deepEqual(claudeAdapter.buildCommand({ ...input, model: 'test-model', resume: { agentSessionId: 'session-1' } }, entry), {
    bin: 'node',
    args: [
      'C:/编码工具/claude.js',
      '-p',
      '--output-format',
      'stream-json',
      '--verbose',
      '--permission-mode',
      'acceptEdits',
      '--allowedTools',
      'Read',
      'Edit',
      'Write',
      'MultiEdit',
      'Glob',
      'Grep',
      'Bash(npm *)',
      'Bash(pnpm *)',
      'Bash(node *)',
      'Bash(npx *)',
      'Bash(git status*)',
      'Bash(git diff*)',
      'Bash(git log*)',
      '--model',
      'test-model',
      '--resume',
      'session-1',
    ],
    stdin: input.prompt,
  })
})

test('Claude full 续跑保留权限、模型和会话 id', () => {
  assert.deepEqual(
    claudeAdapter.buildCommand({ ...input, policy: 'full', model: 'test-model', resume: { agentSessionId: 'session-2' } }, entry),
    {
      bin: 'node',
      args: [
        'C:/编码工具/claude.js',
        '-p',
        '--output-format',
        'stream-json',
        '--verbose',
        '--permission-mode',
        'bypassPermissions',
        '--model',
        'test-model',
        '--resume',
        'session-2',
      ],
      stdin: input.prompt,
    },
  )
})

test('Claude 真实六行夹具解析无 raw，收尾总结与 result 一致', async () => {
  const fixture = await readFile(new URL('./fixtures/executors/claude-hello.jsonl', import.meta.url), 'utf8')
  const lines = fixture.trim().split(/\r?\n/)
  assert.equal(lines.length, 6)
  const state: ParseState = {}
  const events = lines.flatMap((line) => claudeAdapter.parseLine(line, state))
  const result = JSON.parse(lines[5])
  assert.deepEqual(events, [
    { type: 'tool_use', tool: 'Write', input: oneLine(JSON.parse(lines[1]).message.content[0].input) },
    { type: 'tool_result', output: oneLine(JSON.parse(lines[3]).message.content[0].content) },
    { type: 'text', text: JSON.parse(lines[4]).message.content[0].text },
    { type: 'result', text: result.result },
  ])
  assert.ok(events.every((event) => event.type !== 'raw'))
  assert.equal(state.agentSessionId, JSON.parse(lines[0]).session_id)
  assert.equal(state.costUsd, result.total_cost_usd)
  assert.deepEqual(
    await claudeAdapter.finalize({
      events: events.map((event, index) => ({ ...event, seq: index + 1, at: '2026-09-30T00:00:00Z' })),
      state,
      lastMessageFile: input.lastMessageFile,
      readFile: async () => {
        throw new Error('不应读取消息文件')
      },
    }),
    { summary: result.result, agentSessionId: result.session_id },
  )
})

test('Claude assistant 按块顺序提取文本和工具，忽略思考块', () => {
  assert.deepEqual(
    claudeAdapter.parseLine(
      JSON.stringify({
        type: 'assistant',
        message: {
          content: [
            { type: 'thinking', thinking: '内部思考' },
            { type: 'redacted_thinking', data: '省略' },
            { type: 'text', text: '' },
            { type: 'tool_use', name: 'Read', input: { path: '你好.txt' } },
            { type: 'text', text: '完成\n保留换行' },
          ],
        },
      }),
      {},
    ),
    [
      { type: 'text', text: '' },
      { type: 'tool_use', tool: 'Read', input: '{"path":"你好.txt"}' },
      { type: 'text', text: '完成\n保留换行' },
    ],
  )
})

test('Claude tool_result 字符串和块数组压成单行，不重复提取 tool_use_result', () => {
  assert.deepEqual(
    claudeAdapter.parseLine(
      JSON.stringify({
        type: 'user',
        tool_use_result: { content: '重复结果' },
        message: {
          content: [
            { type: 'text', text: '用户消息' },
            {
              type: 'tool_result',
              content: [
                { type: 'text', text: '第一行\n' },
                { type: 'image', source: {} },
                { type: 'text', text: '第二行' },
              ],
            },
            { type: 'tool_result', content: '' },
            { type: 'tool_result', content: '字'.repeat(301) },
          ],
        },
      }),
      {},
    ),
    [
      { type: 'tool_result', output: '第一行 第二行' },
      { type: 'tool_result', output: '' },
      { type: 'tool_result', output: '字'.repeat(300) + '…' },
    ],
  )
})

test('Claude 非成功 result 转为 error，并补充会话和费用', () => {
  const state: ParseState = {}
  assert.deepEqual(
    claudeAdapter.parseLine(
      JSON.stringify({
        type: 'result',
        subtype: 'error_max_turns',
        session_id: 'session-1',
        total_cost_usd: 0.12,
      }),
      state,
    ),
    [{ type: 'error', text: 'error_max_turns' }],
  )
  assert.deepEqual(state, { agentSessionId: 'session-1', costUsd: 0.12 })
  assert.deepEqual(
    claudeAdapter.parseLine(
      JSON.stringify({
        type: 'result',
        subtype: 'error_during_execution',
        result: '执行失败',
        session_id: 'session-2',
        total_cost_usd: 0,
      }),
      state,
    ),
    [{ type: 'error', text: 'error_during_execution：执行失败' }],
  )
  assert.deepEqual(state, { agentSessionId: 'session-1', costUsd: 0 })
})

test('Claude system 记录会话，rate_limit_event 不产生事件', () => {
  const state: ParseState = {}
  assert.deepEqual(claudeAdapter.parseLine('{"type":"system","subtype":"init","session_id":"session-1"}', state), [])
  assert.deepEqual(claudeAdapter.parseLine('{"type":"system","subtype":"status"}', state), [])
  assert.deepEqual(claudeAdapter.parseLine('{"type":"rate_limit_event"}', state), [])
  assert.equal(state.agentSessionId, 'session-1')
})

test('Claude 空行忽略，非 JSON、未知事件和未知形状保留 raw', () => {
  for (const line of ['', ' \t\r']) assert.deepEqual(claudeAdapter.parseLine(line, {}), [])
  for (const line of [
    'warning: 普通输出',
    'null',
    '42',
    '[]',
    '{}',
    '{"type":"future.event"}',
    '{"type":"assistant"}',
    '{"type":"assistant","message":{"content":[{"type":"text"}]}}',
    '{"type":"assistant","message":{"content":[{"type":"tool_use"}]}}',
    '{"type":"user","message":{"content":[{"type":"tool_result","content":42}]}}',
    '{"type":"result","subtype":"success"}',
  ])
    assert.deepEqual(claudeAdapter.parseLine(line, {}), [{ type: 'raw', text: line }])
})

test('Claude finalize 优先最后一条 result，无 result 时取最后文本且不修改顺序', async () => {
  const events: RunEvent[] = [
    { seq: 1, at: '2026-09-30T00:00:00Z', type: 'text', text: '第一条文本' },
    { seq: 2, at: '2026-09-30T00:00:01Z', type: 'result', text: '第一条结果' },
    { seq: 3, at: '2026-09-30T00:00:02Z', type: 'result', text: '最后一条结果' },
    { seq: 4, at: '2026-09-30T00:00:03Z', type: 'text', text: '最后一条文本' },
    { seq: 5, at: '2026-09-30T00:00:04Z', type: 'error', text: '末尾错误' },
  ]
  const finalize = (selected: RunEvent[]) =>
    claudeAdapter.finalize({
      events: selected,
      state: { agentSessionId: 'session-1' },
      lastMessageFile: input.lastMessageFile,
      readFile: async () => {
        throw new Error('不应读取消息文件')
      },
    })
  assert.deepEqual(await finalize(events), { summary: '最后一条结果', agentSessionId: 'session-1' })
  assert.deepEqual(await finalize(events.filter((event) => event.type !== 'result')), {
    summary: '最后一条文本',
    agentSessionId: 'session-1',
  })
  assert.deepEqual(
    events.map((event) => event.seq),
    [1, 2, 3, 4, 5],
  )
  assert.equal((await finalize([...events, { seq: 6, at: '2026-09-30T00:00:05Z', type: 'result', text: '' }])).summary, '')
  assert.deepEqual(
    await claudeAdapter.finalize({
      events: [],
      state: {},
      lastMessageFile: input.lastMessageFile,
      readFile: async () => '忽略',
    }),
    { summary: '', agentSessionId: undefined },
  )
})
