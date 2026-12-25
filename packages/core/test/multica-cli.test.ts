import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MulticaCliError, createMulticaRunner, diagnose, parseJsonOutput, withJsonOutput } from '../src/multica/cli.js'

/** multica 0.6.0 会话过期时的真实提示（见 docs/probe-results.md R2）：写到 stdout，exit code 3 */
const EXPIRED = 'Your session has expired or you are not signed in. Run `multica login` to sign in again. On a self-hosted or non-OAuth setup, ask your administrator for valid credentials.'

test('withJsonOutput 只在没有 --output 时追加', () => {
  assert.deepEqual(withJsonOutput(['issue', 'get', 'x']), ['issue', 'get', 'x', '--output', 'json'])
  assert.deepEqual(withJsonOutput(['issue', 'get', 'x', '--output', 'table']), ['issue', 'get', 'x', '--output', 'table'])
})

test('diagnose 识别未登录', () => {
  const err = diagnose('', 'error: not authenticated, run multica login')
  assert.equal(err.code, 'auth')
  assert.match(err.message, /multica login/)
})

test('diagnose 识别 stdout 上的真实过期提示（stderr 为空）', () => {
  const err = diagnose(EXPIRED, '', 3)
  assert.equal(err.code, 'auth')
  assert.match(err.message, /multica login/)
  assert.equal(err.stderr, EXPIRED)
})

test('diagnose 不把含 login 字样的普通错误当成未登录', () => {
  const err = diagnose('', 'project login-page not found')
  assert.equal(err.code, 'cli_error')
})

test('diagnose 不把 issue 标题里的 unauthorized / session has expired 当成未登录', () => {
  // 标题是模型从讨论里提炼的，讨论登录/会话 bug 时很常见；CLI 报错又可能回显标题
  assert.equal(diagnose('', 'issue "Unauthorized access bug in login page" created', 1).code, 'cli_error')
  assert.equal(diagnose('', 'error: title "session has expired" too long', 1).code, 'cli_error')
})

test('diagnose 同时扫描 stderr 和 stdout', () => {
  const err = diagnose('detail on stdout', 'boom on stderr')
  assert.equal(err.code, 'cli_error')
  assert.equal(err.stderr, 'boom on stderr\ndetail on stdout')
})

test('diagnose 默认归为 cli_error 并带 stderr', () => {
  const err = diagnose('', 'boom')
  assert.equal(err.code, 'cli_error')
  assert.equal(err.stderr, 'boom')
})

test('diagnose 什么都没打印时给出退出码，而不是冒号后面空着', () => {
  const err = diagnose('', '', 2)
  assert.equal(err.code, 'cli_error')
  assert.match(err.message, /exit 2/)
  assert.match(err.message, /无输出/)
})

test('diagnose 被信号杀掉时说明是信号', () => {
  const err = diagnose('', '', null, 'SIGKILL')
  assert.equal(err.code, 'cli_error')
  assert.match(err.message, /信号 SIGKILL/)
})

test('parseJsonOutput 空输出、坏 JSON、字面 null 都抛 parse_error，且信息各不相同', () => {
  const isParse = (re: RegExp) => (e: unknown) => e instanceof MulticaCliError && e.code === 'parse_error' && re.test(e.message)
  assert.throws(() => parseJsonOutput('  '), isParse(/没有输出 JSON/))
  assert.throws(() => parseJsonOutput('{oops'), isParse(/不是 JSON/))
  assert.throws(() => parseJsonOutput('null'), isParse(/null/))
  assert.deepEqual(parseJsonOutput<{ a: number }>(' {"a":1} '), { a: 1 })
})

// ---------- 真实 spawn：用 node 自身当作 multica 二进制 ----------
// runner 会在参数末尾追加 --output json；放在 '--' 之后就成了脚本的 argv，不影响 node 本身。
const node = createMulticaRunner(process.execPath)
const script = (js: string) => ['-e', js, '--']

function isCliError(code: MulticaCliError['code']) {
  return (e: unknown) => e instanceof MulticaCliError && e.code === code
}

test('exec: json() 解析子进程的 JSON 输出', async () => {
  const out = await node.json<{ argv: string[]; ok: boolean }>(script('console.log(JSON.stringify({ ok: true, argv: process.argv.slice(1) }))'))
  assert.equal(out.ok, true)
  assert.deepEqual(out.argv, ['--output', 'json'])
})

test('exec: 非零退出且 stdout 是过期提示 → auth', async () => {
  await assert.rejects(
    node.json(script(`process.stdout.write(${JSON.stringify(EXPIRED)}); process.exitCode = 3`)),
    isCliError('auth'),
  )
})

test('exec: 非零退出且没有任何输出 → cli_error，信息里带退出码', async () => {
  await assert.rejects(node.raw(script('process.exitCode = 2')), (e: unknown) => {
    assert.ok(e instanceof MulticaCliError)
    assert.equal(e.code, 'cli_error')
    assert.match(e.message, /exit 2/)
    assert.match(e.message, /无输出/)
    return true
  })
})

test('exec: 退出 0 但没有输出 → json() 抛 parse_error，raw() 返回空串', async () => {
  await assert.rejects(node.json(script('')), (e: unknown) => {
    assert.ok(e instanceof MulticaCliError)
    assert.equal(e.code, 'parse_error')
    assert.match(e.message, /没有输出 JSON/)
    return true
  })
  assert.equal(await node.raw(script('')), '')
})

test('exec: 退出 0 且输出字面 null → json() 抛 parse_error，不会把 null 当结果返回', async () => {
  await assert.rejects(node.json(script('console.log("null")')), (e: unknown) => {
    assert.ok(e instanceof MulticaCliError)
    assert.equal(e.code, 'parse_error')
    assert.match(e.message, /null/)
    return true
  })
})

test('exec: 超时 → timeout，立刻返回，并且子进程被杀掉', async () => {
  const pidFile = join(tmpdir(), `rt-pid-${process.pid}-${Date.now()}.txt`)
  const js = `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setTimeout(() => {}, 10000)`
  const started = Date.now()
  await assert.rejects(node.raw(script(js), { timeoutMs: 1000 }), isCliError('timeout'))
  assert.ok(Date.now() - started < 5000, '超时后应立刻返回，而不是等 10s')

  const pid = Number(await readFile(pidFile, 'utf8'))
  await unlink(pidFile)
  assert.ok(pid > 0)
  // process.kill(pid, 0) 对不存在的进程抛 ESRCH，Windows 也一样；SIGKILL 之后给它最多 2s 消失
  let gone = false
  for (let i = 0; i < 20 && !gone; i++) {
    try {
      process.kill(pid, 0)
      await new Promise((r) => setTimeout(r, 100))
    } catch {
      gone = true
    }
  }
  assert.ok(gone, `子进程 ${pid} 超时后仍然活着`)
})

test('exec: 找不到二进制 → not_found', async () => {
  const missing = createMulticaRunner('definitely-not-a-real-binary-xyz')
  await assert.rejects(missing.raw(['workspace', 'list']), (e: unknown) => {
    assert.ok(e instanceof MulticaCliError)
    assert.equal(e.code, 'not_found')
    assert.match(e.message, /definitely-not-a-real-binary-xyz/)
    return true
  })
})

test('exec: cwd 不存在 → not_found 并在信息里带上 cwd', async () => {
  await assert.rejects(node.raw(script('1'), { cwd: 'Z:/roundtable/no/such/dir' }), (e: unknown) => {
    assert.ok(e instanceof MulticaCliError)
    assert.equal(e.code, 'not_found')
    assert.match(e.message, /Z:\/roundtable\/no\/such\/dir/)
    return true
  })
})

test('exec: 多字节字符被拆成两个 chunk 也能正确拼回', async () => {
  // "中文测试" 的 UTF-8 字节，在第二个字的中间切开，隔 50ms 分两次写出
  const js = `
    const b = Buffer.from('中文测试', 'utf8');
    process.stdout.write(b.subarray(0, 4));
    setTimeout(() => process.stdout.write(b.subarray(4)), 50);
  `
  assert.equal(await node.raw(script(js)), '中文测试')
})
