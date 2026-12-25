# T19 批 B：Claude Code 与 OpenCode 适配器

你在 roundtable 单仓的一个 git worktree 里工作（分支 `codex/T19B`）。先在仓库根目录 `npm install`。核心库 `packages/core`（TypeScript，ESM，`.js` 后缀导入，`node:test`）。

## 背景

运行器只认 `ExecutorAdapter` 接口。**先读**：`packages/core/src/executor/adapter.ts`（接口与 `oneLine`）、`packages/core/src/executor/types.ts`、已完成的 `packages/core/src/executor/adapters/codex.ts` 与 `packages/core/test/codex-adapter.test.ts`（照它的结构写），以及两个真实事件流夹具：

- `packages/core/test/fixtures/executors/claude-hello.jsonl`：Claude Code 2.1.276 `claude -p --output-format stream-json --verbose --permission-mode acceptEdits` 的 6 行输出：`system`(subtype `init`，含 `session_id`)、`assistant`（`message.content[]` 里有 `tool_use` 块）、`rate_limit_event`、`user`（`message.content[]` 里有 `tool_result` 块，另有 `tool_use_result`）、`assistant`（`text` 块）、`result`（subtype `success`，含 `result` 文本、`is_error`、`num_turns`、`total_cost_usd`、`session_id`）。
- `packages/core/test/fixtures/executors/opencode-hello.jsonl`：OpenCode 1.18.32 `opencode run <提示> --format json --dir <目录> --auto` 的 7 行输出：`type` 为 `step_start` / `text` / `tool_use` / `step_finish`，每行带 `sessionID` 与 `part`（`part.type`、`part.text`、`part.tool`、`part.state.input` / `part.state.output`）。

本机核实过的命令（`docs/probe-results.md` 第二阶段探测 D2）：
- Claude Code：`claude -p --output-format stream-json --verbose --permission-mode <mode> [--allowedTools ...] [--model <m>] [--max-turns N] < prompt`。提示词走 stdin。续跑 `--resume <session_id>`。加 `--include-partial-messages` 可得流式增量（本任务不用，只按完整消息解析）。
- OpenCode：`opencode run <提示> --format json --dir <目录> --auto [--model provider/model]`。提示词是位置参数；**也支持从 stdin 读**：请核实 `opencode run --help` 是否有 stdin 方式，若没有就把提示词作为最后一个位置参数传（运行器会同时把 `stdin` 写进去，无害）。续跑 `-s <sessionID>`。

## 要产出

### `packages/core/src/executor/adapters/claude.ts` → `export const claudeAdapter: ExecutorAdapter`（`id: 'claude'`）

`buildCommand`：
- 基础：`[...entry.args, '-p', '--output-format', 'stream-json', '--verbose']`，`stdin: input.prompt`。
- 权限档：`sandbox` → `['--permission-mode', 'acceptEdits', '--allowedTools', 'Read', 'Edit', 'Write', 'MultiEdit', 'Glob', 'Grep', 'Bash(npm *)', 'Bash(pnpm *)', 'Bash(node *)', 'Bash(npx *)', 'Bash(git status*)', 'Bash(git diff*)', 'Bash(git log*)']`；`full` → `['--permission-mode', 'bypassPermissions']`。
- `input.model` → `['--model', model]`；`input.resume` → `['--resume', agentSessionId]`。
- `env: { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' }`（可选，减少遥测；如不确定该变量存在就不要加）。

`parseLine`：
- `system`：记 `state.agentSessionId = session_id`；返回 `[]`。
- `assistant`：遍历 `message.content`：`text` 块 → `{ type: 'text', text }`；`tool_use` 块 → `{ type: 'tool_use', tool: name, input: oneLine(input) }`。
- `user`：遍历 `message.content` 的 `tool_result` 块 → `{ type: 'tool_result', tool: 未知则省略, output: oneLine(content) }`（content 可能是字串或块数组，块数组取 text 拼接）。
- `result`：`subtype === 'success'` → `{ type: 'result', text: result }`；其他 subtype（如 `error_max_turns`、`error_during_execution`）→ `{ type: 'error', text: subtype + (result ? '：' + result : '') }`；同时 `state.agentSessionId ??= session_id`，`state.costUsd = total_cost_usd`。
- `rate_limit_event` 等其他已知类型 → `[]`；不认识的类型 → `[{ type: 'raw', text: line }]`；非 JSON → raw；空行 → `[]`。

`finalize`：`summary` 取最后一条 `result` 事件的 text，没有则最后一条 `text`；`agentSessionId` 取 `state.agentSessionId`。

### `packages/core/src/executor/adapters/opencode.ts` → `export const opencodeAdapter: ExecutorAdapter`（`id: 'opencode'`）

`buildCommand`：`[...entry.args, 'run', '--format', 'json', '--dir', input.cwd]`；`sandbox` 与 `full` 都是 `['--auto']`（OpenCode 没有更细的档，见设计 7.3）；`model` → `['--model', model]`；`resume` → `['-s', agentSessionId]`；最后加提示词位置参数 `input.prompt`（若核实到 stdin 方式则改用 stdin 并说明）；`stdin: input.prompt`。

`parseLine`：
- 任何行：`state.agentSessionId ??= sessionID`。
- `text` → `{ type: 'text', text: part.text }`（`part.time.end` 缺失表示还在流式生成，标 `partial: true`；完整时不标）。
- `tool_use` → `{ type: 'tool_use', tool: part.tool, input: oneLine(part.state?.input) }`，若 `part.state?.status === 'completed'` 且有 `output` 再补一条 `{ type: 'tool_result', tool: part.tool, output: oneLine(part.state.output) }`。
- `step_start` / `step_finish` → `[]`；`error` → `{ type: 'error', text: ... }`；其他 → raw。

`finalize`：`summary` 取最后一条非 partial 的 `text`；`agentSessionId` 取 state。

### 测试 `packages/core/test/claude-adapter.test.ts`、`packages/core/test/opencode-adapter.test.ts`

- `buildCommand` 两档参数快照，含 model 与 resume。
- `parseLine` 逐行喂真实夹具：无 `raw`；`agentSessionId` 等于夹具里的 session id；Claude 得到 `tool_use(Write)` → `tool_result` → `text` → `result`，`finalize().summary` 等于夹具 `result.result` 的文本；OpenCode 得到 `text` → `tool_use(write)`（含 `tool_result`）→ `text`，summary 是最后一条 text。
- Claude `result` 的 `subtype: 'error_max_turns'` → error 事件。
- 非 JSON → raw。

## 验收

仓库根目录 `npm run typecheck` 与 `npm test` 通过。

## 约束

- 只新建两个适配器文件和两个测试文件。不改接口、不改 codex 适配器、不引依赖。
- 不要 `git commit`。注释中文。最后三到五句总结：做了什么、测试数、与夹具不符之处、OpenCode 提示词传法的核实结果。
