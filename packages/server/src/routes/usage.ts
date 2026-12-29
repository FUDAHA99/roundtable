// 公司 Token 与模型用量统计路由（v0.6 M4）。
import { zValidator } from '@hono/zod-validator'
import type { Hono } from 'hono'
import { z } from 'zod'
import { computeCompanyUsage, summarizeDailyBudget } from '@roundtable/core/store/usage-stats'
import { COMPANY_PREFIX as P, rt, type CompanyEnv } from '../company-context.js'
import { ApiError } from '../errors.js'

const onInvalid = (result: { success: boolean; error?: unknown }) => {
  if (!result.success) throw ApiError.badRequest(z.prettifyError(result.error as z.ZodError))
}

const UsageQuery = z.object({
  days: z.string().optional(),
})

export function registerUsageRoutes(app: Hono<CompanyEnv>): void {
  app.get(`${P}/usage`, zValidator('query', UsageQuery, onInvalid), async (c) => {
    const runtime = rt(c)
    const rawDays = c.req.valid('query').days?.trim()
    let days: number | undefined
    if (rawDays && rawDays !== 'all') {
      const parsed = Number(rawDays)
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 3650) {
        throw ApiError.badRequest('days 参数须为 1–3650 的整数或 all', 'invalid_days')
      }
      days = parsed
    }
    const [report, companySettings] = await Promise.all([
      computeCompanyUsage({
        data: runtime.data,
        tasks: runtime.tasks,
        days,
      }),
      runtime.data.readSettings(),
    ])
    return c.json({
      ...report,
      dailyBudget: summarizeDailyBudget(report.totals.todayTokens, companySettings.budget),
    })
  })
}
