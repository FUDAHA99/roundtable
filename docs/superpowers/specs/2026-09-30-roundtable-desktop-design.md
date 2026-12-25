# Roundtable 设计文档：一人公司的会议室与执行台

日期：2026-09-30（同日第三版：定位"一人公司"；后端可部署云服务器，桌面端为同一后端的本机打包）
状态：已实施（v0.1.0，2026-09-30）。与设计的偏差记录在计划文档的进度表和 `docs/probe-results.md`：Codex 的 `sandbox` 档只传 `-s workspace-write`（`--approve-for-me` 与之互斥）；执行者检测不用 `where.exe`（GBK 乱码）；登录探测单独 45 秒超时；Docker 镜像文件已写但未在真实环境构建。
前置：`2026-09-28-roundtable-bridge-design.md`（第一阶段，已完成并真机验收）

## 1. 定位与目标

### 1.1 一句话

**一个人，加一屋子 AI 岗位：开会、拍板、干活、复盘，全在一个应用里。** 目标用户是独立开发者和一人公司的经营者。

### 1.2 从第一阶段到这里

第一阶段做了命令行桥 roundtable-bridge，讨论靠 qunica、执行靠 Multica，2026-09-30 真机验收通过。验收后用户逐步明确了产品定位：

1. 要一个**自己的应用**，打开就能看到 AI 岗位在房间里讨论。
2. **讨论完直接执行，讨论和执行在同一个应用里**，不经过任何第三方任务系统。这是差异化：讨论工具和执行工具各自都有，没有一个把"议定即执行、执行即回流"做进一个界面。
3. 房间里坐的是**一家公司的岗位**，不是几个抽象视角。
4. 定位为**一人公司**的经营工具。
5. **既能作为桌面应用装在本机，也能部署到云服务器**，浏览器访问。

### 1.3 用户的取舍决定

| 取舍 | 决定 |
|---|---|
| 安装形态 | 桌面端一个安装包、不装别的；同一套东西也能部署到云服务器 |
| 讨论推进 | 主持人调度和固定轮转两种模式，房间可切换 |
| 用户参与 | 随时插话，随时暂停、要求收敛、结束 |
| 第一版范围 | 完整闭环：团队、讨论、执行、审阅、回流 |
| 执行 | 应用自己执行，靠已安装的 agent CLI，不依赖 Multica |

### 1.4 执行器怎么做

不自己写编码 agent。用三个已成熟、有无人值守模式和 JSON 事件流的 CLI（2026-09-30 本机核实版本）：

| CLI | 版本 | 无人值守入口 | 事件流 | 工作目录 | 权限 |
|---|---|---|---|---|---|
| Claude Code | 2.1.276 | `claude -p`（提示走 stdin） | `--output-format stream-json --include-partial-messages` | cwd，`--add-dir` | `--permission-mode acceptEdits\|bypassPermissions…`，`--allowedTools` |
| Codex | 0.155.1 | `codex exec -`（stdin） | `--json`，`-o <file>` 最后一条消息 | `-C <dir>` | `-s read-only\|workspace-write\|danger-full-access`，`--approve-for-me` |
| OpenCode | 1.18.32 | `opencode run` | `--format json` | `--dir` | `--auto`，`--model provider/model` |

每个 CLI 封装成一个执行者适配器，同一接口；将来加别的 agent 只是再加一个适配器。云端部署时这些 CLI 装在服务器上，用 API key 登录。

## 2. 范围

第一版（v0.1）交付：

1. **公司档案**：一页用户维护的文字（公司做什么、产品、用户、当前阶段、红线），自动进入每场会议所有岗位的上下文。
2. **岗位库与团队模板**：岗位按公司职位建模（职位、部门、职责、关注点、风格、决策权、默认执行者），预置 14 个；团队模板预置 5 个（见 6.6）。
3. **房间**：新建、列表、删除；议题、阵容、模式、预算、绑定工作区。
4. **讨论室**：岗位逐个发言流式显示；随时插话；开始、暂停、继续、要求收敛、结束。
5. **两种调度**：主持人模式与固定轮转。
6. **提取**：决议、分歧、待定、行动项（带归属岗位）。
7. **任务与执行**：行动项确认后成为任务；工程任务在工作区的隔离分支上由 CLI 执行，事件流实时显示；非工程任务进入人工待办。
8. **审阅与合并**：diff、agent 总结、合并 / 丢弃 / 追加指令继续。
9. **回流**：任务结果汇成摘要贴回房间，可"以此开下一轮"。
10. **两种部署**：Windows x64 桌面安装包（NSIS 与免安装）；Docker 镜像（服务器部署，浏览器访问，单用户密码登录）。
11. **设置与首启向导**：讨论模型端点、执行者检测、公司档案、导入团队。

沿用第一阶段代码：`llm.ts`、`extract/`、`store.ts`、`sync/digest.ts` 的渲染骨架。Multica 适配、`handoff/create.ts`、`sync/pull.ts`、qunica 来源保留在核心包供命令行用，**应用不引用**。

## 3. 非目标

- **单用户**。云端部署也只有一个账号：一人公司只有一个人。不做多人协作、权限体系。
- 不自己实现编码 agent 的工具循环。
- 不做无人值守执行与自动合并。任务开始和合并都要用户确认。
- 不内置模型服务、不打包 9router。
- 不接 Multica、不接 qunica；命令行里的这两块原样保留。
- 跨会议的决议记忆放**第二版**。第一版靠公司档案（静态）和"开下一轮"（把上一轮摘要带进去）。数据结构为第二版留位置：每轮决议已落在会话目录，第二版只需索引。
- 第一版任务串行、不做 macOS / Linux 桌面包（云端用 Docker，不需要）。
- 手机端只保证网页在手机浏览器里能看会议、能插话；不做原生 App，不保证其他页面的手机适配。

## 4. 架构

一个后端，一个网页前端，两种壳。

```
                 ┌──────────────────────── @roundtable/web（React，静态文件） ─────────────────────────┐
                 │ 公司档案 │ 团队 │ 房间列表 │ 讨论室 │ 行动项 │ 任务 │ 审阅 │ 进度 │ 设置             │
                 └───────────────────────────── HTTP（REST）+ WebSocket（事件） ──────────────────────┘
                                                        │
┌──────────────────────────── @roundtable/server（Node，ESM） ────────────────────────────────────────┐
│ api/       REST 路由（zod 校验）、WebSocket 事件推送、单用户认证                                        │
│ engine/    讨论引擎（来自 core）      executor/ 任务队列、工作区、CLI 适配器（来自 core）                │
│ review/    diff、合并、丢弃（来自 core）   store/  数据目录（来自 core）                                 │
└──────────────────────────────────────────────────────────────────────────────────────────────────────┘
        │ HTTP（openai SDK 流式）        │ spawn claude / codex / opencode        │ git
        ▼                                ▼                                        ▼
  OpenAI 兼容端点                 已登录的 agent CLI                        工作区（项目目录）

两种壳：
  apps/desktop（Electron）：主进程 import server，在 127.0.0.1 随机端口启动，本地令牌免登录，
                           BrowserWindow 加载 web。一个安装包，用户机器上不用装别的。
  deploy/docker（Docker）：同一个 server + web，装好 git 和三家 CLI，/data 与 /workspaces 挂卷，
                           密码登录，HTTPS 交给用户的反向代理。
```

### 4.1 为什么这么分

- 用户同时要"本机一个安装包"和"能部署到云服务器"。让界面只通过 HTTP/WS 和后端说话，后端在本机跑就是桌面应用，在服务器跑就是网站，代码一份。
- 桌面端不需要 IPC。Electron 只负责起后端、开窗口、系统托盘和自动升级（第二版），renderer 就是同一个网页。
- 引擎、执行器、审阅仍是纯 Node 模块，靠假 LLM、假进程、临时 git 仓库在 `node:test` 里测。

### 4.2 后端技术

- Node 22+，TypeScript，ESM。HTTP 用 Hono（轻、TS 原生、自带 zod 校验中间件），WebSocket 用 `ws`。静态文件由后端直接服务，单一来源，没有跨域问题。
- **认证**：单用户。首次启动设密码（`argon2id` 哈希存 `settings.json`）；登录后发 HttpOnly Cookie 会话，WebSocket 连接时带同一会话。桌面模式：主进程生成一次性本地令牌注入窗口，跳过密码。云端模式必须设密码，未设时所有接口返回"请先初始化"。
- **事件**：WebSocket 单向推送，增量 50ms 合并；断线重连后用 `afterSeq` 补拉。
- **进程**：执行器 `spawn` 不经 shell；Windows 杀进程树用 `taskkill /T /F`，Linux 用进程组 `kill(-pgid)`。

### 4.3 仓库结构（npm workspaces）

```
roundtable/
  packages/core/        第一阶段代码 + engine/ executor/ review/（纯 Node，无 HTTP）
  packages/server/      Hono 路由、WS、认证、静态服务；入口 `roundtable-server`
  packages/web/         React 前端，构建出静态文件
  apps/desktop/         Electron 壳
  deploy/docker/        Dockerfile、docker-compose.yml、Caddy 反代示例
  docs/  probes/
```

## 5. 数据模型与存储

本机文件，不引 SQLite。数据目录：桌面端在 Electron `userData/data`；云端在 `/data`。

```
data/
  settings.json                  模型端点、执行者、默认权限档、认证哈希
  settings.key                   API 密钥（桌面端 safeStorage 加密；云端用 DATA_KEY 环境变量派生密钥加密）
  company.md                     公司档案
  personas/<id>.json  templates/<id>.json
  rooms/<roomId>/
    room.json  messages.jsonl  turns.jsonl
    sessions/<sessionId>/        每轮收敛产物（transcript.md、extract.json）
    tasks/<taskId>.json
    tasks/<taskId>/runs/<runId>.jsonl  + .raw.log
```

工作区里应用只写 `<工作区>/.roundtable/worktrees/<taskId>/` 和分支 `roundtable/<taskId>-<slug>`，`.roundtable/` 写进 `.git/info/exclude`。云端的工作区在 `/workspaces/<name>`，由用户 `git clone` 进去或在界面里填仓库地址克隆。

核心类型（zod）：

```ts
Persona   { id, name, title, department: Department, responsibilities: string[], concerns: string[],
            style, authority: 'decide'|'advise'|'execute',
            defaultExecutor?: 'claude'|'codex'|'opencode'|'human', systemPrompt?, model?, temperature?, createdAt, updatedAt }
Department 'management'|'product'|'engineering'|'design'|'quality'|'growth'|'operations'|'finance_legal'|'external'
TeamTemplate { id, name, description, personaIds, moderatorPersonaId, deciderPersonaId, mode, budget }
Room      { id, title, topic, personaIds, moderatorPersonaId?, deciderPersonaId?, mode: 'moderator'|'round_robin',
            budget: Budget, status: RoomStatus, workspace?: { path, isGit }, createdAt, updatedAt }
Budget    { maxSteps, maxStepsPerPersona, rounds?, maxTokens?, contextChars }
RoomStatus 'idle'|'running'|'paused'|'converging'|'extracting'|'ended'
Message   { id, roomId, turnId, seq, senderType: 'user'|'persona'|'moderator'|'system', senderId?, senderName,
            content, createdAt, model?, usage?, kind?: 'digest'|'convergence' }
Turn      { id, roomId, startedAt, endedAt?, endReason?: 'converged'|'budget'|'user_stop'|'error', steps, tokens, sessionId? }
Task      { id, roomId, sessionId, sourceItemId, title, description, acceptance?, ownerPersonaId?,
            executor: 'claude'|'codex'|'opencode'|'human', model?, policy: 'sandbox'|'full',
            status: TaskStatus, branch?, worktreePath?, runs: string[], result?: TaskResult, createdAt, updatedAt }
TaskStatus 'queued'|'running'|'needs_review'|'merged'|'discarded'|'failed'|'cancelled'|'todo'|'done'   // 后两个给 human
TaskResult { summary, diffStat: { files, insertions, deletions }, changedFiles: string[], exitCode, durationMs, tokens? }
RunEvent  { seq, at, type: 'text'|'tool_use'|'tool_result'|'result'|'error'|'raw', text?, tool?, input?, output?, partial? }
```

## 6. 讨论引擎

位置 `packages/core/src/engine/`。

```ts
class RoomEngine {
  start(roomId) / pause / resume / stop
  interject(roomId, text)         // 用户插话入队，下一步前被读到
  requestConvergence(roomId)      // 主持人模式直接进收敛；轮转模式跳到最后一轮
  on('message'|'delta'|'status'|'turn_end'|'error', handler)
}
```

**每步流程**：检查暂停/停止 → 落盘并广播排队的插话 → 调度器选人或收敛 → 流式发言 → 预算检查 → 收敛陈述（`kind: 'convergence'`）→ Turn 结束 → 自动提取。

**上下文**：公司档案 + 岗位 system 提示 + 议题 + 固定规则 + 本轮已发言次数；历史按 `[名字·职位]：内容` 排列，超 `contextChars` 从最早截断并标注省略条数；"开下一轮"时上一轮执行摘要作为第一条历史。第一版不做滚动摘要。

**主持人模式**：主持人岗位每步 `chatJson` 返回 `{ action: 'speak'|'converge'|'ask_user'|'ask_decider', personaId?, instruction?, reason }`。护栏由引擎强制：同一岗位连续不超过 2 次；无效 `personaId` 重试一次后退回轮转；`ask_user` 置 `paused`，用户回复后继续；`ask_decider` 点名拍板人表态后进入收敛。主持人调用计入 `maxSteps`。

**固定轮转**：按阵容顺序每人一步为一轮，跑 `rounds` 轮（默认 2）；要求收敛即剩余轮数置 0；最后由拍板人（没有则主持人）写收敛陈述。

**失败**：单步失败重试一次，再失败跳过并灰显，连续 3 步失败结束本轮；`stop` 用 `AbortController` 取消；服务重启时 `running` 房间置 `paused`。

### 6.6 岗位、团队模板与决策权

房间里坐的是一家公司的相关岗位。三层结构：

**岗位（Persona）**。称呼、职位、部门、职责、开会时盯着的事、发言风格、决策权。系统提示词默认由这些字段加公司档案生成（`engine/prompt.ts`），可整体覆盖。预置 14 个：

| 部门 | 岗位 | 决策权 | 盯着什么 | 默认执行者 |
|---|---|---|---|---|
| 管理 | CEO / 创始人 | 拍板 | 商业价值、优先级、取舍 | 人工 |
| 管理 | 项目经理 | 建议 | 范围、进度、依赖、谁在什么时候交什么；**默认主持人** | 人工 |
| 产品 | 产品经理 | 建议 | 用户价值、需求边界、验收标准 | claude |
| 设计 | 产品设计师 | 建议 | 交互流程、界面一致性、可用性 | claude |
| 技术 | 技术负责人 / 架构师 | 建议 | 方案可行性、技术风险、边界、技术债 | codex |
| 技术 | 后端工程师 | 执行 | 数据、接口、性能、幂等、错误处理 | codex |
| 技术 | 前端工程师 | 执行 | 页面、状态、兼容、体验细节 | claude |
| 技术 | 运维 / DevOps | 执行 | 部署、配置、监控、回滚 | codex |
| 质量 | 测试工程师 | 执行 | 验收标准可测性、边界用例、回归 | claude |
| 增长 | 市场 / 增长 | 建议 | 获客、定价、竞品、传播口径 | 人工 |
| 运营 | 运营 / 客服 | 建议 | 用户反馈、投诉、流程落地 | 人工 |
| 财务法务 | 财务 / 合规 | 建议 | 成本、合规、合同、数据与支付风险 | 人工 |
| 外部 | 用户代表 | 建议 | 只从使用者角度说话，不懂实现 | 人工 |
| 外部 | 风险官（唱反调） | 建议 | 专找方案漏洞、最坏情况、被忽略的前提 | 人工 |

**团队模板（TeamTemplate）**。一组岗位加主持人、拍板人、默认模式与预算。预置 5 个：

| 模板 | 阵容 | 主持 | 拍板 | 适合 |
|---|---|---|---|---|
| 产品研发小队 | 项目经理、产品经理、架构师、后端、前端、测试 | 项目经理 | 产品经理 | 一个功能从需求到任务拆分 |
| 技术评审 | 架构师、后端、前端、运维、测试、风险官 | 架构师 | 架构师 | 方案设计、重构、事故复盘 |
| 初创公司全员会 | CEO、项目经理、产品经理、技术负责人、市场、财务合规、风险官 | 项目经理 | CEO | 做不做、先做什么、要花多少 |
| 上线前检查 | 项目经理、测试、运维、财务合规、运营客服、风险官 | 项目经理 | 项目经理 | 发布前过一遍 |
| 用户问题复盘 | 产品经理、运营客服、用户代表、后端、测试 | 产品经理 | 产品经理 | 一个投诉或 bug 从现象到根因到修法 |

建房间先选模板（或空白），阵容、主持、拍板都能改；改好的房间可存成自己的模板。

**决策权怎么起作用**：`decide` 写收敛陈述，主持人在分歧充分暴露但没有共识时点名他表态；`advise` 正常发言；`execute` 优先接行动项，任务默认执行者取他的 `defaultExecutor`。一个房间最多一个拍板人，没有时主持人收敛。

**行动项归属**：提取 schema 加 `owner_role`，提示词附上阵容表。归到非工程岗位的行动项默认执行者是"人工"：进入待办（`todo`），勾掉即 `done`，不起进程；也可手动改成某个 CLI 去做。

**主持人是一个岗位，不是特殊角色**：默认项目经理；任何岗位可设为主持人，调度提示词叠加在岗位提示词之上。

## 7. 执行器

位置 `packages/core/src/executor/`。

### 7.1 从行动项到任务

提取完成后，行动项面板每条：勾选框、标题、描述（默认提取描述加验收标准）、归属岗位（可改）、执行者（默认取岗位的 `defaultExecutor`，可改）、权限档、模型。"加入执行队列"后成为 `Task`；执行者为人工的直接进待办。面板顶部明确：**"任务会在工作区的独立分支上执行，改动合并前不会碰到主分支。"** 房间没绑定工作区时按钮不可用。

### 7.2 工作区与隔离

- 房间绑定一个文件夹（桌面端选本机目录；云端选 `/workspaces` 下的目录或填仓库地址克隆）。
- **git 仓库**：任务开始前 `git worktree add <工作区>/.roundtable/worktrees/<taskId> -b roundtable/<taskId>-<slug> HEAD`，agent 的 cwd 是这个 worktree。合并或丢弃后 `git worktree remove`；丢弃前打 `roundtable/discarded/<taskId>` 标签保留 30 天。
- **不是 git 仓库**：提示一键 `git init`；拒绝则原地执行，任务卡片带红色"无隔离"标记，权限档强制 `sandbox`。第一阶段 F:\STW 被直接改写又无法回退，这个设计就是为了不重演。
- 工作区有未提交改动时，worktree 从 HEAD 建，界面提示。

### 7.3 权限档

| 档 | 含义 | Claude Code | Codex | OpenCode |
|---|---|---|---|---|
| `sandbox`（默认） | 只改工作区内文件，可跑常规构建/测试 | `--permission-mode acceptEdits --allowedTools Read Edit Write Glob Grep "Bash(npm *)" "Bash(pnpm *)" "Bash(node *)" "Bash(git status*)" "Bash(git diff*)"` | `-s workspace-write --approve-for-me` | `--auto` |
| `full` | 不拦任何操作 | `--permission-mode bypassPermissions` | `-s danger-full-access` | `--auto` |

`full` 手动选并写明风险；原地执行时不可选；**云端部署默认禁用 `full`**（agent 跑在服务器上，容器之外没有别的隔离），可在设置里打开。allowedTools 清单按真机行为调整。

### 7.4 适配器接口

```ts
interface ExecutorAdapter {
  id: 'claude' | 'codex' | 'opencode'
  detect(): Promise<{ found, path?, version?, loggedIn? }>
  buildCommand(task, ctx: { cwd, promptFile, policy, model? }): { bin, args, stdin?: string }
  parseLine(line: string): RunEvent[]
  resumeCommand?(task, runId, instruction): {...}     // claude --resume / codex exec resume / opencode -s
}
```

提示词走 stdin：任务标题、描述、验收标准、本轮决议与待定、公司档案摘要、固定约束（"只改与任务相关的文件；完成后三到五句总结改了什么、怎么验证；不要 commit"）。由应用在审阅通过后统一 commit。

`detect()`：找可执行文件、拿版本、用最小调用探测登录状态，失败信息原样显示。云端：登录靠环境变量（`ANTHROPIC_API_KEY`、`OPENAI_API_KEY`、OpenCode 的 provider 配置），向导页说明。

### 7.5 队列与运行

每房间一个串行队列。`spawn` 不经 shell，cwd 为 worktree，stdout 逐行 `parseLine` 落盘并推送，stderr 落 `raw.log`。30 分钟无事件视为卡死杀进程树置 `failed`；用户可取消。退出后取 `summary`、`git add -A && git diff --cached --stat` 得改动统计，置 `needs_review`；非 0 且无改动置 `failed`。

### 7.6 审阅与合并

文件列表 + unified diff、agent 总结、事件流与原始日志入口。**合并**：worktree 内 commit，主目录 `git merge --no-ff`，冲突时停住提示，成功后清理 worktree 与分支，置 `merged`。**丢弃**：打保留标签、移除、置 `discarded`。**继续**：追加指令续跑，新 `runId`。主目录有未提交改动时合并禁用。

### 7.7 回流

进度页列本房间所有任务。"生成摘要"把自上次以来状态有变化的任务汇成中文 Markdown（每任务一段：状态箭头、总结、改动统计、失败原因；无变化折叠），作为 `kind: 'digest'` 系统消息贴回房间；下有"以此开下一轮"。手动，不自动。

## 8. API 清单

REST（JSON，zod 校验，错误 `{ code, message }`），前缀 `/api`：

| 方法与路径 | 说明 |
|---|---|
| `POST /auth/setup` `POST /auth/login` `POST /auth/logout` `GET /auth/me` | 单用户认证；桌面模式用本地令牌 |
| `GET/PUT /settings`、`POST /llm/discover-models`、`GET /executors` | 设置、模型发现、执行者检测 |
| `GET/PUT /company` | 公司档案 |
| `GET/POST/PUT/DELETE /personas`、`/templates` | 岗位与团队模板 |
| `GET/POST/PUT/DELETE /rooms`，`POST /rooms/:id/workspace`，`GET /rooms/:id/messages?afterSeq=` | 房间 |
| `POST /rooms/:id/engine/{start,pause,resume,stop,converge,interject}` | 讨论控制 |
| `POST /rooms/:id/extract` | 手动重提取 |
| `GET/POST /rooms/:id/tasks`，`POST /tasks/:id/{cancel,retry,done}`，`GET /tasks/:id/runs/:runId/events?afterSeq=` | 任务 |
| `GET /tasks/:id/diff`，`POST /tasks/:id/{merge,discard,continue}` | 审阅 |
| `POST /rooms/:id/digest` | 生成摘要 |
| `POST /workspaces/git-init`，`POST /workspaces/clone`（云端） | 工作区 |

WebSocket `/ws`：`engine:delta`、`engine:message`、`engine:status`、`engine:turn_end`、`engine:error`、`task:event`、`task:status`。客户端可按 `roomId` 订阅。

## 9. 配置、首启向导与部署

`settings.json`：

```json
{
  "auth": { "passwordHash": "…", "mode": "desktop|server" },
  "llm": { "baseUrl": "http://localhost:20128/v1", "defaultModel": "ocg/glm-5.3", "models": ["…"] },
  "executors": { "default": "claude", "claude": { "enabled": true, "path": "auto" }, "codex": {…}, "opencode": {…} },
  "execution": { "defaultPolicy": "sandbox", "allowFull": true, "timeoutMinutes": 30, "keepDiscardedDays": 30 },
  "ui": { "theme": "system", "locale": "zh-CN" }
}
```

首启向导：① 设密码（云端必填，桌面可跳过）→ ② 讨论模型端点与模型发现 → ③ 执行者检测与登录指引 → ④ 公司档案 → ⑤ 导入团队。

**桌面端**：`electron-vite` 构建，`electron-builder` 出 Windows x64 `nsis`（`oneClick: false`）与 `portable`，`appId: com.fudaha.roundtable`。主进程启动 server 于 `127.0.0.1:<随机端口>`，窗口加载它；不打包任何 CLI 与模型服务。

**云端**：`deploy/docker/Dockerfile`（`node:22-slim` + git + 三家 CLI 的 npm 包）与 `docker-compose.yml`（端口 `8787`，卷 `/data`、`/workspaces`，环境变量 `DATA_KEY`、各家 API key）。HTTPS 由用户的反向代理负责，仓库附 Caddy 两行示例。文档里写明：**agent 会在这台服务器上执行命令，请用专用的 VPS 或容器，不要和别的服务混跑。**

## 10. 界面

单页应用，桌面与浏览器同一份，宽屏三栏、窄屏（手机）折叠成单栏只保留讨论室与插话。

- **左栏**：房间列表（状态圆点），底部公司档案、团队、设置。
- **中栏 讨论室**：工具条（议题、模式与预算、控制按钮、主持人决策计数、工作区与 git 状态）；消息流（名字·职位、流式光标、系统消息与摘要独立样式、失败步灰显）；输入框。
- **右栏 抽屉**：行动项 / 任务（含人工待办）/ 进度 三个标签。
- **审阅视图**：覆盖中栏的全屏面板。

React 19、Vite、TypeScript、CSS Modules、zustand；diff 着色自写。全中文。

## 11. 风险与探测（开工前做，写进 `docs/probe-results.md`）

| # | 风险 | 探测 | 兜底 |
|---|---|---|---|
| D1 | 非 ASCII 用户目录下 electron-builder / NSIS 构建与安装 | 空壳应用打包并安装启动 | 缓存目录指到 ASCII 路径 |
| D2 | 三家 CLI 被 Node 直接 spawn（不经 shell）：能否找到、stdin UTF-8 中文是否正确、事件流每行是否完整 JSON；Windows 与 Linux 容器各测一遍 | 每家跑"回复 ok"和"在 cwd 新建 hello.txt 写入 你好" | `.cmd` 垫片解析成真实入口；提示词文件带/不带 BOM 各试 |
| D3 | `sandbox` 档在无人值守下能否改文件、跑 `npm test`；被拦时事件流的样子 | 临时 git 仓库里各跑一次带测试的小任务 | 调整 allowedTools；OpenCode 无法限制则默认禁用 |
| D4 | Codex `workspace-write` 在 Windows 的沙箱依赖（第一阶段见到 `windows.sandbox="unelevated"`） | `codex exec -s workspace-write` 写文件 | 传同样配置或退回 `--approve-for-me` |
| D5 | 中文路径工作区、主目录脏时的 git worktree 行为 | `F:\测试仓库` 建 worktree、改、合、移除 | 绝对路径数组参数 |
| D6 | 9router `stream: true` 是否正常 | 发流式请求看 SSE 分块 | 退回非流式 |
| D7 | 长任务：事件流累积上万行、取消时进程树是否杀干净（Windows 与 Linux） | 10 分钟任务中途取消 | 内存只留最近 2000 条；`taskkill /T /F` 与进程组 kill |
| D8 | 云端：Docker 镜像里三家 CLI 用 API key 无人值守登录是否可行、镜像体积 | 构建镜像，容器内各跑一次"回复 ok" | 某家不支持 key 登录则云端默认禁用它 |
| D9 | Electron 主进程内嵌 server：端口冲突、窗口在 server 就绪前加载、退出时子进程清理 | 空壳应用起停 50 次 | 就绪后再开窗；退出钩子杀所有任务进程 |

## 12. 测试

- `packages/core`：既有 238 个测试不动；引擎用假 LLM；执行器用假进程（Node 脚本按剧本吐各家格式的 JSON 行、改文件、指定 exit code），fixture 用 D2/D3 录下的真实输出；审阅在临时 git 仓库跑真 git。
- `packages/server`：用 Hono 的 `app.request` 测路由与认证（假引擎、假执行器）；WS 用真连接测订阅与补拉。
- `packages/web`：手动冒烟。
- 冒烟清单（真机）：桌面安装包与 Docker 各走一遍——向导、公司档案、导入团队、建房间绑定测试仓库、跑一轮轮转、跑一轮主持人、插话、叫停、提取、入队两个任务分别用 Claude 与 Codex 加一条人工待办、实时事件、审阅、一合一弃、摘要、开下一轮；手机浏览器看会议并插话一次。

## 13. 里程碑

1. **M1 骨架**：单仓改造、server 空壳（认证、设置、模型发现、执行者检测、静态服务）、web 空壳、Electron 壳内嵌 server、Dockerfile、D1–D9 探测、能出安装包和镜像。
2. **M2 公司与团队，轮转讨论**：公司档案、岗位库、团队模板、提示词生成、房间与工作区、轮转引擎、讨论室流式、控制按钮。
3. **M3 主持人与插话**：主持人调度器、护栏、插话、要求收敛、`ask_user` / `ask_decider`。
4. **M4 提取与任务**：会话目录、行动项面板、任务模型、队列、worktree、三个适配器、事件流、超时与取消、人工待办。
5. **M5 审阅与回流**：diff 视图、合并 / 丢弃 / 继续、摘要、开下一轮。
6. **M6 收尾**：首启向导、预置数据、错误文案、手机窄屏、冒烟清单、README 与部署文档、安装包与镜像发布。

评审通过后另写任务拆分计划。

## 14. 待用户确认的点

1. 产品名"圆桌 / Roundtable"、`appId` `com.fudaha.roundtable`、定位"一人公司"的表述。
2. 14 个岗位和 5 个团队模板（6.6 两张表）：增删？默认执行者分配是否合理？
3. 执行者只接 Claude Code、Codex、OpenCode 三家。
4. 默认权限档 `sandbox`；`full` 手动选；云端默认禁用 `full`。
5. agent 不自己 commit，改动由应用在审阅后合并。
6. 跨会议记忆放第二版，第一版靠公司档案 + 开下一轮。
7. 任务串行。
8. 云端单用户、密码登录、HTTPS 交给反向代理；手机端只保证看会议和插话。
9. 后端框架选 Hono + ws；前端 React + Vite + zustand。
