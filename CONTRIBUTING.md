# 参与贡献（Contributing to Roundtable）

感谢关注并参与 Roundtable（圆桌）的开发！

## 环境要求

- **Node.js**：`>= 22`
- **Git**：`>= 2.38`（支持 `git worktree` 与 `git merge-tree --write-tree` 无副作用冲突预检）

## 仓库结构

- `packages/core`：纯 Node 核心库（LLM 流式与工具调用、圆桌讨论引擎、会后拆单与 DAG 编排、编码 CLI 适配器、内置岗位文档执行器、Git Worktree 审阅与质检、知识库、工作流、飞书/企微群聊桥）
- `packages/server`：Hono HTTP 服务与 WebSocket 实时事件网关（多公司隔离、会话鉴权、密钥加密存储）
- `packages/web`：React 19 + Vite 前端工作台（亚麻暖砂 / 暖曜石双主题设计令牌位于 `src/styles/tokens.css`）
- `apps/desktop`：Electron 桌面壳（Windows 无框沉浸式顶栏 / macOS `hiddenInset`、系统托盘与原生目录选择）
- `deploy/docker`：云服务器 Docker Compose + Caddy 自动 HTTPS 部署清单

## 本地开发与验证

```bash
# 安装依赖
npm install

# 启动后端开发服务（http://127.0.0.1:8787）
npx tsx packages/server/bin/roundtable-server.ts --mode server --port 8787 --data-dir ./.tmp-data

# 另开终端启动前端热更新
npm -w @roundtable/web run dev
```

提交 Pull Request 前，请确保以下三项检查全部通过：

```bash
npm run typecheck
npm test
npm -w @roundtable/web run build
```

> **前端样式契约提示**：所有 `.module.css` 中使用的 `var(--*)` 变量必须在 `packages/web/src/styles/tokens.css` 中定义（`packages/web/tests/ui-contracts.test.ts` 会自动校验）。

## 许可证声明

向本仓库提交代码即代表你同意所提交的贡献按照 [Apache License 2.0](LICENSE) 授权发布。
