// 群聊桥（v0.3）：把飞书 / 企业微信群里的客人发言带进房间讨论，再把对外摘要发回群里。
// 设计见 docs/superpowers/specs/2026-10-04-roundtable-im-bridge-design.md。
// 这里只放可落盘的形状（zod）；运行时接口在 adapter.ts。
import { z } from 'zod'

const IsoDate = z.string().min(1)

export const PlatformSchema = z.enum(['feishu', 'wecom', 'telegram', 'fake'])
export type Platform = z.infer<typeof PlatformSchema>

export const PLATFORM_LABELS: Record<Platform, string> = {
  feishu: '飞书',
  wecom: '企业微信',
  telegram: 'Telegram',
  fake: '测试平台',
}

/** 平台凭据只存公司密钥名（$secret 的名字），不存值 */
export const CONNECTION_SECRET_KEYS: Record<Platform, readonly string[]> = {
  feishu: ['appId', 'appSecret'],
  wecom: ['botId', 'botSecret'],
  telegram: ['botToken'],
  fake: [],
}

export const ControlChatSchema = z.object({
  chatId: z.string().min(1),
  ownerUserId: z.string().min(1),
  boundAt: IsoDate,
})
export type ControlChat = z.infer<typeof ControlChatSchema>

/** 一条平台连接 = 一个飞书自建应用 / 一个企微智能机器人。同一应用只能在一处启用（飞书长连接随机分流、企微后连踢先连）。 */
export const BridgeConnectionSchema = z.object({
  id: z.string().min(1),
  platform: PlatformSchema,
  name: z.string().min(1).max(60),
  enabled: z.boolean().default(true),
  /** 飞书：feishu（open.feishu.cn，默认）或 lark（open.larksuite.com，实验性） */
  domain: z.enum(['feishu', 'lark']).optional(),
  /** 例：{ appId: 'FEISHU_APP_ID', appSecret: 'FEISHU_APP_SECRET' } */
  secretNames: z.record(z.string(), z.string()).default({}),
  /** mention：只处理 @机器人 的消息；all：群里所有人的消息（飞书需 im:message.group_msg；企微只能 mention） */
  inboundMode: z.enum(['mention', 'all']).default('mention'),
  /** 远程控场开关（默认关闭，需手动开启） */
  remoteControl: z.boolean().optional(),
  /** 专供主人接收待办通知与下达指令的私聊会话（不推进外部客户群） */
  controlChat: ControlChatSchema.optional(),
  createdAt: IsoDate,
  updatedAt: IsoDate,
})
export type BridgeConnection = z.infer<typeof BridgeConnectionSchema>

/** 往群里发什么：digest 只发对外摘要（默认）；convergence 发收敛陈述原文；live 岗位发言合并后转发 */
export const ForwardModeSchema = z.enum(['digest', 'convergence', 'live'])
export type ForwardMode = z.infer<typeof ForwardModeSchema>

/** 一个群 ↔ 一个房间（v1 一对一） */
export const ChatBindingSchema = z.object({
  id: z.string().min(1),
  connectionId: z.string().min(1),
  chatId: z.string().min(1),
  chatName: z.string().optional(),
  roomId: z.string().min(1),
  forward: ForwardModeSchema.default('digest'),
  /** 对外摘要与收敛原文：required 需主人确认后发出；auto 直接发。回执与说明总是直接发，live 总是直接发 */
  approval: z.enum(['required', 'auto']).default('required'),
  /** 房间空闲时收到客人发言：queue 记为待处理留言并通知主人；auto_start 自动开一轮（受每日上限约束） */
  idle: z.enum(['queue', 'auto_start']).default('queue'),
  autoStartPerDay: z.number().int().min(0).max(20).default(3),
  autoStarts: z.object({ day: z.string(), count: z.number().int().min(0) }).optional(),
  /** 平台用户 id → 显示名（主人在界面上维护） */
  aliases: z.record(z.string(), z.string()).default({}),
  /** 这些平台用户的发言记为「你」（主人本人在群里说话） */
  ownerUserIds: z.array(z.string()).default([]),
  /** 不知道姓名时按 id 稳定分配的字母：客户A、客户B… */
  letters: z.record(z.string(), z.string()).default({}),
  status: z.enum(['active', 'broken']).default('active'),
  lastError: z.string().optional(),
  lastAckAt: IsoDate.optional(),
  createdAt: IsoDate,
  updatedAt: IsoDate,
})
export type ChatBinding = z.infer<typeof ChatBindingSchema>

/** 适配器归一化后的入站消息；落盘到 inbox.jsonl */
export const InboundMessageSchema = z.object({
  platform: PlatformSchema,
  connectionId: z.string().min(1),
  /** 飞书 message_id / 企微 msgid：去重键 */
  externalId: z.string().min(1),
  chatId: z.string().min(1),
  chatType: z.enum(['group', 'p2p']),
  sender: z.object({
    id: z.string().min(1),
    name: z.string().optional(),
    /** 主人企业内的成员（飞书同租户 / 企微成员） */
    internal: z.boolean().optional(),
    isBot: z.boolean().default(false),
  }),
  /** 已把 @占位还原成名字、去掉对机器人的 @；非文本给「[图片]」等占位 */
  text: z.string(),
  mentionsBot: z.boolean(),
  sentAt: IsoDate,
  /** 企微：回复时透传的回调帧（24 小时内可以直接回复） */
  replyRef: z.unknown().optional(),
})
export type InboundMessage = z.infer<typeof InboundMessageSchema>

export const OutboxKindSchema = z.enum(['ack', 'notice', 'summary', 'convergence', 'live'])
export type OutboxKind = z.infer<typeof OutboxKindSchema>

export const OutboxStatusSchema = z.enum(['pending_approval', 'queued', 'sent', 'failed', 'discarded'])
export type OutboxStatus = z.infer<typeof OutboxStatusSchema>

/** 外发项；outbox.jsonl 追加写，同一 id 以最后一条为准 */
export const OutboxItemSchema = z.object({
  id: z.string().min(1),
  bindingId: z.string().min(1),
  roomId: z.string().min(1),
  kind: OutboxKindSchema,
  text: z.string(),
  status: OutboxStatusSchema,
  turnId: z.string().optional(),
  attempts: z.number().int().min(0).default(0),
  error: z.string().optional(),
  /** 已成功发出的分片数：重试时从这里接着发，不重复已发出的部分 */
  sentChunks: z.number().int().min(0).default(0),
  replyRef: z.unknown().optional(),
  createdAt: IsoDate,
  updatedAt: IsoDate,
})
export type OutboxItem = z.infer<typeof OutboxItemSchema>

export const HealthStateSchema = z.enum(['stopped', 'connecting', 'connected', 'reconnecting', 'kicked', 'auth_failed', 'failed'])
export type HealthState = z.infer<typeof HealthStateSchema>
export type Health = { state: HealthState; since: string; lastEventAt?: string; detail?: string }
