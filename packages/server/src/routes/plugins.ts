// 插件接口（v0.2 设计 10.3）：全局的安装 / 启停 / 卸载 / 列表 / 预置目录；公司范围的"从预置导入岗位包"、"从预置添加知识来源"。
import { zValidator } from '@hono/zod-validator'
import type { Hono } from 'hono'
import { z } from 'zod'
import type { Persona, TeamTemplate } from '@roundtable/core/engine/types'
import { KnowledgeError } from '@roundtable/core/knowledge/types'
import { COMPANY_PREFIX as P, rt, type CompanyEnv } from '../company-context.js'
import { ApiError } from '../errors.js'
import { PluginError, type PluginManager } from '../plugins.js'

const onInvalid = (result: { success: boolean; error?: unknown }) => {
  if (!result.success) throw ApiError.badRequest(z.prettifyError(result.error as z.ZodError))
}
const IdParam = z.object({ id: z.string().min(1) })

function toApiError(e: unknown): ApiError {
  if (e instanceof PluginError) return new ApiError(e.code === 'plugin_not_found' ? 404 : 400, e.code, e.message)
  if (e instanceof KnowledgeError) return new ApiError(e.code === 'source_not_found' ? 404 : 400, e.code, e.message)
  if (e instanceof ApiError) return e
  return ApiError.conflict((e as Error).message, 'plugin_failed')
}

/** 全局路由（在认证之后、公司范围之前挂） */
export function registerPluginRoutes(app: Hono<CompanyEnv>, plugins: PluginManager): void {
  app.get('/api/plugins', (c) => c.json({ plugins: plugins.list() }))

  app.get('/api/plugins/bundled', (c) => c.json({ bundled: plugins.bundledList() }))

  app.get('/api/plugins/catalog', (c) => {
    const cat = plugins.catalog()
    return c.json({
      personaPacks: cat.personaPacks.map(({ source, pack }) => ({
        source,
        id: pack.id,
        name: pack.name,
        description: pack.description,
        personas: pack.personas.length,
        templates: pack.templates.length,
      })),
      workflowPresets: cat.workflowPresets.map(({ source, preset }) => ({
        source,
        name: preset.name,
        description: preset.description,
        trigger: preset.trigger.kind,
      })),
      knowledgePresets: cat.knowledgePresets.map(({ source, index, preset }) => ({ source, index, kind: preset.kind, name: preset.name })),
    })
  })

  app.post(
    '/api/plugins/install',
    zValidator('json', z.object({ dir: z.string().min(1, '请给出插件文件夹路径'), replace: z.boolean().optional() }), onInvalid),
    async (c) => {
      const { dir, replace } = c.req.valid('json')
      try {
        return c.json(await plugins.install(dir, { replace }), 201)
      } catch (e) {
        throw toApiError(e)
      }
    },
  )

  for (const [action, enabled] of [
    ['enable', true],
    ['disable', false],
  ] as const) {
    app.post(`/api/plugins/:id/${action}`, zValidator('param', IdParam, onInvalid), async (c) => {
      try {
        return c.json(await plugins.setEnabled(c.req.valid('param').id, enabled))
      } catch (e) {
        throw toApiError(e)
      }
    })
  }

  app.post('/api/plugins/:id/update', zValidator('param', IdParam, onInvalid), async (c) => {
    try {
      return c.json(await plugins.updateRemote(c.req.valid('param').id))
    } catch (e) {
      throw toApiError(e)
    }
  })

  app.delete('/api/plugins/:id', zValidator('param', IdParam, onInvalid), async (c) => {
    try {
      await plugins.remove(c.req.valid('param').id)
      return c.json({ ok: true })
    } catch (e) {
      throw toApiError(e)
    }
  })
}

/** 公司范围的导入路由（在 companyScope 之后挂） */
export function registerPluginImportRoutes(app: Hono<CompanyEnv>, plugins: PluginManager, deps: { now?: () => Date } = {}): void {
  const now = deps.now ?? (() => new Date())

  app.post(
    `${P}/personas/import`,
    zValidator('json', z.object({ source: z.string().min(1), packId: z.string().min(1) }), onInvalid),
    async (c) => {
      const { data } = rt(c)
      const { source, packId } = c.req.valid('json')
      const entry = plugins.catalog().personaPacks.find((x) => x.source === source && x.pack.id === packId)
      if (!entry) throw new ApiError(404, 'pack_not_found', '没有这个岗位包')
      const stamp = now().toISOString()
      // 插件包里的 id 加上插件前缀，免得和内置岗位（如 ops）撞名后被静默复用；模板里的引用一起改
      const mapId = (id: string) => (source === 'builtin' ? id : `${source}.${id}`)
      const existingPersonas = new Set((await data.listPersonas()).map((p) => p.id))
      const existingTemplates = new Set((await data.listTemplates()).map((t) => t.id))
      const skipped: string[] = []
      let personas = 0
      let templates = 0
      for (const p of entry.pack.personas) {
        const id = mapId(p.id)
        if (existingPersonas.has(id)) {
          skipped.push(`persona:${id}`)
          continue
        }
        const persona: Persona = { ...p, id, createdAt: stamp, updatedAt: stamp }
        await data.savePersona(persona)
        personas++
      }
      for (const t of entry.pack.templates) {
        const id = mapId(t.id)
        if (existingTemplates.has(id)) {
          skipped.push(`template:${id}`)
          continue
        }
        const template: TeamTemplate = {
          ...t,
          id,
          personaIds: t.personaIds.map(mapId),
          moderatorPersonaId: t.moderatorPersonaId ? mapId(t.moderatorPersonaId) : undefined,
          deciderPersonaId: t.deciderPersonaId ? mapId(t.deciderPersonaId) : undefined,
          builtin: source === 'builtin',
          createdAt: stamp,
          updatedAt: stamp,
        }
        await data.saveTemplate(template)
        templates++
      }
      return c.json({ imported: { personas, templates }, skipped })
    },
  )

  app.post(
    `${P}/knowledge/sources/from-preset`,
    zValidator('json', z.object({ source: z.string().min(1), index: z.number().int().min(0) }), onInvalid),
    async (c) => {
      const { source, index } = c.req.valid('json')
      const entry = plugins.catalog().knowledgePresets.find((x) => x.source === source && x.index === index)
      if (!entry) throw new ApiError(404, 'preset_not_found', '没有这个知识来源预置')
      const p = entry.preset
      try {
        const created = await rt(c).knowledge.createSource({
          kind: p.kind,
          name: p.name,
          ...(p.kind === 'folder' && p.folder
            ? { folder: { path: p.folder.path, include: p.folder.include, exclude: p.folder.exclude } }
            : {}),
          ...(p.kind === 'url' && p.url ? { url: { href: p.url.href } } : {}),
          ...(p.kind === 'text' && p.text ? { text: { content: p.text.content } } : {}),
        })
        return c.json(created, 201)
      } catch (e) {
        throw toApiError(e)
      }
    },
  )
}
