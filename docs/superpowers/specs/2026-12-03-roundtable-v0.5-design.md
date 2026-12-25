# Roundtable v0.5 设计文档：公司总控台、纪要导出与全局搜索、讨论室附加工作区文件、公司跨端迁移包

日期：2026-12-03
状态：用户已确认四个模块全部纳入推进
前置：`v0.4.0`（`4237996`）

## 1. 背景与目标

`v0.4.0` 已打通云端免编译部署、Webhook 外部触发、8 家编码执行者与插件行业扩展包。随着一家公司内积累多个讨论室、多条并行任务、群聊审批与工作流，日常高频协作出现四个体验短板：
1. 首页仍是静态空状态，跨房间的「待审阅任务 / 待回答提问 / 待确认群聊摘要 / 待确认工作流」需要逐个点开房间寻找；
2. 会议产出的高质量决议与行动项缺少一键导出标准 Markdown 纪要，且缺少跨房间历史全文搜索；
3. 讨论室发言只能手打纯文本，评审工作区内的代码文件或文档时需手工复制粘贴；
4. 在桌面端打磨好的公司档案、团队、岗位记忆、知识源与工作流，缺少一键打包迁移到云服务器 Docker 实例的通道。

`v0.5` 分四条独立功能分支逐一解决上述问题。

## 2. M1：公司总控台首页（`v5/dashboard`）

### 2.1 聚合接口 `GET /api/companies/:cid/overview`
单次请求在服务端内存/本地盘汇总当前公司的实时态势，避免前端对 N 个房间发起数十次瀑布请求：
- `counts`：`{ rooms, runningRooms, pendingInbox, runningTasks, workflows }`
- `inbox`（待你拍板，按时间倒序）：
  - `task_input`：状态为 `needs_input` 的任务（含房间标题、任务标题、agent 提问预览）；
  - `task_review`：状态为 `needs_review` 的任务（含房间标题、任务标题、执行者、`diffStat`）；
  - `bridge_approval`：状态为 `pending_approval` 的群聊外发项（含房间标题、摘要预览）；
  - `workflow_approval`：状态为 `waiting_approval` 或 `waiting_input` 的工作流运行（含工作流名、阶段、关联房间）；
  - `room_paused`：状态为 `paused` 等待回应主持人提问的房间。
- `active`：当前讨论中的房间（`running | converging | extracting`）与运行/排队中的任务（`running | queued`）。
- `recentExtracts`：跨房间最近 6 条会议提取摘要（含房间 ID、标题、摘要、决议条数、行动项条数、提取时间）。

### 2.2 前端总控台（`DashboardPage`）
- 当公司尚无任何房间且无工作流运行时，保持原有的简洁首屏引导（「在圆桌开始第一场讨论」）；
- 一旦已有房间或运行记录，首页 `/` 展示**公司总控台**：
  - 顶部状态概览条 + 常用团队模板一键建房按钮；
  - **待你拍板（Inbox）**：集中列出所有阻塞在「人」身上的事项，一键跳转到对应房间或工作流页；
  - **正在运行**与**近期会议结论**分栏卡片；
  - 订阅全局 WebSocket 事件（`task:status`、`engine:status`、`bridge:outbox`、`workflow:run`、`session:extracted`）自动防抖刷新。

## 3. M2：会议纪要导出与跨房间历史搜索（`v5/export-search`）

### 3.1 会议纪要导出
- 核心纯函数 `renderRoomMarkdown`（`packages/core/src/engine/export-markdown.ts`）：
  - 输出结构：会议元信息（公司、房间标题、议题、参会阵容与拍板/主持角色、工作区）→ 历轮提取纪要（摘要、决议、分歧、待定问题、行动项表格）→ 任务执行结果表 → 可选完整讨论发言记录（`includeTranscript` 默认 `true`）。
- 接口 `GET /api/companies/:cid/rooms/:id/export?transcript=1|0`：返回 `{ filename, markdown }`。
- 讨论室头部操作区新增「导出纪要」按钮（一键下载 `.md` 文件）与在详情栏/菜单复制精简纪要能力。

### 3.2 跨房间全局搜索
- 核心检索器 `searchCompanyHistory`（`packages/core/src/store/search-rooms.ts`）+ 接口 `GET /api/companies/:cid/search?q=<关键词>&limit=30`：
  - 检索范围：本公司所有房间的标题/议题、会议提取（摘要/决议/分歧/行动项）、讨论消息正文、任务标题/描述/结果总结；
  - 返回结构化命中项 `{ kind: 'room' | 'decision' | 'message' | 'task', roomId, roomTitle, title, snippet, updatedAt }`。
- 前端侧栏「房间」区域新增「搜索会议与任务（`Ctrl+K`）」入口，弹出轻量命令式搜索对话框，实时展示分类命中与上下文片段，回车或点击直达目标房间。

## 4. M3：讨论室关联工作区文件（`v5/workspace-files`）

### 4.1 安全边界
- 仅对已绑定 `room.workspace.path` 的房间开放；
- 所有文件路径经 `realpath` 校验必须严格位于 `realpath(workspace.path)` 目录树内，拒绝 `..` 穿越与外部符号链接；
- 自动跳过忽略目录（`.git`、`node_modules`、`dist`、`out`、`build`、`.next`、`.roundtable`、`.venv`、`target`）、二进制文件（含 NUL 字节）及敏感凭据文件（`.env`、`.env.*` 但放行 `.env.example`、`*.pem`、`*.key`、`*.pfx`、`id_rsa*`），防止误将本机私钥或生产 `.env` 发送给外部讨论模型；
- 单次最多附加 5 个文件，单文件最多读取 `20,000` 字符，总附加内容不超过 `40,000` 字符（超出自动截断并标注）。

### 4.2 接口与交互
- `GET /api/companies/:cid/rooms/:id/workspace/files?q=<过滤词>`：返回工作区内匹配的可读文件相对路径列表（含字节大小，最多 200 条）；
- `POST /api/companies/:cid/rooms/:id/workspace/attach`（`{ paths: string[], note?: string }`）：读取选中文件并拼装为带相对路径标题与语言围栏代码块的讨论消息写入房间（复用 `interject` 机制，空闲时作为待处理背景进入下一轮，讨论中下一位岗位立即读到）；
- 前端 `RoomPage` 底部输入区在房间已绑定工作区时显示「附加文件」按钮，打开多选文件搜索弹窗一键投喂进讨论室。

## 5. M4：公司空间导出与跨端迁移（`v5/company-bundle`）

### 5.1 归档格式与脱敏原则（`roundtable-company-v1`）
- 单文件 JSON 归档包（`<slug>-<date>.roundtable-company.json`），零原生二进制压缩依赖，桌面 Windows 与云端 Linux 容器双向兼容：
  - 包含：公司名称、`profile.md`、公司 `settings.json`、全部岗位定义与 `<personaId>.memory.md` 岗位备忘、团队模板、工作流（自动清除原实例的 Webhook `token`，导入时重新生成新令牌）、MCP 服务器清单（保留 `$secret:NAME` 占位符）、`text` / `url` 类知识库来源定义，以及可选的房间历史记录（`rooms`、`turns`、`messages`、`extracts`，导入时自动剥离旧机器本地 `workspace` 与运行态锁，将非空闲状态归位为 `ended` / `idle`）。
  - **密钥不随包明文导出**：`secrets.key` 中的加密密钥值绝不写入归档包；导出包仅记录 `secretNames` 元数据清单，导入完成后返回 `requiredSecrets` 提醒用户在新实例的「密钥」页补填。

### 5.2 接口与界面
- `GET /api/companies/:cid/export?includeRooms=1|0`：返回可下载的归档包 JSON；
- `POST /api/companies/import`（请求体上限 `32 MB`）：严格通过 Zod Schema 校验所有实体与合法 ID，创建一家全新公司空间写入全部数据并触发知识库重建索引，返回 `{ company, imported, requiredSecrets }`；
- 前端 `CompaniesPage`：新增「导入公司迁移包」文件选择入口，以及每家公司行的「导出迁移包」按钮。
