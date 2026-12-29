# Changelog

Roundtable（圆桌）的重要功能演进与发布记录。

## [1.3.0] - 2026-12-29

### 远程 Streamable HTTP / SSE MCP、单工具讨论白名单与五家 CLI 全透传

- **远程 HTTP / SSE MCP 双协议自动协商**：`McpServerSchema` 与 `DiscussionMcpHost` 新增 `transport: 'http'`，优先采用 MCP `2025-03-26` Streamable HTTP（自动维护 `Mcp-Session-Id`），当远端返回 `404/405` 时无感降级至传统 `2024-11-05` `GET /sse` + `event: endpoint` 会话；支持在 `url` 与 `headers`（如 `Bearer $secret:TOKEN`）中内嵌公司密钥引用并自动纳入输出脱敏。
- **在线工具探测与单工具级讨论白名单**：新增 `POST /api/companies/:cid/mcp/probe` 与 MCP 管理页「探测工具列表」面板，支持在允许圆桌讨论期调用时按 `allowedDiscussionTools` 精确勾选只读工具白名单，隔离写操作工具。
- **五家内置编码 CLI MCP 全量透传**：除 Claude Code、Codex、Qwen Code 外，补齐 OpenCode（通过 `OPENCODE_CONFIG_CONTENT` 内存环境变量零落盘注入）与 Gemini CLI（通过工作区外运行期临时文件 `GEMINI_CLI_SYSTEM_SETTINGS_PATH` 注入并在进程退出时自动销毁）的本地/远程 MCP 透传。

### 圆桌分叉平行推演（Fork Room）与公司级每日 Token 预算护栏

- **按历史节点分叉平行推演**：新增 `DataDir.forkRoom` 与 `POST /api/companies/:cid/rooms/:id/fork`，支持从任意历史轮次或发言序号无损克隆阵容、工作区、历史上下文、滚动摘要与截图附件至新讨论室，可选注入创始人假设前提（如「方案 B 推演」）并在顶栏展示溯源跳转胶囊。
- **公司级每日 Token 预算软告警与硬熔断**：`CompanySettings` 新增 `budget`（`dailyTokenLimit`、`warnThresholdPercent`、`allowManualOverride`）；用量账本实时统计自然日 0 点起的 `todayTokens` 与水位进度条，超限时对定时工作流、Webhook 与群聊自动开轮强制硬熔断，对创始人手动开轮默认拦截并支持按需单轮强制放行。

### Telegram 零门槛双向控场、知识库源码符号切块与移动端窄屏打磨

- **免公网 IP 的 Telegram Bot 控场适配器**：新增 `'telegram'` 平台连接，基于标准 `fetch` 实现 `getMe` / `getUpdates` 长轮询与 `sendMessage` 分片重试，完整支持群聊议事桥接与主人私聊 6 类远程控场指令。
- **知识库源码符号级切块与向量端点连通性探测**：新增 `chunkCode` / `chunkDocument` 对 20+ 种主流代码语言按函数、类、接口与结构体声明边界（含紧邻前置注释）智能切块；设置页补齐混合向量检索配置卡片与 `POST /api/llm/test-embeddings` 一键连通性/维度探测。
- **移动端窄屏专门适配**：针对 `< 768px` 手机视口专项优化抽屉顶栏、虚拟办公室网格、讨论室底栏与全屏代码审阅台布局。

## [1.2.0] - 2026-12-23

### 工位自动质检与报错自愈循环（Auto-Verify & Self-Heal）

- **多语言质检命令智能探测**：新增 `detectWorkspaceVerifyCommands` 与 `GET /api/companies/:cid/rooms/:id/workspace/verify-presets`，自动从 `package.json`（智能识别 `npm` / `pnpm` / `yarn` / `bun`）、`Cargo.toml`、`go.mod`、`pyproject.toml` 识别推荐的 `typecheck` / `test` / `build` 命令，供房间工作区设置与审阅台一键点选。
- **隔离分支完工自动质检与自愈重跑**：房间配置工作区质检命令后，`TaskQueue` 在编码工位退出后自动于隔离 Worktree 内执行质检；若未通过，自动把错误输出喂回同一工位与 Agent 会话自愈修复（默认最多自愈 1 轮，可在设置页配置 0~3 轮），全部通过后再推进至待审阅并持久化 `verification` 记录。

### 圆桌岗位 AI Diff 交叉预审（Persona Code Review）

- **交叉选人与决议一致性把关**：新增 `selectReviewerPersona` 与 `runWorktreePersonaReview`（自动回避任务归属岗位本人，优先指派房间内的质量/测试或架构/拍板岗位），对照「本轮会议决议 + 任务说明与验收标准 + 质检结果 + Git Diff」生成结构化预审报告（`approve` / `concern` / `reject`、落实亮点与带文件定位的风险清单）。
- **一键按预审意见派回修复与指定岗位重审**：编码完成后自动生成预审卡片挂在审阅台顶部，支持手动指定房间内任意岗位重审，或一键将预审指出的风险项组装为续跑指令派回工位修复。

### DAG 依赖链一键拓扑批量合并 & 无损推送创建 GitHub PR

- **按依赖拓扑顺序一键批量合并**：新增 `batchMergeTasks` 与 `POST /api/companies/:cid/rooms/:id/tasks/batch-merge`，按 `dependsOn` 有向无环图 Kahn 拓扑序依次合并房间内所有待审阅任务，自动跳过前置未就绪项并在遇冲突时安全停驻。
- **无副作用快照推送创建 GitHub PR**：新增 `pushAndCreateTaskPr` 与 `POST /api/companies/:cid/tasks/:id/pr`，利用悬空 `snapshotWorktreeCommit` 直接推送远端任务分支（不移动本地 Worktree `HEAD`、100% 保留本地暂存区 Diff 不变量），支持通过密钥库 `GITHUB_TOKEN` / `GH_TOKEN` 直调 GitHub REST API、本机 `gh` CLI 或自动生成远端 Compare 一键建 PR 链接。

### 内置非研发岗位「文档/调研执行器」（`builtin`）

- **免外部 CLI、免强制代码工作区直出交付物**：内置 `builtin`（「岗位直出（文档/方案）」）执行器，产品、市场、财务、法务等非工程岗位可直接调用讨论模型 + 只读代码/知识库/已授权 MCP 工具查证并产出结构化 Markdown 交付文档（未绑定代码工作区的纯商业房间同样可直接派发）。
- **富文本预览、多轮修订与一键归档公司知识库**：审阅台内置富文本 Markdown 交付文档预览画布，支持带修改意见多轮续跑打磨、导出 `.md` 文件，以及通过 `POST /api/companies/:cid/tasks/:id/archive-knowledge` 一键存入公司知识库供后续会议直接检索引用。

## [1.1.0] - 2026-12-17

### 圆桌讨论期只读工具箱与 MCP 现场查证

- **原生多轮流式 Function Calling 与无感回退**：`@roundtable/core/llm` 新增多轮流式 `tool_calls` 分片拼装与并发工具调用（默认单步上限 3 轮、最多并行 4 把工具），遇到不支持 `tools` 参数的模型端点自动无感回退为纯流式发言。
- **内置 4 把安全只读探针**：绑定代码工作区或知识库的讨论室自动为在座岗位装配 `workspace_tree`（目录骨架）、`workspace_search`（关键词/正则代码搜索）、`workspace_read`（按行读取源码，复用 `realpath` 越界防护并拒绝 `.env`/私钥等敏感文件）与 `knowledge_search`（主动查知识库）。
- **讨论期轻量 MCP `stdio` 客户端与显式授权门禁**：内置零外部重依赖的 `DiscussionMcpHost`（支持 JSON-RPC 2.0 握手、空闲 45s 自动回收子进程、单次请求 15s 超时及 `createRedactor` 返回脱敏）；在「设置与连接 → MCP 工具」中新增 `允许圆桌开会调用` 显式开关（默认关闭，隔离有写副作用的外部工具）。
- **实时查证状态与可展开调用轨迹**：讨论室发言区实时显示岗位查证动态（`正在读取工作区文件…`），发言落盘后收纳为可折叠的 `已调用 N 次查证工具` 详情卡片。

### 代码库感知拆单与 `dependsOn` DAG 分支接力

- **代码库感知提取与自动消环**：会后提取行动项时自动向提取提示词注入工作区目录树骨架，输出预计涉及文件路径 `target_files` 与前置依赖 `depends_on`，并经 `sanitizeActionItemDag` 规范化编号、剔除越界路径与任何循环依赖。
- **DAG 拓扑调度与无副作用 Git 快照接力**：`TaskQueue` 按有向无环图调度——无依赖任务并行推进，有依赖任务自动等待前置完成（不占并行槽位）；当前置任务进入 `needs_review` 尚未合并时，通过 `git write-tree` + `git commit-tree`（及多前置 `merge-tree --write-tree` 合成）无副作用生成快照基点提交检出后置 Worktree，使后置编码工位直接继承前置新代码且双双支持零冲突审阅合并。
- **派发前依赖可视化与勾选调整**：讨论行动项面板展示预计涉及文件徽标与「需先完成」前置标签，并支持在派发入队前手动勾选或取消前置依赖。

### 编码工位实时工具进度与子步骤时间线

- **多 CLI 工具事件归一化提炼**：自动将 Claude Code、Codex、Qwen、Gemini、OpenCode 等输出的 `tool_use` 事件归类为阅读文件、编辑代码、搜索代码、运行测试/命令、调用 MCP 五类步骤，实时汇总已触及文件列表与当前动作摘要。
- **全链路工位进度透出**：数字总部「研发隔离工位区」、第 3 泳道卡片与讨论室任务面板头部实时显示工位当前工具动作及前置等待状态，展开任务详情即可查看结构化工具步骤轨迹。

## [1.0.1] - 2026-12-17

### 桌面端沉浸式无框标题栏与品牌图标统一

- **纯无框主题同源标题栏**：Windows 桌面端升级为 `frame: false` 无框窗口 + 前端 CSS 变量同源绘制的 `34px` 沉浸式顶栏与 `─ / □ / ×` 窗口控制按钮（macOS 启用 `hiddenInset` 内嵌红绿灯），在亚麻暖砂（浅色）与暖曜石（深色）间实时切换零色差、零分割线，支持拖拽、双击最大化/还原、边缘缩放及关闭进托盘。
- **沙箱预加载脚本 CommonJS 修复**：修复 `sandbox: true` 下 Electron 预加载脚本需输出 `.cjs` 的打包配置，确保打包后桌面端窗口控制与原生「浏览…」选文件夹能力 100% 稳定注入。
- **暖琥珀品牌图标与主题化细滚动条**：全套桌面应用图标（`.ico` 多尺寸帧 / `.png`）、系统托盘图标与网页 Favicon 统一升级为圆桌暖琥珀主题色；全局滚动条升级为 `8px` 透明轨道圆角细滚动条。

## [1.0.0] - 2026-12-14

### 生产抗压与长稳加固（1.0 正式版）

- **HTTP 请求体限长防 OOM**：为 `/api/*` 全局启用 `bodyLimit` 内存保护，常规 JSON 接口限制 `1 MB`，截图附件上传与公司迁移包导入通道限制 `30 MB`，超限即时返回 `413 payload_too_large`。
- **反代可信 IP 与防伪造头绕过限流**：`resolveClientIp` 默认仅在连接来自本机回环（`127.0.0.1` / `::1`）或显式开启 `TRUST_PROXY=1`（内置 `docker-compose.caddy.yml` 自动注入）时采纳 `X-Forwarded-For`，彻底阻断公网直连伪造转发头绕过登录与改密防爆破限流。
- **WebSocket 帧上限、心跳死连接清理与慢消费者保护**：`WebSocketServer` 限制单帧 `maxPayload` 为 `1 MB`；`Broadcaster` 新增 30 秒服务端 `ping/pong` 巡检自动回收断网半开僵尸连接，并对单连接待发队列设 `2048` 上限防止慢消费者拖垮内存。
- **「全权限」执行档后端强制门禁**：服务器模式（`mode === 'server'`）全新首次启动默认关闭 `execution.allowFull`；关闭状态下任务入队接口（返回 `403 full_policy_disabled`）与 `TaskQueue`（`enqueue` / `runTask`）双层强制拦截 `policy === 'full'` 任务。
- **过期丢弃快照标签自动巡检清理**：新增 `pruneDiscardedTags`，在服务启动后及每 12 小时后台按 `keepDiscardedDays` 自动清理各 Git 工作区过期的 `roundtable/discarded/*` 标签，避免长期运行后 Git 引用无限膨胀。
- **`DataDir` 房间与消息流轻量 LRU 内存缓存**：缓存房间字典与最近活跃房间（默认 64 个）的消息流并保证读写同步更新与拷贝隔离，消除高频刷新数字总部总览与超长会议每步全量重读 `messages.jsonl` 的磁盘 I/O 开销。

## [0.9.0] - 2026-12-14

### 生产收口与跨平台构建

- **访问密码修改/移除与会话吊销**：新增 `POST/DELETE /api/auth/password`，修改密码时按 IP 限流核对旧密码并自动吊销除当前浏览器外的全部旧会话；桌面版支持按需启用或移除本地访问密码。
- **本机环境自检与首启向导升级**：新增 `GET /api/system/check` 探测本机 Git 版本与 `merge-tree` 预检能力；首启向导集成模型对话连通性测试、Git 缺失引导及完成后一键生成示例圆桌房间。
- **在线检查新版本与 macOS 自动构建**：新增 `GET /api/system/update` 支持在线检查更新与启动静默提醒；补齐 macOS（`arm64` / `x64` `.dmg`）打包配置与 `.github/workflows/desktop-release.yml` 双平台自动发布流水线。

### 多工位并行编码与合并冲突预检

- **单房间多工位并行调度**：支持配置 1–4 个独立 Git Worktree 同时并行运行编码 Agent（默认 2 个并行，非 Git 普通目录自动退回串行防冲突）。
- **无副作用合并冲突预检与重叠提醒**：新增 `GET /api/companies/:cid/tasks/:id/merge-check`，利用 `git merge-tree --write-tree` 在不触碰主工作区的前提下预检冲突文件，并在数字总部工位卡片与审阅抽屉中实时提示并行工位改动重叠（先合并一个后自动重跑预检）。

### 讨论室截图多模态评审与工位透传

- **粘贴 / 拖拽 / 选图与放大预览**：讨论室支持 `Ctrl+V` 粘贴截图、拖拽或选择 PNG / JPG / WebP 图片（单张 ≤ 5 MB，每条最多 4 张），随公司迁移包一并导出导入。
- **看图模型路由与编码工位透传**：配置「看图模型」后自动向可用岗位发送多模态 `image_url`，纯文本岗位安全降级为 `[附图：xxx.png]` 文字占位；派发任务时自动将讨论附图同步至 worktree `.roundtable/attachments/` 并在任务说明中列出路径。

### 飞书 / 企业微信远程控场

- **独立主人控场私聊通道**：支持在群聊连接页开启「远程控场」并私聊机器人发送 `绑定控场 123456`，工位提问与工作流确认门只推送至主人私聊，防止向外部客户群泄露内部任务信息。
- **6 类本人控场指令与安全护栏**：支持 `状态`、`回答 #T1 …`、`派发 全部` / `派发 1,3`、`合并 #T1`、`丢弃 #T1`、`继续 #W1`；严格校验本人账号（非本人指令一律忽略），远程合并前强制跑冲突预检并拦截全权限档（`full`）任务，所有操作自动写入房间系统消息留痕。

## [0.8.0] - 2026-12-14

### 安全与生产加固

- **跨站请求与 WebSocket 同源防护**：HTTP 写操作（排除公开 `/api/webhooks/*`）与 WebSocket `/ws` 升级握手新增 `Origin` / `Host`（兼容 `X-Forwarded-Host`）同源校验，阻断跨站请求伪造（CSRF）与跨站 WebSocket 劫持（CSWSH）。
- **会话落盘持久化与按 IP 指数退避限流**：`SessionStore` 持久化至数据目录 `sessions.json`（权限 `0600`），容器升级或桌面重启后无需重复登录；`LoginThrottle` 改为按客户端 IP 独立计数并采用指数退避（最高冷却 15 分钟），防止公网扫描器锁死合法用户。
- **CI 门禁与 Docker 工作区修复**：新增 `.github/workflows/ci.yml` 自动运行全仓类型检查、测试与前端构建；补齐 `Dockerfile` 对 `apps/desktop/package.json` 的工作区清单拷贝并跳过服务端无需安装的桌面 Electron 二进制依赖。

### 体验与性能打磨

- **桌面端原生浏览选择文件夹**：Electron 壳安全暴露只读 `pickDirectory()` 原生目录选择器，在新建房间绑定工作区、房间设置、知识库添加本地目录、插件本地安装 4 处场景提供一键「浏览…」选目录按钮。
- **模型连通性一键自检与示例房间**：设置页新增「测试对话连通性」即时探测端点延迟与响应；空公司首屏支持一键生成示例圆桌房间；设置页展示当前应用版本与更新检查入口。
- **前端路由懒加载拆包与长 Diff 文件折叠**：按页面拆分路由异步 chunk 显著降低首屏体积；代码审阅抽屉支持单文件折叠/展开及一键全部折叠，顺畅审阅大型变更。

## [0.7.0] - 2026-12-09

- **全局浮岛画布与双主题重设计**：全新亚麻暖砂（浅色）/ 暖曜石（深色）设计令牌、可折叠沉底侧栏（`Ctrl+B`）、16px 悬浮主画布与「设置与连接」7 标签中心。
- **数字总部首页**：融合实时虚拟办公室（中央圆桌议事厅观点微气泡 + Git Worktree 研发隔离工位区）与四阶决策→交付敏捷泳道（支持第 2 泳道原地免进房拍板）。
- **圆桌无框简报流与滑出式 Diff 抽屉**：讨论室零气泡简报排版、琥珀竖线圆桌决议备忘录；支持在首页工位或讨论室内右侧原地滑出紧凑代码 Diff 审阅抽屉。
- **角色与模板自定义增强**：岗位编辑器内置 AI 一句话生成人设、一键复制克隆岗位/模板、建房与房间内一键另存为团队模板，并支持清空任意可选覆盖项。

## [0.6.0] - 2026-12-04

- **讨论室 `@岗位` 点名插话与优先调度**。
- **审阅台隔离分支运行验证命令（Pre-merge Verify）与带报错一键续跑修复**。
- **桌面端 Windows 系统托盘常驻与待拍板原生系统通知**。
- **公司 Token 与模型四维用量账本（`/usage`）**。

## [0.5.0] - 2026-12-03

- **公司总控台首页、会议纪要标准 Markdown 导出与 `Ctrl+K` 全局搜索**。
- **讨论室安全附加工作区代码/文档文件、公司空间 `.roundtable-company.json` 一键导出与跨端导入**。

## [0.4.0] - 2026-12-03

- **云服务器 Docker Compose + Caddy 自动 HTTPS 部署方案**。
- **扩展编码执行者适配器（Cursor Agent、GitHub Copilot CLI、Aider）、工作流外部 Webhook 触发与 Git 插件中心**。
