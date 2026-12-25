# Roundtable v0.5 实施计划

日期：2026-12-03
依据：`docs/superpowers/specs/2026-12-03-roundtable-v0.5-design.md`
主线：`app-v1`（遵守「一个功能一个分支，完成后 `--no-ff` 合回 `app-v1`」规范）

## 分支与里程碑

| 里程碑 | 分支 | 内容 | 状态 |
|---|---|---|---|
| M1 公司总控台 | `v5/dashboard` | `GET /api/companies/:cid/overview` 服务端聚合接口、`DashboardPage`（待你拍板 Inbox、运行中态势、近期会议结论、模板快捷开会、WS 实时刷新）、前后端单测 | 已合入 `app-v1` |
| M2 纪要导出与全局搜索 | `v5/export-search` | `renderRoomMarkdown` 与 `/rooms/:id/export`、`searchCompanyHistory` 与 `/search`、讨论室一键导出 `.md` 纪要、侧栏 `Ctrl+K` 全局搜索弹窗、前后端单测 | 已合入 `app-v1` |
| M3 讨论室附加工作区文件 | `v5/workspace-files` | 工作区安全文件扫描与读取（`realpath` 防越界、禁 `.env`/私钥/二进制、长度护栏）、`/rooms/:id/workspace/files` 与 `attach` 接口、`RoomPage` 附加文件选择器、单测 | 已合入 `app-v1` |
| M4 公司导出与跨端迁移 | `v5/company-bundle` | `exportCompanyBundle` / `importCompanyBundle`（含档案/团队/记忆/工作流自动轮换令牌/MCP/知识源/房间历史，不裸出密钥并返回 `requiredSecrets`）、`/companies/:cid/export` 与 `/companies/import`、`CompaniesPage` 导入导出 UI、全仓浏览器端到端验收 | 已合入 `app-v1` |

## 进度记录

- 2026-12-03：v0.5 设计与实施计划成文，开始按 M1 → M2 → M3 → M4 顺序逐分支推进。
- 2026-12-03：`v5/dashboard`、`v5/export-search`、`v5/workspace-files`、`v5/company-bundle` 全部实现并通过单测与类型检查，逐一 `--no-ff` 合入 `app-v1`。
