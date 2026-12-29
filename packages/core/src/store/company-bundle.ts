// 公司空间迁移包导出与跨端安全导入（v0.5 M4）：
//   - 打包公司档案、设置、岗位与记忆备忘、团队模板、工作流（自动剥离并轮换 Webhook 令牌）、MCP 清单、可移植知识来源与可选房间历史；
//   - 绝不导出明文密钥（仅记录密钥名并在导入后返回 requiredSecrets 供用户按需补填）；
//   - 导入侧严格校验安全实体 ID，杜绝恶意迁移包导致路径穿越。
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { listRoomExtracts, RoomExtractSchema, type RoomExtract } from '../engine/session.js'
import {
  CompanySettingsSchema,
  MessageAttachmentSchema,
  MessageSchema,
  PersonaSchema,
  RoomSchema,
  TeamTemplateSchema,
  TurnSchema,
  type Persona,
  type Room,
  type TeamTemplate,
} from '../engine/types.js'
import { McpServerInputSchema, secretRefsOf, type McpStore } from '../executor/mcp.js'
import type { KnowledgeService } from '../knowledge/service.js'
import { KnowledgeSourceInputSchema, MEETINGS_SOURCE_ID } from '../knowledge/types.js'
import { EXTRACT_FILE, writeAtomic } from '../store.js'
import type { WorkflowStore } from '../workflow/store.js'
import { WorkflowPresetSchema, type WorkflowPreset } from '../workflow/types.js'
import type { Company } from './company-store.js'
import type { DataDir } from './data-dir.js'

const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const SECRET_NAME_RE = /^[A-Z][A-Z0-9_]{0,63}$/

function isSafeEntityId(id: string): boolean {
  return SAFE_ID_RE.test(id) && !id.includes('..')
}

const SafeIdSchema = z.string().refine(isSafeEntityId, '实体 ID 含非法字符')

const SafePersonaSchema = PersonaSchema.extend({ id: SafeIdSchema })
const SafeTemplateSchema = TeamTemplateSchema.extend({ id: SafeIdSchema })
const SafeRoomSchema = RoomSchema.extend({ id: SafeIdSchema })
const SafeTurnSchema = TurnSchema.extend({ id: SafeIdSchema, roomId: SafeIdSchema })
const SafeExtractSchema = RoomExtractSchema.extend({
  roomId: SafeIdSchema,
  turnId: SafeIdSchema,
  sessionId: SafeIdSchema,
})

export const CompanyBundleAttachmentSchema = z.object({
  meta: MessageAttachmentSchema,
  dataBase64: z.string().min(1),
})

export const CompanyBundleRoomSchema = z.object({
  room: SafeRoomSchema,
  turns: z.array(SafeTurnSchema).default([]),
  messages: z.array(MessageSchema).default([]),
  extracts: z.array(SafeExtractSchema).default([]),
  attachments: z.array(CompanyBundleAttachmentSchema).default([]),
})

export const CompanyBundleSchema = z.object({
  format: z.literal('roundtable-company-v1'),
  exportedAt: z.string().min(1),
  company: z.object({
    name: z.string().trim().min(1, '公司名称不能为空').max(80),
    profile: z.string().max(200_000).default(''),
    settings: CompanySettingsSchema.prefault({}),
  }),
  personas: z
    .array(
      z.object({
        persona: SafePersonaSchema,
        memory: z.string().max(100_000).default(''),
      }),
    )
    .default([]),
  templates: z.array(SafeTemplateSchema).default([]),
  workflows: z.array(WorkflowPresetSchema).default([]),
  mcpServers: z.array(McpServerInputSchema).default([]),
  knowledgeSources: z.array(KnowledgeSourceInputSchema).default([]),
  secretNames: z.array(z.string().regex(SECRET_NAME_RE, '密钥名格式不合法')).default([]),
  rooms: z.array(CompanyBundleRoomSchema).optional(),
})

export type CompanyBundle = z.infer<typeof CompanyBundleSchema>

export class CompanyBundleError extends Error {
  constructor(
    readonly code: 'invalid_bundle' | 'import_failed',
    message: string,
  ) {
    super(message)
    this.name = 'CompanyBundleError'
  }
}

export function companyBundleFilename(companyName: string): string {
  const cleaned = companyName
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s-]+|[.\s-]+$/g, '')
  const base = [...cleaned].slice(0, 60).join('').trim() || 'company'
  return `${base}.roundtable-company.json`
}

export type ExportCompanyBundleArgs = {
  companyName: string
  data: DataDir
  workflows: WorkflowStore
  mcp: McpStore
  knowledge: KnowledgeService
  secretNames?: string[]
  includeRooms?: boolean
  now?: () => Date
}

export async function exportCompanyBundle(args: ExportCompanyBundleArgs): Promise<CompanyBundle> {
  const includeRooms = args.includeRooms ?? true
  const exportedAt = (args.now ?? (() => new Date()))().toISOString()

  const [profile, settings, personas, templates, rawWorkflows, rawMcp, rawRooms] = await Promise.all([
    args.data.readProfile(),
    args.data.readSettings(),
    args.data.listPersonas(),
    args.data.listTemplates(),
    args.workflows.list(),
    args.mcp.list(),
    includeRooms ? args.data.listRooms() : Promise.resolve([]),
  ])

  const personaBundles = await Promise.all(
    personas.map(async (persona) => ({
      persona,
      memory: await args.data.readPersonaMemory(persona.id),
    })),
  )

  const exportedRoomIds = new Set(rawRooms.map((r) => r.id))

  // 工作流脱敏：剥离公开触发令牌（导入端自动轮换新令牌）与源机器绝对路径 workspacePath
  const workflows: WorkflowPreset[] = rawWorkflows.map((wf) => {
    const trigger = wf.trigger.kind === 'webhook' ? { kind: 'webhook' as const, filter: wf.trigger.filter } : wf.trigger
    const meeting = { ...wf.steps.meeting }
    delete meeting.workspacePath
    if (meeting.roomId && (!includeRooms || !exportedRoomIds.has(meeting.roomId))) {
      delete meeting.roomId
    }
    return {
      name: wf.name,
      description: wf.description,
      trigger,
      steps: {
        ...wf.steps,
        meeting,
      },
      enabled: wf.enabled,
    }
  })

  // 仅导出用户自建/内置 MCP 条目，插件托管项由目标实例插件系统自行同步
  const mcpServers = rawMcp
    .filter((s) => s.source?.kind !== 'plugin')
    .map((s) => ({
      name: s.name,
      command: s.command,
      args: s.args,
      env: s.env,
      enabled: s.enabled,
    }))

  // 仅导出可跨机器迁移的 text / url 知识来源（folder 依赖本机绝对路径，meetings 由房间历史自动重建）
  const knowledgeSources = args.knowledge
    .listSources()
    .filter((s): s is typeof s & { kind: 'url' | 'text' } => s.kind === 'url' || s.kind === 'text')
    .map((s) => ({
      kind: s.kind,
      name: s.name,
      ...(s.kind === 'url' && s.url ? { url: { href: s.url.href } } : {}),
      ...(s.kind === 'text' && s.text ? { text: { content: s.text.content } } : {}),
      enabled: s.enabled,
    }))

  let rooms: z.infer<typeof CompanyBundleRoomSchema>[] | undefined
  if (includeRooms) {
    rooms = await Promise.all(
      rawRooms.map(async (r) => {
        const [turns, messages, extracts] = await Promise.all([
          args.data.listTurns(r.id),
          args.data.readMessages(r.id),
          listRoomExtracts(args.data, r.id),
        ])
        const normalizedRoom: Room = {
          ...r,
          workspace: undefined,
          currentTurnId: undefined,
          status: r.status === 'idle' || r.status === 'ended' ? r.status : turns.length > 0 ? 'ended' : 'idle',
        }
        const seenAtts = new Map<string, z.infer<typeof MessageAttachmentSchema>>()
        for (const msg of messages) {
          for (const att of msg.attachments ?? []) {
            if (!seenAtts.has(att.id)) seenAtts.set(att.id, att)
          }
        }
        const attachments: Array<z.infer<typeof CompanyBundleAttachmentSchema>> = []
        for (const att of seenAtts.values()) {
          const buf = await args.data.readAttachment(r.id, att)
          if (buf && buf.byteLength > 0) {
            attachments.push({ meta: att, dataBase64: buf.toString('base64') })
          }
        }
        return {
          room: normalizedRoom,
          turns,
          messages,
          extracts,
          attachments,
        }
      }),
    )
  }

  const allSecretNames = new Set<string>(args.secretNames ?? [])
  for (const ref of secretRefsOf(mcpServers)) allSecretNames.add(ref)
  for (const wf of workflows) {
    for (const sec of wf.steps.enqueue.secrets ?? []) {
      if (SECRET_NAME_RE.test(sec)) allSecretNames.add(sec)
    }
  }

  return CompanyBundleSchema.parse({
    format: 'roundtable-company-v1',
    exportedAt,
    company: {
      name: args.companyName,
      profile,
      settings,
    },
    personas: personaBundles,
    templates,
    workflows,
    mcpServers,
    knowledgeSources,
    secretNames: [...allSecretNames].sort(),
    ...(rooms !== undefined ? { rooms } : {}),
  })
}

export type ImportCompanyBundleArgs = {
  rawBundle: unknown
  targetName?: string
  existingCompanyNames?: string[]
  createRuntime: (name: string) => Promise<{
    company: Company
    data: DataDir
    workflows: WorkflowStore
    mcp: McpStore
    knowledge: KnowledgeService
  }>
}

export type ImportCompanyBundleResult = {
  company: Company
  imported: {
    personas: number
    templates: number
    workflows: number
    mcpServers: number
    knowledgeSources: number
    rooms: number
  }
  requiredSecrets: string[]
}

function pickUniqueName(baseName: string, existing: Set<string>): string {
  const trimmed = [...baseName.trim()].slice(0, 72).join('')
  if (!existing.has(trimmed)) return trimmed
  const firstCandidate = `${trimmed}（导入）`
  if (!existing.has(firstCandidate)) return firstCandidate
  let idx = 2
  while (existing.has(`${trimmed}（导入 ${idx}）`)) idx++
  return `${trimmed}（导入 ${idx}）`
}

export async function importCompanyBundle(args: ImportCompanyBundleArgs): Promise<ImportCompanyBundleResult> {
  const parsed = CompanyBundleSchema.safeParse(args.rawBundle)
  if (!parsed.success) {
    throw new CompanyBundleError('invalid_bundle', `迁移包格式不合法：${z.prettifyError(parsed.error).split('\n')[0]}`)
  }
  const bundle = parsed.data

  const existingSet = new Set((args.existingCompanyNames ?? []).map((n) => n.trim()))
  const finalName = args.targetName?.trim() ? args.targetName.trim() : pickUniqueName(bundle.company.name, existingSet)

  const runtime = await args.createRuntime(finalName)
  await runtime.data.writeProfile(bundle.company.profile)
  await runtime.data.writeSettings(bundle.company.settings)

  // 对齐岗位与记忆：移除新建公司默认预置但不在迁移包中的岗位，保证与源公司完全一致
  const incomingPersonaIds = new Set(bundle.personas.map((item) => item.persona.id))
  for (const existing of await runtime.data.listPersonas()) {
    if (!incomingPersonaIds.has(existing.id)) {
      await runtime.data.deletePersona(existing.id)
    }
  }
  for (const { persona, memory } of bundle.personas) {
    await runtime.data.savePersona(persona as Persona)
    await runtime.data.writePersonaMemory(persona.id, memory)
  }

  // 对齐团队模板
  const incomingTemplateIds = new Set(bundle.templates.map((t) => t.id))
  for (const existing of await runtime.data.listTemplates()) {
    if (!incomingTemplateIds.has(existing.id)) {
      await runtime.data.deleteTemplate(existing.id)
    }
  }
  for (const tpl of bundle.templates) {
    await runtime.data.saveTemplate(tpl as TeamTemplate)
  }

  // 恢复历史房间、轮次、发言与提取结论
  let importedExtracts = 0
  const roomEntries = bundle.rooms ?? []
  for (const entry of roomEntries) {
    await runtime.data.saveRoom(entry.room)
    for (const turn of entry.turns) {
      await runtime.data.saveTurn(turn)
    }
    for (const att of entry.attachments ?? []) {
      const buf = Buffer.from(att.dataBase64, 'base64')
      if (buf.byteLength > 0) {
        await runtime.data.saveAttachment(entry.room.id, {
          id: att.meta.id,
          name: att.meta.name,
          mime: att.meta.mime,
          data: buf,
        })
      }
    }
    if (entry.messages.length > 0) {
      await runtime.data.restoreMessages(entry.room.id, entry.messages)
    }
    for (const ex of entry.extracts as RoomExtract[]) {
      const dir = runtime.data.sessionDir(entry.room.id, ex.sessionId)
      await mkdir(dir, { recursive: true })
      await writeAtomic(join(dir, EXTRACT_FILE), JSON.stringify(ex, null, 2) + '\n')
      importedExtracts++
    }
  }

  for (const server of bundle.mcpServers) {
    await runtime.mcp.create(server)
  }

  for (const wf of bundle.workflows) {
    await runtime.workflows.create(wf)
  }

  for (const src of bundle.knowledgeSources) {
    await runtime.knowledge.createSource(src)
  }

  if (importedExtracts > 0) {
    await runtime.knowledge.reindex(MEETINGS_SOURCE_ID).catch((err: unknown) => {
      console.warn(`[roundtable] 导入公司包后重建过往会议索引失败：${(err as Error).message}`)
    })
  }

  const requiredSecrets = new Set<string>(bundle.secretNames)
  for (const ref of secretRefsOf(bundle.mcpServers)) requiredSecrets.add(ref)
  for (const wf of bundle.workflows) {
    for (const sec of wf.steps.enqueue.secrets ?? []) {
      if (SECRET_NAME_RE.test(sec)) requiredSecrets.add(sec)
    }
  }

  return {
    company: runtime.company,
    imported: {
      personas: bundle.personas.length,
      templates: bundle.templates.length,
      workflows: bundle.workflows.length,
      mcpServers: bundle.mcpServers.length,
      knowledgeSources: bundle.knowledgeSources.length,
      rooms: roomEntries.length,
    },
    requiredSecrets: [...requiredSecrets].sort(),
  }
}
