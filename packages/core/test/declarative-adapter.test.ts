import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDeclarativeAdapter, promptFileFor } from '../src/executor/adapters/declarative.js'
import { runAgentProcess } from '../src/executor/process.js'
import type { RunEvent, Task } from '../src/executor/types.js'
import type { PluginExecutor } from '../src/plugins/manifest.js'

const task: Task = {
  id: 't1',
  roomId: 'r',
  title: 'x',
  description: '',
  executor: 'plugin:acme:echo',
  policy: 'sandbox',
  status: 'queued',
  inPlace: false,
  runs: [],
  createdAt: 'a',
  updatedAt: 'a',
}
const base = {
  task,
  cwd: 'F:/ws',
  prompt: '请把这段话原样打印',
  policy: 'sandbox' as const,
  lastMessageFile: 'F:/data/rooms/r/tasks/t1/runs/run1.last.md',
}
const exec = (over: Partial<PluginExecutor> = {}): PluginExecutor => ({
  id: 'echo',
  name: '回显',
  command: 'node',
  args: [],
  promptVia: 'stdin',
  output: 'text',
  timeoutMinutes: 5,
  env: {},
  ...over,
})

test('声明式执行者：三种提示词传法与占位符替换；env 透传', () => {
  const stdin = createDeclarativeAdapter(
    'plugin:acme:echo',
    exec({ args: ['--cwd', '{cwd}', '--model', '{model}'], env: { TOKEN: '$secret:T' } }),
  ).buildCommand({ ...base, model: 'gpt' }, { bin: '/bin/node', args: ['pre'] })
  assert.deepEqual(stdin, {
    bin: '/bin/node',
    args: ['pre', '--cwd', 'F:/ws', '--model', 'gpt'],
    env: { TOKEN: '$secret:T' },
    stdin: '请把这段话原样打印',
  })

  const file = createDeclarativeAdapter('x', exec({ promptVia: 'file', args: ['-f', '{prompt_file}'] })).buildCommand(base, {
    bin: 'node',
    args: [],
  })
  const pf = promptFileFor(base.lastMessageFile)
  assert.equal(pf, 'F:/data/rooms/r/tasks/t1/runs/run1.prompt.md')
  assert.deepEqual(file.args, ['-f', pf])
  assert.deepEqual(file.files, { [pf]: '请把这段话原样打印' })
  assert.equal(file.stdin, undefined)

  const arg = createDeclarativeAdapter('x', exec({ promptVia: 'arg', args: ['say', '{prompt}'] })).buildCommand(base, {
    bin: 'node',
    args: [],
  })
  assert.deepEqual(arg.args, ['say', '请把这段话原样打印'])
})

test('声明式执行者：text 输出逐行成事件、总结取最后一段；jsonl 输出认几种常见形状', async () => {
  const text = createDeclarativeAdapter('x', exec())
  assert.deepEqual(text.parseLine('第一行', {}), [{ type: 'text', text: '第一行' }])
  assert.deepEqual(text.parseLine('   ', {}), [{ type: 'text', text: '' }], '空行保留为段落边界')
  const ev = (i: number, t: string): RunEvent => ({ seq: i, at: 'a', type: 'text', text: t })
  const readFile = async () => {
    throw new Error('ENOENT')
  }
  assert.equal(
    (
      await text.finalize({
        events: [ev(1, '开工'), ev(2, ''), ev(3, '【需要你回答】'), ev(4, '用哪个库？')],
        state: {},
        lastMessageFile: 'x',
        readFile,
      })
    ).summary,
    '【需要你回答】\n用哪个库？',
  )
  assert.equal(
    (await text.finalize({ events: [], state: {}, lastMessageFile: 'x', readFile: async () => '文件里的最后一条' })).summary,
    '文件里的最后一条',
  )

  const jsonl = createDeclarativeAdapter('x', exec({ output: 'jsonl' }))
  assert.deepEqual(jsonl.parseLine('{"type":"text","text":"你好"}', {}), [{ type: 'text', text: '你好' }])
  assert.deepEqual(jsonl.parseLine('{"type":"tool_use","name":"bash","input":{"cmd":"ls"}}', {}), [
    { type: 'tool_use', tool: 'bash', input: '{"cmd":"ls"}' },
  ])
  assert.deepEqual(jsonl.parseLine('{"type":"tool_result","tool":"bash","output":"a\\nb"}', {}), [
    { type: 'tool_result', tool: 'bash', output: 'a b' },
  ])
  assert.deepEqual(jsonl.parseLine('{"type":"result","text":"完成"}', {}), [{ type: 'result', text: '完成' }])
  assert.deepEqual(jsonl.parseLine('{"kind":"note","message":"顺手一提"}', {}), [{ type: 'text', text: '顺手一提' }])
  assert.deepEqual(jsonl.parseLine('not json', {}), [{ type: 'raw', text: 'not json' }])
  const evR: RunEvent[] = [ev(1, '中间'), { seq: 2, at: 'a', type: 'result', text: '最终' }, ev(3, '尾巴')]
  assert.equal((await jsonl.finalize({ events: evR, state: {}, lastMessageFile: 'x', readFile })).summary, '最终')
})

test('声明式执行者：真跑一次夹具里的回显命令（提示词落成文件，命令读回打印）', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rt-decl-'))
  const def = exec({
    promptVia: 'file',
    args: ['-e', "process.stdout.write(require('node:fs').readFileSync(process.argv[1], 'utf8'))", '{prompt_file}'],
  })
  const adapter = createDeclarativeAdapter('plugin:acme-tools:echo', def)
  const lastMessageFile = join(dir, 'run1.last.md')
  const command = adapter.buildCommand(
    { ...base, cwd: dir, lastMessageFile, prompt: '第一段\n\n最后一段是总结' },
    { bin: process.execPath, args: [] },
  )
  const events: RunEvent[] = []
  const result = await runAgentProcess({
    command,
    cwd: dir,
    adapter,
    idleTimeoutMs: 10_000,
    onEvent: (d) => void events.push({ ...d, seq: events.length + 1, at: 'a' }),
  })
  assert.equal(result.exitCode, 0)
  assert.equal(await readFile(promptFileFor(lastMessageFile), 'utf8'), '第一段\n\n最后一段是总结', '提示词文件已写好')
  assert.deepEqual(
    events.map((e) => e.text),
    ['第一段', '', '最后一段是总结'],
  )
  const fin = await adapter.finalize({ events, state: result.state, lastMessageFile, readFile: (p) => readFile(p, 'utf8') })
  assert.equal(fin.summary, '最后一段是总结')
})
