// 测试平台：不连任何真实服务。测试里直接调 inject / 读 sent；开发时服务端的 fake-inbound 接口也走这里，
// 让界面开发和截图不依赖真实的飞书 / 企业微信账号。
import { randomUUID } from 'node:crypto'
import type { AdapterFactory, AdapterLimits, AdapterSink, ChatAdapter, OutboundMessage, SendResult } from '../adapter.js'
import type { BridgeConnection, Health, InboundMessage } from '../types.js'

export type FakeSendPlan = (message: OutboundMessage, index: number) => SendResult | Promise<SendResult>

export class FakeChatAdapter implements ChatAdapter {
  readonly platform = 'fake' as const
  readonly sent: OutboundMessage[] = []
  private sink?: AdapterSink
  private state: Health
  private sendIndex = 0

  constructor(
    readonly connection: BridgeConnection,
    readonly limits: AdapterLimits = { maxBytes: 4000, minIntervalMs: 0 },
    private readonly plan: FakeSendPlan = () => ({ ok: true }),
    private readonly key?: string,
  ) {
    this.state = { state: 'stopped', since: new Date().toISOString() }
  }

  async connect(sink: AdapterSink): Promise<void> {
    this.sink = sink
    this.setHealth({ state: 'connected', since: new Date().toISOString() })
  }

  async disconnect(): Promise<void> {
    this.sink = undefined
    this.state = { state: 'stopped', since: new Date().toISOString() }
  }

  health(): Health {
    return this.state
  }

  setHealth(health: Health): void {
    this.state = health
    this.sink?.onHealth(health)
  }

  credentialKey(): string | undefined {
    return this.key
  }

  async send(message: OutboundMessage): Promise<SendResult> {
    const result = await this.plan(message, this.sendIndex++)
    if (result.ok) this.sent.push(message)
    return result
  }

  /** 模拟群里来了一条消息；默认是外部客户在群里 @机器人 */
  async inject(partial: Partial<InboundMessage> & { text: string }): Promise<void> {
    if (!this.sink) throw new Error('测试平台还没连接')
    await this.sink.onMessage({
      platform: 'fake',
      connectionId: this.connection.id,
      externalId: partial.externalId ?? randomUUID(),
      chatId: partial.chatId ?? 'chat-1',
      chatType: partial.chatType ?? 'group',
      sender: partial.sender ?? { id: 'customer-1', name: '张三', isBot: false },
      text: partial.text,
      mentionsBot: partial.mentionsBot ?? true,
      sentAt: partial.sentAt ?? new Date().toISOString(),
      replyRef: partial.replyRef,
    })
  }
}

/** 测试与开发用的工厂：同一条连接复用同一个实例，测试能拿到它注入消息、读发送记录 */
export function fakeAdapterFactory(
  opts: { limits?: AdapterLimits; plan?: FakeSendPlan; credentialKey?: (connection: BridgeConnection) => string | undefined } = {},
): AdapterFactory & { instances: Map<string, FakeChatAdapter> } {
  const instances = new Map<string, FakeChatAdapter>()
  const create: AdapterFactory = async (connection) => {
    const adapter = new FakeChatAdapter(connection, opts.limits, opts.plan, opts.credentialKey?.(connection))
    instances.set(connection.id, adapter)
    return adapter
  }
  return Object.assign(create, { instances })
}
