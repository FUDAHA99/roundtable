# V2-U0：调研 GitHub 上的 UI 设计技能，安装并给出我们的设计方向

你在 roundtable 单仓的一个 git worktree 里工作（分支 `codex/V2-U0`）。这次**不写产品代码**，是调研 + 安装技能 + 写三份文档。你有网络和 web 搜索权限。

## 产品背景（写文档时要用）

「圆桌 / 一人公司」是一个桌面应用（Electron + 内置 Hono 后端 + React 19 前端，也能以服务器模式跑在浏览器里）。一个人开一家“公司”，公司里有若干 AI 岗位（CEO、架构师、QA……），在“房间”里开圆桌会议讨论议题，讨论产生行动项，行动项派给本机的编码代理（Claude Code / Codex / OpenCode）去真实改代码，人再审阅合并。v0.2 加了多公司、知识库、密钥库、MCP 工具、插件、工作流（定时开会 → 自动派发 → 审阅门 → 通知）。

界面语言是中文；用户是一个人，长时间盯着它工作，所以要像一件正经的桌面生产力工具：安静、克制、信息密度适中、层级清楚、深浅色都好看，不要“AI 生成的通用模板感”（渐变紫、到处发光、大圆角卡片堆叠、Inter 字体一把梭）。

前端技术栈：React 19 + Vite + zustand + react-router v7 + **CSS Modules + 原生 CSS 变量**（`packages/web/src/styles/tokens.css` 是全部设计令牌，不到 80 行）。没有 Tailwind，没有组件库，没有图标库，不打算引入大依赖；可以接受加一个很小的图标方案（例如内联 SVG 或 lucide 这种可按需 tree-shake 的）。

## 第一部分：调研 GitHub 上的 UI 设计技能（Agent Skills）

“技能”指给编码代理用的 `SKILL.md` 包（Claude Code / Codex / 通用 agent skills 格式）。目标：找出真正能提升“代理做前端设计”质量的技能，而不是泛泛的 UI 文章。

1. 用 web 搜索 + GitHub 搜索，至少覆盖这些关键词：`agent skills frontend design`、`SKILL.md ui design`、`claude code skill ui ux`、`codex skill design system`、`web design guidelines skill`、`awesome claude skills design`。
2. 一定要看看这些已知候选（如果存在），并补充你自己找到的：
   - `anthropics/skills` 里的 `frontend-design`
   - `vercel-labs/agent-skills` 里的 `web-design-guidelines`（审查界面是否符合设计规范）
   - `nextlevelbuilder/ui-ux-pro-max-skill`（风格 / 配色 / 字体搭配的设计智库）
   - `pbakaus/impeccable`（前端设计技能集，有 polish / critique / audit 等子命令）
   - `openai/skills` 的 `.curated` 与 `.experimental` 目录里和前端 / 设计相关的任何技能（用 `~/.codex/skills/.system/skill-installer/scripts/list-skills.py` 和 `--path skills/.experimental` 列出来看）
   - 其它你搜到的、星数或活跃度说得过去的
3. 对每个候选记录：仓库、星数、最近更新时间、许可证、它实际提供什么（检查清单？令牌生成？风格库？审查流程？）、是否依赖 Tailwind / shadcn / 特定框架、对我们这种“CSS Modules + 原生变量、中文界面、桌面工具”的适用度（高 / 中 / 低，一句理由）。
4. 选出 **2 到 4 个** 最值得装的，用 skill-installer 的脚本装到 `~/.codex/skills/<名字>`（`python ~/.codex/skills/.system/skill-installer/scripts/install-skill-from-github.py --repo <owner>/<repo> --path <路径>`，或 `--url`）。装完 `ls ~/.codex/skills` 确认，并把每个技能的 `SKILL.md` 读一遍，总结“下一次做设计实施时该怎么用它”（触发词、步骤、输出物）。
5. 如果某个技能只是 Tailwind/shadcn 专用、或者内容空洞，直接写明不装的理由。

写成 `docs/superpowers/ui/skills-survey.md`：候选表格 + 决定 + 每个已装技能的用法小结。

## 第二部分：审计现在的界面

读 `packages/web/src`（重点：`styles/tokens.css`、`components/Layout.module.css`、`pages/HomePage.tsx`、`pages/RoomPage.tsx` + `.module.css`、`pages/SettingsPage.tsx` + `.module.css`、`pages/TeamPage.tsx`、`pages/KnowledgePage.tsx`、`components/RoomDetails.tsx`、`components/TasksPanel.tsx`、`components/ReviewPanel.tsx`、`pages/WizardPage.tsx`）。如果你装的技能里有“审查 / audit”类流程（例如 web-design-guidelines），按它的清单跑一遍。

写成 `docs/superpowers/ui/current-ui-audit.md`，要具体到文件和选择器：
- 设计令牌：缺什么（层级阴影、字重阶、字号阶、语义色如 warning / info、焦点环、动效时长、密度变量……），哪些硬编码颜色和尺寸散落在各个 `.module.css` 里（用 grep 统计一下 `#` 色值与 px 的出现）。
- 布局与导航：三栏布局、侧栏导航（房间列表 + 7 个页面链接堆在底部）的问题；页面之间头部 / 标题 / 间距是否一致。
- 组件：按钮没有主 / 次 / 危险层级（全靠 `filter: brightness`）、表单控件、表格 / 列表、徽标、空态、加载态、错误态各页各写一套的情况。
- 字体与中文排版：系统字体栈、行高、字号对中文是否合适；数字 / 代码用不用等宽。
- 深色模式、可访问性（对比度、焦点）、响应式（现在已有 ≤768 / ≤960 断点）。
- 排一个“最影响观感的 10 个问题”清单。

## 第三部分：给出设计方向

结合装好的技能（如果 ui-ux-pro-max 之类有风格 / 配色 / 字体推荐流程，就用它跑一遍我们的产品描述），写 `docs/superpowers/ui/design-direction.md`：

- 给 **三个** 可选方向，每个一段定位描述 + 一套具体的令牌值（浅色 + 深色完整色板、字体栈（必须对中文友好，说明 Windows / macOS 各自回退）、字号与行高阶、间距阶、圆角、阴影 / 边框策略、动效时长）+ 一句“它在圆桌这个产品里会是什么感觉”+ 风险。方向之间要有真实差异（例如：一个偏 Linear / Notion 式的冷静工具风，一个偏编辑 / 纸面质感的温暖风，一个偏终端 / 开发者工具的高密度风），但都必须是“正经桌面生产力工具”，不要营销页风格。
- 推荐一个，说理由。
- 为推荐方向写出：导航结构建议（侧栏信息架构：房间 vs 公司级页面 vs 全局设置怎么分组）、组件清单（按钮 3 层级、输入、选择、开关、徽标、卡片 / 面板、表格、空态、Toast、对话框、标签页）、以及实施拆分建议（哪些能并行、先做什么）。
- 文档里不要放大段代码，令牌值用表格。

## 约束

- 只在 worktree 的 `docs/superpowers/ui/` 下写文件；技能装到 `~/.codex/skills/`。**不要改 `packages/` 下任何文件。**
- 不要 `git commit`。
- 中文写作，术语后可附英文。
- 不要编造星数和更新时间：写的每个数字都要是你实际查到的，查不到就写“未查到”。
- 结束时三到五句总结：装了哪些技能、推荐哪个方向、你最想先改的三个地方。
