#!/bin/sh
set -eu

# 首次挂载 /home/roundtable 空卷时自动配置默认 Git 身份与安全目录，避免编码 agent 创建提交或 worktree 操作失败
if ! git config --global user.name >/dev/null 2>&1; then
  git config --global user.name "${GIT_AUTHOR_NAME:-Roundtable Agent}"
fi
if ! git config --global user.email >/dev/null 2>&1; then
  git config --global user.email "${GIT_AUTHOR_EMAIL:-roundtable@localhost}"
fi
if ! git config --global --get-all safe.directory | grep -Fxq '*'; then
  git config --global --add safe.directory '*'
fi

exec npx tsx packages/server/bin/roundtable-server.ts "$@"
