# V2-U0：圆桌的设计方向

2026-10-01。本文是设计提案与后续实施约定，不是已实现界面。推荐 **A「冷静协作台」**：保留成熟桌面工具的可预测性，让中文讨论容易阅读，让需要人处理的任务醒目，让审阅代码拥有足够空间。React 19、CSS Modules、原生 CSS 变量继续使用；不新增 Tailwind、组件库、动画库或在线字体依赖。

## 产品意图与技能输入

圆桌不是一个聊天壳，也不是展示 AI 能力的营销页。一个人切换公司，安排 CEO、架构师、QA 等岗位在房间里讨论，再把行动项交给 Claude Code / Codex / OpenCode 真正改代码；重要的收束点是人审阅和合并。知识库、密钥、MCP、插件、定时会议与派发工作流是支撑这条工作路径的资源。设计优先级是：**知道我在哪家公司 → 看清当前议题 → 找到需要我处理的事 → 审阅结果**。

使用已安装的 frontend-design 做“意图 → 令牌 → 布局 → 对照 brief”检查，使用 web-design-guidelines 建立状态与可访问性底线，并实际运行 ui-ux-pro-max 查询。来源和固定版本见 [技能调研](skills-survey.md)；现状证据见 [界面审计](current-ui-audit.md)。三个方向均为基于约束的人工设计提案，不能宣称是技能原样生成或用户已经选定。

| 本次实际检索（search.py 参数） | 返回结果 | 采用 / 舍弃 |
| --- | --- | --- |
| `productivity collaboration desktop --design-system -p Roundtable -f markdown` | Product Demo + Features；Flat Design；青绿 #0D9488、橙色CTA #EA580C；Plus Jakarta Sans | 采用“克制表面、清晰对比、少动效”原则；舍弃 hero / video / CTA、双色营销强调与西文字体默认值 |
| 缩窄重试：`developer tool dashboard --design-system -p Roundtable -f markdown` | FAQ/Documentation Landing；Dark Mode (OLED)；#0F172A背景、#22C55E强调；JetBrains Mono / IBM Plex Sans；还建议轻微发光 | 仍非工作台结构，**未找到可直接采用的完整系统**；舍弃落地页、发光、默认排斥浅色；只参考日志/代码需要区别排版 |
| `Chinese readable interface --domain typography -n 2` | Chinese Simplified：Noto Sans SC；Chinese Traditional：Noto Serif TC / Noto Sans TC | 使用中文字体覆盖意识；简体界面不采用繁体方案，不请求 Google Fonts；系统中文字体优先，Noto仅本机回退 |
| `keyboard focus accessible forms --stack react -n 2` | 模态焦点约束与关闭归还；测试优先用 role / label 定位 | 采纳为抽屉、dialog、表单和验收约定；结果标记 React 19.2.x，本项目仅声明 ^19.0.0，不据此升级版本 |

脚本路径为 `~/.codex/skills/ui-ux-pro-max/scripts/search.py`，实际使用 `python -B -X utf8`，没有 `--persist`。两次系统查询都不匹配后停止寻找“更好看的自动答案”，以下方案由产品任务、现状审计与中文阅读要求推导。

共同的辨识点是**议题与执行结果始终保持关联**：房间标题下给出本轮状态，侧面用简洁列表显示行动项/任务；待回答和待审阅以文字加小标记出现；审阅打开后以 diff 为主。这比换一套装饰性色板更能体现“一人公司”。

## 三个方向概览

| 方向 | 构图与阅读方式 | 在圆桌里会是什么感觉 | 风险 |
| --- | --- | --- | --- |
| **A 冷静协作台（推荐）** | 稳定侧栏、左对齐标题、连续工作区，低饱和蓝强调；讨论稍松、控制区紧凑，近 Linear / Notion 的克制工具取向而不仿制其品牌 | 像每天打开的协作工作台，讨论、派发、审阅各有位置 | 太克制可能失去辨识度；靠真实议题、任务关联和细密排版建立身份，不能退化为默认灰卡模板 |
| **B 温暖案头** | 暖灰纸面、苔绿动作、偏文档的讨论与会议摘要；标题可用少量中文宋体，操作区仍无衬线；靠段落和边注分组 | 像安静办公室里的议事记录与工作清单 | 过度纸面化会弱化实时运行状态；较松排版占空间，宋体跨平台差异明显；不加纸纹、仿真阴影或复古装饰 |
| **C 高密度控制台** | 更短导航行、紧凑状态栏、连续任务行、显式运行和文件层级；冷灰青强调，代码区突出，中文仍使用比例字体 | 像轻量 IDE 的任务指挥台，适合经常盯执行日志和diff | 非技术用户学习成本更高；不可用11px或全屏等宽中文换密度，长讨论仍保留舒适阅读行高 |

下面所有数值是**候选令牌**，尚未写入 tokens.css。表中颜色名可映射为 `--color-*`，原有 bg / surface / text / muted / accent 等名字可保留；其余按实际复用需要添加。装饰 border 与可识别控件 control-border 分开。深色不是简单反相；disabled 色只用于真正不可用内容，普通元信息必须使用 muted。

## A：冷静协作台

安静的中性灰和低饱和蓝构成工作背景。普通资源页用紧凑行和分组面板，房间用连续发言流，任务状态形成少量视觉重音。保留现有熟悉的蓝色语义，但收小大面板圆角、统一状态和标题，避免每个区块都像独立网页卡片。

### 浅色 / 深色完整功能色板

| 色彩令牌 / 用途 | 浅色 | 深色 |
| --- | --- | --- |
| bg 工作台底 | #F4F6F8 | #161B22 |
| surface 主面板 | #FFFFFF | #1E252E |
| surface-raised 菜单/对话框 | #FFFFFF | #28313D |
| surface-inset 输入/日志底 | #F1F3F6 | #141A21 |
| text 主文字 | #20262E | #E6EAF0 |
| muted 辅助文字 | #57616E | #ADB8C6 |
| disabled-text 不可用内容 | #7F8996 | #7D8998 |
| border 装饰分隔线 | #DCE1E7 | #35414F |
| control-border 输入轮廓 | #818C99 | #708196 |
| hover 次按钮/行悬停底 | #EDF1F5 | #2B3542 |
| pressed 次按钮按下底 | #E2E8F0 | #354252 |
| accent 主动作/链接 | #315F9D | #A1C3F4 |
| accent-hover 主动作悬停 | #284E83 | #B8D2F8 |
| accent-pressed 主动作按下 | #203F6A | #D1E2FB |
| on-accent 主动作文字 | #FFFFFF | #142237 |
| accent-soft 选中底 | #EAF0F8 | #2A3C56 |
| focus 焦点环 | #315F9D | #A1C3F4 |
| info / info-soft | #245B87 / #E9F2FA | #9BC9F2 / #233B50 |
| warning / warning-soft | #84520C / #FFF2D8 | #E8C17D / #3B3020 |
| success / success-soft | #236A4D / #E6F3EB | #91CEAD / #203B30 |
| danger / danger-soft | #AC3542 / #FCEBED | #F2A0AA / #452730 |
| danger-hover / danger-pressed 背景 | #F8DDE2 / #F6D4DB | #56313C / #663B47 |
| overlay 模态遮罩 | rgba(16,24,40,.36) | rgba(0,0,0,.56) |
| diff-add / diff-remove 底色 | success-soft / danger-soft | success-soft / danger-soft |

状态默认用柔和背景+对应语义文字，diff 文本仍使用 text 并保留 `+` / `-`，不把整行代码染成红绿。危险按钮采用 danger 文字与轮廓、danger-soft 背景；最终确认也保持明确文案和位置，不需要再增加第四个动作颜色。

### 字体、尺寸与表面

| 令牌 | 具体值 |
| --- | --- |
| font-ui（所有中文UI/正文） | `-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei UI", "Microsoft YaHei", "Noto Sans CJK SC", "Noto Sans SC", sans-serif` |
| font-mono（代码、SHA、路径） | `ui-monospace, "SFMono-Regular", Consolas, "Liberation Mono", "PingFang SC", "Microsoft YaHei UI", monospace` |
| type-caption / meta | 12px / 18px；13px / 20px |
| type-ui / body | 14px / 22px；15px / 26px |
| type-section / title | 16px / 24px；20px / 28px |
| type-display（仅首启） / code | 24px / 32px；13px / 20px |
| weight-regular / medium / strong | 400 / 500 / 600；中文层级同时用字号和间距，不依赖字体一定有独立500字面 |
| line-length | 讨论正文约40–52个汉字一行，最大宽度52em；代码允许横向滚动，不任意断开标识符 |
| space-1…8 | 4 / 8 / 12 / 16 / 24 / 32 / 40 / 48px |
| radius-sm / md / lg | 4 / 6 / 10px；徽标4、控件6、dialog10；胶囊仅计数等确有需要处 |
| control-sm / md；row | 32 / 36px；资源行44px；触摸输入/按钮目标44px；全局样式不强行覆盖紧凑组件 |
| layout | 侧栏224px、详情340px；页gutter24px、面板padding16px、组间24px；房间可用正文宽度优先 |
| border / ring | 分隔1px；控件1px control-border；焦点2px focus、offset2px，实色双主题 |
| shadow-panel | 浅/深均 none；靠分隔和表面色，不给所有卡片投影 |
| shadow-popover | 浅 `0 4px 16px rgba(20,32,50,.10)`；深 `0 4px 16px rgba(0,0,0,.32)`，另有1px border |
| shadow-dialog | 浅 `0 16px 48px rgba(20,32,50,.18)`；深 `0 16px 48px rgba(0,0,0,.45)`，另有1px border |
| motion-feedback / popover / dialog | 100 / 140 / 180ms；`cubic-bezier(.2,.8,.2,1)`；不做列表依次飞入 |
| reduced-motion / 高频动作 | 0ms位移与缩放；状态变化可即时呈现；切房间、键盘定位不等待动画 |

macOS：拉丁字符先用系统字体，中文明确回退 PingFang SC；Windows：拉丁用 Segoe UI，中文到 Microsoft YaHei UI，再到 Microsoft YaHei。Linux或精简系统依次尝试本机 Noto，最后系统 sans-serif。系统实际可用字面与字重仍需真机检查；不捆绑、不从网络下载这些字体。

## B：温暖案头

以暖灰而非奶油黄作底，主动作是沉稳苔绿。会议内容采用文档式流和较长段落节奏，会议纪要标题可以有少量宋体，与操作区区分；来源、引用、结论像清楚的边注。视觉重点是“记录与理解”，而非拟物纸张。任务和审阅仍用行结构，不能让会议文档美化掩盖执行状态。

### 浅色 / 深色完整功能色板

| 色彩令牌 / 用途 | 浅色 | 深色 |
| --- | --- | --- |
| bg | #F3F1EB | #1C211E |
| surface | #FCFBF7 | #252C27 |
| surface-raised | #FFFFFF | #303931 |
| surface-inset | #EDEBE4 | #181E1A |
| text | #2D332E | #E9ECE3 |
| muted | #5C655B | #B1BBAE |
| disabled-text | #858C81 | #7F8D7D |
| border | #DADDD1 | #3B473D |
| control-border | #818A7B | #778A79 |
| hover | #E9EDE3 | #333E34 |
| pressed | #DCE4D6 | #415042 |
| accent | #416652 | #B4CFB7 |
| accent-hover | #345242 | #C7DCC9 |
| accent-pressed | #294235 | #DBE9DC |
| on-accent | #FFFFFF | #203526 |
| accent-soft | #E6EEE4 | #344839 |
| focus | #416652 | #B4CFB7 |
| info / info-soft | #365E7C / #EAF0F4 | #B0CBE0 / #2F3D49 |
| warning / warning-soft | #80591E / #F7EED9 | #E2C58A / #403623 |
| success / success-soft | #3D6646 / #E8F0E4 | #AFCFA4 / #2D402F |
| danger / danger-soft | #9D3A3A / #F8E9E5 | #E9AAA5 / #492E2A |
| danger-hover / danger-pressed 背景 | #F2DCD6 / #F0D8D3 | #593934 / #603D37 |
| overlay | rgba(31,38,28,.32) | rgba(0,0,0,.52) |
| diff-add / diff-remove 底色 | success-soft / danger-soft | success-soft / danger-soft |

### 字体、尺寸与表面

| 令牌 | 具体值 |
| --- | --- |
| font-ui（导航/控制/正文） | `"PingFang SC", "Microsoft YaHei UI", "Microsoft YaHei", "Noto Sans CJK SC", "Noto Sans SC", -apple-system, "Segoe UI", sans-serif` |
| font-editorial（纪要标题，≥20px） | `"Songti SC", "STSong", "Noto Serif CJK SC", "Noto Serif SC", "SimSun", serif`；缺合适字面时改用 font-ui，不强制下载 |
| font-mono | `ui-monospace, "SFMono-Regular", Consolas, "Liberation Mono", "PingFang SC", "Microsoft YaHei UI", monospace` |
| type-caption / meta | 12px / 20px；13px / 22px |
| type-ui / body | 14px / 24px；16px / 28px |
| type-section / title | 18px / 28px；22px / 32px |
| type-display（首启） / code | 26px / 36px；13px / 22px |
| weight-regular / medium / strong | 400 / 500 / 600；宋体标题400，靠尺寸和段距，不给小字宋体强行加粗 |
| line-length | 会议文本38–48汉字，最大48em；对齐左侧，不两端硬拉伸 |
| space-1…10 | 4 / 8 / 12 / 16 / 20 / 24 / 32 / 40 / 48 / 64px |
| radius-sm / md / lg | 4 / 8 / 12px；不做纸张卷角或不规则边框 |
| control-sm / md；row | 36 / 40px；资源行48px；触摸目标44px |
| layout | 侧栏232px、详情352px；gutter32px、面板padding20px、组间32px；较宽视口才显示双阅读区 |
| border / ring | 分隔1px；输入1px control-border；焦点2px、offset3px |
| shadow-panel | 浅 `0 1px 2px rgba(38,44,32,.04)`；深 none；仅文档主面板，不给段落逐个加影 |
| shadow-popover | 浅 `0 4px 16px rgba(38,44,32,.10)`；深 `0 4px 16px rgba(0,0,0,.28)`，另有1px border |
| shadow-dialog | 浅 `0 16px 40px rgba(38,44,32,.16)`；深 `0 16px 40px rgba(0,0,0,.40)`，另有1px border |
| motion-feedback / popover / dialog | 120 / 160 / 200ms；`cubic-bezier(.2,.8,.2,1)`；动作柔和但不拖延 |
| reduced-motion / 高频动作 | 位移/缩放0ms；翻页、选任务即时；无纸张翻页动画 |

macOS 的中文 UI 使用 PingFang SC、纪要标题优先 Songti SC；Windows UI 使用 Microsoft YaHei UI / YaHei，纪要标题在未安装 Noto 时到 SimSun。中文宋体在 Windows 和 macOS 的笔画与标点不同，这是明确风险：实际观感不稳就统一无衬线。这里只引用系统字体，不分发字体文件。

## C：高密度控制台

让“哪个任务在跑、哪里需要回答、改了什么”先于长段说明进入视线。侧栏和任务列表更紧，日志/文件区成为有明确行列秩序的工作面；青色仅用于选择、链接、当前执行上下文，不做霓虹发光。中文讨论独立保持15px正文，等宽只用于代码、路径和技术值，避免把产品变成难读的终端仿制品。

### 浅色 / 深色完整功能色板

| 色彩令牌 / 用途 | 浅色 | 深色 |
| --- | --- | --- |
| bg | #EDF1F3 | #111920 |
| surface | #F9FBFC | #18232C |
| surface-raised | #FFFFFF | #23333F |
| surface-inset | #E5EBEF | #0D141A |
| text | #192A35 | #E2EDF3 |
| muted | #4F6472 | #A4BAC8 |
| disabled-text | #7C8A94 | #728B9A |
| border | #CBD6DE | #314654 |
| control-border | #738594 | #6B8C9F |
| hover | #E1E9EF | #263B49 |
| pressed | #D2DFE8 | #324D5E |
| accent | #006881 | #83CFE0 |
| accent-hover | #00566B | #A2DEEB |
| accent-pressed | #004656 | #C1EBF2 |
| on-accent | #FFFFFF | #102C35 |
| accent-soft | #DCEEF2 | #1D3B48 |
| focus | #006881 | #83CFE0 |
| info / info-soft | #235E86 / #E1EDF6 | #91C5EB / #203747 |
| warning / warning-soft | #86530D / #FCEDCF | #EDC581 / #3D3120 |
| success / success-soft | #206B4B / #E0F0E6 | #8CD2B2 / #1C3A2E |
| danger / danger-soft | #A2303E / #FBE6E9 | #F0A5AC / #43262D |
| danger-hover / danger-pressed 背景 | #F5D5DA / #F2D0D7 | #543039 / #643B44 |
| overlay | rgba(15,28,38,.36) | rgba(0,0,0,.60) |
| diff-add / diff-remove 底色 | success-soft / danger-soft | success-soft / danger-soft |

### 字体、尺寸与表面

| 令牌 | 具体值 |
| --- | --- |
| font-ui | `-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei UI", "Microsoft YaHei", "Noto Sans CJK SC", "Noto Sans SC", sans-serif` |
| font-mono | `"Cascadia Mono", "SFMono-Regular", Consolas, "Liberation Mono", "PingFang SC", "Microsoft YaHei UI", monospace`；不假定 Cascadia 已装 |
| type-caption / meta | 12px / 18px；13px / 18px |
| type-ui / discussion-body | 13px / 20px；15px / 25px |
| type-section / title | 15px / 22px；18px / 26px |
| type-display（首启） / code | 22px / 30px；13px / 19px |
| weight-regular / medium / strong | 400 / 500 / 600；列标题不大写英文、不靠字间距装饰 |
| line-length | 讨论约40–52汉字；日志保留原行、可横滚；不把中文信息挤进窄窄代码列 |
| space-1…8 | 2 / 4 / 8 / 12 / 16 / 24 / 32 / 40px；2px仅微间距，不作为正文段距 |
| radius-sm / md / lg | 2 / 4 / 6px；直线结构明确，不等于所有边缘必须为0 |
| control-sm / md；row | 28 / 32px；资源行36px；触摸目标44px，紧凑桌面态不是触屏态 |
| layout | 侧栏208px、详情320px；gutter16px、面板padding12px、组间16px |
| border / ring | 分隔1px；输入1px control-border；焦点2px、offset2px |
| shadow-panel | 浅/深 none；只靠表面与边界 |
| shadow-popover | 浅 `0 3px 12px rgba(16,32,44,.12)`；深 `0 3px 12px rgba(0,0,0,.36)`，另有1px border |
| shadow-dialog | 浅 `0 12px 32px rgba(16,32,44,.18)`；深 `0 12px 32px rgba(0,0,0,.48)`，另有1px border |
| motion-feedback / popover / dialog | 80 / 100 / 140ms；`cubic-bezier(.2,.8,.2,1)`；只为出现/关闭提供短反馈 |
| reduced-motion / 高频动作 | 0ms位移/缩放；切换任务、日志定位、过滤即时呈现 |

macOS 与 Windows 的中文 UI 回退同A；等宽在有 Cascadia Mono 时使用它，否则 macOS尝试 SFMono-Regular、Windows尝试 Consolas。这些等宽字面通常不能单独解决全部中文覆盖，后续中文回退仍必要；数字列使用 `tabular-nums`，不以“等宽字体肯定存在”为前提。

字体依据：[Microsoft YaHei / UI 字体说明](https://learn.microsoft.com/en-us/typography/font-list/microsoft-yahei)、[Apple 系统字体列表](https://developer.apple.com/fonts/system-fonts/)。这些资料说明字体家族与平台覆盖，不能替代目标设备对最终字形、字体可用性和缩放的检查。

## 推荐 A 的理由与共同验收门槛

A在中文长阅读、任务扫描、表单配置与代码审阅间最均衡；现有蓝色/中性色令牌可局部迁移，改动风险低，也无需为视觉特色增加字体包或组件库。B适合把会议记录当核心产物的使用者，C适合把执行与diff当主要工作面的开发者；圆桌需要兼顾这两种活动，A更适合默认方向。后续可以调整密度，首轮不同时交付三套可切换皮肤。

所有方向都要求：普通文字及状态文字至少4.5:1；必要控件边界与焦点对相邻背景至少3:1；触摸目标建议44px，桌面紧凑控件按真实命中面积和间距核验；禁用状态不承担关键提示。标准解释参见 [文字对比度](https://www.w3.org/WAI/WCAG21/Understanding/contrast-minimum)、[非文字对比度](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html)、[WCAG 2.2目标大小](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html)。hover、pressed、选中和浮层必须一起检查，不能只验默认状态。

本次已对表中最终色值做 sRGB 线性亮度计算，每方向每主题27组，共162组：主文字对6种表面、辅助文字对4种表面、选中前景、主按钮3状态、控件边框对3种表面、焦点对4种表面、4种状态文字、危险按钮hover/pressed。全部达到对应阈值；计算中曾发现偏弱的危险按下态及C的浅色输入轮廓，已修正。最小值如下，未包含disabled、装饰分隔、透明遮罩、字体抗锯齿和未实现的叠层效果，**不是整页WCAG认证**。

| 方向 | 浅色：文字最低 / 边框与焦点最低 | 深色：文字最低 / 边框与焦点最低 |
| --- | --- | --- |
| A | 4.60:1 / 3.07:1 | 4.55:1 / 3.30:1 |
| B | 4.99:1 / 3.01:1 | 4.85:1 / 3.25:1 |
| C | 4.88:1 / 3.17:1 | 4.75:1 / 3.64:1 |

字体大小和间距表以CSS px描述视觉目标，实施时字号可用rem承接缩放；不锁死系统缩放，不用截断掩盖所有长文本。窄窗口保留当前公司、页面标题与主动作，长日志只在自己的区域滚动。

## 推荐方向的导航结构

把“在哪家公司”“在处理哪件事”“管理什么资源”分开。布局是稳定左侧栏 + 主工作区 + 按需房间详情，审阅进入主工作区后收起详情；不额外增加一套常驻顶部导航。

| 区域（从上到下） | 条目与含义 | 范围 / 行为 |
| --- | --- | --- |
| 侧栏顶部 | 当前公司名称 + 切换；菜单内“管理公司” | 公司切换先行，长名省略但可展开；切换后明确重置公司内容上下文 |
| 房间 | “新建房间”、当前公司房间列表；房间项含状态和需要我处理的计数 | 最常用、可独立滚动；当前房间选中明确。待回答/待审阅可用现有房间任务状态汇总，后续实现不虚构后台接口 |
| 公司 | 团队、知识库、工作流、公司档案 | 高频资源在前；工作流是v0.2规划入口，本checkout router尚无该页，待实际路由/功能具备再显示可点击入口 |
| 公司·连接与权限 | 密钥、工具（MCP） | 可做一个可展开组，仍保留明确名称；避免用“高级”掩盖重要功能 |
| 侧栏底部·应用 | 插件、设置；连接状态；账户/退出放设置内 | 当前插件由全局 catalog/store供给且切公司保持/plugins，上升为应用级；模型端点与本机执行者设置也是应用级，不误标成公司资源 |
| 主区顶部 | 页面名或房间名、当前状态、一个最主要动作 | room还显示本轮议题，可展开全文；审阅页显示任务、执行者、文件变化、关闭审阅 |
| 房间详情 | 行动项 / 任务 / 进度；房间设置折叠区 | 沿用业务概念；需要回答/审阅的任务有文字提示，不只是彩色点 |

资源页面的统一 PageHeader 用20px标题 / 简短说明 / 操作区，gutter24px，标题与首组间24px。房间和审阅同为工作台标题20px，正文和diff自有滚动区；设置可保留专用二级导航或分节，但用户仍知道它是应用级配置，并返回先前工作位置而非总回首页。

A的初始响应式提案：≥1200px显示224px侧栏、主区、340px详情（仅房间）；769–1199px保留侧栏、把详情改按需抽屉，给主区留空间；≤768px侧栏也为抽屉，顶部合并公司与页名；审阅在所有尺寸优先主区。1200是初始几何选择，验收若主区仍过窄可调，不宣称它已经真机验证。普通页面没有无意义的右空栏。

选择标签、当前审阅任务和必要筛选应能在返回/刷新时恢复；不把每次hover、dialog开合都强行写URL。公司切换、未保存草稿与任务执行状态如何保留，实施前对齐现有数据模型；本轮不改路由和状态行为。

## 推荐方向的最小组件清单

所有组件用 React + CSS Modules + 原生变量；优先原生 HTML 行为，不自制复杂下拉行为。只抽取有实际复用的组件，不引入通用设计系统包。图标首选有限内联SVG，统一16/20px、1.5px笔画；需要大量图标时再评估按图标导入lucide，测构建体积后决定。

| 组件 | 最小外观与状态契约 | 圆桌中的用法 / 验收 |
| --- | --- | --- |
| Button 主 | accent底 + on-accent，36px；唯一主要动作优先；hover/pressed用表中值 | 开始讨论、保存、审阅、合并；busy保留宽度并明确动作结果 |
| Button 次 | surface底、control-border，hover/pressed中性底；同尺寸 | 编辑、重试、关闭、返回；不用全局brightness |
| Button 危险 | danger字/边界、danger-soft底；hover/pressed专色，明确动作名 | 删除来源、丢弃任务；保留确认或可撤销能力，不与主按钮争主位 |
| Input / Textarea + Field | label、描述、错误ID、required、disabled/readOnly、focus；输入底surface-inset | 路径/API/模型/指令；URL正确type，路径代码禁拼写检查，中文正文保留输入法行为 |
| Select | 先用原生select，背景/文字显式设置；label、focus、disabled与Field一致 | 公司、执行者、模型；只在真实搜索选择需求出现时做可访问combobox |
| Switch / Checkbox | boolean立即生效用switch；表单提交才生效用checkbox并写明 | 团队备忘开关、来源启用、执行者配置；整条label可点击，键盘Space有效 |
| StatusBadge | 13px / 20px，4px圆角，语义文字+小符号，五语义色 | 执行中=info，待回答/审阅=warning，合并=success，失败=danger，结束/排队=neutral；颜色非唯一信息 |
| Panel / Card | 常驻面板无阴影、16px padding、6px圆角或共享分隔；卡片仅用于可独立操作对象 | 房间详情、来源编辑、角色摘要；不把一段说明也包成卡 |
| Table / ListRow | 表头与列对齐、数字tabular、行高44px；长名可展开，行操作清楚 | 来源、任务和执行者比较；该是表格用table语义，小屏按信息优先级重排，不用假表格 |
| EmptyState / Loading / InlineAlert | 页级与面板级两档；空态给下一步，加载说明范围，错误靠近触发点 | 无房间、无来源、无diff、索引失败；长任务显示等待时间，不强制所有状态骨架屏 |
| Toast | success/error/info，role=status或合适的alert；正确符号，可关闭；长错误不自动消失 | 保留现有Toast演进，解决失败也显示勾号；鼠标/焦点停留时不突然消失 |
| Dialog / Drawer | 浮层token、标题、说明、初始焦点、Escape、焦点返回、背景不可交互、滚动约束 | 原生dialog优先；操作中防重复，成功关闭；抽屉不能只提供遮罩和Escape |
| Tabs | 选中样式、tablist/tab/tabpanel、roving tabindex、方向键与Home/End | RoomDetails与Team共同行为；切换后长内容布局稳定 |
| PageHeader / Toolbar | 20px标题、13px说明、主动作区与辅助信息分层 | 普通页/房间/审阅一致的视觉骨架；窄屏不丢标题语义 |

disabled使用专用前景与inset底，不给父容器统一opacity造成所有文字不可读；当前正在进行的说明仍使用正常文字。loading、empty、error必须在组件真实使用页验收，不能只有孤立样例。

## 实施拆分与可并行边界（后续任务，本轮不执行）

| 顺序 / 工作包 | 主要范围 | 依赖与并行性 | 完成标准 |
| --- | --- | --- | --- |
| 0：固定基线 | 捕获现有房间、资源页、审阅页的深浅截图；用合成数据覆盖长中文/路径和状态 | 先做；避免启动向导探测真实CLI或运行任务 | 有可重复的视口、数据、主题和截图，明确哪些是合成场景 |
| 1：令牌与基础契约 | tokens.css、Button/Field/Badge/Toast/Tabs/Dialog的实际复用部分 | 单一负责人改tokens；先落最常用控件，不一次造全库 | 双主题默认/hover/pressed/focus/disabled对比通过，键盘行为明确，现有页面不失去可用性 |
| 2A：主壳与导航 | HomePage、Layout、公司/全局分组、详情折叠、PageHeader | 依赖1；与2B并行，但PageHeader接口先确定 | 1024/1280/1440及断点附近无遮挡，侧栏首屏可发现主要入口 |
| 2B：资源与设置页 | Team、Knowledge、Settings、Wizard；再迁移Secrets/MCP/Plugins | 依赖1；不同页面可并行，共享组件修改集中回1 | 页标题、表单、危险操作、空/错/加载一致；不改业务数据语义 |
| 2C：讨论与执行/审阅 | RoomPage、RoomDetails、TasksPanel、ReviewPanel | 依赖1及2A的布局契约；这组内部先串行，避免共同改面板连接 | 中文输入法无回归；待回答/待审阅首屏可见；打开审阅为diff留空间、关闭恢复位置 |
| 3：合流验收与有限polish | 对照源码清单、真实浏览器和Electron，检查打包变化 | 等2A/B/C合流；一次集中修复再确认 | 浅/深、窄窗、键盘、错误、长数据通过；只修有证据的问题，不无止境换风格 |

并行指后续实施的工作包划分，不表示本轮已启动多个代理。共享 tokens、基础控件、router/AppShell 应明确单一写入者；页面负责人消费已有契约，发现缺口回传，不各自复制新按钮样式。

验收至少包括：1440×900、1280×800、1024×768、1200与768阈值两侧、390×844；Windows125%与浏览器200%缩放，macOS中文回退；全键盘完成开抽屉→切房→切tab→审阅→关闭→焦点返回；检查默认、长中文、空、加载、错误、待回答、待审阅、合并冲突。代码实施轮运行影响范围内typecheck/测试和web build；本轮只写文档，因此没有把产品测试冒充设计验收。

第一批最值得交付的是：**重新分组侧栏并让审阅占主区、统一按钮/状态/输入令牌、统一中文排版和页头节奏**。它们覆盖每天最常见的工作场景，能在保持现有技术栈的前提下明显提升整体完成度。
