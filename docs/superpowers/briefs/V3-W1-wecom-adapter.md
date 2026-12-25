# V3-W1：企业微信智能机器人适配器

你在 roundtable 单仓的一个 git worktree 里工作（分支 `codex/V3-W1`，从 `v3/bridge` 切出）。这是 v0.3「群聊桥」的一部分：让客户在企业微信群里 @机器人 说话，消息进入圆桌的房间讨论，讨论结论再发回群里。你只做**企业微信适配器**这一块。

## 先读

1. `docs/superpowers/specs/2026-10-04-roundtable-im-bridge-design.md` 第 1.2 节（企业微信路径、硬限制）和第 2.2 节（适配器接口、企微适配器要点）。
2. `packages/core/src/bridge/adapter.ts`（`ChatAdapter`、`AdapterFactory`、`SendResult`、`resolveConnectionSecrets`、`AdapterConfigError`）。
3. `packages/core/src/bridge/types.ts`（`InboundMessage`、`Health`、`BridgeConnection`、`CONNECTION_SECRET_KEYS.wecom = ['botId','botSecret']`）。
4. `packages/core/src/bridge/adapters/fake.ts`（参照写法）和 `packages/core/test/bridge-service.test.ts`（服务怎么用适配器）。
5. 官方 SDK 已装好：`node_modules/@wecom/aibot-node-sdk`（1.0.7，MIT）。**以 `dist/*.d.ts` 和 `dist/index.cjs.js` 为准**核对：`WSClient` 构造参数（botId、secret、maxReconnectAttempts、heartbeatInterval、wsUrl 等）、事件名（`message.text`、`message.mixed`、`event.disconnected_event`、`connected`、`authenticated`、`disconnected`、`reconnecting`、`error` 等）、方法（`connect`、`disconnect`、`reply`、`replyStream`、`sendMessage(chatid, body)`）、回调帧结构（`headers.req_id`、`body.msgid`、`body.chatid`、`body.chattype`、`body.from.userid`、`body.text.content`、`body.mixed` 等）、错误返回（errcode / errmsg）。设计文档里的描述来自调研，和 d.ts 不一致时以 d.ts 为准，并在总结里写明差异。

## 要做的

新建 `packages/core/src/bridge/adapters/wecom.ts`，导出：

```ts
export type WecomSdk = { WSClient: new (options: ...) => WecomClientLike }   // 只声明用到的部分
export function wecomAdapterFactory(opts?: { loadSdk?: () => Promise<WecomSdk>; now?: () => Date }): AdapterFactory
```

- **加载 SDK**：默认 `await import('@wecom/aibot-node-sdk')`（动态 import，不用桥的人不加载）。环境变量 `RT_BRIDGE_NO_NETWORK=1` 且没有注入 `loadSdk` 时直接抛错，保证测试不会连真平台。
- **凭据**：用 `resolveConnectionSecrets(connection, CONNECTION_SECRET_KEYS.wecom, resolveSecret)` 拿 `botId`、`botSecret`；`credentialKey()` 返回 botId。
- **连接**：`maxReconnectAttempts: -1`（无限重连），心跳按 SDK 默认（30 秒）。SDK 生命周期事件映射到 `Health`：connecting / connected（认证成功后才算）/ reconnecting / failed；认证失败映射为 `auth_failed`。**收到 `event.disconnected_event`（被另一处连接顶替）时置为 `kicked`，detail 写「已被另一处连接顶替（同一个机器人只能有一个长连接）」，并且不再重连**（核对 SDK 是否已经自动停止；没有就主动 disconnect）。
- **收消息**：`message.text`、`message.mixed` 归一成 `InboundMessage`：
  - `externalId` = msgid；`chatId` = 群聊用 chatid，单聊用发送者 userid（`chatType: 'p2p'`）；`sender.id` = from.userid；企微成员都在主人企业内，`sender.internal = true`；`isBot` 按 SDK 能给出的信息判断，没有就 false。
  - 文本里去掉开头对机器人的 @（形如 `@机器人名 `；机器人名拿不到时去掉开头第一个 `@xxx` 片段），`mentionsBot`：群聊收到的消息都是 @机器人 的，置 true；单聊也置 true。
  - mixed：文字部分拼起来，图片用「[图片]」占位。其他类型（图片、语音、文件、视频，只在单聊出现）给「[图片]」「[语音]」「[文件]」「[视频]」占位。
  - `replyRef` 存回调帧（回复要用的 req_id 等）和收到时间。
  - 处理函数：`await sink.onMessage(...)` 之后才算处理完；`onMessage` 抛错时记日志，不要让 SDK 崩。
  - 企微回调体里可能有未转义的控制字符导致 JSON 解析失败——如果 SDK 自己解析，确认它怎么处理；如果需要你解析，先清理控制字符。
- **发消息** `send({ chatId, text, idempotencyKey, replyRef })`：
  - 有 `replyRef` 且收到时间在 24 小时内：用 `reply(frame, { msgtype: 'markdown', markdown: { content: text } })`（以 d.ts 为准）。
  - 否则用 `sendMessage(chatId, { msgtype: 'markdown', markdown: { content: text } })`。
  - 把 errcode 映射到 `SendErrorCode`：频率超限 → `rate_limited`（给 `retryAfterMs`，没有就 60000）；会话不存在 / 用户没先给机器人发过消息 / 机器人不在群里 → `not_in_chat`；权限 / 可见范围 → `forbidden`；内容过长 → `too_long`；认证 → `auth`；网络 / 超时 → `network`；其他 `unknown`。查 SDK 和你能确认的官方错误码，拿不准的归 `unknown` 并在注释里写明。
  - markdown 里 `#`、`*` 等会被渲染：发送前对文本里会被误渲染的行首符号做最小转义（或者用 msgtype text，如果 d.ts 支持 text 主动推送就优先 text；在总结里说明你的选择和理由）。
- **限额** `limits`：`maxBytes: 16000`（官方上限 20480 字节，留余量）、`minIntervalMs: 3000`、`perMinute: 20`、`perHour: 600`。
- `listMembers` 不实现（企微回调没有昵称，v1 用主人维护的别名）。

## 测试

新建 `packages/core/test/wecom-adapter.test.ts`，用假 SDK（EventEmitter 模拟 WSClient，记录 reply / sendMessage 调用），**不连任何网络**。至少覆盖：

1. 凭据缺失 → 抛 `AdapterConfigError`，信息里有缺的密钥名。
2. 连接成功后 health 为 connected；reconnecting / 恢复的映射；认证失败 → auth_failed。
3. `event.disconnected_event` → kicked，之后不再重连、不再上报 connected。
4. text 消息归一化（群聊 chatid、去掉开头 @、msgid、replyRef）；mixed 消息拼文字 + 「[图片]」；单聊用 userid 当 chatId。
5. `onMessage` resolve 之前适配器不确认（如果 SDK 有确认机制）；`onMessage` 抛错不让适配器崩。
6. 24 小时内走 reply、超过走 sendMessage（注入 `now`）；errcode 映射（至少频控、不在群、未知各一）；网络异常 → network。
7. `RT_BRIDGE_NO_NETWORK=1` 且没注入 SDK → 抛错。

## 约束

- 只新建上面两个文件；不改服务、类型、其他适配器；不装依赖（SDK 已装）。如果确实需要改接口，停下来在总结里说明原因，不要自己改。
- 不要连真实的企业微信；不要 `git commit`。
- 跑 `npm run typecheck -w @roundtable/core` 和 `node --import tsx --test test/wecom-adapter.test.ts`（在 packages/core 下）。沙箱里 `npm test` 可能报 EPERM，跑单个测试文件即可。
- 中文注释，风格与 `adapters/fake.ts`、`service.ts` 一致。
- 结束时五到八句中文总结：做了什么、和设计文档或 d.ts 的差异、errcode 映射里拿不准的部分、测试结果。
