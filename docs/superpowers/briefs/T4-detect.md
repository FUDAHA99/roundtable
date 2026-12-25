# T4（Codex 部分）：执行者检测 `packages/core/src/executor/detect.ts`

你在 roundtable 单仓的一个 git worktree 里工作（分支 `codex/T4`）。仓库是 npm workspaces：核心库在 `packages/core`（TypeScript，ESM，`.js` 后缀导入，zod v4，测试用 `node:test`）。先在仓库根目录运行 `npm install`，再开始。

## 目标

写一个纯 Node 模块，检测本机装了哪些编码 agent CLI，供应用的设置页和首启向导调用。三个 CLI：`claude`（Claude Code）、`codex`（OpenAI Codex CLI）、`opencode`（OpenCode）。

## 必须实现的接口（放在 `packages/core/src/executor/detect.ts`，签名不要改）

```ts
import type { spawn as nodeSpawn } from 'node:child_process'

export type ExecutorId = 'claude' | 'codex' | 'opencode'

export type ExecutorInfo = {
  id: ExecutorId
  found: boolean
  /** PATH 上找到的文件，或 overridePath 本身 */
  path?: string
  /** 真正用来 spawn 的命令：普通可执行文件是 { bin: path, args: [] }；npm 的 .cmd 垫片解析成 { bin: 'node', args: ['<真实 js 入口的绝对路径>'] } */
  entry?: { bin: string; args: string[] }
  /** 形如 2.1.276 的三段版本号；解析不出则 undefined，并把原文放进 error */
  version?: string
  /** 只有 probeLogin=true 且 found 时才有值：最小调用成功 true，失败 false */
  loggedIn?: boolean
  /** 任一步失败的原因原文，截到 300 字 */
  error?: string
}

export type DetectDeps = {
  spawn?: typeof nodeSpawn
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  /** 用户在设置里手填的路径，按 id 覆盖 PATH 查找 */
  overridePath?: Partial<Record<ExecutorId, string>>
  /** 是否做登录探测（会真的调用一次模型，默认 false） */
  probeLogin?: boolean
  /** 每个子进程的超时，默认 8000 */
  timeoutMs?: number
  readFile?: (path: string, encoding: 'utf8') => Promise<string>
}

export async function detectExecutors(deps?: DetectDeps): Promise<ExecutorInfo[]>   // 三个都测，顺序 claude, codex, opencode，并行执行
export async function detectExecutor(id: ExecutorId, deps?: DetectDeps): Promise<ExecutorInfo>

/** 解析 npm 生成的 Windows .cmd 垫片，找出 node 入口脚本的绝对路径；不是垫片或解析不出返回 null */
export function parseCmdShim(cmdText: string, cmdPath: string): string | null
```

## 行为要求

1. **查找**：`overridePath[id]` 优先；否则 Windows（`platform === 'win32'`）用 `where.exe <id>`、其他平台用 `which <id>`，取输出第一行。找不到 → `found: false`，`error` 写"PATH 上没有 <id>"。
2. **.cmd 垫片**：Windows 上找到的路径若以 `.cmd` 结尾（或同目录存在 `<name>.cmd` 而找到的文件无扩展名），读取它并用 `parseCmdShim` 解析出 js 入口，`entry = { bin: 'node', args: [入口绝对路径] }`。原因：Node 在 Windows 上不经 shell 直接 spawn `.cmd` 会同步抛 EINVAL（第一阶段踩过）。本机真实样本：`C:\Users\张明\AppData\Roaming\npm\opencode.cmd`，请读它的内容做成测试夹具（复制到 `packages/core/test/fixtures/executors/opencode.cmd`，把用户名部分替换成 `USER`）。垫片里入口写法是 `"%dp0%\node_modules\opencode-ai\bin\opencode"` 一类，`%dp0%` 是 .cmd 所在目录，解析时替换成 `dirname(cmdPath)`，再去掉引号。入口文件如果没有扩展名，就原样返回（node 能直接执行）。
3. **版本**：spawn `entry.bin entry.args... --version`，stdout+stderr 里第一个 `\d+\.\d+\.\d+` 作为 `version`。本机真实输出：claude `2.1.276 (Claude Code)`，codex `codex-cli 0.155.1`，opencode `1.18.32`。
4. **登录探测**（仅 `probeLogin: true`）：
   - claude：`-p 回复ok --output-format text --max-turns 1`
   - codex：`exec 回复ok -s read-only --skip-git-repo-check --ephemeral`
   - opencode：`run 回复ok --format json`
   退出码 0 视为 `loggedIn: true`；否则 false，`error` 放 stderr 或 stdout 尾部原文。
5. **超时**：每个子进程 `timeoutMs` 后 `kill()`，记 `error: '<id> --version 超时（8000ms）'` 之类的中文。
6. 所有 spawn 都**不经 shell**（不传 `shell: true`），`windowsHide: true`。
7. 任何异常都不抛出，全部落进 `ExecutorInfo.error`；`detectExecutors` 用 `Promise.all`，一个失败不影响其他。

## 测试（`packages/core/test/executor-detect.test.ts`）

用一个假的 `spawn`（返回带 `stdout`/`stderr` EventEmitter 和 `on('close')` 的对象，按命令名与参数返回剧本）覆盖：

- 三家都找到，版本正确解析（用上面的真实输出字串）。
- Windows 上 opencode 是 .cmd 垫片：`parseCmdShim` 用夹具解析出入口，`entry.bin === 'node'`。
- `where` 找不到 → `found: false`，不再调 `--version`。
- `probeLogin: false` 时不发起任何登录探测调用；`true` 时三家的参数与上面一致（断言参数数组）。
- 登录探测退出码非 0 → `loggedIn: false` 且 `error` 含原文。
- 超时 → `error` 含"超时"，`found` 仍为 true（找到了，只是没拿到版本）。
- `overridePath` 优先于 `where`。
- `parseCmdShim` 对非垫片文本返回 null。

## 约束

- 只新建/修改：`packages/core/src/executor/detect.ts`、`packages/core/test/executor-detect.test.ts`、`packages/core/test/fixtures/executors/opencode.cmd`。不要改别的文件。
- 不要 `git commit`。
- 完成前在仓库根目录运行 `npm run typecheck` 与 `npm test`，两者都必须通过（现有 238 个测试加你的新测试）。
- 代码注释和错误文案用中文；导入用 `.js` 后缀（NodeNext）；不要引入新依赖。
- 最后用三到五句话总结你改了什么、测试结果如何、有什么没把握的地方。
