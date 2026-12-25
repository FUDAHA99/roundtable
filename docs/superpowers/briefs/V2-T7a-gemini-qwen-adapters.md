# V2-T7a：Gemini CLI 与 Qwen Code 执行者适配器（核心 + 后端）

你在 roundtable 单仓的一个 git worktree 里工作（分支 `codex/V2-T7a`，从 `v2/executors` 切出），依赖已装好，有网络与 web 搜索。**本机没有安装 `gemini` 和 `qwen`**，所以这次的目标是：按官方文档核实参数与输出格式，写出适配器、检测、夹具与测试；真机验证留给用户装好之后。

## 先读

1. `docs/superpowers/specs/2026-09-30-roundtable-v0.2-design.md` 第 11 节「执行者扩展」、第 8 节 MCP 段、第 13 节 K10。
2. `packages/core/src/executor/adapter.ts`（接口）、`adapters/claude.ts`、`adapters/codex.ts`、`adapters/opencode.ts`（三家现成实现：buildCommand / parseLine / finalize、MCP 参数怎么拼、`$secret:` 怎么处理、续跑怎么传会话 id）、`adapters/declarative.ts`。
3. `packages/core/src/executor/detect.ts`（怎么找可执行文件、测版本、探登录）、`packages/core/src/executor/types.ts`（RunEventDraft 的事件种类）、`packages/core/src/registry/index.ts`（`registerBuiltinExecutors`）、`packages/core/src/executor/mcp.ts`（ResolvedMcpServer）。
4. `packages/server/src/index.ts`（`resolveEntry`、`detectExecutors`、适配器表怎么装进队列）、`packages/server/src/settings.ts`（`executors` 配置的 schema 与默认值）、`packages/server/src/routes/`（哪个接口返回执行者检测结果）。
5. 测试与夹具：`packages/core/test/fixtures/executors/*.jsonl`、`packages/core/test/` 里现有的适配器测试（找 `claude` / `codex` / `opencode` 相关的 test 文件照着写）。

## 第一步：核实参数（web 搜索，写进文档）

查 Gemini CLI（google-gemini/gemini-cli）与 Qwen Code（QwenLM/qwen-code，Gemini CLI 的分支）的**当前**官方文档与 README，核实并记录到 `docs/superpowers/ui/../executors/gemini-qwen-notes.md`（新建 `docs/superpowers/executors/` 目录）：

- 非交互调用：`-p/--prompt` 是否仍然可用、提示词能否走 stdin（我们三家都是 stdin 喂提示词，避免命令行长度与编码问题）。
- 流式 JSON 输出：`--output-format stream-json`（或 `json`）的**事件形状**：每行一个 JSON？字段名（type / role / content / tool call / tool result / usage / session id）？最后一条消息怎么拿？把文档里的示例原样抄进笔记，并标明来源 URL 与查阅日期。
- 审批 / 沙箱：`--approval-mode`（`default` / `auto_edit` / `yolo`）、`--yolo`、`--sandbox` 的现状；对应我们的 `Policy`（看 `types.ts` 里 sandbox / full 等档位怎么映射到 claude / codex 的参数）。
- 续跑：有没有 `--resume <sessionId>` 或等价物；没有就在笔记里写明「续跑退化为带上下文重新开始」。
- 模型：`-m/--model`。
- MCP：Gemini 的 MCP 服务器来自 `settings.json` 的 `mcpServers`（用户级 `~/.gemini/settings.json` 与项目级 `.gemini/settings.json`）；核实有没有命令行方式，或者是否可以用环境变量 / 临时 HOME 指定设置目录；Qwen 对应 `~/.qwen/settings.json`。给出我们能用的方案（例如：在 worktree 里写项目级 `.gemini/settings.json`，用 `Command.files` 落盘，任务结束后不留在 diff 里——注意 worktree 的 diff 会被审阅，所以要么写在工作区之外并用环境变量指定，要么把该文件加入排除；想清楚并写明）。
- 版本与登录探测：`gemini --version` / `qwen --version` 的输出形状；有没有不联网就能判断登录状态的办法（环境变量 `GEMINI_API_KEY` / `GOOGLE_API_KEY`、`~/.gemini/oauth_creds.json` 之类；Qwen 的 `~/.qwen/` 下凭据文件或 `OPENAI_API_KEY` / `DASHSCOPE_API_KEY`）。写明依据。
- 两家差异：Qwen Code 相对 Gemini CLI 有哪些参数不同（命令名、设置目录、默认模型、认证方式）。

查不到的就写「未查到」，不要编。

## 第二步：实现

- `packages/core/src/executor/adapters/gemini-family.ts`：一个工厂 `createGeminiFamilyAdapter({ id: 'gemini' | 'qwen', settingsDirName: '.gemini' | '.qwen', ... })`，导出 `geminiAdapter`、`qwenAdapter`。`buildCommand`：stdin 喂提示词（若文档说明 `-p` 不能与 stdin 同用，就用 `-p` 放短指令、长提示词走 stdin，或者按笔记里核实的方式）、`--output-format stream-json`、审批参数按 Policy 映射、`-m` 按 `model`、续跑按核实结果、MCP 按你定的方案（不支持就忽略并在笔记里说明，和 OpenCode 一样）。`parseLine`：按核实的事件形状映射到我们的 `RunEventDraft`（text / tool_use / tool_result / usage / raw…，看 `types.ts` 有哪些），记住会话 id；不认识的行 → raw。`finalize`：总结取最后一条助手文本；会话 id 从 state 取。
- `adapter.ts`：`ExecutorCliId` 加 `'gemini' | 'qwen'`，`BUILTIN_EXECUTOR_IDS` 加入；检查所有 `switch`/映射是否穷尽（typecheck 会告诉你）。
- `detect.ts`：加两家的可执行名（Windows 上是 `gemini.cmd` / `qwen.cmd`，看现有三家怎么处理 `.cmd`）、版本解析、登录探测（按笔记；探测不能联网阻塞超过现有的超时）。
- `registry/index.ts`：`registerBuiltinExecutors` 注册两家，名字「Gemini CLI」「Qwen Code」。
- `packages/server/src/settings.ts`：`executors.gemini` / `executors.qwen`（默认 `enabled: false`，和其它家同形）；`index.ts` 的适配器表与 `resolveEntry` 覆盖两家；任何按 id 穷举的地方（任务摘要里的执行者名、`task-digest`、`executorLabels` 之类若在 core/server 里）补齐。
- **不要改 `packages/web`**（UI 正在另一条分支重做，会冲突）。把前端需要跟着改的点列在笔记末尾：`stores/settings.ts` 的 `ExecutorId`、`api/types.ts` 的 `executorLabels`、`SettingsPage` / `WizardPage` 的执行者列表与 `executorNames`、`PersonaEditor` 的执行者下拉——精确到文件与标识符。

## 第三步：夹具与测试

- `packages/core/test/fixtures/executors/gemini-hello.jsonl`、`qwen-hello.jsonl`：按文档示例**手工构造**的流式输出（文件头一行注释说明「依据 <URL> 于 2026-10-01 手工构造，未经真机录制」——如果 jsonl 不允许注释，就放在同名 `.README.md` 里）。内容覆盖：一条助手文本、一次工具调用与结果、用量统计、结束 / 会话 id。
- 测试：`parseLine` 对夹具逐行解析得到预期事件；`buildCommand` 在 sandbox / full 两档策略、带 model、带续跑、带两个 MCP 服务器（含 `$secret:`）时的参数与 `files`；`finalize` 取到总结与会话 id；`detect` 的版本字符串解析；注册表里能拿到两家；server 的 settings schema 接受 `executors.gemini`。照现有三家的测试风格写。
- `npm run typecheck` 无输出、`npm test` 全绿（核心 + 后端；前端测试不该受影响）。

## 约束

- 只改 `packages/core`、`packages/server`、`docs/superpowers/executors/`。不改 `packages/web`、`apps/desktop`、`deploy/`。不引入依赖。
- 不要 `git commit`。中文注释与文案。
- 结束时五到八句总结：两家 CLI 核实到的关键参数（各一行）、哪些是「未查到 / 待真机核实」、改了哪些文件、测试数、前端待改清单在笔记哪一节。
