import assert from 'node:assert/strict'
import { test } from 'node:test'
import { aiderAdapter } from '../src/executor/adapters/aider.js'
import { copilotAdapter } from '../src/executor/adapters/copilot.js'
import { cursorAdapter } from '../src/executor/adapters/cursor.js'
import { detectHelpRequest } from '../src/executor/help.js'
import type { BuildCommandInput } from '../src/executor/adapter.js'
import type { RunEvent } from '../src/executor/types.js'

function baseInput(overrides: Partial<BuildCommandInput> = {}): BuildCommandInput {
  return {
    task: {
      id: 't1',
      roomId: 'r1',
      title: '修复重试逻辑',
      description: '补充指数退避',
      policy: 'sandbox',
      executor: 'cursor',
      status: 'running',
      inPlace: false,
      runs: [],
      createdAt: '2026-12-03T00:00:00Z',
      updatedAt: '2026-12-03T00:00:00Z',
    },
    cwd: '/tmp/ws',
    prompt: '请修改 retry.ts 补充退避',
    policy: 'sandbox',
    lastMessageFile: '/tmp/runs/run-1.last.md',
    ...overrides,
  }
}

function feedLines(adapter: typeof cursorAdapter, lines: string[]) {
  const state = {}
  const events: RunEvent[] = []
  let seq = 1
  for (const line of lines) {
    for (const draft of adapter.parseLine(line, state)) {
      events.push({ ...draft, seq: seq++, at: '2026-12-03T00:00:00Z' })
    }
  }
  return { state, events }
}

test('cursorAdapter：sandbox / full 命令参数、模型与续跑，解析 NDJSON 流与会话 id', async () => {
  const sandboxCmd = cursorAdapter.buildCommand(baseInput(), { bin: '/usr/bin/cursor-agent', args: [] })
  assert.deepEqual(sandboxCmd.args, ['-p', '--trust', '--output-format', 'stream-json'])
  assert.equal(sandboxCmd.stdin, '请修改 retry.ts 补充退避')

  const fullCmd = cursorAdapter.buildCommand(
    baseInput({ policy: 'full', model: 'claude-4.5-sonnet', resume: { agentSessionId: 'chat-99' } }),
    { bin: 'node', args: ['/cli/cursor-agent.js'] },
  )
  assert.deepEqual(fullCmd.args, [
    '/cli/cursor-agent.js',
    '-p',
    '--trust',
    '--output-format',
    'stream-json',
    '--force',
    '--model',
    'claude-4.5-sonnet',
    '--resume',
    'chat-99',
  ])

  const { state, events } = feedLines(cursorAdapter, [
    JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sess-cursor-1' }),
    JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: '正在检查 retry.ts' }] } }),
    JSON.stringify({ type: 'tool_call', subtype: 'started', tool_call: { editToolCall: { args: { path: 'retry.ts' } } } }),
    JSON.stringify({ type: 'tool_call', subtype: 'completed', tool_call: { editToolCall: { result: 'ok' } } }),
    JSON.stringify({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: '已完成指数退避改造并通过单测。',
      session_id: 'sess-cursor-1',
    }),
  ])
  assert.equal(
    events.some((e) => e.type === 'tool_use' && e.tool === 'edit'),
    true,
  )
  assert.equal(
    events.some((e) => e.type === 'tool_result' && e.tool === 'edit'),
    true,
  )
  const fin = await cursorAdapter.finalize({ events, state, lastMessageFile: '/tmp/x', readFile: async () => '' })
  assert.equal(fin.agentSessionId, 'sess-cursor-1')
  assert.equal(fin.summary, '已完成指数退避改造并通过单测。')
})

test('copilotAdapter：短提示词内联 -p，超长提示词自动落盘 .prompt.md，保留求助协议标记', async () => {
  const shortCmd = copilotAdapter.buildCommand(baseInput({ policy: 'sandbox', model: 'gpt-5' }), { bin: 'copilot', args: [] })
  assert.deepEqual(shortCmd.args, ['-s', '--allow-all-tools', '--model', 'gpt-5', '-p', '请修改 retry.ts 补充退避'])
  assert.equal(shortCmd.files, undefined)

  const hugePrompt = '长说明'.repeat(2500)
  const longCmd = copilotAdapter.buildCommand(baseInput({ policy: 'full', prompt: hugePrompt }), { bin: 'copilot', args: [] })
  assert.equal(longCmd.args.includes('--allow-all'), true)
  assert.deepEqual(longCmd.files, { '/tmp/runs/run-1.prompt.md': hugePrompt })

  const { state, events } = feedLines(copilotAdapter, ['已阅读代码。', '', '【需要你回答】', '1. 最大重试次数定为 3 次还是 5 次？'])
  const fin = await copilotAdapter.finalize({ events, state, lastMessageFile: '/tmp/x', readFile: async () => '' })
  assert.equal(detectHelpRequest(fin.summary), '1. 最大重试次数定为 3 次还是 5 次？')
})

test('aiderAdapter：强制 --no-auto-commits 与 --message-file，过滤头部噪音行提取总结', async () => {
  const cmd = aiderAdapter.buildCommand(baseInput({ model: 'deepseek/deepseek-chat' }), { bin: 'aider', args: [] })
  assert.equal(cmd.args.includes('--no-auto-commits'), true)
  assert.equal(cmd.args.includes('--yes-always'), true)
  assert.equal(cmd.args.includes('--message-file'), true)
  assert.equal(cmd.args.includes('deepseek/deepseek-chat'), true)
  assert.deepEqual(cmd.files, { '/tmp/runs/run-1.prompt.md': '请修改 retry.ts 补充退避' })

  const { state, events } = feedLines(aiderAdapter, [
    'Aider v0.85.0',
    'Main model: deepseek/deepseek-chat',
    'Applied edit to src/retry.ts',
    '',
    '已在 src/retry.ts 增加指数退避与抖动逻辑。',
    'Tokens: 1.2k sent, 240 received.',
  ])
  const fin = await aiderAdapter.finalize({ events, state, lastMessageFile: '/tmp/x', readFile: async () => '' })
  assert.equal(fin.summary, '已在 src/retry.ts 增加指数退避与抖动逻辑。')
})
