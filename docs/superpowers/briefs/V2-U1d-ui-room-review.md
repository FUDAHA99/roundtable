# V2-U1d：UI 重设计 —— 讨论室、任务与审阅（方向 A「冷静协作台」，工作包 2C）

你在 roundtable 单仓的一个 git worktree 里工作（分支 `codex/V2-U1d`，从 `v2/ui` 切出），依赖已装好，有完整本机权限（可以跑 npm、起服务、Playwright 截图、看图）。

## 先读

1. `docs/superpowers/ui/design-direction.md` —— A 方向的令牌表、「共同的辨识点是议题与执行结果始终保持关联」那段、组件清单、实施拆分 2C。
2. `docs/superpowers/ui/current-ui-audit.md` —— 「布局与导航」里关于审阅四个区争空间的分析、「中文排版」、「十个问题」里的 2、3、4、5、7、9、10。
3. **`packages/web/src/components/ui/README.md`** —— U1a 做好的令牌与基础组件，你只能消费，不能改（缺什么写进总结）。`/styleguide` 能看到全部组件。
4. 你负责的组件代码（见下）；`stores/discussion.ts`、`stores/tasks.ts`、`stores/summaries.ts`（只读，不改逻辑）；`packages/core/src/store/data-dir.ts` 与 `packages/core/src/executor/types.ts`（只为了解消息 / 任务的落盘格式，用来造截图用的样例数据，不改）。
5. 技能：`frontend-design`（这是产品最核心的屏幕，先想清楚层级：议题 → 发言流 → 需要我处理的事 → diff；结束前自我批评）、`web-design-guidelines`（审查改动文件，重点：对话框焦点、`role=log`、长文本、键盘）。

## 你负责的文件（别越界）

`pages/RoomPage.tsx` + `.module.css`、`components/RoomDetails*`、`components/ActionItemsPanel*`、`components/TasksPanel*`、`components/ProgressPanel*`、`components/ReviewPanel*`、`components/NewRoomDialog*`、`components/KnowledgeReferences*`、`components/Markdown.tsx`、`components/reviewDiff.ts`（如需）。**不要改** `components/ui/*`、`styles/tokens.css`、`pages/HomePage.tsx`、`components/Layout.module.css`、`app/router.tsx`（主壳任务在改：它会在审阅时隐藏房间详情栏、在 769–1199px 把详情做成抽屉，并提供 `components/shell/ShellContext.tsx` 的 `useShell()`——这个文件此刻还不存在，所以**你不要依赖它**，把「详情」切换按钮的位置留出来并在总结里说明接法）、其它 `pages/*`（资源页任务在改）。

## 目标

讨论室像一份正在进行的会议记录，而不是聊天气泡墙；右侧详情让「需要我处理的任务」一眼可见；审阅以 diff 为主体。

### 房间工具栏（`RoomPage` header）

- 第一行：房间标题 20px（`--type-title`）+ `StatusBadge`（状态 → tone：running→info（带小圆点）、paused→warning、converging/extracting→info、ended→neutral、idle→neutral）。
- 第二行：**议题**（现在是单行省略 + title 悬浮，要改）：默认显示两行（`-webkit-line-clamp: 2`），超出时右侧「展开」ghost 小按钮切换全文；`<p>` 保持可选中。
- 第三行（13px muted）：模式与预算（`主持人 · 最多 24 步`）、工作区（文件夹图标 + 目录名 + `git` 小徽标）、分隔用 `·`。
- 控制按钮区放第一行右侧：唯一一个 primary（开始 / 继续），其余 secondary sm；窄屏（≤768）折进「…」菜单的逻辑保留但用 `IconButton more`。
- 模型错误 `modelError` 用 `InlineAlert tone="danger"` 带「去设置页检查」链接；`notice` 用 `InlineAlert tone="info"`。
- 前情提要 `details.summary` 用 Panel 风格（左侧 3px accent 线），标题 13px，预览一行。

### 发言流（`.messages`）

- 正文 15px / 26px（`--type-body`）；元信息行（名字 14px medium、职位 13px muted、时间 12px muted）；头像 28px 圆角 6px，沿用 `personaColor`。
- 每条发言之间 20px；同一人连续发言可以合并元信息（可选，做了就说明）。
- 用户插话：右对齐改为**左对齐但有 accent-soft 底 + 「你」标签**（右对齐在宽屏上很难读），最大宽度 52em。
- 收敛陈述、主持人提问：左侧 3px 语义色线（accent / warning）+ 13px 标签，不加大块背景。
- 进度摘要 `digest`：Panel（info 线），标题行「进度摘要 · 时间」，动作「以此开下一轮」secondary sm。
- 系统消息 / 失败步骤：居中 13px muted，失败用 danger 文字 + alert 图标。
- 流式光标沿用；`回到底部` 按钮改 `Button secondary sm` + `--shadow-popover`。
- **Toast 语义（必须处理）**：`ActionItemsPanel` / `TasksPanel` / `ReviewPanel` / `ProgressPanel` 的 `onToast: (message: string) => void` 都先 `describeError` 再上抛，Toast 推断不出 error，失败仍显示成功勾号。把这些回调签名统一改成 `onToast(message: unknown, tone?: 'success' | 'error' | 'info')`，失败时直接传 `cause`（Error）或显式 `tone: 'error'`；`RoomDetails` 里的 toast state 改成 `unknown`。主壳任务（U1b）会把 `HomePage` 的 `setToast` 改成同一签名。
- 正文最大宽度 52em（`max-width: 52em`，在宽主区里左对齐而不是拉满），`Markdown` 里的代码块用 `--font-mono` 13px、`surface-inset` 底、1px border、可横向滚动；行内 code 同字体。

### 输入区（composer）

- `Textarea`（ui 组件）+ `Button primary` 发送（icon arrow-right）；label「补充想法」13px；提示行 12px muted；保留现有中文输入法 Enter 保护逻辑。

### 房间详情（`RoomDetails` + 三个面板）

- `Tabs` 已换成 ui 组件（U1a 做了），保持。标签上如有待处理计数（行动项数、待回答/待审阅任务数）显示小计数。
- 工作流横幅（`workflowRun` 那段）用 `InlineAlert tone="warning"`。
- 「房间设置」折叠区：Field + Input（工作区路径）+ 保存 secondary sm。
- **行动项面板**：每条行动项一行：优先级 `StatusBadge`（high→danger、medium→warning、low→neutral）、标题（可展开看 description / rationale）、负责岗位、执行者 `Select`（sm）、「加入任务」secondary sm；顶部「重新提取」ghost；空态 `EmptyState` 面板级。
- **任务面板**：执行任务每条一行：`StatusBadge`（用 `taskStatusTone`）、标题、执行者、时长 `.tabular`、增删统计（`+12 / -3` 用 success / danger 文字）；动作按钮按状态：审阅 primary sm（needs_review）、回答 primary sm（needs_input，打开现有回答框——改成 `Dialog`）、继续 / 重试 secondary sm、取消 danger ghost sm；`needs_input` 的问题列表用 `InlineAlert tone="warning"` 展示；人工待办一组同样是行；`RunEvents` 事件流 13px mono、`surface-inset` 底、最多 40vh 滚动。两个现有 `<dialog>`（继续 / 丢弃）换 `Dialog` 组件。
- **进度面板**：沿用数据，重排为一行一条（时间 `.tabular` + 文字），生成 / 刷新按钮 secondary sm。

### 审阅（`ReviewPanel`）

主壳任务会在审阅时隐藏右侧详情栏，所以你按「主区全宽」设计：

- 头部压缩到两行：第一行标题 20px + 「关闭审阅」secondary + 主要动作（合并 primary、丢弃 danger）**也放在头部右侧**（底部不再重复一排，窄屏可沉到底部）；第二行元信息：`StatusBadge`、执行者、时长、`+n / -m`、文件数、「无隔离」warning 徽标。
- Agent 总结：默认折叠成两行预览 + 「展开」，不要默认 `open` 占掉 43% 高度。失败原因 `InlineAlert danger`。事件流 `details` 保留。
- 主体：左 260px 文件列表（行：状态字母 A/M/D 用语义色、路径 mono 13px 省略带 title、选中 accent-soft），右 diff：`--font-mono` 13px / 20px，行号列（如果 `reviewDiff.ts` 的行模型没有行号就不加），文件头行 sticky，`+` 行 `diff-add` 底、`-` 行 `diff-remove` 底，文字颜色保持 `text`（不要整行染红绿字）；`hunk` 头 muted；水平滚动不换行。
- 「追加指令继续」表单：`Field` + `Input` + `Button secondary`，放在 diff 下方一条固定底栏；冲突文件列表用 `InlineAlert danger` 内的 mono 列表。
- `mobileHint`「建议在电脑上操作」保留，用 `InlineAlert info`。

### 新建房间 `NewRoomDialog`

换 `Dialog` 组件；表单 Field（标题、议题 Textarea、团队模板 Select、模式、预算、工作区路径 `spellCheck=false`）；主按钮「创建并进入」。

## 造一份能看的样例数据（只在 `.tmp-data/ui` 里，不进仓库）

样例数据里第二家公司有一个房间但没有一条发言，没法看发言流和任务面板。你有权限直接写数据文件：读 `packages/core/src/store/data-dir.ts` 搞清消息 / 轮次 / 任务 / 行动项的落盘格式（`companies/<公司id>/rooms/<房间id>/…`、任务在哪个文件），然后给那个房间写入：约 12 条发言（3–4 个岗位的 persona 发言，带 markdown 列表和一段代码块；1 条用户插话；1 条 `moderator_question`；1 条 `convergence`；1 条 `digest`；1 条 `failed_step` 系统消息；至少两条带 `refs`）、一轮已结束的 turn、5 条行动项、以及 5 个状态各异的任务（queued / running / needs_input（带 `result.questions`）/ needs_review / failed / merged 任选 5 个，`stat` 带增删数字）。审阅 diff 需要真实 worktree，做不到就截「不可审阅」「加载中」「出错」三种状态 + 用 `/styleguide` 的思路在你的页面里临时 mock 一个 diff（截完删掉 mock，别留在代码里）。写错格式服务会报错——起服务看日志、改对为止。

## 自测与验收

1. `npm run typecheck`、`npm -w @roundtable/web test`、`npm -w @roundtable/web run build` 全过（若现有测试依赖被你换掉的 class / 文案，更新测试）。
2. 起服务：
   ```
   npx tsx packages/server/bin/roundtable-server.ts --mode desktop --host 127.0.0.1 --port 18793 --data-dir .tmp-data/ui --web-dist packages/web/dist
   ```
   登录地址在启动日志里（一次性 token）。**18787 / 18790 / 18791 / 18792 是别人在用的端口，不要碰。** Playwright 登录保存 `--save-storage=.tmp-shots/state.json`，往 `origins[0].localStorage` 加 `rt.wizardDone=1`、把 `rt.companyId` 改成第二家公司的 id，再截 `/rooms/<id>`（三个标签页各一张；行动项 / 任务面板要有数据）、新建房间对话框（需要交互，用 playwright 技能里能点按钮的方式，或退而求其次在代码里临时默认打开截一张再改回）、审阅面板（能到什么状态截什么状态），视口 1440×900 与 1024×768，浅深两主题。注意此时主壳可能还是旧的（另一个任务在改），你只看自己负责的区域。逐张**看图**：发言流是不是像会议记录、议题是否可读、任务行是否一眼看出哪条等我、深色下 diff 底色是否克制。不满意就改、再截。
3. `web-design-guidelines` 审查你改的文件；`frontend-design` 自我批评：这屏是「议题与执行结果始终关联」了，还是只是换了配色的聊天窗？
4. 关掉服务进程。

## 约束

- 只改上面列的文件和 `.tmp-data/ui` 里的样例数据。不改 store 逻辑、接口调用；不引入依赖；不改 server / core（读可以）。
- 中文注释与文案。不要 `git commit`。
- 结束时五到八句总结：改了哪些组件、替换对照、样例数据怎么造的（文件路径与格式要点，方便人复用）、测试数、截图里发现并修掉的问题、还留着的问题、对 `components/ui` 或令牌的缺口、给主壳任务的接口要求（「详情」按钮怎么接）。
