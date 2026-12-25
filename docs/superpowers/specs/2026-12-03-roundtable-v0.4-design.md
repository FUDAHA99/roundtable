# Roundtable v0.4 设计文档：云端生产部署、Webhook 触发器、更多执行者、插件远程安装与行业包

日期：2026-12-03
状态：用户已确认四个方向全部纳入推进
前置：`v0.3.2`（`d0bc0cc`）

## 1. 背景与目标

`v0.3.2` 已完成多公司、上下文摘要、记忆、知识库、求助协议、密钥库、MCP、声明式插件、定时工作流、飞书/企微群聊桥及国产讨论模型预置。下一阶段围绕独立开发者与一人公司的全天候运行与跨行业复用，推进四个独立功能模块：

1. **云服务器版部署完善（`v4/cloud-deploy`）**：免除小内存云服务器本地编译负担（GHCR 自动镜像）、持久化 CLI 登录凭据与 Git 身份、提供一键反向代理叠加编排，并在本地真实容器完成端到端验收。
2. **工作流 Webhook 外部触发器（`v4/webhooks`）**：外部告警、表单或 GitHub 新 Issue 通过 HTTP Webhook 自动拉起工作流开会，补齐 `v0.2` 设计预留的外部事件驱动能力。
3. **扩充编码 Agent 执行者（`v4/executors`）**：在原有 5 家基础上新增 **Cursor Agent CLI (`cursor`)**、**GitHub Copilot CLI (`copilot`)**、**Aider (`aider`)** 三家内置适配器，并统一前端执行者元数据注册表。
4. **插件 Git 远程安装与内置行业扩展包（`v4/plugin-hub`）**：支持直接输入 Git 仓库地址（含 `github:owner/repo` 简写与 `#子目录`）安全浅克隆安装插件、支持一键重装更新，并内置三套非纯研发场景的行业岗位与工作流扩展包。

## 2. M1：云服务器版部署完善（`v4/cloud-deploy`）

### 2.1 预构建镜像与 CI 发布
- 新增 `.github/workflows/docker-publish.yml`：当推送 `main` 分支、`v*` 标签或手动触发 `workflow_dispatch` 时，使用 Docker Buildx（启用 GitHub Actions 缓存）构建 `linux/amd64` 镜像并推送到 `ghcr.io/fudaha99/roundtable`（标签：`latest`、语义化版本号及短 SHA）。
- `deploy/docker/docker-compose.yml` 默认拉取 `${ROUNDTABLE_IMAGE:-ghcr.io/fudaha99/roundtable:latest}`，1C2G 轻量云服务器无需跑 `npm ci` 与 `vite build` 即可秒级启动；本地源码构建拆分为叠加文件 `deploy/docker/docker-compose.build.yml`。
- 新增可选叠加文件 `deploy/docker/docker-compose.caddy.yml`：内置 Caddy 自动签发 HTTPS 证书并反代 `roundtable:8787`。

### 2.2 凭据卷持久化与容器入口自检
- `docker-compose.yml` 增加命名卷 `roundtable-home:/home/roundtable`（并在 `Dockerfile` 声明 `VOLUME ["/data", "/workspaces", "/home/roundtable"]`），确保容器升级重建后 `codex login`、`opencode auth`、`.claude`、`.gemini`、`.qwen`、`.cursor`、`.copilot` 及 SSH/Git 配置不丢失。
- 新增 `deploy/docker/entrypoint.sh`：
  - 启动前检查 `/home/roundtable/.gitconfig`；若未配置 `user.name` / `user.email`，自动设置 `Roundtable Agent <roundtable@localhost>` 与 `safe.directory '*'`，避免容器内 Git worktree 合并时报身份缺失。
  - 透传 `exec npx tsx packages/server/bin/roundtable-server.ts "$@"` 保持信号正确转发。
- 更新 `deploy/docker/.env.example` 与 `deploy/README.md`，补齐全部执行者与国产模型密钥说明。

## 3. M2：工作流 Webhook 外部触发器（`v4/webhooks`）

### 3.1 模型与存储
- `WorkflowTriggerSchema` 增加分支：
  ```ts
  z.object({
    kind: z.literal('webhook'),
    token: z.string().min(16).optional(),
    filter: z.enum(['any', 'github_issue_opened']).default('any'),
  })
  ```
- `WorkflowStore` 在新建或更新 `trigger.kind === 'webhook'` 的工作流时，若未携带有效 `token`（如来自工作流预置），自动使用 `randomBytes(24).toString('base64url')` 生成 32 字符高熵令牌；保留已有令牌不随普通编辑重置。
- 新增 `WorkflowStore.rotateWebhookToken(id)` 供泄露后一键轮换令牌。

### 3.2 公开端点、安全护栏与 Payload 解析
- 公开路由 `POST /api/webhooks/:token`（挂载在登录鉴权中间件之前）：
  - **常量时间令牌匹配**：遍历所有公司的启用工作流，用 SHA-256 定长摘要 + `timingSafeEqual` 比对 `:token`，不泄露令牌长度与前缀耗时；未命中或工作流未启用统一返回 `404`。
  - **大小与速率护栏**：请求体限制 `256 KB`（超出返回 `413`）；每个工作流令牌内置内存滑窗限流（每分钟最多 6 次，超出返回 `429`）；若该工作流已有运行处于 `running` 阶段，返回 `409`（`workflow_already_running`）防止外部重试风暴并发拉起多场重复会议。
  - **智能载荷解析（`parseWebhookPayload`）**：
    - GitHub `ping` 事件（`x-github-event: ping`）：直接返回 `200 { ok: true, status: 'pong' }`，不启动会议。
    - GitHub `issues` 事件（或当 `filter === 'github_issue_opened'` 时）：仅接受 `action === 'opened' | 'reopened'`，提取 Issue 编号、标题、链接与正文拼为 `input`；其它事件或动作返回 `200 { ok: true, status: 'ignored' }`。
    - 通用 JSON / 纯文本：依次读取 `input`、`text`、`content` 或组合 `title` + `body/description/message`，截断至 `20,000` 字传入 `workflowRunner.start(workflow.id, input)`，返回 `202 { ok: true, status: 'started', runId }`。
- 受保护接口新增 `POST /api/companies/:cid/workflows/:id/rotate-token`。
- 前端 `WorkflowsPage` 新增「Webhook 外部触发」选项、事件过滤选择、回调地址展示、一键复制 URL / `curl` 示例命令及「重置令牌」按钮。

## 4. M3：扩充编码 Agent 执行者（`v4/executors`）

### 4.1 新增三家内置适配器
内置执行者从 5 家扩充为 8 家（新三家默认 `enabled: false`，与 Gemini / Qwen 保持一致，避免打扰未安装用户）：

| ID | 名称 | 默认命令 | 无头调用与权限映射 | 会话续跑 | 登录线索探测（`local`） |
|---|---|---|---|---|---|
| `cursor` | Cursor Agent | `cursor-agent` | `-p --trust --output-format stream-json`（`full` 档加 `--force`；模型 `--model`；提示词走临时文件或参数/stdin，解析 NDJSON `system/assistant/tool_call/result`） | `--resume <sessionId>` | `CURSOR_API_KEY` 或 `~/.cursor/cli-config.json` / `auth.json` |
| `copilot` | GitHub Copilot CLI | `copilot` | `-s -p <prompt>`（`sandbox` 档 `--allow-all-tools`，`full` 档 `--allow-all`；模型 `--model`） | 无（单次无头执行） | `COPILOT_GITHUB_TOKEN` / `GH_TOKEN` / `GITHUB_TOKEN` 或 `~/.copilot/config.json` |
| `aider` | Aider | `aider` | 借 `Command.files` 写入工作区外 `prompt.md`，运行 `--yes-always --no-auto-commits --no-pretty --no-stream --no-check-update --message-file <promptFile>`（模型 `--model`；禁自动 commit 以交给圆桌统一审阅 diff） | 无（每次基于当前 worktree 状态修改） | 常见模型密钥环境变量或 `~/.aider.conf.yml` |

### 4.2 前端执行者元数据收敛
- 新增 `packages/web/src/executors.ts` 集中定义 8 家内置执行者的显示名、向导登录命令提示与顺序，`SettingsPage`、`WizardPage`、`PersonaEditor`、`api/types.ts`、`stores/settings.ts` 统一引用，消除多处硬编码。

## 5. M4：插件 Git 远程安装与内置行业扩展包（`v4/plugin-hub`）

### 5.1 安全 Git 远程安装与更新
- 安装输入支持三类来源：
  1. 本地目录路径（保持原有能力）；
  2. 标准 Git 远程地址（`https://...`、`http://...`、`ssh://...`、`git@...`）；
  3. GitHub 简写 `github:owner/repo`（自动展开为 `https://github.com/owner/repo.git`）。
  - 远程地址支持 `#subpath` 片段指向仓库内子目录（如 `github:org/plugins#marketing-pack`）。
- 安全浅克隆（`packages/core/src/plugins/git-source.ts`）：
  - 仅允许 `https:`、`http:`、`ssh:` 或 `git@` 远程地址，拒绝 `file:` 与以 `-` 开头的参数注入（防止 `ext::` / `--upload-pack` 注入）；子目录拒绝 `..` 路径穿越。
  - 在系统临时目录执行 `git clone --depth 1 -c protocol.file.allow=never -c core.symlinks=false -c core.hooksPath=<空目录> -- <url> <tmpDir>`（超时 60 秒，`GIT_TERMINAL_PROMPT=0` 不挂起等密码）。
  - 校验目标目录（不含符号链接）的 `plugin.json` 合法后，剔除 `.git` 元目录调用 `installFromDir` 落盘，并写入 `.source.json` 记录 `{ kind: 'git', source, url, subdir }`。
- 已记录远程来源的插件在插件页显示来源标识与「重新拉取更新」按钮（调用 `POST /api/plugins/:id/update`）。

### 5.2 内置行业扩展包
- 在 `packages/core/src/plugins/builtin.ts`（`builtinCatalog`）扩充三套跨行业岗位包与配套工作流预置，开箱即可在「团队」页导入或在「工作流」页一键从预置创建：
  1. **内容与自媒体工作室**（主编、选题策划、主笔、视觉与排版、事实与合规审校、分发运营；含「爆款选题策划会」「成稿三审会」模板及定时工作流预置）；
  2. **独立咨询与客户交付团队**（项目合伙人、业务分析师、方案架构师、交付顾问、商务法务；含「客户需求拆解会」「交付验收评审」模板及 Webhook 工作流预置「新客户线索评估」）；
  3. **电商与出海运营团队**（操盘手、选品供应链、转化文案、投放投手、售后体验官、财务核算；含「新品立项测算」「差评与转化复盘」模板）。
