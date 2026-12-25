# roundtable-bridge 实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 一个 TypeScript 命令行工具，把一份多 agent 讨论记录（来自 qunica 或本地文件）提取成决议和行动项，经用户在终端确认后创建 Multica issue，并把 Multica 的执行进度拉回来作为下一场讨论的开场。

**Architecture:** 单个 Node 22 ESM 项目。`source/` 把 qunica REST 或本地 markdown/JSONL 统一成 `Transcript`；`extract/` 通过 9router（OpenAI 兼容端点）做一次 JSON 提取；`handoff/` 负责终端勾选和按"建 issue → 指派 → 改 todo"三步调用 `multica.exe`；`sync/` 按 since 游标拉状态、评论、执行日志，拼成摘要发回 qunica 或落盘。所有状态存在 `sessions/<日期>-<slug>/` 下的三个文件里，原子写入。Multica 适配层从 Korkyzer/multica-mcp（MIT）改造而来。

**Tech Stack:** Node ≥ 22、TypeScript 5（`tsx` 运行，`tsc --noEmit` 类型检查）、`openai` SDK（指向 9router）、`zod` v4、`node:test` + `node:assert/strict`、Node 内置 `readline` 与 `util.parseArgs`。

**设计文档：** `docs/superpowers/specs/2026-09-28-roundtable-bridge-design.md`

**已核实的外部事实（实现时不必再查）：**

- 已安装 `multica` v0.4.36，在 PATH 上，已登录云端。相关子命令与参数：
  - `multica issue create --title <t> --description-file <相对 cwd 的路径> --project <id> --priority <p> --status <s> --output json`（`--description-file` 必须在 cwd 内）
  - `multica issue assign <id> --to <name> --no-start --output json`
  - `multica issue status <id> <status>`（status 是 key：backlog/todo/in_progress/in_review/done/blocked/cancelled）
  - `multica issue get <id> --output json`
  - `multica issue comment list <issue-id> --since <RFC3339> --compact --output json`
  - `multica issue runs <issue-id> --output json`（默认全部历史，最新在前）
  - `multica issue run-messages <run-id> --issue <issue-id> --since <seq> --output json`
  - `multica workspace list --output json`（用作预检）
  - **注意（探测 R2，见 docs/probe-results.md）**：实际装的是 multica 0.6.0 而不是 0.4.36，且会话已过期，只跑通了 `issue create --help`。上面的 `--to` / `--no-start` / `--status` 尚未对 0.6.0 复核，Task 13 Step 4 手动跑之前先用 `--help` 确认。
- qunica（桌面版后端 `http://127.0.0.1:8765`，前缀 `/api/v2`，Bearer JWT）：
  - `POST /auth/login` body `{email, password}` → `{access_token, token_type}`
  - `GET /auth/me` → `{id, email, name}`
  - `GET /groups` → `GroupRead[]`（含 `id`, `name`）；`GET /groups/{id}` → `GroupRead`
  - `GET /groups/{id}/members` → `{user_id, display_name}[]`；`GET /agents` → `{id, name}[]`
  - `GET /groups/{id}/messages?limit=30[&before=<messageId>][&thread_id=<id>]` → `Message[]`，一页内按时间升序，`before` 传本页第一条的 `id` 翻更早的一页
  - `Message`: `{id, group_id, thread_id, sender_type: 'user'|'agent'|'system', sender_id, message_type, content, created_at, ...}`
  - `POST /groups/{id}/messages` body `{content, attachments: []}` → `{user_message, agent_replies, ...}`（会触发一轮 agent 调度）
- 9router：`http://localhost:20128/v1`，OpenAI 兼容，本地免密，模型名形如 `cc/claude-sonnet-4`。是否透传 `response_format` 未知（探测 R1）。
- zod v4：`z.record(键, 值)` 两个参数；错误美化用 `z.prettifyError(err)`；`safeParse` 返回 `{success, data | error}`。
- openai SDK：`new OpenAI({ baseURL, apiKey })`，`client.chat.completions.create({ model, messages, response_format: { type: 'json_object' } })`，文本在 `choices[0].message.content`。

---

## 文件结构

| 文件 | 职责 |
|---|---|
| `package.json`, `tsconfig.json` | 项目骨架 |
| `src/types.ts` | `Transcript` / `Extract` / `IssueState` 的 zod schema 与类型，全项目共用 |
| `src/store.ts` | 会话目录命名、原子写入、读写 `issues.json` |
| `src/llm.ts` | 9router 客户端：JSON 输出 + 降级解析 + 重试；`complete` 可注入 |
| `src/config.ts` | 读取并校验 `roundtable.config.json`，角色到 agent 的映射 |
| `src/multica/cli.ts` | 从 multica-mcp 改造的 `multica` 子进程运行器（bin、cwd、60s 超时） |
| `src/multica/types.ts` | multica JSON 输出的类型子集 |
| `src/source/types.ts` | `TranscriptSource` 接口 |
| `src/source/roles.ts` | 按发言人名字猜角色（human / moderator / agent），file 与 qunica 来源共用 |
| `src/source/file.ts` | markdown / JSONL 记录解析与渲染 |
| `src/source/qunica.ts` | 登录、分页拉消息、发消息 |
| `src/extract/extract.ts` | 提取提示词、调用、编号，初始化 `issues.json` |
| `src/handoff/create.ts` | 三步建 issue，失败可续做 |
| `src/handoff/review.ts` | 终端勾选/改标题/改指派，命令解析为纯函数 |
| `src/sync/pull.ts` | 拉 issue 状态、评论、runs、run-messages，算新游标 |
| `src/sync/digest.ts` | 纯模板拼摘要 |
| `src/sync/post.ts` | 摘要落盘并可选发回 qunica |
| `src/commands/extract.ts`, `handoff.ts`, `sync.ts` | 各命令的编排：预检 → 拉取 / 确认 → 写会话目录 |
| `src/cli.ts` | 三个子命令的入口 |
| `probes/*.mjs` | 三个风险探测脚本 |
| `test/*.test.ts`, `test/fixtures/` | 单元测试与夹具 |
| `THIRD_PARTY_NOTICES.md` | multica-mcp 的 MIT 声明 |
| `README.md` | 准备、配置、用法、已知限制 |

每个任务结束都要 `npm test` 全绿并提交。提交信息末尾带 `Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>`。所有命令在 `F:\roundtable` 下执行。

---

### Task 1: 项目骨架

**Files:**
- Create: `package.json`
- Create: `tsconfig.json`
- Create: `test/smoke.test.ts`
- Modify: `.gitignore`

- [ ] **Step 1: 写 package.json**

```json
{
  "name": "roundtable",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "engines": { "node": ">=22" },
  "scripts": {
    "bridge": "tsx src/cli.ts",
    "typecheck": "tsc --noEmit",
    "test": "node --import tsx --test \"test/**/*.test.ts\"",
    "probe:llm": "node probes/9router-json.mjs",
    "probe:multica": "node probes/multica-spawn.mjs",
    "probe:qunica": "node probes/qunica-api.mjs"
  },
  "dependencies": {
    "openai": "^6.0.0",
    "zod": "^4.0.0"
  },
  "devDependencies": {
    "@types/node": "^22.0.0",
    "tsx": "^4.20.0",
    "typescript": "^5.6.0"
  }
}
```

- [ ] **Step 2: 写 tsconfig.json**

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "noEmit": true,
    "types": ["node"]
  },
  "include": ["src", "test", "probes"]
}
```

注意：`NodeNext` 下相对导入必须带 `.js` 后缀，例如 `import { x } from './types.js'`。

- [ ] **Step 3: 补 .gitignore**

在文件末尾追加一行：

```
*.tmp
```

- [ ] **Step 4: 安装依赖**

Run: `npm install`
Expected: 输出 `added N packages`，生成 `node_modules/` 和 `package-lock.json`。

- [ ] **Step 5: 写冒烟测试**

`test/smoke.test.ts`:

```ts
import { test } from 'node:test'
import assert from 'node:assert/strict'

test('node:test 与 tsx 可用', () => {
  assert.equal(1 + 1, 2)
})
```

- [ ] **Step 6: 跑测试**

Run: `npm test`
Expected: `# pass 1`，`# fail 0`。

- [ ] **Step 7: 提交**

```bash
git add package.json package-lock.json tsconfig.json .gitignore test/smoke.test.ts
git commit -m "chore: project skeleton with tsx, zod, openai, node:test

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 2: 共享类型与 schema

**Files:**
- Create: `src/types.ts`
- Test: `test/types.test.ts`

- [ ] **Step 1: 写失败测试**

`test/types.test.ts`:

```ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ExtractLlmSchema, IssueStateSchema, TranscriptSchema } from '../src/types.js'

test('ExtractLlmSchema 拒绝缺标题的行动项', () => {
  const r = ExtractLlmSchema.safeParse({
    summary: 's', decisions: [], disagreements: [], open_questions: [],
    action_items: [{ description: 'd', rationale: 'r', suggested_role: 'engineer', priority: 'high' }],
  })
  assert.equal(r.success, false)
})

test('ExtractLlmSchema 接受合法输入且不要求 id', () => {
  const r = ExtractLlmSchema.safeParse({
    summary: 's', decisions: ['a'], disagreements: [], open_questions: [],
    action_items: [{ title: 't', description: 'd', rationale: 'r', suggested_role: 'engineer', priority: 'low' }],
  })
  assert.equal(r.success, true)
})

test('IssueStateSchema 往返', () => {
  const state = { items: [{ id: 'a1', title: 't', status: 'proposed' as const }] }
  assert.deepEqual(IssueStateSchema.parse(JSON.parse(JSON.stringify(state))), state)
})

test('TranscriptSchema 限制 role 取值', () => {
  const r = TranscriptSchema.safeParse({ source: 'file', title: 't', messages: [{ speaker: 'x', role: 'bot', text: 'y' }] })
  assert.equal(r.success, false)
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npm test`
Expected: FAIL，报错含 `Cannot find module` 或 `../src/types.js`。

- [ ] **Step 3: 写 src/types.ts**

```ts
import { z } from 'zod'

// ---------- 讨论记录 ----------
export const TranscriptMessageSchema = z.object({
  speaker: z.string(),
  role: z.enum(['human', 'agent', 'moderator']),
  text: z.string(),
  at: z.string().optional(),
})
export const TranscriptSchema = z.object({
  source: z.enum(['qunica', 'file']),
  title: z.string(),
  messages: z.array(TranscriptMessageSchema),
})
export type TranscriptMessage = z.infer<typeof TranscriptMessageSchema>
export type Transcript = z.infer<typeof TranscriptSchema>

// ---------- 提取结果 ----------
export const ActionItemSchema = z.object({
  id: z.string(),
  title: z.string().min(1),
  description: z.string(),
  rationale: z.string(),
  suggested_role: z.string(),
  priority: z.enum(['high', 'medium', 'low']),
})
export type ActionItem = z.infer<typeof ActionItemSchema>

export const ExtractSchema = z.object({
  summary: z.string(),
  decisions: z.array(z.string()),
  disagreements: z.array(z.string()),
  open_questions: z.array(z.string()),
  action_items: z.array(ActionItemSchema),
  model: z.string(),
  extracted_at: z.string(),
})
export type Extract = z.infer<typeof ExtractSchema>

/** 模型只需返回这部分；id / model / extracted_at 由程序补齐 */
export const ExtractLlmSchema = z.object({
  summary: z.string(),
  decisions: z.array(z.string()),
  disagreements: z.array(z.string()),
  open_questions: z.array(z.string()),
  action_items: z.array(ActionItemSchema.omit({ id: true })),
})
export type ExtractLlm = z.infer<typeof ExtractLlmSchema>

// ---------- issues.json ----------
export const IssueItemSchema = z.object({
  id: z.string(),
  title: z.string(),
  status: z.enum(['proposed', 'created', 'skipped', 'failed']),
  assignee: z.string().optional(),
  /** 失败时停在哪一步；续做从这一步开始 */
  step: z.enum(['create', 'assign', 'todo']).optional(),
  multica: z.object({ issueId: z.string(), key: z.string() }).optional(),
  error: z.string().optional(),
  cursor: z.object({
    lastCommentAt: z.string().optional(),
    lastRunId: z.string().optional(),
    lastRunSeq: z.number().optional(),
  }).optional(),
  createdAt: z.string().optional(),
})
export const IssueStateSchema = z.object({
  items: z.array(IssueItemSchema),
  lastSyncAt: z.string().optional(),
})
export type IssueItem = z.infer<typeof IssueItemSchema>
export type IssueState = z.infer<typeof IssueStateSchema>
```

- [ ] **Step 4: 跑测试**

Run: `npm test`
Expected: `# pass 5`，`# fail 0`。

- [ ] **Step 5: 提交**

```bash
git add src/types.ts test/types.test.ts
git commit -m "feat: shared zod schemas for transcript, extract and issue state

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 3: 会话存储

**Files:**
- Create: `src/store.ts`
- Test: `test/store.test.ts`

- [ ] **Step 1: 写失败测试**

`test/store.test.ts`:

```ts
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ISSUES_FILE, createSessionDir, localDateString, readIssueState, readJson, sessionDirName, slugify, updateIssueState, writeAtomic,
} from '../src/store.js'
import { IssueStateSchema } from '../src/types.js'

const dirs: string[] = []
async function tmp(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'rt-'))
  dirs.push(d)
  return d
}
after(() => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))))

test('slugify 去掉路径非法字符并截断', () => {
  assert.equal(slugify('支付 方案: v2/final?'), '支付-方案-v2-final')
  assert.equal(slugify('   '), 'session')
  assert.equal(slugify('x'.repeat(100)).length, 40)
  assert.equal(slugify('C:\\Users\\x'), 'C-Users-x')
})

test('localDateString 用本地日期，个位数月日补零', () => {
  assert.equal(localDateString(new Date(2026, 0, 5, 0, 30)), '2026-01-05')
  assert.equal(localDateString(new Date(2026, 11, 31, 23, 59)), '2026-12-31')
})

test('sessionDirName 以本地日期开头', () => {
  assert.equal(sessionDirName('支付方案', new Date('2026-09-28T10:00:00Z')), '2026-09-28-支付方案')
  assert.equal(sessionDirName('x', new Date(2026, 8, 29, 2, 30)), '2026-09-29-x')
})

test('writeAtomic 不留临时文件', async () => {
  const dir = await tmp()
  const file = join(dir, 'a.json')
  await writeAtomic(file, '{"v":1}')
  await writeAtomic(file, '{"v":2}')
  assert.equal(await readFile(file, 'utf8'), '{"v":2}')
  assert.deepEqual(await readdir(dir), ['a.json'])
})

test('updateIssueState 只改传入的项并原子落盘', async () => {
  const root = await tmp()
  const dir = await createSessionDir(root, '测试', new Date('2026-09-28T00:00:00Z'))
  await writeAtomic(join(dir, ISSUES_FILE), JSON.stringify({
    items: [{ id: 'a1', title: 't1', status: 'proposed' }, { id: 'a2', title: 't2', status: 'proposed' }],
  }))
  await updateIssueState(dir, (s) => ({
    ...s,
    items: s.items.map((i) => (i.id === 'a2' ? { ...i, status: 'skipped' as const } : i)),
  }))
  const state = await readIssueState(dir)
  assert.equal(state.items[0].status, 'proposed')
  assert.equal(state.items[1].status, 'skipped')
})

test('readJson 报错带文件名', async () => {
  const dir = await tmp()
  const bad = join(dir, 'bad.json')
  await writeAtomic(bad, '{oops')
  await assert.rejects(readJson(bad, IssueStateSchema), (e: Error) => e.message.includes('bad.json'))
  await writeAtomic(bad, '{"items":"nope"}')
  await assert.rejects(readJson(bad, IssueStateSchema), (e: Error) => e.message.includes('bad.json'))
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npm test`
Expected: FAIL，找不到 `../src/store.js`。

- [ ] **Step 3: 写 src/store.ts**

```ts
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { IssueStateSchema, type IssueState } from './types.js'

export const TRANSCRIPT_FILE = 'transcript.md'
export const EXTRACT_FILE = 'extract.json'
export const ISSUES_FILE = 'issues.json'

/** 去掉 Windows/POSIX 路径非法字符和空白，最长 40 字符 */
export function slugify(title: string): string {
  const s = [...title.trim().replace(/[\\/:*?"<>|\x00-\x1f\s]+/g, '-')]
    .slice(0, 40)
    .join('')
    .replace(/^-+|[-.]+$/g, '')
  return s || 'session'
}

/** 本地日期 YYYY-MM-DD；会话目录名和 issue 描述里的"来源"日期都用它，别混用 toISOString（UTC） */
export function localDateString(date: Date): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export function sessionDirName(title: string, date: Date): string {
  return `${localDateString(date)}-${slugify(title)}`
}

export async function createSessionDir(root: string, title: string, date = new Date()): Promise<string> {
  const dir = join(root, sessionDirName(title, date))
  await mkdir(dir, { recursive: true })
  return dir
}

/** 先写临时文件再 rename；Windows 上 rename 会覆盖已存在的目标 */
export async function writeAtomic(file: string, content: string): Promise<void> {
  const tmp = `${file}.${process.pid}.tmp`
  await writeFile(tmp, content, 'utf8')
  try {
    await rename(tmp, file)
  } catch (e) {
    await unlink(tmp).catch(() => {})
    throw e
  }
}

export async function readJson<T>(file: string, schema: z.ZodType<T>): Promise<T> {
  const raw = await readFile(file, 'utf8')
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch (e) {
    throw new Error(`${file}: 不是合法 JSON`, { cause: e })
  }
  const r = schema.safeParse(data)
  if (!r.success) throw new Error(`${file}: ${z.prettifyError(r.error)}`, { cause: r.error })
  return r.data
}

export async function readIssueState(dir: string): Promise<IssueState> {
  return readJson(join(dir, ISSUES_FILE), IssueStateSchema)
}

/** 读-改-写，调用方必须串行调用；不要放进 Promise.all */
export async function updateIssueState(dir: string, fn: (s: IssueState) => IssueState): Promise<IssueState> {
  const next = fn(await readIssueState(dir))
  await writeAtomic(join(dir, ISSUES_FILE), JSON.stringify(next, null, 2))
  return next
}
```

- [ ] **Step 4: 跑测试**

Run: `npm test`
Expected: 全部通过，`# fail 0`。

- [ ] **Step 5: 提交**

```bash
git add src/store.ts test/store.test.ts
git commit -m "feat: session store with atomic writes

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 4: 9router 客户端

**Files:**
- Create: `src/llm.ts`
- Test: `test/llm.test.ts`

- [ ] **Step 1: 写失败测试**

`test/llm.test.ts`:

```ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { z } from 'zod'
import { LlmJsonError, createLlm, extractJsonBlock, parseJsonLoose, type CompleteRequest } from '../src/llm.js'

const Schema = z.object({ a: z.number() })
const cfg = { baseUrl: 'http://localhost:20128/v1', model: 'm' }

test('extractJsonBlock 取围栏内或首尾大括号之间', () => {
  assert.equal(extractJsonBlock('前言 ```json\n{"a":1}\n``` 后记'), '{"a":1}')
  assert.equal(extractJsonBlock('好的：{"a":1} 完'), '{"a":1}')
  assert.equal(extractJsonBlock('没有 json'), null)
})

test('parseJsonLoose 返回校验后的值或错误文本', () => {
  assert.deepEqual(parseJsonLoose(Schema, '{"a":1}'), { ok: true, value: { a: 1 } })
  const bad = parseJsonLoose(Schema, '{"a":"x"}')
  assert.equal(bad.ok, false)
})

test('chatJson 在 json 模式抛错时退回文本模式', async () => {
  const calls: CompleteRequest[] = []
  const llm = createLlm(cfg, {
    complete: async (req) => {
      calls.push(req)
      if (req.json) throw new Error('response_format unsupported')
      return '{"a": 2}'
    },
  })
  assert.deepEqual(await llm.chatJson(Schema, 'sys', 'user'), { a: 2 })
  assert.deepEqual(calls.map((c) => c.json), [true, false])
})

test('chatJson 解析失败重试一次并附带错误', async () => {
  const calls: CompleteRequest[] = []
  const llm = createLlm(cfg, {
    complete: async (req) => {
      calls.push(req)
      return calls.length === 1 ? '我觉得是 {"a": "文字"}' : '{"a": 3}'
    },
  })
  assert.deepEqual(await llm.chatJson(Schema, 'sys', 'user'), { a: 3 })
  assert.equal(calls.length, 2)
  assert.match(calls[1].user, /无法解析/)
})

test('chatJson 两次失败抛 LlmJsonError', async () => {
  const llm = createLlm(cfg, { complete: async () => 'nope' })
  await assert.rejects(llm.chatJson(Schema, 's', 'u'), LlmJsonError)
})

test('ping 连不上时给出启动提示', async () => {
  const llm = createLlm(cfg, { complete: async () => '', fetchImpl: (async () => { throw new Error('ECONNREFUSED') }) as unknown as typeof fetch })
  await assert.rejects(llm.ping(), /9router/)
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npm test`
Expected: FAIL，找不到 `../src/llm.js`。

- [ ] **Step 3: 写 src/llm.ts**

```ts
import OpenAI from 'openai'
import { z } from 'zod'

export type CompleteRequest = { system: string; user: string; json: boolean }
export type CompleteFn = (req: CompleteRequest) => Promise<string>

export type LlmConfig = { baseUrl: string; model: string; apiKeyEnv?: string }

export type LlmClient = {
  /** 要求模型返回 JSON，并用 schema 校验；失败重试一次 */
  chatJson<T>(schema: z.ZodType<T>, system: string, user: string): Promise<T>
  /** 普通文本回复 */
  chatText(system: string, user: string): Promise<string>
  /** 探测端点是否可达 */
  ping(): Promise<void>
}

export class LlmJsonError extends Error {
  constructor(message: string, readonly raw: string) {
    super(message)
    this.name = 'LlmJsonError'
  }
}

export function extractJsonBlock(text: string): string | null {
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/)
  if (fence) return fence[1].trim()
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start === -1 || end <= start) return null
  return text.slice(start, end + 1)
}

export function parseJsonLoose<T>(
  schema: z.ZodType<T>,
  text: string,
): { ok: true; value: T } | { ok: false; error: string } {
  const candidates = [text.trim(), extractJsonBlock(text)].filter((c): c is string => !!c)
  let lastError = '回复里没有 JSON'
  for (const c of candidates) {
    let parsed: unknown
    try {
      parsed = JSON.parse(c)
    } catch (e) {
      lastError = (e as Error).message
      continue
    }
    const r = schema.safeParse(parsed)
    if (r.success) return { ok: true, value: r.data }
    lastError = z.prettifyError(r.error)
  }
  return { ok: false, error: lastError }
}

function makeOpenAiComplete(cfg: LlmConfig): CompleteFn {
  const client = new OpenAI({
    baseURL: cfg.baseUrl,
    apiKey: process.env[cfg.apiKeyEnv ?? 'ROUNDTABLE_LLM_KEY'] ?? 'local',
  })
  return async ({ system, user, json }) => {
    const res = await client.chat.completions.create({
      model: cfg.model,
      temperature: 0.2,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      ...(json ? { response_format: { type: 'json_object' as const } } : {}),
    })
    return res.choices[0]?.message?.content ?? ''
  }
}

export function createLlm(
  cfg: LlmConfig,
  deps: { complete?: CompleteFn; fetchImpl?: typeof fetch } = {},
): LlmClient {
  const complete = deps.complete ?? makeOpenAiComplete(cfg)
  const fetchImpl = deps.fetchImpl ?? fetch
  return {
    async ping() {
      const url = `${cfg.baseUrl.replace(/\/$/, '')}/models`
      const res = await fetchImpl(url).catch(() => null)
      if (!res || !res.ok) {
        throw new Error(`无法连接 9router：${cfg.baseUrl}。请先启动 9router（默认端口 20128）。`)
      }
    },
    async chatText(system, user) {
      return complete({ system, user, json: false })
    },
    async chatJson(schema, system, user) {
      let text: string
      try {
        text = await complete({ system, user, json: true })
      } catch {
        // 端点可能不支持 response_format，退回纯文本模式
        text = await complete({ system, user, json: false })
      }
      let r = parseJsonLoose(schema, text)
      if (r.ok) return r.value
      const retryUser = `${user}\n\n上一次输出无法解析为要求的 JSON：${r.error}\n请只输出一个合法的 JSON 对象，不要任何解释或围栏。`
      text = await complete({ system, user: retryUser, json: false })
      r = parseJsonLoose(schema, text)
      if (r.ok) return r.value
      throw new LlmJsonError(`模型两次都没有返回合法 JSON：${r.error}`, text)
    },
  }
}
```

- [ ] **Step 4: 跑测试**

Run: `npm test`
Expected: 全部通过，`# fail 0`。

- [ ] **Step 5: 提交**

```bash
git add src/llm.ts test/llm.test.ts
git commit -m "feat: 9router client with JSON fallback parsing and retry

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 5: 配置

**Files:**
- Create: `src/config.ts`
- Create: `roundtable.config.example.json`
- Test: `test/config.test.ts`

- [ ] **Step 1: 写失败测试**

`test/config.test.ts`:

```ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig, resolveAgent } from '../src/config.js'

const good = {
  llm: { baseUrl: 'http://localhost:20128/v1', model: 'cc/claude-sonnet-4' },
  multica: { projectId: 'p1', roleToAgent: { Engineer: 'codex-dev' }, defaultAgent: 'pm-agent' },
}

test('loadConfig 读取并补默认值', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rt-'))
  const file = join(dir, 'c.json')
  await writeFile(file, JSON.stringify(good))
  const cfg = await loadConfig(file)
  assert.equal(cfg.multica.bin, 'multica')
  assert.equal(cfg.sessionsDir, 'sessions')
  assert.equal(cfg.llm.apiKeyEnv, 'ROUNDTABLE_LLM_KEY')
})

test('loadConfig 缺 defaultAgent 时报错指明字段', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rt-'))
  const file = join(dir, 'c.json')
  await writeFile(file, JSON.stringify({ ...good, multica: { projectId: 'p1' } }))
  await assert.rejects(loadConfig(file), /defaultAgent/)
})

test('resolveAgent 不区分大小写，找不到用默认', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rt-'))
  const file = join(dir, 'c.json')
  await writeFile(file, JSON.stringify(good))
  const cfg = await loadConfig(file)
  assert.equal(resolveAgent(cfg, 'engineer'), 'codex-dev')
  assert.equal(resolveAgent(cfg, 'designer'), 'pm-agent')
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npm test`
Expected: FAIL，找不到 `../src/config.js`。

- [ ] **Step 3: 写 src/config.ts**

```ts
import { readFile } from 'node:fs/promises'
import { z } from 'zod'

const RawConfigSchema = z.object({
  llm: z.object({
    baseUrl: z.string(),
    model: z.string(),
    apiKeyEnv: z.string().optional(),
  }),
  qunica: z
    .object({
      baseUrl: z.string().optional(),
      tokenEnv: z.string().optional(),
    })
    .optional(),
  multica: z.object({
    bin: z.string().optional(),
    projectId: z.string().optional(),
    roleToAgent: z.record(z.string(), z.string()).optional(),
    defaultAgent: z.string(),
  }),
  sessionsDir: z.string().optional(),
})

export type Config = {
  llm: { baseUrl: string; model: string; apiKeyEnv: string }
  qunica: { baseUrl: string; tokenEnv: string }
  multica: { bin: string; projectId?: string; roleToAgent: Record<string, string>; defaultAgent: string }
  sessionsDir: string
}

export function normalizeConfig(raw: z.infer<typeof RawConfigSchema>): Config {
  return {
    llm: { baseUrl: raw.llm.baseUrl, model: raw.llm.model, apiKeyEnv: raw.llm.apiKeyEnv ?? 'ROUNDTABLE_LLM_KEY' },
    qunica: { baseUrl: raw.qunica?.baseUrl ?? 'http://127.0.0.1:8765', tokenEnv: raw.qunica?.tokenEnv ?? 'QUNICA_TOKEN' },
    multica: {
      bin: raw.multica.bin ?? 'multica',
      projectId: raw.multica.projectId,
      roleToAgent: raw.multica.roleToAgent ?? {},
      defaultAgent: raw.multica.defaultAgent,
    },
    sessionsDir: raw.sessionsDir ?? 'sessions',
  }
}

export async function loadConfig(file = 'roundtable.config.json'): Promise<Config> {
  let raw: unknown
  try {
    raw = JSON.parse(await readFile(file, 'utf8'))
  } catch (e) {
    throw new Error(`读取配置 ${file} 失败：${(e as Error).message}。可从 roundtable.config.example.json 复制一份。`)
  }
  const r = RawConfigSchema.safeParse(raw)
  if (!r.success) throw new Error(`配置 ${file} 不合法：\n${z.prettifyError(r.error)}`)
  return normalizeConfig(r.data)
}

export function resolveAgent(cfg: Config, role: string): string {
  const want = role.trim().toLowerCase()
  for (const [k, v] of Object.entries(cfg.multica.roleToAgent)) {
    if (k.toLowerCase() === want) return v
  }
  return cfg.multica.defaultAgent
}
```

- [ ] **Step 4: 写示例配置 roundtable.config.example.json**

```json
{
  "llm": { "baseUrl": "http://localhost:20128/v1", "model": "cc/claude-sonnet-4", "apiKeyEnv": "ROUNDTABLE_LLM_KEY" },
  "qunica": { "baseUrl": "http://127.0.0.1:8765", "tokenEnv": "QUNICA_TOKEN" },
  "multica": {
    "bin": "multica",
    "projectId": "<multica project list --output json 里的 id>",
    "roleToAgent": { "engineer": "<Multica 里的 agent 名>", "product": "<agent 名>" },
    "defaultAgent": "<agent 名>"
  },
  "sessionsDir": "sessions"
}
```

- [ ] **Step 5: 跑测试**

Run: `npm test`
Expected: 全部通过，`# fail 0`。

- [ ] **Step 6: 提交**

```bash
git add src/config.ts roundtable.config.example.json test/config.test.ts
git commit -m "feat: config loading with role-to-agent mapping

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 6: Multica 运行器（改造自 multica-mcp）

**Files:**
- Create: `src/multica/cli.ts`
- Create: `src/multica/types.ts`
- Create: `THIRD_PARTY_NOTICES.md`
- Test: `test/multica-cli.test.ts`
- Test: `test/multica-types.test.ts`

- [ ] **Step 1: 写失败测试**

`test/multica-cli.test.ts`:

```ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MulticaCliError, createMulticaRunner, diagnose, parseJsonOutput, withJsonOutput } from '../src/multica/cli.js'

/** multica 0.6.0 会话过期时的真实提示（见 docs/probe-results.md R2）：写到 stdout，exit code 3 */
const EXPIRED = 'Your session has expired or you are not signed in. Run `multica login` to sign in again. On a self-hosted or non-OAuth setup, ask your administrator for valid credentials.'

test('withJsonOutput 只在没有 --output 时追加', () => {
  assert.deepEqual(withJsonOutput(['issue', 'get', 'x']), ['issue', 'get', 'x', '--output', 'json'])
  assert.deepEqual(withJsonOutput(['issue', 'get', 'x', '--output', 'table']), ['issue', 'get', 'x', '--output', 'table'])
})

test('diagnose 识别未登录', () => {
  const err = diagnose('', 'error: not authenticated, run multica login')
  assert.equal(err.code, 'auth')
  assert.match(err.message, /multica login/)
})

test('diagnose 识别 stdout 上的真实过期提示（stderr 为空）', () => {
  const err = diagnose(EXPIRED, '', 3)
  assert.equal(err.code, 'auth')
  assert.match(err.message, /multica login/)
  assert.equal(err.stderr, EXPIRED)
})

test('diagnose 不把含 login 字样的普通错误当成未登录', () => {
  const err = diagnose('', 'project login-page not found')
  assert.equal(err.code, 'cli_error')
})

test('diagnose 不把 issue 标题里的 unauthorized / session has expired 当成未登录', () => {
  // 标题是模型从讨论里提炼的，讨论登录/会话 bug 时很常见；CLI 报错又可能回显标题
  assert.equal(diagnose('', 'issue "Unauthorized access bug in login page" created', 1).code, 'cli_error')
  assert.equal(diagnose('', 'error: title "session has expired" too long', 1).code, 'cli_error')
})

test('diagnose 同时扫描 stderr 和 stdout', () => {
  const err = diagnose('detail on stdout', 'boom on stderr')
  assert.equal(err.code, 'cli_error')
  assert.equal(err.stderr, 'boom on stderr\ndetail on stdout')
})

test('diagnose 默认归为 cli_error 并带 stderr', () => {
  const err = diagnose('', 'boom')
  assert.equal(err.code, 'cli_error')
  assert.equal(err.stderr, 'boom')
})

test('diagnose 什么都没打印时给出退出码，而不是冒号后面空着', () => {
  const err = diagnose('', '', 2)
  assert.equal(err.code, 'cli_error')
  assert.match(err.message, /exit 2/)
  assert.match(err.message, /无输出/)
})

test('diagnose 被信号杀掉时说明是信号', () => {
  const err = diagnose('', '', null, 'SIGKILL')
  assert.equal(err.code, 'cli_error')
  assert.match(err.message, /信号 SIGKILL/)
})

test('parseJsonOutput 空输出、坏 JSON、字面 null 都抛 parse_error，且信息各不相同', () => {
  const isParse = (re: RegExp) => (e: unknown) => e instanceof MulticaCliError && e.code === 'parse_error' && re.test(e.message)
  assert.throws(() => parseJsonOutput('  '), isParse(/没有输出 JSON/))
  assert.throws(() => parseJsonOutput('{oops'), isParse(/不是 JSON/))
  assert.throws(() => parseJsonOutput('null'), isParse(/null/))
  assert.deepEqual(parseJsonOutput<{ a: number }>(' {"a":1} '), { a: 1 })
})

// ---------- 真实 spawn：用 node 自身当作 multica 二进制 ----------
// runner 会在参数末尾追加 --output json；放在 '--' 之后就成了脚本的 argv，不影响 node 本身。
const node = createMulticaRunner(process.execPath)
const script = (js: string) => ['-e', js, '--']

function isCliError(code: MulticaCliError['code']) {
  return (e: unknown) => e instanceof MulticaCliError && e.code === code
}

test('exec: json() 解析子进程的 JSON 输出', async () => {
  const out = await node.json<{ argv: string[]; ok: boolean }>(script('console.log(JSON.stringify({ ok: true, argv: process.argv.slice(1) }))'))
  assert.equal(out.ok, true)
  assert.deepEqual(out.argv, ['--output', 'json'])
})

test('exec: 非零退出且 stdout 是过期提示 → auth', async () => {
  await assert.rejects(
    node.json(script(`process.stdout.write(${JSON.stringify(EXPIRED)}); process.exitCode = 3`)),
    isCliError('auth'),
  )
})

test('exec: 非零退出且没有任何输出 → cli_error，信息里带退出码', async () => {
  await assert.rejects(node.raw(script('process.exitCode = 2')), (e: unknown) => {
    assert.ok(e instanceof MulticaCliError)
    assert.equal(e.code, 'cli_error')
    assert.match(e.message, /exit 2/)
    assert.match(e.message, /无输出/)
    return true
  })
})

test('exec: 退出 0 但没有输出 → json() 抛 parse_error，raw() 返回空串', async () => {
  await assert.rejects(node.json(script('')), (e: unknown) => {
    assert.ok(e instanceof MulticaCliError)
    assert.equal(e.code, 'parse_error')
    assert.match(e.message, /没有输出 JSON/)
    return true
  })
  assert.equal(await node.raw(script('')), '')
})

test('exec: 退出 0 且输出字面 null → json() 抛 parse_error，不会把 null 当结果返回', async () => {
  await assert.rejects(node.json(script('console.log("null")')), (e: unknown) => {
    assert.ok(e instanceof MulticaCliError)
    assert.equal(e.code, 'parse_error')
    assert.match(e.message, /null/)
    return true
  })
})

test('exec: 超时 → timeout，立刻返回，并且子进程被杀掉', async () => {
  const pidFile = join(tmpdir(), `rt-pid-${process.pid}-${Date.now()}.txt`)
  const js = `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setTimeout(() => {}, 10000)`
  const started = Date.now()
  await assert.rejects(node.raw(script(js), { timeoutMs: 1000 }), isCliError('timeout'))
  assert.ok(Date.now() - started < 5000, '超时后应立刻返回，而不是等 10s')

  const pid = Number(await readFile(pidFile, 'utf8'))
  await unlink(pidFile)
  assert.ok(pid > 0)
  // process.kill(pid, 0) 对不存在的进程抛 ESRCH，Windows 也一样；SIGKILL 之后给它最多 2s 消失
  let gone = false
  for (let i = 0; i < 20 && !gone; i++) {
    try {
      process.kill(pid, 0)
      await new Promise((r) => setTimeout(r, 100))
    } catch {
      gone = true
    }
  }
  assert.ok(gone, `子进程 ${pid} 超时后仍然活着`)
})

test('exec: 找不到二进制 → not_found', async () => {
  const missing = createMulticaRunner('definitely-not-a-real-binary-xyz')
  await assert.rejects(missing.raw(['workspace', 'list']), (e: unknown) => {
    assert.ok(e instanceof MulticaCliError)
    assert.equal(e.code, 'not_found')
    assert.match(e.message, /definitely-not-a-real-binary-xyz/)
    return true
  })
})

test('exec: cwd 不存在 → not_found 并在信息里带上 cwd', async () => {
  await assert.rejects(node.raw(script('1'), { cwd: 'Z:/roundtable/no/such/dir' }), (e: unknown) => {
    assert.ok(e instanceof MulticaCliError)
    assert.equal(e.code, 'not_found')
    assert.match(e.message, /Z:\/roundtable\/no\/such\/dir/)
    return true
  })
})

test('exec: 多字节字符被拆成两个 chunk 也能正确拼回', async () => {
  // "中文测试" 的 UTF-8 字节，在第二个字的中间切开，隔 50ms 分两次写出
  const js = `
    const b = Buffer.from('中文测试', 'utf8');
    process.stdout.write(b.subarray(0, 4));
    setTimeout(() => process.stdout.write(b.subarray(4)), 50);
  `
  assert.equal(await node.raw(script(js)), '中文测试')
})
```

`test/multica-types.test.ts`:

```ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { asList } from '../src/multica/types.js'

function captureWarn<T>(fn: () => T): { result: T; warnings: string[] } {
  const warnings: string[] = []
  const orig = console.warn
  console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(' ')) }
  try {
    return { result: fn(), warnings }
  } finally {
    console.warn = orig
  }
}

test('asList 直接返回数组，或取出第一个命中的键', () => {
  const { result, warnings } = captureWarn(() => [
    asList<number>([1, 2]),
    asList<number>({ items: [3] }, 'items', 'comments'),
    asList<number>({ comments: [4] }, 'items', 'comments'),
  ])
  assert.deepEqual(result, [[1, 2], [3], [4]])
  assert.deepEqual(warnings, [])
})

test('asList 对象里没有任何请求的键 → 警告一次并列出顶层字段，返回 []', () => {
  const { result, warnings } = captureWarn(() => asList<number>({ data: [1], total: 1 }, 'items', 'comments'))
  assert.deepEqual(result, [])
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /data/)
  assert.match(warnings[0], /total/)
  assert.match(warnings[0], /items/)
})

test('asList 对 null / 字符串不警告，返回 []', () => {
  const { result, warnings } = captureWarn(() => [asList(null, 'items'), asList('x', 'items'), asList(undefined, 'items')])
  assert.deepEqual(result, [[], [], []])
  assert.deepEqual(warnings, [])
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npm test`
Expected: FAIL，找不到 `../src/multica/cli.js`。

- [ ] **Step 3: 写 src/multica/cli.ts**

```ts
// 改造自 Korkyzer/multica-mcp（MIT）src/lib/multica-cli.ts。原始许可见 THIRD_PARTY_NOTICES.md。
// 与上游的差异：
// - createMulticaRunner(bin) 可指定二进制路径（配置 multica.bin），RunOpts 增加 cwd / stdin / timeoutMs
// - 默认 60s 超时；超时用 SIGKILL 结束子进程，并保证 Promise 只结算一次
// - stdout / stderr 用 setEncoding('utf8') 按字符串累积，多字节字符跨 chunk 不会乱码
// - child.stdin 挂空的 error 监听，子进程提前退出时 EPIPE 不会打崩主进程
// - close 时 code 为 null（被信号杀掉）按失败处理，错误信息里说明是哪个信号
// - 命令失败的信息带退出码；什么都没打印时写"（无输出）"，不让冒号后面空着
// - diagnose 同时扫描 stderr 和 stdout；只有命中 multica 自己的未登录整句才归为 auth（multica 0.6.0 把
//   会话过期提示写到 stdout、exit 3，见 docs/probe-results.md）。不匹配零散的 unauthorized 之类，
//   因为 issue 标题常常就是"登录/会话"相关的 bug，CLI 报错回显标题时会误判
// - json() 在退出 0 但没有输出、或输出字面 null 时抛 parse_error，绝不返回 null / undefined
// - Windows 友好的错误提示：ENOENT 附带 cwd；.cmd/.bat 垫片的 EINVAL 提示改配 multica.exe 完整路径
import { spawn } from 'node:child_process'

export type MulticaCliErrorCode = 'not_found' | 'auth' | 'cli_error' | 'parse_error' | 'timeout'

export class MulticaCliError extends Error {
  constructor(message: string, readonly code: MulticaCliErrorCode, readonly stderr?: string) {
    super(message)
    this.name = 'MulticaCliError'
  }
}

export type RunOpts = { cwd?: string; stdin?: string; timeoutMs?: number }

export type MulticaRunner = {
  json<T>(args: string[], opts?: RunOpts): Promise<T>
  raw(args: string[], opts?: RunOpts): Promise<string>
}

type ExecResult = { stdout: string; stderr: string; code: number | null; signal: NodeJS.Signals | null }

/** 只认 multica 自己的未登录措辞（整句或 "run multica login"），避免命中 issue 标题里的零散词 */
const AUTH_RE = /session has expired or you are not signed in|not authenticated|run [`']?multica login/i

export function withJsonOutput(args: string[]): string[] {
  return args.includes('--output') ? args : [...args, '--output', 'json']
}

/**
 * 非零退出时把 stdout / stderr 归类成 MulticaCliError。
 * code / signal 来自子进程 close 事件：被信号杀掉时 code 为 null、signal 有值。
 */
export function diagnose(stdout: string, stderr: string, code?: number | null, signal?: NodeJS.Signals | null): MulticaCliError {
  const err = [stderr.trim(), stdout.trim()].filter(Boolean).join('\n')
  if (AUTH_RE.test(err)) {
    return new MulticaCliError('multica 未登录或会话已过期，请先运行 multica login', 'auth', err)
  }
  const how = signal ? `被信号 ${signal} 终止` : typeof code === 'number' ? `exit ${code}` : ''
  return new MulticaCliError(`multica 命令失败${how ? `（${how}）` : ''}：${err || '（无输出）'}`, 'cli_error', err)
}

/** 解析 --output json 的 stdout；空输出、坏 JSON、字面 null 都抛 parse_error，绝不返回 null */
export function parseJsonOutput<T>(stdout: string): T {
  const trimmed = stdout.trim()
  if (trimmed === '') {
    throw new MulticaCliError('multica 没有输出 JSON（该子命令可能不支持 --output json）', 'parse_error')
  }
  let value: unknown
  try {
    value = JSON.parse(trimmed)
  } catch (e) {
    throw new MulticaCliError(`multica 输出不是 JSON：${(e as Error).message}`, 'parse_error', trimmed.slice(0, 500))
  }
  if (value === null) {
    throw new MulticaCliError('multica 输出的 JSON 是 null', 'parse_error', trimmed.slice(0, 500))
  }
  return value as T
}

/** spawn 失败（同步抛出或 error 事件）时的分类；未识别的错误原样返回 */
function spawnError(err: unknown, bin: string, opts: RunOpts): Error {
  const code = (err as NodeJS.ErrnoException)?.code
  if (code === 'ENOENT') {
    const cwdHint = opts.cwd ? `；也可能是工作目录不存在：${opts.cwd}` : ''
    return new MulticaCliError(
      `找不到 ${bin}，请确认 Multica CLI 在 PATH 上，或在配置里把 multica.bin 指到 multica.exe 的完整路径${cwdHint}`,
      'not_found',
    )
  }
  if (code === 'EINVAL') {
    return new MulticaCliError(
      `无法启动 ${bin}：它看起来是 .cmd/.bat 垫片，Node 不经 shell 拒绝执行。请把配置里的 multica.bin 改成 multica.exe 的完整路径`,
      'not_found',
    )
  }
  return err instanceof Error ? err : new Error(String(err))
}

function exec(bin: string, args: string[], opts: RunOpts): Promise<ExecResult> {
  const timeoutMs = opts.timeoutMs ?? 60_000
  return new Promise((resolve, reject) => {
    let settled = false
    let timer: NodeJS.Timeout | undefined
    const settle = (fn: () => void) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      fn()
    }

    let child: ReturnType<typeof spawn>
    try {
      child = spawn(bin, args, { cwd: opts.cwd, env: process.env, stdio: ['pipe', 'pipe', 'pipe'] })
    } catch (e) {
      // Node 在 Windows 上对 .cmd/.bat 直接同步抛 EINVAL，不走 error 事件
      settle(() => reject(spawnError(e, bin, opts)))
      return
    }

    let stdout = ''
    let stderr = ''
    timer = setTimeout(() => {
      settle(() => {
        child.kill('SIGKILL')
        reject(new MulticaCliError(`multica 超过 ${timeoutMs}ms 没有返回`, 'timeout'))
      })
    }, timeoutMs)

    child.stdout!.setEncoding('utf8')
    child.stderr!.setEncoding('utf8')
    child.stdout!.on('data', (s: string) => (stdout += s))
    child.stderr!.on('data', (s: string) => (stderr += s))
    child.on('error', (err) => settle(() => reject(spawnError(err, bin, opts))))
    child.on('close', (code, signal) => settle(() => resolve({ stdout, stderr, code, signal })))

    child.stdin!.on('error', () => {})
    child.stdin!.end(opts.stdin ?? '')
  })
}

export function createMulticaRunner(bin = 'multica'): MulticaRunner {
  return {
    async raw(args, opts = {}) {
      const r = await exec(bin, args, opts)
      if (r.code !== 0) throw diagnose(r.stdout, r.stderr, r.code, r.signal)
      return r.stdout
    },
    async json<T>(args: string[], opts: RunOpts = {}) {
      const r = await exec(bin, withJsonOutput(args), opts)
      if (r.code !== 0) throw diagnose(r.stdout, r.stderr, r.code, r.signal)
      return parseJsonOutput<T>(r.stdout)
    },
  }
}

/** 预检：CLI 存在且已登录 */
export async function ensureMultica(runner: MulticaRunner): Promise<void> {
  await runner.json(['workspace', 'list'])
}
```

- [ ] **Step 4: 写 src/multica/types.ts**

```ts
// multica --output json 的类型子集（字段名来自 Korkyzer/multica-mcp src/lib/types.ts）
import { z } from 'zod'

/**
 * issue create --output json 里我们真正依赖的两个字段。0.6.0 的实际形状没探测过（R2 时会话已过期），
 * 所以建 issue 后先用它校验，对不上就干净地失败，不把 undefined 写进 issues.json。
 */
export const IssueCreatedSchema = z.object({ id: z.string().min(1), identifier: z.string().optional() })
export type IssueCreated = z.infer<typeof IssueCreatedSchema>

export type Issue = {
  id: string
  identifier: string
  title: string
  description: string | null
  status: string
  priority: string
  assignee_id: string | null
  project_id: string | null
  created_at: string
  updated_at: string
}

export type Comment = {
  id: string
  issue_id?: string
  author_id: string
  author_type: 'agent' | 'member'
  content: string
  created_at: string
}

export type AgentTask = {
  id: string
  agent_id: string
  issue_id: string
  status: string
  created_at: string
  completed_at: string | null
  error: string | null
  result: { output?: string; pr_url?: string; work_dir?: string } | null
}

/** run-messages 的每一条；字段以探测 R2 记录为准，这里只依赖 seq 和几个可选文本字段 */
export type RunMessage = {
  seq: number
  type?: string
  role?: string
  content?: string
  text?: string
}

/**
 * multica 的 list 类命令有时返回数组，有时返回 {items|comments|runs|messages: []}。
 * 对象里一个请求的键都没有时警告一次并列出顶层字段，方便发现 CLI 输出结构变了。
 */
export function asList<T>(raw: unknown, ...keys: string[]): T[] {
  if (Array.isArray(raw)) return raw as T[]
  if (raw && typeof raw === 'object') {
    for (const k of keys) {
      const v = (raw as Record<string, unknown>)[k]
      if (Array.isArray(v)) return v as T[]
    }
    console.warn(`multica 返回的对象里没有 ${keys.join(' / ')} 数组，顶层字段：${Object.keys(raw).join(', ') || '（空对象）'}`)
  }
  return []
}
```

- [ ] **Step 5: 写 THIRD_PARTY_NOTICES.md**

先写标题，再把上游 LICENSE 原文追加进去：

```bash
printf '# Third-party notices\n\n## Korkyzer/multica-mcp (MIT)\n\n`src/multica/cli.ts` 与 `src/multica/types.ts` 改造自 https://github.com/Korkyzer/multica-mcp 。\n\n```\n' > THIRD_PARTY_NOTICES.md
curl -sL https://raw.githubusercontent.com/Korkyzer/multica-mcp/main/LICENSE >> THIRD_PARTY_NOTICES.md
printf '\n```\n' >> THIRD_PARTY_NOTICES.md
```

Run: `head -20 THIRD_PARTY_NOTICES.md`
Expected: 能看到 `MIT License` 和 `Copyright (c)` 行。若 curl 拿到的是 404 页面，改用 `https://raw.githubusercontent.com/Korkyzer/multica-mcp/HEAD/LICENSE` 重试。

- [ ] **Step 6: 跑测试**

Run: `npm test`
Expected: 全部通过，`# fail 0`。

- [ ] **Step 7: 提交**

```bash
git add src/multica/cli.ts src/multica/types.ts THIRD_PARTY_NOTICES.md test/multica-cli.test.ts test/multica-types.test.ts
git commit -m "feat: multica CLI runner adapted from multica-mcp (MIT)

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 7: 三个风险探测脚本

**Files:**
- Create: `probes/9router-json.mjs`
- Create: `probes/multica-spawn.mjs`
- Create: `probes/qunica-api.mjs`
- Create: `docs/probe-results.md`

- [ ] **Step 1: 写 probes/9router-json.mjs**

```js
// R1：9router 是否透传 response_format
const base = process.env.ROUNDTABLE_LLM_BASE ?? 'http://localhost:20128/v1'
const model = process.env.ROUNDTABLE_LLM_MODEL ?? 'cc/claude-sonnet-4'
const key = process.env.ROUNDTABLE_LLM_KEY ?? 'local'

async function ask(withFormat) {
  const body = {
    model,
    messages: [
      { role: 'system', content: '只输出 JSON。' },
      { role: 'user', content: '返回 {"ok": true, "n": 1}' },
    ],
    ...(withFormat ? { response_format: { type: 'json_object' } } : {}),
  }
  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  let content = null
  try { content = JSON.parse(text).choices?.[0]?.message?.content ?? null } catch {}
  let parses = false
  try { parses = content !== null && typeof JSON.parse(content) === 'object' } catch {}
  console.log(`response_format=${withFormat}: HTTP ${res.status}, content 可解析为 JSON=${parses}`)
  if (!res.ok) console.log('  body:', text.slice(0, 300))
  else console.log('  content:', String(content).slice(0, 120))
}

await ask(true)
await ask(false)
```

- [ ] **Step 2: 写 probes/multica-spawn.mjs**

```js
// R2：Node 不经 shell 能否 spawn multica.exe，并看 issue create 的 priority 说明
import { spawn } from 'node:child_process'

function run(args) {
  return new Promise((resolve) => {
    const child = spawn('multica', args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    child.stdout.on('data', (b) => (out += b))
    child.stderr.on('data', (b) => (err += b))
    child.on('error', (e) => resolve({ code: -1, out, err: String(e) }))
    child.on('close', (code) => resolve({ code, out, err }))
  })
}

const ws = await run(['workspace', 'list', '--output', 'json'])
console.log('workspace list: exit', ws.code)
try {
  const parsed = JSON.parse(ws.out)
  console.log('  JSON 顶层类型:', Array.isArray(parsed) ? `array(${parsed.length})` : Object.keys(parsed).join(','))
} catch {
  console.log('  stdout 不是 JSON:', ws.out.slice(0, 200), ws.err.slice(0, 200))
}

const help = await run(['issue', 'create', '--help'])
const line = help.out.split('\n').find((l) => l.includes('--priority'))
console.log('issue create --priority 说明:', line?.trim())

const agents = await run(['agent', 'list', '--output', 'json'])
console.log('agent list: exit', agents.code, '前 300 字:', agents.out.slice(0, 300))

const projects = await run(['project', 'list', '--output', 'json'])
console.log('project list: exit', projects.code, '前 300 字:', projects.out.slice(0, 300))
```

- [ ] **Step 3: 写 probes/qunica-api.mjs**

```js
// R3：qunica REST 登录、列群组、读消息、（可选）发消息
const base = process.env.QUNICA_BASE ?? 'http://127.0.0.1:8765'
const email = process.env.QUNICA_EMAIL
const password = process.env.QUNICA_PASSWORD
const groupId = process.env.QUNICA_GROUP
const doPost = process.env.QUNICA_POST_TEST === '1'

if (!email || !password) {
  console.error('请设置 QUNICA_EMAIL 和 QUNICA_PASSWORD（qunica 桌面版的本地账号）')
  process.exit(1)
}

async function api(path, { method = 'GET', token, body } = {}) {
  const res = await fetch(`${base}/api/v2${path}`, {
    method,
    headers: {
      accept: 'application/json',
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch {}
  return { status: res.status, json, text }
}

const login = await api('/auth/login', { method: 'POST', body: { email, password } })
console.log('login:', login.status, Object.keys(login.json ?? {}))
const token = login.json?.access_token
if (!token) process.exit(1)

const me = await api('/auth/me', { token })
console.log('me:', me.status, me.json?.name)

const groups = await api('/groups', { token })
console.log('groups:', groups.status)
for (const g of groups.json ?? []) console.log('  ', g.id, g.name)

if (groupId) {
  const msgs = await api(`/groups/${groupId}/messages?limit=5`, { token })
  console.log('messages:', msgs.status, '条数', msgs.json?.length)
  const first = msgs.json?.[0]
  if (first) console.log('  字段:', Object.keys(first).join(', '))
  if (first) console.log('  样本:', JSON.stringify({ sender_type: first.sender_type, message_type: first.message_type, created_at: first.created_at, content: String(first.content).slice(0, 60) }))
  const members = await api(`/groups/${groupId}/members`, { token })
  console.log('members:', members.status, (members.json ?? []).map((m) => `${m.user_id}=${m.display_name}`).join(', '))
  if (doPost) {
    const post = await api(`/groups/${groupId}/messages`, { method: 'POST', token, body: { content: '[roundtable-bridge 探测消息，可忽略]', attachments: [] } })
    console.log('post:', post.status, Object.keys(post.json ?? {}))
  }
}
```

- [ ] **Step 4: 跑 R1 和 R2，记录结果**

先确认 9router 已启动（在 `C:\Users\张明\9router` 目录 `npm run dev` 或已构建的 `npm start`）。

Run: `npm run probe:llm`
Expected: 两行 `HTTP 200`。记下 `response_format=true` 那行的"可解析为 JSON"是 true 还是 false。

Run: `npm run probe:multica`
Expected: `workspace list: exit 0`，`--priority` 说明一行，`agent list` 和 `project list` 各输出前 300 字。记下 agent 名和 project id，填进 `roundtable.config.json`。

把两次输出的关键行写进 `docs/probe-results.md`：

```markdown
# 探测结果

| 编号 | 日期 | 结论 |
|---|---|---|
| R1 9router response_format | 2026-09-28 | （填：透传 / 不透传，HTTP 状态） |
| R2 multica.exe 免 shell spawn | 2026-09-28 | 不经 shell 直接 `spawn('multica', args)` 就能执行 PATH 上的 `multica.exe`（实测版本 0.6.0），但当前登录会话已过期：`workspace list --output json` 等命令 exit 3、stdout 是纯文本过期提示而非 JSON；`--priority` 是纯字符串标志，帮助文本未列出枚举值。详见 `docs/probe-results.md`。 |
| R3 qunica REST | （装好后填） | （填：登录/读/发各自状态码，消息字段列表） |

## R2 附：agent 与 project

（粘贴 agent list / project list 的 id 和 name）
```

R3 在 qunica 安装后再跑（Task 15 之前）。

- [ ] **Step 5: 提交**

```bash
git add probes docs/probe-results.md
git commit -m "chore: risk probes for 9router, multica spawn and qunica API

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 8: 本地文件来源

**Files:**
- Create: `src/source/types.ts`
- Create: `src/source/roles.ts`
- Create: `src/source/file.ts`
- Create: `test/fixtures/sample-transcript.md`
- Test: `test/roles.test.ts`
- Test: `test/file-source.test.ts`

- [ ] **Step 1: 写夹具 test/fixtures/sample-transcript.md**

```markdown
# STW 支付方案讨论

## 我
我们要在本周内把米粒畅付接进 STW，先讨论回调怎么做幂等。

## 主持人
先请技术视角说明现状。

## 技术视角
现在回调直接更新 orders 表，没有幂等键。建议以 out_trade_no 做唯一约束，重复回调直接返回成功。

## 唱反调的
只做唯一约束不够，支付宝式的"金额不一致"回调也要拒绝。

## 主持人
共识：回调按 out_trade_no 幂等，校验金额。行动项：后端实现幂等回调，补集成测试。
```

- [ ] **Step 2: 写失败测试**

`test/file-source.test.ts`:

```ts
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createFileSource, parseJsonlTranscript, parseMarkdownTranscript, renderTranscriptMarkdown,
} from '../src/source/file.js'

const dirs: string[] = []
async function tmp(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'rt-'))
  dirs.push(d)
  return d
}
after(() => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))))

test('parseMarkdownTranscript 解析标题、发言人和角色', async () => {
  const md = await readFile('test/fixtures/sample-transcript.md', 'utf8')
  const t = parseMarkdownTranscript(md)
  assert.equal(t.title, 'STW 支付方案讨论')
  assert.equal(t.messages.length, 5)
  assert.deepEqual(t.messages.map((m) => m.role), ['human', 'moderator', 'agent', 'agent', 'moderator'])
  assert.equal(t.messages[2].speaker, '技术视角')
  assert.match(t.messages[2].text, /out_trade_no/)
})

test('parseMarkdownTranscript 没有标题时用默认', () => {
  const t = parseMarkdownTranscript('## A\n你好')
  assert.equal(t.title, '未命名讨论')
  assert.equal(t.messages[0].text, '你好')
})

test('parseJsonlTranscript 首行可为标题', () => {
  const t = parseJsonlTranscript('{"title":"T"}\n{"speaker":"A","role":"agent","text":"x"}\n\n{"speaker":"我","role":"human","text":"y","at":"2026-09-28T00:00:00Z"}')
  assert.equal(t.title, 'T')
  assert.equal(t.messages.length, 2)
  assert.equal(t.messages[1].at, '2026-09-28T00:00:00Z')
})

test('renderTranscriptMarkdown 与 parse 互逆', async () => {
  const md = await readFile('test/fixtures/sample-transcript.md', 'utf8')
  const t = parseMarkdownTranscript(md)
  const again = parseMarkdownTranscript(renderTranscriptMarkdown(t))
  assert.deepEqual(again, t)
})

test('createFileSource 按扩展名选解析器', async () => {
  const t = await createFileSource('test/fixtures/sample-transcript.md').load()
  assert.equal(t.source, 'file')
  assert.equal(t.messages.length, 5)
})

test('parseMarkdownTranscript 去掉开头的 UTF-8 BOM', () => {
  const t = parseMarkdownTranscript('\uFEFF# 带 BOM 的标题\n\n## A\n你好')
  assert.equal(t.title, '带 BOM 的标题')
  assert.equal(t.messages.length, 1)
  assert.equal(t.messages[0].speaker, 'A')
})

test('parseMarkdownTranscript 只有空白的 "## " 不算发言人，制表符分隔算', () => {
  const t = parseMarkdownTranscript('## A\n第一段\n##   \n第二段\n##\tB\n第三段')
  assert.deepEqual(t.messages.map((m) => m.speaker), ['A', 'B'])
  assert.match(t.messages[0].text, /第一段[\s\S]*第二段/)
  assert.equal(t.messages[1].text, '第三段')
})

test('parseJsonlTranscript 去掉开头的 UTF-8 BOM', () => {
  const t = parseJsonlTranscript('\uFEFF{"title":"T"}\n{"speaker":"A","role":"agent","text":"x"}')
  assert.equal(t.title, 'T')
  assert.equal(t.messages.length, 1)
})

test('parseJsonlTranscript 某行不是 JSON 时报错带文件名和行号', () => {
  assert.throws(
    () => parseJsonlTranscript('{"title":"T"}\n\n{oops', 'talk.jsonl'),
    (e: unknown) => {
      assert.ok(e instanceof Error)
      assert.match(e.message, /talk\.jsonl:3/)
      assert.match(e.message, /JSON/)
      return true
    },
  )
})

test('parseJsonlTranscript 某行字段不合法时报错带文件名、行号和字段', () => {
  assert.throws(
    () => parseJsonlTranscript('{"speaker":"A","role":"agent","text":"ok"}\n{"speaker":"B","role":"boss","text":"x"}', 'talk.jsonl'),
    (e: unknown) => {
      assert.ok(e instanceof Error)
      assert.match(e.message, /talk\.jsonl:2/)
      assert.match(e.message, /role/)
      return true
    },
  )
})

test('createFileSource 解析 jsonl 出错时带上文件路径', async () => {
  const dir = await tmp()
  const path = join(dir, 'bad.jsonl')
  await writeFile(path, '{"speaker":"A","role":"agent"}\n', 'utf8')
  await assert.rejects(createFileSource(path).load(), (e: unknown) => {
    assert.ok(e instanceof Error)
    assert.ok(e.message.includes(`${path}:1`), e.message)
    assert.match(e.message, /text/)
    return true
  })
})
```

`test/roles.test.ts`:

```ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inferRole } from '../src/source/roles.js'

test('inferRole：我 / user / human / 你 是 human，不区分大小写', () => {
  for (const s of ['我', 'user', 'USER', 'Human', '你', ' 我 ']) assert.equal(inferRole(s), 'human', s)
})

test('inferRole：含"主持"或 moderator 是 moderator', () => {
  for (const s of ['主持人', '会议主持', 'Moderator', 'the moderator']) assert.equal(inferRole(s), 'moderator', s)
})

test('inferRole：其余都是 agent', () => {
  for (const s of ['技术视角', '唱反调的', 'PM', '用户研究']) assert.equal(inferRole(s), 'agent', s)
})
```

- [ ] **Step 3: 跑测试确认失败**

Run: `npm test`
Expected: FAIL，找不到 `../src/source/roles.js` 和 `../src/source/file.js`。

- [ ] **Step 4: 写 src/source/types.ts**

```ts
import type { Transcript } from '../types.js'

export interface TranscriptSource {
  load(): Promise<Transcript>
}
```

- [ ] **Step 5: 写 src/source/roles.ts**

file.ts 和 Task 15 的 qunica.ts 都要按发言人名字猜角色，放在单独的模块里共用。

```ts
import type { TranscriptMessage } from '../types.js'

/** 按发言人名字猜角色：file 来源和 qunica 来源共用同一套启发式 */
export function inferRole(speaker: string): TranscriptMessage['role'] {
  const s = speaker.trim()
  if (/^(我|user|human|你)$/i.test(s)) return 'human'
  if (/主持/.test(s) || /moderator/i.test(s)) return 'moderator'
  return 'agent'
}
```

- [ ] **Step 6: 写 src/source/file.ts**

```ts
import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'
import { z } from 'zod'
import { TranscriptMessageSchema, type Transcript, type TranscriptMessage } from '../types.js'
import { inferRole } from './roles.js'
import type { TranscriptSource } from './types.js'

export const DEFAULT_TITLE = '未命名讨论'

/** Windows 记事本等编辑器保存的 UTF-8 文件常带 BOM */
function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

/**
 * 格式：可选首行 "# 标题"；之后每条发言以 "## 发言者" 开头，正文延续到下一个 "## "。
 * 只有空白的 "## " 行不算发言人，归入当前正文。
 */
export function parseMarkdownTranscript(md: string): Transcript {
  const lines = stripBom(md).replace(/\r\n/g, '\n').split('\n')
  let title = DEFAULT_TITLE
  const messages: TranscriptMessage[] = []
  let current: { speaker: string; body: string[] } | null = null
  const flush = () => {
    if (!current) return
    const text = current.body.join('\n').trim()
    if (text) messages.push({ speaker: current.speaker, role: inferRole(current.speaker), text })
    current = null
  }
  for (const line of lines) {
    if (/^#\s+/.test(line) && !current && messages.length === 0) {
      title = line.replace(/^#\s+/, '').trim() || DEFAULT_TITLE
      continue
    }
    const m = line.match(/^##[ \t]+(\S.*?)\s*$/)
    if (m) {
      flush()
      current = { speaker: m[1], body: [] }
      continue
    }
    if (current) current.body.push(line)
  }
  flush()
  return { source: 'file', title, messages }
}

/**
 * 每行一个 JSON：首行可为 {"title": ...}，其余为 {speaker, role, text, at?}。
 * 出错时报 "<file>:<行号>"，行号从 1 起、空行也计数。
 */
export function parseJsonlTranscript(text: string, file = '<jsonl>'): Transcript {
  let title = DEFAULT_TITLE
  const messages: TranscriptMessage[] = []
  const lines = stripBom(text).split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim()
    if (!line) continue
    const where = `${file}:${i + 1}`
    let obj: unknown
    try {
      obj = JSON.parse(line)
    } catch (e) {
      throw new Error(`${where}: 不是合法 JSON：${(e as Error).message}`)
    }
    const rec = obj !== null && typeof obj === 'object' ? (obj as Record<string, unknown>) : {}
    if (typeof rec.title === 'string' && messages.length === 0 && rec.speaker === undefined) {
      title = rec.title
      continue
    }
    const parsed = TranscriptMessageSchema.safeParse(obj)
    if (!parsed.success) {
      throw new Error(`${where}: 发言格式不对\n${z.prettifyError(parsed.error)}`)
    }
    messages.push(parsed.data)
  }
  return { source: 'file', title, messages }
}

export function renderTranscriptMarkdown(t: Transcript): string {
  const parts = [`# ${t.title}`, '']
  for (const m of t.messages) {
    parts.push(`## ${m.speaker}`, m.text, '')
  }
  return parts.join('\n')
}

export function createFileSource(path: string): TranscriptSource {
  return {
    async load() {
      const text = await readFile(path, 'utf8')
      return extname(path).toLowerCase() === '.jsonl' ? parseJsonlTranscript(text, path) : parseMarkdownTranscript(text)
    },
  }
}
```

- [ ] **Step 7: 跑测试**

Run: `npm test`
Expected: 全部通过，`# fail 0`。

- [ ] **Step 8: 提交**

```bash
git add src/source test/fixtures/sample-transcript.md test/roles.test.ts test/file-source.test.ts
git commit -m "feat: markdown and JSONL transcript sources

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 9: 提取

**Files:**
- Create: `src/extract/extract.ts`
- Test: `test/extract.test.ts`

- [ ] **Step 1: 写失败测试**

`test/extract.test.ts`:

```ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { z } from 'zod'
import { buildExtractUser, initialIssueState, runExtract } from '../src/extract/extract.js'
import type { LlmClient } from '../src/llm.js'
import type { Transcript } from '../src/types.js'

const transcript: Transcript = {
  source: 'file',
  title: '支付',
  messages: [
    { speaker: '我', role: 'human', text: '要做幂等' },
    { speaker: '技术视角', role: 'agent', text: '用 out_trade_no' },
  ],
}

const llmReply = {
  summary: '讨论了回调幂等',
  decisions: ['按 out_trade_no 幂等'],
  disagreements: [],
  open_questions: ['金额不一致怎么处理'],
  action_items: [
    { title: '实现幂等回调', description: '后端…', rationale: '避免重复入账', suggested_role: 'engineer', priority: 'high' },
    { title: '补集成测试', description: '…', rationale: '…', suggested_role: 'engineer', priority: 'medium' },
  ],
}

function fakeLlm(): LlmClient & { lastUser?: string } {
  const c: LlmClient & { lastUser?: string } = {
    async chatJson<T>(schema: z.ZodType<T>, _s: string, user: string) {
      c.lastUser = user
      return schema.parse(llmReply)
    },
    async chatText() { return '' },
    async ping() {},
  }
  return c
}

test('buildExtractUser 带标题、编号和发言人', () => {
  const u = buildExtractUser(transcript)
  assert.match(u, /支付/)
  assert.match(u, /1\. \[human\] 我：要做幂等/)
  assert.match(u, /2\. \[agent\] 技术视角：用 out_trade_no/)
})

test('runExtract 补齐 id、model、extracted_at', async () => {
  const llm = fakeLlm()
  const e = await runExtract(llm, transcript, 'cc/x', new Date('2026-09-28T01:02:03Z'))
  assert.deepEqual(e.action_items.map((a) => a.id), ['a1', 'a2'])
  assert.equal(e.model, 'cc/x')
  assert.equal(e.extracted_at, '2026-09-28T01:02:03.000Z')
  assert.match(llm.lastUser ?? '', /out_trade_no/)
})

test('initialIssueState 全部 proposed 并解析指派', async () => {
  const e = await runExtract(fakeLlm(), transcript, 'm')
  const s = initialIssueState(e, (role) => (role === 'engineer' ? 'codex-dev' : 'pm'))
  assert.equal(s.items.length, 2)
  assert.equal(s.items[0].status, 'proposed')
  assert.equal(s.items[0].assignee, 'codex-dev')
  assert.equal(s.items[0].title, '实现幂等回调')
})

function captureWarn<T>(fn: () => Promise<T>): Promise<{ result: T; warnings: string[] }> {
  const warnings: string[] = []
  const orig = console.warn
  console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(' ')) }
  return fn().then((result) => ({ result, warnings })).finally(() => { console.warn = orig })
}

test('runExtract 提示词超过 60000 字符时警告并给出实际长度', async () => {
  const long: Transcript = { ...transcript, messages: [{ speaker: '我', role: 'human', text: 'a'.repeat(61_000) }] }
  const { warnings } = await captureWarn(() => runExtract(fakeLlm(), long, 'm'))
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /转录很长/)
  assert.match(warnings[0], /--since/)
  const n = Number(warnings[0].match(/（(\d+) 字符）/)?.[1])
  assert.equal(n, buildExtractUser(long).length)
})

test('runExtract 提示词不长时不警告', async () => {
  const { warnings } = await captureWarn(() => runExtract(fakeLlm(), transcript, 'm'))
  assert.deepEqual(warnings, [])
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npm test`
Expected: FAIL，找不到 `../src/extract/extract.js`。

- [ ] **Step 3: 写 src/extract/extract.ts**

```ts
import type { LlmClient } from '../llm.js'
import { ExtractLlmSchema, type Extract, type IssueState, type Transcript } from '../types.js'

export const EXTRACT_SYSTEM = `你是一场产品/技术讨论的会议秘书。阅读完整讨论记录，用中文输出一个 JSON 对象，字段：
- summary: 一段话总结讨论走向（200 字内）
- decisions: 已达成共识的决定，每条一句话，只写讨论里真的定下来的
- disagreements: 仍有分歧的点
- open_questions: 需要人来拍板或补信息的问题
- action_items: 可以直接派给一个执行者的任务，每项含
  - title: 一句话标题（30 字内，动词开头）
  - description: 给执行者看的完整说明：背景、要做什么、验收标准。执行者没有参加讨论，写清楚
  - rationale: 讨论中为什么这样定
  - suggested_role: 最合适的角色，从 engineer / product / design / ops / qa 里选一个
  - priority: high / medium / low
规则：行动项必须是讨论里明确要做的事，不要自己发明；没有行动项就返回空数组；只输出 JSON。`

export function buildExtractUser(t: Transcript): string {
  const lines = t.messages.map((m, i) => `${i + 1}. [${m.role}] ${m.speaker}：${m.text.replace(/\s*\n\s*/g, ' ')}`)
  return `讨论标题：${t.title}\n共 ${t.messages.length} 条发言。\n\n${lines.join('\n')}`
}

/** 超过这个长度的提示词大概率撑爆模型上下文，只警告不拦截 */
export const LONG_PROMPT_CHARS = 60_000

export async function runExtract(llm: LlmClient, t: Transcript, model: string, now = new Date()): Promise<Extract> {
  const user = buildExtractUser(t)
  if (user.length > LONG_PROMPT_CHARS) {
    console.warn(`转录很长（${user.length} 字符），可能超出模型上下文，考虑用 --since 缩小范围`)
  }
  const raw = await llm.chatJson(ExtractLlmSchema, EXTRACT_SYSTEM, user)
  return {
    ...raw,
    action_items: raw.action_items.map((a, i) => ({ ...a, id: `a${i + 1}` })),
    model,
    extracted_at: now.toISOString(),
  }
}

export function initialIssueState(e: Extract, resolveAgent: (role: string) => string): IssueState {
  return {
    items: e.action_items.map((a) => ({
      id: a.id,
      title: a.title,
      status: 'proposed' as const,
      assignee: resolveAgent(a.suggested_role),
    })),
  }
}
```

- [ ] **Step 4: 跑测试**

Run: `npm test`
Expected: 全部通过，`# fail 0`。

- [ ] **Step 5: 提交**

```bash
git add src/extract/extract.ts test/extract.test.ts
git commit -m "feat: extract decisions and action items via 9router

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 10: CLI 入口与 `extract --file`

**Files:**
- Create: `src/cli.ts`
- Create: `src/commands/extract.ts`

- [ ] **Step 1: 写 src/commands/extract.ts**

```ts
import { join } from 'node:path'
import { loadConfig, resolveAgent } from '../config.js'
import { initialIssueState, runExtract } from '../extract/extract.js'
import { createLlm } from '../llm.js'
import { createFileSource, renderTranscriptMarkdown } from '../source/file.js'
import type { TranscriptSource } from '../source/types.js'
import { EXTRACT_FILE, ISSUES_FILE, TRANSCRIPT_FILE, createSessionDir, writeAtomic } from '../store.js'

export type ExtractArgs = { file?: string; qunica?: string; thread?: string; since?: string; config?: string }

export async function extractCommand(args: ExtractArgs, makeQunicaSource?: (a: ExtractArgs) => Promise<TranscriptSource>): Promise<string> {
  const cfg = await loadConfig(args.config)
  let source: TranscriptSource
  if (args.file) source = createFileSource(args.file)
  else if (args.qunica && makeQunicaSource) source = await makeQunicaSource(args)
  else throw new Error('请指定 --file <路径> 或 --qunica <groupId>')

  const llm = createLlm(cfg.llm)
  await llm.ping()

  const transcript = await source.load()
  if (transcript.messages.length === 0) throw new Error('讨论记录为空')
  const dir = await createSessionDir(cfg.sessionsDir, transcript.title)
  await writeAtomic(join(dir, TRANSCRIPT_FILE), renderTranscriptMarkdown(transcript))

  const extract = await runExtract(llm, transcript, cfg.llm.model)
  await writeAtomic(join(dir, EXTRACT_FILE), JSON.stringify(extract, null, 2))
  await writeAtomic(join(dir, ISSUES_FILE), JSON.stringify(initialIssueState(extract, (r) => resolveAgent(cfg, r)), null, 2))

  console.log(`会话目录：${dir}\n`)
  console.log(`摘要：${extract.summary}\n`)
  console.log('决议：')
  for (const d of extract.decisions) console.log(`  - ${d}`)
  if (extract.open_questions.length) {
    console.log('待定：')
    for (const q of extract.open_questions) console.log(`  - ${q}`)
  }
  console.log('\n行动项：')
  for (const a of extract.action_items) console.log(`  [${a.id}] ${a.priority.padEnd(6)} ${a.title}  → ${resolveAgent(cfg, a.suggested_role)}`)
  console.log(`\n下一步：npm run bridge -- handoff "${dir}"`)
  return dir
}
```

- [ ] **Step 2: 写 src/cli.ts**

```ts
import { parseArgs } from 'node:util'
import { extractCommand } from './commands/extract.js'

const USAGE = `用法：
  bridge extract --file <transcript.md|.jsonl> [--config <file>]
  bridge extract --qunica <groupId> [--thread <threadId>] [--since <ISO时间>]
  bridge handoff <会话目录>
  bridge sync <会话目录> [--post] [--summarize]`

async function main(argv: string[]) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      file: { type: 'string' },
      qunica: { type: 'string' },
      thread: { type: 'string' },
      since: { type: 'string' },
      config: { type: 'string' },
      post: { type: 'boolean', default: false },
      summarize: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  })
  const [cmd, target] = positionals
  if (values.help || !cmd) {
    console.log(USAGE)
    return
  }
  switch (cmd) {
    case 'extract':
      await extractCommand({ file: values.file, qunica: values.qunica, thread: values.thread, since: values.since, config: values.config })
      return
    case 'handoff':
    case 'sync':
      throw new Error(`${cmd} 尚未实现（见后续任务）`)
    default:
      throw new Error(`未知命令 ${cmd}\n${USAGE}`)
  }
  void target
}

main(process.argv.slice(2)).catch((err: unknown) => {
  console.error(`错误：${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
})
```

- [ ] **Step 3: 类型检查**

Run: `npm run typecheck`
Expected: 无输出（0 错误）。

- [ ] **Step 4: 手动跑一次**

先按 `roundtable.config.example.json` 复制出 `roundtable.config.json`，填入 R2 探测得到的 project id 和 agent 名。确认 9router 在运行。

Run: `npm run bridge -- extract --file test/fixtures/sample-transcript.md`
Expected: 打印会话目录、摘要、决议、行动项；`sessions/2026-09-28-STW-支付方案讨论/` 下有 `transcript.md`、`extract.json`、`issues.json`。

若 9router 没跑，Expected: `错误：无法连接 9router：...`，并且不创建会话目录。

- [ ] **Step 5: 提交**

```bash
git add src/cli.ts src/commands/extract.ts
git commit -m "feat: cli entry with extract --file

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 11: 三步建 issue

**Files:**
- Create: `src/handoff/create.ts`
- Test: `test/create.test.ts`

- [ ] **Step 1: 写失败测试**

`test/create.test.ts`:

```ts
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Config } from '../src/config.js'
import { buildAssignArgs, buildCreateArgs, buildTodoArgs, createOne, renderDescription } from '../src/handoff/create.js'
import { MulticaCliError, type MulticaRunner, type RunOpts } from '../src/multica/cli.js'
import { IssueItemSchema, type ActionItem, type IssueItem } from '../src/types.js'

const cfg: Config = {
  llm: { baseUrl: 'x', model: 'm', apiKeyEnv: 'K' },
  qunica: { baseUrl: 'q', tokenEnv: 'T' },
  multica: { bin: 'multica', projectId: 'proj-1', roleToAgent: {}, defaultAgent: 'pm' },
  sessionsDir: 'sessions',
}
const action: ActionItem = { id: 'a1', title: '实现幂等回调', description: '后端…', rationale: '避免重复', suggested_role: 'engineer', priority: 'high' }
const item: IssueItem = { id: 'a1', title: '实现幂等回调', status: 'proposed', assignee: 'codex-dev' }

/** multica 0.6.0 会话过期时的真实提示（见 docs/probe-results.md R2） */
const EXPIRED = 'Your session has expired or you are not signed in. Run `multica login` to sign in again.'

const dirs: string[] = []
async function tmp(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'rt-'))
  dirs.push(d)
  return d
}
after(() => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))))

type Call = { method: 'json' | 'raw'; args: string[]; opts?: RunOpts }

/** json 和 raw 共用一份脚本与一份有序的调用记录，好断言每一步用的是哪个方法 */
function fakeRunner(script: Array<unknown | Error>) {
  const calls: Call[] = []
  const next = (method: Call['method'], args: string[], opts?: RunOpts) => {
    calls.push({ method, args, opts })
    const v = script.shift()
    if (v instanceof Error) throw v
    return v
  }
  const runner: MulticaRunner = {
    async json<T>(args: string[], opts?: RunOpts) { return next('json', args, opts) as T },
    async raw(args: string[], opts?: RunOpts) { return String(next('raw', args, opts) ?? '') },
  }
  return { runner, calls }
}

/** 写进 issues.json 再读回来必须仍然符合 schema，否则整个文件会变得不可读 */
function roundTrips(out: IssueItem): boolean {
  return IssueItemSchema.safeParse(JSON.parse(JSON.stringify(out))).success
}

test('参数构造', () => {
  assert.deepEqual(buildCreateArgs(item, action, cfg, 'desc-a1.md'), [
    'issue', 'create', '--title', '实现幂等回调', '--description-file', 'desc-a1.md',
    '--priority', 'high', '--status', 'backlog', '--project', 'proj-1',
  ])
  assert.deepEqual(buildAssignArgs('id-1', 'codex-dev'), ['issue', 'assign', 'id-1', '--to', 'codex-dev', '--no-start'])
  assert.deepEqual(buildTodoArgs('id-1'), ['issue', 'status', 'id-1', 'todo'])
})

test('renderDescription 带验收信息与来源行', () => {
  const d = renderDescription(action, '支付', '2026-09-28')
  assert.match(d, /后端…/)
  assert.match(d, /避免重复/)
  assert.match(d, /来源：roundtable 讨论「支付」2026-09-28/)
})

test('createOne 成功走完三步并写描述文件', async () => {
  const dir = await tmp()
  // assign / status 子命令可能什么都不打印，所以脚本里给空串
  const { runner, calls } = fakeRunner([
    { id: 'id-1', identifier: 'STW-12' },
    '',
    '',
  ])
  const out = await createOne({ runner, cfg, sessionDir: dir, sessionTitle: '支付', now: () => new Date('2026-09-28T00:00:00Z') }, item, action)
  assert.equal(out.status, 'created')
  assert.deepEqual(out.multica, { issueId: 'id-1', key: 'STW-12' })
  assert.equal(out.assignee, 'codex-dev')
  assert.equal(out.step, undefined)
  assert.equal(out.createdAt, '2026-09-28T00:00:00.000Z')
  // create 需要解析返回的 issue，用 json；assign / todo 不依赖输出，用 raw（json 会因空输出抛 parse_error）
  assert.deepEqual(calls.map((c) => [c.method, c.args[1]]), [['json', 'create'], ['raw', 'assign'], ['raw', 'status']])
  assert.equal(calls[0].opts?.cwd, dir)
  assert.equal(calls[1].opts?.cwd, undefined)
  assert.match(await readFile(join(dir, 'desc-a1.md'), 'utf8'), /后端…/)
  assert.ok(roundTrips(out))
})

test('createOne 描述里的来源日期用本地日期，与会话目录名一致', async () => {
  const dir = await tmp()
  const { runner } = fakeRunner([{ id: 'id-1', identifier: 'STW-12' }, '', ''])
  // 本地时间 2026-09-29 00:30：在 UTC 以东的时区里 toISOString 还是 09-28
  await createOne({ runner, cfg, sessionDir: dir, sessionTitle: '支付', now: () => new Date(2026, 8, 29, 0, 30) }, item, action)
  assert.match(await readFile(join(dir, 'desc-a1.md'), 'utf8'), /来源：roundtable 讨论「支付」2026-09-29/)
})

test('createOne 返回的 issue 没有 identifier 时 key 退回 id', async () => {
  const dir = await tmp()
  const { runner } = fakeRunner([{ id: 'id-1' }, '', ''])
  const out = await createOne({ runner, cfg, sessionDir: dir, sessionTitle: '支付' }, item, action)
  assert.equal(out.status, 'created')
  assert.deepEqual(out.multica, { issueId: 'id-1', key: 'id-1' })
})

test('createOne 对 issue create 返回的 JSON 里没有 id 时干净地失败在 create 步', async () => {
  const dir = await tmp()
  // 0.6.0 的 issue create --output json 形状未探测过；list 类命令就有 {items: []} 这种包一层的情况
  const { runner, calls } = fakeRunner([{ issue: { id: 'id-1', identifier: 'STW-1' } }, '', ''])
  const out = await createOne({ runner, cfg, sessionDir: dir, sessionTitle: '支付' }, item, action)
  assert.equal(out.status, 'failed')
  assert.equal(out.step, 'create')
  assert.equal(out.multica, undefined)
  assert.match(out.error ?? '', /id 字段/)
  assert.match(out.error ?? '', /issue/)
  assert.match(out.error ?? '', /重复/)
  assert.equal(calls.length, 1, 'assign 不应被尝试')
  assert.ok(roundTrips(out), '失败项写回 issues.json 后必须仍然可读')
})

test('createOne 指派失败时记录 step=assign 并保留 issueId', async () => {
  const dir = await tmp()
  const { runner } = fakeRunner([
    { id: 'id-1', identifier: 'STW-12' },
    new MulticaCliError('agent not found', 'cli_error', 'agent not found'),
  ])
  const out = await createOne({ runner, cfg, sessionDir: dir, sessionTitle: '支付' }, item, action)
  assert.equal(out.status, 'failed')
  assert.equal(out.step, 'assign')
  assert.equal(out.multica?.issueId, 'id-1')
  assert.match(out.error ?? '', /agent not found/)
  assert.ok(roundTrips(out))
})

test('createOne 记录的 error 带上 CLI 的原始输出（auth 的提示是泛化措辞）', async () => {
  const dir = await tmp()
  const { runner } = fakeRunner([new MulticaCliError('multica 未登录或会话已过期，请先运行 multica login', 'auth', EXPIRED)])
  const out = await createOne({ runner, cfg, sessionDir: dir, sessionTitle: '支付' }, item, action)
  assert.equal(out.status, 'failed')
  assert.equal(out.step, 'create')
  assert.match(out.error ?? '', /multica login/)
  assert.match(out.error ?? '', /session has expired/)
})

test('createOne 从 assign 续做时不再 create', async () => {
  const dir = await tmp()
  const { runner, calls } = fakeRunner(['', ''])
  const failed: IssueItem = { ...item, status: 'failed', step: 'assign', multica: { issueId: 'id-1', key: 'STW-12' } }
  const out = await createOne({ runner, cfg, sessionDir: dir, sessionTitle: '支付' }, failed, action)
  assert.equal(out.status, 'created')
  assert.equal(out.error, undefined)
  assert.deepEqual(calls.map((c) => [c.method, c.args[1]]), [['raw', 'assign'], ['raw', 'status']])
})

test('createOne 从 todo 续做时只跑 status', async () => {
  const dir = await tmp()
  const { runner, calls } = fakeRunner([''])
  const failed: IssueItem = { ...item, status: 'failed', step: 'todo', assignee: 'codex-dev', multica: { issueId: 'id-1', key: 'STW-12' }, error: 'x' }
  const out = await createOne({ runner, cfg, sessionDir: dir, sessionTitle: '支付' }, failed, action)
  assert.equal(out.status, 'created')
  assert.deepEqual(calls.map((c) => [c.method, c.args]), [['raw', ['issue', 'status', 'id-1', 'todo']]])
})

test('createOne 续做时 issues.json 里没有 multica → 中文提示，不调 CLI，不反复报 TypeError', async () => {
  const dir = await tmp()
  const { runner, calls } = fakeRunner(['', ''])
  const failed: IssueItem = { ...item, status: 'failed', step: 'assign', error: 'x' }
  const out = await createOne({ runner, cfg, sessionDir: dir, sessionTitle: '支付' }, failed, action)
  assert.equal(out.status, 'failed')
  assert.equal(out.step, 'assign')
  assert.match(out.error ?? '', /multica\.issueId/)
  assert.match(out.error ?? '', /create/)
  assert.doesNotMatch(out.error ?? '', /Cannot read properties/)
  assert.equal(calls.length, 0)
  assert.ok(roundTrips(out))
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npm test`
Expected: FAIL，找不到 `../src/handoff/create.js`。

- [ ] **Step 3: 写 src/handoff/create.ts**

```ts
import { join } from 'node:path'
import { z } from 'zod'
import type { Config } from '../config.js'
import { MulticaCliError, type MulticaRunner } from '../multica/cli.js'
import { IssueCreatedSchema } from '../multica/types.js'
import { localDateString, writeAtomic } from '../store.js'
import type { ActionItem, IssueItem } from '../types.js'

export type CreateDeps = {
  runner: MulticaRunner
  cfg: Config
  sessionDir: string
  sessionTitle: string
  now?: () => Date
}

export function renderDescription(a: ActionItem, sessionTitle: string, date: string): string {
  return [
    a.description.trim(),
    '',
    '## 为什么这样定',
    a.rationale.trim(),
    '',
    `来源：roundtable 讨论「${sessionTitle}」${date}`,
    '',
  ].join('\n')
}

export function buildCreateArgs(item: IssueItem, a: ActionItem, cfg: Config, descFile: string): string[] {
  const args = ['issue', 'create', '--title', item.title, '--description-file', descFile, '--priority', a.priority, '--status', 'backlog']
  if (cfg.multica.projectId) args.push('--project', cfg.multica.projectId)
  return args
}

export function buildAssignArgs(issueId: string, agent: string): string[] {
  return ['issue', 'assign', issueId, '--to', agent, '--no-start']
}

export function buildTodoArgs(issueId: string): string[] {
  return ['issue', 'status', issueId, 'todo']
}

type Step = NonNullable<IssueItem['step']>
const ORDER: Step[] = ['create', 'assign', 'todo']

/** issue create 的 JSON 对不上 IssueCreatedSchema 时抛 parse_error；issue 可能已经建好，提示用户先核对再重试 */
function parseCreated(raw: unknown): z.infer<typeof IssueCreatedSchema> {
  const r = IssueCreatedSchema.safeParse(raw)
  if (r.success) return r.data
  const shape = raw && typeof raw === 'object'
    ? `顶层字段：${Object.keys(raw).join(', ') || '（空对象）'}`
    : `返回值是 ${typeof raw}`
  throw new MulticaCliError(
    `issue create 返回的 JSON 里没有可用的 id 字段（${shape}）：${z.prettifyError(r.error)}。issue 可能已在 multica 建好，重试前请先到 multica 里核对，避免重复创建`,
    'parse_error',
    JSON.stringify(raw)?.slice(0, 500),
  )
}

/** 记进 issues.json 的错误：MulticaCliError 的泛化提示（如 auth）后面补上 CLI 的原始输出 */
function describeError(e: unknown): string {
  if (!(e instanceof Error)) return String(e)
  if (e instanceof MulticaCliError && e.stderr && !e.message.includes(e.stderr)) return `${e.message}\n${e.stderr}`
  return e.message
}

/**
 * 三步：create（不带 assignee，状态 backlog）→ assign（--no-start）→ status todo。
 * 失败的项从 item.step 记录的那一步续做。
 * 只有 create 需要解析返回的 issue（json）；assign / status 可能什么都不打印，
 * 用 raw 以免 json() 因空输出抛 parse_error，导致下次重试重复建 issue。
 * 返回的 IssueItem 必须始终符合 IssueItemSchema：它会被原样写进 issues.json。
 */
export async function createOne(deps: CreateDeps, item: IssueItem, a: ActionItem): Promise<IssueItem> {
  const now = deps.now ?? (() => new Date())
  const agent = item.assignee ?? deps.cfg.multica.defaultAgent
  let state: IssueItem = { ...item, error: undefined }
  const startAt = item.status === 'failed' && item.step ? ORDER.indexOf(item.step) : 0

  if (startAt > 0 && !item.multica) {
    return {
      ...state,
      status: 'failed',
      step: item.step,
      error: `这一项停在 ${item.step} 步，但 issues.json 里没有 multica.issueId，请手工补上，或把 step 改回 create 重新建 issue`,
    }
  }

  for (const step of ORDER.slice(startAt)) {
    try {
      if (step === 'create') {
        const descFile = `desc-${item.id}.md`
        await writeAtomic(join(deps.sessionDir, descFile), renderDescription(a, deps.sessionTitle, localDateString(now())))
        const raw = await deps.runner.json<unknown>(buildCreateArgs(state, a, deps.cfg, descFile), { cwd: deps.sessionDir })
        const issue = parseCreated(raw)
        state = { ...state, multica: { issueId: issue.id, key: issue.identifier ?? issue.id } }
      } else if (step === 'assign') {
        // 上面的守卫保证续做时 multica 一定在；create 一步成功后也一定在
        await deps.runner.raw(buildAssignArgs(state.multica!.issueId, agent))
        state = { ...state, assignee: agent }
      } else {
        await deps.runner.raw(buildTodoArgs(state.multica!.issueId))
      }
    } catch (e) {
      return { ...state, status: 'failed', step, error: describeError(e) }
    }
  }
  return { ...state, status: 'created', step: undefined, createdAt: now().toISOString() }
}
```

- [ ] **Step 4: 跑测试**

Run: `npm test`
Expected: 全部通过，`# fail 0`。

- [ ] **Step 5: 提交**

```bash
git add src/handoff/create.ts test/create.test.ts
git commit -m "feat: three-step multica issue creation with resume

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 12: 终端确认交互

**Files:**
- Create: `src/handoff/review.ts`
- Test: `test/review.test.ts`

- [ ] **Step 1: 写失败测试**

`test/review.test.ts`:

```ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseCommand, reviewItems, type ReviewIo } from '../src/handoff/review.js'
import type { ActionItem, IssueItem } from '../src/types.js'

const actions: ActionItem[] = [
  { id: 'a1', title: 't1', description: 'd1', rationale: 'r', suggested_role: 'engineer', priority: 'high' },
  { id: 'a2', title: 't2', description: 'd2', rationale: 'r', suggested_role: 'product', priority: 'low' },
]
const items: IssueItem[] = [
  { id: 'a1', title: 't1', status: 'proposed', assignee: 'dev' },
  { id: 'a2', title: 't2', status: 'proposed', assignee: 'pm' },
]

function scriptedIo(answers: string[]) {
  const printed: string[] = []
  const io: ReviewIo = {
    print: (l) => printed.push(l),
    ask: async () => answers.shift() ?? 'q',
  }
  return { io, printed }
}

test('parseCommand 各种输入', () => {
  assert.deepEqual(parseCommand('all', 2), { kind: 'all' })
  assert.deepEqual(parseCommand('1,2', 2), { kind: 'select', indexes: [0, 1] })
  assert.deepEqual(parseCommand('e2', 2), { kind: 'edit', index: 1 })
  assert.deepEqual(parseCommand('a1 codex-dev', 2), { kind: 'assign', index: 0, agent: 'codex-dev' })
  assert.deepEqual(parseCommand('d2', 2), { kind: 'describe', index: 1 })
  assert.deepEqual(parseCommand('q', 2), { kind: 'quit' })
  assert.equal(parseCommand('3', 2).kind, 'invalid')
  assert.equal(parseCommand('e9', 2).kind, 'invalid')
  assert.equal(parseCommand('', 2).kind, 'invalid')
})

test('parseCommand 边界：0 越界、重复编号去重、逗号两边可有空格', () => {
  assert.deepEqual(parseCommand('0', 2), { kind: 'invalid', reason: '编号超出范围' })
  assert.deepEqual(parseCommand('1,1', 2), { kind: 'select', indexes: [0] })
  assert.deepEqual(parseCommand('1, 2', 2), { kind: 'select', indexes: [0, 1] })
})

test('parseCommand 接受中文输入法的全角逗号和全角数字', () => {
  assert.deepEqual(parseCommand('１，２', 2), { kind: 'select', indexes: [0, 1] })
  assert.deepEqual(parseCommand('ｅ２', 2), { kind: 'edit', index: 1 })
})

test('parseCommand 命令字母不分大小写，agent 名保留原样', () => {
  assert.deepEqual(parseCommand('E2', 2), { kind: 'edit', index: 1 })
  assert.deepEqual(parseCommand('D1', 2), { kind: 'describe', index: 0 })
  assert.deepEqual(parseCommand('Q', 2), { kind: 'quit' })
  assert.deepEqual(parseCommand('ALL', 2), { kind: 'all' })
  assert.deepEqual(parseCommand('A1 Codex-Dev', 2), { kind: 'assign', index: 0, agent: 'Codex-Dev' })
})

test('parseCommand a 后面没有 agent 名时说清楚缺什么', () => {
  const c = parseCommand('a1', 2)
  assert.ok(c.kind === 'invalid' && /agent 名/.test(c.reason), JSON.stringify(c))
})

test('reviewItems 选择子集', async () => {
  const { io } = scriptedIo(['2'])
  const r = await reviewItems(items, actions, io)
  assert.deepEqual(r.selected.map((i) => i.id), ['a2'])
})

test('reviewItems 改标题和指派后 all，且不改动传入的数组', async () => {
  const { io, printed } = scriptedIo(['e1', '新标题', 'a2 codex-dev', 'd2', 'all'])
  const r = await reviewItems(items, actions, io)
  assert.equal(r.selected[0].title, '新标题')
  assert.equal(r.selected[1].assignee, 'codex-dev')
  assert.ok(printed.some((l) => l.includes('d2')))
  assert.equal(items[0].title, 't1')
  assert.equal(items[1].assignee, 'pm')
})

test('reviewItems q 返回空', async () => {
  const { io } = scriptedIo(['q'])
  const r = await reviewItems(items, actions, io)
  assert.deepEqual(r.selected, [])
})

test('reviewItems 跳过非 proposed 项', async () => {
  const { io } = scriptedIo(['all'])
  const r = await reviewItems([{ ...items[0], status: 'created' }, items[1]], actions, io)
  assert.deepEqual(r.selected.map((i) => i.id), ['a2'])
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npm test`
Expected: FAIL，找不到 `../src/handoff/review.js`。

- [ ] **Step 3: 写 src/handoff/review.ts**

```ts
import { createInterface } from 'node:readline/promises'
import { stdin, stdout } from 'node:process'
import type { ActionItem, IssueItem } from '../types.js'

export type Command =
  | { kind: 'all' }
  | { kind: 'select'; indexes: number[] }
  | { kind: 'edit'; index: number }
  | { kind: 'assign'; index: number; agent: string }
  | { kind: 'describe'; index: number }
  | { kind: 'quit' }
  | { kind: 'invalid'; reason: string }

export type ReviewIo = {
  print(line: string): void
  ask(prompt: string): Promise<string>
}

const HELP = '输入：all | 1,3（选中编号）| e2（改标题）| a2 <agent>（改指派）| d2（看描述）| q（退出）'

/** 中文输入法常打出全角逗号、全角数字和全角字母，统一换成半角再解析 */
function normalize(input: string): string {
  return input
    .trim()
    .replace(/，/g, ',')
    .replace(/[０-９Ａ-Ｚａ-ｚ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
}

/** 命令字母不分大小写；agent 名保留用户输入的原样 */
export function parseCommand(input: string, count: number): Command {
  const s = normalize(input)
  const lower = s.toLowerCase()
  const inRange = (n: number) => Number.isInteger(n) && n >= 1 && n <= count
  if (lower === 'q') return { kind: 'quit' }
  if (lower === 'all') return { kind: 'all' }
  let m = s.match(/^e(\d+)$/i)
  if (m) return inRange(+m[1]) ? { kind: 'edit', index: +m[1] - 1 } : { kind: 'invalid', reason: '编号超出范围' }
  m = s.match(/^d(\d+)$/i)
  if (m) return inRange(+m[1]) ? { kind: 'describe', index: +m[1] - 1 } : { kind: 'invalid', reason: '编号超出范围' }
  m = s.match(/^a(\d+)\s+(\S+)$/i)
  if (m) return inRange(+m[1]) ? { kind: 'assign', index: +m[1] - 1, agent: m[2] } : { kind: 'invalid', reason: '编号超出范围' }
  if (/^a\d+$/i.test(s)) return { kind: 'invalid', reason: 'a 后面要跟 agent 名，例如 a2 codex-dev' }
  if (/^\d+(\s*,\s*\d+)*$/.test(s)) {
    const nums = s.split(',').map((x) => +x.trim())
    if (nums.every(inRange)) return { kind: 'select', indexes: [...new Set(nums)].map((n) => n - 1) }
    return { kind: 'invalid', reason: '编号超出范围' }
  }
  return { kind: 'invalid', reason: HELP }
}

function renderTable(items: IssueItem[], actions: ActionItem[]): string[] {
  return items.map((it, i) => {
    const a = actions.find((x) => x.id === it.id)
    const pri = (a?.priority ?? '').padEnd(6)
    const flag = it.status === 'proposed' ? ' ' : `(${it.status})`
    return `[${i + 1}] ${pri} ${it.title}  → ${it.assignee ?? '-'} ${flag}`
  })
}

export async function reviewItems(
  items: IssueItem[],
  actions: ActionItem[],
  io: ReviewIo,
): Promise<{ selected: IssueItem[] }> {
  const work = items.map((i) => ({ ...i }))
  for (;;) {
    io.print('')
    for (const line of renderTable(work, actions)) io.print(line)
    io.print(HELP)
    const cmd = parseCommand(await io.ask('> '), work.length)
    switch (cmd.kind) {
      case 'quit':
        return { selected: [] }
      case 'all':
        return { selected: work.filter((i) => i.status === 'proposed') }
      case 'select':
        return { selected: cmd.indexes.map((i) => work[i]).filter((i) => i.status === 'proposed') }
      case 'edit': {
        const title = (await io.ask(`新标题（当前：${work[cmd.index].title}）> `)).trim()
        if (title) work[cmd.index].title = title
        break
      }
      case 'assign':
        work[cmd.index].assignee = cmd.agent
        break
      case 'describe': {
        const a = actions.find((x) => x.id === work[cmd.index].id)
        io.print(`--- d${cmd.index + 1} ${work[cmd.index].title} ---`)
        io.print(a?.description ?? '（无描述）')
        io.print(`理由：${a?.rationale ?? ''}`)
        break
      }
      case 'invalid':
        io.print(`无法识别：${cmd.reason}`)
    }
  }
}

export function createConsoleIo(): ReviewIo & { close(): void } {
  const rl = createInterface({ input: stdin, output: stdout })
  return {
    print: (l) => console.log(l),
    ask: (p) => rl.question(p),
    close: () => rl.close(),
  }
}
```

- [ ] **Step 4: 跑测试**

Run: `npm test`
Expected: 全部通过，`# fail 0`。

- [ ] **Step 5: 提交**

```bash
git add src/handoff/review.ts test/review.test.ts
git commit -m "feat: terminal review loop for action items

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 13: `handoff` 命令

**Files:**
- Create: `src/commands/handoff.ts`
- Modify: `src/cli.ts`

- [ ] **Step 1: 写 src/commands/handoff.ts**

```ts
import { join } from 'node:path'
import { loadConfig } from '../config.js'
import { createOne } from '../handoff/create.js'
import { createConsoleIo, reviewItems, type ReviewIo } from '../handoff/review.js'
import { createMulticaRunner, ensureMultica, type MulticaRunner } from '../multica/cli.js'
import { EXTRACT_FILE, readIssueState, readJson, updateIssueState } from '../store.js'
import { ExtractSchema } from '../types.js'

export type HandoffDeps = { runner?: MulticaRunner; io?: ReviewIo & { close?(): void } }

export async function handoffCommand(sessionDir: string, configFile?: string, deps: HandoffDeps = {}): Promise<void> {
  const cfg = await loadConfig(configFile)
  const runner = deps.runner ?? createMulticaRunner(cfg.multica.bin)
  await ensureMultica(runner)

  const extract = await readJson(join(sessionDir, EXTRACT_FILE), ExtractSchema)
  const state = await readIssueState(sessionDir)
  const io = deps.io ?? createConsoleIo()
  try {
    io.print(`会话：${sessionDir}`)
    const failed = state.items.filter((i) => i.status === 'failed')
    if (failed.length) io.print(`有 ${failed.length} 项上次失败，选中后会从失败的那一步续做。`)
    const candidates = state.items.map((i) => (i.status === 'failed' ? { ...i, status: 'proposed' as const, _resume: true } : i))
    const { selected } = await reviewItems(candidates, extract.action_items, io)
    if (selected.length === 0) {
      io.print('没有选中任何行动项，未创建 issue。')
      return
    }
    for (const sel of selected) {
      const original = state.items.find((i) => i.id === sel.id)!
      const toCreate = original.status === 'failed' ? { ...original, title: sel.title, assignee: sel.assignee } : sel
      const action = extract.action_items.find((a) => a.id === sel.id)!
      io.print(`创建 [${sel.id}] ${sel.title} → ${sel.assignee} ...`)
      const result = await createOne({ runner, cfg, sessionDir, sessionTitle: sessionTitleOf(sessionDir) }, toCreate, action)
      await updateIssueState(sessionDir, (s) => ({ ...s, items: s.items.map((i) => (i.id === result.id ? result : i)) }))
      if (result.status === 'created') io.print(`  ✓ ${result.multica?.key}`)
      else io.print(`  ✗ 在 ${result.step} 一步失败：${result.error}`)
    }
    const final = await readIssueState(sessionDir)
    const created = final.items.filter((i) => i.status === 'created').length
    const failedNow = final.items.filter((i) => i.status === 'failed').length
    io.print(`\n完成：${created} 个已创建，${failedNow} 个失败。下一步：npm run bridge -- sync "${sessionDir}"`)
  } finally {
    deps.io?.close?.()
    if (!deps.io) (io as { close?(): void }).close?.()
  }
}

/** 会话目录名去掉日期前缀就是标题 slug */
export function sessionTitleOf(sessionDir: string): string {
  const base = sessionDir.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? sessionDir
  return base.replace(/^\d{4}-\d{2}-\d{2}-/, '')
}
```

- [ ] **Step 2: 接入 cli.ts**

把 `src/cli.ts` 里的

```ts
    case 'handoff':
    case 'sync':
      throw new Error(`${cmd} 尚未实现（见后续任务）`)
```

改为

```ts
    case 'handoff':
      if (!target) throw new Error('用法：bridge handoff <会话目录>')
      await handoffCommand(target, values.config)
      return
    case 'sync':
      throw new Error('sync 尚未实现（见后续任务）')
```

并在文件顶部加

```ts
import { handoffCommand } from './commands/handoff.js'
```

- [ ] **Step 3: 类型检查与测试**

Run: `npm run typecheck && npm test`
Expected: 类型检查无输出；`# fail 0`。

- [ ] **Step 4: 手动跑一次（会真的建 issue）**

先核对 0.6.0 的参数名（探测 R2 时会话已过期，`--to` / `--no-start` / `--status` 未复核）：

Run: `multica issue assign --help && multica issue create --help`
Expected: 帮助里有 `--to`、`--no-start` 和 `--status`。若被改名，先改 `buildAssignArgs` / `buildCreateArgs` 和 `test/create.test.ts` 的「参数构造」用例，再往下走。

Run: `npm run bridge -- handoff "sessions/2026-09-28-STW-支付方案讨论"`
Expected: 列出行动项，输入 `d1` 能看到描述，输入 `1` 只创建第一项，终端打印 `✓ <issue key>`；`issues.json` 里该项变为 `created` 且带 `multica.issueId`。到 Multica 桌面端确认 issue 在 todo 且已指派。

若 `--priority high` 被 CLI 拒绝，按 R2 探测记录的可选值修改 `buildCreateArgs` 的映射并补一个测试用例。

- [ ] **Step 5: 提交**

```bash
git add src/commands/handoff.ts src/cli.ts
git commit -m "feat: handoff command creates confirmed multica issues

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 14: 拉取与摘要

**Files:**
- Create: `src/sync/pull.ts`
- Create: `src/sync/digest.ts`
- Test: `test/sync.test.ts`

- [ ] **Step 1: 写失败测试**

`test/sync.test.ts`:

```ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { MulticaRunner, RunOpts } from '../src/multica/cli.js'
import { renderDigest } from '../src/sync/digest.js'
import { pullIssue, type PullResult } from '../src/sync/pull.js'
import type { IssueItem } from '../src/types.js'

const item: IssueItem = {
  id: 'a1', title: '实现幂等回调', status: 'created', assignee: 'codex-dev',
  multica: { issueId: 'id-1', key: 'STW-12' },
  cursor: { lastCommentAt: '2026-09-28T00:00:00Z' },
}

function fakeRunner(byPrefix: Record<string, unknown>) {
  const calls: string[][] = []
  const runner: MulticaRunner = {
    async json<T>(args: string[], _o?: RunOpts) {
      calls.push(args)
      const key = args.slice(0, 3).join(' ')
      return byPrefix[key] as T
    },
    async raw() { return '' },
  }
  return { runner, calls }
}

test('pullIssue 组合四个命令并推进游标', async () => {
  const { runner, calls } = fakeRunner({
    'issue get id-1': { id: 'id-1', identifier: 'STW-12', title: '实现幂等回调', status: 'in_review', priority: 'high' },
    'issue comment list': { comments: [
      { id: 'c1', author_id: 'x', author_type: 'agent', content: '做完了，见 PR', created_at: '2026-09-28T02:00:00Z' },
    ] },
    'issue runs id-1': [{ id: 'run-9', agent_id: 'ag', issue_id: 'id-1', status: 'completed', created_at: '2026-09-28T01:00:00Z', completed_at: '2026-09-28T01:30:00Z', error: null, result: { output: '已实现' } }],
    'issue run-messages run-9': [{ seq: 5, type: 'text', content: '开始' }, { seq: 6, type: 'text', content: '完成' }],
  })
  const r = await pullIssue(runner, item)
  assert.equal(r.issue.status, 'in_review')
  assert.equal(r.comments.length, 1)
  assert.equal(r.runs[0].id, 'run-9')
  assert.equal(r.latestRunMessages.length, 2)
  assert.deepEqual(r.cursor, { lastCommentAt: '2026-09-28T02:00:00Z', lastRunId: 'run-9', lastRunSeq: 6 })
  assert.ok(calls.some((c) => c.join(' ').includes('--since 2026-09-28T00:00:00Z')))
  assert.ok(calls.some((c) => c[1] === 'run-messages' && c.includes('--issue')))
})

test('pullIssue 没有 runs 时不查 run-messages', async () => {
  const { runner, calls } = fakeRunner({
    'issue get id-1': { id: 'id-1', identifier: 'STW-12', title: 't', status: 'todo', priority: 'high' },
    'issue comment list': [],
    'issue runs id-1': [],
  })
  const r = await pullIssue(runner, item)
  assert.equal(r.runs.length, 0)
  assert.equal(calls.filter((c) => c[1] === 'run-messages').length, 0)
  assert.equal(r.cursor.lastCommentAt, '2026-09-28T00:00:00Z')
})

test('renderDigest 每个 issue 一段，含状态、评论、运行结果', () => {
  const results: PullResult[] = [{
    item,
    issue: { id: 'id-1', identifier: 'STW-12', title: '实现幂等回调', status: 'in_review', priority: 'high', description: null, assignee_id: null, project_id: null, created_at: '', updated_at: '' },
    comments: [{ id: 'c1', author_id: 'x', author_type: 'agent', content: '做完了，见 PR #3', created_at: '2026-09-28T02:00:00Z' }],
    runs: [{ id: 'run-9', agent_id: 'ag', issue_id: 'id-1', status: 'completed', created_at: '', completed_at: '', error: null, result: { output: '已实现幂等' } }],
    latestRunMessages: [],
    cursor: {},
  }]
  const md = renderDigest(results, new Date('2026-09-28T03:00:00Z'))
  assert.match(md, /Multica 执行进度/)
  assert.match(md, /STW-12/)
  assert.match(md, /in_review/)
  assert.match(md, /做完了，见 PR #3/)
  assert.match(md, /已实现幂等/)
})

test('renderDigest 失败的 run 显示 error', () => {
  const md = renderDigest([{
    item,
    issue: { id: 'id-1', identifier: 'STW-12', title: 't', status: 'todo', priority: 'high', description: null, assignee_id: null, project_id: null, created_at: '', updated_at: '' },
    comments: [], runs: [{ id: 'r', agent_id: 'a', issue_id: 'id-1', status: 'failed', created_at: '', completed_at: null, error: 'codex signed out', result: null }],
    latestRunMessages: [], cursor: {},
  }], new Date())
  assert.match(md, /失败：codex signed out/)
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npm test`
Expected: FAIL，找不到 `../src/sync/pull.js`。

- [ ] **Step 3: 写 src/sync/pull.ts**

```ts
import type { MulticaRunner } from '../multica/cli.js'
import { asList, type AgentTask, type Comment, type Issue, type RunMessage } from '../multica/types.js'
import type { IssueItem } from '../types.js'

export type PullResult = {
  item: IssueItem
  issue: Issue
  comments: Comment[]
  runs: AgentTask[]
  latestRunMessages: RunMessage[]
  cursor: NonNullable<IssueItem['cursor']>
}

export async function pullIssue(runner: MulticaRunner, item: IssueItem): Promise<PullResult> {
  const issueId = item.multica!.issueId
  const cursor = { ...(item.cursor ?? {}) }

  const issue = await runner.json<Issue>(['issue', 'get', issueId])

  const commentArgs = ['issue', 'comment', 'list', issueId, '--compact']
  if (cursor.lastCommentAt) commentArgs.push('--since', cursor.lastCommentAt)
  const comments = asList<Comment>(await runner.json(commentArgs), 'comments', 'items')
  for (const c of comments) {
    if (!cursor.lastCommentAt || c.created_at > cursor.lastCommentAt) cursor.lastCommentAt = c.created_at
  }

  const runs = asList<AgentTask>(await runner.json(['issue', 'runs', issueId]), 'runs', 'tasks', 'items')
  let latestRunMessages: RunMessage[] = []
  const latest = runs[0]
  if (latest) {
    const args = ['issue', 'run-messages', latest.id, '--issue', issueId]
    if (cursor.lastRunId === latest.id && cursor.lastRunSeq !== undefined) args.push('--since', String(cursor.lastRunSeq))
    latestRunMessages = asList<RunMessage>(await runner.json(args), 'messages', 'items')
    cursor.lastRunId = latest.id
    const maxSeq = latestRunMessages.reduce((m, x) => (typeof x.seq === 'number' && x.seq > m ? x.seq : m), cursor.lastRunId === latest.id ? (cursor.lastRunSeq ?? 0) : 0)
    if (latestRunMessages.length) cursor.lastRunSeq = maxSeq
  }

  return { item, issue, comments, runs, latestRunMessages, cursor }
}
```

- [ ] **Step 4: 写 src/sync/digest.ts**

```ts
import type { PullResult } from './pull.js'

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s)

function runMessageText(m: { content?: string; text?: string }): string {
  return (m.content ?? m.text ?? '').trim()
}

export function renderDigest(results: PullResult[], now: Date): string {
  const out: string[] = [`## Multica 执行进度（同步于 ${now.toISOString().replace('T', ' ').slice(0, 16)} UTC）`, '']
  for (const r of results) {
    out.push(`### [${r.issue.identifier ?? r.item.multica?.key}] ${r.issue.title} — 状态 ${r.issue.status}`)
    const latest = r.runs[0]
    if (latest) {
      if (latest.status === 'failed') out.push(`- 最近一次运行失败：${latest.error ?? '（无错误信息）'}`)
      else out.push(`- 最近一次运行：${latest.status}${latest.result?.output ? `，结果：${clip(latest.result.output.replace(/\s+/g, ' '), 300)}` : ''}${latest.result?.pr_url ? `，PR：${latest.result.pr_url}` : ''}`)
    } else {
      out.push('- 还没有运行记录')
    }
    if (r.comments.length) {
      out.push(`- 新评论 ${r.comments.length} 条：`)
      for (const c of r.comments.slice(-3)) out.push(`  - (${c.author_type}) ${clip(c.content.replace(/\s+/g, ' '), 300)}`)
    }
    const tail = r.latestRunMessages.map(runMessageText).filter(Boolean).slice(-3)
    if (tail.length) {
      out.push('- 执行日志末尾：')
      for (const t of tail) out.push(`  - ${clip(t.replace(/\s+/g, ' '), 200)}`)
    }
    out.push('')
  }
  return out.join('\n')
}
```

- [ ] **Step 5: 跑测试**

Run: `npm test`
Expected: 全部通过，`# fail 0`。

- [ ] **Step 6: 提交**

```bash
git add src/sync/pull.ts src/sync/digest.ts test/sync.test.ts
git commit -m "feat: pull multica progress with cursors and render digest

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 15: qunica 来源与发消息

先跑 R3 探测（需要已安装并登录 qunica 桌面版）：

```
set QUNICA_EMAIL=<qunica 本地账号邮箱>
set QUNICA_PASSWORD=<密码>
set QUNICA_GROUP=<某个群组 id，可先不设>
npm run probe:qunica
```

把状态码和消息字段列表填进 `docs/probe-results.md` 的 R3 行。若 `created_at` 字段名不同，按实际名称修改下面 `qunica.ts` 里的 `created_at` 引用并同步改测试夹具。

**Files:**
- Create: `src/source/qunica.ts`
- Test: `test/qunica-source.test.ts`

- [ ] **Step 1: 写失败测试**

`test/qunica-source.test.ts`:

```ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createQunicaSource, postGroupMessage, qunicaLogin } from '../src/source/qunica.js'

type Call = { url: string; init?: RequestInit }

function fakeFetch(routes: Record<string, unknown | ((init?: RequestInit, url?: string) => unknown)>) {
  const calls: Call[] = []
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, init })
    const path = url.replace(/^https?:\/\/[^/]+\/api\/v2/, '')
    const key = Object.keys(routes).find((k) => path.startsWith(k))
    if (!key) return new Response('not found', { status: 404 })
    const v = routes[key]
    const body = typeof v === 'function' ? (v as (i?: RequestInit, u?: string) => unknown)(init, url) : v
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as unknown as typeof fetch
  return { fetchImpl: f, calls }
}

const base = 'http://127.0.0.1:8765'

test('qunicaLogin 返回 access_token', async () => {
  const { fetchImpl, calls } = fakeFetch({ '/auth/login': { access_token: 'tok', token_type: 'bearer' } })
  assert.equal(await qunicaLogin(base, 'a@b.c', 'pw', fetchImpl), 'tok')
  assert.equal(calls[0].init?.method, 'POST')
  assert.match(String(calls[0].init?.body), /"email":"a@b.c"/)
})

test('createQunicaSource 分页、解析发言人和角色、按时间排序', async () => {
  const page2 = [
    { id: 'm1', sender_type: 'user', sender_id: 'u1', message_type: 'text', content: '第一句', created_at: '2026-09-28T00:00:01Z' },
    { id: 'm2', sender_type: 'agent', sender_id: 'ag-mod', message_type: 'text', content: '请技术说', created_at: '2026-09-28T00:00:02Z' },
  ]
  const page1 = [
    { id: 'm3', sender_type: 'agent', sender_id: 'ag-eng', message_type: 'text', content: '用唯一键', created_at: '2026-09-28T00:00:03Z' },
    { id: 'm4', sender_type: 'system', sender_id: null, message_type: 'text', content: '系统提示', created_at: '2026-09-28T00:00:04Z' },
    { id: 'm5', sender_type: 'agent', sender_id: 'ag-eng', message_type: 'tool_call', content: null, created_at: '2026-09-28T00:00:05Z' },
  ]
  const { fetchImpl, calls } = fakeFetch({
    '/groups/g1/messages': (_i, url) => (String(url).includes('before=m3') ? page2 : page1),
    '/groups/g1/members': [{ user_id: 'u1', display_name: '张明' }],
    '/groups/g1': { id: 'g1', name: '支付方案' },
    '/agents': [{ id: 'ag-mod', name: '主持人' }, { id: 'ag-eng', name: '技术视角' }],
  })
  const t = await createQunicaSource({ baseUrl: base, token: 't', groupId: 'g1', fetchImpl, pageSize: 3 }).load()
  assert.equal(t.source, 'qunica')
  assert.equal(t.title, '支付方案')
  assert.deepEqual(t.messages.map((m) => [m.speaker, m.role, m.text]), [
    ['张明', 'human', '第一句'],
    ['主持人', 'moderator', '请技术说'],
    ['技术视角', 'agent', '用唯一键'],
  ])
  assert.equal(calls.filter((c) => c.url.includes('/messages')).length, 2)
  assert.ok(calls.every((c) => (c.init?.headers as Record<string, string>).authorization === 'Bearer t'))
})

test('createQunicaSource 用 since 截断更早的消息', async () => {
  const { fetchImpl } = fakeFetch({
    '/groups/g1/messages': [
      { id: 'm1', sender_type: 'user', sender_id: 'u1', message_type: 'text', content: '旧', created_at: '2026-09-27T00:00:00Z' },
      { id: 'm2', sender_type: 'user', sender_id: 'u1', message_type: 'text', content: '新', created_at: '2026-09-28T00:00:00Z' },
    ],
    '/groups/g1/members': [], '/groups/g1': { id: 'g1', name: 'g' }, '/agents': [],
  })
  const t = await createQunicaSource({ baseUrl: base, token: 't', groupId: 'g1', since: '2026-09-27T12:00:00Z', fetchImpl }).load()
  assert.deepEqual(t.messages.map((m) => m.text), ['新'])
})

test('postGroupMessage 发 POST 且带 attachments', async () => {
  const { fetchImpl, calls } = fakeFetch({ '/groups/g1/messages': { user_message: { id: 'x' } } })
  await postGroupMessage(base, 't', 'g1', '摘要', fetchImpl)
  assert.equal(calls[0].init?.method, 'POST')
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), { content: '摘要', attachments: [] })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npm test`
Expected: FAIL，找不到 `../src/source/qunica.js`。

- [ ] **Step 3: 写 src/source/qunica.ts**

```ts
import type { Transcript, TranscriptMessage } from '../types.js'
import { inferRole } from './roles.js'
import type { TranscriptSource } from './types.js'

type QunicaMessage = {
  id: string
  sender_type: 'user' | 'agent' | 'system'
  sender_id: string | null
  message_type: string
  content: string | null
  created_at?: string
}

export type QunicaOpts = {
  baseUrl: string
  token: string
  groupId: string
  threadId?: string
  /** 只取此时间之后的消息（ISO） */
  since?: string
  pageSize?: number
  fetchImpl?: typeof fetch
}

async function api<T>(baseUrl: string, path: string, init: { method?: string; token?: string; body?: unknown } = {}, fetchImpl: typeof fetch = fetch): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json' }
  if (init.body !== undefined) headers['content-type'] = 'application/json'
  if (init.token) headers.authorization = `Bearer ${init.token}`
  const res = await fetchImpl(`${baseUrl.replace(/\/$/, '')}/api/v2${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`qunica ${init.method ?? 'GET'} ${path} 返回 ${res.status}：${text.slice(0, 200)}`)
  return (text ? JSON.parse(text) : undefined) as T
}

export async function qunicaLogin(baseUrl: string, email: string, password: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  const r = await api<{ access_token: string }>(baseUrl, '/auth/login', { method: 'POST', body: { email, password } }, fetchImpl)
  return r.access_token
}

export async function postGroupMessage(baseUrl: string, token: string, groupId: string, content: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  await api(baseUrl, `/groups/${groupId}/messages`, { method: 'POST', token, body: { content, attachments: [] } }, fetchImpl)
}

export function createQunicaSource(opts: QunicaOpts): TranscriptSource {
  const fetchImpl = opts.fetchImpl ?? fetch
  const limit = opts.pageSize ?? 100
  return {
    async load(): Promise<Transcript> {
      const group = await api<{ id: string; name: string }>(opts.baseUrl, `/groups/${opts.groupId}`, { token: opts.token }, fetchImpl)
      const agents = await api<Array<{ id: string; name: string }>>(opts.baseUrl, '/agents', { token: opts.token }, fetchImpl)
      const members = await api<Array<{ user_id: string; display_name: string }>>(opts.baseUrl, `/groups/${opts.groupId}/members`, { token: opts.token }, fetchImpl)
      const agentName = new Map(agents.map((a) => [a.id, a.name]))
      const memberName = new Map(members.map((m) => [m.user_id, m.display_name]))

      // 每页升序；before=本页第一条 id 翻更早的一页
      const pages: QunicaMessage[][] = []
      let before: string | undefined
      for (;;) {
        const params = new URLSearchParams({ limit: String(limit) })
        if (before) params.set('before', before)
        if (opts.threadId) params.set('thread_id', opts.threadId)
        const page = await api<QunicaMessage[]>(opts.baseUrl, `/groups/${opts.groupId}/messages?${params}`, { token: opts.token }, fetchImpl)
        if (page.length === 0) break
        pages.unshift(page)
        const oldest = page[0]
        if (page.length < limit) break
        if (opts.since && oldest.created_at && oldest.created_at < opts.since) break
        before = oldest.id
      }

      const messages: TranscriptMessage[] = []
      for (const m of pages.flat()) {
        if (m.sender_type === 'system' || m.message_type !== 'text' || !m.content) continue
        if (opts.since && m.created_at && m.created_at < opts.since) continue
        const speaker = m.sender_type === 'user'
          ? (memberName.get(m.sender_id ?? '') ?? '用户')
          : (agentName.get(m.sender_id ?? '') ?? m.sender_id ?? 'agent')
        const role: TranscriptMessage['role'] = m.sender_type === 'user' ? 'human' : inferRole(speaker)
        messages.push({ speaker, role, text: m.content, ...(m.created_at ? { at: m.created_at } : {}) })
      }
      messages.sort((a, b) => (a.at && b.at ? a.at.localeCompare(b.at) : 0))
      return { source: 'qunica', title: group.name, messages }
    },
  }
}
```

- [ ] **Step 4: 跑测试**

Run: `npm test`
Expected: 全部通过，`# fail 0`。

- [ ] **Step 5: 提交**

```bash
git add src/source/qunica.ts test/qunica-source.test.ts
git commit -m "feat: qunica transcript source, login and message posting

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 16: `sync` 命令、`extract --qunica`、README

**Files:**
- Modify: `src/store.ts`（`META_FILE` / `MetaSchema` / `readMeta` / `writeMeta`）
- Modify: `src/commands/extract.ts`
- Create: `src/sync/post.ts`
- Create: `src/commands/sync.ts`
- Modify: `src/cli.ts`
- Create: `README.md`
- Test: `test/store.test.ts`（readMeta / writeMeta）、`test/extract-command.test.ts`、`test/sync-command.test.ts`
- Docs: 本节、设计文档 §5 / §6 / §7.4 / §8.1 / §8.3 / §10

下面的代码块是**最终文件内容**（Task 13–15 评审改过 API：`postGroupMessage(opts, content)`、`renderDigest(items, pulls, opts)`、`PullResult` 没有 `item` 而有 `previousStatus` / `previousRunId`、`resolveQunicaToken` 抛错而不是返回 undefined、`precheck(runner, command)` / `sessionTitleOf` / `describeCliError` 直接复用）。三个分开的提交：store + extract、sync、docs。

- [ ] **Step 1: store.ts 补 meta.json**

`meta.json` 记会话来自哪个 qunica 房间 / 线程，形状 `{ groupId?, threadId? }`。放在 `store.ts` 而不是 `commands/sync.ts`：extract 也要写它，命令之间不互相 import。

```ts
export const META_FILE = 'meta.json'

/** 会话来自哪个 qunica 房间（和线程）；`extract --file` 的会话写 `{}`。sync --post 据此决定摘要发回哪里 */
export const MetaSchema = z.object({ groupId: z.string().optional(), threadId: z.string().optional() })
export type Meta = z.infer<typeof MetaSchema>

// …

/** 没有 meta.json（Task 16 之前提取的会话）按 `{}` 处理，其它读取错误照常抛出 */
export async function readMeta(dir: string): Promise<Meta> {
  try {
    return await readJson(join(dir, META_FILE), MetaSchema)
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return {}
    throw e
  }
}

export async function writeMeta(dir: string, meta: Meta): Promise<void> {
  await writeAtomic(join(dir, META_FILE), JSON.stringify(meta, null, 2))
}
```

- [ ] **Step 2: 写 src/sync/post.ts**

先落盘再发；文件名用本地时间（与会话目录名、摘要头一致）；发回失败的错误点名文件。

```ts
// 摘要的去处：总是先落盘到会话目录（sync-<本地时间>.md），给了 qunica 目标才发回房间。
// 先写文件再发：发回失败时摘要不丢，错误里点名文件让用户自己贴。
import { join } from 'node:path'
import { postGroupMessage } from '../source/qunica.js'
import { localDateString, writeAtomic } from '../store.js'

export type PostTarget = {
  baseUrl: string
  token: string
  groupId: string
  /** 会话是从某个线程拉的就发回同一线程 */
  threadId?: string
  /** 只用于 401 提示里点名配置的环境变量 */
  tokenEnv: string
}

export type PostOpts = {
  sessionDir: string
  digest: string
  /** 注入时间，文件名才可复现 */
  now: Date
  qunica?: PostTarget
  fetchImpl?: typeof fetch
}

/** sync-<本地日期>-<HHmmss>.md：与会话目录名、摘要里的"同步时间"同用本地时间，别混 toISOString（UTC） */
export function syncFileName(now: Date): string {
  const hh = String(now.getHours()).padStart(2, '0')
  const mm = String(now.getMinutes()).padStart(2, '0')
  const ss = String(now.getSeconds()).padStart(2, '0')
  return `sync-${localDateString(now)}-${hh}${mm}${ss}.md`
}

/**
 * 摘要总是落盘；给了 qunica 才发回房间。发回失败抛出的错误点名已保存的文件。
 * 文件末尾补一个换行（Markdown 文本文件的惯例），发回房间的内容不补。
 */
export async function postDigest(opts: PostOpts): Promise<{ file: string; posted: boolean }> {
  const file = join(opts.sessionDir, syncFileName(opts.now))
  await writeAtomic(file, opts.digest.endsWith('\n') ? opts.digest : `${opts.digest}\n`)
  if (!opts.qunica) return { file, posted: false }
  try {
    await postGroupMessage({ ...opts.qunica, fetchImpl: opts.fetchImpl }, opts.digest)
  } catch (e) {
    throw new Error(`已保存到 ${file}，但发回 qunica 失败：${(e as Error).message}`, { cause: e })
  }
  return { file, posted: true }
}
```

- [ ] **Step 3: 写 src/commands/sync.ts**

```ts
import { join } from 'node:path'
import { loadConfig, type Config } from '../config.js'
import { createLlm, type LlmClient } from '../llm.js'
import { MulticaCliError, createMulticaRunner, describeCliError, type MulticaRunner } from '../multica/cli.js'
import { describeMissingCredentials, hasQunicaCredentials, resolveQunicaToken } from '../source/qunica.js'
import { ISSUES_FILE, readIssueState, readMeta, sessionTitleOf, updateIssueState, type Meta } from '../store.js'
import { keyOf, renderDigest } from '../sync/digest.js'
import { postDigest, type PostTarget } from '../sync/post.js'
import { pullIssue, type PullResult } from '../sync/pull.js'
import type { IssueState } from '../types.js'
import { precheck } from './handoff.js'

export type SyncArgs = {
  /** 发回 qunica 房间（会话得是 extract --qunica 拉的，且有凭据；否则只落盘并说明。有凭据但登录失败或 qunica 不可达则先落盘再报错） */
  post: boolean
  /** 让 9router 把摘要压成 200 字要点，完整进度折叠在后面 */
  summarize: boolean
}

export type SyncOpts = {
  /** 配置文件路径（CLI 用），或已加载好的 Config（测试注入） */
  config?: string | Config
  /** 不传则按 cfg.multica.bin 起真实 CLI */
  runner?: MulticaRunner
  /** --summarize 用；不传则按 cfg.llm 建 */
  llm?: LlmClient
  fetchImpl?: typeof fetch
  /** qunica 凭据从这里读（默认 process.env） */
  env?: NodeJS.ProcessEnv
  now?: () => Date
  print?: (line: string) => void
}

export type SyncSummary = {
  /** 最终打印 / 落盘 / 发回的内容（--summarize 时已包好） */
  digest: string
  /** 落盘的 sync-*.md 完整路径 */
  file: string
  posted: boolean
  /** 拉取成功 / 失败（issue get 抛错）的 issue 数 */
  pulled: number
  failed: number
}

export const SUMMARIZE_SYSTEM =
  '你是会议秘书。把下面的 Multica 执行进度压缩成 200 字内的中文要点：保留 issue 编号和状态；运行失败、拉取失败、需要人拍板的事必须提到；不要编造进度。只输出要点，不要标题。'

/**
 * 读 issues.json → multica 预检 → 逐条拉已建 issue 的进展 → 模板摘要（可选 LLM 压缩）
 * → 一次写回成功项的游标和 lastSyncAt → 落盘 sync-<时间>.md，--post 时再发回原房间。
 * 单条 issue get 失败只在摘要里标注跳过（设计 §10）；碰到 auth 则整个中止，issues.json 不动。
 */
export async function syncCommand(sessionDir: string, args: SyncArgs, opts: SyncOpts = {}): Promise<SyncSummary> {
  const cfg = typeof opts.config === 'object' ? opts.config : await loadConfig(opts.config)
  const print = opts.print ?? console.log

  const state = await readState(sessionDir)
  // --post 要用的 meta.json 先读：坏文件在碰 multica 之前就报出来
  const meta: Meta | undefined = args.post ? await readMeta(sessionDir) : undefined
  const created = state.items.filter((i) => i.status === 'created')
  if (created.length === 0) {
    throw new Error(`这个会话还没有已创建的 issue（${ISSUES_FILE} 里没有 status 为 created 的项），先运行 npm run bridge -- handoff "${sessionDir}"`)
  }

  const runner = opts.runner ?? createMulticaRunner(cfg.multica.bin)
  await precheck(runner, 'sync')

  // 串行拉：multica CLI 是子进程，并发只会让同一个错误重复 N 次
  const pulls = new Map<string, PullResult>()
  const pullErrors = new Map<string, string>()
  for (const item of created) {
    try {
      pulls.set(item.id, await pullIssue(runner, item))
    } catch (e) {
      if (e instanceof MulticaCliError && e.code === 'auth') {
        // 预检刚过就过期的情况：后面每条都会这样失败，直接中止，不写游标
        throw new Error(
          `拉取 ${keyOf(item)} 时 multica 报未登录或会话已过期，请先运行 multica login，再重新执行 sync（本次没有改动 ${ISSUES_FILE}）`,
          { cause: e },
        )
      }
      pullErrors.set(item.id, describeCliError(e, { oneLine: true }))
    }
  }

  const now = (opts.now ?? (() => new Date()))()
  const sessionTitle = await sessionTitleOf(sessionDir)
  // 用拉取前读到的 items 渲染；"有没有变化"看 PullResult 里的 previousStatus / previousRunId，与写回游标的先后无关
  let digest = renderDigest(state.items, pulls, { now, sessionTitle, pullErrors })

  if (args.summarize) {
    // 模型不可达时在写游标之前失败：下次重跑还能看到同样的新内容
    const llm = opts.llm ?? createLlm(cfg.llm)
    await llm.ping()
    const short = (await llm.chatText(SUMMARIZE_SYSTEM, digest)).trim()
    if (short) digest = withSummary(short, digest)
    else print('模型没有返回摘要，保留完整进度。')
  }

  // 只有成功拉到的项推进游标；全都失败时什么都不写（也不更新 lastSyncAt）
  if (pulls.size > 0) {
    await updateIssueState(sessionDir, (s) => ({
      ...s,
      lastSyncAt: now.toISOString(),
      items: s.items.map((i) => (pulls.has(i.id) ? { ...i, cursor: pulls.get(i.id)!.cursor } : i)),
    }))
  }

  // 先把摘要打出来：之后落盘 / 发回任一步失败，终端上也已经有完整内容
  print(digest)
  print('')
  // 有凭据但换不到 token（密码错、qunica 没开）是硬错误，但要等摘要落盘之后再抛，错误里才有文件可点名
  let qunica: PostTarget | undefined
  let tokenError: unknown
  if (meta) {
    try {
      qunica = await resolvePostTarget(cfg, meta, opts, print)
    } catch (e) {
      tokenError = e
    }
  }
  const { file, posted } = await postDigest({ sessionDir, digest, now, qunica, fetchImpl: opts.fetchImpl })
  if (tokenError) {
    throw new Error(`已保存到 ${file}，但发回 qunica 失败：${(tokenError as Error).message}`, { cause: tokenError })
  }
  print(posted ? `已发回 qunica 房间，并保存到 ${file}` : `已保存到 ${file}，可复制粘贴到讨论房间`)
  return { digest, file, posted, pulled: pulls.size, failed: pullErrors.size }
}

async function readState(sessionDir: string): Promise<IssueState> {
  try {
    return await readIssueState(sessionDir)
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') {
      throw new Error(`找不到 ${join(sessionDir, ISSUES_FILE)}：请确认会话目录正确，或先运行 npm run bridge -- extract 和 handoff 生成它`, { cause: e })
    }
    throw e
  }
}

/**
 * --post 的目标。没有房间（不是 extract --qunica 拉的会话）或两种凭据都没有时不算错：说明原因、只落盘。
 * 有凭据但登录失败 / qunica 不可达则抛出（调用方先落盘再报错），和发回失败一样是硬错误；
 * 先用 hasQunicaCredentials 判断，resolveQunicaToken 抛出的就只剩真正的失败（它可能用 QUNICA_EMAIL / QUNICA_PASSWORD 登录一次）。
 */
async function resolvePostTarget(cfg: Config, meta: Meta, opts: SyncOpts, print: (line: string) => void): Promise<PostTarget | undefined> {
  if (!meta.groupId) {
    print('这个会话不是从 qunica 拉取的，没有房间可发回；只落盘。')
    return undefined
  }
  if (!hasQunicaCredentials(cfg, opts.env)) {
    print(`${describeMissingCredentials(cfg).replace(/。$/, '')}；只落盘。`)
    return undefined
  }
  const token = await resolveQunicaToken(cfg, opts.env, opts.fetchImpl)
  return { baseUrl: cfg.qunica.baseUrl, token, groupId: meta.groupId, threadId: meta.threadId, tokenEnv: cfg.qunica.tokenEnv }
}

/** 压缩版在前，完整进度折叠在 <details> 里；空行让 details 内的 Markdown 能正常渲染 */
function withSummary(short: string, digest: string): string {
  return `${short}\n\n<details><summary>完整进度</summary>\n\n${digest}\n\n</details>`
}
```

- [ ] **Step 4: 让 extract 支持 --qunica 并记录 meta.json**

`src/commands/extract.ts` 最终内容（第二个参数从 `makeQunicaSource` 回调换成可注入的 deps；`--qunica` 用 `resolveQunicaToken`，凭据缺失直接报错；总是写 `meta.json`，`--file` 写 `{}`）：

```ts
import { basename, join } from 'node:path'
import { loadConfig, resolveAgent, type Config } from '../config.js'
import { initialIssueState, runExtract } from '../extract/extract.js'
import { createLlm, type LlmClient } from '../llm.js'
import { createFileSource, renderTranscriptMarkdown } from '../source/file.js'
import { assertValidSince, createQunicaSource, resolveQunicaToken } from '../source/qunica.js'
import type { TranscriptSource } from '../source/types.js'
import { EXTRACT_FILE, ISSUES_FILE, TRANSCRIPT_FILE, createSessionDir, sessionDirName, writeAtomic, writeMeta, type Meta } from '../store.js'

export type ExtractArgs = { file?: string; qunica?: string; thread?: string; since?: string; config?: string }

/** 全部可注入，测试不碰网络、不起真实模型；CLI 一个都不传 */
export type ExtractDeps = {
  /** 配置文件路径，或已加载好的 Config（测试注入）；不传则用 args.config */
  config?: string | Config
  llm?: LlmClient
  /** 替代按 args 构造的来源；meta.json 仍按 args 决定 */
  source?: TranscriptSource
  /** qunica 凭据从这里读（默认 process.env） */
  env?: NodeJS.ProcessEnv
  fetchImpl?: typeof fetch
  print?: (line: string) => void
}

/**
 * 读讨论记录 → 9router 提取 → 建会话目录并写 transcript.md / extract.json / issues.json / meta.json。
 * --qunica 必须有凭据（token 环境变量，或 QUNICA_EMAIL + QUNICA_PASSWORD 自动登录），没有就直接报错。
 * meta.json 记会话来自哪个房间 / 线程，sync --post 据此把摘要发回原处；--file 的会话写 `{}`。
 * 同名会话目录已存在（同一天同一标题再提一次）时写到 -2、-3…，不覆盖已交接的会话（见 createSessionDir）。
 */
export async function extractCommand(args: ExtractArgs, deps: ExtractDeps = {}): Promise<string> {
  // 用法错误先于读配置报出：不该因为还没复制 roundtable.config.json 就看不到这条提示
  const target = args.file
    ? { kind: 'file' as const, path: args.file }
    : args.qunica
      ? { kind: 'qunica' as const, groupId: args.qunica }
      : undefined
  if (!target) throw new Error('请指定 --file <路径> 或 --qunica <groupId>')

  const cfg = typeof deps.config === 'object' ? deps.config : await loadConfig(deps.config ?? args.config)
  const print = deps.print ?? console.log

  let source: TranscriptSource
  let meta: Meta = {}
  if (target.kind === 'file') {
    source = deps.source ?? createFileSource(target.path)
  } else {
    meta = { groupId: target.groupId, ...(args.thread ? { threadId: args.thread } : {}) }
    source = deps.source ?? (await makeQunicaSource(cfg, target.groupId, args, deps))
  }

  const llm = deps.llm ?? createLlm(cfg.llm)
  await llm.ping()

  const transcript = await source.load()
  if (transcript.messages.length === 0) throw new Error('讨论记录为空')
  const transcriptMd = renderTranscriptMarkdown(transcript)

  const extract = await runExtract(llm, transcript, cfg.llm.model)
  // 目录在模型调用成功之后才建：提取失败不留空目录，否则下次同标题会被无谓地推到 -2
  const now = new Date()
  const dir = await createSessionDir(cfg.sessionsDir, transcript.title, now)
  if (basename(dir) !== sessionDirName(transcript.title, now)) print(`同名会话目录已存在，本次写到：${dir}`)
  await writeAtomic(join(dir, TRANSCRIPT_FILE), transcriptMd)
  await writeAtomic(join(dir, EXTRACT_FILE), JSON.stringify(extract, null, 2))
  await writeAtomic(join(dir, ISSUES_FILE), JSON.stringify(initialIssueState(extract, (r) => resolveAgent(cfg, r)), null, 2))
  await writeMeta(dir, meta)

  print(`会话目录：${dir}\n`)
  print(`摘要：${extract.summary}\n`)
  print('决议：')
  for (const d of extract.decisions) print(`  - ${d}`)
  if (extract.open_questions.length) {
    print('待定：')
    for (const q of extract.open_questions) print(`  - ${q}`)
  }
  print('\n行动项：')
  for (const a of extract.action_items) print(`  [${a.id}] ${a.priority.padEnd(6)} ${a.title}  → ${resolveAgent(cfg, a.suggested_role)}`)
  print(`\n下一步：npm run bridge -- handoff "${dir}"`)
  return dir
}

/** since 不合法先报错（不花一次登录请求）；凭据缺失或登录失败直接抛出（resolveQunicaToken 的中文提示说明两种办法） */
async function makeQunicaSource(cfg: Config, groupId: string, args: ExtractArgs, deps: ExtractDeps): Promise<TranscriptSource> {
  assertValidSince(args.since)
  const token = await resolveQunicaToken(cfg, deps.env, deps.fetchImpl)
  return createQunicaSource({
    baseUrl: cfg.qunica.baseUrl,
    token,
    groupId,
    threadId: args.thread,
    since: args.since,
    tokenEnv: cfg.qunica.tokenEnv,
    fetchImpl: deps.fetchImpl,
  })
}
```

- [ ] **Step 5: 接入 cli.ts**

```ts
import { parseArgs } from 'node:util'
import { extractCommand } from './commands/extract.js'
import { handoffCommand } from './commands/handoff.js'
import { syncCommand } from './commands/sync.js'

const USAGE = `用法：
  bridge extract --file <transcript.md|.jsonl>
  bridge extract --qunica <groupId> [--thread <threadId>] [--since <ISO时间>]
  bridge handoff <会话目录>
  bridge sync <会话目录> [--post] [--summarize]
所有命令可加 --config <file>（默认 roundtable.config.json）；-h / --help 显示本用法`

/** node:util 拒绝未知参数时的报错是英文（Unknown option …），包一层中文并附上用法 */
function parse(argv: string[]) {
  try {
    return parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        file: { type: 'string' },
        qunica: { type: 'string' },
        thread: { type: 'string' },
        since: { type: 'string' },
        config: { type: 'string' },
        post: { type: 'boolean', default: false },
        summarize: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    })
  } catch (e) {
    throw new Error(`参数不正确：${(e as Error).message}\n${USAGE}`, { cause: e })
  }
}

async function main(argv: string[]) {
  const { values, positionals } = parse(argv)
  const [cmd, target] = positionals
  if (values.help || !cmd) {
    console.log(USAGE)
    return
  }
  switch (cmd) {
    case 'extract':
      await extractCommand({ file: values.file, qunica: values.qunica, thread: values.thread, since: values.since, config: values.config })
      return
    case 'handoff':
      if (!target) throw new Error('用法：bridge handoff <会话目录>')
      await handoffCommand(target, { config: values.config })
      return
    case 'sync':
      if (!target) throw new Error('用法：bridge sync <会话目录> [--post] [--summarize]')
      await syncCommand(target, { post: values.post, summarize: values.summarize }, { config: values.config })
      return
    default:
      throw new Error(`未知命令 ${cmd}\n${USAGE}`)
  }
}

main(process.argv.slice(2)).catch((err: unknown) => {
  console.error(`错误：${err instanceof Error ? err.message : String(err)}`)
  process.exitCode = 1
})
```

- [ ] **Step 6: 测试（全部离线：注入 runner / fetch / llm / env / 时钟；不创建 roundtable.config.json，测试传 Config 对象）**

`test/store.test.ts`：readMeta 没文件返回 `{}`、写后读回、坏 JSON 报错带文件名、JSON 合法但形状不对报错带文件名和字段名；`createSessionDir` 同名目录追加 -2、-3，不动已有目录里的文件。

`test/extract-command.test.ts`：`--qunica` 走假 fetch + 假 llm 端到端（四个文件、`meta.json` 为 `{groupId, threadId}`、`transcript.md` 以房间名为标题、`issues.json` 初始状态、`thread_id` 透传、有 token 不登录 / 只有邮箱密码先登录）；没有凭据报中文错误且不建目录不调模型；`--file` 的 `meta.json` 是 `{}`；用法错误（先于读配置报出，不依赖配置文件存在）；记录为空；同一天同标题再提一次写到 `-2` 目录并提示，原目录里 `created` 项的 multica id 不动；`--since` 不合法在登录和调模型之前就报错、不发请求。

`test/sync-command.test.ts`：没有 created 项 → 中文报错；`issues.json` 不存在 → 报路径；预检 auth → 提示 `multica login` 并点名 sync；happy path（调用顺序、摘要按拉取前游标显示变化、一次写回游标和 lastSyncAt、`sync-<本地时间>.md` 文件名和内容、终端输出）；一条 `issue get` 失败 → 摘要标注跳过并给原因、其余游标推进；`issue get` 报 auth → 整个中止、`issues.json` 逐字节不变、不落盘；全部失败 → 不写 `issues.json` 但摘要仍落盘；`--summarize`（ping、chatText 收到完整摘要、摘要在前、`<details>` 包完整进度、模型返回空时保留、模型不可达时游标不动）；`--post` 没 meta / meta 为 `{}` / 没凭据 → 只落盘并说明、不发请求；`--post` 有 groupId + threadId → body 带 `thread_id` 和摘要、Bearer 来自环境变量；只有 groupId → 不带 `thread_id`；邮箱密码 → 先登录再发；邮箱密码但登录 401 / qunica 不可达 → 先落盘、游标已推进，再报错点名文件和 `/auth/login`、不 POST 到房间；发回 500 → 文件已存在、游标已推进、错误点名文件和状态码；`meta.json` 坏了 → 碰 multica 之前就报错；`postDigest` 单元：本地时间文件名、补换行、成功 / 失败措辞。

Run: `npm run typecheck && npm test`
Expected: 无类型错误；`# fail 0`（Task 16 及评审修正后 234 个测试）。

- [ ] **Step 7: 手动跑 sync**

Run: `npm run bridge -- sync "sessions/2026-09-28-STW-支付方案讨论"`
Expected: 打印每个已建 issue 的状态、评论、运行结果；会话目录下多出 `sync-<本地日期>-<时分秒>.md`；`issues.json` 里对应项有 `cursor`（含 `lastStatus`）且顶层有 `lastSyncAt`。再跑一次，评论部分只出现新增的，没变化的 issue 归到末尾一行一个。

- [ ] **Step 8: 写 README.md**

````markdown
# roundtable-bridge

## 这是什么

几个 AI 人设在 qunica 房间里讨论，讨论记录交给这座桥：

1. `extract`：读一份讨论记录（qunica 房间，或本地 markdown / JSONL），让 9router 后面的模型提取决议、分歧、待定问题和行动项，写进一个会话目录。
2. `handoff`：在终端里逐条确认行动项（选中、改标题、改指派），确认后用 `multica` CLI 三步建 issue（create → assign → status todo），结果逐条写回会话目录。
3. `sync`：拉取已建 issue 在 Multica 里的状态、新评论、最近一次运行和执行日志，拼成中文摘要，落盘并可选发回原来的 qunica 房间，作为下一场讨论的开场。

桥不认引擎：输入只是"一份讨论记录"，qunica 是来源之一。不做无人值守——行动项必须经人确认才会变成 issue。

## 准备

- **Node ≥ 22**（`package.json` 的 `engines`），然后 `npm install`。
- **multica CLI 0.6.0** 已登录：`multica login`，再确认 `multica workspace list --output json` 能输出。会话过期时 CLI 把提示写到 stdout 并以 exit 3 退出，桥的预检会把它翻译成"请先运行 multica login"。Windows 上如果 PATH 里的 `multica` 是 `.cmd/.bat` 垫片，Node 不经 shell 拒绝执行（EINVAL），把配置里的 `multica.bin` 改成 `multica.exe` 的完整路径（桌面版通常在 `%LOCALAPPDATA%\Programs\@multicadesktop\resources\app.asar.unpacked\resources\bin\multica.exe`）。
- **9router** 运行中（默认 `http://localhost:20128/v1`），并且配置的模型有可用的 provider 凭证。`extract` 开始前、`sync --summarize` 在拉取完成后写游标之前，各会 `GET /models` 探测一次。
- **qunica（可选）**：只有 `extract --qunica` 和 `sync --post` 需要。qunica 桌面版运行中（默认 `http://127.0.0.1:8765`），凭据见下一节。

## 配置

把 `roundtable.config.example.json` **手工复制**为 `roundtable.config.json`（程序不会替你生成；这个文件是本机私有的，已在 `.gitignore`），按需修改：

```json
{
  "llm": { "baseUrl": "http://localhost:20128/v1", "model": "cc/claude-sonnet-4-6", "apiKeyEnv": "ROUNDTABLE_LLM_KEY" },
  "qunica": { "baseUrl": "http://127.0.0.1:8765", "tokenEnv": "QUNICA_TOKEN" },
  "multica": {
    "bin": "multica",
    "projectId": "<multica project list --output json 里的 id>",
    "roleToAgent": { "engineer": "<Multica 里的 agent 名>", "product": "<agent 名>" },
    "defaultAgent": "<agent 名>"
  },
  "sessionsDir": "sessions"
}
```

| 字段 | 必填 | 说明 |
|---|---|---|
| `llm.baseUrl` | 是 | 9router 的 OpenAI 兼容端点。 |
| `llm.model` | 是 | 交给 9router 的模型 id，例如 `cc/claude-sonnet-4-6`。 |
| `llm.apiKeyEnv` | 否 | 放 API key 的环境变量名，默认 `ROUNDTABLE_LLM_KEY`；没设置时发占位字符串 `local`（本地 9router 免密）。 |
| `qunica.baseUrl` | 否 | qunica 桌面版地址，默认 `http://127.0.0.1:8765`。 |
| `qunica.tokenEnv` | 否 | 放 qunica access_token 的环境变量名，默认 `QUNICA_TOKEN`。 |
| `multica.bin` | 否 | `multica` 可执行文件，默认 `multica`（走 PATH）；Windows 见上一节。 |
| `multica.projectId` | 否 | 建 issue 时的 `--project`；不用就把这一行删掉（或设为空字串），留着示例里的占位文字会被原样传给 multica。用 `multica project list --output json` 查。 |
| `multica.roleToAgent` | 否 | 提取出的角色（`engineer` / `product` / `design` / `ops` / `qa`）到 Multica agent 名的映射，不区分大小写；没命中用 `defaultAgent`，`handoff` 时还能改。 |
| `multica.defaultAgent` | 是 | 兜底的 agent 名。 |
| `sessionsDir` | 否 | 会话目录的根，默认 `sessions`（已在 `.gitignore`）。 |

敏感值都放环境变量。qunica 凭据两种给法，任选其一：

- `QUNICA_TOKEN=<access_token>`（变量名随 `qunica.tokenEnv`）。`npm run probe:qunica` 登录后会打印一个。
- `QUNICA_EMAIL` + `QUNICA_PASSWORD`（qunica 桌面版的本地账号），程序每次运行时向 `qunica.baseUrl` 登录换 token。

两种都没有时，`extract --qunica` 直接报错；`sync --post` 只落盘并说明。凭据有但登录失败（密码错、qunica 没启动）时两条命令都报错，`sync --post` 会先把摘要落盘。

PowerShell 里设置环境变量用 `$env:QUNICA_TOKEN = '...'`，cmd 用 `set QUNICA_TOKEN=...`。

## 用法

所有命令通过 `npm run bridge -- <子命令>` 运行，可加 `--config <file>` 指定配置文件（默认 `roundtable.config.json`）；`-h` / `--help` 显示用法，未知参数会报"参数不正确"并附用法。

### 1. 提取：`extract`

```
npm run bridge -- extract --file 讨论记录.md
npm run bridge -- extract --file 讨论记录.jsonl
npm run bridge -- extract --qunica <groupId> [--thread <threadId>] [--since 2026-09-28T00:00:00+08:00]
```

本地 markdown 格式：可选首行 `# 标题`，之后每条发言以 `## 发言者` 开头，正文延续到下一个 `## `（见 `test/fixtures/sample-transcript.md`）。JSONL 格式：每行一个 JSON，首行可为 `{"title": "..."}`，其余为 `{"speaker", "role", "text", "at"?}`，`role` 取 `human` / `agent` / `moderator`。markdown 和 qunica 来源按发言人名字猜角色：`我` / `user` / `human` / `你` 是 human，名字含"主持"或 `moderator` 是 moderator，其余是 agent。

`--qunica` 从房间最新一页往前翻到头（或翻到 `--since` 之前），跳过系统消息和非文本消息，房间名作为讨论标题。

成功后在 `<sessionsDir>/<本地日期>-<标题 slug>/` 下写四个文件，并打印摘要、决议、待定和行动项：

| 文件 | 内容 |
|---|---|
| `transcript.md` | 统一格式的讨论记录（首行 `# 标题`）。`handoff` 和 `sync` 从它取会话标题。 |
| `extract.json` | 模型输出：`summary` / `decisions` / `disagreements` / `open_questions` / `action_items`（`a1`, `a2`… 每项含 description、rationale、suggested_role、priority），加 `model` 和 `extracted_at`。 |
| `issues.json` | 每个行动项一条：`id` / `title` / `status`（初始全部 `proposed`）/ `assignee`。后续命令只改这个文件。 |
| `meta.json` | 会话来源：`--qunica` 写 `{ "groupId", "threadId"? }`，`--file` 写 `{}`。`sync --post` 据此决定发回哪里。 |

同一天同一标题再次提取时不会覆盖已有目录，而是写到 `…-2`、`…-3` 并在终端提示实际目录（已交接的会话及其 issue id 保持不变）；只想拉新增的讨论请加 `--since`。

### 2. 交接：`handoff`

```
npm run bridge -- handoff sessions/<目录>
```

先跑 `multica workspace list` 预检（未登录立刻退出并提示 `multica login`），然后列出行动项：

```
[1] high   支付回调幂等处理          → codex-dev
[2] medium 管理后台订单列表分页      → codex-dev
[3] low    对比视图移动端降级        → pm-agent
输入：all | 1,3（选中编号）| e2（改标题）| a2 <agent>（改指派）| d2（看描述）| q（退出）
```

`all` 选中全部，`1,3` 只选这几个（没选中的 `proposed` 项记为 `skipped`，下次可重新选）；`e2` 改第 2 项标题，`a2 codex-dev` 改指派，`d2` 看模型写的完整描述，`q` 什么都不建。全角逗号和全角数字也认。

确认后逐条三步建 issue：`issue create --status backlog`（描述写在会话目录里的 `desc-<id>.md`，运行时 cwd 设为会话目录）→ `issue assign --to <agent> --no-start` → `issue status todo`。每项完成立即写回 `issues.json`：

- `created`：带 `multica.issueId` / `multica.key` 和 `createdAt`。
- `failed`：记下停在哪一步（`step`）和 CLI 输出；再跑一次 `handoff` 选中它会从那一步续做，不重复建。
- `skipped`：看过但没建，再跑 `handoff` 可重新选中。

全部都是 `created` 时 `handoff` 直接提示去 `sync`。这条命令需要在真正的终端里运行（要读标准输入）。

### 3. 同步：`sync`

```
npm run bridge -- sync sessions/<目录> [--post] [--summarize]
```

对每个 `created` 的 issue 串行跑 `issue get`、`issue comment list --since`、`issue runs`、`issue run-messages --since`，只播报上次同步之后的新内容：状态"旧 → 新"、新评论、最近一次运行（含结果 / 错误 / PR）、执行日志末尾。没有变化的 issue 归到末尾一行一个。某个 issue 的 `issue get` 失败只在摘要里标注"本次拉取失败，已跳过"并给原因，其余照常；中途碰到会话过期则整个中止、什么都不写。

- 默认：摘要打印到终端，并写 `sessions/<目录>/sync-<本地日期>-<时分秒>.md`；成功拉到的 issue 在 `issues.json` 里推进 `cursor`（`lastCommentAt` / `lastCommentIds` / `lastRunId` / `lastRunSeq` / `lastStatus`），顶层写 `lastSyncAt`。
- `--summarize`：让 9router 把摘要压成 200 字内的要点，放在最前面；完整进度折叠在 `<details>` 里。模型不可达时命令失败、游标不动，下次重跑还能看到同样的新内容。
- `--post`：按 `meta.json` 的 `groupId` / `threadId` 以当前用户身份把摘要发回原房间同一线程。会话不是从 qunica 拉的，或两种凭据都没有，都只落盘并说明原因（正常退出）；有凭据但登录失败或 qunica 不可达，以及发回失败（非 2xx），都报错并点名已保存的文件，摘要不会丢。

会话目录里最终会有：`transcript.md`、`extract.json`、`issues.json`、`meta.json`、`desc-<id>.md`（每个建过的 issue 一份）、`sync-<日期>-<时分秒>.md`（每次同步一份）。

## 开发

```
npm run typecheck      # tsc --noEmit
npm test               # node:test + tsx，全部离线：注入假 runner / fetch / llm / 时钟
```

规矩：不 `process.exit()`（入口用 `process.exitCode`）；给用户看的字串是中文；先写失败的测试再写实现；临时目录在 `after()` 里清掉；不加依赖（只有 `openai` 和 `zod`）。

三个风险探测脚本，结果记在 `docs/probe-results.md`：

```
npm run probe:llm        # R1：9router 是否透传 response_format（环境变量 ROUNDTABLE_LLM_BASE / _MODEL / _KEY）
npm run probe:multica    # R2：不经 shell spawn multica.exe，看 --output json 输出
npm run probe:qunica     # R3：登录后打印 access_token、列群组、读消息（QUNICA_EMAIL / QUNICA_PASSWORD，可选 QUNICA_BASE / QUNICA_GROUP，QUNICA_POST_TEST=1 试发一条）
```

设计文档在 `docs/superpowers/specs/`，实施计划在 `docs/superpowers/plans/`。

## 已知限制

- **multica `--output json` 的形状没有实机核实过。** 探测时 CLI 会话已过期，`issue get` / `issue comment list` / `issue runs` / `issue run-messages` 只核对了子命令和参数存在。代码对"数组或包一层对象"、空输出、字面 `null` 都做了兼容，形状对不上时会在摘要里说明缺了哪个字段，而不是悄悄当成没有变化。`issue create --output json` 的返回只依赖 `id`（和可选的 `identifier`），对不上会干净地失败并提醒先到 Multica 里核对再重试。
- **qunica 的 REST 端点和字段名来自阅读前端源码**，本机没装 qunica，`probes/qunica-api.mjs` 没有跑过。假定的端点见 `src/source/qunica.ts` 头部注释；发消息时 `thread_id` 放在 body 里是猜的。字段名对不上时程序会 `console.warn` 点名字段，改动集中在该文件的"字段读取"一段。
- **评论 `--since` 的开闭区间和时间精度未知**：请求比游标早 1 秒发出，与游标同一时刻的评论按 id 去重，两种语义下都不漏不重。
- 摘要里的时间、会话目录名、`sync-*.md` 文件名都用本地时间；`issues.json` 里的 `createdAt` / `lastSyncAt` / 游标是 ISO（UTC）。
- Windows：`multica.bin` 可能要写 `multica.exe` 完整路径（见"准备"）；子进程一律不经 shell 启动，60 秒超时。

## 第三方

- `src/multica/cli.ts` 与 `src/multica/types.ts` 改造自 [Korkyzer/multica-mcp](https://github.com/Korkyzer/multica-mcp)（MIT），原始许可见 `THIRD_PARTY_NOTICES.md`。
- [qunica](https://github.com/sligter/qunica) 只通过 HTTP 调用，没有引入或修改它的代码（它没有 LICENSE）。
````

- [ ] **Step 9: 提交**

```bash
git add src/store.ts src/commands/extract.ts test/store.test.ts test/extract-command.test.ts
git commit -m "feat(store,extract): meta.json and extract --qunica

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"

git add src/cli.ts src/commands/sync.ts src/sync/post.ts test/sync-command.test.ts
git commit -m "feat(sync): sync command with digest, cursor persistence and optional qunica post

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"

git add README.md docs/
git commit -m "docs: README and plan/design sync for Task 16

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 17: 收尾验证

**Files:**
- Modify: `docs/probe-results.md`

- [x] **Step 1: 全量检查**

Run: `npm run typecheck && npm test`
Expected: 类型检查无输出；测试全部通过，`# fail 0`。
结果（2026-09-29）：类型检查无输出；`tests 234 / pass 234 / fail 0`；`npm run bridge -- --help` exit 0；`git grep "尚未实现" src` 与 `git grep "process.exit(" src` 均无匹配。

- [x] **Step 2: 端到端手动清单**

结果（2026-09-29）：四条在本机都无法执行——9router 没有激活的 provider 凭证、multica CLI 会话已过期、qunica 未安装——已逐条记为「阻塞（环境）」写进 `docs/probe-results.md` 的「端到端清单（2026-09-29）」，含阻塞点和解阻塞命令；环境就位后按该表顺序补跑。

按顺序做，每条在 `docs/probe-results.md` 末尾记一行"通过/失败 + 备注"：

1. `npm run bridge -- extract --file test/fixtures/sample-transcript.md` 生成会话目录。
2. `handoff` 选 `all`，全部 `✓`；Multica 桌面端看到 issue 处于 todo、已指派、描述含"来源：roundtable 讨论"。
3. 等 Multica agent 跑完至少一个 issue，`sync` 能看到状态变化和评论。
4. （qunica 装好后）在 qunica 开一场真实讨论，`extract --qunica <groupId>` 拉到记录并提取；`sync --post` 把摘要发回房间。

- [x] **Step 3: 提交并推送**

结果（2026-09-29）：已提交 `docs/probe-results.md` 和本文件；`git push` 未执行，留给用户。

```bash
git add docs/probe-results.md
git commit -m "docs: record probe and end-to-end results

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
git push
```

---

## 自查记录

- **规格覆盖**：§8.1 extract → Task 8/9/10/16；§8.2 handoff 四步（create 已带 `--status backlog`，合并为三步）→ Task 11/12/13；§8.3 sync → Task 14/16；§9 探测 → Task 7、Task 15 开头；§10 错误处理：9router ping（Task 4/10）、JSON 重试（Task 4）、multica 预检（Task 13/16）、单条失败续做（Task 11）、sync 单 issue 失败跳过（Task 16）、子进程 60s 超时（Task 6）；§11 测试 → 各任务；§6 配置 → Task 5；§7 数据模型 → Task 2。
- **与规格的差异**：规格 §8.2 初稿写的是四步（create → backlog → assign → todo），实现时因 `issue create` 直接支持 `--status backlog` 合并为三步，语义不变，规格已同步改为三步；assign 的参数按已装 CLI 的帮助用 `--to <agent> --no-start`（规格初稿写的是 `--assignee`）。`meta.json` 是规格初稿没有的新文件，用来记住会话来自哪个 qunica 房间 / 线程（形状 `{ groupId?, threadId? }`），实现后已补进规格 §7.4。
- **类型一致性**：`IssueItem.step` 取值 `create | assign | todo` 与 `createOne` 的 `ORDER` 一致；`PullResult.cursor` 与 `IssueItem.cursor` 同构；`LlmClient` 三个方法在 Task 4 定义、Task 9/16 使用；`ReviewIo` 在 Task 12 定义、Task 13 使用。
