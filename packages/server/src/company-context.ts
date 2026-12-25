// 公司范围路由的上下文：/api/companies/:cid/* 先经这里的中间件，把该公司的运行时放进 c.var.rt，
// 后面的路由用 rt(c) 取 data / engine / tasks / queue / emit，不再各自闭包一份依赖。
import type { Context, MiddlewareHandler } from 'hono'
import type { Session } from './auth.js'
import type { CompanyRuntime, CompanyRuntimes } from './companies.js'
import { ApiError } from './errors.js'

export type CompanyEnv = { Variables: { session: Session; rt: CompanyRuntime } }

/** 公司范围接口的统一前缀 */
export const COMPANY_PREFIX = '/api/companies/:cid'

export function companyScope(runtimes: CompanyRuntimes): MiddlewareHandler<CompanyEnv> {
  return async (c, next) => {
    const cid = c.req.param('cid')
    const runtime = cid ? runtimes.get(cid) : undefined
    if (!runtime) throw new ApiError(404, 'company_not_found', '没有这家公司')
    c.set('rt', runtime)
    await next()
  }
}

export function rt(c: Context<CompanyEnv>): CompanyRuntime {
  return c.get('rt')
}
