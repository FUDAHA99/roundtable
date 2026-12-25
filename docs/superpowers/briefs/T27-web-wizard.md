# T27：前端 —— 首启向导、错误文案、空状态、手机窄屏

你在 roundtable 单仓的一个 git worktree 里工作（分支 `codex/T27`）。先在仓库根目录 `npm install`。前端 `packages/web`（React 19 + Vite + TS + zustand + CSS Modules + react-router v7）。**先读现有代码**（`src/app/router.tsx`、`src/pages/*`、`src/stores/*`、`src/api/client.ts`、`src/styles/tokens.css`），沿用写法。这个任务合并了计划里的 T27（向导）、T28（窄屏）、T29（错误文案与空状态）。

## 一、首启向导（设计文档第 9 节）

五步，可回退，除服务器模式的密码外每步都能"跳过"；完成后写一个标记到 `localStorage`（`rt.wizardDone = '1'`）并跳首页。触发条件：`GET /api/auth/status` 说明已登录（或桌面模式已换到会话）且 `localStorage` 没有标记且 `GET /api/settings` 里 `llm.defaultModel` 为空。

1. **密码**：`mode === 'server'` 且 `passwordSet === false` 时显示 setup 表单（复用 `SetupPage` 的表单组件）；桌面模式这一步显示"桌面版不需要密码，本机访问免登录"并允许直接下一步；如果想加密码也可以在这里设。
2. **讨论模型**：端点、密钥、"发现模型"、默认模型下拉；默认值 `http://localhost:20128/v1`；下面一段帮助："这是给 AI 岗位开会用的模型。本机 9router 需要先运行，并在其后台"端点与密钥"页关闭"需要 API 密钥"，或把密钥填在这里。" 保存走 `PUT /api/settings`。
3. **执行者**：调 `GET /api/executors?probeLogin=1`（会真的各调用一次模型，最长十几秒，显示进度），三行卡片：名字、找到/未找到、版本、登录状态、错误原文；没登录的给命令提示：Claude Code `claude`（首次运行会引导登录）、Codex `codex login`、OpenCode `opencode auth`；一个都没有时允许跳过但显示"没有执行者，会议结论只能变成人工待办"。每行有"启用"开关，写回 `settings.executors.<id>.enabled`。
4. **公司档案**：大文本框，占位文字给一个模板（公司做什么 / 产品 / 用户 / 当前阶段 / 红线），`PUT /api/company`。
5. **团队**：说明"已预置 14 个岗位和 5 个团队模板"，列出模板名与一句话，按钮"完成"。

顶部步骤条；每步右下"上一步 / 下一步（或跳过）"。设置页里加一个"重新运行向导"链接（清掉 localStorage 标记并跳 `/wizard`）。

## 二、错误文案与空状态

- 新建 `src/api/errors.ts`：`describeError(err): string`，把后端 `code` 映射成中文提示（列表如下），没有映射时用后端 `message`，网络失败时"连不上后端，请确认应用在运行"。`Toast` 与各页的错误展示统一走它。
  - `unauthorized` → 请先登录；`setup_required` → 请先完成初始化；`invalid_credentials` → 密码不对；`too_many_attempts` → 用后端 message；`invalid_input` → 用后端 message
  - `llm_unreachable` → 连不上模型端点，请确认 9router（或你的端点）在运行；`llm_http_error` / `llm_bad_response` → 模型端点返回异常，用 message
  - `room_running` → 讨论进行中，先结束再改；`room_not_running` → 房间没有在讨论；`empty_roster` → 阵容为空，先选几个岗位；`persona_not_found` / `template_not_found` / `moderator_not_in_roster` / `decider_not_in_roster` → 用 message
  - `workspace_not_found` → 目录不存在，请检查路径；`workspace_required` → 先绑定工作区；`task_running` → 任务执行中；`not_reviewable` → 任务当前状态不能审阅；`workspace_dirty` → 主工作目录有未提交改动，先提交或暂存；`merge_conflict` → 合并有冲突，用 message；`extracting` → 正在提取，稍等
- 空状态：房间列表为空 → 插画位（纯 CSS 圆桌图形即可）+ "新建第一个房间"按钮；讨论室无消息 → "点击开始，让岗位们就议题发言"；行动项标签无提取 → "结束一轮讨论后这里会出现行动项"；任务标签无任务 → "从行动项面板加入任务"；进度标签无任务同上；团队页岗位为空（用户删光了）→ "重新导入预置岗位"按钮（调 `POST /api/personas` 逐个创建？不——后端没有导入接口，这里只提示"预置岗位在首次启动时导入；可手动新增"）。
- 关键引导：执行者未检测到时任务面板顶部条"没有可用的执行者，去设置页检测"；模型端点不可达时讨论室开始按钮旁提示。

## 三、手机窄屏（≤ 768px）

- 首页三栏折叠为单栏：顶部一条栏（房间名 + 汉堡按钮打开房间列表抽屉 + 右侧"更多"打开右栏抽屉），中间讨论室，底部输入框固定。
- 讨论室在窄屏下正常滚动与插话；控制按钮收进一个"…"菜单。
- 其他页面（团队、设置、审阅视图）在窄屏显示一条"建议在电脑上操作"提示，但不阻止使用。
- 用 CSS `@media (max-width: 768px)`，不引库。

## 验收（你自己做，写进总结）

- 根目录 `npm run typecheck`、`npm test`（给 `describeError` 写 4 个测试：已映射 code、未映射 code 回退 message、网络错误、非 ApiError 异常）、`npm -w @roundtable/web run build` 通过。
- 后端跑起来用一个**全新的数据目录**（`--data-dir .tmp-wizard`），浏览器打开走一遍向导五步（执行者那步会真的探测本机三家 CLI），确认设置页与公司档案页里能看到向导写入的值；用浏览器开发者工具把宽度调到 390px，确认讨论室单栏可用。跑完删 `.tmp-wizard`。

## 约束

- 只改 `packages/web/**`。不改后端、不改 core。不引新运行时依赖。
- 不要 `git commit`。文案中文、注释中文。最后三到五句总结。
