# Roundtable v0.6 实施计划

日期：2026-12-04  
依据：`docs/superpowers/specs/2026-12-04-roundtable-v0.6-design.md`  
主线：`app-v1`（遵守「一个功能一个分支，完成后 `--no-ff` 合回 `app-v1`」规范）

## 分支与里程碑

| 里程碑 | 分支 | 内容 | 状态 |
|---|---|---|---|
| M1 讨论室点名插话 | `v6/mention-speak` | `mentions.ts` 点名解析与待回应队列、`RoomEngine` 优先发言调度、`RoomPage` `@` 岗位补全菜单与快捷按钮、前后端单测 | 已合入 `app-v1` |
| M2 审阅台验证与续跑 | `v6/review-verify` | `verifyTaskWorktree` 隔离目录安全命令执行（超时杀进程树 + 环境净化）、`POST /tasks/:id/verify`、`ReviewPanel` 验证栏与一键带错续跑、单测 | 已合入 `app-v1` |
| M3 托盘常驻与系统通知 | `v6/tray-notifications` | `Settings` 新增 `desktop` 配置与设置页开关、`Broadcaster.subscribe`、Electron `Tray` 常驻与原生 `Notification`、Web 后台通知、单测 | 已合入 `app-v1` |
| M4 公司用量账本 | `v6/usage-analytics` | `computeCompanyUsage` 多维聚合、`GET /companies/:cid/usage`、`UsagePage`（`/usage`）四维排行榜、全仓浏览器端到端验收 | 已合入 `app-v1` |

## 进度记录

- 2026-12-04：v0.6 设计规范与实施计划成文，开始按 M1 → M2 → M3 → M4 顺序逐分支推进。
- 2026-12-04：`v6/mention-speak`、`v6/review-verify`、`v6/tray-notifications`、`v6/usage-analytics` 全部完成并通过类型检查与单测，逐一 `--no-ff` 合入 `app-v1`。
