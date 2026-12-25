# T13：前端 —— 公司档案、团队、房间、讨论室

你在 roundtable 单仓的一个 git worktree 里工作（分支 `codex/T13`）。先在仓库根目录 `npm install`。前端在 `packages/web`（React 19 + Vite + TS + zustand + CSS Modules + react-router v7，T5 已建好骨架：`api/client.ts`、`api/ws.ts`、`stores/`、`pages/`、三栏布局 `HomePage.tsx`、`styles/tokens.css`）。**先读一遍现有前端代码**，沿用它的写法。后端在 `packages/server`，接口已实现（见下），开发时 Vite 已把 `/api` 和 `/ws` 代理到 `http://127.0.0.1:8787`。

## 产品背景

Roundtable 是"一人公司"的会议室：用户维护一页**公司档案**；**岗位**（Persona）是公司里的人（称呼、职位、部门、职责、关注点、风格、决策权、默认执行者）；**团队模板**是一组岗位加主持人与拍板人；**房间**有议题、阵容、模式（主持人调度 / 固定轮转）、预算，开一轮讨论后岗位逐个流式发言，用户可以随时插话、暂停、要求收敛、结束。全部文案中文。

## 接口契约（已实现，同源 Cookie 会话，错误 `{ code, message }`）

类型（与后端 zod 一致）：

```ts
type Department = 'management'|'product'|'engineering'|'design'|'quality'|'growth'|'operations'|'finance_legal'|'external'
// 中文：管理 产品 技术 设计 质量 增长 运营 财务法务 外部
type Persona = { id, name, title, department: Department, responsibilities: string[], concerns: string[], style: string,
  authority: 'decide'|'advise'|'execute', defaultExecutor?: 'claude'|'codex'|'opencode'|'human', systemPrompt?: string,
  model?: string, temperature?: number, createdAt, updatedAt }
type TeamTemplate = { id, name, description, personaIds: string[], moderatorPersonaId?, deciderPersonaId?, mode: 'moderator'|'round_robin', budget: Budget, builtin: boolean, createdAt, updatedAt }
type Budget = { maxSteps: number, maxStepsPerPersona: number, rounds: number, maxTokens?: number, contextChars: number }
type RoomStatus = 'idle'|'running'|'paused'|'converging'|'extracting'|'ended'
type Room = { id, title, topic, personaIds: string[], moderatorPersonaId?, deciderPersonaId?, mode, budget: Budget, status: RoomStatus,
  workspace?: { path: string, isGit: boolean }, currentTurnId?: string, createdAt, updatedAt }
type Message = { id, roomId, turnId?, seq: number, senderType: 'user'|'persona'|'moderator'|'system', senderId?, senderName, content,
  createdAt, model?, usage?: { prompt, completion }, kind?: 'digest'|'convergence'|'failed_step'|'moderator_question' }
type Turn = { id, roomId, startedAt, endedAt?, endReason?: 'converged'|'budget'|'user_stop'|'error', steps, moderatorCalls, tokens, sessionId? }
```

| 方法 路径 | 说明 |
|---|---|
| `GET /api/company` → `{ text }`；`PUT /api/company { text }` | 公司档案（Markdown 文本） |
| `GET /api/personas` → `{ personas }`；`POST /api/personas`（Persona 去掉 id/时间戳）→ 201 Persona；`GET/PUT/DELETE /api/personas/:id`（PUT 传部分字段） | 岗位 |
| `GET /api/templates` → `{ templates }`；`POST /api/templates`（去掉 id/时间戳/builtin）→ 201；`PUT/DELETE /api/templates/:id` | 团队模板；预置的 `builtin: true`，也允许改和删 |
| `GET /api/rooms` → `{ rooms }`（按更新时间倒序）；`POST /api/rooms { title, topic?, templateId?, personaIds?, moderatorPersonaId?, deciderPersonaId?, mode?, budget?(部分) }` → 201 Room；`GET /api/rooms/:id`；`PUT /api/rooms/:id`（部分字段；`moderatorPersonaId: null` 表示清空）；`DELETE /api/rooms/:id` | 讨论进行中改阵容/模式或删房间 → 409 `room_running` |
| `POST /api/rooms/:id/workspace { path }` → `{ workspace: { path, isGit } }`；`{ path: null }` 解绑；目录不存在 400 `workspace_not_found` | 工作区绑定（本任务只做输入路径 + 显示 isGit） |
| `GET /api/rooms/:id/messages?afterSeq=0&limit=` → `{ messages }` | 按 seq 升序 |
| `GET /api/rooms/:id/turns` → `{ turns }` | |
| `POST /api/rooms/:id/engine/start` → 202 `{ ok, turnId }`；409 `room_running`；400 `empty_roster` | 开一轮 |
| `POST /api/rooms/:id/engine/{pause,resume,stop,converge}` → `{ ok }`；没在跑 409 `room_not_running` | |
| `POST /api/rooms/:id/engine/interject { text }` → 201 `{ message }` | 插话；主持人在等用户回答时会自动继续 |

WebSocket（T5 已封装 `connectWs()`，订阅 `roomId`）事件都在 `{ type: 'batch', events: [...] }` 里：

- `engine:delta { roomId, messageId, senderId?, senderName, text }` —— 正在生成的发言增量（同一 messageId 多次）
- `engine:message { roomId, message }` —— 一条消息落盘（用户插话、岗位发言完成、系统消息）；此时把对应 messageId 的流式草稿替换成它
- `engine:status { roomId, status }`
- `engine:turn_end { roomId, turn }`
- `engine:error { roomId, error }` —— 显示为一条淡色提示，不打断

## 要做的页面

### 批 A：公司档案、岗位库、团队模板、新建房间

1. **公司档案页**（左栏底部入口）：一个大文本框 + 保存；说明文字"每场会议所有岗位都会读到这页"。
2. **团队页**（左栏"团队"入口），两个标签：
   - **岗位**：按部门分组的卡片列表（部门中文名做分组标题），卡片显示称呼、职位、决策权徽标（拍板 / 建议 / 执行）、默认执行者；点开右侧编辑表单：称呼、职位、部门下拉、职责（多行，一行一条）、关注点（多行）、风格、决策权、默认执行者、可选的模型覆盖与温度、"整体覆盖系统提示词"折叠区；新增 / 删除（删除要确认）。
   - **团队模板**：列表卡片（名称、描述、阵容头像色块、主持与拍板名字、模式），编辑：名称、描述、勾选阵容并拖动或上下箭头排序、主持人下拉（限阵容内）、拍板人下拉、模式、预算（折叠）；新增 / 删除。
3. **新建房间对话框**（左栏"新建房间"按钮）：标题、议题（多行）、选模板（下拉，选后自动填阵容/主持/拍板/模式/预算，可改）、阵容勾选、主持人、拍板人、模式、预算折叠、工作区路径（可空）。创建后进入该房间。
4. **左栏房间列表**：状态圆点（灰 idle/ended，绿 running，黄 paused，蓝 converging/extracting），标题，最后更新时间；选中态；右键或悬浮显示删除（确认）。

### 批 B：讨论室（中栏）

5. **工具条**：议题（省略号截断，悬浮全文）；模式与预算摘要（"轮转 · 2 轮" / "主持人 · 最多 24 步"）；按钮按状态启用：idle/ended → 开始；running → 暂停、要求收敛、结束；paused → 继续、结束；converging/extracting → 只显示状态；工作区名与 git 标记（有则显示，无则显示"未绑定工作区"）。
6. **消息流**：按 seq 升序；每条：岗位色块头像（按 senderId 稳定取色）、称呼、职位（从岗位表查）、时间、内容（Markdown 渲染：段落、列表、粗体、行内代码即可，自己写一个小渲染或用极简正则，不引 markdown 库）；用户消息靠右浅底；`system` 消息居中小字；`kind: 'convergence'` 卡片式加"收敛陈述"标签；`kind: 'failed_step'` 灰色斜体；`kind: 'moderator_question'` 带"主持人提问，请回复"标签；正在生成的消息末尾闪烁光标。自动滚到底，用户上滑时停止自动滚并显示"回到底部"。历史用 `GET messages` 一次拉完（第一版不分页），之后靠 WS 增量；重连后用最大 seq 作 `afterSeq` 补拉。
7. **输入框**：多行，回车发送、Shift+回车换行；running 时下方一行小字"下一位发言前会读到"；paused 且最后一条是主持人提问时提示"回复后会自动继续"。
8. **状态提示**：`engine:error` 以淡色条显示 5 秒；`turn_end` 后在消息流末尾显示一行"本轮结束：收敛 / 预算用尽 / 已结束 / 出错，N 步，约 M token"。

## 验收（你自己做，写进总结）

- 根目录 `npm run typecheck` 通过；`npm -w @roundtable/web run build` 通过。
- 后端跑起来：`npx tsx packages/server/bin/roundtable-server.ts --mode server --port 8787 --data-dir .tmp-data`（首次启动会自动导入 14 个岗位和 5 个模板）；前端 `npm -w @roundtable/web run dev`；浏览器里：设密码 → 设置页填端点 `http://localhost:20128/v1`、发现模型、默认模型选 `ocg/glm-5.3` → 写公司档案 → 团队页看到 14 个岗位按部门分组、改一个岗位的风格并保存 → 从"上线前检查"模板新建房间，阵容只留 3 个岗位、预算 rounds 1 → 开始，看到流式发言逐字出现、插一句话、等到本轮结束看到收敛陈述。把每一步结果写进总结；模型端点不可用时说明卡在哪。跑完删 `.tmp-data`。

## 约束

- 只改 `packages/web/**`。不改后端、不改 core。
- 不引新运行时依赖（Markdown 自己写极简版）。
- 不要 `git commit`。
- 组件小而平，文案中文，注释中文。最后三到五句总结。
