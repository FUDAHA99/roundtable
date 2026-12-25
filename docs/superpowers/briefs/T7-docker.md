# T7：Docker 镜像与部署文件 `deploy/docker`

你在 roundtable 单仓的一个 git worktree 里工作（分支 `codex/T7`）。先在仓库根目录 `npm install`。

## 背景

Roundtable 是"一个后端 + 一个网页前端 + 两种壳"。后端 `packages/server`（Hono，入口 `packages/server/bin/roundtable-server.ts`，用 `tsx` 运行 TS 源码），前端 `packages/web`（Vite，`npm -w @roundtable/web run build` 产出 `packages/web/dist`）。云端部署就是把后端和前端装进一个 Docker 镜像，镜像里还要有 git 和三家编码 agent 的 CLI，供执行器 spawn。

后端命令行：`roundtable-server --mode server --port 8787 --host 0.0.0.0 --data-dir /data --web-dist <前端目录> [--cookie-secure]`。环境变量：`DATA_KEY`（加密 API 密钥，服务器模式强烈建议设）、`COOKIE_SECURE=1`（反向代理终止 HTTPS 时）。数据目录会写 `settings.json`、`settings.key`、后续的房间数据。

## 要产出

```
deploy/docker/Dockerfile
deploy/docker/docker-compose.yml
deploy/docker/Caddyfile.example
deploy/docker/.dockerignore     （构建上下文是仓库根目录）
deploy/README.md
```

### Dockerfile 要求

- 多阶段：`build` 阶段用 `node:22-slim`，复制 workspace 所需文件（根 `package.json`、`package-lock.json`、`packages/core`、`packages/server`、`packages/web`；**不要**复制 `apps/`、`docs/`、`.claude/`、`sessions/`），`npm ci`，然后 `npm -w @roundtable/web run build`。
- `runtime` 阶段同样基于 `node:22-slim`：装 `git`、`ca-certificates`、`ripgrep`（agent 常用）；全局安装三家 CLI 的 npm 包：`@anthropic-ai/claude-code`、`@openai/codex`、`opencode-ai`（各自最新版；如果某个包名装不上，在 README 里写明并留下注释，不要让构建静默失败）。
- 运行阶段只带运行需要的东西：`node_modules`（生产依赖，`npm ci --omit=dev` 或从 build 阶段拷贝后 `npm prune --omit=dev`；注意 `tsx` 是运行 TS 源码所需，要保留——最简单是把它放进 `packages/server` 的 `dependencies`，你可以这么改 `packages/server/package.json`）、`packages/core`、`packages/server`、`packages/web/dist`。
- 非 root 用户 `roundtable`（uid 1000）运行；`/data` 与 `/workspaces` 两个目录归它，声明为 `VOLUME`。
- `ENV ROUNDTABLE_DATA_DIR=/data ROUNDTABLE_WEB_DIST=/app/packages/web/dist`，`EXPOSE 8787`，`HEALTHCHECK` 请求 `http://127.0.0.1:8787/api/health`。
- `ENTRYPOINT ["npx", "tsx", "packages/server/bin/roundtable-server.ts"]`，`CMD ["--mode", "server", "--host", "0.0.0.0", "--port", "8787"]`。
- 镜像体积尽量小，但不要为此牺牲三家 CLI。

### docker-compose.yml

服务 `roundtable`：build 上下文 `../..`、dockerfile `deploy/docker/Dockerfile`；端口 `127.0.0.1:8787:8787`（只绑本机，公网靠反向代理）；卷 `roundtable-data:/data`、`roundtable-workspaces:/workspaces`；环境变量从 `.env` 读：`DATA_KEY`、`COOKIE_SECURE`、`ANTHROPIC_API_KEY`、`OPENAI_API_KEY`、`OPENCODE_CONFIG_CONTENT`（可选）；`restart: unless-stopped`。附一个 `.env.example`。

### Caddyfile.example

两行式：`roundtable.example.com { reverse_proxy 127.0.0.1:8787 }`，注释说明 WebSocket 会自动透传，以及此时要设 `COOKIE_SECURE=1`。

### deploy/README.md（中文）

- 一段话说明这是什么、对谁。
- **醒目的安全警告**：agent 会在这台服务器上执行 shell 命令，请用专用 VPS 或至少专用容器，不要与其他服务混跑；不要把 8787 直接暴露公网。
- 步骤：安装 Docker → `cp .env.example .env` 填 `DATA_KEY`（给一条生成随机串的命令）与各家 API key → `docker compose up -d --build` → 浏览器打开设密码 → 反向代理与 HTTPS。
- 三家 CLI 在无人值守下如何登录：Claude Code 用 `ANTHROPIC_API_KEY`；Codex 用 `OPENAI_API_KEY`（写明你查到的实际做法，如果需要 `codex login --with-api-key` 之类的步骤也写出来）；OpenCode 用 provider 配置（写你查到的方式）。**请去查各家最新的官方文档核实**，不确定的地方明说"未验证"。
- 备份：卷 `roundtable-data` 就是全部数据。
- 更新：`docker compose pull` 不适用（本地构建），写 `git pull && docker compose up -d --build`。

## 验收

- `docker build -f deploy/docker/Dockerfile -t roundtable:dev .` 在仓库根目录构建成功（本机装了 Docker Desktop；如果 Docker 守护进程没在运行，构建会失败，请在总结里明说你是否真的构建成功，不要假装）。
- 构建成功的话：`docker run --rm roundtable:dev --help` 能打印后端用法；`docker run --rm -p 8787:8787 roundtable:dev` 后 `curl http://127.0.0.1:8787/api/health` 返回 ok；容器内 `claude --version`、`codex --version`、`opencode --version` 都能出版本（用 `docker run --rm --entrypoint sh roundtable:dev -c '...'`）。把结果写进总结。
- 仓库根目录 `npm run typecheck` 与 `npm test` 仍通过。

## 约束

- 只新建 `deploy/**`，以及允许改 `packages/server/package.json`（把 `tsx` 加进 dependencies）。不要改别的。
- 不要 `git commit`。
- 最后三到五句总结：做了什么、构建与运行验证结果、哪些是未验证的。
