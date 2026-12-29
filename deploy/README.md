# 部署到云服务器

Roundtable 的服务器版就是同一个后端和前端打进一个 Docker 镜像，浏览器（含手机浏览器）访问。适合想随时随地看会议、接飞书/企微群聊常驻，或者让编码 agent 在专用服务器上 24 小时干活的一人公司。

> **安全警告**
> Roundtable 会让编码 agent 在容器内执行 shell 命令、修改工作区文件。请使用**专用的 VPS 或独立隔离容器**，不要和生产数据库、主站等其他服务混跑；不要把 8787 端口直接暴露到公网，务必走 HTTPS 反向代理并设置强密码。

## 方式一：直接拉取预构建镜像（推荐，1C2G 轻量服务器免编译）

GitHub Actions 会在每次推送 `main` 或发布版本标签时自动构建并推送镜像到 `ghcr.io/fudaha99/roundtable`。

1. 安装 Docker 与 Docker Compose 插件，复制 `deploy/docker` 目录（或克隆仓库进入 `deploy/docker`）：

   ```bash
   cp .env.example .env
   ```

   编辑 `.env`：填入 `DATA_KEY`（执行 `openssl rand -hex 32` 生成），以及你要用的编码 agent 的 API Key。

2. 拉取并启动：

   ```bash
   docker compose pull
   docker compose up -d
   ```

3. **开启自动 HTTPS 反向代理**（二选一）：
   - **一键内置 Caddy**：把域名 A 记录解析到服务器 IP，在 `.env` 中设置 `ROUNDTABLE_DOMAIN=你的域名` 与 `COOKIE_SECURE=1`，运行：
     ```bash
     docker compose -f docker-compose.yml -f docker-compose.caddy.yml up -d
     ```
   - **宿主机已有 Caddy / Nginx**：参考 `Caddyfile.example` 反代 `127.0.0.1:8787`（支持 WebSocket 自动透传），在 `.env` 设 `COOKIE_SECURE=1` 与 `TRUST_PROXY=1` 后 `docker compose up -d`。

4. 浏览器访问你的域名，首次进入按向导设置访问密码、选择讨论模型（可直接点选 DeepSeek / 通义千问 / 智谱卡片）并启用执行者。

## 方式二：从源码本地构建镜像

在内存充裕（建议 ≥ 4GB）的机器或开发机上，叠加 `docker-compose.build.yml` 即可本地编译：

```bash
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

## 三个持久化数据卷

| 卷名                    | 挂载路径           | 内容                                                                                                                                                                      |
| ----------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `roundtable-data`       | `/data`            | 全局设置、加密密钥库（`DATA_KEY` 派生加密）、多家公司的档案/岗位/房间/知识库/工作流/群聊收发队列                                                                          |
| `roundtable-workspaces` | `/workspaces`      | 你的项目 Git 仓库工作区（进容器 `docker compose exec roundtable bash` 执行 `git clone`，房间工作区填 `/workspaces/<项目名>`）                                             |
| `roundtable-home`       | `/home/roundtable` | 各编码 CLI 的交互登录凭据（`.claude`、`.codex`、`.config/opencode`、`.gemini`、`.qwen`、`.cursor`、`.copilot`）、`.gitconfig` 与 `.ssh`，**重建或升级容器不会丢失登录态** |

容器首次启动时，`entrypoint.sh` 会自动在 `/home/roundtable/.gitconfig` 配置默认 Git 提交身份与 `safe.directory '*'`，确保 worktree 隔离与合并开箱可用。

## 编码 CLI 的无人值守登录

- **Claude Code**：在 `.env` 设置 `ANTHROPIC_API_KEY`，或进容器运行 `claude` 登录。
- **Codex CLI**：设置 `OPENAI_API_KEY`，或进容器运行 `codex login`（设备码登录，凭据持久保存在 `roundtable-home` 卷）。
- **OpenCode**：进容器执行 `opencode auth` 配置服务商。
- **Gemini CLI**：设置 `GEMINI_API_KEY`，或进容器登录。
- **Qwen Code**：设置 `OPENAI_API_KEY` 或进容器登录。
- **Cursor Agent / Copilot / Aider**（若自行装入扩展镜像）：分别读取 `CURSOR_API_KEY`、`COPILOT_GITHUB_TOKEN`、`DEEPSEEK_API_KEY` / `OPENAI_API_KEY`。

## 群聊常驻与 Webhook 触发

- **飞书 / 企业微信群聊桥**：两家都走官方出站长连接（`open.feishu.cn`、`openws.work.weixin.qq.com`），无需公网回调，但同一个机器人同一时间只能在一处启用（切到云服务器常驻后请关闭桌面版里的同一条连接）。
- **工作流 Webhook**：配好域名 HTTPS 后，可把工作流生成的 `/api/webhooks/<令牌>` 回调地址填进 GitHub Webhook 或监控告警系统，实现 24 小时自动开会与派单。

## 备份、更新与排障

- **备份**：备份 `roundtable-data`、`roundtable-workspaces`（及含登录态的 `roundtable-home`）卷，并妥善保管 `.env` 中的 `DATA_KEY`。
- **更新**：
  - 预构建镜像模式：`docker compose pull && docker compose up -d`
  - 本地源码构建模式：`git pull && docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build`
- **健康检查**：`docker compose ps` 与 `docker compose logs -f roundtable`。
- **重置密码**：停容器，删除 `/data/settings.json` 中的 `auth.passwordHash` 字段后重启容器即可重新走密码初始化。
