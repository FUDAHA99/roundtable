# roundtable-bridge

## 这是什么

几个 AI 人设在 qunica 房间里讨论，讨论记录交给这座桥：

1. `extract`：读一份讨论记录（qunica 房间，或本地 markdown / JSONL），让 9router 后面的模型提取决议、分歧、待定问题和行动项，写进一个会话目录。
2. `handoff`：在终端里逐条确认行动项（选中、改标题、改指派），确认后用 `multica` CLI 三步建 issue（create → assign → status todo），结果逐条写回会话目录。
3. `sync`：拉取已建 issue 在 Multica 里的状态、新评论、最近一次运行和执行日志，拼成中文摘要，落盘并可选发回原来的 qunica 房间，作为下一场讨论的开场。

桥不认引擎：输入只是"一份讨论记录"，qunica 是来源之一。不做无人值守——行动项必须经人确认才会变成 issue。

## 准备

- **Node ≥ 22**（`package.json` 的 `engines`），然后 `npm install`。
- **multica CLI 0.6.0** 已登录：`multica login`，再确认 `multica workspace list --output json` 能输出。会话过期时 CLI 把提示写到 stdout 并以 exit 3 退出，桥的预检会把它翻译成"请先运行 multica login"。Windows 上如果 PATH 里的 `multica` 是 `.cmd/.bat` 垫片，Node 不经 shell 拒绝执行（EINVAL），把配置里的 `multica.bin` 改成 `multica.exe` 的完整路径（桌面版通常在 `%LOCALAPPDATA%\Programs\@multicadesktop\resources\app.asar.unpacked\resources\bin\multica.exe`）。
- **9router** 运行中（默认 `http://localhost:20128/v1`），并且配置的模型有可用的 provider 凭证。`extract` 开始前、`sync --summarize` 在拉取完成后写游标之前，各会 `GET /models` 探测一次。
- **qunica（可选）**：只有 `extract --qunica` 和 `sync --post` 需要。qunica 桌面版运行中（默认 `http://127.0.0.1:8765`），凭据见下一节。

## 配置

把 `roundtable.config.example.json` **手工复制**为 `roundtable.config.json`（程序不会替你生成；这个文件是本机私有的，已在 `.gitignore`），按需修改：

```json
{
  "llm": { "baseUrl": "http://localhost:20128/v1", "model": "ocg/glm-5.3", "apiKeyEnv": "ROUNDTABLE_LLM_KEY" },
  "qunica": { "baseUrl": "http://127.0.0.1:8765", "tokenEnv": "QUNICA_TOKEN" },
  "multica": {
    "bin": "multica",
    "projectId": "<multica project list --output json 里的 id>",
    "roleToAgent": { "engineer": "<Multica 里的 agent 名>", "product": "<agent 名>" },
    "defaultAgent": "<agent 名>"
  },
  "sessionsDir": "sessions"
}
```

| 字段                   | 必填 | 说明                                                                                                                                                                                              |
| ---------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `llm.baseUrl`          | 是   | 9router 的 OpenAI 兼容端点。                                                                                                                                                                      |
| `llm.model`            | 是   | 交给 9router 的模型 id，必须是 9router 里已连接 provider 的模型，例如 OpenCode Go 的 `ocg/glm-5.3`、Claude Code 订阅的 `cc/claude-sonnet-5`；可用列表看 `GET http://localhost:20128/v1/models`。  |
| `llm.apiKeyEnv`        | 否   | 放 API key 的环境变量名，默认 `ROUNDTABLE_LLM_KEY`；没设置时发占位字符串 `local`。9router 0.5.x 默认开启"需要 API 密钥"，要么在后台"端点与密钥"页关掉这个开关，要么把后台里的密钥放进该环境变量。 |
| `llm.temperature`      | 否   | 采样温度，默认 0.2。有些模型只接受固定值（实测 `ocg/kimi-k2.7-code` 只允许 1），换模型报 `invalid temperature` 时改这里。                                                                         |
| `qunica.baseUrl`       | 否   | qunica 桌面版地址，默认 `http://127.0.0.1:8765`。                                                                                                                                                 |
| `qunica.tokenEnv`      | 否   | 放 qunica access_token 的环境变量名，默认 `QUNICA_TOKEN`。                                                                                                                                        |
| `multica.bin`          | 否   | `multica` 可执行文件，默认 `multica`（走 PATH）；Windows 见上一节。                                                                                                                               |
| `multica.projectId`    | 否   | 建 issue 时的 `--project`；不用就把这一行删掉（或设为空字串），留着示例里的占位文字会被原样传给 multica。用 `multica project list --output json` 查。                                             |
| `multica.roleToAgent`  | 否   | 提取出的角色（`engineer` / `product` / `design` / `ops` / `qa`）到 Multica agent 名的映射，不区分大小写；没命中用 `defaultAgent`，`handoff` 时还能改。                                            |
| `multica.defaultAgent` | 是   | 兜底的 agent 名。                                                                                                                                                                                 |
| `sessionsDir`          | 否   | 会话目录的根，默认 `sessions`（已在 `.gitignore`）。                                                                                                                                              |

敏感值都放环境变量。qunica 凭据两种给法，任选其一：

- `QUNICA_TOKEN=<access_token>`（变量名随 `qunica.tokenEnv`）。`npm run probe:qunica` 登录后会打印一个。
- `QUNICA_EMAIL` + `QUNICA_PASSWORD`（qunica 桌面版的本地账号），程序每次运行时向 `qunica.baseUrl` 登录换 token。

两种都没有时，`extract --qunica` 直接报错；`sync --post` 只落盘并说明。凭据有但登录失败（密码错、qunica 没启动）时两条命令都报错，`sync --post` 会先把摘要落盘。

PowerShell 里设置环境变量用 `$env:QUNICA_TOKEN = '...'`，cmd 用 `set QUNICA_TOKEN=...`。

## 用法

所有命令通过 `npm run bridge -- <子命令>` 运行，可加 `--config <file>` 指定配置文件（默认 `roundtable.config.json`）；`-h` / `--help` 显示用法，未知参数会报"参数不正确"并附用法。

### 1. 提取：`extract`

```
npm run bridge -- extract --file 讨论记录.md
npm run bridge -- extract --file 讨论记录.jsonl
npm run bridge -- extract --qunica <groupId> [--thread <threadId>] [--since 2026-09-28T00:00:00+08:00]
```

本地 markdown 格式：可选首行 `# 标题`，之后每条发言以 `## 发言者` 开头，正文延续到下一个 `## `（见 `test/fixtures/sample-transcript.md`）。JSONL 格式：每行一个 JSON，首行可为 `{"title": "..."}`，其余为 `{"speaker", "role", "text", "at"?}`，`role` 取 `human` / `agent` / `moderator`。markdown 和 qunica 来源按发言人名字猜角色：`我` / `user` / `human` / `你` 是 human，名字含"主持"或 `moderator` 是 moderator，其余是 agent。

`--qunica` 从房间最新一页往前翻到头（或翻到 `--since` 之前），跳过系统消息和非文本消息，房间名作为讨论标题。

成功后在 `<sessionsDir>/<本地日期>-<标题 slug>/` 下写四个文件，并打印摘要、决议、待定和行动项：

| 文件            | 内容                                                                                                                                                                                           |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `transcript.md` | 统一格式的讨论记录（首行 `# 标题`）。`handoff` 和 `sync` 从它取会话标题。                                                                                                                      |
| `extract.json`  | 模型输出：`summary` / `decisions` / `disagreements` / `open_questions` / `action_items`（`a1`, `a2`… 每项含 description、rationale、suggested_role、priority），加 `model` 和 `extracted_at`。 |
| `issues.json`   | 每个行动项一条：`id` / `title` / `status`（初始全部 `proposed`）/ `assignee`。后续命令只改这个文件。                                                                                           |
| `meta.json`     | 会话来源：`--qunica` 写 `{ "groupId", "threadId"? }`，`--file` 写 `{}`。`sync --post` 据此决定发回哪里。                                                                                       |

同一天同一标题再次提取时不会覆盖已有目录，而是写到 `…-2`、`…-3` 并在终端提示实际目录（已交接的会话及其 issue id 保持不变）；只想拉新增的讨论请加 `--since`。

### 2. 交接：`handoff`

```
npm run bridge -- handoff sessions/<目录>
```

先跑 `multica workspace list` 预检（未登录立刻退出并提示 `multica login`），然后列出行动项：

```
[1] high   支付回调幂等处理          → codex-dev
[2] medium 管理后台订单列表分页      → codex-dev
[3] low    对比视图移动端降级        → pm-agent
输入：all | 1,3（选中编号）| e2（改标题）| a2 <agent>（改指派）| d2（看描述）| q（退出）
```

`all` 选中全部，`1,3` 只选这几个（没选中的 `proposed` 项记为 `skipped`，下次可重新选）；`e2` 改第 2 项标题，`a2 codex-dev` 改指派，`d2` 看模型写的完整描述，`q` 什么都不建。全角逗号和全角数字也认。

确认后逐条三步建 issue：`issue create --status backlog`（描述写在会话目录里的 `desc-<id>.md`，运行时 cwd 设为会话目录）→ `issue assign --to <agent> --no-start` → `issue status todo`。每项完成立即写回 `issues.json`：

- `created`：带 `multica.issueId` / `multica.key` 和 `createdAt`。
- `failed`：记下停在哪一步（`step`）和 CLI 输出；再跑一次 `handoff` 选中它会从那一步续做，不重复建。
- `skipped`：看过但没建，再跑 `handoff` 可重新选中。

全部都是 `created` 时 `handoff` 直接提示去 `sync`。这条命令需要在真正的终端里运行（要读标准输入）。

### 3. 同步：`sync`

```
npm run bridge -- sync sessions/<目录> [--post] [--summarize]
```

对每个 `created` 的 issue 串行跑 `issue get`、`issue comment list --since`、`issue runs`、`issue run-messages --since`，只播报上次同步之后的新内容：状态"旧 → 新"、新评论、最近一次运行（含结果 / 错误 / PR）、执行日志末尾。没有变化的 issue 归到末尾一行一个。某个 issue 的 `issue get` 失败只在摘要里标注"本次拉取失败，已跳过"并给原因，其余照常；中途碰到会话过期则整个中止、什么都不写。

- 默认：摘要打印到终端，并写 `sessions/<目录>/sync-<本地日期>-<时分秒>.md`；成功拉到的 issue 在 `issues.json` 里推进 `cursor`（`lastCommentAt` / `lastCommentIds` / `lastRunId` / `lastRunSeq` / `lastStatus`），顶层写 `lastSyncAt`。
- `--summarize`：让 9router 把摘要压成 200 字内的要点，放在最前面；完整进度折叠在 `<details>` 里。模型不可达时命令失败、游标不动，下次重跑还能看到同样的新内容。
- `--post`：按 `meta.json` 的 `groupId` / `threadId` 以当前用户身份把摘要发回原房间同一线程。会话不是从 qunica 拉的，或两种凭据都没有，都只落盘并说明原因（正常退出）；有凭据但登录失败或 qunica 不可达，以及发回失败（非 2xx），都报错并点名已保存的文件，摘要不会丢。

会话目录里最终会有：`transcript.md`、`extract.json`、`issues.json`、`meta.json`、`desc-<id>.md`（每个建过的 issue 一份）、`sync-<日期>-<时分秒>.md`（每次同步一份）。

## 开发

```
npm run typecheck      # tsc --noEmit
npm test               # node:test + tsx，全部离线：注入假 runner / fetch / llm / 时钟
```

规矩：不 `process.exit()`（入口用 `process.exitCode`）；给用户看的字串是中文；先写失败的测试再写实现；临时目录在 `after()` 里清掉；不加依赖（只有 `openai` 和 `zod`）。

三个风险探测脚本，结果记在 `docs/probe-results.md`：

```
npm run probe:llm        # R1：9router 是否透传 response_format（环境变量 ROUNDTABLE_LLM_BASE / _MODEL / _KEY）
npm run probe:multica    # R2：不经 shell spawn multica.exe，看 --output json 输出
npm run probe:qunica     # R3：登录后打印 access_token、列群组、读消息（QUNICA_EMAIL / QUNICA_PASSWORD，可选 QUNICA_BASE / QUNICA_GROUP，QUNICA_POST_TEST=1 试发一条）
```

设计文档在 `docs/superpowers/specs/`，实施计划在 `docs/superpowers/plans/`。

## 已知限制

- **multica `--output json` 的形状没有实机核实过。** 探测时 CLI 会话已过期，`issue get` / `issue comment list` / `issue runs` / `issue run-messages` 只核对了子命令和参数存在。代码对"数组或包一层对象"、空输出、字面 `null` 都做了兼容，形状对不上时会在摘要里说明缺了哪个字段，而不是悄悄当成没有变化。`issue create --output json` 的返回只依赖 `id`（和可选的 `identifier`），对不上会干净地失败并提醒先到 Multica 里核对再重试。
- **qunica 的 REST 端点和字段名来自阅读前端源码**，本机没装 qunica，`probes/qunica-api.mjs` 没有跑过。假定的端点见 `src/source/qunica.ts` 头部注释；发消息时 `thread_id` 放在 body 里是猜的。字段名对不上时程序会 `console.warn` 点名字段，改动集中在该文件的"字段读取"一段。
- **评论 `--since` 的开闭区间和时间精度未知**：请求比游标早 1 秒发出，与游标同一时刻的评论按 id 去重，两种语义下都不漏不重。
- 摘要里的时间、会话目录名、`sync-*.md` 文件名都用本地时间；`issues.json` 里的 `createdAt` / `lastSyncAt` / 游标是 ISO（UTC）。
- Windows：`multica.bin` 可能要写 `multica.exe` 完整路径（见"准备"）；子进程一律不经 shell 启动，60 秒超时。

## 第三方

- `src/multica/cli.ts` 与 `src/multica/types.ts` 改造自 [Korkyzer/multica-mcp](https://github.com/Korkyzer/multica-mcp)（MIT），原始许可见 `THIRD_PARTY_NOTICES.md`。
- [qunica](https://github.com/sligter/qunica) 只通过 HTTP 调用，没有引入或修改它的代码（它没有 LICENSE）。
