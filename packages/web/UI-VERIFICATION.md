# V2-U1a 验收记录

2026-10-01，方向 A「冷静协作台」。只修改 packages/web；保留开始时已有的 server 入口修改，不提交 git commit。截图与会话位于本包 `.tmp-shots/`，由本包 `.gitignore` 忽略，不向根目录添加产物。

## 自动检查

- `npm run typecheck`：core / server / web / desktop 全部通过，无 TypeScript 诊断；npm 自身仍提示仓库脚本的 `-ws` 单横线语法将弃用，未修改根脚本。
- `npm -w @roundtable/web test`：104 项通过，0 失败；新增 7 项，覆盖全 CSS Module 变量定义、兼容与排版令牌、Tabs 循环及空/单标签、core 任务状态完整映射、Toast 自动推断与显式覆盖。
- `npm -w @roundtable/web run build`：成功。总览页采用路由 lazy 拆分；主 JS 502.67kB（gzip 157.53kB），仍有 Vite 的 500kB 分包提示。进一步拆业务路由超出本次范围。
- `git diff --check -- packages/web`：无空白错误。

## 浏览器与截图

实际使用 Windows 本机 Chrome 154.0.8037.58、Playwright 1.63.0，服务仅用 127.0.0.1:18790，数据是 `.tmp-data/ui` 的副本；未使用 18787。用一次性登录地址保存会话，再写入 `rt.wizardDone=1`。本次不启动会议、不派发任务、不修改来源；设置页的只读执行者自动检测随页面正常运行。验收完成后已关闭本次服务，并确认 18790 不再监听。

`tests/ui-browser-check.mjs` 接收缓存中 `playwright/index.mjs` 的绝对路径；先按任务给的 screenshot 命令生成本包 `.tmp-shots/state.json`，再运行脚本。测试通过 8 组行为检查：

1. 1440×900 与 1024×768 的总览双主题，以及 team / knowledge / settings / rooms 双主题，共 12 张基础截图；document 无横向溢出。
2. 真实房间 Tabs 的左右键、Home / End、aria-selected 和 roving tabindex。
3. 显式浅色覆盖系统深色、显式深色覆盖系统浅色、刷新持久化、恢复系统实时跟随、theme-color。
4. 四种按钮 × 两尺寸：真实高度 32/36、busy 宽度不变、禁用 opacity=1、双主题 hover 与 pressed 计算色值匹配 A 表。
5. Field 的 label、hint/error 关联、aria-invalid、spellcheck、2px 焦点；Switch 的 32×20 外观与 Space/aria-checked。
6. Dialog 初始焦点、首尾循环、Escape 与焦点回到触发按钮。
7. Error Toast 10 秒后仍在；成功 Toast 鼠标 / 焦点停留 5 秒不关闭，离开 3.6 秒后关闭（Playwright 时钟控制）。
8. prefers-reduced-motion 停止 loader 旋转。

额外 6 张截图是按钮浅/深、错误字段焦点、Dialog 浅/深、错误 Toast。18 张验收图和登录图均已逐张查看；`browser-results.json` 记录最终 8 组检查与零 pageerror。截图等待页面数据稳定，设置页等自动检测完成后再截。

### 视觉检查中修正

- `src/components/ui/Switch.module.css:2`：全局 checkbox 16px 规则曾压过 Switch，截图呈圆点；增加 role 选择器优先级，补尺寸断言，禁用选中也使用 inset 底。
- `src/components/ui/Field.module.css:1`：双列表单曾把短 Select 拉高到相邻 Textarea 的高度；用 align-content:start 保持控件自然高度。
- `src/components/ui/Dialog.tsx:23`：Chrome 原生模态在边界 Tab 可将焦点交给浏览器；补首尾循环并验证返回焦点。
- 页面整体：浅色输入边界清晰，深色浮层明显高于主面板；按钮主/次/危险可区分，禁用不把整块内容透明化，房间三栏和资源页结构保持。团队旧岗位卡是 button，因此也得到更明确的控件边框。

## web-design-guidelines 审查

已读取技能文件，并在本轮实时读取 [上游检查清单](https://raw.githubusercontent.com/vercel-labs/web-interface-guidelines/main/command.md)，审查范围为 `src/components/ui/**`、`src/styles/tokens.css`、`src/pages/StyleguidePage.tsx` 及其 CSS；额外核对 Toast 与 RoomDetails 接入。

- `src/components/ui/Field.tsx:10`：通过；id 与提示/错误关联，原 describedby 保留，必填同时有可见文本与原生属性。
- `src/components/ui/IconButton.tsx:7`、`src/components/ui/Icon.tsx:35`：通过；纯图标按钮必填名称，装饰 SVG 不重复朗读。
- `src/components/ui/Tabs.tsx:18`：通过；使用原生按钮、完整键盘逻辑和外部 panel 命名契约。
- `src/components/ui/Dialog.tsx:23`：首尾焦点问题已修；模态标题、说明、Escape、初始焦点、关闭返回、滚动边界通过。
- `src/styles/tokens.css:138`、`src/components/ui/Icon.module.css:4`：通过；可见焦点和减少动态覆盖，无整体 brightness、无 transition:all。
- `src/pages/StyleguidePage.tsx:67`：通过；字段均具标签、自然语言或路径语义；可编辑文本字段指定 name 和 autocomplete，演示不提交业务数据，不引入离开保护。
- `src/components/Toast.tsx:13`：通过；错误语义与常驻、鼠标/焦点暂停、关闭按钮与安全区。
- 媒体资源、SSR hydration、手势拖动不适用；中文不机械套用英文 Title Case 和 `&`；本地交互演示不强制把每项状态写进 URL。

本次审查范围未留待修的阻塞问题；没有做屏幕阅读器读屏、macOS 中文字体回退、真实 Electron 客户端和 Windows 125% 缩放验收，不能将 Chrome 截图等同这些平台验证。

## frontend-design 自我批评与交接

本轮按技能先核对产品意图，再定令牌/组件，最后对照截图。A 的实质层级已经落到实现：输入内嵌、主内容普通表面、临时决策浮层；control-border 与 border 区分；主/次/危险动作和轻量 ghost 有独立反馈；五种语义既有文字又有色彩。浅色 surface 和 raised 同为白色是规格要求，浮层靠遮罩、边框和有限阴影区分；不额外造第四层卡片或装饰蓝块。

这一步还没有完成整站信息架构：旧页面仍保留 11px 元信息、独立页头尺寸与部分硬编码状态色，例如 `src/pages/TeamPage.module.css:28`、`src/components/TasksPanel.module.css:13`、`src/pages/PluginsPage.module.css:11`，由后续页面任务迁移。普通字符串错误不能可靠推断，已经 describeError 成字符串的调用方迁移时必须显式传 tone=error。原生模态 top layer 高于全局 Toast，模态内错误用 InlineAlert，成功后关闭 Dialog 再发 Toast。

ui-ux-pro-max 实际查询 `modal initial focus return --domain ux`，仅焦点可见性命中、另一条分包结果偏题；缩窄为 `modal focus trap restore --stack react` 后命中焦点约束与归还，采纳原则，未升级 React、未套用落地页结构。

后续三组任务以 [组件 README](src/components/ui/README.md) 为契约：主壳消费布局令牌；资源页将 `.primary`、`.badge`、零散表单替换为 Button / StatusBadge / Field；讨论与审阅保留 IME 和业务状态，用 Tabs 与语义反馈，diff 保留 +/- 和正常正文色。发现共享缺口集中修改基础组件，不各自复制样式。
