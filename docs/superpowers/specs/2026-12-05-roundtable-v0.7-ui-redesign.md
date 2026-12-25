# Roundtable v0.7 UI 与交互重设计规范

日期：2026-12-05  
定位：**现代精工工作台（Linear / Cursor 风格）** —— 细腻微边框、高信噪比紧凑排版、清晰表面层次与顺滑工作流。

## 1. 核心痛点与设计原则

1. **降噪提纯（Visual Denoising）**：弃用旧版高对比粗灰控件外框（`#818C99`）与 `40px` 臃肿表单高度，改用柔和微边框（浅色 `#D0D5DD` / 深色 `#303744`）、细腻表面层级差（`--bg` → `--surface` → `--surface-raised`）与 `28px / 34px` 精工控件尺寸。
2. **导航减负（Sidebar De-cluttering）**：左侧栏提供桌面端一键折叠能力、显式顶部全局搜索触发条（`Ctrl+K`），仅保留 5 个高频业务模块与弹性房间列表；将分散的 7 个低频配置页（通用模型、公司档案、管理公司、密钥、MCP、群聊、插件）整合进带顶部横向标签的「设置与连接中心」，同时 100% 保持原路由 URL 向后兼容。
3. **强化「圆桌在场感」（Table Presence）**：讨论室头部内嵌在座岗位席位状态条（标示主持/拍板角标、流式发言脉冲高亮、点击席位直接 `@点名`），并将底部表单升级为一体化圆角悬浮输入舱（Unified Composer）。
4. **打通「讨论 ↔ 审阅」分屏动线（Split Review & Quick Launch）**：拓宽右侧工作面板，审阅代码支持在「分屏对照（保留左侧讨论上下文）」与「全宽专注审阅」间一键切换；首屏总控台加入常用团队模板一键快捷开会条。

---

## 2. 分模块方案

### M1：全局设计系统焕新（`v7/design-tokens`）
- 重构 `packages/web/src/styles/tokens.css`：全新的 Crisp Slate（浅色）与 Obsidian Dark（深色）显式色板（不使用 `light-dark()` 以规避 Chromium 动态切主题失效问题），新增 `--border-strong`、`--sidebar-bg`、`--shadow-xs`、`--shadow-sm`、`--radius-xl`，保留既有契约别名。
- 升级 `Button`、`Input`、`Select`、`Textarea`、`Tabs`（分段胶囊控件）、`Panel`、`StatusBadge`、`Dialog`、`PageHeader`、`EmptyState`。

### M2：精简可折叠侧栏 + 统一设置中心（`v7/shell-navigation`）
- 重构 `HomePage.tsx` 与 `Layout.module.css`：支持桌面侧栏收起/展开（快捷键与按钮双入口）、顶部搜索按钮条、房间列表独立滚动不挤占底栏、底栏紧凑单行工具条。
- 新建 `SettingsHubLayout.tsx` 并在 `router.tsx` 包裹 `/settings`、`/company`、`/companies`、`/secrets`、`/mcp`、`/bridge`、`/plugins`。

### M3：讨论室圆桌席位与悬浮输入舱（`v7/room-experience`）
- 重构 `RoomPage.tsx` 与 `RoomPage.module.css`：
  - 新增圆桌席位条（显示在座岗位、主持/拍板标识、发言中动态光环、点击直插 `@岗位`）；
  - 重塑消息卡片（区分普通发言、高辨识度收敛结论卡、琥珀色主持人提问卡、紧凑用户气泡）；
  - 重塑底部一体化圆角输入舱（内嵌工具栏与焦点光环）。

### M4：分屏审阅动线 + 首屏总控台高密度升级（`v7/workspace-and-dashboard`）
- `RoomDetails.tsx`：拓宽工作面板至 `388px`，将低频「房间设置」收进紧凑折叠卡，突出行动项与任务流转。
- `HomePage.tsx` & `ReviewPanel.tsx`：桌面端审阅面板支持「分屏对照 / 全宽审阅」一键切换，边看讨论决议边审 Diff 与跑验证。
- `DashboardPage.tsx`：新增团队模板快捷开会入口条、带语义色标的高密度指标卡（含直达用量账本）与紧凑待拍板工单列表。
