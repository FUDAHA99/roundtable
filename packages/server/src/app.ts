// Hono 应用：健康检查、认证、设置、模型发现、执行者检测、公司 CRUD、公司范围路由（岗位 / 模板 / 房间 / 讨论 / 任务 / 审阅）、前端静态文件。
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { serveStatic } from '@hono/node-server/serve-static'
import { zValidator } from '@hono/zod-validator'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import {
  clearSessionCookie,
  hashPassword,
  issueSessionCookie,
  remoteAddressOf,
  requireAuth,
  requireSameOrigin,
  resolveClientIp,
  sessionTokenOf,
  verifyPassword,
  type LocalTokenGate,
  type LoginThrottle,
  type SessionStore,
} from './auth.js'
import { CompanyError, type CompanyRuntimes } from './companies.js'
import { COMPANY_PREFIX, companyScope, type CompanyEnv } from './company-context.js'
import { ApiError, toErrorBody } from './errors.js'
import { createOpenAiEmbedder } from '@roundtable/core/knowledge/vectors'
import { createLlm, type LlmClient } from '@roundtable/core/llm'
import { discoverModels } from './llm-discover.js'
import { createLiveLlm } from './llm-live.js'
import { registerBridgeRoutes } from './routes/bridge.js'
import { registerCompanyExportRoute, registerCompanyImportRoute } from './routes/company-bundle.js'
import { registerDataRoutes } from './routes/data.js'
import { registerOverviewRoutes } from './routes/overview.js'
import { registerSearchExportRoutes } from './routes/search-export.js'
import { registerUsageRoutes } from './routes/usage.js'
import { registerWorkspaceFileRoutes } from './routes/workspace-files.js'
import { registerKnowledgeRoutes } from './routes/knowledge.js'
import { registerPluginImportRoutes, registerPluginRoutes } from './routes/plugins.js'
import { registerMemoryRoutes } from './routes/memory.js'
import { registerReviewRoutes } from './routes/review.js'
import { registerSecretsAndMcpRoutes } from './routes/secrets-mcp.js'
import { registerWorkflowRoutes } from './routes/workflows.js'
import { registerPublicWebhookRoutes } from './routes/webhooks.js'
import { registerTaskRoutes } from './routes/tasks.js'
import type { PluginManager } from './plugins.js'
import type { SecretStore } from './secrets.js'
import { registerSessionRoutes } from './sessions.js'
import { SettingsPutSchema, SettingsStore, type Settings } from './settings.js'
import { runSystemCheck } from './system-check.js'
import { UpdateChecker } from './update-check.js'
import type { Broadcaster } from './ws.js'

export type AppMode = 'desktop' | 'server'

export type AppContext = {
  mode: AppMode
  version: string
  settings: SettingsStore
  secrets: SecretStore
  sessions: SessionStore
  localToken: LocalTokenGate
  throttle: LoginThrottle
  broadcaster: Broadcaster
  /** 前端构建产物目录；没有时首页显示提示 */
  webDist?: string
  cookieSecure?: boolean
  /** 由执行器模块注入（T4）；未注入时返回空数组 */
  detectExecutors?: (opts: { probeLogin: boolean }) => Promise<unknown[]>
  /** 开发模式：群聊桥挂出「测试平台」和 fake-inbound 接口（ROUNDTABLE_DEV_FAKE_BRIDGE=1） */
  devFakeBridge?: boolean
  /** 讨论模型是否已配置；给了才在开始 / 继续讨论前检查 */
  llmReady?: () => Promise<boolean>
  /** 可选注入的 LLM 客户端（用于 AI 生成岗位等结构化调用；未传时按 settings + secrets 动态构造） */
  llm?: Pick<LlmClient, 'chatJson'>
  fetchImpl?: typeof fetch
  /** 多公司运行时；给了才挂公司 CRUD 与公司范围路由 */
  companies?: CompanyRuntimes
  /** 插件管理；给了才挂 /api/plugins 与公司范围的导入路由 */
  plugins?: PluginManager
  /** 在线检查更新；不传时按当前版本与默认数据源构造 */
  updateChecker?: UpdateChecker
  /** 环境自检的 git 版本探测（测试注入） */
  gitVersion?: () => Promise<string>
  /** 是否信任跨机/跨容器反向代理注入的 X-Forwarded-For（默认读取 TRUST_PROXY=1；本机 127.0.0.1 回环反代始终自动信任） */
  trustProxy?: boolean
}

type Env = CompanyEnv

const LLM_API_KEY = 'llm.apiKey'

/** zValidator 的钩子：校验失败抛 ApiError，走统一错误格式 */
const onInvalid = (result: { success: boolean; error?: unknown }) => {
  if (!result.success) throw ApiError.badRequest(z.prettifyError(result.error as z.ZodError))
}

const PasswordSchema = z.object({ password: z.string().min(6, '密码至少 6 位').max(200) })
const ChangePasswordSchema = z.object({
  currentPassword: z.string().max(200).optional(),
  newPassword: z.string().min(6, '新密码至少 6 位').max(200),
})
const RemovePasswordSchema = z.object({ currentPassword: z.string().min(1, '请输入当前密码').max(200) })
const CompanyNameSchema = z.object({ name: z.string().trim().min(1, '公司名称不能为空').max(80, '公司名称最长 80 字') })

const DEFAULT_API_BODY_LIMIT = 1 * 1024 * 1024 // 1 MB
const LARGE_UPLOAD_BODY_LIMIT = 30 * 1024 * 1024 // 30 MB（最多 4 张 5MB 图片 base64 或带附件公司迁移包）
const LARGE_UPLOAD_PATH_RE = /^\/api\/(?:companies\/import|companies\/[^/]+\/rooms\/[^/]+\/attachments)$/

export function createApp(ctx: AppContext): Hono<Env> {
  const app = new Hono<Env>()
  const trustProxy = ctx.trustProxy ?? process.env.TRUST_PROXY === '1'
  const ipOf = (c: { req: { raw: Request }; env?: unknown }) =>
    resolveClientIp({ headers: c.req.raw.headers, remoteAddress: remoteAddressOf(c), trustProxy })

  app.onError((err, c) => {
    const { status, body } = toErrorBody(err)
    if (status === 500) console.error('[server]', err)
    return c.json(body, status as 500)
  })

  // 全局跨站写请求防护（跳过公开 Webhook 入口）
  app.use('/api/*', requireSameOrigin())

  // 全局请求体大小保护（跳过自带流式限长的 /api/webhooks/*），阻断超大 JSON 包导致进程 OOM
  app.use('/api/*', async (c, next) => {
    if (c.req.path.startsWith('/api/webhooks/')) return next()
    const isLarge = LARGE_UPLOAD_PATH_RE.test(c.req.path)
    const maxSize = isLarge ? LARGE_UPLOAD_BODY_LIMIT : DEFAULT_API_BODY_LIMIT
    const label = isLarge ? '30 MB' : '1 MB'
    return bodyLimit({
      maxSize,
      onError: (ctx) => {
        ctx.header('Connection', 'close')
        return ctx.json({ code: 'payload_too_large', message: `请求体超过上限（${label}），已拒绝处理` }, 413)
      },
    })(c, next)
  })

  // ---------- 公开接口 ----------
  app.get('/api/health', (c) => c.json({ status: 'ok', mode: ctx.mode, version: ctx.version }))

  app.get('/api/auth/status', async (c) => {
    const s = await ctx.settings.load()
    return c.json({
      mode: ctx.mode,
      passwordSet: !!s.auth.passwordHash,
      authenticated: !!ctx.sessions.get(sessionTokenOf(c)),
    })
  })

  app.post('/api/auth/setup', zValidator('json', PasswordSchema, onInvalid), async (c) => {
    const s = await ctx.settings.load()
    if (s.auth.passwordHash) throw ApiError.conflict('密码已经设置过，请直接登录', 'already_setup')
    const { password } = c.req.valid('json')
    const passwordHash = await hashPassword(password)
    await ctx.settings.update((cur) => ({ ...cur, auth: { ...cur.auth, passwordHash } }))
    issueSessionCookie(c, ctx.sessions.create(), { cookieSecure: ctx.cookieSecure })
    return c.json({ ok: true })
  })

  app.post('/api/auth/login', zValidator('json', PasswordSchema, onInvalid), async (c) => {
    const ipKey = ipOf(c)
    ctx.throttle.check(ipKey)
    const s = await ctx.settings.load()
    if (!s.auth.passwordHash) throw ApiError.setupRequired()
    const { password } = c.req.valid('json')
    if (!(await verifyPassword(password, s.auth.passwordHash))) {
      ctx.throttle.fail(ipKey)
      throw ApiError.forbidden('密码不对', 'invalid_credentials')
    }
    ctx.throttle.succeed(ipKey)
    issueSessionCookie(c, ctx.sessions.create(), { cookieSecure: ctx.cookieSecure })
    return c.json({ ok: true })
  })

  app.post('/api/auth/logout', (c) => {
    ctx.sessions.revoke(sessionTokenOf(c))
    clearSessionCookie(c)
    return c.json({ ok: true })
  })

  // 桌面模式：窗口带一次性令牌换会话
  app.get('/api/auth/local', (c) => {
    if (ctx.mode !== 'desktop') throw ApiError.notFound()
    if (!ctx.localToken.consume(c.req.query('token'))) throw ApiError.forbidden('本地令牌无效或已使用', 'invalid_local_token')
    issueSessionCookie(c, ctx.sessions.create(), { cookieSecure: ctx.cookieSecure })
    return c.redirect('/', 302)
  })

  // 公开 Webhook 接收接口（凭各工作流高熵令牌鉴权，无需浏览器登录 Cookie）
  registerPublicWebhookRoutes(app, { companies: ctx.companies, llmReady: ctx.llmReady })

  // ---------- 受保护接口：先看初始化，再看登录 ----------
  app.use('/api/*', async (c, next) => {
    if (ctx.mode === 'server') {
      const s = await ctx.settings.load()
      if (!s.auth.passwordHash) throw ApiError.setupRequired()
    }
    await next()
  })
  app.use('/api/*', requireAuth(ctx.sessions))

  app.get('/api/auth/me', (c) => {
    const s = c.get('session')
    return c.json({ authenticated: true, createdAt: new Date(s.createdAt).toISOString() })
  })

  /** 核对当前密码（计入按 IP 的登录限流，防止拿到会话后爆破原密码） */
  async function assertCurrentPassword(
    c: { req: { raw: Request }; env?: unknown },
    hash: string,
    candidate: string | undefined,
  ): Promise<void> {
    const ipKey = ipOf(c)
    ctx.throttle.check(ipKey)
    if (!candidate || !(await verifyPassword(candidate, hash))) {
      ctx.throttle.fail(ipKey)
      throw ApiError.forbidden('当前密码不对', 'invalid_credentials')
    }
    ctx.throttle.succeed(ipKey)
  }

  // 修改（或桌面版首次设置）访问密码：保留当前会话，其它会话全部失效
  app.post('/api/auth/password', zValidator('json', ChangePasswordSchema, onInvalid), async (c) => {
    const { currentPassword, newPassword } = c.req.valid('json')
    const s = await ctx.settings.load()
    if (s.auth.passwordHash) await assertCurrentPassword(c, s.auth.passwordHash, currentPassword)
    const passwordHash = await hashPassword(newPassword)
    await ctx.settings.update((cur) => ({ ...cur, auth: { ...cur.auth, passwordHash } }))
    const revoked = ctx.sessions.revokeAllExcept(sessionTokenOf(c))
    return c.json({ ok: true, revokedSessions: revoked })
  })

  // 移除访问密码：只有桌面版允许（服务器版必须有密码）
  app.delete('/api/auth/password', zValidator('json', RemovePasswordSchema, onInvalid), async (c) => {
    if (ctx.mode !== 'desktop') throw ApiError.badRequest('服务器版必须设置访问密码，只能修改不能移除', 'password_required')
    const s = await ctx.settings.load()
    if (!s.auth.passwordHash) return c.json({ ok: true })
    await assertCurrentPassword(c, s.auth.passwordHash, c.req.valid('json').currentPassword)
    await ctx.settings.update((cur) => ({ ...cur, auth: { ...cur.auth, passwordHash: undefined } }))
    return c.json({ ok: true })
  })

  app.get('/api/system/check', async (c) => c.json(await runSystemCheck(ctx.settings.dataDir, { gitVersion: ctx.gitVersion })))

  const updateChecker = ctx.updateChecker ?? new UpdateChecker({ current: ctx.version, fetchImpl: ctx.fetchImpl })
  app.get('/api/system/update', async (c) => c.json(await updateChecker.check(c.req.query('force') === '1')))

  app.get('/api/settings', async (c) => c.json(await settingsView(ctx)))

  app.put('/api/settings', zValidator('json', SettingsPutSchema, onInvalid), async (c) => {
    const patch = c.req.valid('json')
    const { apiKey, ...llmPatch } = patch.llm ?? {}
    if (apiKey !== undefined) await ctx.secrets.set(LLM_API_KEY, apiKey === '' ? undefined : apiKey)
    await ctx.settings.update((cur) => mergeSettings(cur, { ...patch, llm: llmPatch }))
    return c.json(await settingsView(ctx))
  })

  app.post(
    '/api/llm/discover-models',
    zValidator('json', z.object({ baseUrl: z.string().optional(), apiKey: z.string().optional() }), onInvalid),
    async (c) => {
      const body = c.req.valid('json')
      const s = await ctx.settings.load()
      const baseUrl = (body.baseUrl !== undefined ? body.baseUrl : s.llm.baseUrl).trim()
      if (!baseUrl) throw ApiError.badRequest('请先选择一家模型或填写端点地址', 'llm_base_url_required')
      let parsedUrl: URL
      try {
        parsedUrl = new URL(baseUrl)
      } catch {
        throw ApiError.badRequest('端点地址格式不正确，请填写以 http:// 或 https:// 开头的完整地址', 'llm_invalid_url')
      }
      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        throw ApiError.badRequest('端点地址只支持 http:// 或 https:// 协议', 'llm_invalid_url')
      }
      const apiKey = body.apiKey ?? (await ctx.secrets.get(LLM_API_KEY))
      const models = await discoverModels(baseUrl, apiKey, ctx.fetchImpl)
      return c.json({ baseUrl, models })
    },
  )

  app.post(
    '/api/llm/test',
    zValidator(
      'json',
      z.object({ baseUrl: z.string().optional(), apiKey: z.string().optional(), model: z.string().optional() }),
      onInvalid,
    ),
    async (c) => {
      const body = c.req.valid('json')
      const s = await ctx.settings.load()
      const baseUrl = (body.baseUrl !== undefined ? body.baseUrl : s.llm.baseUrl).trim()
      const model = (body.model !== undefined ? body.model : s.llm.defaultModel).trim()
      if (!baseUrl) throw ApiError.badRequest('请先填写端点地址', 'llm_base_url_required')
      if (!model) throw ApiError.badRequest('请先发现或选择默认模型', 'llm_model_required')
      let parsedUrl: URL
      try {
        parsedUrl = new URL(baseUrl)
      } catch {
        throw ApiError.badRequest('端点地址格式不正确，请填写以 http:// 或 https:// 开头的完整地址', 'llm_invalid_url')
      }
      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        throw ApiError.badRequest('端点地址只支持 http:// 或 https:// 协议', 'llm_invalid_url')
      }
      const apiKey = body.apiKey !== undefined ? body.apiKey || undefined : await ctx.secrets.get(LLM_API_KEY)
      const t0 = Date.now()
      try {
        const probe = createLlm({ baseUrl, model, apiKey }, { fetchImpl: ctx.fetchImpl })
        const reply = await probe.chatText('你是一个连通性探针。请仅回复 OK 两个字母。', 'ping')
        return c.json({
          ok: true,
          model,
          latencyMs: Math.max(1, Date.now() - t0),
          reply: reply.trim().slice(0, 60) || 'OK',
        })
      } catch (e) {
        throw ApiError.badRequest(`模型对话测试未通过：${(e as Error).message || '无法连接端点'}`, 'llm_test_failed')
      }
    },
  )

  app.post(
    '/api/llm/test-embeddings',
    zValidator(
      'json',
      z.object({ baseUrl: z.string().optional(), apiKey: z.string().optional(), model: z.string().optional() }),
      onInvalid,
    ),
    async (c) => {
      const body = c.req.valid('json')
      const s = await ctx.settings.load()
      const baseUrl = body.baseUrl?.trim() || s.knowledge.embeddings.baseUrl.trim() || s.llm.baseUrl.trim()
      const model = (body.model !== undefined ? body.model : s.knowledge.embeddings.model).trim()
      if (!baseUrl) throw ApiError.badRequest('请先填写向量端点地址（或先配置上方的默认模型端点）', 'embedding_base_url_required')
      if (!model) throw ApiError.badRequest('请先填写向量模型名称（如 text-embedding-3-small 或 bge-m3）', 'embedding_model_required')
      let parsedUrl: URL
      try {
        parsedUrl = new URL(baseUrl)
      } catch {
        throw ApiError.badRequest('向量端点地址格式不正确，请填写以 http:// 或 https:// 开头的完整地址', 'embedding_invalid_url')
      }
      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        throw ApiError.badRequest('向量端点地址只支持 http:// 或 https:// 协议', 'embedding_invalid_url')
      }
      const apiKey = body.apiKey !== undefined ? body.apiKey || undefined : await ctx.secrets.get(LLM_API_KEY)
      const t0 = Date.now()
      try {
        const embedder = createOpenAiEmbedder({ baseUrl, model, apiKey, fetchImpl: ctx.fetchImpl })
        const vectors = await embedder.embed(['Roundtable 知识库混合向量连通性探测'])
        const dims = vectors[0]?.length ?? 0
        if (dims <= 0) throw new Error('端点未返回有效向量维度')
        return c.json({
          ok: true,
          model,
          dimensions: dims,
          latencyMs: Math.max(1, Date.now() - t0),
        })
      } catch (e) {
        throw ApiError.badRequest(`向量端点测试未通过：${(e as Error).message || '无法连接端点'}`, 'embedding_test_failed')
      }
    },
  )

  app.get('/api/executors', async (c) => {
    const probeLogin = c.req.query('probeLogin') === '1'
    const executors = ctx.detectExecutors ? await ctx.detectExecutors({ probeLogin }) : []
    return c.json({ executors })
  })

  const llm = ctx.llm ?? createLiveLlm(ctx.settings, ctx.secrets, ctx.fetchImpl)
  if (ctx.plugins) registerPluginRoutes(app, ctx.plugins)
  if (ctx.companies)
    registerCompanyRoutes(app, ctx.companies, ctx.settings, ctx.plugins, ctx.llmReady, llm, ctx.devFakeBridge, ctx.fetchImpl)

  app.all('/api/*', () => {
    throw ApiError.notFound('没有这个接口')
  })

  // ---------- 前端 ----------
  if (ctx.webDist && existsSync(join(ctx.webDist, 'index.html'))) {
    const root = ctx.webDist
    app.use('/*', serveStatic({ root }))
    // 单页应用：其余路径回 index.html
    app.get('/*', async (c) => c.html(await readFile(join(root, 'index.html'), 'utf8')))
  } else {
    app.get('/', (c) =>
      c.html(
        `<!doctype html><meta charset="utf-8"><title>Roundtable</title><body style="font-family:system-ui;padding:2rem"><h1>Roundtable 后端在运行</h1><p>前端尚未构建。开发时请运行 <code>npm -w @roundtable/web run dev</code>，或构建后把产物目录通过 <code>--web-dist</code> 传给服务。</p><p>接口：<a href="/api/health">/api/health</a></p></body>`,
      ),
    )
  }

  return app
}

function toCompanyApiError(e: unknown): ApiError {
  if (e instanceof CompanyError) {
    const status = e.code === 'company_not_found' ? 404 : e.code === 'last_company' ? 409 : 400
    return new ApiError(status, e.code, e.message)
  }
  if (e instanceof ApiError) return e
  return ApiError.conflict((e as Error).message, 'company_failed')
}

/** 公司 CRUD + 公司范围路由（v0.2 设计 4.3） */
function registerCompanyRoutes(
  app: Hono<Env>,
  companies: CompanyRuntimes,
  settings: SettingsStore,
  plugins?: PluginManager,
  llmReady?: AppContext['llmReady'],
  llm?: Pick<LlmClient, 'chatJson'>,
  devFakeBridge?: boolean,
  fetchImpl?: typeof fetch,
): void {
  app.get('/api/companies', (c) => c.json({ companies: companies.list() }))

  app.post('/api/companies', zValidator('json', CompanyNameSchema, onInvalid), async (c) => {
    try {
      const rt = await companies.create(c.req.valid('json').name)
      return c.json(rt.company, 201)
    } catch (e) {
      throw toCompanyApiError(e)
    }
  })

  registerCompanyImportRoute(app, companies)

  app.get('/api/companies/:cid', (c) => {
    const rt = companies.get(c.req.param('cid'))
    if (!rt) throw new ApiError(404, 'company_not_found', '没有这家公司')
    return c.json(rt.company)
  })

  app.put('/api/companies/:cid', zValidator('json', CompanyNameSchema, onInvalid), async (c) => {
    try {
      return c.json(await companies.rename(c.req.param('cid'), c.req.valid('json').name))
    } catch (e) {
      throw toCompanyApiError(e)
    }
  })

  app.delete('/api/companies/:cid', zValidator('json', z.object({ confirmName: z.string() }), onInvalid), async (c) => {
    try {
      await companies.remove(c.req.param('cid'), c.req.valid('json').confirmName)
      return c.body(null, 204)
    } catch (e) {
      throw toCompanyApiError(e)
    }
  })

  app.use(`${COMPANY_PREFIX}/*`, companyScope(companies))
  registerDataRoutes(app, { llmReady, llm })
  registerOverviewRoutes(app)
  registerUsageRoutes(app)
  registerSearchExportRoutes(app)
  registerWorkspaceFileRoutes(app, { llmReady })
  registerCompanyExportRoute(app)
  registerSessionRoutes(app)
  registerTaskRoutes(app, settings)
  registerReviewRoutes(app, { llmReady, llm, fetchImpl })
  registerKnowledgeRoutes(app)
  registerMemoryRoutes(app)
  registerSecretsAndMcpRoutes(app, { fetchImpl })
  if (plugins) registerPluginImportRoutes(app, plugins)
  registerWorkflowRoutes(app, plugins)
  registerBridgeRoutes(app, { devFake: devFakeBridge })
}

function mergeSettings(cur: Settings, patch: Record<string, unknown>): Settings {
  const next: Record<string, unknown> = { ...cur }
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined || k === 'auth') continue
    if (k === 'knowledge' && v && typeof v === 'object') {
      const embPatch = (v as { embeddings?: Record<string, unknown> }).embeddings
      next.knowledge = {
        ...cur.knowledge,
        ...(embPatch ? { embeddings: { ...cur.knowledge.embeddings, ...embPatch } } : {}),
      }
      continue
    }
    const curV = (cur as Record<string, unknown>)[k]
    next[k] =
      curV && typeof curV === 'object' && v && typeof v === 'object' && !Array.isArray(v) ? { ...(curV as object), ...(v as object) } : v
  }
  return next as Settings
}

async function settingsView(ctx: AppContext) {
  const s = await ctx.settings.load()
  const view = SettingsStore.publicView(s)
  return {
    ...view,
    llm: { ...view.llm, apiKeySet: (await ctx.secrets.get(LLM_API_KEY)) !== undefined },
    secretsEncrypted: ctx.secrets.encrypted,
  }
}
