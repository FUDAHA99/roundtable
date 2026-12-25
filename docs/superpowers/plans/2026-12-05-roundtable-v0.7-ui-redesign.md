# Roundtable v0.7 UI 与交互重设计实施计划

日期：2026-12-05  
依据：`docs/superpowers/specs/2026-12-05-roundtable-v0.7-ui-redesign.md`  
主线：`app-v1`（遵守「一个功能一个分支，完成后 `--no-ff` 合回 `app-v1`」规范）

## 分支与里程碑

| 里程碑 | 分支 | 内容 | 状态 |
|---|---|---|---|
| M1 全局设计系统焕新 | `v7/design-tokens` | `tokens.css` 浅深双色板与阴影圆角尺度升级、`Button`/`Input`/`Select`/`Tabs`/`Panel`/`StatusBadge`/`Dialog` 精工化改造 | 已合入 `app-v1` |
| M2 可折叠侧栏与设置中心 | `v7/shell-navigation` | 可折叠侧栏、显式 `Ctrl+K` 搜索条、导航精简、`SettingsHubLayout` 整合 7 个配置子页 | 已合入 `app-v1` |
| M3 圆桌席位与悬浮输入舱 | `v7/room-experience` | 讨论室在座岗位实时状态席位条（点击直插 `@`）、高辨识收敛/提问卡片、一体化悬浮输入舱 | 已合入 `app-v1` |
| M4 分屏审阅与总控台升级 | `v7/workspace-and-dashboard` | 宽幅房间工作台、桌面端「分屏对照 / 全宽」代码审阅切换、总控台快捷模板开会与工单化 Inbox、双主题多视口验收 | 已合入 `app-v1` |

## 进度记录

- 2026-12-05：完成 UI/UX 痛点诊断与方向确认，开始按 M1 → M2 → M3 → M4 逐分支推进。
- 2026-12-05：`v7/design-tokens`、`v7/shell-navigation`、`v7/room-experience`、`v7/workspace-and-dashboard` 全部完成并通过全仓测试与构建，逐一 `--no-ff` 合入 `app-v1`。
