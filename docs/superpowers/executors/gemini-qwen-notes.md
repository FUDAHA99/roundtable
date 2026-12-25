# Gemini CLI / Qwen Code 接入核实

查阅日期：2026-10-01。仅核对官方 README、文档与源码；本机没有安装两家 CLI，本文及夹具均不代表真机验证。

## 1. 来源与版本边界

- [Gemini README](https://github.com/google-gemini/gemini-cli/blob/main/README.md)、[无界面输出](https://geminicli.com/docs/cli/headless/)、[自动化教程](https://geminicli.com/docs/cli/tutorials/automation/)、[配置与参数](https://geminicli.com/docs/reference/configuration/)。
- [Qwen README](https://github.com/QwenLM/qwen-code/blob/main/README.md)、[无界面输出](https://qwenlm.github.io/qwen-code-docs/en/users/features/headless/)、[设置](https://qwenlm.github.io/qwen-code-docs/en/users/configuration/settings/)、[认证](https://qwenlm.github.io/qwen-code-docs/en/users/configuration/auth/)。
- 本次官方 main 源码快照：Gemini `c6bccb7ecbf6d8368d995455dd725ed34466faad`；Qwen `ed2af75c209e3190643e52e4ca202ca513fae39f`。线上文档/main 可能领先已发布 npm 版本；用户安装后需要对照 `--version`、`--help` 验收。

## 2. 调用、审批、模型与续跑

| 项目 | Gemini CLI | Qwen Code |
| --- | --- | --- |
| 命令 | `gemini`；Windows npm `gemini.cmd` | `qwen`；Windows npm `qwen.cmd` |
| 非交互输入 | 非 TTY stdin，或 `-p/--prompt <字符串>`；`-p` 内容追加到 stdin | stdin，或 `-p/--prompt <字符串>`；同样追加到 stdin |
| 本次命令 | stdin 直接发送完整提示词，`--output-format stream-json` | 同左，不开 `--include-partial-messages` |
| sandbox 档 | `--approval-mode auto_edit` | `--approval-mode auto-edit`（注意连字符） |
| full 档 | `--approval-mode yolo` | 同左 |
| 其他审批 | `default`、`plan`，`--yolo/-y` 仍支持 | `default`、`plan`、`auto`，`--yolo/-y` 仍支持 |
| 容器/系统沙箱 | `--sandbox/-s` 仍支持 | `--sandbox/-s` 仍支持 |
| 模型 | `-m/--model` | `-m/--model` |
| 续跑 | `--resume <sessionId>`，也可 latest/index | `--resume <sessionId>`；`--continue` 继续当前项目最近会话 |

本次依设计第 11 节，把 sandbox 档映射到编辑自动审批；这不等于操作系统隔离，也不自动允许任意 shell。无界面下需要审批的工具可能被拒绝。额外 `--sandbox` 依赖宿主沙箱/容器环境，本次不强制添加；原有 CLI 设置仍可能启用它。full 只放宽审批，不覆盖用户的沙箱设置。

Qwen 当前源码仍注册 `-p`，但已标记未来移除；stdin 无需它，故适配器不放空 `-p` 或重复提示词。[参数源码](https://github.com/QwenLM/qwen-code/blob/ed2af75c209e3190643e52e4ca202ca513fae39f/packages/cli/src/config/top-level-options.ts)。Gemini 的 `-p` 必须有字符串值，[参数源码](https://github.com/google-gemini/gemini-cli/blob/c6bccb7ecbf6d8368d995455dd725ed34466faad/packages/cli/src/config/config.ts)。

默认模型不在适配器硬编码：Gemini 受自动模型路由、账号权限与设置影响，源码基础常量为 `gemini-2.5-pro`；Qwen 的 `DEFAULT_QWEN_MODEL` 为 `coder-model`，OpenAI 兼容服务可以配置其它模型。依据：[Gemini models](https://github.com/google-gemini/gemini-cli/blob/c6bccb7ecbf6d8368d995455dd725ed34466faad/packages/core/src/config/models.ts)、[Qwen default model](https://github.com/QwenLM/qwen-code/blob/ed2af75c209e3190643e52e4ca202ca513fae39f/packages/core/src/utils/default-qwen-model.ts)。本次两家都使用原生续跑，不做静默失败后重试；会话必须保留在原设置目录，cwd 必须仍对应原项目。

## 3. 流式格式与总结

两家的 stream-json 都是一行一个 JSON，普通 json 格式不同：Gemini 是单对象（response/stats/error），Qwen 是消息数组。本次只解析 stream-json。

Gemini 官方当前 headless 页只列事件类型，**未查到该页完整 JSONL 示例**，字段以官方 [output/types.ts](https://github.com/google-gemini/gemini-cli/blob/c6bccb7ecbf6d8368d995455dd725ed34466faad/packages/core/src/output/types.ts) 为准：

- `init.session_id/model`；`message.role/content/delta`（assistant 分片拼接，user 不作为输出）。
- `tool_use.tool_name/tool_id/parameters`；`tool_result.tool_id/status/output/error`。
- `error.severity/message`；`result.status/error/stats`。`stats` 包含 input_tokens、output_tokens、total_tokens、cached、input、duration_ms、tool_calls、models。
- Gemini result 没有最终正文：在工具调用/用户消息边界结束一段助手文本，最终取最后一段连续 assistant 内容，不能只取最后一个 delta。

以下为 Qwen 官方 headless 文档的流式示例原文（其中 `...` 是原文占位符，并非合法、可运行的夹具）：

```json
{"type":"system","subtype":"session_start","uuid":"...","session_id":"..."}
{"type":"assistant","uuid":"...","session_id":"...","message":{...}}
{"type":"result","subtype":"success","uuid":"...","session_id":"..."}
```

来源：[Qwen headless 源文档](https://github.com/QwenLM/qwen-code/blob/ed2af75c209e3190643e52e4ca202ca513fae39f/docs/users/features/headless.md)，查阅于 2026-10-01。

Qwen `assistant.message.content` 是块数组：text/text、tool_use/id/name/input；工具结果在 `user.message.content` 的 tool_result/tool_use_id/content/is_error；`message.usage` 与 `result.usage` 记录用量，`result.result` 提供最终文本，`is_error/subtype` 表示结束状态。当前 system 初始化 subtype 是 `session_start`；适配器也接受历史 `init`。依据：[协议类型](https://github.com/QwenLM/qwen-code/blob/ed2af75c209e3190643e52e4ca202ca513fae39f/packages/cli/src/nonInteractive/types.ts)、[输出实现](https://github.com/QwenLM/qwen-code/blob/ed2af75c209e3190643e52e4ca202ca513fae39f/packages/cli/src/nonInteractive/io/StreamJsonOutputAdapter.ts)。

统一 RunEventDraft 没有 usage 类型：用量存 `state.usage`；不扩展前端协议。未知、畸形 JSON/事件保留 raw；已知终态输出 result/error。Qwen 总结优先采用成功 result 的最终正文，否则取最后一条主助手消息（合并该消息的多个 text 块），避免子代理文本覆盖主会话总结。

## 4. MCP 与工作区副作用

两家都支持用户/项目 `settings.json` 中的 `mcpServers`：Gemini 是 `~/.gemini/settings.json`、`.gemini/settings.json`；Qwen 是 `~/.qwen/settings.json`、`.qwen/settings.json`。`mcp add` 是修改持久设置的子命令，不是本次运行的注入参数。[Gemini MCP](https://geminicli.com/docs/tools/mcp-server/)、[Qwen MCP](https://qwenlm.github.io/qwen-code-docs/en/users/features/mcp/)。

Gemini 已查到 `GEMINI_CLI_HOME`（根目录，内部再加 `.gemini`）、`GEMINI_CLI_SYSTEM_SETTINGS_PATH`（覆盖系统设置路径）；未查到可直接传完整 MCP JSON 的运行参数。临时 HOME 会隔离现有 OAuth 凭据与续跑历史；系统设置路径替换则可能丢掉管理员策略；项目文件方案又需要覆盖、恢复及 git 排除管理。因此本次 **Gemini 暂不注入公司 MCP，忽略 mcpServers**，与现有 OpenCode 的降级方式一致，不创建配置文件，也不改 HOME 或 git 排除。用户自己的 Gemini MCP 设置仍由 CLI 自行加载。依据：[配置参考](https://geminicli.com/docs/reference/configuration/)、[设置加载源码](https://github.com/google-gemini/gemini-cli/blob/c6bccb7ecbf6d8368d995455dd725ed34466faad/packages/cli/src/config/settings.ts)。

Qwen 当前支持 `--mcp-config <JSON字符串或文件路径>`，本次选择内联 JSON（与 Claude 现有实现一致），不需要 Command.files，不在磁盘残留密钥，也不会进入 worktree diff。它与用户配置合并；未查到 `--strict-mcp-config`，因此不宣称隔离其它 MCP。配置中的 env 值必须是实际值，`parseMcpConfig` 不做环境变量展开，不写 `${变量}` 代替值。`$secret:NAME` 按现有 McpStore.resolved 在进入适配器前解出，队列负责运行命令/事件脱敏；适配器不读取密钥库。命令参数仍可能被同用户的进程查看工具看到，此行为与现有 Claude/Codex 适配器一致。[Qwen 参数定义](https://github.com/QwenLM/qwen-code/blob/ed2af75c209e3190643e52e4ca202ca513fae39f/packages/cli/src/config/top-level-options.ts)、[parseMcpConfig](https://github.com/QwenLM/qwen-code/blob/ed2af75c209e3190643e52e4ca202ca513fae39f/packages/cli/src/config/config.ts)。

Qwen 还支持 `QWEN_HOME`（直接指向 `.qwen` 配置目录，而不是其父目录），本次保留原设置目录以保留认证与会话。依据：[Storage](https://github.com/QwenLM/qwen-code/blob/ed2af75c209e3190643e52e4ca202ca513fae39f/packages/core/src/config/storage.ts)。

## 5. 版本与离线认证线索

`gemini --version`、`qwen --version` 都使用 CLI 的版本字符串；官方源码为版本选项提供包/构建版本，通常是 `x.y.z`，预览构建可带后缀。本次沿用现有提取首个三段版本号的方法，不声称已经取得本机版本或某个 npm 最新版本。[Gemini 参数定义](https://github.com/google-gemini/gemini-cli/blob/c6bccb7ecbf6d8368d995455dd725ed34466faad/packages/cli/src/config/config.ts)、[Qwen 版本函数](https://github.com/QwenLM/qwen-code/blob/ed2af75c209e3190643e52e4ca202ca513fae39f/packages/cli/src/utils/version.ts)。

两家新增的 probeLogin 仅检查本地认证线索，不启动模型请求，并附带 `loginProbe: "local"`：Gemini 识别 `GEMINI_API_KEY` / `GOOGLE_API_KEY` 或 `<GEMINI_CLI_HOME或用户home>/.gemini/oauth_creds.json`；Qwen 识别 `OPENAI_API_KEY` 或 `<QWEN_HOME或~/.qwen>/oauth_creds.json`。凭据文件需要可解析并包含非空 refresh_token，或尚未过期的 access_token。只存在空文件不算登录。`loggedIn=true` 仅表示找到线索，不能证明 token、账号额度、模型权限或网络可用；false 也可能只是采用了未覆盖的认证方式。

Qwen 的 `DASHSCOPE_API_KEY` 需要 modelProviders 的 envKey/selectedType 配置配合，不能单凭该变量判已登录，所以本次不把它当独立成功证据；Qwen 另支持 Anthropic、Gemini、Vertex provider，但本次离线探测不复刻全部 CLI 设置合并规则。Gemini 的 Vertex ADC、系统密钥存储、`.env`、设置中的 key 也不在本次扫描范围。**未查到无需联网即可确认凭据有效的通用命令**。依据：[Qwen 认证](https://qwenlm.github.io/qwen-code-docs/en/users/configuration/auth/)、[Qwen OAuth 文件](https://github.com/QwenLM/qwen-code/blob/ed2af75c209e3190643e52e4ca202ca513fae39f/packages/core/src/qwen/qwenOAuth2.ts)、[Gemini OAuth](https://github.com/google-gemini/gemini-cli/blob/c6bccb7ecbf6d8368d995455dd725ed34466faad/packages/core/src/code_assist/oauth2.ts)、[Gemini Storage](https://github.com/google-gemini/gemini-cli/blob/c6bccb7ecbf6d8368d995455dd725ed34466faad/packages/core/src/config/storage.ts)。

## 6. 验证边界与安装后的验收

- `gemini-hello.jsonl`、`qwen-hello.jsonl` 均依官方协议手工构造；同名 README 标明来源、日期与未经真机录制。
- 本地测试覆盖参数、两个 MCP（含密钥解析）、文本/工具/错误/raw/用量、会话与总结、Windows npm 垫片、离线认证、注册和 settings/API；这些不等于真实 CLI 执行。
- 2026-10-01 验证结果：`npm run typecheck` 退出 0，无 TypeScript 诊断（npm 对仓库已有 `-ws` 脚本写法有弃用警告）；`npm test` 退出 0，核心 540、后端 36、前端 97，共 673 项全部通过。修复了执行者 settings 部分更新时 prefault 重置未提交项的问题，并验证其它执行者更新不会关闭已启用的 Gemini/Qwen。
- 安装后分别记录 `--version`、`--help`，用中文长 stdin 执行编辑任务；核实 sandbox/full 审批、最后正文、用量与 session id；在同 cwd 使用捕获的 id 续跑。
- Qwen 用两个 echo MCP 服务实测 `$secret:`，检查日志脱敏及 git diff；Gemini 公司 MCP 当前不支持。不同安装版本的 Qwen `auto-edit`、`--mcp-config` 和 system subtype 尤其需要核对。

## 7. 前端待改清单（本分支不修改）

- `packages/web/src/stores/settings.ts`：`ExecutorId` 增加 gemini/qwen，继而更新 `Settings.executors` 及所有默认设置夹具；检测结果类型补 `loginProbe?: 'local'`。
- `packages/web/src/api/types.ts`：`executorLabels`，`Persona.defaultExecutor`、`Task.executor` 的联合类型增加两家（或与后端的开放字符串设计统一）。
- `packages/web/src/pages/SettingsPage.tsx`：`executorIds`、`executorNames`，由它们驱动的检测、路径、启停及默认执行者列表。
- `packages/web/src/pages/WizardPage.tsx`：`executorIds`、`executorNames`、`loginCommands`，本地认证线索的展示不能等同网络登录成功。
- `packages/web/src/components/PersonaEditor.tsx`：`draft.defaultExecutor` 对应的「默认执行者」select 选项增加两家。
- 检测接口实际在 `packages/server/src/app.ts` 的 `GET /api/executors`，不是 routes 目录；列表来自 server/index.ts 的 defaultDetect，队列适配器表来自注册表。`task-digest` 使用开放执行者 id，无三家穷举表需要扩展。
