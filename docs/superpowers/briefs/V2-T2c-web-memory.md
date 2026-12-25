# V2-T2c：前端岗位记忆标签、记忆开关、前情提要展示

你在 roundtable 单仓的一个 git worktree 里工作（分支 `codex/V2-T2c`），依赖已装好（缺 `node_modules` 就在仓库根目录 `npm install`）。前端 `packages/web`（React 19 + Vite + zustand + CSS Modules + react-router v7，`node:test` 测 store，测试在 `packages/web/tests/*.test.ts`）。公司范围请求一律用 `companyPath()`（`src/stores/company.ts`）做前缀。

## 背景

v0.2 设计文档 `docs/superpowers/specs/2026-09-30-roundtable-v0.2-design.md` 第 5、6 节。后端已经实现（同一分支）：
- **滚动摘要**：会议历史超出预算时，早期发言被折成"前情提要"，存在房间下；界面要能看到当前这轮的前情提要。
- **岗位备忘**：每轮结束后系统给发过言的岗位提炼 1–3 条备忘，存成 Markdown 列表；用户可以看、改、清空；公司级开关可关掉这个功能。

**先读**：`src/components/PersonaEditor.tsx`（岗位编辑器，要加一个标签页）、`src/pages/TeamPage.tsx`、`src/pages/RoomPage.tsx`（消息列表在哪渲染）、`src/stores/discussion.ts`（房间的 WS 事件如何进 store）、`src/pages/HomePage.tsx`（`onBatch`）、`src/stores/knowledge.ts` 与 `tests/knowledge.test.ts`（store 与测试写法）。

## 接口契约（后端已按此实现；公司范围路径都在 `${companyPath()}` 下）

```ts
type TurnSummary = { roomId: string; turnId: string; upToSeq: number; text: string /* Markdown，两节：## 已定 / ## 未定 */; updatedAt: string; model?: string }
type CompanySettings = { memory: { personaNotes: boolean } }
```
- `GET    /personas/:id/memory` → `{ text: string }`（Markdown；空串表示没有）
- `PUT    /personas/:id/memory` `{ text }` → `{ text }`（传空串等于清空）
- `DELETE /personas/:id/memory` → `{ ok: true }`
- `GET    /settings` → `CompanySettings`
- `PUT    /settings` `{ memory?: { personaNotes?: boolean } }` → `CompanySettings`
- `GET    /rooms/:id/summaries` → `{ summaries: TurnSummary[] }`（按 updatedAt 升序；一轮最多一条）
- WebSocket 事件（带 `roomId` 与 `companyId`）：`{ type: 'engine:summary', roomId, turnId, summary: TurnSummary }`，前情提要每次更新都发。
- 备忘文件格式（只读展示时可以用得上）：每条一行 `- [YYYY-MM-DD · 房间名] 内容`，文件开头可能有一段 `> 早期备忘总结…`。

## 要产出

### 类型
`src/api/types.ts` 加 `TurnSummary`、`CompanySettings`。

### 岗位记忆标签（`src/components/PersonaEditor.tsx`）
编辑器加"记忆"标签页（与现有的资料表单并列切换）：
- 打开时 `GET /personas/:id/memory`；显示为可编辑的 textarea（等宽字体），下方"保存"、"清空"（`window.confirm`）；只有已存在的岗位才有这一页（新建岗位时隐藏）。
- 顶部一句说明："每场会结束后系统会替这个岗位记下 1–3 条心得，开会时按议题挑几条给它看。你可以直接改。"
- 条目数统计（按 `- [` 开头的行数）。

### 公司级开关（`src/pages/TeamPage.tsx` 顶部或岗位列表上方）
一个开关"会后自动提炼岗位备忘"，读写 `GET/PUT /settings` 的 `memory.personaNotes`。新建 `src/stores/companySettings.ts`：`{ settings, loading, load(), update(patch), reset() }`，切公司时 `reset()`（在 `company.ts` 的 `clearCompanyData` 里调用）。

### 前情提要（`src/pages/RoomPage.tsx`）
- 房间打开时 `GET /rooms/:id/summaries`，取 `turnId === room.currentTurnId` 的那条；消息列表上方（固定位置，不随消息滚动）显示一张可折叠卡片："前情提要（覆盖到第 N 条发言）· 更新于 时间"，展开显示 Markdown 正文；默认折叠，只显示第一节的第一行做预览。
- `engine:summary` 事件到达时更新卡片（当前轮的才更新）。
- 没有提要时不渲染任何东西。
- store：放进 `src/stores/discussion.ts`（每个房间一个 `summary?: TurnSummary`）或新建 `src/stores/summaries.ts`，任选，注释说明。

### 测试
- `tests/companySettings.test.ts`：`load()`、`update()` 请求体与合并、`reset()`。
- `tests/discussion.test.ts` 或新文件：`engine:summary` 事件更新当前房间的提要；别的房间的事件不影响；`GET /summaries` 结果按 currentTurnId 选取。

## 验收

仓库根目录 `npm run typecheck` 无输出、`npm test` 全绿、`npm -w @roundtable/web run build` 成功。

## 约束

- 只改 `packages/web`。不改 server / core。不引新依赖。
- 不要 `git commit`。中文注释与文案。
- 结束时三到五句总结：改了哪些文件、测试数、契约里有没有你觉得不对或不够的地方。
