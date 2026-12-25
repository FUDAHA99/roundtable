# V2-U1c：UI 重设计 —— 资源页与设置（方向 A「冷静协作台」，工作包 2B）

你在 roundtable 单仓的一个 git worktree 里工作（分支 `codex/V2-U1c`，从 `v2/ui` 切出），依赖已装好，有完整本机权限（可以跑 npm、起服务、Playwright 截图、看图）。

## 先读

1. `docs/superpowers/ui/design-direction.md` —— A 方向的令牌表、「推荐方向的最小组件清单」、实施拆分 2B。
2. `docs/superpowers/ui/current-ui-audit.md` —— 「页面头部与间距」「组件契约缺口」「中文排版」「十个问题」里的 3、4、5、6、7、8、9。
3. **`packages/web/src/components/ui/README.md`** —— U1a 做好的令牌与基础组件，你只能消费，不能改（缺什么写进总结）。`/styleguide` 能看到全部组件。
4. 你负责的页面代码（见下），以及 `stores/*` 对应的 store（不改 store 逻辑）。
5. 技能：`frontend-design`（先定每页的层级意图再动手；结束前自我批评）、`web-design-guidelines`（做完审查改动文件，重点：表单 label / 错误关联 / 焦点 / 触摸目标 / 长文本）。

## 你负责的文件（别越界）

`pages/TeamPage*`、`pages/KnowledgePage*`、`pages/CompanyPage*`、`pages/CompaniesPage*`、`pages/SecretsPage*`、`pages/McpPage*`、`pages/PluginsPage*`、`pages/WorkflowsPage*`、`pages/SettingsPage*`、`pages/WizardPage*`、`pages/LoginPage*`、`pages/SetupPage*`、`components/AuthForm*`、`components/PersonaEditor*`、`components/TemplateEditor*`、`components/RosterFields*`。**不要改** `components/ui/*`、`styles/tokens.css`、`pages/HomePage.tsx`、`components/Layout.module.css`、`app/router.tsx`（主壳任务在改）、`pages/RoomPage*`、`components/Room*/Tasks*/Review*/ActionItems*/Progress*/NewRoomDialog*/KnowledgeReferences*/Markdown*`（房间任务在改）。

## 两个前提（主壳任务会同时做，你按结果写）

- `/settings` 将移进主壳里渲染：侧栏和公司切换都在，所以 **SettingsPage 不再需要自己的「← 返回首页」链接和整页外框**，按普通资源页写（PageHeader + 分节）。
- 所有资源页都在主区 `main.content` 里渲染，主区本身会滚动。页面自己不要再设 `100dvh` / 固定高度。

## 统一骨架

每个资源页：

```
<PageHeader title="团队" description="安排公司里的人，搭配每场会议的阵容。" actions={<Button variant="primary" icon="plus">新增岗位</Button>} />
<内容：Panel / 行列表 / 表单>
```

- 页 gutter `--page-gutter`（24px），内容最大宽度 1120px 左对齐（不要居中留两边大空白，也不要撑满 1920）；分组间距 24px。
- 列表型数据（知识来源、密钥、MCP 服务器、插件、工作流、运行记录、执行者）用**行**（`--row` 44px，左名称右动作，次要信息 13px muted），不是一个个白卡；只有「可独立操作的对象」（岗位、模板）保留卡片，但卡片用 `Panel` 的无阴影风格。
- 按钮：每页只有一个 `primary`；编辑 / 重试 / 刷新用 `secondary` 或 `ghost`；删除 / 卸载 / 丢弃用 `danger`（保留 `window.confirm` 或已有确认）。
- 徽标全部换 `StatusBadge`（来源类型、岗位权限、执行者、工作流状态、运行状态、插件启用）。
- 表单全部套 `Field`（label / hint / error 关联），输入用 `Input / Textarea / Select / Checkbox / Switch`；路径 / URL / 命令 / 密钥名 `spellCheck=false`；立即生效的布尔用 `Switch`（如来源启用、插件启用、执行者启用），表单提交才生效的用 `Checkbox`。
- 空态用 `EmptyState`（面板级），错误用 `InlineAlert`（danger，带重试），加载用一行 `role="status"` 文字（长任务显示阶段），Toast 用现有 `Toast`（传 `tone`）。
- **Toast 语义（必须处理）**：现在 `TeamPage` / `CompaniesPage` 等在 catch 里 `setToast(describeError(cause))`，字符串进 Toast 推断不出 error，失败仍显示成功勾号。把页面的 toast state 改成 `unknown`（直接 `setToast(cause)`，让 Toast 自己 `describeError`）或显式 `<Toast tone="error">`。所有你负责的页面都检查一遍。
- 标签页（团队页的「岗位 / 团队模板」）用 `Tabs`。
- 元信息 13px、正文 14px、页标题 20px；数字列（块数、时间、计数）加 `.tabular`。
- 深色下不能有写死的浅色块（现在 `PluginsPage .warning`、`TasksPanel` 不归你，但 Plugins 的归你）。

## 每页要点

| 页 | 要点 |
| --- | --- |
| 团队 `TeamPage` | PageHeader + Tabs；「会后自动提炼岗位备忘」用 `Switch`；「从预置导入岗位包」做成一行工具条（Select + secondary 按钮）放在列表上方而不是两个独占行；岗位卡片：头像色块（沿用 `personaColor`）、名字、职位、权限徽标、执行者；右侧编辑面板（`PersonaEditor` / `TemplateEditor`）用 Panel + Field 重排，`RosterFields` 同理；分组标题 13px + 计数 |
| 知识库 `KnowledgePage` | 顶部统计一行（总块数 / 正在索引，`.tabular`）+ 「全部重建索引」secondary；来源列表为行：类型徽标、名称、块数 · 上次索引时间、启用 Switch、动作（重建 / 编辑 / 删除 danger ghost）；新建 / 编辑来源表单在 Panel 里用 Field；检索测试：Input + 按钮一行，结果列表每条显示来源、片段、分数 |
| 公司档案 `CompanyPage` | PageHeader + 一个 Panel 内的 Textarea（profile.md）+ 保存 primary；保存成功 Toast success |
| 管理公司 `CompaniesPage` | 公司列表为行（名称、创建时间、当前标记），重命名 / 删除（danger）/ 切换；新建公司表单 Field |
| 密钥 `SecretsPage` | 行：名称（mono）、说明、更新时间、覆盖 / 删除；新建表单 Field；值输入 `type=password`、`autoComplete=off`；提示「值不会再显示」 |
| 工具 `McpPage` | 行：名称、命令（mono，长则省略带 title）、来源徽标（插件管理的不可删）、启用 Switch、编辑 / 删除；编辑表单 Field（args 一行一个、env 键值） |
| 插件 `PluginsPage` | 安装表单一行（路径 Input + 覆盖 Checkbox + 安装 primary）；插件行：名称、版本、作者、启用 Switch、卸载 danger；「查看提供的扩展」保留 `details` 但内容用两列小表；密钥提示用 `InlineAlert tone="warning"` |
| 工作流 `WorkflowsPage` | 顶部工具条：从预置新建（Select + 按钮一行）+ 新建空白；工作流行：名称 + 描述、触发文案（cron 预览）、启用 Switch、最近运行状态徽标、动作（运行 primary sm / 编辑 / 删除 danger）；编辑表单改用 `Dialog`（大号，内部分节：基本 / 触发 / 会议 / 派发 / 审阅 / 通知 / 摘要，用 Field；cron 校验信息就地显示）；运行记录用真正的 `<table>`（工作流、开始时间 `.tabular`、状态徽标、阶段、房间链接、动作），展开行显示 log（mono 13px）与 error（InlineAlert） |
| 设置 `SettingsPage` | PageHeader「设置」+ 说明「模型端点、执行者与访问密码是应用级设置，对所有公司生效」；三节各一个 Panel：模型端点（两列 Field：端点 / API 密钥；默认模型 Select + 发现模型按钮一行）、执行者（每个执行者一行：名字 + 徽标（已找到 / 未找到、登录状态）+ 版本 + 启用 Switch；路径 mono 13px 第二行；插件执行者带「插件」徽标；底部「重新检测 / 检测并试登录」secondary）、访问密码；保存为页级主按钮固定在 PageHeader 右侧或节底部（只一个）；去掉「重新运行向导」的裸链接，改 ghost 按钮放在模型端点节 |
| 首启向导 `WizardPage` | 壳外独立页：居中 720px；步骤条重做（数字圆点 + 文字，当前 accent，已完成 check 图标）；每步内容在 Panel；底部动作：上一步 ghost / 跳过 secondary / 下一步 primary；写死的「14 个岗位和 5 个模板」改为读真实 templates / personas 数量（已有 store）|
| 登录 / 初始化 `LoginPage` `SetupPage` `AuthForm` | 居中 400px 卡片（Panel），品牌一行，Field + Button primary 全宽；错误 InlineAlert |

## 自测与验收

1. `npm run typecheck`、`npm -w @roundtable/web test`、`npm -w @roundtable/web run build` 全过（store 测试不该受影响；若页面测试依赖了被你换掉的 class / 文案，更新测试）。
2. 起服务（`.tmp-data/ui` 已放好样例数据：两家公司、14 个岗位、5 个模板、一个知识来源（558 块）、两条工作流和一条失败的运行记录）：
   ```
   npx tsx packages/server/bin/roundtable-server.ts --mode desktop --host 127.0.0.1 --port 18792 --data-dir .tmp-data/ui --web-dist packages/web/dist
   ```
   登录地址在启动日志里（一次性 token）。**18787 / 18790 / 18791 / 18793 是别人在用的端口，不要碰。** Playwright 登录保存 `--save-storage=.tmp-shots/state.json`，往 `origins[0].localStorage` 加 `rt.wizardDone=1`，再截每个资源页（`/team` 两个标签、`/knowledge`、`/company`、`/companies`、`/secrets`、`/mcp`、`/plugins`、`/workflows`、`/settings`）以及 `/wizard`、`/login`（登录页需要不带 cookie 的新上下文；或者截 `/setup`），视口 1440×900 与 1024×768，浅深两主题。注意此时主壳可能还是旧的（另一个任务在改），你只看自己页面内部。逐张**看图**：页头节奏是否一致、行列表是否比卡片更好扫、深色下有没有刺眼浅块、表单错误态是否可见（可以故意提交一个空表单截一张）。不满意就改、再截。
3. `web-design-guidelines` 审查你改的文件；`frontend-design` 自我批评：十个页面是不是真的一个骨架、一套按钮、一套徽标，还是每页又各自发明了一点点？
4. 关掉服务进程。

## 约束

- 只改上面列的文件。不改 store 逻辑、接口调用、业务校验；不引入依赖；不改 server / core。
- 中文注释与文案。不要 `git commit`。
- 结束时五到八句总结：改了哪些页、替换对照（旧 class → 新组件）、测试数、截图里发现并修掉的问题、还留着的问题、对 `components/ui` 或令牌的缺口（精确到想要什么 prop / 什么令牌）。
