import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFile } from 'node:fs/promises'
import type { spawn as nodeSpawn, SpawnOptions } from 'node:child_process'
import { detectExecutor, detectExecutors, EXECUTOR_BIN_NAMES, parseCmdShim, type ExecutorId } from '../src/executor/detect.js'

type SpawnCall = { bin: string; args: string[]; options: SpawnOptions }
type Script = { stdout?: string; stderr?: string; code?: number | null; error?: Error; throwError?: Error; hang?: boolean }

function fakeSpawn(script: (call: SpawnCall) => Script) {
  const calls: SpawnCall[] = []
  const killed: SpawnCall[] = []
  after(() => {
    assert.ok(
      calls.every(({ bin }) => bin !== 'where.exe' && bin !== 'which'),
      'PATH 查找不应启动子进程',
    )
  })
  const spawn = ((bin: string, args: string[], options: SpawnOptions) => {
    const call = { bin, args, options }
    calls.push(call)
    const result = script(call)
    if (result.throwError) throw result.throwError
    const child = Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      kill: () => {
        killed.push(call)
        // 不发送 close，验证超时会自行结算。
        return true
      },
    })
    queueMicrotask(() => {
      if (result.hang) return
      if (result.stdout) child.stdout.emit('data', Buffer.from(result.stdout))
      if (result.stderr) child.stderr.emit('data', Buffer.from(result.stderr))
      if (result.error) child.emit('error', result.error)
      child.emit('close', result.code === undefined ? 0 : result.code)
    })
    return child
  }) as unknown as typeof nodeSpawn
  return { spawn, calls, killed }
}

const ids: ExecutorId[] = ['claude', 'codex', 'opencode', 'gemini', 'qwen', 'cursor', 'copilot', 'aider']
// 新增五家的版本输出为合成数据，不代表本机安装版本。
const versions: Record<ExecutorId, string> = {
  claude: '2.1.276',
  codex: '0.155.1',
  opencode: '1.18.32',
  gemini: '0.30.0',
  qwen: '0.12.0',
  cursor: '0.42.0',
  copilot: '1.0.4',
  aider: '0.85.1',
}
const versionOutput: Record<ExecutorId, string> = {
  claude: '2.1.276 (Claude Code)',
  codex: 'codex-cli 0.155.1',
  opencode: '1.18.32',
  gemini: '0.30.0-preview.1',
  qwen: '0.12.0',
  cursor: 'cursor-agent 0.42.0',
  copilot: 'GitHub Copilot CLI 1.0.4',
  aider: 'aider 0.85.1',
}
const loginArgs = {
  claude: ['-p', '回复ok', '--output-format', 'text', '--max-turns', '1'],
  codex: ['exec', '回复ok', '-s', 'read-only', '--skip-git-repo-check', '--ephemeral'],
  opencode: ['run', '回复ok', '--format', 'json'],
}

const nodeShim = String.raw`@ECHO off
GOTO start
:find_dp0
SET dp0=%~dp0
EXIT /b
:start
SETLOCAL
CALL :find_dp0
IF EXIST "%dp0%\node.exe" (
  SET "_prog=%dp0%\node.exe"
) ELSE (
  SET "_prog=node"
)
endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%" "%dp0%\node_modules\opencode-ai\bin\opencode" %*
`

function successfulScript({ bin, args }: SpawnCall): Script {
  const base = bin.split('/').at(-1)!
  const id = (Object.entries(EXECUTOR_BIN_NAMES).find(([, b]) => b === base)?.[0] ?? base) as ExecutorId
  return args[0] === '--version' ? { stdout: versionOutput[id] } : { stdout: 'ok' }
}

function checkOptions(calls: SpawnCall[], env: NodeJS.ProcessEnv) {
  for (const { options } of calls) {
    assert.equal(options.windowsHide, true)
    assert.notEqual(options.shell, true)
    assert.deepEqual(options.env, env)
  }
}

test('八家并行查找，按固定顺序解析版本，默认不探测登录', async () => {
  const fake = fakeSpawn(successfulScript)
  const env = { PATH: '/opt/agents:/ignored', DETECT_TEST: '指定环境' }
  const results = await detectExecutors({
    spawn: fake.spawn,
    env,
    platform: 'linux',
    fileExists: async (file) =>
      ids.some((id) => file === `/opt/agents/${EXECUTOR_BIN_NAMES[id]}` || file === `/ignored/${EXECUTOR_BIN_NAMES[id]}`),
  })
  assert.deepEqual(
    results.map(({ id }) => id),
    ids,
  )
  for (const info of results) {
    assert.equal(info.found, true)
    assert.equal(info.path, `/opt/agents/${EXECUTOR_BIN_NAMES[info.id]}`)
    assert.deepEqual(info.entry, { bin: info.path, args: [] })
    assert.equal(info.version, versions[info.id])
    assert.equal(info.loggedIn, undefined)
    assert.equal(info.error, undefined)
  }
  assert.equal(fake.calls.length, ids.length)
  assert.ok(fake.calls.every(({ args }) => args.length === 1 && args[0] === '--version'))
  checkOptions(fake.calls, env)
})

test('显式 probeLogin=false 时只查找和读取版本', async () => {
  const fake = fakeSpawn(successfulScript)
  await detectExecutors({
    spawn: fake.spawn,
    env: { PATH: '/opt/agents' },
    platform: 'linux',
    fileExists: async (file) => ids.some((id) => file === `/opt/agents/${EXECUTOR_BIN_NAMES[id]}`),
    probeLogin: false,
  })
  assert.equal(fake.calls.length, ids.length)
  assert.ok(fake.calls.every(({ args }) => args.length === 1 && args[0] === '--version'))
})

test('probeLogin=true 时原三家调用模型，其余五家仅检查本地认证线索', async () => {
  const fake = fakeSpawn(successfulScript)
  const env = {
    PATH: '/opt/agents',
    GEMINI_API_KEY: 'fake-key',
    OPENAI_API_KEY: 'fake-key',
    CURSOR_API_KEY: 'fake-key',
    COPILOT_GITHUB_TOKEN: 'fake-key',
  }
  const results = await detectExecutors({
    spawn: fake.spawn,
    env,
    platform: 'linux',
    fileExists: async (file) => ids.some((id) => file === `/opt/agents/${EXECUTOR_BIN_NAMES[id]}`),
    probeLogin: true,
  })
  for (const info of results) {
    assert.equal(info.loggedIn, true)
    const calls = fake.calls.filter(({ bin }) => bin === `/opt/agents/${EXECUTOR_BIN_NAMES[info.id]}`)
    if (info.id !== 'claude' && info.id !== 'codex' && info.id !== 'opencode') {
      assert.equal(info.loginProbe, 'local')
      assert.deepEqual(
        calls.map(({ args }) => args),
        [['--version']],
      )
      continue
    }
    assert.deepEqual(
      calls.map(({ args }) => args),
      [['--version'], loginArgs[info.id]],
    )
  }
  checkOptions(fake.calls, env)
})

test('Windows PATH 找不到时不读取版本，也不探测登录', async () => {
  const fake = fakeSpawn(() => ({}))
  const result = await detectExecutor('codex', {
    spawn: fake.spawn,
    env: { PATH: String.raw`C:\Tools` },
    platform: 'win32',
    fileExists: async () => false,
    probeLogin: true,
  })
  assert.equal(result.found, false)
  assert.equal(result.error, 'PATH 上没有 codex')
  assert.equal(result.loggedIn, undefined)
  assert.equal(fake.calls.length, 0)
})

test('PATH 为空时视为没有命令，不检查文件也不启动子进程', async () => {
  const fake = fakeSpawn(() => ({}))
  const checked: string[] = []
  const result = await detectExecutor('claude', {
    spawn: fake.spawn,
    env: { PATH: '' },
    platform: 'linux',
    fileExists: async (file) => {
      checked.push(file)
      return true
    },
  })
  assert.equal(result.found, false)
  assert.equal(result.error, 'PATH 上没有 claude')
  assert.deepEqual(checked, [])
  assert.equal(fake.calls.length, 0)
})

test('overridePath 优先于 PATH，普通可执行文件直接作为入口', async () => {
  const path = String.raw`C:\Tools\Codex CLI\codex.exe`
  const checked: string[] = []
  const fake = fakeSpawn(() => ({ stdout: versionOutput.codex }))
  const result = await detectExecutor('codex', {
    spawn: fake.spawn,
    env: { PATH: String.raw`C:\Other` },
    platform: 'win32',
    fileExists: async (file) => {
      checked.push(file)
      return true
    },
    overridePath: { codex: path },
  })
  assert.deepEqual(checked, [])
  assert.equal(result.found, true)
  assert.equal(result.path, path)
  assert.deepEqual(result.entry, { bin: path, args: [] })
  assert.deepEqual(
    fake.calls.map(({ bin, args }) => [bin, ...args]),
    [[path, '--version']],
  )
})

test('parseCmdShim 解析标准 npm node 垫片，保留无扩展名入口', () => {
  const path = String.raw`C:\Users\USER\AppData\Roaming\npm\opencode.cmd`
  assert.equal(parseCmdShim(nodeShim, path), String.raw`C:\Users\USER\AppData\Roaming\npm\node_modules\opencode-ai\bin\opencode`)
})

test('parseCmdShim 保留入口路径中的空格和中文', () => {
  const path = String.raw`C:\编码工具\Agent CLI\opencode.cmd`
  assert.equal(parseCmdShim(nodeShim, path), String.raw`C:\编码工具\Agent CLI\node_modules\opencode-ai\bin\opencode`)
})

test('parseCmdShim 对非垫片和仅含 node.exe 存在性检查的文本返回 null', () => {
  const path = String.raw`C:\Tools\opencode.cmd`
  assert.equal(parseCmdShim('echo hello', path), null)
  assert.equal(parseCmdShim('', path), null)
  assert.equal(parseCmdShim(String.raw`IF EXIST "%dp0%\node.exe" (echo found)`, path), null)
})

test('真实 opencode 夹具直接调用 EXE，不误识别为 node 脚本', async () => {
  const fixture = await readFile(new URL('./fixtures/executors/opencode.cmd', import.meta.url), 'utf8')
  assert.match(fixture, /opencode\.exe/)
  assert.equal(parseCmdShim(fixture, String.raw`C:\Users\USER\AppData\Roaming\npm\opencode.cmd`), null)
})

test('真实 EXE 垫片从 PATH 的 .cmd 命中或无扩展名 overridePath 解析，直接执行 EXE', async () => {
  const fixture = await readFile(new URL('./fixtures/executors/opencode.cmd', import.meta.url), 'utf8')
  const base = String.raw`C:\Users\USER\AppData\Roaming\npm\opencode`
  const exe = String.raw`C:\Users\USER\AppData\Roaming\npm\node_modules\opencode-ai\bin\opencode.exe`
  for (const path of [`${base}.cmd`, base]) {
    const fake = fakeSpawn(({ args }) => ({ stdout: args[0] === '--version' ? versionOutput.opencode : 'ok' }))
    const result = await detectExecutor('opencode', {
      spawn: fake.spawn,
      env: { PATH: String.raw`C:\Users\USER\AppData\Roaming\npm`, PATHEXT: '.COM;.EXE;.BAT;.cmd' },
      platform: 'win32',
      fileExists: async (file) => file === `${base}.cmd`,
      overridePath: path === base ? { opencode: base } : undefined,
      probeLogin: true,
      readFile: async (file) => {
        assert.equal(file, `${base}.cmd`)
        return fixture
      },
    })
    assert.equal(result.path, path)
    assert.deepEqual(result.entry, { bin: exe, args: [] })
    assert.equal(result.version, versions.opencode)
    assert.equal(result.loggedIn, true)
    assert.equal(result.error, undefined)
    assert.deepEqual(
      fake.calls.map(({ bin, args }) => [bin, ...args]),
      [
        [exe, '--version'],
        [exe, ...loginArgs.opencode],
      ],
    )
  }
})

test('Windows .cmd 垫片用 node 调用真实入口，并给登录参数加入口前缀', async () => {
  const path = String.raw`C:\Tools\Agent CLI\opencode.cmd`
  const entry = String.raw`C:\Tools\Agent CLI\node_modules\opencode-ai\bin\opencode`
  const reads: string[] = []
  const fake = fakeSpawn(({ args }) => ({ stdout: args.includes('--version') ? versionOutput.opencode : 'ok' }))
  const result = await detectExecutor('opencode', {
    spawn: fake.spawn,
    env: { PATH: String.raw`C:\Tools\Agent CLI;C:\ignored`, PATHEXT: '.COM;.EXE;.BAT;.cmd' },
    platform: 'win32',
    fileExists: async (file) => file === path || file === String.raw`C:\ignored\opencode.cmd`,
    probeLogin: true,
    readFile: async (file, encoding) => {
      reads.push(file)
      assert.equal(encoding, 'utf8')
      return nodeShim
    },
  })
  assert.deepEqual(reads, [path])
  assert.equal(result.path, path)
  assert.deepEqual(result.entry, { bin: 'node', args: [entry] })
  assert.equal(result.version, versions.opencode)
  assert.equal(result.loggedIn, true)
  assert.deepEqual(
    fake.calls.map(({ bin, args }) => [bin, ...args]),
    [
      ['node', entry, '--version'],
      ['node', entry, ...loginArgs.opencode],
    ],
  )
})

test('Windows 按默认 PATHEXT 顺序命中 .CMD 并解析垫片', async () => {
  const path = String.raw`C:\Tools\opencode.CMD`
  const checked: string[] = []
  const reads: string[] = []
  const fake = fakeSpawn(() => ({ stdout: versionOutput.opencode }))
  const result = await detectExecutor('opencode', {
    spawn: fake.spawn,
    env: { PATH: String.raw`C:\Tools` },
    platform: 'win32',
    fileExists: async (file) => {
      checked.push(file)
      return file === path
    },
    readFile: async (file) => {
      reads.push(file)
      return nodeShim
    },
  })
  assert.deepEqual(checked, [String.raw`C:\Tools\opencode.COM`, String.raw`C:\Tools\opencode.EXE`, String.raw`C:\Tools\opencode.BAT`, path])
  assert.deepEqual(reads, [path])
  assert.equal(result.path, path)
  assert.deepEqual(result.entry, { bin: 'node', args: [String.raw`C:\Tools\node_modules\opencode-ai\bin\opencode`] })
  assert.equal(result.version, versions.opencode)
})

test('Windows overridePath 指定无扩展名文件且没有同目录 .cmd 时直接执行', async () => {
  const path = String.raw`C:\Tools\claude`
  const fake = fakeSpawn(() => ({ stdout: versionOutput.claude }))
  const result = await detectExecutor('claude', {
    spawn: fake.spawn,
    env: { PATH: String.raw`C:\Tools` },
    platform: 'win32',
    overridePath: { claude: path },
    readFile: async () => {
      throw Object.assign(new Error('文件不存在'), { code: 'ENOENT' })
    },
  })
  assert.deepEqual(result.entry, { bin: path, args: [] })
  assert.equal(result.version, versions.claude)
  assert.equal(result.error, undefined)
})

test('版本从 stdout 和 stderr 中匹配第一个三段版本号', async () => {
  const fake = fakeSpawn(() => ({ stdout: '没有版本\n', stderr: 'codex-cli 0.155.1; latest 9.9.9' }))
  const result = await detectExecutor('codex', { spawn: fake.spawn, overridePath: { codex: '/bin/codex' }, platform: 'linux' })
  assert.equal(result.version, '0.155.1')
  assert.equal(result.error, undefined)
})

test('版本不可解析保留原文，仍按要求进行登录探测', async () => {
  const fake = fakeSpawn(({ args }) => (args[0] === '--version' ? { stdout: 'nightly build 尚无版本' } : { stdout: 'ok' }))
  const result = await detectExecutor('claude', {
    spawn: fake.spawn,
    overridePath: { claude: '/bin/claude' },
    platform: 'linux',
    probeLogin: true,
  })
  assert.equal(result.found, true)
  assert.equal(result.version, undefined)
  assert.match(result.error!, /nightly build 尚无版本/)
  assert.equal(result.loggedIn, true)
  assert.deepEqual(
    fake.calls.map(({ args }) => args),
    [['--version'], loginArgs.claude],
  )
})

test('登录失败保留 stderr 尾部原文，并限制为 300 字', async () => {
  const stderr = `${'x'.repeat(400)}\n登录失败：请重新认证`
  const fake = fakeSpawn(({ args }) =>
    args[0] === '--version' ? { stdout: versionOutput.codex } : { code: 1, stdout: '其他信息', stderr },
  )
  const result = await detectExecutor('codex', {
    spawn: fake.spawn,
    overridePath: { codex: '/bin/codex' },
    platform: 'linux',
    probeLogin: true,
  })
  assert.equal(result.loggedIn, false)
  assert.equal(result.version, versions.codex)
  assert.match(result.error!, /登录失败：请重新认证$/)
  assert.ok(result.error!.length <= 300)
})

test('登录失败且 stderr 为空时使用 stdout 原文', async () => {
  const fake = fakeSpawn(({ args }) =>
    args[0] === '--version' ? { stdout: versionOutput.opencode } : { code: 2, stdout: 'Provider 未登录，请先认证' },
  )
  const result = await detectExecutor('opencode', {
    spawn: fake.spawn,
    overridePath: { opencode: '/bin/opencode' },
    platform: 'linux',
    probeLogin: true,
  })
  assert.equal(result.loggedIn, false)
  assert.match(result.error!, /Provider 未登录，请先认证/)
})

test('版本超时 kill 后立即返回，found 仍为 true', async () => {
  const fake = fakeSpawn(() => ({ hang: true }))
  const result = await detectExecutor('claude', {
    spawn: fake.spawn,
    env: { PATH: '/bin' },
    platform: 'linux',
    fileExists: async (file) => file === '/bin/claude',
    timeoutMs: 20,
  })
  assert.equal(result.found, true)
  assert.equal(result.version, undefined)
  assert.match(result.error!, /claude.*--version.*超时.*20ms/)
  assert.equal(fake.killed.length, 1)
  assert.deepEqual(fake.killed[0].args, ['--version'])
})

test('登录探测超时也会 kill，并返回 loggedIn=false', async () => {
  const fake = fakeSpawn(({ args }) => (args[0] === '--version' ? { stdout: versionOutput.codex } : { hang: true }))
  const result = await detectExecutor('codex', {
    spawn: fake.spawn,
    platform: 'linux',
    overridePath: { codex: '/bin/codex' },
    timeoutMs: 20,
    probeLogin: true,
  })
  assert.equal(result.found, true)
  assert.equal(result.loggedIn, false)
  assert.match(result.error!, /超时/)
  assert.equal(fake.killed.length, 1)
})

test('同步 spawn 异常写入 error，不向调用方抛出', async () => {
  const fake = fakeSpawn(() => ({ throwError: new Error('spawn EINVAL 原始原因') }))
  const result = await detectExecutor('codex', {
    spawn: fake.spawn,
    platform: 'win32',
    overridePath: { codex: String.raw`C:\Tools\codex.exe` },
  })
  assert.equal(result.found, true)
  assert.match(result.error!, /spawn EINVAL 原始原因/)
})

test('子进程 error 事件保留原文，后续 close 不覆盖错误', async () => {
  const fake = fakeSpawn(() => ({ error: new Error('spawn ENOENT 原始原因') }))
  const result = await detectExecutor('codex', { spawn: fake.spawn, platform: 'linux', overridePath: { codex: '/bin/codex' } })
  assert.equal(result.found, true)
  assert.match(result.error!, /spawn ENOENT 原始原因/)
})

test('垫片读取失败保留原文，找到命令但不能执行时 loggedIn=false', async () => {
  const fake = fakeSpawn(() => ({ stdout: versionOutput.opencode }))
  const result = await detectExecutor('opencode', {
    spawn: fake.spawn,
    platform: 'win32',
    overridePath: { opencode: String.raw`C:\Tools\opencode.cmd` },
    probeLogin: true,
    readFile: async () => {
      throw new Error('EACCES 垫片不可读取')
    },
  })
  assert.equal(result.found, true)
  assert.equal(result.loggedIn, false)
  assert.match(result.error!, /EACCES 垫片不可读取/)
  assert.equal(fake.calls.length, 0)
})

test('无法解析的 .cmd 不直接 spawn，也不经 shell 执行', async () => {
  const fake = fakeSpawn(() => ({ stdout: '不应该执行' }))
  const result = await detectExecutor('opencode', {
    spawn: fake.spawn,
    platform: 'win32',
    overridePath: { opencode: String.raw`C:\Tools\opencode.cmd` },
    probeLogin: true,
    readFile: async () => 'echo unsupported',
  })
  assert.equal(result.found, true)
  assert.equal(result.loggedIn, false)
  assert.ok(result.error)
  assert.equal(fake.calls.length, 0)
})

test('三家并行检测时一个失败不影响另外两家的结果', async () => {
  const fake = fakeSpawn((call) =>
    call.bin === '/opt/agents/codex' ? { throwError: new Error('codex 无法启动') } : successfulScript(call),
  )
  const results = await detectExecutors({
    spawn: fake.spawn,
    env: { PATH: '/opt/agents' },
    platform: 'linux',
    fileExists: async (file) => ids.some((id) => file === `/opt/agents/${EXECUTOR_BIN_NAMES[id]}`),
  })
  assert.deepEqual(
    results.map(({ id }) => id),
    ids,
  )
  assert.equal(results[0].version, versions.claude)
  assert.match(results[1].error!, /codex 无法启动/)
  assert.equal(results[2].version, versions.opencode)
})

for (const id of ['gemini', 'qwen'] as const) {
  test(`${id}：Windows 中文路径 npm .cmd 解析，版本只启动一次，不调用模型`, async () => {
    const path = `C:\\编码工具\\${id}.cmd`
    const fake = fakeSpawn(() => ({ stdout: versionOutput[id] }))
    const shim = nodeShim.replace('opencode-ai\\bin\\opencode', `${id}-cli\\index.js`)
    const result = await detectExecutor(id, {
      spawn: fake.spawn,
      platform: 'win32',
      env: { PATH: 'C:\\编码工具', PATHEXT: '.cmd', GEMINI_API_KEY: 'fake', OPENAI_API_KEY: 'fake' },
      fileExists: async (file) => file === path,
      readFile: async () => shim,
      probeLogin: true,
    })
    assert.equal(result.path, path)
    assert.deepEqual(result.entry, { bin: 'node', args: [`C:\\编码工具\\node_modules\\${id}-cli\\index.js`] })
    assert.equal(result.version, versions[id])
    assert.equal(result.loggedIn, true)
    assert.equal(result.loginProbe, 'local')
    assert.equal(fake.calls.length, 1)
  })

  test(`${id}：凭据目录覆盖、损坏/空/过期文件及缺失密钥的离线探测`, async () => {
    for (const [content, expected] of [
      ['{"refresh_token":"fake-refresh"}', true],
      [JSON.stringify({ access_token: 'fake-access', expiry_date: Date.now() + 60_000 }), true],
      ['{"access_token":"expired","expiry_date":1}', false],
      ['{}', false],
      ['[]', false],
      ['broken', false],
      ['', false],
    ] as const) {
      const fake = fakeSpawn(() => ({ stdout: versionOutput[id] }))
      const reads: string[] = []
      const result = await detectExecutor(id, {
        spawn: fake.spawn,
        platform: 'linux',
        overridePath: { [id]: `/bin/${id}` },
        env: { HOME: '/home/user', GEMINI_CLI_HOME: '/custom', QWEN_HOME: '/custom/.qwen', DASHSCOPE_API_KEY: 'alone-not-enough' },
        readFile: async (file) => {
          reads.push(file)
          return content
        },
        probeLogin: true,
      })
      assert.deepEqual(reads, [`/custom/.${id}/oauth_creds.json`])
      assert.equal(result.loggedIn, expected)
      assert.equal(result.loginProbe, 'local')
      assert.equal(fake.calls.length, 1)
    }
    const fake = fakeSpawn(() => ({ stdout: versionOutput[id] }))
    const result = await detectExecutor(id, {
      spawn: fake.spawn,
      platform: 'win32',
      overridePath: { [id]: `C:\\Tools\\${id}.exe` },
      env: { USERPROFILE: 'C:\\用户' },
      probeLogin: true,
      readFile: async (file) => {
        assert.equal(file, `C:\\用户\\.${id}\\oauth_creds.json`)
        throw new Error('不存在')
      },
    })
    assert.equal(result.loggedIn, false)
    assert.equal(fake.calls.length, 1)
  })
}

test('Gemini：GOOGLE_API_KEY 作为离线线索，不读取凭据文件', async () => {
  const fake = fakeSpawn(() => ({ stdout: versionOutput.gemini }))
  const result = await detectExecutor('gemini', {
    spawn: fake.spawn,
    platform: 'linux',
    overridePath: { gemini: '/bin/gemini' },
    env: { GOOGLE_API_KEY: 'fake-key' },
    probeLogin: true,
    readFile: async () => {
      assert.fail('不应读取凭据文件')
    },
  })
  assert.equal(result.loggedIn, true)
  assert.equal(fake.calls.length, 1)
})

test('Cursor / Copilot / Aider：按专属命令名查找并解析本地配置凭据线索', async () => {
  const fake = fakeSpawn((call) => ({
    stdout: call.bin.includes('cursor-agent') ? 'cursor-agent 0.42.0' : call.bin.includes('copilot') ? '1.0.4' : '0.85.1',
  }))

  const cursorMissing = await detectExecutor('cursor', {
    spawn: fake.spawn,
    platform: 'linux',
    env: { PATH: '/opt/agents' },
    fileExists: async (file) => file === '/opt/agents/cursor',
  })
  assert.equal(cursorMissing.found, false, '不应误匹配桌面版 cursor 命令')
  assert.match(cursorMissing.error!, /cursor-agent/)

  const cursorFound = await detectExecutor('cursor', {
    spawn: fake.spawn,
    platform: 'linux',
    env: { PATH: '/opt/agents', HOME: '/home/u' },
    fileExists: async (file) => file === '/opt/agents/cursor-agent',
    readFile: async (file) => (file === '/home/u/.cursor/cli-config.json' ? '{"accessToken":"tok"}' : '{}'),
    probeLogin: true,
  })
  assert.equal(cursorFound.found, true)
  assert.equal(cursorFound.loggedIn, true)
  assert.equal(cursorFound.loginProbe, 'local')

  const copilotFound = await detectExecutor('copilot', {
    spawn: fake.spawn,
    platform: 'linux',
    overridePath: { copilot: '/bin/copilot' },
    env: { HOME: '/home/u' },
    readFile: async (file) => (file === '/home/u/.copilot/config.json' ? '{"oauth_token":"ghu_xxx"}' : '{}'),
    probeLogin: true,
  })
  assert.equal(copilotFound.loggedIn, true)

  const aiderFound = await detectExecutor('aider', {
    spawn: fake.spawn,
    platform: 'linux',
    overridePath: { aider: '/bin/aider' },
    env: { HOME: '/home/u' },
    readFile: async (file) => (file === '/home/u/.aider.conf.yml' ? 'deepseek-api-key: sk-xxx\n' : ''),
    probeLogin: true,
  })
  assert.equal(aiderFound.loggedIn, true)
})
