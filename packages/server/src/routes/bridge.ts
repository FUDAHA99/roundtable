// 群聊桥接口（v0.3）：平台连接、房间 ↔ 群绑定、外发审批。凭据只收公司密钥名，值永远不经过这些接口。
import { zValidator } from '@hono/zod-validator'
import type { Hono } from 'hono'
import { z } from 'zod'
import { BridgeError } from '@roundtable/core/bridge/service'
import { CONNECTION_SECRET_KEYS, PlatformSchema, type BridgeConnection, type Platform } from '@roundtable/core/bridge/types'
import { COMPANY_PREFIX as P, rt, type CompanyEnv } from '../company-context.js'
import { SECRET_NAME_RE } from '../company-secrets.js'
import { ApiError } from '../errors.js'

const onInvalid = (result: { success: boolean; error?: unknown }) => {
  if (!result.success) throw ApiError.badRequest(z.prettifyError(result.error as z.ZodError))
}

const Id = z.object({ id: z.string().min(1) })
const SecretNames = z.record(z.string(), z.string().regex(SECRET_NAME_RE, '密钥名只能用大写字母、数字和下划线，以字母开头'))
const ConnectionCreate = z.object({
  platform: PlatformSchema,
  name: z.string().trim().min(1, '给这条连接起个名字').max(60),
  domain: z.enum(['feishu', 'lark']).optional(),
  secretNames: SecretNames.optional(),
  inboundMode: z.enum(['mention', 'all']).optional(),
  remoteControl: z.boolean().optional(),
  enabled: z.boolean().optional(),
})
const ConnectionPatch = ConnectionCreate.omit({ platform: true }).partial()
const BindingPatch = z.object({
  forward: z.enum(['digest', 'convergence', 'live']).optional(),
  approval: z.enum(['required', 'auto']).optional(),
  idle: z.enum(['queue', 'auto_start']).optional(),
  autoStartPerDay: z.number().int().min(0).max(20).optional(),
  aliases: z.record(z.string(), z.string().max(30)).optional(),
  ownerUserIds: z.array(z.string().min(1)).max(20).optional(),
  chatName: z.string().max(60).optional(),
})
const FakeInbound = z.object({
  text: z.string().min(1).max(5000),
  chatId: z.string().min(1).optional(),
  chatType: z.enum(['group', 'p2p']).optional(),
  senderId: z.string().min(1).optional(),
  senderName: z.string().optional(),
  internal: z.boolean().optional(),
  mentionsBot: z.boolean().optional(),
})

function toApiError(e: unknown): never {
  if (e instanceof BridgeError) {
    if (e.code === 'not_found') throw ApiError.notFound(e.message)
    if (e.code === 'conflict') throw ApiError.conflict(e.message, 'bridge_conflict')
    throw ApiError.badRequest(e.message, 'bridge_invalid')
  }
  throw e
}

/** 只保留这个平台用得到的密钥名键（appId/appSecret 或 botId/botSecret） */
function pickSecretNames(platform: Platform, names: Record<string, string> | undefined): Record<string, string> | undefined {
  if (!names) return undefined
  const keys = CONNECTION_SECRET_KEYS[platform]
  return Object.fromEntries(Object.entries(names).filter(([k, v]) => keys.includes(k) && v))
}

export function registerBridgeRoutes(app: Hono<CompanyEnv>, opts: { devFake?: boolean } = {}): void {
  const view = (c: Parameters<typeof rt>[0], connection: BridgeConnection) => ({
    ...connection,
    health: rt(c).bridge.health(connection.id),
  })

  // ---------- 平台连接 ----------
  app.get(`${P}/bridge/connections`, (c) =>
    c.json({
      connections: rt(c)
        .bridge.listConnections()
        .map((x) => view(c, x)),
      devFake: !!opts.devFake,
    }),
  )

  app.post(`${P}/bridge/connections`, zValidator('json', ConnectionCreate, onInvalid), async (c) => {
    const body = c.req.valid('json')
    if (body.platform === 'fake' && !opts.devFake) throw ApiError.badRequest('测试平台只在开发模式可用', 'bridge_invalid')
    try {
      const created = await rt(c).bridge.createConnection({ ...body, secretNames: pickSecretNames(body.platform, body.secretNames) })
      return c.json(view(c, created), 201)
    } catch (e) {
      toApiError(e)
    }
  })

  app.patch(
    `${P}/bridge/connections/:id`,
    zValidator('param', Id, onInvalid),
    zValidator('json', ConnectionPatch, onInvalid),
    async (c) => {
      const id = c.req.valid('param').id
      const body = c.req.valid('json')
      try {
        const current = rt(c)
          .bridge.listConnections()
          .find((x) => x.id === id)
        if (!current) throw new BridgeError('not_found', '没有这个群聊连接')
        const updated = await rt(c).bridge.updateConnection(id, {
          ...body,
          secretNames: pickSecretNames(current.platform, body.secretNames),
        })
        return c.json(view(c, updated))
      } catch (e) {
        toApiError(e)
      }
    },
  )

  app.delete(`${P}/bridge/connections/:id`, zValidator('param', Id, onInvalid), async (c) => {
    try {
      await rt(c).bridge.deleteConnection(c.req.valid('param').id)
      return c.json({ ok: true })
    } catch (e) {
      toApiError(e)
    }
  })

  app.post(`${P}/bridge/connections/:id/connect`, zValidator('param', Id, onInvalid), async (c) => {
    try {
      return c.json({ health: await rt(c).bridge.connect(c.req.valid('param').id) })
    } catch (e) {
      toApiError(e)
    }
  })

  app.post(`${P}/bridge/connections/:id/disconnect`, zValidator('param', Id, onInvalid), async (c) => {
    try {
      await rt(c).bridge.disconnect(c.req.valid('param').id)
      return c.json({ health: rt(c).bridge.health(c.req.valid('param').id) })
    } catch (e) {
      toApiError(e)
    }
  })

  app.post(`${P}/bridge/connections/:id/control-code`, zValidator('param', Id, onInvalid), (c) => {
    try {
      return c.json(rt(c).bridge.createControlBindCode(c.req.valid('param').id), 201)
    } catch (e) {
      toApiError(e)
    }
  })

  app.delete(`${P}/bridge/connections/:id/control-chat`, zValidator('param', Id, onInvalid), async (c) => {
    try {
      const updated = await rt(c).bridge.unbindControlChat(c.req.valid('param').id)
      return c.json(view(c, updated))
    } catch (e) {
      toApiError(e)
    }
  })

  if (opts.devFake) {
    app.post(
      `${P}/bridge/connections/:id/fake-inbound`,
      zValidator('param', Id, onInvalid),
      zValidator('json', FakeInbound, onInvalid),
      async (c) => {
        const body = c.req.valid('json')
        try {
          await rt(c).bridge.injectFake(c.req.valid('param').id, {
            text: body.text,
            chatId: body.chatId,
            chatType: body.chatType,
            mentionsBot: body.mentionsBot,
            sender: { id: body.senderId ?? 'customer-1', name: body.senderName, internal: body.internal, isBot: false },
          })
          return c.json({ ok: true }, 202)
        } catch (e) {
          toApiError(e)
        }
      },
    )
  }

  // ---------- 房间 ↔ 群 ----------
  app.get(`${P}/rooms/:id/bridge`, zValidator('param', Id, onInvalid), async (c) => {
    const roomId = c.req.valid('param').id
    const binding = rt(c).bridge.bindingForRoom(roomId)
    const connection = binding
      ? rt(c)
          .bridge.listConnections()
          .find((x) => x.id === binding.connectionId)
      : undefined
    return c.json({
      binding: binding ?? null,
      connection: connection ? view(c, connection) : null,
      outbox: await rt(c).bridge.listOutbox(roomId),
    })
  })

  app.post(
    `${P}/rooms/:id/bridge/bind-code`,
    zValidator('param', Id, onInvalid),
    zValidator('json', z.object({ connectionId: z.string().min(1) }), onInvalid),
    async (c) => {
      try {
        return c.json(await rt(c).bridge.createBindCode(c.req.valid('param').id, c.req.valid('json').connectionId), 201)
      } catch (e) {
        toApiError(e)
      }
    },
  )

  app.patch(`${P}/rooms/:id/bridge`, zValidator('param', Id, onInvalid), zValidator('json', BindingPatch, onInvalid), async (c) => {
    try {
      return c.json({ binding: await rt(c).bridge.updateBinding(c.req.valid('param').id, c.req.valid('json')) })
    } catch (e) {
      toApiError(e)
    }
  })

  app.post(`${P}/rooms/:id/bridge/restore`, zValidator('param', Id, onInvalid), async (c) => {
    try {
      return c.json({ binding: await rt(c).bridge.restoreBinding(c.req.valid('param').id) })
    } catch (e) {
      toApiError(e)
    }
  })

  app.delete(`${P}/rooms/:id/bridge`, zValidator('param', Id, onInvalid), async (c) => {
    await rt(c).bridge.unbind(c.req.valid('param').id)
    return c.json({ ok: true })
  })

  // ---------- 外发审批 ----------
  app.get(`${P}/rooms/:id/bridge/outbox`, zValidator('param', Id, onInvalid), async (c) =>
    c.json({ outbox: await rt(c).bridge.listOutbox(c.req.valid('param').id) }),
  )

  app.post(
    `${P}/bridge/outbox/:id/approve`,
    zValidator('param', Id, onInvalid),
    zValidator('json', z.object({ text: z.string().max(20_000).optional() }), onInvalid),
    async (c) => {
      try {
        return c.json({ item: await rt(c).bridge.approve(c.req.valid('param').id, c.req.valid('json').text) })
      } catch (e) {
        toApiError(e)
      }
    },
  )

  app.post(`${P}/bridge/outbox/:id/discard`, zValidator('param', Id, onInvalid), async (c) => {
    try {
      return c.json({ item: await rt(c).bridge.discard(c.req.valid('param').id) })
    } catch (e) {
      toApiError(e)
    }
  })

  app.post(`${P}/bridge/outbox/:id/retry`, zValidator('param', Id, onInvalid), async (c) => {
    try {
      return c.json({ item: await rt(c).bridge.retry(c.req.valid('param').id) })
    } catch (e) {
      toApiError(e)
    }
  })
}
