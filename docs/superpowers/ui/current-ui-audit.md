# V2-U0：现有界面审计

审计日期：2026-10-01。分支 `codex/V2-U0`，基线 HEAD `3f99689f136eb0b694eeac49bcb5eda4ffaabe5b`。这是**源码静态审计和纯色对比度计算**，未启动应用、未操作真实公司数据、未跑浏览器 / Electron / 屏幕阅读器；下文涉及拥挤、遮挡和字体观感的判断是有 CSS 依据的风险，不能写作截图验证结果。

完整读取了任务指定的 tokens、Layout、Home、Room、Settings、Team、Knowledge、RoomDetails、Tasks、Review、Wizard 的 TSX / CSS；补看 router、main、Toast、personaColor、其余 CSS Modules，并全目录检索主题与可访问性相关用法。采用新安装的 [web-design-guidelines](skills-survey.md) 流程，实时读取上游 [检查清单](https://github.com/vercel-labs/web-interface-guidelines/blob/e3d624baaf29dc1fc645aff3e38f03e564d2d6b1/command.md)，按类别逐项核对。所有位置以 `packages/web/src/` 为基准，HTML 入口另列。

## 总体判断

基础已经相当克制：没有紫色渐变、发光或动画卡片墙；有统一色板、间距、部分主按钮、中文输入法保护、原生表单和 dialog。主要问题是**一套基础令牌上不断叠加局部方案**：公司资源与房间导航混排，右侧任务与中央审阅争空间，各页的密度、标题和状态表达不一致。优先让“讨论 → 派发 → 等我处理 → 审阅”的工作顺序一眼可辨，再做细节美化。

需要纠正几个容易先入为主的判断：

- 不是“没有深色模式”：tokens.css 已有跟随系统和 `data-theme` 两种 CSS 分支；缺的是可确认的应用切换接线和局部颜色覆盖。
- 不是“没有焦点环”：`tokens.css:75` 已有全局 `:focus-visible`，房间删除入口也支持 `:focus-within` 和触摸场景。
- 不是“所有按钮都没层级”：Room、Team、Knowledge、Wizard、Review 等已有局部 `.primary`；缺的是统一的主 / 次 / 危险契约以及主题状态。
- 不是“所有反馈都重复”：Toast 已共用；但它固定显示成功色和勾号，错误也被送进来，语义需要修正。

## 设计令牌与硬编码统计

`styles/tokens.css` 为 **76 行、23 个不同变量名**：10 个颜色、6 个间距、4 个字号、3 个圆角。深色变量有两套重复值（媒体查询、显式主题）。不是零设计系统，应扩展语义而非重建一个庞大的 token 框架。

| 类别 | 当前实际 | 缺口与建议 |
| --- | --- | --- |
| 表面层级 | bg / surface / accent-soft | 增加浮层和输入背景，区分选中与普通 hover；不要每个页面再造一套白底卡片 |
| 状态色 | success / danger | 补 warning / info 的前景与柔和背景；待审阅和暂停要有统一语义 |
| 边框、焦点 | 一个 border；焦点借 accent，2px / offset 3px 写死 | 区分装饰分隔线和可识别控件边界；给 ring、宽度、间隔独立定义，保留现有键盘焦点能力 |
| 阴影与遮罩 | 无令牌，局部写 #0001 / #0002 / #0003 / #11182780 | 普通面板以边框为主，只为菜单 / Toast / dialog 定浮层阴影和遮罩 |
| 字体与字号 | 12 / 14 / 18 / 26px；系统栈；全局 1.6 | 补中文正文 15px、元信息 13px、20px 页标题、专用行高 / 等宽栈；不靠不断加 11px 压缩信息 |
| 字重 | 各处 400 / 500 / 600 / 650 / 700 | 定 regular / medium / strong；中文字体可能没有 650，需两平台核验，别依赖微小字重差完成层级 |
| 间距、密度 | 4 / 8 / 12 / 16 / 24 / 32px | 现有间距阶可保留；补控件高度、列表行高、页面 gutter，区分工作台和阅读区 |
| 动效、层级 | 局部 1s / 1.4s 无限动画，z-index 1 / 5 / 6 / 10 / 15 / 20 | 统一反馈 / 浮层时长和层级；保留现有 reduced-motion 覆盖，不添加无目的入场动画 |

统计用 `rg`（grep 类工具），范围为 `packages/web/src/**/*.module.css`，不含 tokens.css、TSX、CSS 命名颜色或 `color-mix()`。正则 `#[0-9A-Fa-f]{3,8}\b` 与 `(?:\d*\.)?\d+px\b`，采用 `rg -o --no-heading --line-number -g '*.module.css' <正则> packages/web/src`，逐条匹配计数；**不是匹配行数**，同一行多个数值各算一次。

结果：**23 文件；hex 15 次、13 个不同字面值、分布于 7 文件；px 313 次、73 个不同值、覆盖全部 23 文件**。其中 `1px` 72 次、`4px` 19 次、`2px` 17 次、`11px` 13 次。边框宽度、断点、图标和几何细节都在 px 统计内，不能把 313 次等同 313 个缺陷。

| CSS Module | hex 次数 | px 次数 |
| --- | ---: | ---: |
| components/ActionItemsPanel.module.css | 0 | 6 |
| components/AuthForm.module.css | 1 | 9 |
| components/KnowledgeReferences.module.css | 0 | 2 |
| components/Layout.module.css | 4 | 64 |
| components/NewRoomDialog.module.css | 1 | 4 |
| components/PersonaEditor.module.css | 0 | 6 |
| components/ProgressPanel.module.css | 0 | 7 |
| components/ReviewPanel.module.css | 0 | 19 |
| components/RoomDetails.module.css | 0 | 4 |
| components/RosterFields.module.css | 0 | 10 |
| components/TasksPanel.module.css | 3 | 32 |
| components/TemplateEditor.module.css | 0 | 5 |
| components/Toast.module.css | 1 | 4 |
| pages/CompaniesPage.module.css | 0 | 2 |
| pages/CompanyPage.module.css | 0 | 2 |
| pages/KnowledgePage.module.css | 0 | 11 |
| pages/McpPage.module.css | 0 | 6 |
| pages/PluginsPage.module.css | 2 | 3 |
| pages/RoomPage.module.css | 3 | 67 |
| pages/SecretsPage.module.css | 0 | 4 |
| pages/SettingsPage.module.css | 0 | 13 |
| pages/TeamPage.module.css | 0 | 24 |
| pages/WizardPage.module.css | 0 | 9 |

### 需要语义化的实际字面值

| 位置与选择器 | 字面值 | 问题 / 处理方向 |
| --- | --- | --- |
| `components/Layout.module.css:45` `.paused`、`:46` `.converging, .extracting` | #c69429、#4489ca | 暂停和处理中脱离主题色板；映射 warning / info，并保留可读状态文字 |
| `components/TasksPanel.module.css:16` `.badge.needs_review` | #975006 / #fff0d6 | 两主题共用浅橙色块，暗色突出但不是对比度失败；需要暗色状态背景 |
| `pages/PluginsPage.module.css:11` `.warning` | #fff3cd / #664d03 | 同样写死浅色警告方案 |
| `components/Layout.module.css:71` 抽屉、`:76` 遮罩 | #0003 / #0006 | 和原生 dialog 的遮罩强度不一致 |
| `components/NewRoomDialog.module.css:2`、`components/TasksPanel.module.css:55` `::backdrop` | #11182780 | 共用遮罩令牌，避免抽屉与 dialog 各选颜色 |
| `pages/RoomPage.module.css:61` `.backBottom`、`:85` `.controls`、`components/Toast.module.css:15` | #0001 / #0002 / #0002 | 统一浮层阴影，暗色同时用边框识别层级 |
| `components/AuthForm.module.css:4` `.card` | #00000005 | 低强度阴影，可合并进 panel 策略或取消 |
| `pages/RoomPage.module.css:27` `.avatar` | #fff | 角色头像的 on-color 语义未显式定义；其他头像还有 `white`，未计入 hex 统计 |
| `api/types.ts:190` `personaColor()`（统计外） | #526ca8、#347966、#946b39、#87639d、#a45162、#397b94 | 六色按 ID 映射；不是状态色，保留身份意义，后续做独立角色色表与前景验收 |

尺寸例子：`Layout .columns` 的 232 / 360 / 400px 是布局选择；`RoomPage .controls button` 34px、`.digestActions button` 30px、`.error button` 28px，`TasksPanel .actions button` 30px，和全局 40px 控件并存。`.badge` 与 `.git` 的 11px、3 / 4 / 5px padding 是需要统一的重复例外，而非有意区分的完整密度系统。

## 布局与导航

### 主壳与三栏

- `components/Layout.module.css:2` `.header`：最小 76px，含公司切换、品牌、说明、连接状态和退出；`pages/HomePage.tsx:132` 附近的 header 将常用上下文和低频账户动作放在同层。工作台可收为较轻的标题区，公司切换归侧栏顶部。
- `Layout.module.css:9` `.columns`：`232px minmax(0, 1fr) minmax(360px, 400px)`。在 1024px 视口中两侧至少消耗 592px，中央至多剩 432px，再减消息 padding 48px 和头像 / 间隔 46px，发言可读宽度至多约 338px。这是几何推算，需截图复核；应按中央可用宽度折叠详情。
- `Layout.module.css:16` `.navigation` 的 `margin-top:auto`，配合 `HomePage.tsx:170` 的七个同级链接：团队、公司档案、知识库、密钥、工具、插件、设置。房间越多，底部公司资源越像附加入口；更未区分公司数据与全局能力。
- `HomePage.tsx:181` 审阅只替换中央区域，右侧详情仍在；`ReviewPanel.module.css:18` 内部再次分文件树和 diff 两栏。相当于审阅时有导航、文件列表、diff、房间详情四个区，代码成为空间最紧的部分。建议审阅时收起房间详情，让 diff 成为主内容。
- `ReviewPanel.module.css:3` / `:39` 头尾分别允许最高 43% / 45%，长总结与冲突提示同时出现时 diff 剩余空间可能过小；需按真实长文本复核，压缩为摘要和可展开详情。

### 页面头部与间距

| 页面 | 源码事实 | 一致性判断 |
| --- | --- | --- |
| 团队 | `TeamPage.module.css:1` 全宽、32px padding，h1 26px；标题后说明、数量 | 可作普通资源页的基准，但编辑侧栏和顶部工具条占据较多空间 |
| 知识库 | `KnowledgePage.module.css:1` 同为32px padding、26px h1；说明 p 未像 Team 显式统一 margin | 外观相近但段落节奏不同；来源卡、状态块、编辑块、搜索结果卡层级接近 |
| 设置 | `SettingsPage.module.css:1` 最大1040px、32px / 24px padding；h1 上边距16px；返回链接、徽标；section 圆角16px | `app/router.tsx` 中 settings 在 HomePage 外，切过去壳完全改变；建议明确全局设置上下文并保持返回路径 |
| 房间 | `RoomPage.module.css:2` 工具条24px padding；h1 18px；topic 单行截断 | 相比普通资源页标题显得弱；议题是讨论核心，仅依赖 title 悬浮展示不利于触摸和阅读 |
| 审阅 | `ReviewPanel.module.css:3` 16px / 24px padding、h1 18px | 应保留工作台密度，但任务状态、主操作与文件内容的主次需强化 |
| 首启向导 | `WizardPage.module.css:1` 最大800px，32px / 24px padding；五步条 + 16px 圆角卡 | 独立流程合理；`WizardPage.tsx:178` 的“14 个岗位和 5 个模板”是写死文案，和真实 templates 列表可能漂移 |

## 组件契约缺口

| 类别 | 具体证据 | 建议 |
| --- | --- | --- |
| 按钮 | `tokens.css:68` 所有 button/input/select 同一基础样式；`:73` hover 仅 `filter:brightness(.96)`；局部 `.primary` 重复；`KnowledgePage.tsx:118` 删除是普通按钮 | 建立主、次、危险三类；hover / pressed / focus / busy / disabled 显式成套，不统一压暗文字和背景 |
| 深色按钮前景 | `SettingsPage.module.css` `.saveButton` 使用 `color:var(--color-surface)`，其他主按钮用 on-accent | 当前暗色仍有可读对比，不是已证实失效；但语义绑定错误，后续改 surface 会联动按钮文字 |
| 表单 | Settings、Wizard、Knowledge、RoomSettings 各有 label / grid / hint / error；错误大多只有页级文本 | 统一 Field 的 label、提示、错误关联及 required；非自然语言路径 / URL / code 禁 spellcheck，错误定位到字段 |
| 列表与表格 | 团队用按钮卡片；Knowledge 用 article 卡片；Settings 用 flex 状态行；Review 用文件按钮列表 | 不是“表格组件重复”——重点范围没有成熟通用 table。对需要比较的来源和任务采用紧凑行；对角色保留摘要卡，别全站一刀切 |
| 徽标 | `TeamPage .badge` 11px、`KnowledgePage .badge` 12px、`TasksPanel .badge` 11px；成功/失败有 color-mix，待审阅却硬编码 | 同一 StatusBadge 尺寸，状态文字为主；neutral / info / warning / success / danger 统一映射 |
| 标签页 | `RoomDetails.tsx:34` 有 roving tabindex、方向键、Home/End；`TeamPage.tsx:100` 只有 role / aria-selected / click | 重用 RoomDetails 的完整行为契约，避免只复制 tablist 外观 |
| 空态 | Home 的圆桌图形 + 主按钮，Room 简短文字，Team 提示首次导入，Tasks 提示“从行动项加入” | 用一致的标题 / 原因 / 下一步；保留页级与面板级差异，面板不需要重复大插画 |
| 加载与错误 | `KnowledgePage .spinner`、`TasksPanel .running::before`、Wizard 的 progress、各页文字提示各自定义 | 长任务显示阶段和已等待时间；局部错误有就地重试，减少整页闪烁；不必所有加载都换 skeleton |
| Toast | `Toast.tsx:13` 固定勾号；`.toast` 固定 success；`TeamPage.tsx:97` catch 错误调用 setToast | **错误会呈现为成功语义**；增加语义种类，错误可保留并提供下一步，不能只换颜色 |
| 对话框与抽屉 | Tasks / Review 有原生 showModal；Home 移动抽屉是 fixed aside + button backdrop + Escape | 视觉层统一，保留原生 dialog 的能力；抽屉补聚焦进入 / 约束 / 关闭归还 / 背景不可交互 |
| 图标 | `HomePage.tsx:150` 菜单字符、`TasksPanel.tsx:42` 🔧、各处箭头和几何符号 | 小范围内联 SVG，统一16px / 20px和笔画；有文本时图标 aria-hidden，纯图标按钮有名称 |

## 中文排版

`tokens.css:26` 栈为 `-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Microsoft YaHei', sans-serif`。它没有 Inter，也不是不能显示中文；问题是 macOS 的中文回退没有显式写出 PingFang SC，Windows 没有优先 UI 版微软雅黑，且字重和行距缺乏角色分工。

正文 14px / 1.6 在桌面上可用；`RoomPage .messageContent` 为1.8，适合中文长阅读，不应为了高密度把它和日志一起缩小。需要处理的是元信息密集使用11px、摘要12px，长时间观看成本较高，以及26px资源页标题和18px会议标题的跳跃。建议正文15px / 26px，操作14px / 22px，元信息13px / 20px，最小12px只用于非关键辅助内容。

数字与代码不是完全未区分：`ReviewPanel.module.css:27` 的 diff 已用 `ui-monospace, Consolas, monospace`，12px / 1.7；`TasksPanel.module.css:41` 日志为11px / 1.6。应增加共享 mono 栈，日志升到可读尺寸，路径 / SHA / 命令按语义使用等宽；计数、时长、增删统计使用 `tabular-nums`（当前全 src 未检出），不要把整段中文改为等宽。

值得保留：`RoomPage.tsx:232` 已检查 composing / isComposing / 229，避免中文输入法选词时 Enter 误发送；日期也多数用 `toLocaleString('zh-CN')`，不是手写日期格式。需补中文长标题、长岗位名、路径和混排的真实截图测试。

## 双主题、对比度与焦点

以下按 sRGB 线性化亮度公式 `(L亮 + .05) / (L暗 + .05)` 计算，不含抗锯齿、透明度、hover filter 和系统渲染。文字参考 [WCAG 1.4.3](https://www.w3.org/WAI/WCAG21/Understanding/contrast-minimum)，必要控件边界参考 [1.4.11](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html)，装饰分隔线不一概要求3:1。

| 组合 | 浅色 | 深色 | 判断 |
| --- | ---: | ---: | --- |
| text / surface | 14.07:1 | 12.74:1 | 正文纯色组合充足 |
| muted / surface | 4.87:1 | 6.87:1 | 普通文字达4.5:1 |
| muted / 浅色bg | 4.5032:1 | — | 刚过阈值，不能再叠 opacity / brightness 后直接假定合格 |
| border / surface | 1.26:1 | 1.44:1 | 装饰分隔可以轻；同底色 input 唯一可识别边界如此弱，需要增强控件边框 |
| accent / surface | 6.83:1 | 8.02:1 | 基础焦点色对表面足够；仍需检查被 overflow 或 sticky 裁切 |
| needs_review 前景 / 背景 | 5.39:1 | 同一对硬编码 | 不误报文字对比失败，问题是暗色仍为浅橙底，破坏层级 |

`tokens.css:33` / `:49` 设置 color-scheme，原生 select/input 也显式设置前景背景，这些应保留。全目录查找 `data-theme` / `theme` 只看到 CSS 分支和 `stores/settings.ts:18` 的设置类型，没有找到前端把用户主题写入 documentElement 的调用，SettingsPage 也没有主题选择控件；因此可确认跟随系统的 CSS 支持，**不能确认手动切换已落地**。`packages/web/index.html:6` 的 theme-color 固定为浅色 #f5f6f8。

可访问性需要按实际行为判断：全局 focus-visible 已存在；RoomDetails tabs 正确；Home 抽屉 Escape 已存在但无焦点管理；Review 打开时 focus 关闭按钮，关闭时未发现返回原审阅按钮的显式逻辑。动态区已有大量 role=status / alert / log，其中 role=status 自带礼貌播报语义，不误报成“没有 aria-live”。

## 按 web-design-guidelines 分类跑过的清单

| 类别 | 本次结果与可定位项 |
| --- | --- |
| 可访问性 / 语义 | 大量原生 button、label、dialog 已有。`pages/TeamPage.tsx:100` 标签页缺方向键和 roving focus；`pages/HomePage.tsx:181` 无跳到主内容入口。角色头像的重复朗读需逐处清理 |
| 焦点 | `pages/HomePage.tsx:155` 移动遮罩与 `:157` aside 无 modal 焦点边界；`components/ReviewPanel.tsx:63` 有打开聚焦，缺关闭恢复。实际 Tab 路径和遮挡待浏览器验证 |
| 表单 | `pages/SettingsPage.tsx:162`、`pages/KnowledgePage.tsx:50`、`components/RoomDetails.tsx:102` 等路径/URL缺 name、spellCheck 策略；错误未关联字段；`SettingsPage.tsx:25` 草稿未见导航离开保护 |
| 动画 | Room cursor、Tasks pulse、Knowledge spinner 都有 reduced-motion 覆盖；未查到 `transition:all`。运行超长时持续光标 / pulse 的注意力影响待评估，不把正常进度反馈强行静态化 |
| 排版 | `components/TasksPanel.tsx:18` 时长和增删统计未用 tabular-nums；多处11px。中文不采用英语 Title Case 和 `&` 规则 |
| 内容容错 | 多处 min-width:0、overflow-wrap 已有；`pages/RoomPage.module.css:6` 议题单行截断没有显式展开入口；团队长名称和计数不换行需实测 |
| 图片 / 媒体 | 重点页面无大图、视频或 GIF；不凭清单引入多媒体或 preload，不适用的项目跳过 |
| 性能 | `pages/RoomPage.tsx:224`、`components/TasksPanel.tsx:76`、`components/ReviewPanel.tsx:137` 直接 map 消息/事件/diff；需以实际大列表测量，不能断言已经卡顿。滚动读写在 effect / 事件内，并非 render 中同步测量 |
| 导航 / 状态 | `pages/TeamPage.tsx:32` 的分类、`HomePage.tsx:29` 的审阅目标仅 local state，刷新难恢复工作位置；考虑 URL 表达这些工作上下文。删除已有 confirm / dialog，不报“无确认” |
| 触摸 / 交互 | focus-within 和 hover:none 让删除可发现；28–34px局部按钮不适合当触屏默认；菜单展开的焦点和关闭返回需补验 |
| 安全区 / 布局 | Room composer 有 env(safe-area-inset-bottom)；抽屉和 Toast 没有同样处理；768 / 960 与其他断点交错，见下节 |
| 深色 / 主题 | CSS 和原生控件背景支持已存在；theme-color、手动切换接线、warning / review 局部色未统一 |
| 本地化 | lang=zh-CN、日期 Intl 路径已使用；数字计数尚未统一 Intl / tabular；代码标识未见 translate=no，优先级低 |
| Hydration | 当前 main.tsx 是 createRoot 客户端入口；无 SSR hydration 场景，不适用 |
| hover / 状态 | 通用 brightness(.96) 不能表达语义层级，可能降低暗色控件前景亮度；需计算最终 hover 配色 |
| 文案 | `WizardPage.tsx:157` 的 9router 指导绑定具体环境，`:178` 模板数量写死；`Toast.tsx:13` 错误成功混用；后续改文案需以实际配置和结果为依据 |

清单中的“提交前按钮必须可点”等条款在本项目不机械执行：例如空聊天发送按钮禁用有合理性；重点是禁用原因明确、校验信息可达，不为对齐清单改变业务约束。

## 响应式与运行验证边界

实际不止两个断点：主壳960 / 768 / 600，Team另有1050 / 800 / 520，Knowledge为800。`Layout.module.css:58` 起早期960/600规则先把详情放到底部，`:62` 起768规则再改为固定抽屉；`:89` 起再次把先前隐藏的 header 显示出来，仅留下公司选择。这不是确定的 CSS 错误，但增加推断高度和行为的成本。

769–960区间仍是200px侧栏 + 中央讨论，下方房间详情最高440px，壳转回页面滚动；≤768则固定100dvh、隐藏溢出、抽屉导航。相邻窗口宽度变化会让任务区从右侧变到下方再变抽屉。下一轮应围绕中央阅读宽度选择少量明确布局状态，而非只调整卡片大小。

触摸44×44px作为产品建议，**不是 WCAG 2.2 AA 的通用硬阈值**；[2.5.8](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html) 使用24×24px或相应间距/例外。当前按钮是否触犯标准须测实际 hit area，不能只凭 min-height 判定。

下一轮验收矩阵：浅/深各测1440×900、1280×800、1024×768、961/960、769/768、390×844；Windows 125%缩放与浏览器200%文本/页面缩放；macOS 中文回退；键盘抽屉/标签/审阅焦点；长中文标题、长路径、长日志、空/加载/失败/待审阅状态。对消息和diff的大数据量先测性能再决定虚拟化，不预先加依赖。

## 最影响观感的十个问题（含下一轮验收目标）

| 顺位 | 问题与证据 | 修正目标 / 怎么验 |
| --- | --- | --- |
| 1 | 侧栏底部七链接同级，房间、公司资源、全局设置混在一起；`HomePage.tsx:170` | 分房间 / 公司 / 应用三组；首屏能辨认当前公司、当前房间、待处理入口 |
| 2 | 三栏挤中央，审阅内部再分栏；`Layout.module.css:9`、`ReviewPanel.module.css:18` | 审阅展开主区，窄桌面可收详情；1024/1280/1440下讨论与diff可用 |
| 3 | 按钮尺寸和主次各页重写，删除常与编辑同权；`tokens.css:68`、`KnowledgePage.tsx:118` | 主/次/危险和两档高度一致；对照同屏含三类按钮、busy和双主题 |
| 4 | 待审阅、警告使用浅色硬编码；`TasksPanel.module.css:16`、`PluginsPage.module.css:11` | warning/info成对定义，暗色不出现突兀浅黄块；状态文字仍清楚 |
| 5 | 11px元信息和日志过密；`TasksPanel.module.css:41`、`TeamPage.module.css:28` | 元信息13px，关键日志≥13px；真实中文、数字计时、125%缩放检查 |
| 6 | 普通页标题/间距不一致，设置页完全离壳；`SettingsPage.module.css:1`、`TeamPage.module.css:1` | 统一 PageHeader 与gutter，设置保留明确应用级上下文和返回位置 |
| 7 | 面板、卡片、摘要同强度，右侧任务难扫描；`TasksPanel.module.css:8`、`KnowledgePage.module.css:11` | 数据用行与分组，当前任务与需要人处理的状态凸显；不为每段文字造容器 |
| 8 | 输入边界弱，字段说明与错误关联不足；`tokens.css:68`、`SettingsPage.tsx:191` | 控件边界与分隔线分开，焦点/错误/禁用可辨，键盘定位错误字段 |
| 9 | Toast固定成功符号却接收错误；`Toast.tsx:13`、`TeamPage.tsx:97` | 成功/错误/信息具有正确文案、符号与保留策略，触发保存失败检查 |
| 10 | 窗口变窄时多阶段布局跳变、图标字符风格不一；`Layout.module.css:58`、`TasksPanel.tsx:42` | 简化布局状态，统一小SVG；抽屉用键盘完整打开/关闭/返回，不靠“建议电脑操作”代替适配 |

以上顺位以日常可见频率和整体观感排序，不表示键盘焦点可延后：抽屉与标签页行为必须随相关组件迁移一起修正。推荐实施分工与验收入口见 [design-direction.md](design-direction.md)。
