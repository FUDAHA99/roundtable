# V2-U1a：UI 重设计第一步 —— 设计令牌与基础组件层（方向 A「冷静协作台」）

你在 roundtable 单仓的一个 git worktree 里工作（分支 `codex/V2-U1a`，从 `v2/ui` 切出），依赖已装好。你有完整的本机权限：可以跑 `npm`、起服务、用 Playwright 截图、查看图片。

## 先读（按顺序）

1. `docs/superpowers/ui/design-direction.md` —— 已选定 **方向 A「冷静协作台」**。A 的两张令牌表（色板、字体/尺寸/表面）、组件清单、实施拆分，就是你这次的规格。B、C 不做。
2. `docs/superpowers/ui/current-ui-audit.md` —— 现状问题与位置，尤其「组件契约缺口」「中文排版」「十个问题」。
3. `docs/superpowers/ui/skills-survey.md` 的「下一次怎么用」—— 你装好的三个技能：`frontend-design`（先定意图与令牌再动手、最后对照 brief 自我批评）、`web-design-guidelines`（做完后对改动文件跑一遍审查）、`ui-ux-pro-max`（只在具体细节拿不准时查，不照搬落地页结构）。**请真的用它们**，而不是凭印象写。
4. 代码：`packages/web/src/styles/tokens.css`、`components/Toast.tsx` + `.module.css`、`components/RoomDetails.tsx`（标签页的键盘行为是现成的完整实现，抽出来复用）、`components/Layout.module.css`、`pages/KnowledgePage.tsx`（看现有页面是怎么写按钮/徽标/空态的，这次不改页面）。

## 这一步的范围：只做“地基”，不重排页面

实施拆分里的 **工作包 1「令牌与基础契约」**（外加一个样式总览页和主题开关）。页面重排（侧栏、资源页、房间/审阅）是后面三个并行任务的事，它们会消费你这里定义的组件和令牌，所以你的输出要**稳定、够用、文档齐全**。

### 1. `styles/tokens.css` 重写为方向 A

- 按 design-direction.md 的 A 表写全：bg / surface / surface-raised / surface-inset / text / muted / disabled-text / border / control-border / hover / pressed / accent(+hover/pressed) / on-accent / accent-soft / focus / info、warning、success、danger（各含 -soft）/ danger-hover、danger-pressed / overlay / diff-add、diff-remove；浅色 `:root`，深色同时支持 `@media (prefers-color-scheme: dark)` 下的 `:root:not([data-theme='light'])` 和显式 `:root[data-theme='dark']`（现有两份重复的写法可以用一个共享的自定义属性块 + 两处选择器解决，别再抄两遍）。
- 字体：`--font-ui`、`--font-mono` 按 A 表；字号/行高用成对令牌（`--type-caption`、`--type-meta`、`--type-ui`、`--type-body`、`--type-section`、`--type-title`、`--type-display`、`--type-code`，每个配 `--leading-*`）；字重 `--weight-regular/medium/strong`。
- 间距 `--space-1…8`（4/8/12/16/24/32/40/48）、圆角 `--radius-sm/md/lg`（4/6/10）、控件高度 `--control-sm/md`（32/36）、行高 `--row`（44）、布局 `--sidebar-width`（224）/`--details-width`（340）/`--page-gutter`（24）/`--panel-padding`（16）；阴影只有 `--shadow-popover`、`--shadow-dialog`（面板无阴影）；动效 `--motion-feedback/popover/dialog`（100/140/180ms）+ `--ease`；`--ring`（2px）/`--ring-offset`；z-index 阶 `--z-sticky/drawer/popover/dialog/toast`。
- **兼容别名必须保留**：现有 `--color-bg / --color-surface / --color-text / --color-muted / --color-border / --color-accent / --color-on-accent / --color-accent-soft / --color-danger / --color-success / --space-1…6 / --font-sm/md/lg/xl / --radius-sm/md/lg` 这些名字在全站的 `.module.css` 里到处用，重写后要么直接沿用这些名字，要么用 `--color-bg: var(--bg)` 这类别名指向新值，使**所有现有页面不改一行也能正常显示**（颜色会变，布局不能坏）。写一个测试扫描 `src/**/*.module.css` 用到的所有 `var(--xxx)`，断言每个都在 tokens.css 里有定义。
- 基础元素样式：去掉 `button:hover { filter: brightness(.96) }` 这种整体压暗；按钮基础态 = 次按钮契约（surface 底、control-border、hover/pressed 用中性底）；输入/选择/文本域用 surface-inset 底 + control-border + 焦点 ring；`:focus-visible` 用 `--focus` + `--ring`；`prefers-reduced-motion` 下位移/缩放动效归零；加一个全局 `.tabular` 工具类（`font-variant-numeric: tabular-nums`）。`index.html` 的 `theme-color` 改成随主题（两条 `<meta name="theme-color" media="(prefers-color-scheme: …)">`）。

### 2. 主题开关 `stores/theme.ts`

`rt.theme` ∈ `system | light | dark` 存 localStorage，启动时（`main.tsx` 之前或里面）同步把 `data-theme` 写到 `<html>`（避免闪一下），提供 `useThemeStore` 和 `setTheme`。暂时只在样式总览页放一个分段控件（三选一），设置页/侧栏的入口由后面的任务接。

### 3. 基础组件 `components/ui/`

每个组件一个文件 + `.module.css`，从 `components/ui/index.ts` 统一导出。API 保持小、原生优先（原生 `button / input / select / dialog`），不自造下拉。契约按 design-direction.md 的「最小组件清单」：

| 组件 | 要点 |
| --- | --- |
| `Button` | `variant: 'primary' \| 'secondary' \| 'danger' \| 'ghost'`，`size: 'sm' \| 'md'`（32/36），`busy`（保留宽度、显示进行中文案或旋转图标、`aria-busy`），`icon?`（左侧 16px 图标），透传原生属性；禁用用专用前景不用整体 opacity |
| `IconButton` | 纯图标按钮，必填 `label`（作 `aria-label` 和 `title`），尺寸同上 |
| `Field` | `label / hint / error / required / htmlFor`；自动生成 id 并用 `aria-describedby` 把 hint、error 关联到子控件；`error` 时控件边框用 danger |
| `Input` / `Textarea` / `Select` | 带样式的原生控件；`Input` 对 `type=url/path-like` 给 `spellCheck={false}`；`Select` 自绘下拉箭头（内联 SVG 背景），深色可读 |
| `Checkbox` / `Switch` | 整条 label 可点；`Switch` 用 `role="switch"` 的 checkbox 实现，Space 可切，`aria-checked` 正确 |
| `StatusBadge` | `tone: 'neutral' \| 'info' \| 'warning' \| 'success' \| 'danger'`，13px/20px，4px 圆角，可带小圆点；导出一个 `taskStatusTone(status)` 映射（queued/running→info，needs_input/needs_review→warning，merged/done→success，failed→danger，其余 neutral；把现有 `executor/types` 的任务状态都覆盖到） |
| `Panel` | 面板容器：surface 底、1px border、`--radius-md`、`--panel-padding`、无阴影；可选 `title` / `actions` 头部 |
| `PageHeader` | 20px 标题 + 13px 说明 + 右侧动作区；窄屏折行不丢标题 |
| `EmptyState` | 页级 / 面板级两档（`size`），标题 + 原因 + 下一步动作 |
| `InlineAlert` | `tone` 同徽标；`role="alert"`（danger）或 `status`；可带操作按钮（如重试） |
| `Tabs` | 把 `RoomDetails.tsx` 现有的 roving tabindex / 方向键 / Home / End 行为抽成通用组件（`tabs: {id,label}[]`，受控 `value/onChange`，`panelId` 约定），键盘逻辑抽成纯函数 `nextTabIndex(current, key, count)` 并写测试 |
| `Toast` | 升级现有 `components/Toast.tsx`：新增 `tone?: 'success' \| 'error' \| 'info'`；**未传 tone 时如果 `message instanceof Error` 自动按 error**（修掉“错误显示成功勾号”的 bug，调用方不用改）；error 不自动消失、鼠标悬停/焦点停留时不消失；符号随 tone；位置和 `--z-toast` |
| `Dialog` | 原生 `<dialog>` 包装：`open/onClose`、标题、说明、初始焦点、Escape、关闭后焦点回到触发元素、`::backdrop` 用 `--overlay`、`--shadow-dialog`、`--radius-lg` |
| `Icon` | 一套内联 SVG（16/20px，1.5px 描边，`currentColor`，`aria-hidden`），至少：plus、minus、x、check、chevron-down/right/left、arrow-right、external、search、settings、refresh、play、pause、stop、trash、edit、copy、menu、more、info、alert、loader（旋转）、folder、link、key、plug、puzzle、calendar、users、user、book、home |

每个组件在文件顶部用中文注释写清用途和状态；`components/ui/README.md` 用中文列出每个组件的 props、何时用哪个、以及“页面迁移时的替换对照”（例如：页面里的 `className={styles.primary}` 按钮 → `<Button variant="primary">`；各页自写的 `.badge` → `StatusBadge`；`.muted` 提示段 → `InlineAlert` 或 `EmptyState`）。这份 README 是后面三个并行任务的依据，写具体。

### 4. 样式总览页 `pages/StyleguidePage.tsx`，路由 `/styleguide`

不进侧栏，只给人和截图用。内容：主题分段控件；色板（每个令牌一个色块 + 名字 + 值）；字体阶（每级用一段真实中文 + 数字 + 代码）；按钮矩阵（4 变体 × 2 尺寸 × 默认/hover 提示/禁用/busy）；表单示例（Field + Input/Textarea/Select/Checkbox/Switch，含 hint、error、required、disabled）；徽标全色；Panel/PageHeader/EmptyState（两档）/InlineAlert 全色；Tabs 示例；Toast 三种（按钮触发）；Dialog 示例（按钮触发）；图标墙（名字 + 16/20）；一张用 `.tabular` 的三行示例表。

### 5. 最小落地（证明组件能在真实页面里活）

只改两处：`components/Toast.tsx` 的升级（上面说了，所有调用方自动受益）；`components/RoomDetails.tsx` 改用新的 `Tabs`（行为一致）。其它页面**不要动**——那是后续任务的范围，动了会和它们冲突。

### 6. 自测与验收（你自己做完再交）

1. `npm run typecheck` 无输出；`npm -w @roundtable/web test` 全绿（新增：tokens 别名扫描、`nextTabIndex`、`taskStatusTone`、Toast 的 tone 推断）；`npm -w @roundtable/web run build` 成功。
2. 起服务看真机效果：`.tmp-data/ui` 已经给你放好了一份样例数据（两家公司、14 个岗位、一个房间）。
   ```
   npx tsx packages/server/bin/roundtable-server.ts --mode desktop --host 127.0.0.1 --port 18790 --data-dir .tmp-data/ui --web-dist packages/web/dist
   ```
   启动日志里有一次性登录地址 `http://127.0.0.1:18790/api/auth/local?token=…`（**18787 端口是别人在用的，不要碰**）。用 Playwright 登录并保存状态：
   ```
   npx -y playwright@1.63.0 screenshot --channel chrome --viewport-size=1440,900 --save-storage=.tmp-shots/state.json --wait-for-timeout=1500 "<登录地址>" .tmp-shots/login.png
   ```
   然后往 `state.json` 的 `origins[0].localStorage` 里加 `{"name":"rt.wizardDone","value":"1"}`（否则会被首启向导拦住），再用 `--load-storage=.tmp-shots/state.json` 配合 `--color-scheme=light|dark` 截 `/styleguide`（1440×900 和 1024×768，各两主题，开 `--full-page`）、`/team`、`/knowledge`、`/settings`、`/rooms/<房间id>`（从 `GET /api/companies/<id>/rooms` 拿；也可以用 playwright 技能里的其它方式）。截完**用你的看图能力逐张看**：对照 A 表核对颜色层级、文字可读性、焦点/禁用态是否正确；现有页面有没有因为令牌变化而坏掉（布局、对比度）。发现问题就改、再截。
   把 `.tmp-shots/` 加进 `.gitignore`。结束前把服务进程关掉。
3. 用 `web-design-guidelines` 对 `components/ui/**`、`tokens.css`、`StyleguidePage.tsx` 跑一遍审查，修掉你认同的问题，没修的写进总结。
4. 跑一遍 `frontend-design` 的自我批评：这套地基是不是只是“把灰卡换了个蓝”，还是真的建立了层级（表面三层、控件边界 vs 分隔线、三类按钮、五种语义）？

## 约束

- 只改 `packages/web`（含 `index.html`、`.gitignore`）。不改 server / core / desktop。不引入任何新依赖（图标用内联 SVG）。
- 中文注释与文案。不要 `git commit`。
- 不要给页面加 hero、渐变、发光、大圆角堆叠；不要下载字体。
- 结束时给五到八句总结：令牌/组件清单、测试数、截图里你看到并修掉的问题、还留着的问题、给后续三个页面任务的提醒（例如哪些现有 class 该替换成什么）。
