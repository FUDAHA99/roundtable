# T10：预置岗位与团队模板、提示词生成

你在 roundtable 单仓的一个 git worktree 里工作（分支 `codex/T10`）。先在仓库根目录 `npm install`。核心库在 `packages/core`（TypeScript，ESM，`.js` 后缀导入，zod v4，`node:test`）。

## 背景

Roundtable 是"一人公司"的会议室：房间里坐的是一家公司的岗位（Persona），按团队模板（TeamTemplate）一次拉起阵容。类型已经定义在 `packages/core/src/engine/types.ts`（**先读它**）：`Persona`（name 称呼、title 职位、department 部门、responsibilities 职责、concerns 关注点、style 风格、authority 决策权 decide/advise/execute、defaultExecutor claude/codex/opencode/human、可选 systemPrompt 覆盖）、`TeamTemplate`（personaIds、moderatorPersonaId 主持人、deciderPersonaId 拍板人、mode、budget）、`Room`、`Message`。

## 要产出

### 1. `packages/core/src/engine/presets.ts`

导出：

```ts
export const PRESET_PERSONAS: Persona[]        // 14 个，id 固定为下表的英文 id，createdAt/updatedAt 用常量 '2026-09-30T00:00:00.000Z'
export const PRESET_TEMPLATES: TeamTemplate[]  // 5 个，builtin: true，id 固定
export function presetPersonaById(id: string): Persona | undefined
```

14 个岗位（id / 称呼 / 职位 / 部门 / 决策权 / 默认执行者）。称呼用中文常见的叫法，别都叫"老X"，要像一家真实公司里的人：

| id | 称呼 | 职位 | department | authority | defaultExecutor |
|---|---|---|---|---|---|
| ceo | 方总 | CEO / 创始人 | management | decide | human |
| pm | 林珊 | 项目经理 | management | advise | human |
| product | 周然 | 产品经理 | product | advise | claude |
| designer | 苏雨 | 产品设计师 | design | advise | claude |
| architect | 陈工 | 技术负责人 / 架构师 | engineering | advise | codex |
| backend | 老赵 | 后端工程师 | engineering | execute | codex |
| frontend | 小唐 | 前端工程师 | engineering | execute | claude |
| devops | 阿坤 | 运维 / DevOps | engineering | execute | codex |
| qa | 何静 | 测试工程师 | quality | execute | claude |
| growth | 秦朗 | 市场 / 增长 | growth | advise | human |
| ops | 王姐 | 运营 / 客服 | operations | advise | human |
| finance | 顾会计 | 财务 / 合规 | finance_legal | advise | human |
| user_rep | 用户小李 | 用户代表 | external | advise | human |
| red_team | 老魏 | 风险官（唱反调） | external | advise | human |

每个岗位：`responsibilities` 3–5 条、`concerns` 3–5 条、`style` 一句话。写得具体，像岗位说明书，不要空话。参考（不要照抄）：架构师盯"方案可行性、技术风险、边界条件、技术债"；风险官"专找方案漏洞、最坏情况、被忽略的前提，不负责给方案"；用户代表"只从使用者角度说话，不懂实现，会问'这对我有什么用'"。

5 个模板（id / 名称 / 阵容 / 主持 / 拍板 / mode）：

| id | 名称 | personaIds | moderator | decider | mode |
|---|---|---|---|---|---|
| dev_squad | 产品研发小队 | pm, product, architect, backend, frontend, qa | pm | product | moderator |
| tech_review | 技术评审 | architect, backend, frontend, devops, qa, red_team | architect | architect | moderator |
| all_hands | 初创公司全员会 | ceo, pm, product, architect, growth, finance, red_team | pm | ceo | moderator |
| release_check | 上线前检查 | pm, qa, devops, finance, ops, red_team | pm | pm | round_robin |
| incident_review | 用户问题复盘 | product, ops, user_rep, backend, qa | product | product | round_robin |

`description` 一句话写适用场景；`budget` 用 schema 默认值（`BudgetSchema.parse({})`）。

### 2. `packages/core/src/engine/prompt.ts`

```ts
export type PromptContext = {
  company: string            // 公司档案原文，可为空串
  room: Pick<Room, 'title' | 'topic' | 'mode'>
  roster: Persona[]          // 阵容，用于告诉每个人"在座的还有谁"
  moderator?: Persona
  decider?: Persona
}

/** 岗位发言的 system 提示词。persona.systemPrompt 存在时以它为主体，仍拼上公司档案、议题、阵容、规则 */
export function buildPersonaSystemPrompt(persona: Persona, ctx: PromptContext, opts: { spokenCount: number; maxChars?: number; instruction?: string }): string

/** 主持人每步的 system 提示词：要求只输出 JSON */
export function buildModeratorPrompt(moderator: Persona, ctx: PromptContext, opts: { stepsLeft: number; hasDecider: boolean }): string

/** 收敛陈述的 system 提示词：给拍板人（或主持人） */
export function buildConvergencePrompt(speaker: Persona, ctx: PromptContext): string

/** 阵容表：一行一个岗位 "称呼（职位）：一句话职责"，供主持人和提取器用 */
export function rosterTable(roster: Persona[]): string

/** 把历史消息渲染成给模型看的文本：`[称呼·职位]：内容`，用户是 `[你]`，系统是 `[系统]`；超过 maxChars 从最早截断并在开头加"（更早的 K 条发言已省略）" */
export function renderHistory(messages: Message[], personas: Map<string, Persona>, maxChars: number): string
```

提示词要求（中文）：

- 岗位提示词包含：你是谁（称呼、职位、部门）、职责、你在会上盯着什么、发言风格、决策权含义（拍板人："分歧充分后由你定"；执行岗："行动项落到你头上时说清你需要什么"）、公司档案（有则整段附上，标题"公司档案"）、本场议题、在座的人（阵容表，标出主持人与拍板人）、固定规则：用中文；直接说观点和理由，不复述别人；不自称 AI；每次发言不超过 `maxChars`（默认 300）字；已经发言 `spokenCount` 次，别重复自己；`instruction`（主持人给的一句引导）存在时放在最后一段"主持人提示"。
- 主持人提示词：你是主持人（称呼、职位）；目标是让讨论在预算内收敛为决议与行动项；每一步**只输出一个 JSON 对象**，形状 `{"action":"speak"|"converge"|"ask_user"|"ask_decider","personaId"?:string,"instruction"?:string,"reason":string}`，`personaId` 必须是阵容里的 id（把 id 列表写进提示词）；规则：同一人不要连续点两次；分歧充分但没共识时且 `hasDecider` 为 true 用 `ask_decider`；需要用户补充信息用 `ask_user`；`stepsLeft` 少于 3 时倾向 `converge`；不要在 JSON 外输出任何字。
- 收敛提示词：以拍板人（或主持人）身份写一段收敛陈述，分四节：决议（每条一句，标注谁提出）、分歧（未达成共识的点）、待定（需要用户或后续确认的）、行动项（每条：做什么、归哪个岗位、验收标准）。中文，Markdown，不超过 600 字。

### 3. 测试 `packages/core/test/presets.test.ts`、`packages/core/test/prompt.test.ts`

- 14 个岗位、5 个模板都能通过 `PersonaSchema` / `TeamTemplateSchema` 校验；id 唯一；模板引用的 personaIds、moderator、decider 都存在于 14 个岗位里；每个岗位 responsibilities 与 concerns 各 ≥ 3 条。
- `buildPersonaSystemPrompt` 包含称呼、职位、每条职责、公司档案文本、议题、阵容里其他人的称呼、字数上限、`spokenCount`；`systemPrompt` 覆盖时以覆盖文本开头。
- `buildModeratorPrompt` 包含所有 personaId、JSON 形状里的四个 action、`stepsLeft`。
- `renderHistory`：格式 `[称呼·职位]：内容`；用户 `[你]`；截断时开头有"已省略"且保留最新的消息；不超过 maxChars 时无省略行。
- 快照式断言用 `assert.match` 关键片段，不要整段字面比对。

## 验收

仓库根目录 `npm run typecheck`、`npm test` 通过（核心包现有测试 + 你的新测试；注意仓库里可能有别的任务正在改 `executor-detect.test.ts`，它失败与你无关，你只需保证自己的两个测试文件全过并在总结里说明）。

## 约束

- 只新建 `packages/core/src/engine/presets.ts`、`packages/core/src/engine/prompt.ts` 和两个测试文件。不要改 `types.ts`。
- 不要 `git commit`。不引新依赖。注释中文。
- 最后三到五句总结：做了什么、测试数、哪些提示词措辞你没把握。
