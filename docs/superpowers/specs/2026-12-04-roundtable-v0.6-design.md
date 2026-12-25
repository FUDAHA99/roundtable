# Roundtable v0.6 设计规范

日期：2026-12-04  
状态：已确认（M1–M4 全量纳入）

## 1. 背景与目标

`v0.5.0` 完成了公司总控台、会议纪要导出与全局检索、工作区文件安全投喂及公司迁移包。进入高频日常使用后，独立开发者与一人公司主要面临四处体验断点：

1. **开会插话缺少定向点名**：用户在讨论中补充想法时，无法像真实会议一样直接 `@某岗位` 让其下一步立刻表态（尤其在固定轮转模式下需等待整轮顺序）。
2. **合并代码前缺少就地验证闭环**：任务进入 `needs_review` 后，审阅面板只能肉眼看 diff，若要跑单测或类型检查仍需手工切终端进入 `.roundtable/worktrees/<branch>`。
3. **桌面端关窗即断联、后台缺提醒**：Windows 桌面版关闭窗口会直接终止内嵌后端，导致定时工作流与飞书/企微长连接中断；挂在后台跑讨论与任务时，遇到待回答/待审阅事项缺少系统级通知唤醒。
4. **模型与执行者 Token 消耗不可见**：消息与任务早已落盘 `usage` / `tokens`，但缺少按模型、岗位、房间与执行者维度的成本账本。

v0.6 围绕以上四点交付四个正交模块。

---

## 2. 模块设计

### 2.1 M1：讨论室 `@岗位` 点名插话与优先调度（`v6/mention-speak`）

- **点名识别（`packages/core/src/engine/mentions.ts`）**：
  - 先剥离围栏代码块（避免源码中的 `@decorator` 或 `@scope/pkg` 误判），再按在座阵容（`roster`）各岗位的 `name` 与 `title`（长词优先）扫描 `@<称呼|职位>`，按出现顺序返回去重后的被点名岗位列表。
  - **无状态待回应队列**：给定当前轮次 `history`，定位最新一条用户发言 `lastUserMsg`；提取其中点名的在座岗位，剔除在 `lastUserMsg` 之后已发言过的岗位及已达 `maxStepsPerPersona` 上限的岗位，返回首位待回应岗位。
- **引擎集成（`packages/core/src/engine/room-engine.ts`）**：
  - 在 `loop()` 每步调用常规调度器前（若未请求立即收敛 `convergeRequested`），先检查是否存在待回应的被 `@` 岗位；若有，直接生成 `{ kind: 'speak', personaId, instruction, viaModerator: false }`（不额外消耗主持人 LLM 调用步数），待所有被点名岗位依次回应完毕后自动恢复主持人或轮转调度。
- **前端体验（`RoomPage.tsx`）**：
  - 输入框支持键入 `@` 自动浮出在座岗位候选条（支持方向键、`Enter`/`Tab` 选中补全与鼠标点击），并在工具头提供快捷 `@点名` 按钮。

### 2.2 M2：审阅台一键运行验证与报错续跑（`v6/review-verify`）

- **验证执行器（`packages/core/src/review/verify.ts`）**：
  - 在隔离分支目录 `task.worktreePath` 下通过 `scrubEnv` 净化环境变量后执行用户指定的验证命令（如 `npm test`、`npm run typecheck`）。
  - 内置超时保护（默认 120 秒，范围 5–600 秒，超时强制结束进程树并返回 `timedOut: true`）与输出尾部截断（上限 24,000 字符）。
- **接口（`POST /api/companies/:cid/tasks/:id/verify`）**：
  - 请求体 `{ command: string, timeoutSec?: number }`；任务运行中返 `409 task_running`，非隔离任务（`inPlace` 或无 `worktreePath`）返 `400`；返回 `{ ok, command, exitCode, durationMs, timedOut, output, ranAt }`。
- **前端体验（`ReviewPanel.tsx`）**：
  - 在审阅面板提供验证命令输入栏与常用快捷预设（`npm test` / `npm run typecheck` / `npm run build`，按公司记忆上次命令），展示退出码、耗时与终端输出；若未通过，支持一键「将报错发给执行者续跑修复」。

### 2.3 M3：桌面端系统托盘常驻与待拍板原生通知（`v6/tray-notifications`）

- **设置项扩展（`packages/server/src/settings.ts` & `SettingsPage.tsx`）**：
  - `SettingsSchema` 新增 `desktop: { closeToTray: boolean (默认 true), notifications: boolean (默认 true) }`。
- **广播监听钩子（`packages/server/src/ws.ts`）**：
  - `Broadcaster` 新增进程内订阅方法 `subscribe(listener: (event: ServerEvent) => void): () => void`，供桌面壳主进程零网络开销监听事件。
- **Electron 托盘与通知（`apps/desktop/src/main/index.ts`）**：
  - 创建系统托盘 `Tray` 与右键菜单（打开圆桌、后台状态、退出圆桌）；当 `closeToTray` 开启时，点击窗口关闭按钮改为 `mainWindow.hide()` 驻留托盘，确保定时工作流与群聊长连接不断线。
  - 当开启 `notifications` 且窗口隐藏或失焦时，对主持人提问（`moderator_question`）、任务跃迁至 `needs_input` / `needs_review`、群聊外发 `pending_approval`、工作流 `waiting_approval` / `waiting_input` 发送系统原生通知（按事件键去重防抖），点击通知唤醒窗口。
  - Web 端（服务器模式）在页面后台且已获浏览器 Notification 授权时同步触发浏览器通知。

### 2.4 M4：公司 Token 与模型用量账本（`v6/usage-analytics`）

- **聚合引擎（`packages/core/src/store/usage-stats.ts`）**：
  - 支持时间范围过滤（`7` 天 / `30` 天 / 全部），扫描公司下所有房间的 `turns`、`messages` 与 `tasks`，汇总总 Token、Prompt/Completion 拆分，以及 `byModel`、`byPersona`、`byExecutor`、`byRoom` 四维排行榜。
- **接口与界面（`GET /api/companies/:cid/usage` & `UsagePage.tsx`）**：
  - 新增侧栏「公司 → 用量账本」（`/usage`），提供时间范围切换、四项核心指标卡与四维占比条形榜。
