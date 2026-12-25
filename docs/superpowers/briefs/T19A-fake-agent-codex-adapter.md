# T19 批 A：假 agent 进程 + Codex 适配器

你在 roundtable 单仓的一个 git worktree 里工作（分支 `codex/T19A`）。先在仓库根目录 `npm install`。核心库 `packages/core`（TypeScript，ESM，`.js` 后缀导入，zod v4，`node:test`）。

## 背景

Roundtable 的执行器把讨论产出的任务派给本机已装的编码 agent CLI 去做。运行器只认一个适配器接口，**先读这三个文件**：

- `packages/core/src/executor/adapter.ts`：`ExecutorAdapter`（`buildCommand` / `parseLine` / `finalize`）、`BuildCommandInput`、`Command`、`ParseState`、`oneLine`。
- `packages/core/src/executor/types.ts`：`Task`、`Policy`、`RunEvent`、`RunEventDraft`。
- `packages/core/test/fixtures/executors/codex-hello.jsonl`：Codex 0.155.1 真实的 `--json` 事件流样本（8 行：`thread.started`、`turn.started`、`item.started`、`item.completed`、`turn.completed`）；`codex-hello.last.txt` 是 `-o` 写出的最后一条消息。

本机核实过的 Codex 无人值守命令（见 `docs/probe-results.md` 第二阶段探测）：`codex exec - -C <dir> -s workspace-write --json -o <file> < prompt`，`-` 表示提示词从 stdin 读；`--approve-for-me` 走自动审批；`-s` 取 `read-only | workspace-write | danger-full-access`；`-m <model>` 指定模型；`--skip-git-repo-check` 允许非 git 目录；续跑 `codex exec resume <thread_id> - --json ...`（thread_id 来自 `thread.started` 事件；如果 `codex exec resume --help` 显示不同的参数形式，以你查到的为准并在总结里说明）。

## 要产出

### 1. `packages/core/test/helpers/fake-agent.mjs`

一个 Node 脚本，模拟任意一家 CLI 的子进程，供运行器测试用（Claude 会在 T18 里用它测队列、超时、取消）。行为由环境变量 `FAKE_AGENT_SCRIPT`（JSON 文件路径）控制：

```jsonc
{
  "readStdin": true,              // 先把 stdin 读完（提示词），可断言长度：把长度写到 stdout 的第一行 {"type":"fake.stdin","length":N}
  "steps": [
    { "line": "{\"type\":\"thread.started\",\"thread_id\":\"t1\"}" },      // 原样打一行到 stdout
    { "sleep": 50 },                                                        // 毫秒
    { "write": { "path": "hello.txt", "content": "你好" } },                 // 在 cwd 写文件（相对路径）
    { "stderr": "warning: something" },                                     // 打到 stderr
    { "hang": true },                                                       // 永久等待（测超时/取消）；收到 SIGTERM/SIGINT 也不退出，靠 kill 树
    { "lastMessage": "已完成" }                                             // 若命令行里有 `-o <file>`（或 `--output-last-message <file>`），把内容写到该文件
  ],
  "exitCode": 0
}
```

没有 `FAKE_AGENT_SCRIPT` 时打印一行 `{"type":"fake.noscript"}` 退出 2。所有输出行以 `\n` 结尾、UTF-8。

### 2. `packages/core/src/executor/adapters/codex.ts`

`export const codexAdapter: ExecutorAdapter`，`id: 'codex'`。

`buildCommand(input, entry)`：
- 基础：`[...entry.args, 'exec', '-', '-C', input.cwd, '--json', '-o', input.lastMessageFile, '--skip-git-repo-check']`，`stdin: input.prompt`。
- 权限档：`sandbox` → `['-s', 'workspace-write', '--approve-for-me']`；`full` → `['-s', 'danger-full-access']`。
- `input.model` 有则 `['-m', model]`。
- `input.resume` 有则改为 `[...entry.args, 'exec', 'resume', input.resume.agentSessionId, '-', ...其余同上]`（按你核实的实际语法）。
- `bin: entry.bin`。

`parseLine(line, state)`：解析 Codex 的 JSONL 事件为统一事件：
- `thread.started` → 记 `state.agentSessionId = thread_id`，返回 `[]`。
- `turn.started` / `turn.completed` / `item.started` → `[]`（`turn.completed` 若带 `usage` 记到 `state.usage`）。
- `item.completed`：按 `item.type`：
  - `agent_message` / `message`（文本）→ `{ type: 'text', text: item.text ?? item.content }`
  - `command_execution` → `{ type: 'tool_use', tool: 'command', input: oneLine(item.command) }` 以及若有 `aggregated_output` / `output` → 再一条 `{ type: 'tool_result', tool: 'command', output: oneLine(output) }`
  - `file_change` → `{ type: 'tool_use', tool: 'file_change', input: oneLine(changes 的路径列表) }`
  - `reasoning` → `[]`（不展示思考）
  - `error` → `{ type: 'error', text: item.message }`
  - 其他 → `{ type: 'raw', text: line }`
- `error`（顶层）→ `{ type: 'error', text: message }`
- 不是 JSON → `{ type: 'raw', text: line }`；空行 → `[]`。

请用夹具 `codex-hello.jsonl` 逐行核对真实字段名（用 `node -e` 打开看），**以真实样本为准**，上面的字段名若与样本不符以样本为准并在总结里指出。

`finalize({ events, state, lastMessageFile, readFile })`：`summary` 优先读 `lastMessageFile`（trim），读不到则取最后一条 `text` 事件；`agentSessionId` 取 `state.agentSessionId`。

### 3. 测试

- `packages/core/test/fake-agent.test.ts`：用 `spawn(process.execPath, [helper])` 真起假进程：按剧本输出行、写文件、写 `-o` 文件、指定退出码；`hang` 步骤下进程在 200ms 内不退出（然后 `kill` 掉）。
- `packages/core/test/codex-adapter.test.ts`：
  - `buildCommand` 两档参数快照（数组精确比对），含 model、resume。
  - `parseLine` 逐行喂 `codex-hello.jsonl`，得到的事件列表：无 `raw`；`state.agentSessionId` 等于样本里的 thread_id；文本事件内容与 `codex-hello.last.txt` 一致。
  - 非 JSON 行 → raw；顶层 error → error。
  - `finalize` 优先用 lastMessageFile，文件不存在时退回最后一条 text。

## 验收

仓库根目录 `npm run typecheck` 与 `npm test` 通过（核心包 335 + 你的新测试，后端 21）。

## 约束

- 只新建：`packages/core/test/helpers/fake-agent.mjs`、`packages/core/src/executor/adapters/codex.ts`、两个测试文件。不改 `adapter.ts` / `types.ts`。不引依赖。
- 不要 `git commit`。注释中文。最后三到五句总结：做了什么、测试数、字段名与我描述不一致的地方、resume 语法核实结果。
