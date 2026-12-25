# V2-T5a：声明式插件清单校验、工作流类型、插件存储

你在 roundtable 单仓的一个 git worktree 里工作（分支 `codex/V2-T5a`），依赖已装好（缺 `node_modules` 就在仓库根目录 `npm install`）。核心库 `packages/core`（TypeScript，ESM，`.js` 后缀导入，`node:test`，zod v4：注意嵌套对象缺省用 `.prefault({})`，错误文本用 `z.prettifyError`）。

## 背景

v0.2 的插件是**声明式**的：一个文件夹一份 `plugin.json`，不含代码，用 zod 校验后才加载（设计文档 `docs/superpowers/specs/2026-09-30-roundtable-v0.2-design.md` 第 10 节；工作流模型见第 9 节）。你做纯数据层：清单 schema、解析与校验、`$secret:` 引用收集、插件目录存储（安装 / 卸载 / 启停）。接入注册表与接口由另一个任务做。

**先读**：`packages/core/src/engine/types.ts`（`PersonaSchema`、`TeamTemplateSchema`、`BudgetSchema`、`RoomModeSchema`）、`packages/core/src/store/company-store.ts`（目录型存储的写法、`writeAtomic`、`isValidCompanyId` 那种 id 校验）、`packages/core/src/registry/types.ts`（注册项形状，你的定义要能映射过去）、`packages/core/test/company-store.test.ts`（测试写法）。设计文档第 9、10 节请完整读一遍。

## 要产出

### `packages/core/src/workflow/types.ts`

按设计第 9 节用 zod 定义并导出类型：`WorkflowTriggerSchema`（`{ kind: 'manual' } | { kind: 'schedule', cron: string, timezone: string }`）、`WorkflowStepsSchema`（meeting / extract / enqueue / review / notify? / digest，字段与缺省值按文档；`enqueue.mode` 缺省 `confirm`，`review.mode` 缺省 `manual`，`digest.enabled` 缺省 true）、`WorkflowSchema`（id, companyId, name, description 缺省空, trigger, steps, enabled 缺省 true, createdAt, updatedAt）、`WorkflowPresetSchema = WorkflowSchema.omit({ id, companyId, createdAt, updatedAt })`、`WorkflowRunStatusSchema`、`WorkflowRunSchema`。`cron` 只校验非空字符串（解析放在运行器里）。

### `packages/core/src/plugins/manifest.ts`

```ts
export const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9-]{1,40}$/
export function isValidPluginId(id: string): boolean
/** 插件提供的执行者 / MCP 服务器 / 通知器在系统里的全局 id */
export function qualifiedId(pluginId: string, localId: string): string   // `plugin:${pluginId}:${localId}`

export const PluginExecutorSchema = z.object({
  id, name,
  command: z.string().min(1),
  /** 占位符：{prompt_file}（提示词文件路径）、{cwd}、{model}；promptVia 为 arg 时用 {prompt} */
  args: z.array(z.string()).default([]),
  promptVia: z.enum(['stdin', 'file', 'arg']).default('stdin'),
  output: z.enum(['text', 'jsonl']).default('text'),
  timeoutMinutes: z.number().int().min(1).max(600).default(30),
  env: z.record(z.string(), z.string()).default({}),
})
export const PluginMcpServerSchema = z.object({ id, name, command, args 缺省 [], env 缺省 {} })   // env 值可为 "$secret:NAME"
export const PluginPersonaPackSchema = z.object({
  id, name, description 缺省空,
  personas: z.array(PersonaSchema.omit({ createdAt: true, updatedAt: true })).default([]),
  templates: z.array(TeamTemplateSchema.omit({ createdAt: true, updatedAt: true, builtin: true })).default([]),
})
export const PluginKnowledgePresetSchema = z.object({ kind: z.enum(['folder', 'url', 'text']), name, folder?, url?: { href }, text?: { content } })  // 与 kind 匹配的字段必须有，用 superRefine
export const PluginNotifierSchema = z.object({ id, name, type: z.enum(['webhook', 'feishu', 'wecom']), url: z.string().min(1) /* 可为 $secret:NAME */, template: z.string().optional() })
export const PluginManifestSchema = z.object({
  id: 满足 PLUGIN_ID_RE, name, version: z.string().min(1), author 可选, description 缺省空,
  provides: z.object({
    executors: [] 缺省, mcpServers, personaPacks, workflowPresets: z.array(WorkflowPresetSchema), knowledgePresets, notifiers,
  }).prefault({}),
})
export type PluginManifest = z.infer<typeof PluginManifestSchema>

export type ParseResult = { ok: true; manifest: PluginManifest } | { ok: false; errors: string[] }
/** 解析 JSON 文本或已解析对象；errors 是人能读的中文行（含字段路径） */
export function parseManifest(input: string | unknown): ParseResult
/** 六类 provides 里同类之间 id 不能重复；模板引用的 personaIds 必须在同一岗位包里 */
（放进 parseManifest 的 superRefine，或单独 validateManifest；测试要覆盖）
/** 清单里所有 "$secret:NAME" 引用的 NAME，去重、排序 */
export function collectSecretRefs(manifest: PluginManifest): string[]
export const SECRET_REF_RE = /^\$secret:([A-Z][A-Z0-9_]*)$/
```

### `packages/core/src/plugins/store.ts`

```ts
/** data/plugins/<pluginId>/plugin.json（+ 资源文件）；data/plugins/state.json = { disabled: string[] } */
export type InstalledPlugin = { manifest: PluginManifest; dir: string; enabled: boolean; installedAt: string }
export class PluginStore {
  constructor(root: string /* 数据目录根 */, opts?: { now?: () => Date; warn?: (m: string) => void })
  pluginsDir(): string
  async list(): Promise<InstalledPlugin[]>            // 坏清单跳过并 warn
  async get(id: string): Promise<InstalledPlugin | undefined>
  /** 校验 dir/plugin.json 后整目录复制到 plugins/<id>/；已存在同 id 时 replace 为 true 才覆盖（先删再拷） */
  async installFromDir(dir: string, opts?: { replace?: boolean }): Promise<InstalledPlugin>
  async remove(id: string): Promise<boolean>           // rm -r，并从 disabled 去掉
  async setEnabled(id: string, enabled: boolean): Promise<InstalledPlugin>
}
```
`installedAt` 取 `plugin.json` 的 mtime 或写入 `plugins/<id>/.installed`（任选，注释说明）。目录复制用 `fs.cp(..., { recursive: true })`。

### `packages/core/src/plugins/index.ts`、`packages/core/src/workflow/index.ts`
统一导出。

### 一个示例插件 `packages/core/test/fixtures/plugins/acme-tools/plugin.json`
按设计 10.1 的示例填满六类（执行者用 `node` 命令：`command: "node"`, `args: ["-e", "…", "{prompt_file}"]`），供测试与后续接口测试用。

## 测试

- `packages/core/test/plugin-manifest.test.ts`：示例清单解析成功且缺省值补齐；坏 id、缺 version、未知 `promptVia`、`knowledgePresets` 的 kind 与字段不匹配、同类 id 重复、模板引用不存在的岗位 → `ok: false` 且 `errors` 含字段路径；`collectSecretRefs` 收齐 mcpServers.env 与 notifiers.url 里的引用并去重排序；`qualifiedId`。
- `packages/core/test/plugin-store.test.ts`：从夹具目录安装 → list/get；重复安装不带 replace 抛错，带 replace 覆盖；禁用后 `enabled: false` 且重启（新建 PluginStore 实例）仍禁用；remove 后目录不存在且 state 里没有它；坏 plugin.json 的目录被跳过并 warn。
- `packages/core/test/workflow-types.test.ts`：预置三个工作流（研发迭代周会 / 用户问题复盘 / 上线前检查，按设计第 9 节的描述写成 `WorkflowPreset` 字面量放在 `packages/core/src/workflow/presets.ts` 并导出 `WORKFLOW_PRESETS`）都能通过 schema；缺省值正确；非法 cron 类型被拒。

## 验收

仓库根目录 `npm run typecheck` 无输出、`npm test` 全绿（现有测试不能坏）。

## 约束

- 只新建 `packages/core/src/plugins/*`、`packages/core/src/workflow/*`、上述测试与夹具。不改 engine / executor / store 下的现有文件、不引新依赖。
- 不要 `git commit`。注释中文，风格照现有文件。
- 结束时三到五句总结：做了什么、测试数、schema 上你做的取舍。
