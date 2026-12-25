# V2-U1e 接缝修补验收

2026-10-01，分支 `codex/V2-U1e`；沿用方向 A，不修改令牌、`components/ui/*`、store、接口调用或 server/core，不提交 Git。

## 必修结果

| 项目 | 修补及验证 |
| --- | --- |
| 1 焦点与详情状态 | aside 保持挂载，以 hidden/inert 隐藏；审阅时取消三栏 grid 的详情列。打开前保存触发按钮，关闭后重开窄屏详情，在下一帧归还焦点；按钮因合并/丢弃消失则聚焦原任务行。抽屉退出不再抢走审阅焦点。三尺寸双主题验证标签、房间设置与任务展开态均保留。 |
| 2 详情入口 | 使用 RoomPage 的 detailsToggle 插槽，删除独占行、CSS 与 hasOwnToggle；1024px 已看图确认只有一层工具栏。 |
| 3 Toast | RoomDetails 接收并传递 HomePage 的 onToast；四个资源页也经现有 ShellContext 共用主壳 Toast，业务界面同时只有一个实例。独立 /styleguide 路由保留套件演示 Toast，不与主壳同时挂载。1024/390px 验证摘要发布后抽屉关闭而 Toast 可见、未处于 inert 内。 |
| 4 团队焦点环 | 选中态改用 inset box-shadow；浅深主题下键盘 focus-visible 的 2px 外环保留。 |
| 5 状态点语义 | 空 span 增加 role=img，保留共享中文 aria-label。 |
| 6 讨论错误 | 三个裸错误块换 InlineAlert danger；重试/关闭放 actions，关闭采用 IconButton。notice 原来已是 InlineAlert info，无需重复修改。 |
| 7 复选框 | 行动项选择、密钥选择、人工待办完成使用 Checkbox，保留标签、受控值、禁用及原处理函数。 |
| 8 setup | 恢复 WizardPage，服务器首启仍由第 0 步 PasswordForm 设置密码。 |
| 9 自动聚焦 | 密码 Input 恢复 autoFocus；新浏览器上下文验证 login/setup 的 activeElement。 |
| 10 鉴权错误 | 删除重复固定登录错误，保留 Field 的真实错误及倒计时；模拟 429 只出现一个 alert。 |
| 11 移动头部 | ≤768px 隐藏 RoomPage 重复 h1，保留状态和议题；控制菜单调用现有 menu 图标，390px 浅深截图已确认不再为空框。 |

## 顺手项核实

已修正 running 点颜色为 info，保留连接成功为 success；RoomPage 删除本地状态文案表，使用 api/types 的共享表。房间找不到/加载失败、审阅不可用/加载中/diff 错误采用 EmptyState 或 InlineAlert；五个详情相关组件的裸错误及 TasksPanel 信息条统一采用 InlineAlert。ActionItemsPanel 两个 Select 包装改为 Field；审阅文件按钮和历史摘要按钮确实用 CSS 抹除 secondary 外观，已改为 ghost 并移除相应覆盖。

“所有轻量按钮仍是假 ghost”不成立：任务展开、取消、进度筛选、任务标题、知识引用等原本已声明 ghost，本次没有重复替换。清理仅限此次组件迁移产生的孤立样式。

## 检查与边界

- `npm.cmd run typecheck`：core/server/web/desktop 全通过。
- `npm.cmd -w @roundtable/web test`：105/105，无失败或跳过。
- `npm.cmd -w @roundtable/web run build`：通过；仍有单包大于 500kB 的构建提示，未扩大到拆包优化。
- [浏览器脚本](../../../packages/web/tests/ui-seams-browser-check.mjs)：14 组通过，pageerror 为空；检查结果在 `output/playwright/checks.json`。
- 浏览器读取 18794 样例服务和 ui-task-1 的真实 diff；合并、丢弃、摘要生成、公司档案保存采用浏览器响应模拟，不执行后端写操作，不改只读 review-tree。
- 实测匿名 `/api/auth/status` 为 desktop、passwordSet=false。login/setup/429 在新上下文模拟服务器鉴权响应，因此验证的是页面行为，不声称做过真实设密或真实限流验收。
- 浏览器脚本生成 24 张截图，主要房间/审阅六种组合、焦点归还、Toast、团队焦点和鉴权页面已人工看图；无本次接缝导致的页面横向溢出。

复跑：按任务指定命令启动 18794，用日志的一次性链接登录，保存 Playwright storageState（不要提交）；在仓库根目录运行：

```powershell
node packages/web/tests/ui-seams-browser-check.mjs <本机 playwright/index.mjs 路径> <storageState.json 路径>
```

## 指南检查

按 [web-design-guidelines 最新规则](https://raw.githubusercontent.com/vercel-labs/web-interface-guidelines/main/command.md) 对改动文件的可访问名称、焦点、表单标签、状态反馈、主题与溢出逐项检查；以下均通过：

- `packages/web/src/pages/HomePage.tsx:240`：隐藏详情保留状态且隔离交互，恢复后有焦点落点。
- `packages/web/src/components/ReviewPanel.tsx:64`：隐藏解除后再归还焦点，已移除的按钮回退到任务行。
- `packages/web/src/pages/TeamPage.module.css:14`：选中态不再覆盖焦点 outline。
- `packages/web/src/components/AuthForm.tsx:55`：有标签与 autocomplete，自动聚焦遵循本任务明确要求；删除重复错误。
- Checkbox/Field/InlineAlert 迁移及资源页 Toast 接线：保留原交互，使用套件的语义与键盘能力，无新增无名按钮。

## 截图与剩余项

- [1024 浅色工具栏](../../../output/playwright/room-light-1024.png)
- [390 深色房间](../../../output/playwright/room-dark-390.png)
- [1440 深色审阅](../../../output/playwright/review-dark-1440.png)
- [关闭审阅后的按钮焦点](../../../output/playwright/returned-light-1024.png)
- [390 抽屉关闭后的 Toast](../../../output/playwright/toast-dark-390.png)
- [团队卡片焦点环](../../../output/playwright/team-focus-light.png)
- [登录焦点](../../../output/playwright/login-focus.png)、[setup 五步向导](../../../output/playwright/setup-wizard.png)

套件缺口：Icon more 的三个 0.01 长度路径在当前 Chrome 中没有可见绘制，SVG 有正常尺寸和前景色，也没有被 CSS 隐藏；本次在调用处采用已有 menu 图标，没有修改被禁止的 ui 文件。390px 审阅长文件名继续省略、diff 在自身区域横向滚动，保留现有“建议在电脑上操作”的提示；样例的执行者不可用提示亦仍存在，不属于视觉接缝修补。
