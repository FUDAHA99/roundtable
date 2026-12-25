# Roundtable v0.4 实施计划

日期：2026-12-03
依据：`docs/superpowers/specs/2026-12-03-roundtable-v0.4-design.md`
主线：`app-v1`（遵守「一个功能一个分支，完成后 `--no-ff` 合回 `app-v1`」规范）

## 分支与里程碑

| 里程碑 | 分支 | 内容 | 状态 |
|---|---|---|---|
| M1 云端生产部署 | `v4/cloud-deploy` | GHCR 自动构建 workflow、预构建/本地构建双 Compose、Caddy HTTPS 叠加文件、`roundtable-home` 凭据卷与 `entrypoint.sh` Git 身份自检、`.env.example` 与部署文档更新 | 已合入 `app-v1`（三套 Compose 校验与 POSIX `sh` 入口实测通过） |
| M2 工作流 Webhook | `v4/webhooks` | `WorkflowTriggerSchema` 新增 `webhook`、`WorkflowStore` 自动生成与轮换令牌、`parseWebhookPayload`（支持通用 JSON/文本与 GitHub Issue 过滤、`ping` 探活）、公开路由 `/api/webhooks/:token`（常量时间比对 + 限流 + 防重入）、`WorkflowsPage` 配置与复制 UI、前后端单测 | 已合入 `app-v1`（25 项前后端单测与类型检查全绿） |
| M3 执行者扩充 | `v4/executors` | `cursor`（Cursor Agent CLI）、`copilot`（GitHub Copilot CLI）、`aider`（Aider）三家适配器与离线登录线索检测、`SettingsSchema` 扩展、前端统一执行者元数据表、夹具与单测 | 已合入 `app-v1`（8 家内置执行者与 55 项单测全绿） |
| M4 插件远程安装与行业包 | `v4/plugin-hub` | 安全 Git 浅克隆解析器（禁 hooks/symlinks/参数注入，支持 `github:owner/repo#subdir`）、`.source.json` 与 `/api/plugins/:id/update`、内置三套跨行业岗位包与工作流预置、`PluginsPage` 更新交互、前后端单测与全仓浏览器回归验收 | 已完成并合入 `app-v1` |

## 进度记录

- 2026-12-03（v0.4 四大里程碑全部完成并合入 `app-v1`）：
  1. `v4/cloud-deploy`：新增 `.github/workflows/docker-publish.yml` 自动构建发布 `ghcr.io/fudaha99/roundtable`、拆分预构建/本地编译/内置 Caddy 自动 HTTPS 三套 Compose 编排、挂载 `roundtable-home` 持久化 CLI 登录凭据、新增 `entrypoint.sh` 自动初始化容器内 Git 身份与安全目录（POSIX `sh` 实测通过）。
  2. `v4/webhooks`：`WorkflowTriggerSchema` 扩展 `webhook` 触发与 `github_issue_opened` 过滤，`WorkflowStore` 自动生成/保留/轮换 32 位高熵令牌；公开路由 `POST /api/webhooks/:token` 实现 SHA-256 常量时间比对、256KB 流式限长、每分钟频率限制、并发运行防重入及 GitHub `ping` / `issues` 解析；`WorkflowsPage` 接入回调地址复制、curl 示例复制与令牌轮换。
  3. `v4/executors`：新增 `cursor`（`cursor-agent`）、`copilot`（`copilot`）、`aider`（`aider --no-auto-commits --message-file`）三家内置适配器与本地凭据线索探测，内置执行者扩充至 8 家；前端执行者常量统一收敛至 `packages/web/src/executors.ts`。
  4. `v4/plugin-hub`：新增 `parsePluginGitSpec` 与安全浅克隆 `clonePluginRepo`（支持 `github:owner/repo#subdir`，禁用 `file:` 协议、符号链接与 Git Hooks），持久化 `.source.json` 并支持 `/api/plugins/:id/update` 远程更新；内置「内容与自媒体工作室」「独立咨询与客户交付团队」「电商与出海运营团队」三套官方行业扩展包。
  - 验收：全仓 4 包 `typecheck` 通过，核心 616 / 后端 45 / 前端 128（共 **789 项测试**）通过，Web / Desktop 生产构建通过，本地 `127.0.0.1:18800` 跨模块端到端浏览器验收通过。发 **v0.4.0**。
- 2026-12-03：v0.4 设计与实施计划成文，开始按 M1 → M2 → M3 → M4 顺序逐分支实施。
