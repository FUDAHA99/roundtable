# V2-U1e：UI 重设计合流修补（三支并行任务之间的接缝）

你在 roundtable 单仓的一个 git worktree 里工作（分支 `codex/V2-U1e`，从 `v2/ui` 切出），依赖已装好，有完整本机权限（npm、起服务、Playwright 截图、看图）。

## 背景

U1a（令牌 + `components/ui`）、U1b（主壳 `HomePage` / `Layout.module.css` / `components/shell`）、U1c（资源页）、U1d（讨论室 / 详情 / 审阅）已全部合入 `v2/ui`。U1b、U1c、U1d 是**并行**做的，彼此靠约定接口，合并后一个四视角审查工作流找出了下面这些接缝问题。你的任务：把它们修掉，不做新的视觉改动。规格仍是 `docs/superpowers/ui/design-direction.md`（方向 A）和 `packages/web/src/components/ui/README.md`。

## 必修（审查已逐条核实）

1. **审阅关闭后焦点掉到 body，详情面板状态被重置（高）** —— `pages/HomePage.tsx` 现在在 `reviewTask` 存在时**不渲染**右侧 `<aside id="room-details">`（约第 241 行 `{roomId && !reviewTask && <aside …>}`），而 `components/ReviewPanel.tsx` 第 56–61 行记录打开时的 `document.activeElement`（任务行里的「审阅」按钮）并在卸载时 `trigger.isConnected && trigger.focus()`——按钮已随 aside 卸载，恢复失败；同时 `RoomDetails`（`key={room.id}`）重挂载，当前标签页、展开态全部丢失。修法：审阅期间**保持 aside 挂载但隐藏**（`hidden` + `inert`，和 `.roomView` 用 `hidden={Boolean(reviewTask)}` 的做法一致；注意 ≥1200px 的三栏 grid 要在审阅时把该列收成 0 宽，不能留空白列），这样 RoomDetails 状态和触发按钮都还在，ReviewPanel 现有的焦点归还逻辑自然生效。验证：键盘打开审阅 → 关闭 → 焦点回到「审阅」按钮；合并 / 丢弃后同样有合理焦点落点（任务行或面板标题）。
2. **「详情」切换按钮两头都做了一半** —— `HomePage.tsx` 约第 237 行在 769–1199px 渲染一条独占一行的 `.detailsToggle` 条（`Layout.module.css` 约第 52 行，带 border-bottom），紧贴着 `RoomPage` 工具栏的 border-bottom，出现双层页头；而 `pages/RoomPage.tsx` 第 18 行有 `detailsToggle?: ReactNode` 插槽、第 204–205 行在 `.toolbarActions` 里留了位置但永远为空；`useShell()`（`components/shell/ShellContext.tsx`）没有任何消费者。修法：`HomePage` 把按钮作为 prop 传进 `RoomPage` 的插槽（`<Button size="sm" icon={<Icon name="menu" />} aria-expanded aria-controls="room-details" onClick={toggleDetails}>详情</Button>`，仅 `!mobile && !detailsDocked && !reviewTask` 时），删掉那条独占的 `.detailsToggle` 条和它的 CSS，删掉再也用不到的 `hasOwnToggle`。
3. **RoomDetails 自己渲染的 Toast 在抽屉里被藏住** —— `components/RoomDetails.tsx` 第 22–25 / 60 行有本地 toast state 和 `<Toast>`；`ProgressPanel.tsx` 第 41–42 行生成摘要后先 `focusMessage(...)` 再 `onToast('进度摘要已发布到讨论室')`，而 `HomePage.tsx` 约第 76 行在消息聚焦时 `closeDrawers()`，1199px 以下 aside 变成 `display:none` + `inert`，Toast 整个生命周期不可见。修法：去掉 RoomDetails 的本地 Toast，给 RoomDetails 加 `onToast(message: unknown, tone?: ToastTone)` prop，由 `HomePage` 传自己已有的 `onToast`（约第 60 行），RoomDetails 原样转给 ActionItemsPanel / TasksPanel / ProgressPanel。全应用只剩 HomePage 一个 Toast 实例（README 的「一次显示一个」）。
4. **团队页选中卡片盖掉了焦点环** —— `pages/TeamPage.module.css` 约第 14 行 `.card.selected { outline: 1px solid var(--accent); outline-offset: -1px }` 特异性高于全局 `:focus-visible`，选中卡聚焦时看不出焦点。改用 `box-shadow: inset 0 0 0 1px var(--accent)` 或 `border-color` 表示选中，保留焦点环。
5. **侧栏房间状态只有颜色** —— `HomePage.tsx` 约第 214 行 `<span className={styles.statusDot} aria-label=… title=… />` 是空的 generic span，`aria-label` 无效。改成 `role="img"` + `aria-label`，或者在旁边加 `.srOnly` 文字（`Layout.module.css` 已有 `.srOnly`）。
6. **讨论室错误条没用套件** —— `pages/RoomPage.tsx` 约第 222–225 行三处 `.error` div + 手写「×」按钮 / 重试按钮；同一个头部里 `modelError` 已经是 `InlineAlert`。全部改成 `<InlineAlert tone="danger" actions={<><Button size="sm">重试</Button><IconButton label="关闭错误提示" size="sm" variant="ghost"><Icon name="x" /></IconButton></>}>`（HomePage 第 188 行就是这么写的）。`notice` 用 `InlineAlert tone="info"`。
7. **原生 checkbox 没换套件** —— `components/TasksPanel.tsx` 约第 192 行（人工待办完成）、`components/ActionItemsPanel.tsx` 约第 124 行（选中行动项）和第 142 行（需要的密钥）用的是裸 `<input type="checkbox">`，换成 `<Checkbox label=… />`（可传 `aria-label`）。
8. **SetupPage 被改回了裸表单** —— 合并前 `pages/SetupPage.tsx` 是 `return <WizardPage />`（服务器模式首次访问 /setup 直接进五步向导，第 0 步设密码），U1c 改成了 `<AuthForm setup />`，设完密码跳 `/` 再被 loader 弹回向导，体验倒退。恢复 `return <WizardPage />`（向导第 0 步在需要密码时已经渲染 PasswordForm）。
9. **AuthForm 丢了 autoFocus** —— `components/AuthForm.tsx` 约第 55 行的密码 `<Input>` 加回 `autoFocus`（影响 /login、/setup、向导第 0 步）。
10. **AuthForm 错误显示两遍且文案不对** —— 第 54 行 `Field error={error}` 已经 `role="alert"` 显示真实错误，第 57 行又加了一条固定文案的 `InlineAlert`「登录未完成，请检查密码后重试。」——setup 模式下不是登录、429 限流分支（第 44–48 行有倒计时文案）也被它误导。删掉这条 InlineAlert，只留 Field 的错误。

11. **390px 宽度下房间头部右上角有一个空白方块按钮** —— 截图里 `RoomPage` 工具栏的「更多」菜单按钮（≤768 时折叠控制按钮用的 `IconButton more`）渲染成一个没有图标的空框，检查是不是 `Icon name="more"` 没传进去或被 CSS 隐藏；同时移动端顶部栏已经显示了房间标题，`RoomPage` 的 h1 在 ≤768 下再显示一遍属于重复（合并前的 CSS 在 768 以下是隐藏 h1 的），恢复为只在移动头部显示标题，状态徽标和议题保留。

## 顺手修（审查提出、尚未逐条核实，你核实属实再改）

- 状态颜色不一致：侧栏房间状态点 `running → success（绿）`，而讨论室头部 `StatusBadge` 对 running 用 `info（蓝）`。统一为 design-direction 的约定：running / converging / extracting → info，paused → warning，idle / ended → neutral；改 `Layout.module.css` 的 `.running` 等。
- `RoomPage.tsx` 顶部自带一份 `statusLabels` 表，和 `api/types.ts` 的 `statusLabels` 不一致（文案不同）。删掉本地表，统一用共享的；房间头部的「本轮已结束」等文案如需区别，只在一处定义。
- `RoomPage` 的房间不存在 / 加载失败状态、`ReviewPanel` 的「不可审阅 / 加载中 / diff 出错 + 重试」块还用本地 `.empty` 样式，改成 `EmptyState`（面板级）/ `InlineAlert`。
- `ActionItemsPanel` / `TasksPanel` / `ProgressPanel` / `RoomDetails` / `KnowledgeReferences` 里用 `<p className={styles.error}>` 裸显示的错误改 `InlineAlert tone="danger"`；`TasksPanel` 手写的 `.notice` 信息条改 `InlineAlert tone="info"`。
- `ActionItemsPanel` 里把 `Select` 包在自己的 `<label className={styles.field}>` 中，而旁边已用 `Field`——统一成 `Field`。
- 页面 CSS 里有把 secondary `Button` 的边框和背景抹掉来假装 ghost 的写法，改成直接用 `variant="ghost"`。

## 自测与验收

1. `npm run typecheck`、`npm -w @roundtable/web test`、`npm -w @roundtable/web run build` 全过；给 1 和 3 补测试或至少在浏览器检查脚本里验证（焦点归还、Toast 可见）。
2. 起服务看真机：`.tmp-data/ui` 里是一份**有内容**的样例（第二家公司 `e34d2c86c26d` 的房间 `103e5a9d-be76-4f37-9cfc-9dbe3b51e2a9` 有 12 条发言、5 条行动项、5 个状态各异的任务；待审阅任务 `ui-task-1` 指向 `F:/roundtable/.tmp-data/ui-rich/review-tree` 的真实 diff，只读）：
   ```
   npx tsx packages/server/bin/roundtable-server.ts --mode desktop --host 127.0.0.1 --port 18794 --data-dir .tmp-data/ui --web-dist packages/web/dist
   ```
   登录地址在启动日志里（一次性 token）。**18787 / 18790 是别人在用的端口，不要碰。** Playwright 登录保存状态，往 localStorage 加 `rt.wizardDone=1`、`rt.companyId=e34d2c86c26d`，截 `/rooms/<id>` 在 1440×900、1024×768、390×844 浅深两主题，重点看：1024 下工具栏右侧的「详情」按钮（不再有独立一条）、打开审阅后右栏消失且 diff 占满、关闭审阅后详情面板还在原来的标签页；`/team` 选中卡 + 键盘焦点；`/login`（新上下文）光标在密码框里。截完**看图**，不满意就改。
3. 用 `web-design-guidelines` 对你改动的文件过一遍；关掉服务进程。

## 约束

- 这是修补任务：不要重排布局、不要改令牌、不要动 `components/ui/*`（缺口写进总结）。不改 store 逻辑与接口调用；不引入依赖；不改 server / core。
- 中文注释与文案。不要 `git commit`。
- 结束时五到八句总结：十条必修各自怎么改的、顺手修里哪些核实属实并改了、哪些你认为不成立（说理由）、测试数、截图里看到的剩余问题。
