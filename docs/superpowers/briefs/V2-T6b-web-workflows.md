# V2-T6b：前端工作流页与运行记录

你在 roundtable 单仓的一个 git worktree 里工作（分支 `codex/V2-T6b`），依赖已装好（缺 `node_modules` 就在仓库根目录 `npm install`）。前端 `packages/web`（React 19 + Vite + zustand + CSS Modules + react-router v7，`node:test` 测 store，测试在 `packages/web/tests/*.test.ts`）。公司范围请求一律用 `companyPath()` 做前缀。

## 背景

v0.2 设计文档 `docs/superpowers/specs/2026-09-30-roundtable-v0.2-design.md` 第 9 节：每家公司可以有多条工作流（触发 → 开会 → 提取 → 派发门 → 等任务 → 审阅门 → 通知 → 摘要）。后端已实现（同一分支）；运行在后台推进，界面靠轮询接口与 WS 事件刷新。

**先读**：`src/pages/KnowledgePage.tsx` + `src/stores/knowledge.ts`（列表页与 store 写法）、`src/pages/PluginsPage.tsx`（预置目录 `/api/plugins/catalog` 的用法，若已合入）、`src/components/ActionItemsPanel.tsx`（派发确认在哪）、`src/components/TasksPanel.tsx`（任务审阅入口）、`src/pages/HomePage.tsx`（侧栏、`onBatch`）。

## 接口契约（后端已按此实现；公司范围路径都在 `${companyPath()}` 下）

```ts
type WorkflowTrigger = { kind: 'manual' } | { kind: 'schedule'; cron: string; timezone: string }
type WorkflowSteps = {
  meeting: { templateId: string; topicTemplate: string; mode?: 'moderator' | 'round_robin'; budget?: Budget; workspacePath?: string; roomId?: string }
  extract: { enabled: true }
  enqueue: { mode: 'confirm' | 'auto'; autoFilter?: { priorities?: ('high'|'medium'|'low')[]; executors?: string[]; maxTasks?: number }; secrets?: string[] }
  review: { mode: 'manual' | 'auto_merge_sandbox'; autoMergeWhen?: { exitCode0: true; maxFiles?: number; requireTestsCommand?: string } }
  notify?: { channelId: string; on: ('waiting_approval' | 'waiting_input' | 'done' | 'failed')[] }
  digest: { enabled: boolean; startNextTurn?: boolean }
}
type Workflow = { id: string; companyId: string; name: string; description: string; trigger: WorkflowTrigger; steps: WorkflowSteps; enabled: boolean; createdAt: string; updatedAt: string }
type WorkflowRunStatus = 'running' | 'waiting_approval' | 'waiting_input' | 'done' | 'failed' | 'cancelled'
type WorkflowPhase = 'meeting' | 'extract' | 'enqueue' | 'tasks' | 'review' | 'digest' | 'done'
type WorkflowRun = { id: string; workflowId: string; workflowName: string; startedAt: string; endedAt?: string; status: WorkflowRunStatus; phase: WorkflowPhase; roomId: string; turnId?: string; sessionId?: string; taskIds: string[]; input?: string; error?: string; log: string[] }
```
- `GET    /workflows` → `{ workflows: Workflow[] }`
- `POST   /workflows` `Omit<Workflow, 'id'|'companyId'|'createdAt'|'updatedAt'>` → `201 Workflow`
- `POST   /workflows/from-preset` `{ source: string; name: string }` → `201 Workflow`（预置目录来自 `GET /api/plugins/catalog` 的 `workflowPresets: [{ source, name, description, trigger }]`）
- `GET    /workflows/cron?expr=<cron>&tz=<时区>` → `{ valid: boolean; next?: string; description: string }`
- `GET    /workflows/:id` / `PUT /workflows/:id`（`{ name?, description?, trigger?, steps?（整体替换）, enabled? }`）/ `DELETE /workflows/:id` → `{ ok: true }`
- `POST   /workflows/:id/run` `{ input?: string }` → `202 WorkflowRun`；同一工作流有未结束的运行时 `409 { code: 'conflict' }`
- `GET    /workflows/runs` → `{ runs: WorkflowRun[] }`（全公司，新的在前）；`GET /workflows/:id/runs` → 该工作流的
- `GET    /workflows/runs/:runId` → `WorkflowRun`
- `POST   /workflows/runs/:runId/continue` → `WorkflowRun`（只在 `waiting_approval` 时可用：派发门 → 收集你已派发的任务继续；审阅门 → 所有任务处理完后进摘要；否则 409）
- `POST   /workflows/runs/:runId/cancel` → `WorkflowRun`
- WebSocket：`{ type: 'workflow:run', companyId, run: WorkflowRun }`，运行记录每次变化都发（无 `roomId`，所有连接都收到）。
- 通知渠道列表：目前没有单独接口；`notify.channelId` 让用户手填（提示形如 `plugin:<插件>:<渠道>`），下一版补接口。

## 要产出

### 类型（`src/api/types.ts`）
上面的 Workflow / WorkflowRun 相关类型。

### `src/stores/workflows.ts`
`{ workflows, runs, loading, error, load(), create(input), createFromPreset(source, name), update(id, patch), remove(id), run(id, input?), continueRun(runId), cancelRun(runId), applyEvents(events), reset() }`；`applyEvents` 处理 `workflow:run`（按 id 替换或插入，按 `startedAt` 倒序）；切公司时 `reset()`（`company.ts` 的 `clearCompanyData`）。

### 工作流页 `src/pages/WorkflowsPage.tsx`（+ `.module.css`），路由 `workflows`，侧栏"工作流"
- 顶部：`从预置新建` 下拉（目录来自 `/api/plugins/catalog`，显示 `名称（来源）`）+ `新建空白工作流`。
- 列表：名称、描述、触发（手动 / `每周一 09:00` 之类的 `description`，来自 cron 预览接口）、启用开关、最近一次运行状态徽标、"运行"（弹输入框 `{{input}}`，可留空）、"编辑"、"删除"（`window.confirm`）。
- 编辑表单（抽屉或独立区域）：名称、描述、启用；触发：手动 / 定时（cron 输入框，失焦后调用 cron 预览接口显示 `description` 与下一次触发时间，非法时红字）；会议：团队模板下拉（`useRoundtableStore` 的 templates）、议题模板 textarea（提示可用占位符 `{{date}} {{company}} {{input}} {{lastDigest}}`）、工作区路径、可选"复用房间"下拉（rooms）、模式；派发：`confirm` / `auto`，auto 时可填优先级多选、最多任务数、需要的密钥多选（`useSecretsStore`）；审阅：手动 / 沙箱自动合并（最多文件数、测试命令）；通知：渠道 id + 触发时机多选；摘要：开启、完成后开下一轮。保存即 `PUT`（steps 整体提交）。
- 运行记录区（页面下半或独立标签）：表格 → 工作流名、开始时间、状态徽标（进行中 / 等你确认 / 等你回答 / 已完成 / 失败 / 已取消）、阶段（会议 / 提取 / 派发 / 等任务 / 审阅 / 摘要 / 完成）、房间链接（`/rooms/:roomId`）、动作：`waiting_approval` 时显示"我已处理，继续"（`continue`）；进行中或等待时显示"取消"；点开一行展开 `log` 与 `error`。
- 空态一句话说明工作流是什么。

### 房间页提示
房间详情（`RoomDetails.tsx`）里，若该房间属于某个未结束的运行（`runs` 里 `roomId` 匹配且状态为等待），显示一条横幅："这个房间由工作流「X」驱动，正在等你确认/回答；处理完后回到工作流页点继续"。

### WS
`HomePage` 的 `onBatch` 把 `workflow:run` 事件喂给 `useWorkflowsStore.getState().applyEvents`。

### 测试
- `tests/workflows.test.ts`：`load()`；`applyEvents` 插入 / 替换 / 排序；`run()` 请求体与 202 后插入；`continueRun()` 替换；`remove()`；`reset()`。

## 验收

仓库根目录 `npm run typecheck` 无输出、`npm test` 全绿、`npm -w @roundtable/web run build` 成功。

## 约束

- 只改 `packages/web`。不改 server / core。不引新依赖。
- 不要 `git commit`。中文注释与文案。
- 结束时三到五句总结：改了哪些文件、测试数、契约里有没有你觉得不对或不够的地方。
