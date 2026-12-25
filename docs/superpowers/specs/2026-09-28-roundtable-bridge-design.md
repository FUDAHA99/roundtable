# roundtable-bridge 设计文档

日期：2026-09-28
状态：待用户评审

## 1. 背景与目标

用户想要"几个 AI 人设在一个房间里讨论，讨论结论交给 Multica 执行，执行结果回到下一轮讨论"的闭环。

对 108 个开源项目的扫描结论：没有项目做完整闭环；"讨论"这一半 qunica（sligter/qunica）覆盖得最好；"交接 Multica"这一半 Korkyzer/multica-mcp 已把 multica CLI 封装好。两者之间的桥没有人做过。

本项目第一阶段只做这座桥：**roundtable-bridge**。它把一份讨论记录变成经用户确认的 Multica issue，并把 Multica 的执行进度拉回来作为下一场讨论的开场。

设计原则：**桥不认引擎。** 输入是"一份讨论记录"，qunica 只是来源之一。两周后若决定自建讨论引擎（方案 A），桥原样接上。

## 2. 范围

第一阶段交付：

1. `bridge extract`：从 qunica 或本地文件读取讨论记录，用 9router 提取决议和行动项，写入会话目录。
2. `bridge handoff`：终端里逐条展示行动项，用户勾选、改标题、指定 agent 后创建 Multica issue。
3. `bridge sync`：拉取已建 issue 的状态、评论和执行日志，生成摘要，发回 qunica 房间或打印供粘贴。
4. 三个风险探测脚本（见第 9 节）。

## 3. 非目标

- 不写讨论引擎。人设、主持人点名、收敛判断全部由 qunica 负责。
- 不做网页界面。
- 不做无人值守自动建 issue。行动项必须经用户确认。
- 不修改 qunica（它没有 LICENSE，只能用不能改）。
- 不做跨会话的人设记忆。

## 4. 架构

```
qunica 桌面版 (127.0.0.1:8765, REST /api/v2, JWT)
      │ 读对话                                 ▲ 发回摘要
      ▼                                        │
┌──────────────────────── roundtable-bridge (Node/TS CLI) ────────────────────────┐
│  source/     transcript 来源：qunica API │ 本地 markdown/JSONL                     │
│  extract/    调 9router 提取 {决议, 分歧, 待定, 行动项} JSON                       │
│  handoff/    终端勾选确认 → multica CLI 建 issue → 回写 issues.json               │
│  sync/       按 since 游标拉 issue 状态/评论/执行日志 → 摘要 → 发回或打印         │
│  multica/    从 Korkyzer/multica-mcp 搬来的 CLI 适配层（MIT，保留版权头）          │
│  llm.ts      对 9router 的薄封装（JSON 输出，带降级解析）                          │
│  store.ts    会话目录读写，原子写入                                               │
└─────────────────────────────────────────────────────────────────────────────────┘
      │ spawn multica.exe                       │ HTTP
      ▼                                        ▼
  Multica 云端 (api.multica.ai)          9router (localhost:20128/v1)
```

技术选型：Node 22+，TypeScript，ESM。依赖仅 `openai`（指向 9router）、`zod`、`typescript`、`tsx`。终端交互和参数解析用 Node 内置的 `readline` 和 `util.parseArgs`。测试用 `node:test`。

## 5. 目录结构

```
roundtable/
  roundtable.config.json          配置（见第 6 节）
  package.json
  src/
    cli.ts                        入口，三个子命令
    commands/
      extract.ts                  extract 的编排：来源 → 提取 → 写会话目录（含 meta.json）
      handoff.ts                  handoff 的编排：预检 → 终端确认 → 三步建 issue
      sync.ts                     sync 的编排：预检 → 拉取 → 摘要 → 写游标 → 落盘 / 发回
    config.ts                     读配置并校验
    llm.ts                        9router 客户端
    store.ts                      会话目录和 issues.json 读写
    source/
      types.ts                    Transcript 与 TranscriptSource 接口
      qunica.ts                   qunica REST 来源
      file.ts                     markdown / JSONL 文件来源
    extract/
      schema.ts                   提取结果的 zod schema
      extract.ts                  提示词 + 调用 + 解析
    handoff/
      review.ts                   终端勾选/编辑交互
      create.ts                   调 multica 建 issue 的顺序逻辑
    sync/
      pull.ts                     按游标拉取
      digest.ts                   生成摘要
      post.ts                     发回 qunica 或打印
    multica/                      从 multica-mcp 搬来的 lib，只保留用到的命令
  probes/
    9router-json.mjs              R1 探测
    multica-spawn.mjs             R2 探测
    qunica-api.mjs                R3 探测
  sessions/                       运行时数据，gitignore
    2026-09-28-支付方案/
      transcript.md
      extract.json
      issues.json
      meta.json                   会话来自哪个 qunica 房间 / 线程（§7.4）
      desc-a1.md                  handoff 写给 issue create 的描述文件
      sync-2026-09-28-101500.md   每次 sync 的摘要
  test/
    fixtures/                     对话记录、LLM 回复、multica 输出样本
    *.test.ts
  docs/superpowers/specs/         本文档
  README.md                       准备、配置、用法、已知限制
```

## 6. 配置

`roundtable.config.json`，敏感值放环境变量：

```json
{
  "llm": { "baseUrl": "http://localhost:20128/v1", "model": "cc/claude-sonnet-4-6", "apiKeyEnv": "ROUNDTABLE_LLM_KEY" },
  "qunica": { "baseUrl": "http://127.0.0.1:8765", "tokenEnv": "QUNICA_TOKEN" },
  "multica": { "bin": "multica", "projectId": "<uuid>",
               "roleToAgent": { "engineer": "codex-dev", "product": "pm-agent" }, "defaultAgent": "codex-dev" },
  "sessionsDir": "sessions"
}
```

- `apiKeyEnv` 未设置时向 9router 发任意占位字符串（9router 本地端点免密）。
- `roleToAgent` 把提取出的 `suggested_role` 映射到 Multica agent 名，找不到用 `defaultAgent`，用户在确认环节仍可改。
- qunica 凭据两种给法：环境变量 `qunica.tokenEnv`（默认 `QUNICA_TOKEN`）里放 access_token；或同时设 `QUNICA_EMAIL` / `QUNICA_PASSWORD`，程序运行时向 `qunica.baseUrl` 登录换 token。两种都没有：`extract --qunica` 直接报错，`sync --post` 只落盘并说明。有凭据但登录失败或 qunica 不可达：两者都报错（`sync --post` 先落盘再报）。

## 7. 数据模型

### 7.1 Transcript（内部统一格式）

```ts
type Transcript = {
  source: 'qunica' | 'file'
  title: string
  messages: { speaker: string; role: 'human' | 'agent' | 'moderator'; text: string; at?: string }[]
}
```

### 7.2 extract.json

```ts
type Extract = {
  summary: string
  decisions: string[]
  disagreements: string[]
  open_questions: string[]
  action_items: {
    id: string                    // a1, a2 ...
    title: string
    description: string           // 给执行 agent 看的完整说明，含验收标准
    rationale: string             // 讨论中为什么这么定
    suggested_role: string
    priority: 'high' | 'medium' | 'low'
  }[]
  model: string
  extracted_at: string
}
```

### 7.3 issues.json

```ts
type IssueState = {
  items: {
    id: string                    // 对应 action_items.id
    title: string                 // 用户可能改过
    status: 'proposed' | 'created' | 'skipped' | 'failed'
    assignee?: string
    step?: 'create' | 'assign' | 'todo'   // failed 时停在哪一步；下次 handoff 从这一步续做（§10）
    multica?: { issueId: string; key: string }
    error?: string
    cursor?: {
      lastCommentAt?: string
      lastCommentIds?: string[]   // created_at 恰好等于 lastCommentAt 的评论 id：同一秒内的多条评论靠它去重
      lastRunId?: string
      lastRunSeq?: number
      lastStatus?: string         // 上次同步时 multica 里的状态；摘要据此显示"旧 → 新"
    }
    createdAt?: string
  }[]
  lastSyncAt?: string
}
```

写入规则：先写临时文件再 rename；每次运行只更新对应 item，不重建整个文件。

### 7.4 meta.json

```ts
type Meta = { groupId?: string; threadId?: string }   // 会话来自哪个 qunica 房间 / 线程
```

`extract` 总是写它：`--qunica` 记 groupId（和 `--thread` 给的 threadId），`--file` 写 `{}`。`sync --post` 据此把摘要发回原房间的同一线程；没有 groupId 就只落盘。Task 16 之前生成的会话没有这个文件，读取时按 `{}` 处理。

## 8. 命令与流程

### 8.1 `bridge extract`

```
bridge extract --qunica <groupId> [--thread <threadId>] [--since <iso>]    从 qunica 拉（需要 qunica 凭据，§6）
bridge extract --file <path>                                               从 markdown/JSONL 读
```

1. 来源产出 Transcript，保存为 `sessions/<日期>-<slug>/transcript.md`（slug 取自标题）。同一天同一标题再次提取不覆盖已有目录，而是写到 `…-2`、`…-3`（已交接的会话及其 issue id 保持不变），终端提示实际目录。
2. 组装提示词：讨论记录全文 + 提取要求（决议要可执行、行动项要含验收标准、用中文）。
3. 调 9router，要求 JSON。解析策略：优先 `response_format: json_object`；失败则从回复里截取第一个 `{...}` 块；zod 校验失败重试一次并附上错误；再失败退出，提示用 `--file` 手工整理。
4. 写 `extract.json`，终端打印摘要和行动项列表，并初始化 `issues.json`（全部 proposed）；最后写 `meta.json`（§7.4）。

### 8.2 `bridge handoff`

```
bridge handoff <会话目录>
```

终端展示：

```
[1] high   支付回调幂等处理          → codex-dev
[2] medium 管理后台订单列表分页      → codex-dev
[3] low    对比视图移动端降级        → pm-agent
输入：all | 1,3（选中编号）| e2（改标题）| a2 <agent>（改指派）| d2（看描述）| q（退出）
```

确认后逐条创建，顺序遵循 multica-mcp 记录的坑位（三步；`issue create` 支持 `--status`，backlog 在创建时直接给定）：

1. `multica issue create --title ... --description-file <会话目录内临时文件> --project <id> --priority ... --status backlog --output json`，不带 assignee。
2. `multica issue assign <id> --to <agent> --no-start`
3. `multica issue status <id> todo`

描述文件写在会话目录内，运行时 cwd 设为会话目录，避开 `--allow-external-file` 限制。描述末尾追加一行"来源：roundtable 讨论 <标题> <日期>"。

每条结果立即写回 `issues.json`。单条失败记 `failed`、停在哪一步（`step`）和 CLI 的输出，继续下一条，最后汇总。

### 8.3 `bridge sync`

```
bridge sync <会话目录> [--post] [--summarize]
```

0. 预检 `multica workspace list`（与 handoff 同一套提示，未登录即退出）；`issues.json` 里没有 `created` 的项直接报错，提示先 handoff。
1. 对每个 `created` 的 item 串行：`issue get`、`issue comment list --since`、`issue runs`、`issue run-messages --since`（子命令和参数已按 0.6.0 的 `--help` 核对，`--output json` 的形状未核实，代码兼容"数组或包一层对象"）。单条 `issue get` 失败：摘要里标注"本次拉取失败，已跳过"并给原因，该项游标不动，其余照常；中途报未登录则整个中止，`issues.json` 不动。
2. 生成摘要：按拉取前的游标判断变化，每个有变化的 issue 一段（状态旧 → 新、新评论、最近一次运行的结果 / 错误 / PR、执行日志末尾、形状警告），无变化的归到末尾一行一个，纯模板拼接；`--summarize` 时再让 9router 压缩成 200 字要点放在最前，完整进度折叠在 `<details>` 里（模型不可达则失败在写游标之前）。
3. 一次写回成功拉到的 item 的 cursor 和顶层 `lastSyncAt`；全部失败时什么都不写。
4. 总是先写 `sessions/<目录>/sync-<本地日期>-<时分秒>.md`。`--post`：按 `meta.json` 的 groupId / threadId 以当前用户身份把摘要发到原房间同一线程，作为下一场会的开场；会话不是从 qunica 拉的、或两种凭据（§6）都没有时说明原因、只落盘、正常退出；有凭据但登录失败或 qunica 不可达，以及发回失败（非 2xx），都报错并点名已保存的文件，摘要不会丢。

## 9. 风险探测（第一天完成）

| 编号 | 问题 | 探测方法 | 失败时的方案 |
|---|---|---|---|
| R1 | 9router 是否透传 `response_format` | `probes/9router-json.mjs` 发一次带 `response_format: {type: 'json_object'}` 的请求 | 走 8.1 的文本截取降级，已在设计内 |
| R2 | Node 不经 shell 能否 spawn `multica.exe` 并拿到 `--output json` | `probes/multica-spawn.mjs` 跑 `multica workspace list --output json` | 已验证可免 shell 直接 spawn multica.exe；不采用 shell: true（有引号注入风险）。失败时直接报 not_found / EINVAL，并提示把 multica.bin 配成 multica.exe 的完整路径。 |
| R3 | qunica 的 REST 能否读房间消息、发消息，如何拿 token | `probes/qunica-api.mjs`：登录 `/api/v2/auth/login` 取 token，列群组，读消息，试发一条 | 读：改用 qunica 导出或手贴 `--file`；发：只打印不发回 |

R3 的端点名在实现时以 qunica 前端源码的请求为准，探测脚本负责把实际路径记录进 `docs/qunica-api-notes.md`。

## 10. 错误处理

- 9router 未运行：启动时探测 `GET /v1/models`，失败即退出并打印启动提示。
- LLM 返回不合法 JSON：重试一次，再失败退出，不写 `extract.json`。
- multica 未登录或 CLI 缺失：`handoff` 开始前跑 `multica workspace list` 预检，失败即退出。
- 单条 issue 创建中途失败（例如建了但指派失败）：记录已得到的 issueId 和失败步骤，下次 `handoff` 对 `failed` 项从失败步骤续做。
- `sync` 中某个 issue 拉取失败：跳过并在摘要里标注原因，不影响其他 issue；拉取中途会话过期则整个中止，不写游标。
- `sync --post` 发回失败（包括用邮箱密码登录失败、qunica 不可达）：摘要已先落盘，错误点名文件，用户可手动贴到房间。
- 所有子进程调用设 60 秒超时。

## 11. 测试

`node:test`，不依赖网络和真实 CLI：

- `extract.test.ts`：夹具回复（合法 JSON、带前后缀文本的 JSON、非法 JSON）→ 解析与降级路径。
- `create.test.ts`：注入假的 `run(cmd, args)`，断言三步命令的参数和顺序，断言中途失败时的状态写入。
- `store.test.ts`：原子写入、只更新单个 item。
- `digest.test.ts`：夹具的 issue/评论/runs JSON → 摘要文本。
- `file-source.test.ts`：markdown 和 JSONL 解析。
- `handoff.test.ts` / `review.test.ts`：假 runner，PassThrough 流模拟终端交互，含 stdin 关闭时的中止。
- `sync.test.ts` / `sync-command.test.ts`：按子命令出脚本的假 runner、注入时钟、假 fetch（`--post` 的登录 / 发回 / 401 / 不可达）。
- `extract-command.test.ts`：假 fetch + 假 llm，`--qunica` 与 `--file` 两种模式的 meta.json、同名目录不覆盖、`--since` 校验。
- `qunica-source.test.ts`：翻页（升序 / 降序 / 夹小 limit / 闭区间 before）、登录、发消息、字段名警告。

集成测试（手动，需要真实环境）：对 STW 的一场真实讨论跑完 extract → handoff → sync。

## 12. 里程碑

| 天 | 交付 |
|---|---|
| 1 | 项目骨架、三个探测脚本跑通并记录结果、`file` 来源 + `extract` |
| 2 | `handoff` 含终端确认和三步创建，单元测试 |
| 3 | `sync` 拉取与摘要，`qunica` 来源（视 R3 结果） |
| 4-7 | 装 qunica、配 9router 和五个成员、跑两三场真实讨论，修桥接的实际问题 |
| 第二周 | 依据使用体验决定是否自建引擎 |

## 13. 决策记录

- **桥不认引擎**：为两周后可能的方案 A 保留退路；成本是多一个 Transcript 抽象层。
- **提取用一次 LLM 调用而不是多次**：讨论记录几千字，单次足够；多次调用增加不一致。
- **建 issue 走三步而不是一步**：multica-mcp 的 SKILL.md 记录 daemon 只认"todo 且有 assignee"的 issue，先建（backlog）、再派（`--no-start`）、最后改 todo，避免 daemon 在描述写完前抢跑。初稿是四步，`issue create` 支持 `--status` 后把 backlog 合进了第一步。
- **摘要默认模板拼接**：可预测、不花 token；LLM 压缩作为可选项。
- **qunica 只用不改**：无 LICENSE。
- **不做无人模式**：用户明确要求确认后再建；无人值守留给引擎阶段。
