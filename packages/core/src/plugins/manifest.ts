import { z } from 'zod'
import { PersonaSchema, TeamTemplateSchema } from '../engine/types.js'
import { WorkflowPresetSchema } from '../workflow/types.js'

export const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9-]{1,40}$/
export const SECRET_REF_RE = /^\$secret:([A-Z][A-Z0-9_]*)$/

export function isValidPluginId(id: string): boolean {
  return PLUGIN_ID_RE.test(id)
}

/** 插件提供的执行者、MCP 服务器、通知器在系统里的全局 id。 */
export function qualifiedId(pluginId: string, localId: string): string {
  return `plugin:${pluginId}:${localId}`
}

const Id = z.string().min(1)
const Name = z.string().min(1)

export const PluginExecutorSchema = z.object({
  id: Id,
  name: Name,
  command: z.string().min(1),
  /** 占位符：{prompt_file}、{cwd}、{model}；promptVia 为 arg 时用 {prompt}。 */
  args: z.array(z.string()).default([]),
  promptVia: z.enum(['stdin', 'file', 'arg']).default('stdin'),
  output: z.enum(['text', 'jsonl']).default('text'),
  timeoutMinutes: z.number().int().min(1).max(600).default(30),
  env: z.record(z.string(), z.string()).default({}),
})
export type PluginExecutor = z.infer<typeof PluginExecutorSchema>

export const PluginMcpServerSchema = z.object({
  id: Id,
  name: Name,
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
  env: z.record(z.string(), z.string()).default({}),
})
export type PluginMcpServer = z.infer<typeof PluginMcpServerSchema>

export const PluginPersonaPackSchema = z.object({
  id: Id,
  name: Name,
  description: z.string().default(''),
  personas: z.array(PersonaSchema.omit({ createdAt: true, updatedAt: true })).default([]),
  templates: z.array(TeamTemplateSchema.omit({ createdAt: true, updatedAt: true, builtin: true })).default([]),
})
export type PluginPersonaPack = z.infer<typeof PluginPersonaPackSchema>

export const PluginKnowledgePresetSchema = z
  .object({
    kind: z.enum(['folder', 'url', 'text']),
    name: Name,
    folder: z
      .object({
        path: z.string().min(1),
        include: z.array(z.string()).optional(),
        exclude: z.array(z.string()).optional(),
      })
      .optional(),
    url: z.object({ href: z.string().min(1) }).optional(),
    text: z.object({ content: z.string() }).optional(),
  })
  .superRefine((preset, ctx) => {
    if (!preset[preset.kind]) {
      ctx.addIssue({ code: 'custom', path: [preset.kind], message: `类型为 ${preset.kind} 时必须提供 ${preset.kind} 字段` })
    }
  })
export type PluginKnowledgePreset = z.infer<typeof PluginKnowledgePresetSchema>

export const PluginNotifierSchema = z.object({
  id: Id,
  name: Name,
  type: z.enum(['webhook', 'feishu', 'wecom']),
  url: z.string().min(1),
  template: z.string().optional(),
})
export type PluginNotifier = z.infer<typeof PluginNotifierSchema>

export const PluginManifestSchema = z
  .object({
    id: z.string().regex(PLUGIN_ID_RE, '插件 id 必须为 2–41 位小写字母、数字或连字符，且以字母或数字开头'),
    name: Name,
    version: z.string().min(1),
    author: z.string().optional(),
    description: z.string().default(''),
    provides: z
      .object({
        executors: z.array(PluginExecutorSchema).default([]),
        mcpServers: z.array(PluginMcpServerSchema).default([]),
        personaPacks: z.array(PluginPersonaPackSchema).default([]),
        workflowPresets: z.array(WorkflowPresetSchema).default([]),
        knowledgePresets: z.array(PluginKnowledgePresetSchema).default([]),
        notifiers: z.array(PluginNotifierSchema).default([]),
      })
      .prefault({}),
  })
  .superRefine((manifest, ctx) => {
    const checkIds = (items: { id: string }[], path: (string | number)[]) => {
      const seen = new Set<string>()
      items.forEach((item, index) => {
        if (seen.has(item.id)) ctx.addIssue({ code: 'custom', path: [...path, index, 'id'], message: `id 重复：${item.id}` })
        seen.add(item.id)
      })
    }
    // 工作流与知识预置按设计没有 id，其余扩展点各自在本类内唯一。
    for (const kind of ['executors', 'mcpServers', 'personaPacks', 'notifiers'] as const) {
      checkIds(manifest.provides[kind], ['provides', kind])
    }
    manifest.provides.personaPacks.forEach((pack, packIndex) => {
      const path = ['provides', 'personaPacks', packIndex]
      checkIds(pack.personas, [...path, 'personas'])
      checkIds(pack.templates, [...path, 'templates'])
      const ids = new Set(pack.personas.map((persona) => persona.id))
      pack.templates.forEach((template, templateIndex) => {
        const checkRef = (id: string, field: (string | number)[]) => {
          if (!ids.has(id))
            ctx.addIssue({ code: 'custom', path: [...path, 'templates', templateIndex, ...field], message: `岗位不在同一岗位包中：${id}` })
        }
        template.personaIds.forEach((id, index) => checkRef(id, ['personaIds', index]))
        if (template.moderatorPersonaId) checkRef(template.moderatorPersonaId, ['moderatorPersonaId'])
        if (template.deciderPersonaId) checkRef(template.deciderPersonaId, ['deciderPersonaId'])
      })
    })
  })
export type PluginManifest = z.infer<typeof PluginManifestSchema>
export type ParseResult = { ok: true; manifest: PluginManifest } | { ok: false; errors: string[] }

/** 解析 JSON 或对象；逐项输出中文错误与字段路径，不修改全局 zod 语言。 */
export function parseManifest(input: string | unknown): ParseResult {
  let raw: unknown = input
  if (typeof input === 'string') {
    try {
      raw = JSON.parse(input)
    } catch {
      return { ok: false, errors: ['$：JSON 格式不合法'] }
    }
  }
  const result = PluginManifestSchema.safeParse(raw, { error: z.locales.zhCN().localeError })
  if (result.success) return { ok: true, manifest: result.data }
  return {
    ok: false,
    errors: result.error.issues.map(
      (issue) => `${issue.path.length ? '' : '$：'}${z.prettifyError(new z.ZodError([issue])).replace(/\s*\n\s*/g, ' ')}`,
    ),
  }
}

/** 递归收集清单中完整匹配的密钥引用；不解析插值，也不读取密钥值。 */
export function collectSecretRefs(manifest: PluginManifest): string[] {
  const refs = new Set<string>()
  const visit = (value: unknown): void => {
    if (typeof value === 'string') {
      const match = SECRET_REF_RE.exec(value)
      if (match) refs.add(match[1])
    } else if (value && typeof value === 'object') {
      for (const item of Object.values(value)) visit(item)
    }
  }
  visit(manifest)
  return [...refs].sort()
}
