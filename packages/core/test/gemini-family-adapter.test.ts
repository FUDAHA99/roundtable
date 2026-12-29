import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { geminiAdapter, qwenAdapter } from '../src/executor/adapters/gemini-family.js'
import { isBuiltinExecutorId, type BuildCommandInput, type ParseState } from '../src/executor/adapter.js'
import { resolveSecretRefs } from '../src/executor/mcp.js'
import { TaskSchema, type RunEvent } from '../src/executor/types.js'

const input: BuildCommandInput = {
  task: TaskSchema.parse({
    id: 't1',
    roomId: 'r1',
    title: '读取文件',
    executor: 'gemini',
    status: 'queued',
    createdAt: '2026-10-01',
    updatedAt: '2026-10-01',
  }),
  cwd: 'C:/工作区/round table',
  prompt: '读取 hello.txt\n总结内容。',
  policy: 'sandbox',
  lastMessageFile: 'C:/运行记录/run.last.md',
}
const entry = { bin: 'node', args: ['C:/工具/cli.js'] }

for (const adapter of [geminiAdapter, qwenAdapter]) {
  test(`${adapter.id}：stdin、审批、model、resume 和入口参数`, () => {
    assert.equal(isBuiltinExecutorId(adapter.id), true)
    for (const policy of ['sandbox', 'full'] as const) {
      const command = adapter.buildCommand({ ...input, policy, model: 'test-model', resume: { agentSessionId: 'session-1' } }, entry)
      assert.deepEqual(command, {
        bin: 'node',
        args: [
          ...entry.args,
          '--output-format',
          'stream-json',
          '--approval-mode',
          policy === 'full' ? 'yolo' : adapter.id === 'qwen' ? 'auto-edit' : 'auto_edit',
          '-m',
          'test-model',
          '--resume',
          'session-1',
        ],
        stdin: input.prompt,
      })
    }
    const command = adapter.buildCommand(input, entry)
    assert.equal(command.args.includes('-m'), false)
    assert.equal(command.args.includes('--resume'), false)
    assert.equal(command.args.includes(input.prompt), false)
    assert.equal(command.files, undefined)
  })

  test(`${adapter.id}：两个 MCP、密钥引用按启动前约定解出，配置不落盘`, () => {
    const servers = [
      {
        id: 'one',
        name: 'echo-one',
        command: 'node',
        args: ['C:/中文/echo.js'],
        env: resolveSecretRefs({ TOKEN: '$secret:ECHO_KEY' }, { ECHO_KEY: 'fake-test-secret' }),
      },
      { id: 'two', name: 'echo-two', command: 'python', args: ['echo.py'], env: { LABEL: '第二个' } },
    ]
    const command = adapter.buildCommand({ ...input, mcpServers: servers }, entry)
    if (adapter.id === 'gemini') {
      const settingsPath = command.env?.GEMINI_CLI_SYSTEM_SETTINGS_PATH
      assert.ok(settingsPath && !settingsPath.startsWith(input.cwd), 'Gemini 临时 MCP 配置必须位于工作区之外')
      assert.deepEqual(command.cleanupFiles, [settingsPath], '进程退出后必须立即销毁临时 MCP 配置文件')
      assert.deepEqual(JSON.parse(command.files![settingsPath]!), {
        mcpServers: {
          'echo-one': { command: 'node', args: ['C:/中文/echo.js'], env: { TOKEN: 'fake-test-secret' } },
          'echo-two': { command: 'python', args: ['echo.py'], env: { LABEL: '第二个' } },
        },
      })
    } else {
      assert.equal(command.files, undefined)
      assert.equal(command.env, undefined, '保留 CLI 的认证与会话目录')
      const index = command.args.indexOf('--mcp-config')
      assert.ok(index >= 0)
      assert.deepEqual(JSON.parse(command.args[index + 1]), {
        mcpServers: {
          'echo-one': { command: 'node', args: ['C:/中文/echo.js'], env: { TOKEN: 'fake-test-secret' } },
          'echo-two': { command: 'python', args: ['echo.py'], env: { LABEL: '第二个' } },
        },
      })
      assert.equal(command.args.join(' ').includes('$secret:'), false)
      assert.equal(command.args.includes('--strict-mcp-config'), false)
    }
  })

  test(`${adapter.id}：手工夹具解析工具、用量、结束、会话与完整总结`, async () => {
    const fixture = await readFile(new URL(`./fixtures/executors/${adapter.id}-hello.jsonl`, import.meta.url), 'utf8')
    const state: ParseState = {}
    const drafts = fixture
      .trim()
      .split(/\r?\n/)
      .flatMap((line) => adapter.parseLine(line, state))
    assert.deepEqual(
      drafts.map((event) => event.type),
      ['text', 'tool_use', 'tool_result', 'text', 'text', 'result'],
    )
    assert.equal(drafts[1].tool, 'read_file')
    assert.match(drafts[1].input!, /hello.txt/)
    assert.equal(drafts[2].output, '你好，圆桌。')
    assert.equal(drafts.at(-1)?.text, '文件内容：你好，圆桌。')
    assert.equal((state.usage as { input_tokens: number }).input_tokens, 40)
    const events: RunEvent[] = drafts.map((draft, i) => ({ ...draft, seq: i + 1, at: '2026-10-01' }))
    assert.deepEqual(
      await adapter.finalize({ events, state, lastMessageFile: input.lastMessageFile, readFile: async () => '不使用文件' }),
      {
        summary: '文件内容：你好，圆桌。',
        agentSessionId: `${adapter.id}-fixture-session`,
      },
    )
  })

  test(`${adapter.id}：空行、未知与畸形事件保留边界，空总结`, async () => {
    assert.deepEqual(adapter.parseLine('  ', {}), [])
    for (const line of [
      '不是 JSON',
      'null',
      '[]',
      '{}',
      '{"type":"future"}',
      '{"type":"message","role":"assistant"}',
      '{"type":"assistant","message":{"content":[null]}}',
    ]) {
      assert.deepEqual(adapter.parseLine(line, {}), [{ type: 'raw', text: line }])
    }
    assert.deepEqual(await adapter.finalize({ events: [], state: {}, lastMessageFile: '', readFile: async () => '' }), {
      summary: '',
      agentSessionId: undefined,
    })
  })
}

test('Gemini：工具边界后重置分片，完整消息不重复拼接；错误保留', async () => {
  const state: ParseState = {}
  const parse = (event: unknown) => geminiAdapter.parseLine(JSON.stringify(event), state)
  parse({ type: 'message', role: 'assistant', content: '计划', delta: true })
  parse({ type: 'tool_use', tool_name: 'read_file', parameters: {} })
  assert.deepEqual(parse({ type: 'tool_result', status: 'error', error: { message: '文件不存在' } }), [
    { type: 'tool_result', output: '文件不存在' },
  ])
  parse({ type: 'message', role: 'assistant', content: '最终', delta: true })
  parse({ type: 'message', role: 'assistant', content: '结果', delta: true })
  assert.equal(state.lastAssistantText, '最终结果')
  parse({ type: 'message', role: 'assistant', content: '完整正文' })
  assert.equal(state.lastAssistantText, '完整正文')
  assert.deepEqual(parse({ type: 'result', status: 'error', error: { message: '额度不足' } }), [{ type: 'error', text: '额度不足' }])
  assert.deepEqual(parse({ type: 'error', severity: 'warning', message: '重试' }), [{ type: 'error', text: '重试' }])
})

test('Qwen：无 result 时合并最后助手文本块，子代理不覆盖总结/会话，用量与失败可见', async () => {
  const state: ParseState = {}
  const parse = (event: unknown) => qwenAdapter.parseLine(JSON.stringify(event), state)
  parse({ type: 'system', subtype: 'init', session_id: 'main' })
  parse({
    type: 'assistant',
    message: {
      content: [
        { type: 'text', text: '最终' },
        { type: 'text', text: '总结' },
      ],
      usage: { input_tokens: 5 },
    },
  })
  parse({ type: 'assistant', session_id: 'child', parent_tool_use_id: 'parent', message: { content: [{ type: 'text', text: '子任务' }] } })
  assert.deepEqual(await qwenAdapter.finalize({ events: [], state, lastMessageFile: '', readFile: async () => '' }), {
    summary: '最终总结',
    agentSessionId: 'main',
  })
  assert.deepEqual(state.usage, { input_tokens: 5 })
  assert.deepEqual(parse({ type: 'result', subtype: 'error_max_turns', is_error: true, result: '轮数耗尽' }), [
    { type: 'error', text: 'error_max_turns：轮数耗尽' },
  ])
  assert.equal(state.lastAssistantText, '最终总结')
  const unknown = '{"type":"system","subtype":"future"}'
  assert.deepEqual(qwenAdapter.parseLine(unknown, state), [{ type: 'raw', text: unknown }])
})
