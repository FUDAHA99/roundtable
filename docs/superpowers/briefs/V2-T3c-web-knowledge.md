# V2-T3c：前端知识库页、检索测试、引用资料展示

你在 roundtable 单仓的一个 git worktree 里工作（分支 `codex/V2-T3c`），依赖已装好（缺 `node_modules` 就在仓库根目录 `npm install`）。前端 `packages/web`（React 19 + Vite + zustand + CSS Modules + react-router v7，`node:test` 测 store，测试在 `packages/web/tests/*.test.ts`）。多公司已经落地：所有公司范围请求用 `companyPath()`（`src/stores/company.ts`）做前缀。

## 背景

v0.2 给每家公司挂知识库（设计文档 `docs/superpowers/specs/2026-09-30-roundtable-v0.2-design.md` 第 7 节）：来源有文件夹 / 网址 / 文本 / 过往会议四种，后台索引，检索结果注入岗位发言与任务说明。**后端正在同一条功能分支上由另一个任务实现**，你按下面的契约写前端，只靠 typecheck、store 测试和 `vite build` 验收。

**先读**：`src/stores/company.ts`、`src/stores/roundtable.ts`、`src/pages/TeamPage.tsx`（列表 + 编辑页的样子，照它的风格）、`src/pages/HomePage.tsx`（侧栏链接、WS `onBatch` 处理）、`src/components/RoomDetails.tsx` 与 `src/pages/RoomPage.tsx`（消息气泡与任务卡片在哪渲染）、`tests/roundtable.test.ts`。

## 接口契约（后端严格按此实现；所有路径都在 `${companyPath()}` 之下）

```ts
type KnowledgeSourceKind = 'folder' | 'url' | 'text' | 'meetings'
type KnowledgeSource = {
  id: string
  kind: KnowledgeSourceKind
  name: string
  folder?: { path: string; include: string[]; exclude: string[] }
  url?: { href: string; fetchedAt?: string }
  text?: { content: string }
  enabled: boolean
  /** 正在后台索引 */
  indexing: boolean
  lastIndexedAt?: string
  chunkCount: number
  error?: string
  createdAt: string
  updatedAt: string
}
type KnowledgeHit = { chunkId: string; sourceId: string; sourceName: string; headingPath: string[]; startLine: number; endLine: number; text: string; score: number }
type KnowledgeStatus = { chunkCount: number; indexing: string[] /* 正在索引的来源 id */; lastIndexedAt?: string; embeddings: boolean }
/** 消息与任务上的引用（后端在注入时写入） */
type KnowledgeRef = { chunkId: string; sourceId: string; sourceName: string; heading: string }
```
- `GET    /knowledge/sources` → `{ sources: KnowledgeSource[] }`（内置的 `meetings` 来源永远在，且排最前）
- `POST   /knowledge/sources` `{ kind: 'folder'|'url'|'text', name, folder?, url?: { href }, text?: { content }, enabled? }` → `201 KnowledgeSource`（后端随即开始索引）
- `GET    /knowledge/sources/:id` → `KnowledgeSource`
- `PUT    /knowledge/sources/:id` `{ name?, enabled?, folder?, url?, text? }` → `KnowledgeSource`（内容变了会重新索引）
- `DELETE /knowledge/sources/:id` → `{ ok: true }`；删 `meetings` → `409 { code: 'builtin_source' }`
- `POST   /knowledge/sources/:id/reindex` → `202 { ok: true }`
- `POST   /knowledge/reindex` → `202 { ok: true }`（全部）
- `GET    /knowledge/search?q=<词>&limit=6` → `{ hits: KnowledgeHit[] }`
- `GET    /knowledge/status` → `KnowledgeStatus`
- `GET    /knowledge/chunks/:chunkId` → `{ chunk: { id, sourceId, headingPath, startLine, endLine, text }, sourceName }`；不存在 404
- WebSocket 事件（带 `companyId`，无 `roomId`，所有连接都会收到）：`{ type: 'knowledge:source', companyId, source: KnowledgeSource }`，来源新建 / 修改 / 删除（删除时 `source.deleted: true`）/ 索引开始 / 索引结束都发。
- `Message` 与 `Task` 类型各多一个可选字段 `refs?: KnowledgeRef[]`。

## 要产出

### `src/api/types.ts`
加上面五个类型；`Message` 与 `Task` 加 `refs?: KnowledgeRef[]`。

### `src/stores/knowledge.ts`
```ts
type KnowledgeState = {
  sources: KnowledgeSource[]
  status: KnowledgeStatus | null
  loading: boolean
  error: string
  load(): Promise<void>                       // sources + status
  create(input): Promise<KnowledgeSource>
  update(id, patch): Promise<KnowledgeSource>
  remove(id): Promise<void>
  reindex(id?: string): Promise<void>
  search(q: string, limit?: number): Promise<KnowledgeHit[]>
  applyEvents(events: ServerEvent[]): void    // 处理 knowledge:source（含 deleted）
  reset(): void                               // 切公司时清空（在 company.ts 的 clearCompanyData 里调用）
}
```

### `src/pages/KnowledgePage.tsx`（+ `.module.css`），路由 `knowledge`，侧栏在"团队 / 公司档案"旁加"知识库"
- 顶部状态条：总块数、正在索引的来源数、"全部重建索引"按钮。
- 来源列表：类型徽标（文件夹 / 网址 / 文本 / 过往会议）、名称、启用开关、块数、上次索引时间、错误（红字）、索引中转圈；每行"重建索引"、"编辑"、"删除"（删除要 `window.confirm`；`meetings` 行没有删除与编辑内容，只能启停）。
- 新建 / 编辑表单（同一个组件，抽屉或内联皆可）：类型选择只在新建时可改；文件夹：路径、包含 glob（多行）、排除 glob（多行）；网址：href；文本：多行内容（≤ 1 MB 前端提示）。
- 检索测试框：输入词、回车 → 列出命中：来源名 · 标题路径 · 行号 · 分数（两位小数）· 文本前 300 字。
- 空态：一句话说明四种来源。

### 引用资料展示
- 消息气泡（岗位发言）下方若 `message.refs?.length`，显示小字"引用了 N 条资料"，点开列出 `heading · sourceName`；再点某条，向 `/knowledge/chunks/:chunkId` 取全文，弹出或内联展示（可复用现有 Markdown 组件）。
- 任务卡片（TasksPanel / ReviewPanel 任意一处即可）同样显示"引用了 N 条资料"。
- 没有 `refs` 的消息与任务界面完全不变。

### WS 接线
`HomePage` 的 `onBatch` 里把 `knowledge:source` 事件喂给 `useKnowledgeStore.getState().applyEvents`（已有的公司过滤之后）。`company.ts` 的 `clearCompanyData` 里调用 `useKnowledgeStore.getState().reset()`。

### 测试 `tests/knowledge.test.ts`
- `load()` 合并 sources 与 status。
- `applyEvents`：新来源插入、已有来源更新（按 `updatedAt` 新的覆盖旧的）、`deleted` 移除、无关事件忽略。
- `search()` 请求路径含编码后的 q 与 limit。
- `remove()` 从列表移除。

## 验收

仓库根目录 `npm run typecheck` 无输出、`npm test` 全绿、`npm -w @roundtable/web run build` 成功。

## 约束

- 只改 `packages/web`。不改 server / core。不引新依赖。
- 不要 `git commit`。中文注释与文案。
- 结束时三到五句总结：改了哪些文件、测试数、契约里有没有你觉得不对或不够的地方。
