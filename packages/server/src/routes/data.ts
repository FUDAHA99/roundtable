// 公司档案、岗位、团队模板、房间、消息、讨论控制的接口（设计文档第 8 节）。
// v0.2 起全部挂在 /api/companies/:cid 下，数据目录与引擎从 rt(c) 取（见 company-context.ts）；参数全部 zod 校验，错误走 ApiError。
import { randomUUID } from 'node:crypto'
import { mkdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { zValidator } from '@hono/zod-validator'
import type { Hono } from 'hono'
import { z } from 'zod'
import {
  ALLOWED_IMAGE_MIMES,
  AuthoritySchema,
  BudgetSchema,
  DepartmentSchema,
  ExecutorChoiceSchema,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS_PER_MESSAGE,
  MessageAttachmentSchema,
  PersonaSchema,
  RoomModeSchema,
  RoomSchema,
  TeamTemplateSchema,
  type Persona,
  type Room,
  type TeamTemplate,
} from '@roundtable/core/engine/types'
import type { LlmClient } from '@roundtable/core/llm'
import { GitError, initEmptyWorkspace, WorkspaceInitError } from '@roundtable/core/review/git'
import { detectWorkspaceVerifyCommands } from '@roundtable/core/review/verify'
import { EXTRACT_FILE, writeAtomic } from '@roundtable/core/store'
import type { DataDir } from '@roundtable/core/store/data-dir'
import { evaluateDailyBudget } from '@roundtable/core/store/usage-stats'
import { COMPANY_PREFIX as P, rt, type CompanyEnv } from '../company-context.js'
import { ApiError } from '../errors.js'

export type DataRouteDeps = {
  now?: () => Date
  newId?: () => string
  /** 讨论模型是否已配置（端点地址 + 默认模型）；不给就不检查（测试用假 LLM） */
  llmReady?: () => Promise<boolean>
  /** AI 一句话生成岗位草稿使用的 LLM 客户端 */
  llm?: Pick<LlmClient, 'chatJson'>
}

const LLM_NOT_CONFIGURED = '还没有配置讨论模型：先在设置的「模型端点」里填好端点地址、选择默认模型并保存'

const onInvalid = (result: { success: boolean; error?: unknown }) => {
  if (!result.success) throw ApiError.badRequest(z.prettifyError(result.error as z.ZodError))
}

const IdParam = z.object({ id: z.string().min(1) })

const PersonaInput = PersonaSchema.omit({ id: true, createdAt: true, updatedAt: true })
const PersonaPatch = PersonaInput.partial().extend({
  defaultExecutor: ExecutorChoiceSchema.nullable().optional(),
  systemPrompt: z.string().nullable().optional(),
  model: z.string().nullable().optional(),
  temperature: z.number().min(0).max(2).nullable().optional(),
})
const GeneratePersonaBody = z.object({
  prompt: z.string().trim().min(2, '请用一句话描述你想创建的角色').max(1000, '角色描述最长 1000 字'),
})
const GeneratedPersonaDraftSchema = z.object({
  name: z.string().trim().min(1),
  title: z.string().trim().min(1),
  department: DepartmentSchema.catch('product'),
  responsibilities: z.array(z.string().trim().min(1)).min(1).max(8),
  concerns: z.array(z.string().trim().min(1)).min(1).max(8),
  style: z.string().trim().min(1),
  authority: AuthoritySchema.catch('advise'),
})
const TemplateInput = TeamTemplateSchema.omit({ id: true, createdAt: true, updatedAt: true, builtin: true })
const TemplatePatch = TemplateInput.partial().extend({
  moderatorPersonaId: z.string().min(1).nullable().optional(),
  deciderPersonaId: z.string().min(1).nullable().optional(),
})

const RoomCreate = z.object({
  title: z.string().min(1, '房间标题不能为空'),
  topic: z.string().default(''),
  /** 从模板拉起阵容；其余字段可覆盖模板 */
  templateId: z.string().min(1).optional(),
  personaIds: z.array(z.string().min(1)).optional(),
  moderatorPersonaId: z.string().min(1).nullable().optional(),
  deciderPersonaId: z.string().min(1).nullable().optional(),
  mode: RoomModeSchema.optional(),
  budget: BudgetSchema.partial().optional(),
})
const RoomPatch = z.object({
  title: z.string().min(1).optional(),
  topic: z.string().optional(),
  personaIds: z.array(z.string().min(1)).optional(),
  moderatorPersonaId: z.string().min(1).nullable().optional(),
  deciderPersonaId: z.string().min(1).nullable().optional(),
  mode: RoomModeSchema.optional(),
  budget: BudgetSchema.partial().optional(),
})

const RoomForkBody = z.object({
  title: z.string().trim().max(120).optional(),
  topic: z.string().max(20_000).optional(),
  upToTurnId: z.string().min(1).optional(),
  upToSeq: z.number().int().min(0).optional(),
  branchNote: z.string().max(20_000).optional(),
  autoStart: z.boolean().optional(),
})

const MessagesQuery = z.object({
  afterSeq: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(2000).optional(),
})

async function pathIsGit(dir: string): Promise<boolean> {
  try {
    await stat(join(dir, '.git'))
    return true
  } catch {
    return false
  }
}

export function registerDataRoutes(app: Hono<CompanyEnv>, deps: DataRouteDeps = {}): void {
  const now = deps.now ?? (() => new Date())
  const newId = deps.newId ?? (() => randomUUID())
  const stamp = () => now().toISOString()
  // 没配模型时开始 / 继续必然每步都失败，直接拒绝并给出能照做的提示
  const llmReady = async () => (deps.llmReady ? deps.llmReady() : true)
  const assertLlmReady = async () => {
    if (!(await llmReady())) throw ApiError.conflict(LLM_NOT_CONFIGURED, 'llm_not_configured')
  }

  // ---------- 公司档案 ----------
  app.get(`${P}/profile`, async (c) => c.json({ text: await rt(c).data.readProfile() }))
  app.put(`${P}/profile`, zValidator('json', z.object({ text: z.string().max(200_000) }), onInvalid), async (c) => {
    await rt(c).data.writeProfile(c.req.valid('json').text)
    return c.json({ text: await rt(c).data.readProfile() })
  })

  // ---------- 岗位 ----------
  app.get(`${P}/personas`, async (c) => c.json({ personas: await rt(c).data.listPersonas() }))
  app.post(`${P}/personas/generate`, zValidator('json', GeneratePersonaBody, onInvalid), async (c) => {
    await assertLlmReady()
    if (!deps.llm) throw ApiError.conflict(LLM_NOT_CONFIGURED, 'llm_not_configured')
    const { prompt } = c.req.valid('json')
    const profile = (
      await rt(c)
        .data.readProfile()
        .catch(() => '')
    )
      .trim()
      .slice(0, 1500)
    const system = [
      '你是 Roundtable（一人公司多 AI 岗位圆桌系统）的组织架构顾问。',
      '请根据用户的一句话角色需求，设计一位性格鲜明、视角专业、开会能提出犀利真知灼见的公司岗位角色。',
      '只输出一个 JSON 对象，包含以下字段：',
      '- name: 亲切自然的中文称呼（2~4 个字，例如 "沈律"、"老赵"、"苏顾问"、"林策"）',
      '- title: 具体专业职位名称（例如 "跨境税务顾问"、"独立游戏数值策划"）',
      '- department: 所属部门枚举，必须从 ["management","product","engineering","design","quality","growth","operations","finance_legal","external"] 中选最贴切的一个',
      '- responsibilities: 字符串数组（3~4 条该岗位的核心职责，简练具体）',
      '- concerns: 字符串数组（3~4 条该岗位在圆桌开会时死盯的关键指标、风险或质询角度）',
      '- style: 一句话描述其开会发言风格（鲜明不套话，例如 "数据驱动、直指 ROI 与边界风险，反对盲目铺功能"）',
      '- authority: 决策权枚举，从 ["decide","advise","execute"] 中选一个（通常顾问/专家选 "advise"，执行研发选 "execute"，总负责人选 "decide"）',
    ].join('\n')
    const user = [profile ? `【本公司背景档案】\n${profile}\n` : '', `【要创建的角色需求】\n${prompt}`].filter(Boolean).join('\n')
    try {
      const draft = await deps.llm.chatJson(GeneratedPersonaDraftSchema, system, user)
      return c.json({ draft })
    } catch (e) {
      throw ApiError.badRequest(`AI 生成岗位失败：${(e as Error).message || '模型返回异常'}`)
    }
  })
  app.post(`${P}/personas`, zValidator('json', PersonaInput, onInvalid), async (c) => {
    const persona: Persona = { ...c.req.valid('json'), id: newId(), createdAt: stamp(), updatedAt: stamp() }
    return c.json(await rt(c).data.savePersona(persona), 201)
  })
  app.get(`${P}/personas/:id`, zValidator('param', IdParam, onInvalid), async (c) => {
    const p = await rt(c).data.getPersona(c.req.valid('param').id)
    if (!p) throw ApiError.notFound('没有这个岗位')
    return c.json(p)
  })
  app.put(`${P}/personas/:id`, zValidator('param', IdParam, onInvalid), zValidator('json', PersonaPatch, onInvalid), async (c) => {
    const cur = await rt(c).data.getPersona(c.req.valid('param').id)
    if (!cur) throw ApiError.notFound('没有这个岗位')
    const patch = c.req.valid('json')
    const next: Persona = {
      ...cur,
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.department !== undefined ? { department: patch.department } : {}),
      ...(patch.responsibilities !== undefined ? { responsibilities: patch.responsibilities } : {}),
      ...(patch.concerns !== undefined ? { concerns: patch.concerns } : {}),
      ...(patch.style !== undefined ? { style: patch.style } : {}),
      ...(patch.authority !== undefined ? { authority: patch.authority } : {}),
      id: cur.id,
      createdAt: cur.createdAt,
      updatedAt: stamp(),
    }
    if (patch.defaultExecutor !== undefined) next.defaultExecutor = patch.defaultExecutor ?? undefined
    if (patch.systemPrompt !== undefined) next.systemPrompt = patch.systemPrompt ?? undefined
    if (patch.model !== undefined) next.model = patch.model ?? undefined
    if (patch.temperature !== undefined) next.temperature = patch.temperature ?? undefined
    return c.json(await rt(c).data.savePersona(next))
  })
  app.delete(`${P}/personas/:id`, zValidator('param', IdParam, onInvalid), async (c) => {
    if (!(await rt(c).data.deletePersona(c.req.valid('param').id))) throw ApiError.notFound('没有这个岗位')
    return c.json({ ok: true })
  })

  // ---------- 团队模板 ----------
  app.get(`${P}/templates`, async (c) => c.json({ templates: await rt(c).data.listTemplates() }))
  app.post(`${P}/templates`, zValidator('json', TemplateInput, onInvalid), async (c) => {
    const body = c.req.valid('json')
    await assertPersonasExist(rt(c).data, body.personaIds)
    const t: TeamTemplate = { ...body, id: newId(), builtin: false, createdAt: stamp(), updatedAt: stamp() }
    assertRosterRefs(t)
    return c.json(await rt(c).data.saveTemplate(t), 201)
  })
  app.put(`${P}/templates/:id`, zValidator('param', IdParam, onInvalid), zValidator('json', TemplatePatch, onInvalid), async (c) => {
    const cur = await rt(c).data.getTemplate(c.req.valid('param').id)
    if (!cur) throw ApiError.notFound('没有这个模板')
    const patch = c.req.valid('json')
    if (patch.personaIds) await assertPersonasExist(rt(c).data, patch.personaIds)
    const next: TeamTemplate = {
      ...cur,
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.description !== undefined ? { description: patch.description } : {}),
      ...(patch.personaIds !== undefined ? { personaIds: patch.personaIds } : {}),
      ...(patch.mode !== undefined ? { mode: patch.mode } : {}),
      ...(patch.budget !== undefined ? { budget: patch.budget } : {}),
      id: cur.id,
      builtin: cur.builtin,
      createdAt: cur.createdAt,
      updatedAt: stamp(),
    }
    if (patch.moderatorPersonaId !== undefined) next.moderatorPersonaId = patch.moderatorPersonaId ?? undefined
    if (patch.deciderPersonaId !== undefined) next.deciderPersonaId = patch.deciderPersonaId ?? undefined
    assertRosterRefs(next)
    return c.json(await rt(c).data.saveTemplate(next))
  })
  app.delete(`${P}/templates/:id`, zValidator('param', IdParam, onInvalid), async (c) => {
    if (!(await rt(c).data.deleteTemplate(c.req.valid('param').id))) throw ApiError.notFound('没有这个模板')
    return c.json({ ok: true })
  })

  // ---------- 房间 ----------
  app.get(`${P}/rooms`, async (c) => c.json({ rooms: await rt(c).data.listRooms() }))

  app.post(`${P}/rooms/seed-demo`, async (c) => {
    const data = rt(c).data
    const [templates, personas] = await Promise.all([data.listTemplates(), data.listPersonas()])
    const tpl = templates[0]
    const rosterPersonas = tpl
      ? tpl.personaIds.map((id) => personas.find((p) => p.id === id)).filter((p): p is Persona => Boolean(p))
      : personas.slice(0, 4)
    const p0 = rosterPersonas[0] ?? personas[0]
    const p1 = rosterPersonas[1] ?? personas[1] ?? p0
    const p2 = rosterPersonas[2] ?? personas[2] ?? p0
    const personaIds = rosterPersonas.map((p) => p.id)
    const now = stamp()
    const roomId = newId()
    const turnId = newId()
    const sessionId = `demo-${roomId.slice(0, 8)}`
    const room = await data.saveRoom(
      RoomSchema.parse({
        id: roomId,
        title: '示例：独立开发者版年付定价与上线评审',
        topic: '确定独立开发者版（$29/月）的年付折扣梯度、老用户月转年自动抵扣规则及上线前验收标准',
        personaIds,
        moderatorPersonaId: tpl?.moderatorPersonaId && personaIds.includes(tpl.moderatorPersonaId) ? tpl.moderatorPersonaId : p1?.id,
        deciderPersonaId: tpl?.deciderPersonaId && personaIds.includes(tpl.deciderPersonaId) ? tpl.deciderPersonaId : p0?.id,
        mode: 'moderator',
        budget: tpl?.budget ?? BudgetSchema.parse({}),
        status: 'ended',
        createdAt: now,
        updatedAt: now,
      }),
    )
    await data.saveTurn({
      id: turnId,
      roomId: room.id,
      startedAt: now,
      endedAt: now,
      endReason: 'converged',
      steps: 3,
      moderatorCalls: 1,
      tokens: 1860,
      sessionId,
    })
    await data.appendMessage(room.id, {
      roomId: room.id,
      turnId,
      senderType: 'user',
      senderName: '你',
      content: '我们需要敲定独立开发者版的年付折扣以及老月付用户升级年付的折算规则，大家从现金流、转化体验和工程改动量三个维度给个准话。',
    })
    if (p0) {
      await data.appendMessage(room.id, {
        roomId: room.id,
        turnId,
        senderType: 'persona',
        senderId: p0.id,
        senderName: p0.name,
        content:
          '支持主推 **年付 8 折（免 2.4 个月）**。年付可将首月现金回流拉升近 9.6 倍，显著平滑第 3 个月的自然流失断崖，建议在定价页默认选中年付开关。',
      })
    }
    if (p2) {
      await data.appendMessage(room.id, {
        roomId: room.id,
        turnId,
        senderType: 'persona',
        senderId: p2.id,
        senderName: p2.name,
        content:
          '独立开发者极度反感提交人工工单等审批。老用户月转年应当 **按当月剩余未用天数自动折算扣减应付差价**，计费逻辑改动不到 15 行代码即可覆盖。',
      })
    }
    await data.appendMessage(room.id, {
      roomId: room.id,
      turnId,
      senderType: p1 ? 'persona' : 'moderator',
      senderId: p1?.id,
      senderName: p1?.name ?? '主持人',
      kind: 'convergence',
      content:
        '1. **确立年付 8 折为主推挡位**，并在定价页默认高亮展示；\n2. **月付转年付采用按剩余天数自动折算抵扣**，零人工审批门槛；\n3. 右侧「房间工作台 → 行动项」已自动提取编码任务，绑定 Git 工作区后即可一键派发给编码 Agent 在隔离分支执行。',
    })
    const sDir = data.sessionDir(room.id, sessionId)
    await mkdir(sDir, { recursive: true })
    await writeAtomic(
      join(sDir, EXTRACT_FILE),
      JSON.stringify(
        {
          roomId: room.id,
          turnId,
          sessionId,
          summary: '全票通过年付 8 折主推策略与月转年按余期自动抵扣规则，可直接派发编码工位更新计费模块。',
          decisions: ['年付定价统一设为 12 个月总价的 80%', '月付升级年付按当月剩余天数实时自动抵扣'],
          disagreements: [],
          open_questions: [],
          action_items: [
            {
              id: 'demo-item-1',
              title: '实现年付 8 折与余期自动抵扣计费函数',
              description: '在计费模块中新增 calcAnnualUpgrade(remainingDays) 函数并补充单元测试。',
              rationale: '落实圆桌拍板的零摩擦年付升级方案。',
              priority: 'high',
              owner_role: p2?.title ?? '研发工程师',
              ownerPersonaId: p2?.id,
            },
          ],
          model: 'demo',
          extracted_at: now,
        },
        null,
        2,
      ),
    )
    return c.json(room, 201)
  })

  app.post(`${P}/rooms`, zValidator('json', RoomCreate, onInvalid), async (c) => {
    const body = c.req.valid('json')
    let base: Partial<Room> = {}
    if (body.templateId) {
      const t = await rt(c).data.getTemplate(body.templateId)
      if (!t) throw ApiError.badRequest(`模板不存在：${body.templateId}`, 'template_not_found')
      base = {
        personaIds: t.personaIds,
        moderatorPersonaId: t.moderatorPersonaId,
        deciderPersonaId: t.deciderPersonaId,
        mode: t.mode,
        budget: t.budget,
      }
    }
    const personaIds = body.personaIds ?? base.personaIds ?? []
    await assertPersonasExist(rt(c).data, personaIds)
    const room = RoomSchema.parse({
      id: newId(),
      title: body.title,
      topic: body.topic,
      personaIds,
      moderatorPersonaId: pick(body.moderatorPersonaId, base.moderatorPersonaId),
      deciderPersonaId: pick(body.deciderPersonaId, base.deciderPersonaId),
      mode: body.mode ?? base.mode ?? 'moderator',
      budget: { ...(base.budget ?? BudgetSchema.parse({})), ...(body.budget ?? {}) },
      status: 'idle',
      createdAt: stamp(),
      updatedAt: stamp(),
    })
    assertRosterRefs(room)
    return c.json(await rt(c).data.saveRoom(room), 201)
  })

  app.get(`${P}/rooms/:id`, zValidator('param', IdParam, onInvalid), async (c) =>
    c.json(await mustRoom(rt(c).data, c.req.valid('param').id)),
  )

  /** 从现有房间任意历史节点分叉克隆出平行讨论室（v1.3） */
  app.post(`${P}/rooms/:id/fork`, zValidator('param', IdParam, onInvalid), zValidator('json', RoomForkBody, onInvalid), async (c) => {
    const sourceId = c.req.valid('param').id
    const body = c.req.valid('json')
    const runtime = rt(c)
    await mustRoom(runtime.data, sourceId)
    let forked: Room
    try {
      forked = await runtime.data.forkRoom(sourceId, {
        title: body.title,
        topic: body.topic,
        upToTurnId: body.upToTurnId,
        upToSeq: body.upToSeq,
        branchNote: body.branchNote,
      })
    } catch (e) {
      throw ApiError.badRequest((e as Error).message, 'fork_failed')
    }

    let autoStarted = false
    let autoStartBlockedReason: string | undefined
    if (body.autoStart && forked.personaIds.length > 0 && (await llmReady())) {
      const budgetRes = await evaluateDailyBudget({ data: runtime.data, tasks: runtime.tasks, trigger: 'manual' })
      if (budgetRes.blocked) {
        autoStartBlockedReason = budgetRes.reason
      } else {
        const started = new Promise<void>((resolve, reject) => {
          const off = runtime.engine.on('status', (e) => {
            if (e.roomId === forked.id && e.status === 'running') {
              off()
              resolve()
            }
          })
          runtime.engine.start(forked.id).catch((err: Error) => {
            off()
            reject(err)
          })
        })
        try {
          await started
          autoStarted = true
          forked = await mustRoom(runtime.data, forked.id)
        } catch (err) {
          autoStartBlockedReason = (err as Error).message
        }
      }
    }
    return c.json(
      {
        room: forked,
        autoStarted,
        ...(autoStartBlockedReason ? { autoStartBlockedReason } : {}),
      },
      201,
    )
  })

  app.put(`${P}/rooms/:id`, zValidator('param', IdParam, onInvalid), zValidator('json', RoomPatch, onInvalid), async (c) => {
    const id = c.req.valid('param').id
    const patch = c.req.valid('json')
    await mustRoom(rt(c).data, id)
    if (rt(c).engine.isRunning(id) && (patch.personaIds || patch.mode))
      throw ApiError.conflict('讨论进行中不能改阵容或模式', 'room_running')
    if (patch.personaIds) await assertPersonasExist(rt(c).data, patch.personaIds)
    const updated = await rt(c).data.updateRoom(id, (r) => {
      const next: Room = {
        ...r,
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.topic !== undefined ? { topic: patch.topic } : {}),
        ...(patch.personaIds ? { personaIds: patch.personaIds } : {}),
        ...(patch.mode ? { mode: patch.mode } : {}),
        ...(patch.budget ? { budget: { ...r.budget, ...patch.budget } } : {}),
      }
      if (patch.moderatorPersonaId !== undefined) next.moderatorPersonaId = patch.moderatorPersonaId ?? undefined
      if (patch.deciderPersonaId !== undefined) next.deciderPersonaId = patch.deciderPersonaId ?? undefined
      assertRosterRefs(next)
      return next
    })
    return c.json(updated)
  })

  app.delete(`${P}/rooms/:id`, zValidator('param', IdParam, onInvalid), async (c) => {
    const id = c.req.valid('param').id
    if (rt(c).engine.isRunning(id)) throw ApiError.conflict('讨论进行中不能删除房间，请先结束', 'room_running')
    if (!(await rt(c).data.deleteRoom(id))) throw ApiError.notFound('没有这个房间')
    // 房间没了，群绑定也解掉（待发的外发项一并作废）
    await rt(c).bridge.unbind(id)
    return c.json({ ok: true })
  })

  app.get(`${P}/rooms/:id/workspace/verify-presets`, zValidator('param', IdParam, onInvalid), async (c) => {
    const room = await mustRoom(rt(c).data, c.req.valid('param').id)
    if (!room.workspace?.path) return c.json({ commands: [] })
    const commands = await detectWorkspaceVerifyCommands(room.workspace.path).catch(() => [])
    return c.json({ commands })
  })

  app.post(
    `${P}/rooms/:id/workspace`,
    zValidator('param', IdParam, onInvalid),
    zValidator(
      'json',
      z.object({
        path: z.string().min(1).nullable(),
        init: z.boolean().optional(),
        verifyCommand: z.string().trim().max(500).nullable().optional(),
        autoVerify: z.boolean().optional(),
      }),
      onInvalid,
    ),
    async (c) => {
      const id = c.req.valid('param').id
      const { path: rawPath, init, verifyCommand, autoVerify } = c.req.valid('json')
      await mustRoom(rt(c).data, id)
      if (rawPath === null) {
        await rt(c).data.updateRoom(id, (r) => ({ ...r, workspace: undefined }))
        return c.json({ workspace: null })
      }
      // 统一存绝对、规范的路径：和任务 worktree 路径（resolve 拼出来的）同一种写法，前端才能比对
      const path = resolve(rawPath)
      let s
      try {
        s = await stat(path)
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err
      }
      if (!s || !s.isDirectory()) throw ApiError.badRequest(`工作区目录不存在或不是目录：${rawPath}`, 'workspace_not_found')
      // 普通目录里任务只能原地改、没法审阅。init 时把空目录建成仓库并做一次空的初始提交（worktree 需要 HEAD）；
      // 已有文件、或在别的仓库里面时拒绝并说明怎么办；已有提交的仓库什么都不做
      if (init) {
        try {
          await initEmptyWorkspace(path)
        } catch (e) {
          if (e instanceof WorkspaceInitError && e.code === 'path_too_long')
            throw ApiError.badRequest(
              `工作区路径太长（${e.message} 个字符）：Windows 上 git 和任务分支还要占用额外的路径长度，请换一个更短的目录（200 个字符以内）`,
              'workspace_path_too_long',
            )
          if (e instanceof WorkspaceInitError && e.code === 'inside_repo') {
            // 上层是用户主目录或盘符根：多半是 dotfiles 仓库或残留的 .git，不该让用户去绑定它
            const top = resolve(e.message)
            const odd = top.toLowerCase() === resolve(homedir()).toLowerCase() || dirname(top) === top
            throw ApiError.badRequest(
              odd
                ? `上层目录 ${top} 里有 .git（可能是 dotfiles 仓库或残留的 .git）：请换一个不在它下面的空目录，或者自己在这个目录里 git init 并提交一次`
                : `这个目录在另一个 Git 仓库里面（${top}）：请直接把那个仓库的根目录绑定为工作区`,
              'workspace_inside_repo',
            )
          }
          if (e instanceof WorkspaceInitError)
            throw ApiError.badRequest(
              `目录里已经有文件（${e.message}），这里只能初始化空目录：已有项目请自己在目录里 git init 并提交一次（先写好 .gitignore），或者换一个空目录`,
              'workspace_not_empty',
            )
          throw ApiError.badRequest(describeGitFailure(e), 'git_init_failed')
        }
      }
      const isGit = await pathIsGit(path)
      const room = await rt(c).data.updateRoom(id, (r) => {
        const samePath = r.workspace?.path === path
        const nextVerifyCmd = verifyCommand !== undefined ? verifyCommand || undefined : samePath ? r.workspace?.verifyCommand : undefined
        const nextAutoVerify = autoVerify !== undefined ? autoVerify : samePath ? r.workspace?.autoVerify : nextVerifyCmd ? true : undefined
        return {
          ...r,
          workspace: {
            path,
            isGit,
            ...(nextVerifyCmd ? { verifyCommand: nextVerifyCmd } : {}),
            ...(nextAutoVerify !== undefined ? { autoVerify: nextAutoVerify } : {}),
          },
        }
      })
      return c.json({ workspace: room.workspace })
    },
  )

  app.get(`${P}/rooms/:id/messages`, zValidator('param', IdParam, onInvalid), zValidator('query', MessagesQuery, onInvalid), async (c) => {
    const id = c.req.valid('param').id
    const { afterSeq, limit } = c.req.valid('query')
    await mustRoom(rt(c).data, id)
    return c.json({ messages: await rt(c).data.readMessages(id, afterSeq, limit) })
  })

  app.get(`${P}/rooms/:id/turns`, zValidator('param', IdParam, onInvalid), async (c) => {
    const id = c.req.valid('param').id
    await mustRoom(rt(c).data, id)
    return c.json({ turns: await rt(c).data.listTurns(id) })
  })

  // ---------- 讨论控制 ----------
  app.post(`${P}/rooms/:id/engine/start`, zValidator('param', IdParam, onInvalid), async (c) => {
    const id = c.req.valid('param').id
    const runtime = rt(c)
    const room = await mustRoom(runtime.data, id)
    if (runtime.engine.isRunning(id)) throw ApiError.conflict('这个房间正在讨论中', 'room_running')
    if (room.personaIds.length === 0) throw ApiError.badRequest('房间阵容为空，先选几个岗位', 'empty_roster')
    await assertLlmReady()
    const rawText = (await c.req.text()).trim()
    let rawBody: { force?: unknown } | undefined
    if (rawText.length > 0) {
      try {
        rawBody = JSON.parse(rawText) as { force?: unknown }
      } catch {
        throw ApiError.badRequest('请求体不是合法的 JSON')
      }
    }
    const force = rawBody?.force === true || c.req.query('force') === '1'
    const budgetRes = await evaluateDailyBudget({ data: runtime.data, tasks: runtime.tasks, trigger: 'manual', force })
    if (budgetRes.blocked) {
      throw new ApiError(429, 'daily_budget_exceeded', budgetRes.reason ?? '已触发每日 Token 预算护栏')
    }
    // 开一轮是长任务：这里只等它真正启动（状态变 running），之后靠 WebSocket 推进度
    const started = new Promise<void>((resolve, reject) => {
      const off = runtime.engine.on('status', (e) => {
        if (e.roomId === id && e.status === 'running') {
          off()
          resolve()
        }
      })
      runtime.engine.start(id).catch((e: Error) => {
        off()
        reject(e)
      })
    })
    try {
      await started
    } catch (e) {
      throw ApiError.conflict((e as Error).message, 'start_failed')
    }
    const after = await mustRoom(runtime.data, id)
    return c.json({ ok: true, turnId: after.currentTurnId }, 202)
  })

  app.post(`${P}/rooms/:id/engine/pause`, zValidator('param', IdParam, onInvalid), async (c) => {
    const id = c.req.valid('param').id
    if (!rt(c).engine.isRunning(id)) throw ApiError.conflict('房间没有在讨论', 'room_not_running')
    await rt(c).engine.pause(id)
    return c.json({ ok: true })
  })

  app.post(`${P}/rooms/:id/engine/resume`, zValidator('param', IdParam, onInvalid), async (c) => {
    const id = c.req.valid('param').id
    const runtime = rt(c)
    await mustRoom(runtime.data, id)
    await assertLlmReady()
    const rawText = (await c.req.text()).trim()
    let rawBody: { force?: unknown } | undefined
    if (rawText.length > 0) {
      try {
        rawBody = JSON.parse(rawText) as { force?: unknown }
      } catch {
        throw ApiError.badRequest('请求体不是合法的 JSON')
      }
    }
    const force = rawBody?.force === true || c.req.query('force') === '1'
    const budgetRes = await evaluateDailyBudget({ data: runtime.data, tasks: runtime.tasks, trigger: 'manual', force })
    if (budgetRes.blocked) {
      throw new ApiError(429, 'daily_budget_exceeded', budgetRes.reason ?? '已触发每日 Token 预算护栏')
    }
    try {
      await runtime.engine.resume(id)
    } catch (e) {
      throw ApiError.conflict((e as Error).message, 'resume_failed')
    }
    return c.json({ ok: true })
  })

  app.post(`${P}/rooms/:id/engine/stop`, zValidator('param', IdParam, onInvalid), async (c) => {
    const id = c.req.valid('param').id
    if (!rt(c).engine.isRunning(id)) throw ApiError.conflict('房间没有在讨论', 'room_not_running')
    rt(c).engine.stop(id)
    return c.json({ ok: true })
  })

  app.post(`${P}/rooms/:id/engine/converge`, zValidator('param', IdParam, onInvalid), async (c) => {
    const id = c.req.valid('param').id
    if (!rt(c).engine.isRunning(id)) throw ApiError.conflict('房间没有在讨论', 'room_not_running')
    rt(c).engine.requestConvergence(id)
    return c.json({ ok: true })
  })

  app.post(
    `${P}/rooms/:id/attachments`,
    zValidator('param', IdParam, onInvalid),
    zValidator(
      'json',
      z.object({
        files: z
          .array(
            z.object({
              name: z.string().trim().min(1, '文件名不能为空').max(200),
              mime: z.string().min(1),
              dataBase64: z.string().min(1, '图片内容不能为空'),
            }),
          )
          .min(1, '请至少选择一张图片')
          .max(MAX_ATTACHMENTS_PER_MESSAGE, `每条消息最多附带 ${MAX_ATTACHMENTS_PER_MESSAGE} 张图片`),
      }),
      onInvalid,
    ),
    async (c) => {
      const id = c.req.valid('param').id
      const { data } = rt(c)
      await mustRoom(data, id)
      const { files } = c.req.valid('json')
      const attachments = []
      for (const f of files) {
        if (!(ALLOWED_IMAGE_MIMES as readonly string[]).includes(f.mime)) {
          throw ApiError.badRequest('只支持 PNG、JPG、WebP 格式的图片', 'unsupported_image_mime')
        }
        const rawB64 = f.dataBase64.includes(',') ? f.dataBase64.slice(f.dataBase64.indexOf(',') + 1) : f.dataBase64
        const buf = Buffer.from(rawB64, 'base64')
        if (buf.byteLength === 0) {
          throw ApiError.badRequest(`图片「${f.name}」内容为空`, 'empty_image')
        }
        if (buf.byteLength > MAX_ATTACHMENT_BYTES) {
          throw ApiError.badRequest(`图片「${f.name}」超过 5 MB 上限`, 'image_too_large')
        }
        attachments.push(await data.saveAttachment(id, { name: f.name, mime: f.mime, data: buf }))
      }
      return c.json({ attachments }, 201)
    },
  )

  app.get(
    `${P}/rooms/:id/attachments/:attId`,
    zValidator('param', z.object({ id: z.string().min(1), attId: z.string().min(1) }), onInvalid),
    async (c) => {
      const { id, attId } = c.req.valid('param')
      const { data } = rt(c)
      await mustRoom(data, id)
      const found = await data.findAttachmentById(id, attId)
      if (!found) throw ApiError.notFound('没有找到这张图片')
      return new Response(new Uint8Array(found.data), {
        status: 200,
        headers: {
          'Content-Type': found.mime,
          'Content-Length': String(found.data.byteLength),
          'Cache-Control': 'private, max-age=86400',
          'X-Content-Type-Options': 'nosniff',
        },
      })
    },
  )

  app.post(
    `${P}/rooms/:id/engine/interject`,
    zValidator('param', IdParam, onInvalid),
    zValidator(
      'json',
      z.object({
        text: z.string().max(20_000).default(''),
        attachments: z
          .array(MessageAttachmentSchema)
          .max(MAX_ATTACHMENTS_PER_MESSAGE, `每条消息最多附带 ${MAX_ATTACHMENTS_PER_MESSAGE} 张图片`)
          .optional(),
      }),
      onInvalid,
    ),
    async (c) => {
      const id = c.req.valid('param').id
      const { data, engine } = rt(c)
      await mustRoom(data, id)
      const { text, attachments } = c.req.valid('json')
      if (!text.trim() && (!attachments || attachments.length === 0)) {
        throw ApiError.badRequest('插话内容或图片不能为空', 'empty_interjection')
      }
      if (attachments && attachments.length > 0) {
        for (const att of attachments) {
          const exists = await data.readAttachment(id, att)
          if (!exists) throw ApiError.badRequest(`图片附件不存在：${att.name}`, 'attachment_not_found')
        }
      }
      const message = await engine.interject(id, text, attachments)
      // 主持人在等用户回答时，回答后自动继续；没配模型就只记下这句话，不继续（继续了也是每步失败）
      const room = await mustRoom(data, id)
      if (room.status === 'paused' && engine.isRunning(id) && (await llmReady())) await engine.resume(id)
      return c.json({ message }, 201)
    },
  )
}

function pick(explicit: string | null | undefined, fallback: string | undefined): string | undefined {
  if (explicit === null) return undefined
  return explicit ?? fallback
}

function describeGitFailure(e: unknown): string {
  const text = e instanceof GitError ? e.stderr : e instanceof Error ? e.message : String(e)
  if (/ENOENT/.test(text) || (e as NodeJS.ErrnoException)?.code === 'ENOENT')
    return '没找到 git：请先安装 Git（https://git-scm.com），然后重启圆桌'
  // 跳过 warning: / hint: 这类噪音（例如换行转换提示），优先给 fatal: / error: 那一行
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !/^(warning|hint):/i.test(line))
  const reason = lines.find((line) => /^(fatal|error):/i.test(line)) ?? lines.at(-1) ?? ''
  if (/dubious ownership|safe\.directory/i.test(text)) return `Git 不信任这个目录（目录属于别的用户或在外接盘上）：${reason}`
  return `初始化 Git 仓库失败：${reason || '未知错误'}`
}

async function mustRoom(data: DataDir, id: string): Promise<Room> {
  const room = await data.getRoom(id)
  if (!room) throw ApiError.notFound('没有这个房间')
  return room
}

async function assertPersonasExist(data: DataDir, ids: string[]): Promise<void> {
  const all = new Set((await data.listPersonas()).map((p) => p.id))
  const missing = ids.filter((id) => !all.has(id))
  if (missing.length > 0) throw ApiError.badRequest(`这些岗位不存在：${missing.join(', ')}`, 'persona_not_found')
}

function assertRosterRefs(item: Pick<Room, 'personaIds' | 'moderatorPersonaId' | 'deciderPersonaId'>): void {
  const roster = new Set(item.personaIds)
  if (item.moderatorPersonaId && !roster.has(item.moderatorPersonaId))
    throw ApiError.badRequest('主持人必须在阵容里', 'moderator_not_in_roster')
  if (item.deciderPersonaId && !roster.has(item.deciderPersonaId)) throw ApiError.badRequest('拍板人必须在阵容里', 'decider_not_in_roster')
}
