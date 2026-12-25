# V2-T1b：前端多公司（公司 store、切换器、管理页、请求前缀、事件过滤）

你在 roundtable 单仓的一个 git worktree 里工作（分支 `codex/V2-T1b`），依赖已装好（缺 `node_modules` 就在仓库根目录 `npm install`）。前端 `packages/web`（React 19 + Vite + zustand + CSS Modules + react-router v7，`node:test` 测 store，测试在 `packages/web/tests/*.test.ts`）。这个包之前的页面与 store 全是 Codex 写的，风格照旧。

## 背景

v0.2 让一台机器上跑多家"一人公司"（设计文档 `docs/superpowers/specs/2026-09-30-roundtable-v0.2-design.md` 第 4 节）。**后端正在另一条分支同步改**，你按下面的接口契约写前端；服务端此刻还没有这些接口，所以只靠 typecheck、store 测试和 `vite build` 验收，不要试图起服务对接。

**先读**：`packages/web/src/api/client.ts`、`src/api/types.ts`、`src/app/router.tsx`、`src/stores/{roundtable,tasks,discussion,session}.ts`、`src/pages/HomePage.tsx`（头部与 WS 订阅逻辑）、`tests/roundtable.test.ts`（测试写法）。

## 接口契约（后端将严格按此实现）

```ts
type Company = { id: string; name: string; slug: string; createdAt: string; updatedAt: string }
```
- `GET  /api/companies` → `{ companies: Company[] }`（按 createdAt 升序）
- `POST /api/companies` `{ name }` → `201 Company`（后端会给新公司导入预置岗位与模板）
- `GET  /api/companies/:cid` → `Company`
- `PUT  /api/companies/:cid` `{ name }` → `Company`
- `DELETE /api/companies/:cid` 请求体 `{ confirmName }` → `204`；名字不符 `400 { code: 'confirm_mismatch' }`；只剩一家 `409 { code: 'last_company' }`；不存在 `404 { code: 'company_not_found' }`
- **公司范围接口全部搬到 `/api/companies/:cid/` 前缀下**，路径其余部分不变：`/personas`、`/personas/:id`、`/templates`、`/templates/:id`、`/rooms`、`/rooms/:id`、`/rooms/:id/{workspace,messages,turns,engine/*,digest,tasks,sessions,sessions/:sid,extract}`、`/tasks/:id`、`/tasks/:id/{diff,merge,discard,continue,cancel,retry,done,runs/:runId/events}`。
- 例外改名：原 `GET/PUT /api/company`（公司档案）→ `GET/PUT /api/companies/:cid/profile`，形状不变 `{ text }`。
- 全局接口不变：`/api/auth/*`、`/api/settings`、`/api/llm/*`、`/api/executors`、`/api/health`。
- WebSocket：订阅消息不变 `{ type: 'subscribe', roomId }`；**每条房间事件多一个 `companyId: string`**。客户端丢弃 `companyId` 存在且不等于当前公司的事件。

## 要产出

### `src/api/types.ts`
加 `Company` 类型。

### `src/stores/company.ts`
```ts
type CompanyState = {
  companies: Company[]
  currentId: string | null
  loaded: boolean
  /** 拉列表；currentId 优先取 localStorage['rt.companyId']，不在列表里则取第一家；列表为空时 currentId 为 null */
  load(): Promise<void>
  /** 切换：写 localStorage，清空 roundtable / discussion / tasks 三个 store 里按公司缓存的数据 */
  select(id: string): void
  create(name: string): Promise<Company>       // 创建后自动 select
  rename(id: string, name: string): Promise<Company>
  remove(id: string, confirmName: string): Promise<void>  // 删的是当前公司时切到列表里的第一家
}
export const useCompanyStore: UseBoundStore<StoreApi<CompanyState>>
/** 当前公司的接口前缀，例如 `/api/companies/abc`；没有当前公司时抛 Error('尚未选择公司') */
export function companyPath(): string
```

### 请求前缀
所有公司范围请求改为 `${companyPath()}/...`：`stores/roundtable.ts`（personas / templates / rooms）、`stores/discussion.ts`、`stores/tasks.ts`（含 `/api/tasks/...` 的四处）、`components/{NewRoomDialog,PersonaEditor,TemplateEditor,ProgressPanel,RoomDetails}.tsx`、`pages/{CompanyPage,HomePage,RoomPage,WizardPage}.tsx`（CompanyPage 与 WizardPage 里的 `/api/company` 改为 `${companyPath()}/profile`）。全局接口不动。

### 路由与加载
- `router.tsx` 的 `rootLoader`：认证通过后 `await useCompanyStore.getState().load()`，再做向导判断（向导仍写当前公司的档案）。
- 新路由 `companies` → `CompaniesPage`（放在 `HomePage` 的子路由里，与 `company`、`team` 并列）。

### 切换器
`HomePage` 头部左上角加公司切换器：一个 `<select>`（或按钮 + 列表，任选一种简单实现）列出所有公司，当前公司选中；改变时调用 `select(id)`、`navigate('/')`、重新加载房间 / 岗位 / 模板；末尾一项"管理公司…"跳 `/companies`。切换后 WS 订阅要跟着新房间列表走（现有 `syncSubscriptions` 逻辑应能覆盖，核实一下）。

### 事件过滤
`HomePage` 的 `onBatch` 处理器里，先过滤掉 `companyId` 存在且不等于 `useCompanyStore.getState().currentId` 的事件。

### `src/pages/CompaniesPage.tsx`（+ `.module.css`）
列表（名称、创建时间、当前标记）；新建（输入名称，回车或按钮）；重命名（行内编辑）；删除：点"删除"展开一行要求输入公司名称确认，名称一致才可提交；只剩一家时删除按钮禁用并提示"至少保留一家公司"。错误用现有 `describeError` 与 Toast 风格显示。

### 测试 `tests/company.test.ts`
用现有测试里替换 `globalThis.fetch` 的办法：
- `load()`：localStorage 有合法 id 时选它；无或不合法时选第一家；空列表 currentId 为 null，`companyPath()` 抛错。
- `select()` 写 localStorage 并清空 roundtable store 的 rooms / personas / templates。
- `remove()` 当前公司 → currentId 变为剩下的第一家；请求体含 `confirmName`。
- `companyPath()` 形如 `/api/companies/<encodeURIComponent(id)>`。
- `tests/api.test.ts` 或其他若断言了旧路径，一并更新。

node:test 环境没有 `localStorage`：在测试里给 `globalThis.localStorage` 挂一个简单的内存实现；store 代码里访问 localStorage 要 try/catch 包住以防不可用。

## 验收

仓库根目录 `npm run typecheck` 无输出、`npm test` 全绿、`npm -w @roundtable/web run build` 成功。

## 约束

- 只改 `packages/web`。不改 server / core。不引新依赖。
- 不要 `git commit`。中文注释与文案。
- 结束时三到五句总结：改了哪些文件、测试数、契约里有没有你觉得不对或不够的地方。
