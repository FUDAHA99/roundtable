# Roundtable 应用 实施计划

日期：2026-09-30
依据：`docs/superpowers/specs/2026-09-30-roundtable-desktop-design.md`（第三版，用户已通过）
分支：`app-v1`，从 `main`（`3e1cf4d`）切出；每个里程碑结束时快进合入 `main`。

## 0. 执行方式

两个执行者：**Claude**（本会话）和 **Codex**（本机 `codex exec`，用户要求分担工作量）。分工原则：

- 接口边界、状态机、进程管理、认证、跨包接线、所有评审与合并：Claude。
- 输入输出清楚、能靠夹具和临时仓库测试的独立模块：Codex。每个 Codex 任务在下表里标出。

**给 Codex 派活的固定流程**（也是产品自身执行器的雏形，边做边验证设计）：

1. Claude 写任务说明文件 `docs/superpowers/briefs/<任务号>.md`：目标、要建/改的文件、精确的 TS 接口签名、必须有的测试、约束（不 commit、不改说明之外的文件、跑 `npm run typecheck && npm test` 全绿）。
2. 在仓库里开 worktree：`git worktree add .claude/worktrees/codex-<任务号> -b codex/<任务号> app-v1`（`.claude/worktrees/` 已在 `.gitignore`）。
3. `codex exec - -C <worktree> -s workspace-write --json -o <worktree>/.codex-last.md < brief`，事件流落到 `.claude/codex-logs/<任务号>.jsonl`。
4. Claude 评审 diff、跑 typecheck 与测试；小问题直接改，大问题写追加说明用 `codex exec resume --last` 续跑。
5. 通过后 `git -C <worktree> add -A && git commit`，回主工作目录 `git merge --no-ff codex/<任务号>`，删 worktree 与分支。

本机探测（2026-09-30）：`codex exec - -s workspace-write --json -o last.txt < prompt.txt` 在临时 git 仓库里 23 秒完成"新建 hello.txt 写入中文"，stdin 中文正确，事件类型 `thread.started / turn.started / item.started / item.completed / turn.completed`，`-o` 文件即最后一条消息。不需要额外的 Windows 沙箱配置。

每个任务的验收都包含：`npm run typecheck` 无输出、`npm test` 全绿、提交信息带 `Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>`（Codex 完成的任务再加一行 `Co-Authored-By: Codex <noreply@openai.com>`）。

## M1 骨架

### T1 单仓改造（Claude）
- 根 `package.json` 改为 workspaces 根：`workspaces: ["packages/*", "apps/*"]`，脚本 `typecheck` / `test` / `dev` / `dist` 逐包委托。
- `git mv src packages/core/src`、`git mv test packages/core/test`；`packages/core/package.json`（`name: @roundtable/core`，`exports` 按子路径导出 `./llm`、`./extract`、`./store`、`./engine`、`./executor`、`./review`、`./types`）；`tsconfig` 拆成根 `tsconfig.base.json` + 各包继承。
- `probes/` 与 `docs/` 不动；`bridge` 脚本改为 `npm -w @roundtable/core run bridge`。
- 验收：238 个测试在新位置全绿；`npm run bridge -- --help` 仍能打印用法。

### T2 server 空壳（Claude）
- `packages/server`：Hono 应用工厂 `createApp(deps)`，`GET /api/health`，静态文件服务（`web/dist`，找不到时返回一页"前端尚未构建"），错误统一 `{ code, message }`，zod 校验中间件封装 `validate(schema)`。
- `ws` 服务：`/ws`，连接时校验会话，消息 `{ type: 'subscribe', roomId }`；`Broadcaster.emit(roomId, event)`；增量按 50ms 合并。
- 入口 `bin/roundtable-server.ts`：参数 `--port --data-dir --mode desktop|server`。
- 测试：`app.request` 测 health 与错误格式；真 WS 连接测订阅与广播。

### T3 单用户认证（Claude）
- `POST /api/auth/setup`（仅在未设密码时可用）、`login`、`logout`、`GET /api/auth/me`。`argon2id`（`@node-rs/argon2` 或纯 JS 的 `hash-wasm`，选无原生依赖的）。会话：随机 token 存内存 + HttpOnly Cookie，重启失效。
- 桌面模式：启动时生成一次性 `localToken`，`/api/auth/local?token=` 换会话。
- 服务器模式未设密码时除 setup/health 外全部 `423 { code: 'setup_required' }`。
- 测试：setup 只能一次、错密码 403、未登录 401、desktop token 只能用一次。

### T4 设置、模型发现、执行者检测（Claude 接口 + Codex 检测实现）
- `GET/PUT /api/settings`；密钥单独存 `settings.key`，桌面用 `safeStorage`（server 侧通过注入的 `secretStore` 接口实现，Electron 壳注入 safeStorage，Docker 注入用 `DATA_KEY` 派生 AES-GCM）。
- `POST /api/llm/discover-models`：复用 `core/llm.ts` 的 ping 加 `GET /models`，5 秒超时。
- **Codex：`packages/core/src/executor/detect.ts`**：`detectExecutors(): Promise<ExecutorInfo[]>`，找 `claude` / `codex` / `opencode`（`where`/`which`，解析 `.cmd` 垫片到真实入口，沿用第一阶段 EINVAL 经验），`--version`，最小调用探测登录（5 秒超时，失败原文保留）。测试用假 `spawn`。
- 验收：设置页能存取；本机三家都被检出且版本正确。

### T5 web 空壳（Codex）
- `packages/web`：Vite + React 19 + TS，`api/client.ts`（fetch 封装、错误 toast）、`api/ws.ts`（自动重连、`afterSeq` 补拉钩子）、zustand store 骨架、路由（登录/设置/首页）、三栏布局壳、CSS Modules 变量（浅色深色）。
- 登录页与 setup 页对接 T3；设置页对接 T4（端点、密钥、发现模型、执行者状态表）。
- 验收：`npm -w @roundtable/web run build` 产出静态文件；server 能托管；浏览器完成 setup → login → 设置保存 → 模型发现。

### T6 Electron 壳（Claude）
- `apps/desktop`：electron-vite，`"type": "module"`；主进程 import `@roundtable/server` 的 `startServer({ port: 0, mode: 'desktop', dataDir: app.getPath('userData')/data, secretStore: safeStorage })`，就绪后 `BrowserWindow.loadURL(http://127.0.0.1:<port>/?token=<localToken>)`；退出钩子调用 `server.shutdown()`（杀所有任务进程）。
- electron-builder：`nsis`（`oneClick: false`）+ `portable`，`appId com.fudaha.roundtable`，缓存目录指到 `F:\.electron-cache`（D1）。
- 验收：`npm run dist` 出两个包，装到默认目录启动进入 setup 页。

### T7 Docker 镜像（Codex）
- `deploy/docker/Dockerfile`：`node:22-slim` + git + `@anthropic-ai/claude-code` `@openai/codex` `opencode-ai` 全局安装；多阶段构建 server 与 web；`ENTRYPOINT roundtable-server --mode server --port 8787 --data-dir /data`。
- `docker-compose.yml`（卷 `/data` `/workspaces`，环境变量 `DATA_KEY` `ANTHROPIC_API_KEY` `OPENAI_API_KEY`）、`Caddyfile.example`、`deploy/README.md`（含"专用 VPS，agent 会执行命令"的警告）。
- 验收：本机 Docker Desktop 构建成功，`docker compose up` 后浏览器能 setup 登录；容器内 `codex exec "回复 ok"` 用 API key 成功（D8）。

### T8 探测记录（Claude）
- 执行 D1–D9 中尚未覆盖的：D2 Claude/OpenCode 的 stdin 中文与事件流（Windows）、D3 三家 `sandbox` 档跑带测试的小任务、D5 中文路径 worktree、D6 9router `stream: true`、D7 长任务取消、D9 Electron 起停 50 次。
- 结果写进 `docs/probe-results.md` 新章节"第二阶段探测"，真实事件流样本存 `packages/core/test/fixtures/executors/`。

M1 结束：合入 `main`，标签 `app-m1`。

## M2 公司与团队，轮转讨论

### T9 数据层：公司档案、岗位、模板、房间（Claude）
- `packages/core/src/engine/types.ts`：设计文档第 5 节全部 zod schema。
- `packages/core/src/store/`：`DataDir` 类封装目录布局；`company.md` 读写；`personas` / `templates` / `rooms` 的 CRUD（原子写，沿用 `store.ts`）；`messages.jsonl` 追加与按 `afterSeq` 读取；`turns.jsonl`。
- 测试：临时目录 CRUD、并发追加 100 条 seq 连续、损坏行跳过并告警。

### T10 预置岗位与模板、提示词生成（Codex）
- `engine/presets.ts`：设计文档 6.6 两张表的 14 个岗位与 5 个模板，每个岗位的 `responsibilities` 3–5 条、`concerns` 3–5 条、`style` 一句。
- `engine/prompt.ts`：`buildPersonaSystemPrompt({ persona, company, room, spokenCount })`、`buildModeratorPrompt(...)`、`buildConvergencePrompt(...)`；固定规则段（中文、直接说观点、不重复别人、字数上限）。
- 测试：快照测试每个岗位的提示词包含职位、职责、公司档案；主持人提示词包含阵容表与 JSON 输出说明。

### T11 讨论引擎：状态机与固定轮转（Claude）
- `engine/room-engine.ts`：`RoomEngine` 类；状态机、步循环、插话队列、预算、`AbortController`、事件发射；`schedulers/round-robin.ts`。
- 上下文组装 `engine/context.ts`：公司档案 + 岗位提示 + 历史（`[名字·职位]：内容`）+ 截断标注。
- 流式：`llm.ts` 加 `chatStream(system, messages, { signal, onDelta })`，显式 `stream: true`（D6 结果决定是否可用，不可用则整段到达后一次性 `onDelta`）。
- 测试（假 LLM 按剧本）：轮转顺序、`rounds` 用尽收敛、插话在下一步前进入历史、暂停后不再发请求、`stop` 取消 in-flight、连续 3 次失败结束、重启后 `running → paused`。

### T12 房间与讨论接口（Claude）
- REST：`/api/company`、`/api/personas`、`/api/templates`、`/api/rooms`（含 `POST /rooms/:id/workspace` 检测 git）、`GET /rooms/:id/messages`、`POST /rooms/:id/engine/*`。
- WS 事件：`engine:delta / message / status / turn_end / error`。
- 测试：路由级；引擎事件到 WS 的桥接。

### T13 web：公司档案、团队、房间、讨论室（Codex，分两批）
- 批 A：公司档案页；岗位库（列表、编辑表单、按部门分组）；团队模板页；新建房间对话框（选模板、调阵容、选主持与拍板、模式、预算、绑定工作区）。
- 批 B：讨论室：工具条（控制按钮按状态启用）、消息流（虚拟滚动、流式光标、岗位色块、系统与失败样式）、输入框、WS 增量合并到 store。
- 验收：真机跑一轮轮转讨论，全程界面无刷新可见。

M2 结束：合入 `main`，标签 `app-m2`。

## M3 主持人与插话

### T14 主持人调度器（Claude）
- `schedulers/moderator.ts`：每步 `chatJson` 决策 schema（`speak / converge / ask_user / ask_decider`）；护栏：连续不超 2 次、无效人选重试一次后退回轮转、拍板人表态后进收敛；主持人调用计入 `maxSteps`。
- `ask_user` → `paused` + 问题消息；用户回复自动 `resume`。
- 测试：剧本覆盖每个 action 与每条护栏。

### T15 要求收敛与拍板（Claude）
- `requestConvergence`：两种模式的行为；收敛陈述由拍板人写（模板在 T10 的 `buildConvergencePrompt`）。
- 测试：轮转模式剩余轮数置 0；主持人模式下一步即收敛。

### T16 web：主持人与插话体验（Codex）
- 主持人决策计数与"为什么选他"可展开；`ask_user` 的问题卡片与回复框；要求收敛按钮；`paused` 状态提示。
- 验收：真机跑一轮主持人模式，含一次 `ask_user`。

M3 结束：合入 `main`，标签 `app-m3`。

## M4 提取与任务

### T17 提取接入（Claude）
- Turn 结束自动：本轮消息渲染 transcript（`## 名字·职位`）→ 会话目录 → `extract`（schema 加 `owner_role`，提示词附阵容表）→ `session:extracted` 事件；失败可 `POST /rooms/:id/extract` 重试。
- 测试：假 LLM 返回带 `owner_role` 的结果；归属映射到 `ownerPersonaId`；无匹配岗位时归主持人。

### T18 任务模型与队列（Claude）
- `executor/types.ts`、`executor/queue.ts`：每房间串行；`enqueue` / `cancel` / `retry`；`human` 任务直接 `todo`，`done` 接口。
- `executor/process.ts`：`spawn` 不经 shell，逐行读、`parseLine`、落盘 `runs/<runId>.jsonl` 与 `.raw.log`、30 分钟无事件超时、杀进程树（Windows `taskkill /T /F`，Linux 进程组）。
- 测试：假进程脚本（T19 产出）跑串行、超时、取消、非 0 退出。

### T19 假进程与三家适配器（Codex，分两批）
- 批 A：`test/helpers/fake-agent.mjs`：按剧本文件吐指定格式的 JSON 行、改文件、sleep、指定 exit code；`executor/adapters/codex.ts`（`buildCommand` 按 7.3 权限档拼参数，`parseLine` 解析 `item.*` 事件为统一 `RunEvent`，`-o` 文件取 summary，`resumeCommand` 用 `codex exec resume`），夹具用 T8 录下的真实事件。
- 批 B：`adapters/claude.ts`（`stream-json`，`result` 事件取 summary，`--resume`）、`adapters/opencode.ts`（`--format json`，最后一条 text 取 summary，`-s <session>`）。
- 测试：每家 `parseLine` 对真实夹具逐行解析，不出现 `raw` 以外的丢失；`buildCommand` 两档参数快照。

### T20 工作区与 worktree（Codex）
- `review/git.ts`：`isGitRepo`、`gitInit`、`hasUncommittedChanges`、`worktreeAdd(taskId, slug)`、`worktreeRemove`、`diffStat`、`changedFiles`、`writeExclude('.roundtable/')`。全部 `spawn('git', [...])` 数组参数，绝对路径。
- 测试：临时仓库（含中文路径 `测试仓库`）建/查/移除；主目录脏时 worktree 仍从 HEAD 建。

### T21 任务接口与提示词（Claude）
- REST：`/api/rooms/:id/tasks`、`/api/tasks/:id/{cancel,retry,done}`、`/api/tasks/:id/runs/:runId/events`；WS `task:event / task:status`。
- `executor/brief.ts`：任务提示词（标题、描述、验收、决议与待定、公司档案摘要、固定约束"不要 commit"）。
- 接线：`needs_review` 判定、`failed` 判定、任务 JSON 落盘。

### T22 web：行动项与任务（Codex）
- 行动项面板（勾选、编辑、归属岗位、执行者、权限档、模型、"加入执行队列"、无工作区禁用与提示）；任务标签（卡片、状态、实时事件流抽屉、取消/重试）；人工待办（勾选完成）。
- 验收：真机入队两个任务分别用 Codex 与 Claude Code，事件流实时显示，一条人工待办可勾掉。

M4 结束：合入 `main`，标签 `app-m4`。

## M5 审阅与回流

### T23 合并、丢弃、继续（Claude 接口 + Codex 实现）
- **Codex：`review/merge.ts`**：`mergeTask`（worktree 内 commit 带任务信息 → 主目录 `merge --no-ff` → 冲突检测返回 `{ conflict: true, files }` 并不改状态 → 成功后清理）、`discardTask`（保留标签 → 移除 → 删分支）、主目录脏时拒绝。测试用临时仓库覆盖冲突与脏目录。
- Claude：`POST /api/tasks/:id/{merge,discard,continue}`，`continue` 走适配器 `resumeCommand` 新建 run。

### T24 diff 生成与审阅接口（Codex）
- `review/diff.ts`：`GET /api/tasks/:id/diff` 返回按文件的 unified diff 与统计；二进制文件标注；超 2000 行的文件折叠标记。
- 测试：临时仓库新增/修改/删除/重命名/二进制各一。

### T25 任务摘要与开下一轮（Claude）
- `sync/task-digest.ts`：从任务状态变化渲染中文 Markdown（沿用 `digest.ts` 风格与截断规则）；`POST /rooms/:id/digest` 落盘 `kind: 'digest'` 消息；引擎 `start` 时把最近一条 digest 作为首条历史。
- 测试：有变化/无变化/失败任务三种渲染；开下一轮的上下文包含摘要。

### T26 web：审阅视图与进度（Codex）
- 审阅全屏面板：文件列表 + 着色 unified diff（自写按行前缀着色）+ 总结 + 三个动作 + 冲突提示；进度标签：任务汇总、"生成摘要"、历史摘要、"以此开下一轮"。
- 验收：真机一合一弃一续，摘要贴回房间并开下一轮。

M5 结束：合入 `main`，标签 `app-m5`。

## M6 收尾

### T27 首启向导（Codex）
- 五步向导（密码 → 模型 → 执行者 → 公司档案 → 导入团队），每步可跳过（服务器模式密码除外），完成态写入 settings。

### T28 手机窄屏（Codex）
- 讨论室在 ≤ 768px 折叠为单栏：房间切换抽屉、消息流、输入框；其他页面显示"请在电脑上操作"。

### T29 错误文案与空状态（Codex）
- 所有接口错误码到中文提示的映射表；每个列表的空状态；执行者未登录、工作区未绑定、模型端点不可达的引导文案。

### T30 冒烟与文档（Claude）
- 按设计文档第 12 节的冒烟清单在桌面安装包与 Docker 各走一遍，结果写 `docs/probe-results.md`。
- `README.md` 重写为应用的说明（安装、部署、概念、常见问题）；`deploy/README.md` 完善。

### T31 发布（Claude）
- 版本 `0.1.0`；`git tag v0.1.0`；GitHub Release 附 NSIS、portable、镜像构建说明；设计与计划文档状态改为"已实施"，偏差记录在文档末尾。

## 依赖与并行

- T1 先行，其余 M1 任务可并行：T2/T3 与 T5、T7 并行；T6 依赖 T2。
- M2：T9 → T10 与 T11 并行 → T12 → T13。
- M3：T14、T15 并行 → T16。
- M4：T18、T19、T20 并行（T19 批 A 先出假进程供 T18 测试）→ T17、T21 → T22。
- M5：T23、T24 并行 → T25 → T26。
- M6：T27–T29 并行 → T30 → T31。

Codex 任务合计 14 个（T4 部分、T5、T7、T10、T13、T16、T19、T20、T22、T23 部分、T24、T26、T27、T28、T29），估计占总工作量四成。

## 进度（2026-09-30 晚，分支 app-v1）

| 任务 | 状态 | 说明 |
|---|---|---|
| T1 单仓改造 | 完成 | `packages/core`；238 个既有测试原样通过 |
| T2/T3 server 空壳与认证 | 完成 | Hono + ws；scrypt 密码；桌面一次性令牌 |
| T4 执行者检测 | 完成（Codex + 修正） | 弃用 where.exe（GBK 乱码导致 ENOENT），改进程内 PATH/PATHEXT 查找 |
| T5 web 空壳 | 完成（Codex，重跑一次） | 第一次产出因合并命令链失误丢失，已记入决策记忆 |
| T6 Electron 壳 | 构建与启动通过 | 内嵌后端、safeStorage、nsis/portable 配置；D1 打包与 D9 起停 50 次未做 |
| T7 Docker | 未开始 | 本机 Docker 守护进程未运行，无法验证 |
| T8 探测 | D2/D5/D6 完成 | D3/D7 等适配器就位后补 |
| T9 数据层 | 完成 | DataDir + 类型 |
| T10 预置岗位与提示词 | 完成（Codex） | 14 岗位、5 模板；加了"不要写自己名字前缀"规则 |
| T11 讨论引擎（轮转） | 完成 | 真机冒烟通过 |
| T12 房间与讨论接口 | 完成 | 引擎事件 → WS |
| T13 web 房间与讨论室 | 完成（Codex） | 待真机浏览器验收 |
| T14 主持人调度 | 完成 | 真机冒烟通过 |
| T15 要求收敛与拍板 | 完成 | 并入 T11/T14 |
| T17 提取接入 | 完成 | 真机冒烟：4 条行动项全部归对岗位 |
| T18 任务模型与队列 | 完成 | TaskStore、进程运行器、串行队列、续跑、重启恢复 |
| T19A 假进程 + Codex 适配器 | 完成（Codex） | 真机发现 `-s` 与 `--approve-for-me` 互斥，已修 |
| T19B Claude/OpenCode 适配器 | 完成（Codex） | 真实夹具测试 |
| T20 git worktree 封装 | 完成（Codex） | 19 个真 git 测试 |
| T21 任务接口与提示词 | 完成 | 队列接进后端，事件走 WS；真机 Codex 跑任务 76 秒进入待审阅 |
| T22 web 行动项与任务面板 | 完成（Codex） | |
| T23–T25 审阅、diff、摘要 | 完成 | 真机闭环：任务 → 合并 → 摘要 → 下一轮，46 秒 |
| T26 web 审阅视图与进度 | 完成（Codex） | diff 着色自写，21 个前端测试 |
| T27–T29 向导、窄屏、文案 | 完成（Codex，合并为一份） | 五步向导、`describeError` 映射、空状态、≤768px 单栏 |
| T6 打包 | nsis + portable 出包成功 | 见 probe D1；安装到默认目录未手工点 |
| T7 Docker | 文件已写，未验证 | Dockerfile / compose / Caddy 示例 / 部署说明由 Claude 写好；本机 Docker 守护进程未运行，构建与运行待验证 |
| T30 冒烟与文档 | 完成（自动化部分） | README 重写；真机冒烟见 probe-results：讨论、提取、执行、审阅合并、回流、界面走查、向导；未做：NSIS 安装向导点击、Docker 构建（需用户环境） |
| T31 发布 | 进行中 | `v0.1.0` 标签与 GitHub Release（两个 exe） |
