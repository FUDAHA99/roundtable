# V2-T4d：前端求助回答、公司密钥页、MCP 工具页

你在 roundtable 单仓的一个 git worktree 里工作（分支 `codex/V2-T4d`），依赖已装好（缺 `node_modules` 就在仓库根目录 `npm install`）。前端 `packages/web`（React 19 + Vite + zustand + CSS Modules + react-router v7，`node:test` 测 store，测试在 `packages/web/tests/*.test.ts`）。公司范围请求一律用 `companyPath()`（`src/stores/company.ts`）做前缀；知识库页（`src/pages/KnowledgePage.tsx`、`src/stores/knowledge.ts`）是最近一次同类任务的成品，风格照它。

## 背景

v0.2 设计文档 `docs/superpowers/specs/2026-09-30-roundtable-v0.2-design.md` 第 8 节：
- **执行中求助**：agent 缺信息时按协议停下提问，任务进入 `needs_input`，用户回答后续跑。
- **公司密钥库**：按公司存密钥，任务声明需要哪些，后端以环境变量注入 agent，界面只写不读。
- **MCP 工具清单**：按公司维护，起 agent 时传给各家 CLI。

**后端正在同一条功能分支由另一个任务实现**，你按下面契约写前端，只靠 typecheck、store 测试和 `vite build` 验收。

**先读**：`src/api/types.ts`、`src/stores/tasks.ts`、`src/components/TasksPanel.tsx`（任务卡、ContinueDialog）、`src/components/ActionItemsPanel.tsx`（派发行动项的表单）、`src/pages/KnowledgePage.tsx` + `src/stores/knowledge.ts`（列表页与 store 的写法）、`src/pages/HomePage.tsx`（侧栏链接与 `onBatch`）、`tests/knowledge.test.ts`。

## 接口契约（后端严格按此实现；公司范围路径都在 `${companyPath()}` 下）

### 求助
- `TaskStatus` 多一个 `'needs_input'`；`TaskResult` 多一个可选 `questions?: string`（agent 提出的问题原文，Markdown）。
- `POST /tasks/:id/answer` `{ answer: string }` → `Task`（状态回到 `queued`，随后 `running`，同一 worktree 与 agent 会话续跑）；任务不在 `needs_input` 时 `409 { code: 'answer_failed' }`。
- 任务状态变化仍走已有的 `task:status` 事件。

### 密钥
- `GET    /secrets` → `{ secrets: Array<{ name: string; updatedAt: string }> }`（永不返回值）
- `PUT    /secrets/:name` `{ value: string }` → `{ name, updatedAt }`；`name` 须匹配 `^[A-Z][A-Z0-9_]{0,63}$`，`value` 1–10000 字，否则 `400 { code: 'invalid_input' }`
- `DELETE /secrets/:name` → `{ ok: true }`；不存在 `404`
- `TaskDraft` / `Task` 多一个可选 `secrets?: string[]`（要注入的密钥名）。

### MCP
```ts
type McpServer = {
  id: string; name: string; command: string; args: string[]
  /** 值可以写 "$secret:NAME" 引用公司密钥 */
  env: Record<string, string>
  enabled: boolean
  source?: { kind: 'builtin' } | { kind: 'plugin'; pluginId: string }
  createdAt: string; updatedAt: string
}
```
- `GET    /mcp` → `{ servers: McpServer[] }`
- `POST   /mcp` `{ name, command, args?, env?, enabled? }` → `201 McpServer`
- `PUT    /mcp/:id` `{ name?, command?, args?, env?, enabled? }` → `McpServer`
- `DELETE /mcp/:id` → `{ ok: true }`；`source.kind === 'plugin'` 的条目不可删（`409 { code: 'plugin_managed' }`），只能启停。

## 要产出

### 类型（`src/api/types.ts`）
`TaskStatus` 加 `needs_input`、`TaskResult.questions?`、`TaskDraft.secrets?`、新增 `McpServer`、`SecretMeta = { name; updatedAt }`。`statusLabels`（若任务状态有文案表）加"等待回答"。

### 求助回答（`src/stores/tasks.ts` + `src/components/TasksPanel.tsx`）
- store 加 `answer(task, answer): Promise<Task>`，请求 `POST ${companyPath()}/tasks/:id/answer`，成功后按已有 `acceptResponse` 逻辑合并。
- 任务卡：状态为 `needs_input` 时显示醒目的"等待你的回答"标记；卡片展开区渲染 `result.questions`（复用现有 Markdown 组件）；下面一个 textarea + "回答并继续"按钮；提交中禁用；错误用现有方式显示。
- 房间侧栏或任务面板标题处，若有 `needs_input` 的任务，显示"N 个任务等你回答"。

### 派发时选密钥（`src/components/ActionItemsPanel.tsx`）
派发表单里加一个可折叠的"需要的密钥"多选（勾选框列出 `useSecretsStore` 里的名字），选中的名字进 `TaskDraft.secrets`；没有任何密钥时不显示这一块。

### 密钥页 `src/pages/SecretsPage.tsx`（+ `.module.css`），路由 `secrets`，侧栏"密钥"
- `src/stores/secrets.ts`：`{ secrets, loading, error, load(), set(name, value), remove(name), reset() }`（切公司时在 `company.ts` 的 `clearCompanyData` 里调用 `reset()`）。
- 列表：名称、更新时间、"更新值"（展开一个 password 输入）、"删除"（`window.confirm`）。
- 新建表单：名称（自动转大写，实时校验正则并提示）、值（`type="password"`，可切换显示）。
- 页顶一句说明："密钥只写不读；任务运行时按名字以环境变量注入，提示词里只出现名字。"

### MCP 页 `src/pages/McpPage.tsx`（+ `.module.css`），路由 `mcp`，侧栏"工具"
- `src/stores/mcp.ts`：`{ servers, loading, error, load(), create(input), update(id, patch), remove(id), reset() }`。
- 列表：名称、命令 + 参数一行、启用开关、来源徽标（插件提供的显示"插件"且无删除按钮）、编辑、删除。
- 新建 / 编辑表单：名称、命令、参数（多行，一行一个）、环境变量（多行 `KEY=VALUE`，值可写 `$secret:NAME`；表单旁列出当前公司的密钥名供参考）。
- 页顶说明："这里登记的 MCP 服务器会在任务启动时交给执行者（Claude Code、Codex 已支持，其余待核实）。"

### WS
无新事件；`task:status` 已覆盖求助状态变化。

### 测试
- `tests/secrets.test.ts`：`load()`；`set()` 请求方法 PUT、路径含名字、请求体含 value；`remove()`；`reset()`。
- `tests/mcp.test.ts`：`load()`、`create()` 后插入、`update()` 替换、`remove()` 移除。
- `tests/tasks.test.ts`：加一条 `answer()` 的用例（路径、请求体、返回合并）。

## 验收

仓库根目录 `npm run typecheck` 无输出、`npm test` 全绿、`npm -w @roundtable/web run build` 成功。

## 约束

- 只改 `packages/web`。不改 server / core。不引新依赖。
- 不要 `git commit`。中文注释与文案。
- 结束时三到五句总结：改了哪些文件、测试数、契约里有没有你觉得不对或不够的地方。
