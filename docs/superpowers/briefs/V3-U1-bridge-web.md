# V3-U1：群聊桥的网页界面

你在 roundtable 单仓的一个 git worktree 里工作（分支 `codex/V3-U1`，从 `v3/bridge` 切出）。v0.3「群聊桥」让客户在飞书 / 企业微信群里 @机器人 说话，消息进入圆桌房间的讨论，讨论结论（对外摘要）经主人确认后发回群里。**后端已经完成**，你做全部**网页界面**。

## 先读

1. `docs/superpowers/specs/2026-10-04-roundtable-im-bridge-design.md`：第 0 节结论、1.1 / 1.2 节主人要做的步骤（向导里要用）、1.3 对比、2.5 绑定流程、2.6 单实例、2.7 接口、第 3 节产品决策 D1–D12。
2. 接口：`packages/server/src/routes/bridge.ts`（全部路由、请求体校验、错误码）；房间删除会自动解绑。
3. 形状：`packages/core/src/bridge/types.ts`（BridgeConnection、ChatBinding、OutboxItem、Health、PLATFORM_LABELS、CONNECTION_SECRET_KEYS）、`packages/core/src/engine/types.ts`（Message 新增 `senderType: 'guest'` 和 `origin`）。
4. 事件（WebSocket，经 scopedEmit 补 companyId）：`bridge:health {connectionId, health}`、`bridge:connection {connection? | removedId?}`（这两个没有 roomId，所有连接都收到）；`bridge:binding {roomId, binding?}`、`bridge:inbound {roomId, bindingId, messageId, state: 'joined'|'queued'|'started'|'owner', name}`、`bridge:outbox {roomId, item}`（有 roomId，只推给订阅了该房间的连接；房间页已经订阅）。见 `packages/core/src/bridge/service.ts` 的 `BridgeEvent`。
5. 界面约定：`packages/web/src/components/ui/README.md`（组件契约，必须遵守）、`packages/web/src/styles/tokens.css`、现有页面写法（`pages/SecretsPage.tsx`、`pages/McpPage.tsx`、`components/RoomDetails.tsx`、`pages/RoomPage.tsx`、`stores/secrets.ts`、`stores/tasks.ts` 的事件合并写法）、`tests/*.test.ts` 的 store 测试写法。
6. 技能：`~/.codex/skills/frontend-design`、`web-design-guidelines`（照 v0.2 的方向 A「冷静协作台」，不要引入新风格）。

## 要做的

### 1. 类型与 store
- `api/types.ts`：补 BridgeConnection（带 `health`）、ChatBinding、OutboxItem、Health、平台标签；Message 的 senderType 加 `'guest'`、可选 `origin`。
- `stores/bridge.ts`（zustand，参照 secrets / tasks store）：
  - 公司级：连接列表（load / create / update / remove / connect / disconnect），`devFake` 标志（GET 返回的 `devFake`），健康状态随 `bridge:health`、`bridge:connection` 更新；切公司时重置。
  - 房间级：`GET /rooms/:id/bridge` 的 binding / connection / outbox；生成绑定码、改策略、恢复、解绑；外发审批（approve 可带编辑后的 text）、丢弃、重试；随 `bridge:binding`、`bridge:outbox`、`bridge:inbound` 更新。
  - 错误统一走 `describeError`；必要时在 `api/errors.ts` 补 `bridge_conflict`、`bridge_invalid` 的中文。

### 2. 「群聊连接」页（`/bridge`）
- 侧栏「连接与权限」组里加一项「群聊连接」（和「密钥」「工具（MCP）」并列），路由加 `/bridge`。
- 页头说明一句：让客户在飞书 / 企业微信群里参加讨论。
- 连接列表：平台、名称、健康徽标（StatusBadge：已连接 success、连接中/重连中 info、已被顶替 warning、凭据无效/失败 danger、已停止 neutral，detail 作为说明文字）、最近收到消息时间（lastEventAt）、启用开关、连接 / 断开、编辑、删除（确认对话框；删除会解除它的所有群绑定，要写明）。
- 「新建连接」对话框：
  - 平台：飞书 / 企业微信（`devFake` 为 true 时多一个「测试平台」）。
  - 名称。
  - 凭据：飞书 App ID、App Secret；企业微信 Bot ID、Secret。**这里只选密钥名**：下拉列出本公司已有的密钥名（`GET /secrets`），也可以输入新名字；旁边链接「去密钥页设置值」。默认建议名：`FEISHU_APP_ID`、`FEISHU_APP_SECRET`、`WECOM_BOT_ID`、`WECOM_BOT_SECRET`。不在这里收密钥的值。
  - 飞书：收哪些消息（只收 @机器人 的消息〔默认〕/ 群里所有人的消息〔需要「获取群组中所有消息」权限〕）；域名（飞书 / Lark 国际版〔实验性〕）。企业微信不显示这一项，并写明「企业微信只能收到 @机器人 的消息」。
- 每条连接可以展开「配置向导」：按设计文档 1.1 / 1.2 节的步骤做成勾选清单（只在本地记勾选状态即可，用 localStorage，读写包 try/catch），权限名可一键复制（飞书：`im:message.group_at_msg:readonly`、`im:message:send_as_bot`、`im:chat.members:read`、可选 `im:message.group_msg`）。飞书第 4 步要强调「先在这里点连接、看到已连接，再去开放平台保存『使用长连接接收事件』」。
- 页面上必须清楚写出的限制（用 InlineAlert 或说明文字，别藏起来）：
  - 飞书拉**外部客户群**需要在应用版本里打开「允许机器人被添加到外部群中使用」，前提是企业 / 团队认证或个人实名认证。
  - 企业微信的智能机器人**只能加入企业内部群**，外部客户群目前官方不支持；客户需要先成为你企业微信里的成员。
  - 同一个飞书应用 / 企业微信机器人**只能在一处启用**（桌面版或服务器版二选一）。
  - 桌面版关着时收不到群消息（飞书约 7 小时内会重推，企业微信可能直接丢）；要长期对客户开放，建议用服务器版常驻。

### 3. 房间里的「群聊」
在 `RoomDetails` 加一个「群聊」标签页（和 行动项 / 任务 / 进度 并列），有待确认外发时标签上显示数量。
- **没绑定**：选一条已启用的连接 → 「生成绑定码」→ 大字显示 6 位码和说明「在群里 @机器人 发送：绑定 123456」，显示剩余有效时间（10 分钟），可复制整句；收到 `bridge:binding` 后切到已绑定视图。没有可用连接时引导去 `/bridge`。
- **已绑定**：平台 + 群 id（chatName 有就显示）+ 连接健康徽标；状态 active / broken（broken 时显示 lastError 和「已处理，恢复」按钮）；
  - 策略：往群里发什么（对外摘要〔默认，推荐〕/ 收敛陈述原文 / 讨论直播〔岗位发言合并转发，内部讨论会被客户看到，要有警示〕）；发出前要我确认（approval；直播模式下不可用并说明）；房间空闲时收到消息（记为留言，开始讨论时带上〔默认〕/ 自动开一轮讨论 + 每天最多几轮）。
  - 群里的人：从本房间消息里 `senderType === 'guest'` 的 `origin.externalUserId` + `senderName` 汇总出发言人列表，每人可以设别名（aliases）、标记「这是我本人」（ownerUserIds，之后他的发言记为「你」）。
  - 解绑（确认对话框，写明待发的消息会作废）。
- **外发**：`pending_approval` 的项做成卡片（类型：对外摘要 / 收敛陈述；时间），正文可编辑（Textarea），「发出」「丢弃」；`failed` 显示错误和「重试」；`sent` / `discarded` 折叠成历史列表。回执（ack）和绑定说明（notice）是自动发的，在历史里能看到即可。

### 4. 讨论区
- `RoomPage` 的 `MessageBubble` 给 `senderType === 'guest'` 做独立样式：头像用发言人名字首字，配色和岗位区分（用现有 token，比如 info 系），名字直接用 senderName（已经是「客户·王总」或「同事·李四」），旁边一个小标签显示来源平台（飞书 / 企业微信）。
- 房间已绑定群时，房间头部显示一个小标识「已接入飞书群」（带连接健康圆点；broken 时 warning）。
- 收到 `bridge:inbound` 且 state 为 `queued` 时，用壳层 Toast 提示「客户·王总 在群里留言了，开始讨论时会带上」；`started` 时提示「群里的留言自动开了一轮讨论」。

## 验证

- `npm run typecheck -w @roundtable/web`、`npm test -w @roundtable/web`（沙箱里报 EPERM 就跑单个 `node --import tsx --test tests/bridge.test.ts`）、`npm run build -w @roundtable/web`。
- 新增 `tests/bridge.test.ts`：store 的事件合并（health、binding、outbox 新增与状态变化、切公司重置）、approve 带编辑文本、错误描述。
- **跑起来截图自查**：`npm run build -w @roundtable/web` 后用 `ROUNDTABLE_DEV_FAKE_BRIDGE=1 npx tsx packages/server/bin/roundtable-server.ts --mode desktop --host 127.0.0.1 --port 18794 --data-dir .tmp-data/v3u1 --web-dist packages/web/dist` 起服务（日志里有一次性登录地址）；建一条「测试平台」连接并启用、建房间、生成绑定码、用 `POST /api/companies/<cid>/bridge/connections/<id>/fake-inbound {"text":"绑定 <码>","chatId":"chat-1","senderId":"boss","internal":true}` 完成绑定，再注入几条客人消息（不同 senderId），开始讨论（没配模型时用设置页配 9router 或跳过这一步，用 `POST .../outbox` 相关流程验证外发卡片：可以把绑定的 approval 设为 required 后直接调后端无法生成摘要的话，至少截到待确认卡片为空、历史里有回执和说明）。用 Playwright（`npx -y playwright@1.63.0 screenshot --channel chrome ...`）截 `/bridge` 和房间「群聊」标签页、带客人消息的讨论区，1440 / 1024 / 390 三个宽度，浅色和深色。截图放 `.tmp-shots/v3u1/`（已在 .gitignore）。逐张看过，修掉错位、溢出、对比度问题。

## 约束

- 只改 `packages/web`；后端接口不够用时**停下来**在总结里说明，不要改 core / server。
- 遵守 `components/ui/README.md`；新组件少而精，优先复用。文案中文、短句、不用感叹号。
- 不要提交 `.tmp-data`、`.tmp-shots`；不要 `git commit`。
- 结束时六到十句中文总结：页面与组件清单、和设计文档的取舍、截图里发现并修掉的问题、还没做或需要后端支持的地方、测试与构建结果。
