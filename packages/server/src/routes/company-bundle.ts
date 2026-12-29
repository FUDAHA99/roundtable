// 公司空间迁移包的导出与导入路由（v0.5 M4）。
import { zValidator } from '@hono/zod-validator'
import type { Hono } from 'hono'
import { z } from 'zod'
import { CompanyBundleError, companyBundleFilename, exportCompanyBundle, importCompanyBundle } from '@roundtable/core/store/company-bundle'
import type { CompanyRuntimes } from '../companies.js'
import { COMPANY_PREFIX as P, rt, type CompanyEnv } from '../company-context.js'
import { ApiError } from '../errors.js'

const MAX_BUNDLE_CHARS = 32 * 1024 * 1024

const onInvalid = (result: { success: boolean; error?: unknown }) => {
  if (!result.success) throw ApiError.badRequest(z.prettifyError(result.error as z.ZodError))
}

const ExportQuery = z.object({
  includeRooms: z.string().optional(),
})

const ImportBody = z.object({
  bundle: z.unknown(),
  name: z.string().trim().min(1).max(80).optional(),
})

export function registerCompanyImportRoute(app: Hono<CompanyEnv>, companies: CompanyRuntimes): void {
  app.post(
    '/api/companies/import',
    async (c, next) => {
      const contentLength = Number(c.req.header('content-length') ?? '0')
      if (contentLength > MAX_BUNDLE_CHARS) {
        throw ApiError.badRequest('迁移包文件不能超过 32MB', 'bundle_too_large')
      }
      await next()
    },
    zValidator('json', ImportBody, onInvalid),
    async (c) => {
      const { bundle, name } = c.req.valid('json')
      try {
        const result = await importCompanyBundle({
          rawBundle: bundle,
          targetName: name,
          existingCompanyNames: companies.list().map((item) => item.name),
          createRuntime: (finalName) => companies.create(finalName),
        })
        return c.json(result, 201)
      } catch (err) {
        if (err instanceof CompanyBundleError) {
          throw ApiError.badRequest(err.message, err.code)
        }
        throw err
      }
    },
  )
}

export function registerCompanyExportRoute(app: Hono<CompanyEnv>): void {
  app.get(`${P}/export`, zValidator('query', ExportQuery, onInvalid), async (c) => {
    const runtime = rt(c)
    const { includeRooms: rawInclude } = c.req.valid('query')
    const includeRooms = rawInclude !== '0' && rawInclude !== 'false'
    const secretMetas = await runtime.secrets.list()

    const bundle = await exportCompanyBundle({
      companyName: runtime.company.name,
      data: runtime.data,
      workflows: runtime.workflows,
      mcp: runtime.mcp,
      knowledge: runtime.knowledge,
      secretNames: secretMetas.map((s) => s.name),
      includeRooms,
    })

    return c.json({
      filename: companyBundleFilename(runtime.company.name),
      bundle,
    })
  })
}
