# T26：前端 —— 审阅视图与进度标签

你在 roundtable 单仓的一个 git worktree 里工作（分支 `codex/T26`）。先在仓库根目录 `npm install`。前端 `packages/web`（React 19 + Vite + TS + zustand + CSS Modules + react-router v7）。**先读现有代码**，特别是 T22 做的 `src/stores/tasks.ts` 与任务面板组件（任务卡片上已有"审阅"占位按钮、"继续"输入框），沿用其写法与样式变量。

## 产品背景

任务跑完进入"待审阅"（`needs_review`）。用户在**审阅视图**里看改动（按文件的 unified diff、agent 总结、失败原因），然后三选一：**合并**到主分支、**丢弃**（打保留标签后删分支）、**继续**（追加指令续跑）。合并冲突时不自动解决，提示冲突文件。**进度标签**汇总本房间任务状态，"生成摘要"把一段中文进度贴回房间作为系统消息，摘要下面可以"以此开下一轮"讨论。

## 接口契约（已实现）

| 方法 路径 | 说明 |
|---|---|
| `GET /api/tasks/:id/diff` → `{ files: { status: 'A'\|'M'\|'D'\|'R'\|…, path }[], patch: string, stat: { files, insertions, deletions }, truncated: boolean }` | 任务执行中 → 409 `task_running`；原地执行的任务 files 为空、patch 为空 |
| `POST /api/tasks/:id/merge` → `{ task, sha }` | 主目录有未提交改动 → 409 `workspace_dirty`；冲突 → 409 `{ code: 'merge_conflict', message, files: string[] }`，任务仍 `needs_review`；状态不对 → 409 `not_reviewable` |
| `POST /api/tasks/:id/discard` → `{ task, note?: string }` | `note` 在原地执行时说明无法自动回退 |
| `POST /api/tasks/:id/continue { instruction }` → Task | T22 已接 |
| `POST /api/rooms/:id/digest` → 201 `{ message, canStartNextTurn: boolean }` | 生成进度摘要并作为 `kind: 'digest'` 的系统消息贴进房间；WS 同时推 `engine:message` |
| `POST /api/rooms/:id/engine/start` → 202 | 开下一轮（已有） |
| `GET /api/rooms/:id/tasks`、WS `task:status` | 已有 |

`Task` 新增两个可选字段：`mergeSha`（合并 commit）、`discardTag`（保留标签名）。

## 要做的

### 审阅视图

- 任务卡片的"审阅"按钮（`needs_review` 或 `failed` 且有 worktree 时可用）打开**覆盖中栏的全屏面板**（不是弹窗；有关闭按钮回到讨论室）。
- 顶部：任务标题、状态徽标、执行者、时长、改动统计、agent 总结（Markdown，可折叠）、失败原因（有则红框）、"查看事件流"（展开 T22 的事件列表）。
- 主体左右两栏：左侧文件列表（状态字母 + 路径，点击定位）；右侧 **unified diff 着色渲染**：自己按行前缀着色（`+` 绿底、`-` 红底、`@@` 灰色 hunk 头、`diff --git` 文件头加粗并作为锚点），等宽字体，长行横向滚动，`truncated` 时底部提示"diff 太长已截断"。不引第三方 diff 库。
- 原地执行（`inPlace`）的任务：主体显示一段说明"该任务在没有 git 隔离的目录里原地执行，改动已经在工作区里，无法在这里查看差异"，合并按钮文案改为"标记为已合并"，丢弃按钮禁用并说明。
- 底部动作条：**合并**（成功 toast 带 sha 前 8 位并关闭面板）、**丢弃**（先确认对话框，说明会打保留标签；成功后关闭）、**继续**（输入框 + 提交，成功后关闭并切到任务标签看它重新运行）。409 的三种 code 分别给出清楚的中文提示：`workspace_dirty` → "主工作目录有未提交改动，请先在你的 git 工具里提交或暂存"；`merge_conflict` → 列出冲突文件，提示"请在主目录手动处理冲突后再试"，面板保持打开；`not_reviewable` → 刷新任务状态。

### 进度标签（右栏抽屉第三个标签，T22 留了占位）

- 状态汇总：一行小卡片按状态计数（排队、执行中、待审阅、已合并、失败、人工待办…），点计数筛选下方列表。
- 任务列表（精简版：标题、状态、更新时间），点标题跳到任务标签对应卡片。
- "生成摘要"按钮：`POST /digest`，成功后 toast 并把摘要消息滚动到讨论室末尾（它会经 WS 出现在消息流里，`kind: 'digest'` 的样式 T13 已有）。
- 讨论室里 `kind: 'digest'` 的消息底部加一个"以此开下一轮"按钮（房间 idle/ended 时可用）：调 `engine/start`。
- 历史摘要列表：从消息流里筛 `kind: 'digest'` 的消息，倒序，显示时间与前 80 字，点击滚到该消息。

### 状态管理

复用 `src/stores/tasks.ts`；新增 `reviewDiff` 缓存（按 taskId，打开面板时拉，`task:status` 变化时失效）。

## 验收（你自己做，写进总结）

- 根目录 `npm run typecheck`、`npm test`（给 diff 着色函数写 3 个纯函数测试：文件头识别、增删行分类、hunk 头）、`npm -w @roundtable/web run build` 通过。
- 后端跑起来（`npx tsx packages/server/bin/roundtable-server.ts --mode server --port 8787 --data-dir .tmp-data`），造一个绑定了临时 git 仓库的房间，入队一条 `executor: 'codex'` 的任务（本机 Codex 可用，会真跑 1–2 分钟；如果它 failed，按失败卡片流程验证），任务待审阅后在浏览器里：打开审阅视图看 diff → 点"继续"追加一句指令观察它重跑 → 再次待审阅后点"合并"，用 `git -C <仓库> log --oneline -3` 确认主分支有 merge commit → 进度标签"生成摘要" → 讨论室出现摘要消息 → 点"以此开下一轮"看到房间开始（模型端点不可用时说明卡在哪）。跑完删 `.tmp-data`。

## 约束

- 只改 `packages/web/**`。不改后端、不改 core。不引新运行时依赖。
- 不要 `git commit`。文案中文、注释中文。最后三到五句总结。
