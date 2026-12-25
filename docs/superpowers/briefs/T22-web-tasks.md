# T22：前端 —— 行动项面板与任务面板

你在 roundtable 单仓的一个 git worktree 里工作（分支 `codex/T22`）。先在仓库根目录 `npm install`。前端 `packages/web`（React 19 + Vite + TS + zustand + CSS Modules + react-router v7）。**先读现有代码**：`src/api/types.ts`、`src/api/client.ts`、`src/api/ws.ts`、`src/stores/*.ts`、`src/pages/RoomPage.tsx`、`src/components/RoomDetails.tsx`、`src/components/Markdown.tsx`，沿用其写法与样式变量。

## 产品背景

一轮讨论结束后后端自动提取行动项（`session:extracted` 事件）。用户在**行动项面板**里勾选、改描述、选执行者与权限档，点"加入执行队列"变成任务；任务在工作区的独立 git 分支上由本机的编码 agent（Codex / Claude Code / OpenCode）执行，事件流实时推送；非工程任务是**人工待办**。任务跑完进入"待审阅"（审阅视图在下一任务做，本任务只放"审阅"按钮占位并跳到任务卡片展开）。

## 接口契约（已实现）

类型：

```ts
type RoomExtract = { roomId, turnId, sessionId, summary, decisions: string[], disagreements: string[], open_questions: string[],
  action_items: Array<{ id, title, description, rationale, owner_role, priority: 'high'|'medium'|'low', ownerPersonaId?: string }>, model, extracted_at }
type TaskStatus = 'queued'|'running'|'needs_review'|'merged'|'discarded'|'failed'|'cancelled'|'todo'|'done'
type Task = { id, roomId, sessionId?, sourceItemId?, title, description, acceptance?, ownerPersonaId?, executor: 'claude'|'codex'|'opencode'|'human',
  model?, policy: 'sandbox'|'full', status: TaskStatus, branch?, worktreePath?, inPlace: boolean, runs: string[],
  result?: { summary, diffStat: { files, insertions, deletions }, changedFiles: string[], exitCode: number|null, durationMs, tokens?, error? },
  createdAt, updatedAt, startedAt?, finishedAt? }
type RunEvent = { seq, at, type: 'text'|'tool_use'|'tool_result'|'result'|'error'|'raw', text?, tool?, input?, output?, partial? }
type Run = { id, taskId, executor, command, startedAt, finishedAt?, exitCode?, agentSessionId?, eventCount }
type ExecutorInfo = { id: 'claude'|'codex'|'opencode', found, path?, version?, loggedIn?, error? }
```

| 方法 路径 | 说明 |
|---|---|
| `GET /api/rooms/:id/sessions` → `{ sessions: RoomExtract[], extracting: boolean }` | 最新在前 |
| `GET /api/rooms/:id/sessions/:sessionId` → RoomExtract | |
| `POST /api/rooms/:id/extract { turnId? }` → 202 | 手动重提取；结果走 WS |
| `GET /api/rooms/:id/tasks` → `{ tasks }` | 按创建时间升序 |
| `POST /api/rooms/:id/tasks { items: TaskDraft[] }` → 201 `{ tasks }`；`TaskDraft = { sessionId?, sourceItemId?, title, description?, acceptance?, ownerPersonaId?, executor, model?, policy? }`；房间没绑工作区且含非人工任务 → 400 `workspace_required` | 入队 |
| `GET /api/tasks/:id` → Task | |
| `POST /api/tasks/:id/cancel` / `retry` / `done` → Task；状态不允许 → 409 | |
| `POST /api/tasks/:id/continue { instruction }` → Task | 续跑（本任务只放按钮，弹一个输入框） |
| `GET /api/tasks/:id/runs/:runId/events?afterSeq=` → `{ run, events }` | |
| `GET /api/executors` → `{ executors: ExecutorInfo[] }` | 设置页已有 store，可复用 |
| `GET /api/personas` | 岗位表，已有 store |

WebSocket 事件（订阅 roomId 后在 `batch.events` 里）：`session:extracted { roomId, turnId, sessionId, extract }`、`session:extract_failed { roomId, turnId, error }`、`engine:status { roomId, status }`（含 `extracting`）、`task:status { roomId, task }`、`task:event { roomId, taskId, runId, event }`。

## 要做的

右栏抽屉（`RoomDetails.tsx` 现在是占位）改成三个标签：**行动项**、**任务**、**进度**（进度标签本任务只放占位文字"下一步做"）。

### 行动项标签

- 顶部：最近一次提取的时间与摘要（可折叠看决议 / 分歧 / 待定）；"重新提取"按钮（调 `POST /extract`，`extracting` 时禁用并显示转圈）；有多次会话时下拉切换。
- 行动项列表：每条一张卡片：勾选框（默认**不勾**，设计文档定的）、优先级徽标、标题（可编辑）、描述（可编辑多行，默认提取的 description + 一行"验收标准："若有 rationale 则显示为灰字"为什么："）、归属岗位（下拉，默认 `ownerPersonaId`，显示称呼·职位）、执行者（下拉：human 显示"人工待办"，其余按 `GET /api/executors` 里 `found` 的三家，默认取归属岗位的 `defaultExecutor`，找不到默认 codex）、权限档（sandbox / full 两个单选，默认 sandbox）。
- 底部按钮"加入执行队列（N）"：把勾选的卡片转成 `TaskDraft[]`（`sessionId`、`sourceItemId`、标题、描述、`acceptance`、归属、执行者、权限档）POST 到 `/tasks`。房间没绑工作区且勾了非人工任务时按钮禁用并提示"先在房间设置里绑定工作区"。成功后取消勾选、toast、并切到"任务"标签。按钮上方固定一行说明："任务会在工作区的独立分支上执行，改动合并前不会碰到主分支。"
- 已经入队过的行动项（存在 `sourceItemId` 相同的任务）在卡片右上角显示"已入队 · <状态>"，勾选框禁用。

### 任务标签

- 两组：**执行任务**（非 human）与**人工待办**（human）。
- 执行任务卡片：状态徽标（颜色：queued 灰、running 蓝闪、needs_review 橙、merged 绿、discarded/cancelled 灰、failed 红）、标题、执行者与权限档、时长（running 时实时计时）、改动统计（`+n/-m · k 个文件`）、`inPlace` 时红色"无隔离"标记。展开后：agent 总结（Markdown）、失败原因、**事件流**（按 seq；`text` 正常段落，`tool_use` 折叠一行"🔧 工具 · input"，`tool_result` 缩进灰色可展开，`error` 红色，`raw` 等宽小字）；运行中时事件实时追加并自动滚到底；打开卡片时用 `GET .../events` 拉全量，之后靠 `task:event` 增量；多次运行（`runs.length > 1`）用小标签切换。按钮：running → 取消；failed/cancelled → 重试；needs_review → "审阅"（占位：toast "审阅视图下一步做"）与"继续"（弹输入框 → `POST /continue`）。
- 人工待办：勾选框（勾上即 `POST /done`，变灰划线），标题，归属岗位。
- 房间未绑定工作区时任务标签顶部一条提示。

### 状态管理

新建 `src/stores/tasks.ts`（zustand）：按 roomId 存 `sessions`、`tasks`、`eventsByRun`；订阅 WS：`session:extracted` 插入到 sessions 开头；`task:status` upsert；`task:event` 追加到对应 run（去重按 seq）。房间切换时拉取 `/sessions` 与 `/tasks`。

## 验收（你自己做，写进总结）

- 根目录 `npm run typecheck` 与 `npm test` 通过（web 已有 9 个 store 测试，给 tasks store 加 3–5 个：`session:extracted` 插入、`task:status` upsert、`task:event` 按 seq 去重与顺序）。
- `npm -w @roundtable/web run build` 通过。
- 后端 `npx tsx packages/server/bin/roundtable-server.ts --mode server --port 8787 --data-dir .tmp-data` 起来后，用接口造数据（`POST /api/rooms`、`POST /api/rooms/:id/workspace` 绑到一个临时 git 目录、`POST /api/rooms/:id/tasks` 入队一条 `executor: 'human'` 和一条 `executor: 'codex'`——如果本机 codex 不可用它会记 failed，正好看失败卡片），在浏览器里看任务标签的卡片、勾掉人工待办、展开失败卡片看原因。行动项标签可用一段真讨论（模板"上线前检查"，阵容 3 人，`rounds 1`）跑出来验证；模型端点不可用时说明卡在哪。跑完删 `.tmp-data`。

## 约束

- 只改 `packages/web/**`。不改后端、不改 core。不引新运行时依赖。
- 不要 `git commit`。文案中文、注释中文、组件小而平。最后三到五句总结。
