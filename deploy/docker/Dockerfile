# Roundtable 服务器版镜像：后端 + 前端 + git + 编码 agent CLI。
# 构建上下文是仓库根目录：docker build -f deploy/docker/Dockerfile -t roundtable:local .
# 注意：agent 会在容器里执行 shell 命令，请用专用的 VPS / 容器，不要与其他服务混跑。

# ---------- 构建阶段：安装依赖、构建前端 ----------
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY packages/server/package.json packages/server/
COPY packages/web/package.json packages/web/
COPY apps/desktop/package.json apps/desktop/
RUN npm ci -w @roundtable/core -w @roundtable/server -w @roundtable/web --include-workspace-root --ignore-scripts --no-audit --no-fund
COPY tsconfig.base.json ./
COPY packages/core packages/core
COPY packages/server packages/server
COPY packages/web packages/web
RUN npm -w @roundtable/web run build \
 && npm prune --omit=dev --no-audit --no-fund

# ---------- 运行阶段 ----------
FROM node:22-slim AS runtime
ENV NODE_ENV=production \
    ROUNDTABLE_DATA_DIR=/data \
    ROUNDTABLE_WEB_DIST=/app/packages/web/dist \
    NPM_CONFIG_UPDATE_NOTIFIER=false
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates ripgrep curl \
 && rm -rf /var/lib/apt/lists/* \
 # 内置编码 agent CLI（版本取最新；构建时若某个包名变化会在这里失败，不会静默）。
 && npm install -g --no-audit --no-fund @anthropic-ai/claude-code @openai/codex opencode-ai @google/gemini-cli @qwen-code/qwen-code \
 && npm cache clean --force
# 运行 TS 源码需要 tsx（在 @roundtable/server 的依赖里）
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/tsconfig.base.json ./tsconfig.base.json
COPY --from=build /app/packages/core ./packages/core
COPY --from=build /app/packages/server ./packages/server
COPY --from=build /app/packages/web/dist ./packages/web/dist
COPY --from=build /app/packages/web/package.json ./packages/web/package.json
COPY deploy/docker/entrypoint.sh ./deploy/docker/entrypoint.sh
# node:22-slim 已经把 uid/gid 1000 给了 node 用户，再指定 1000 会让 groupadd 失败；同时清除 Windows 克隆可能引入的 CR。
RUN sed -i 's/\r$//' /app/deploy/docker/entrypoint.sh \
 && chmod +x /app/deploy/docker/entrypoint.sh \
 && groupadd roundtable && useradd -m -g roundtable roundtable \
 && mkdir -p /data /workspaces && chown -R roundtable:roundtable /data /workspaces /app /home/roundtable
USER roundtable
VOLUME ["/data", "/workspaces", "/home/roundtable"]
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD curl -fsS http://127.0.0.1:8787/api/health || exit 1
ENTRYPOINT ["/app/deploy/docker/entrypoint.sh"]
CMD ["--mode", "server", "--host", "0.0.0.0", "--port", "8787"]
