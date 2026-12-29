import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout } from 'node:timers/promises'

const helper = fileURLToPath(new URL('./helpers/fake-agent.mjs', import.meta.url))

async function startAgent(t: TestContext, script?: object, args: string[] = []) {
  const cwd = await mkdtemp(join(tmpdir(), 'rt-fake-agent-'))
  let stop = async () => {}
  t.after(async () => {
    try {
      await stop()
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  })
  const env = { ...process.env }
  delete env.FAKE_AGENT_SCRIPT
  if (script) {
    env.FAKE_AGENT_SCRIPT = join(cwd, 'script.json')
    await writeFile(env.FAKE_AGENT_SCRIPT, JSON.stringify(script), 'utf8')
  }
  const child = spawn(process.execPath, [helper, ...args], { cwd, env, stdio: 'pipe' })
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    stdout += chunk
  })
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    stderr += chunk
  })
  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (code, signal) => resolve({ code, signal, stdout, stderr }))
  })
  stop = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await closed
  }
  return { child, closed, cwd }
}

test('fake agent：没有剧本时输出提示并退出 2', async (t) => {
  const { child, closed } = await startAgent(t)
  child.stdin.end()
  assert.deepEqual(await closed, {
    code: 2,
    signal: null,
    stdout: '{"type":"fake.noscript"}\n',
    stderr: '',
  })
})

test('fake agent：读完 UTF-8 stdin 后按顺序输出、等待、写文件并使用指定退出码', async (t) => {
  const prompt = '请写一个文件\n第二行 😀'
  const { child, closed, cwd } = await startAgent(
    t,
    {
      readStdin: true,
      steps: [
        { line: '{"type":"thread.started","thread_id":"t1"}' },
        { sleep: 50 },
        { write: { path: 'hello.txt', content: '你好' } },
        { stderr: 'warning: 中文警告' },
        { line: '{"type":"turn.completed"}' },
        { lastMessage: '已完成' },
      ],
      exitCode: 17,
    },
    ['-o', 'last.txt'],
  )
  const started = performance.now()
  child.stdin.write(prompt.slice(0, 3), 'utf8')
  child.stdin.end(prompt.slice(3), 'utf8')
  const result = await closed
  assert.equal(result.code, 17)
  assert.equal(result.signal, null)
  assert.equal(
    result.stdout,
    [
      JSON.stringify({ type: 'fake.stdin', length: prompt.length }),
      '{"type":"thread.started","thread_id":"t1"}',
      '{"type":"turn.completed"}',
      '',
    ].join('\n'),
  )
  assert.equal(result.stderr, 'warning: 中文警告\n')
  assert.ok(performance.now() - started >= 50)
  assert.equal(await readFile(join(cwd, 'hello.txt'), 'utf8'), '你好')
  assert.equal(await readFile(join(cwd, 'last.txt'), 'utf8'), '已完成')
})

test('fake agent：支持 --output-last-message 和默认退出码 0', async (t) => {
  const { child, closed, cwd } = await startAgent(
    t,
    {
      steps: [{ lastMessage: '最后一条消息\n保留换行' }],
    },
    ['--output-last-message', 'last.txt'],
  )
  child.stdin.end()
  const result = await closed
  assert.equal(result.code, 0)
  assert.equal(result.stdout, '')
  assert.equal(result.stderr, '')
  assert.equal(await readFile(join(cwd, 'last.txt'), 'utf8'), '最后一条消息\n保留换行')
})

test('fake agent：没有输出路径时跳过 lastMessage', async (t) => {
  const { child, closed } = await startAgent(t, { steps: [{ lastMessage: '已完成' }] })
  child.stdin.end()
  assert.equal((await closed).code, 0)
})

test('fake agent：hang 在 200ms 内保持运行并可强制清理', { timeout: 5000 }, async (t) => {
  const { child, closed } = await startAgent(t, {
    steps: [{ line: 'ready' }, { hang: true }, { line: '不应执行' }],
  })
  child.stdin.end()
  await Promise.race([once(child.stdout, 'data'), closed.then(() => assert.fail('到达 hang 前进程已退出'))])
  assert.equal(await Promise.race([closed.then(() => 'closed'), setTimeout(200, 'running')]), 'running')
  // Windows 的 child.kill 会直接终止进程，只有 POSIX 可验证忽略软终止信号。
  if (process.platform !== 'win32') {
    child.kill('SIGTERM')
    child.kill('SIGINT')
    assert.equal(await Promise.race([closed.then(() => 'closed'), setTimeout(200, 'running')]), 'running')
  }
  assert.equal(child.kill('SIGKILL'), true)
  const result = await closed
  assert.equal(result.stdout, 'ready\n')
  assert.equal(result.stderr, '')
  assert.equal(result.signal, 'SIGKILL')
})
