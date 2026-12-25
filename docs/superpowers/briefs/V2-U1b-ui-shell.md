# V2-U1b：UI 重设计 —— 主壳与导航（方向 A「冷静协作台」，工作包 2A）

你在 roundtable 单仓的一个 git worktree 里工作（分支 `codex/V2-U1b`，从 `v2/ui` 切出），依赖已装好，有完整本机权限（可以跑 npm、起服务、Playwright 截图、看图）。

## 先读

1. `docs/superpowers/ui/design-direction.md` —— 只看 A 方向、「推荐方向的导航结构」「实施拆分」两节。
2. `docs/superpowers/ui/current-ui-audit.md` —— 「布局与导航」「响应式与运行验证边界」「十个问题」里的 1、2、6、10。
3. **`packages/web/src/components/ui/README.md`** —— 上一步（U1a）做好的令牌与基础组件，你只能消费它们，不能改它们（见约束）。`/styleguide` 路由能看到全部组件。
4. 代码：`pages/HomePage.tsx`（整个壳都在这一个文件里，含 `WelcomePage`）、`components/Layout.module.css`、`app/router.tsx`、`stores/theme.ts`、`stores/company.ts`、`stores/tasks.ts`（看每个房间的任务状态能不能便宜地拿到待处理计数）。
5. 技能：`frontend-design` 先定意图再动手、结束前自我批评；`web-design-guidelines` 做完对改动文件审查一遍（重点：焦点、抽屉、键盘、断点）。

## 你负责的文件（别越界）

`pages/HomePage.tsx`、`components/Layout.module.css`、`app/router.tsx`、`pages/HomePage` 里的 `WelcomePage`、新建的 `components/shell/*`（如果你想把侧栏拆出去）、`index.html`（如需）。**不要改** `components/ui/*`、`styles/tokens.css`（缺什么写进总结，由人补）、`pages/RoomPage*`、`components/Room*/Tasks*/Review*/ActionItems*/Progress*`（另一个任务在改）、其它 `pages/*`（另一个任务在改）。`pages/SettingsPage.tsx` 你只允许动一处：让它在新路由位置下正常渲染所需的最小改动（见下）。

## 目标

把「在哪家公司 → 在处理哪件事 → 管理什么资源 → 应用级设置」分开，让主工作区（尤其审阅 diff）拿到最大宽度。

### 侧栏（224px，`--sidebar-width`）

从上到下：

1. **公司区**：当前公司名（粗，长名省略）+ 切换控件（可以继续用原生 `select`，但要套新样式；列表末尾「管理公司…」跳 `/companies`）。切换公司后的导航逻辑保持现状（在 `/plugins` 停留，否则回 `/`）。
2. **房间区**：标题「房间」+ 计数 + 「新建房间」（`Button` primary sm 或 ghost + `Icon plus`）；房间列表可独立滚动；每项：状态点（沿用 `statusLabels`，颜色改用语义令牌：running→success、paused→warning、converging/extracting→info、ended/idle→neutral）、标题、时间；**如果**该房间的任务在 `useTasksStore` 里已加载且有 `needs_input` / `needs_review` 状态，右侧显示一个小 `StatusBadge`（warning，文字「待回答」/「待审阅」或数字）——没加载就不显示，不要为此新增接口或轮询。删除按钮改 `IconButton`（hover / focus-within 可见，触屏常显，行为不变）。
3. **公司**分组（小标题 12px muted）：团队、知识库、工作流、公司档案。
4. **连接与权限**分组：密钥、工具（MCP）。
5. **底部·应用**：插件、设置；一行状态：连接状态点 + 文字（沿用 `connection`）、主题分段控件（系统 / 浅 / 深，用 `useThemeStore`，图标或文字都行，必须有 `aria-label`）、退出登录（ghost 按钮或放进一个「…」菜单）。

导航项统一：左侧 16px `Icon`（home/users/book/calendar/… 自选合适的）+ 文字，36px 高，当前项 `accent-soft` 底 + accent 文字，hover 用 `--hover`。去掉现在每行右侧的「→」「↗」字符。

### 顶部

删掉现在 76px 的全局 header（品牌、说明、连接、退出都已在侧栏安置）。`≤768` 的 `mobileHeader` 保留并重做：菜单按钮（`IconButton menu`）+ 当前标题 + 房间页的「详情」按钮；标题的 pathname→文字映射别再手写一串三元，用一个表（含 `/workflows` `/plugins` `/settings` `/companies`）。

### 主区与详情

- 列布局：`≥1200px` 三栏（224 / 1fr / 340 仅房间页）；`769–1199px` 两栏，房间详情变为右侧抽屉（默认收起，用一个固定在主区右上角的小按钮「详情」切换，或由房间工具栏调用——见下面的 ShellContext）；`≤768px` 侧栏与详情都是抽屉。把现在交错的 960 / 600 / 768 规则收敛成这三个状态，删掉多余的中间态。
- **审阅时**（`reviewTask` 存在）：无论宽度都不渲染房间详情栏，让 `ReviewPanel` 占满主区（它内部的文件树 + diff 由另一个任务重排，你只负责给它宽度）。
- 提供 `components/shell/ShellContext.tsx`：`useShell()` 返回 `{ detailsDocked: boolean; detailsOpen: boolean; toggleDetails(): void; openDrawer(name: 'rooms' | 'details'): void; closeDrawers(): void }`。房间页任务以后会用它在工具栏放「详情」按钮；你这边在 `!detailsDocked && roomId && !reviewTask` 时自己渲染一个默认的切换按钮（右上角、不遮住内容），将来房间页接了就可以把默认按钮关掉（给个 prop 或 context 字段 `hasOwnToggle`）。
- 抽屉的可访问性：打开时焦点进入抽屉第一个可聚焦元素、Escape 关闭、关闭后焦点回到触发按钮、背景 `aria-hidden`/`inert`（用 `inert` 属性即可）；遮罩用 `--overlay`。
- `WelcomePage` 用 `EmptyState`（页级）重做：标题、一句说明、主按钮「新建房间」、次链接「配置模型与执行者」；保留那个圆桌小图形也行，但别再是手写的 box-shadow 四点，用一段简洁内联 SVG。
- 全局错误条（`styles.error`）改 `InlineAlert tone="danger"` + 重试按钮。
- **Toast 语义**：`HomePage` 的 `toast` state 现在是 `string`，错误被 `describeError` 转成字符串后 Toast 推断不出 error，仍显示成功勾号。把 state 改成 `unknown`（或 `{ message: unknown; tone?: 'success' | 'error' | 'info' }`）直接传 Error 进去，或在 catch 里显式 `tone="error"`；`onToast` 回调类型随之放宽为 `(message: unknown, tone?) => void`——这个签名改动要和房间任务（U1d）一致：统一定为 `onToast(message: unknown, tone?: ToastTone)`。

### 设置页进壳

`/settings` 现在在 `HomePage` 之外，切过去整个壳消失。把 `settings` 路由移到 `HomePage` 的 children 里，让它在主区里渲染（公司切换、侧栏都还在，侧栏「设置」高亮）。`SettingsPage.tsx` 你只做最小改动：去掉它自己的「← 返回首页」链接和整页宽度包裹（如果它有），其余交给资源页任务。注意 `router.tsx` 的 `rootLoader` 对 `/settings` 的处理不要变。`/wizard`、`/login`、`/setup` 仍在壳外。

### 其它

- `document.title` 跟随当前页面 / 房间（`圆桌 · 团队`、`圆桌 · <房间名>`），放在壳里一个 effect 完成。
- 窄屏 `≤768` 的 `.discussion` 高度、`safe-area-inset` 逻辑保留且简化；移动端抽屉宽度 `min(90vw, 320px)`。

## 自测与验收

1. `npm run typecheck`、`npm -w @roundtable/web test`、`npm -w @roundtable/web run build` 全过。路由移动后 `tests/` 里若有依赖路由结构的测试要一起更新。
2. 起服务（`.tmp-data/ui` 已放好样例数据）：
   ```
   npx tsx packages/server/bin/roundtable-server.ts --mode desktop --host 127.0.0.1 --port 18791 --data-dir .tmp-data/ui --web-dist packages/web/dist
   ```
   登录地址在启动日志里（一次性 token）。**18787 / 18790 / 18792 / 18793 是别人在用的端口，不要碰。** Playwright（`npx -y playwright@1.63.0 screenshot --channel chrome`）登录后保存 `--save-storage=.tmp-shots/state.json`，往 `origins[0].localStorage` 加 `rt.wizardDone=1`，再截：`/`（空房间与有房间两种，第二家公司有一个房间）、`/rooms/<id>`、`/team`、`/settings`、`/workflows`，视口 1440×900、1200×800、1024×768、768×1024、390×844，浅深两主题。逐张**看图**：侧栏分组是否清楚、当前项是否明显、1024 下房间主区是否比以前宽、设置页是否在壳里、深色下分隔线与选中态是否可辨。不满意就改、再截。
3. 键盘走一遍（用 playwright 技能里能做交互的方式，或至少在代码层核对）：Tab 到「菜单」→ 打开抽屉 → 焦点在抽屉内 → Escape → 焦点回到按钮。
4. `web-design-guidelines` 审查你改的文件；`frontend-design` 自我批评：这是不是只是把链接换了位置，还是真的让「当前公司 / 当前房间 / 待处理」一眼可见？
5. 关掉服务进程；`.tmp-shots/` 已在 `.gitignore`。

## 约束

- 只改上面列的文件。不引入依赖。不改 server / core。
- 中文注释与文案。不要 `git commit`。
- 结束时五到八句总结：布局状态怎么定的、ShellContext 的最终签名、设置页进壳改了什么、截图里发现并修掉的问题、还留着的问题、对 `components/ui` 或令牌的缺口（精确到想要什么 prop / 什么令牌）。
