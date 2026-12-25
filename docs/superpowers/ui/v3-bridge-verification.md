# V3-U1 群聊桥网页验收

2026-10-04，分支 `codex/V3-U1`。实现只涉及 `packages/web`，没有修改 core / server，没有提交 commit。

## 实现

- `/bridge`：连接管理、健康与最近收信时间、密钥名引用、飞书 / 企业微信向导、本地清单、权限复制、平台与部署限制。
- `RoomBridge`：绑定码与倒计时、绑定恢复、策略、别名与本人标记、待确认外发编辑、丢弃、失败重试、历史与解绑确认。
- `BridgeHealth`、`RoomDetails`、`RoomPage`：统一健康徽标、群聊标签待确认数量、群接入标识、客人消息样式、壳层留言 Toast。
- `stores/bridge.ts`：公司隔离、HTTP / WS 合并、并发更新保护；解绑事件同步作废待发项。

沿用方向 A 的灰蓝色令牌与 UI 契约。默认行为采用后端的摘要、需确认、空闲排队；策略集中保存，向导勾选只存本地。为保持 340px 详情栏可读，策略和发言人放在可展开区域，外发审批在前，历史默认折叠。

## 验证结果

- `npm run typecheck -w @roundtable/web`：通过。
- `npm test -w @roundtable/web`：114 项通过，其中新增 bridge store 测试 9 项。
- `npm run build -w @roundtable/web`：通过；Vite 提示主包约 565 kB，超过 500 kB 提示阈值。
- Playwright 1.63.0 + Chrome，隔离服务 `127.0.0.1:18794`，数据目录 `.tmp-data/v3u1`，启用 `ROUNDTABLE_DEV_FAKE_BRIDGE=1`。
- 真实假平台流程：网页新建 / 启用连接、网页生成绑定码、开发接口绑定、WS 自动更新绑定、不同客人留言、留言 Toast、别名保存及持久化、历史中的自动回执和绑定说明。浏览器无页面异常。
- 截图在仓库根目录 `.tmp-shots/v3u1/`，共 33 张：18 张主场景（三宽度 × 两主题 × 连接页 / 群聊 / 讨论区），6 张发言人设置，1 张绑定码，4 张移动端连接表单，4 张独立外发夹具。
- 已逐张检查截图，并复查修正后的客人消息内边距、实际姓名首字头像，以及绑定码刚生成时倒计时超过 10 分钟的问题；三个宽度均无整页横向溢出。

未配置模型，按 brief 允许的路径跳过真实模型讨论，真实外发待确认列表为空；没有真实飞书 / 企业微信账号验收。`fixture-outbox-*` 是浏览器拦截响应的合成状态，用于检查待确认 / 失败卡片布局、数量标记，以及编辑后的 `approve.text` 提交与状态变化；它们不代表后端生成摘要或真实平台送达。现有后端接口满足实现，暂无需要修改后端的阻塞项。

## 复跑

先按 brief 构建并启动隔离服务，再运行：

```text
node packages/web/tests/bridge-browser-check.mjs <Playwright 1.63.0 的 index.mjs 绝对路径> <日志中的一次性登录地址>
```

脚本仅在 `.tmp-shots/v3u1/state.json` 缺失时使用登录地址，后续复用此隔离服务的会话。脚本会清理该测试服务里自己此前创建、以「客户协作测试 」开头的假平台连接；保留测试房间与截图供查看。截图、数据和会话文件均被 git 忽略。

界面复查参考：[Web Interface Guidelines](https://raw.githubusercontent.com/vercel-labs/web-interface-guidelines/main/command.md)，以及本仓 `src/components/ui/README.md`。
