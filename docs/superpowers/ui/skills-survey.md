# V2-U0：UI 设计 Agent Skills 调研与安装

调研日期：2026-10-01（Asia/Shanghai）。产品是中文 Electron / 浏览器生产力工具「圆桌 / 一人公司」：岗位讨论 → 行动项 → 本机编码代理执行 → 人工审阅合并；同时承载多公司、知识库、密钥、MCP、插件与工作流。实施必须保留 React 19 + CSS Modules + 原生 CSS 变量，不引入 Tailwind 或大型组件库。

## 结论

安装 **frontend-design、web-design-guidelines、ui-ux-pro-max** 三个技能，分别负责设计意图、规范审查、可查询的设计资料。它们互补，但都不能替代真实中文内容、浏览器验证和人的设计取舍。首轮 UI UX Pro Max 返回了营销页结构；缩窄查询后仍返回文档落地页，故没有采用其页面结构，也没有自动持久化生成结果。

设计建议见 [design-direction.md](design-direction.md)，代码审计见 [current-ui-audit.md](current-ui-audit.md)。本次未写产品代码、未提交 Git，也未安装产品运行时依赖。

## 搜索方法与统计口径

同时使用 web 搜索和 GitHub REST repository search，逐项覆盖以下原始关键词。GitHub 查询使用 `https://api.github.com/search/repositories?q=<URL 编码关键词>&sort=stars&per_page=4`。仓库搜索主要匹配名称、描述等字段，不能冒充覆盖所有 `SKILL.md` 的代码搜索；随后逐仓用 Contents / recursive Git Trees API 找实际技能，再读取原始文件。

| 关键词（web 与 GitHub 均已执行） | GitHub 实际返回的补充线索 |
| --- | --- |
| `agent skills frontend design` | `Leonxlnx/taste-skill`、`superdesigndev/superdesign-skill` |
| `SKILL.md ui design` | `bergside/design-md-firefox` 等小型仓库；不能仅据搜索排名判断质量 |
| `claude code skill ui ux` | `plugin87/ux-ui-agent-skills`、`dickwu/apple-design-skill` |
| `codex skill design system` | `dominikmartn/hue`、`educlopez/ui-craft` |
| `web design guidelines skill` | 检索较分散，回到指定 Vercel 上游验证 |
| `awesome claude skills design` | `bergside/awesome-design-skills`、`rohitg00/awesome-claude-design` |

web 搜索还发现 `hueyexe/frontend-agent-skills`、`Dammyjay93/interface-design` 与 `travisvn/awesome-claude-skills`，下表将其中有实质内容的仓库纳入比较。上述线索不等于推荐清单；未进一步读取的项目不做质量判断。

星数取本次 GitHub API 的 `stargazers_count`，是**整个仓库**的值，不是某个技能的星数。时间统一 UTC；“推送”取 `pushed_at`，只说明仓库有推送，不等于目标技能最近一次改动；“元数据更新”取 `updated_at`，可能包含非代码活动。数值是调研快照，不是持续同步。许可证以技能文件和实际 LICENSE 为准，API 返回 null 不直接推断“无许可证”。

## 候选比较

| 候选、仓库与实际入口 | 星数 | 最近推送 / 元数据更新（UTC） | 许可证依据 | 实际提供什么 | 框架依赖 | 对圆桌适用度与决定 |
| --- | ---: | --- | --- | --- | --- | --- |
| [anthropics/skills](https://github.com/anthropics/skills) · [skills/frontend-design](https://github.com/anthropics/skills/tree/main/skills/frontend-design) | 179,192 | 2026-09-29 02:20:07 / 2026-10-01 00:59:35 | 技能内 [LICENSE.txt](https://github.com/anthropics/skills/blob/main/skills/frontend-design/LICENSE.txt)：Apache-2.0；仓库 API license 为 null | 从产品内容推导配色、排版、布局；先定令牌与方向，再对照 brief、自我批评；不是组件库或令牌生成器 | 无 Tailwind / shadcn 强制依赖 | **高，安装**。能抑制模板化选择；明确约束为日常工作界面，跳过 hero、宣传文案等不适用部分 |
| [vercel-labs/agent-skills](https://github.com/vercel-labs/agent-skills) · [web-design-guidelines](https://github.com/vercel-labs/agent-skills/tree/main/skills/web-design-guidelines) | 31,769 | 2026-08-28 13:36:31 / 2026-10-01 00:45:40 | [README 的 License 段](https://github.com/vercel-labs/agent-skills#license) 标注 MIT；API license 为 null，根目录未见独立 LICENSE | 很短的审查入口；每次拉取外部 `command.md`，按可访问性、表单、焦点、响应式等输出 `file:line` | 无；清单里的 utility 示例可翻译为原生 CSS | **高，安装**。适合现有源码审计；它不是审美生成技能，外部清单会随时间变化 |
| [nextlevelbuilder/ui-ux-pro-max-skill](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill) · [.claude/skills/ui-ux-pro-max](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill/tree/main/.claude/skills/ui-ux-pro-max) | 132,031 | 2026-09-27 11:30:41 / 2026-10-01 01:04:38 | 根 [LICENSE](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill/blob/main/LICENSE)：MIT | Python 搜索脚本 + CSV 风格、颜色、字体、交互规则；`--design-system` 汇总建议，也可按 UX / 字体 / 技术栈检索 | Python 标准库；含 Tailwind、shadcn 条目，但不强制使用；可选 `--stack react` | **中，安装作资料库**。中文字体能查到，但总方案有明显落地页偏向，必须筛选并人工形成完整双主题令牌 |
| 同仓库 [.claude/skills/ui-styling](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill/tree/main/.claude/skills/ui-styling) | 132,031 | 同仓库：2026-09-27 11:30:41 / 2026-10-01 01:04:38 | 技能标注 MIT | shadcn 组件安装、Tailwind 配置和主题生成脚本 | **明确以 shadcn + Radix + Tailwind 为基础** | **低，不装**。和现有样式栈与依赖预算冲突，不要因同仓库同品牌就一起安装 |
| [pbakaus/impeccable](https://github.com/pbakaus/impeccable) · [.agents/skills/impeccable](https://github.com/pbakaus/impeccable/tree/main/.agents/skills/impeccable) | 73,027 | 2026-10-01 00:06:24 / 2026-10-01 01:03:48 | 根 [LICENSE](https://github.com/pbakaus/impeccable/blob/main/LICENSE)：Apache-2.0 | 当前入口版本 4.4.0；集中路由 `shape / critique / audit / polish / quieter / harden / extract` 等 playbook；Operate 模式重视任务、扫描和一致性 | 不依赖 Tailwind；当前 Setup 会调用上下文 launcher，二进制随包或首次运行下载，另有 PRODUCT / DESIGN 上下文和 hooks 机制 | **高，暂不装**。审查深度好，内容并不空洞；首批与已选技能功能重叠，并增加上下文工具链。后续需要连续 polish / critique 时优先复评，不按旧教程假定每个子命令都是独立技能 |
| [openai/skills](https://github.com/openai/skills) · [.curated](https://github.com/openai/skills/tree/main/skills/.curated) / `.experimental` | 27,828 | 2026-09-08 20:35:26 / 2026-10-01 00:31:43 | 仓库 [README](https://github.com/openai/skills#license) 要求逐技能查看许可证；明细见下一表 | 当前设计相关入口以 Figma 流程为主，另有浏览器 / 截图验证、特定平台开发 | Figma 依赖对应连接和设计文件；WinUI、ChatGPT Apps 是不同产品环境 | **中，首批不新增**。有价值但无现成 Figma 稿；Playwright / Figma 本地已存在，不重复覆盖 |
| [Dammyjay93/interface-design](https://github.com/Dammyjay93/interface-design) · [.claude/skills/interface-design](https://github.com/Dammyjay93/interface-design/tree/main/.claude/skills/interface-design) | 5,750 | 2026-06-20 11:32:45 / 2026-10-01 00:19:43 | 根 [LICENSE](https://github.com/Dammyjay93/interface-design/blob/main/LICENSE)：MIT | 面向工具界面的意图、层级、密度、表面层级、令牌与组件契约；检查 swap / squint / signature；可保存 system.md | 接受 CSS Modules；原生控件优先，也建议复杂交互使用成熟无样式组件 | **高，备选不装**。和 frontend-design + 本项目方向文档重叠；部分措辞偏绝对，如将 44px 混作 WCAG 通用要求，应用时仍须核对标准 |
| [Leonxlnx/taste-skill](https://github.com/Leonxlnx/taste-skill) · [skills/taste-skill](https://github.com/Leonxlnx/taste-skill/tree/main/skills/taste-skill) | 91,557 | 2026-09-26 09:01:50 / 2026-10-01 00:51:20 | 根 [LICENSE](https://github.com/Leonxlnx/taste-skill/blob/main/LICENSE)：MIT | 反模板设计、风格推导、redesign 预检，含具体系统和依赖选择 | 当前入口默认 Tailwind v4、React / Next 与 RSC；鼓励官方组件包、图像生成及营销资产 | **低，不装**。不是纯 Tailwind 专用，但默认路径偏营销页，反复覆盖这些指令的成本高于收益 |
| [hueyexe/frontend-agent-skills](https://github.com/hueyexe/frontend-agent-skills) · [design-systems-frontend-architecture](https://github.com/hueyexe/frontend-agent-skills/tree/main/design-systems-frontend-architecture) 等 | 15 | 2026-08-02 11:19:47 / 2026-09-29 20:25:21 | 根 [LICENSE](https://github.com/hueyexe/frontend-agent-skills/blob/main/LICENSE) 与技能均为 MIT | 信息架构、交互、设计系统、可访问性、UX 文案等独立清单；系统技能建议从令牌、少量核心组件和页面模板开始 | 接受 CSS Modules、原生 HTML、低 specificity；无指定组件库 | **中，不装**。方法具体，不是空文章；社区验证规模小，和已选清单重叠，先参考不扩大全局技能集 |
| [travisvn/awesome-claude-skills](https://github.com/travisvn/awesome-claude-skills) | 15,237 | 2026-04-28 19:30:24 / 2026-10-01 00:17:12 | 未查到：API 为 null，根目录仅 README、CONTRIBUTING、.gitignore | 技能发现目录，本次递归树没有 SKILL.md | 不适用 | **低（安装），不装**。可用来找上游，不能把链接目录当设计技能 |

这些数字可用各仓库 `https://api.github.com/repos/<owner>/<repo>` 复查；未来复查出现不同星数属正常。选择依据是内容适配和互补程度，不是星数排序。

## OpenAI 技能目录专项核对

已实际执行全局 skill-installer 的 `scripts/list-skills.py --format json`，以及 `scripts/list-skills.py --path skills/.experimental --format json`。前者返回 39 项（再用 Contents API 计数复核）；后者退出码 1，原始结果：`Error: Skills path not found: https://github.com/openai/skills/tree/main/skills/.experimental`。Git Trees API 在本次提交中也未见该目录，故实验技能记为**当前未找到**，不是“已全部评审”。

以下条目均位于 `skills/.curated/<名字>/SKILL.md`；共同仓库、星数与更新时间就是上表的 openai/skills 行，不能理解成每个技能各有 27,828 星。

| 名字 | 实际能力 / 依赖 | 许可证实查 | 适用度与决定 |
| --- | --- | --- | --- |
| `figma` | 读节点、截图、变量、资产，Figma MCP 到实现 | 技能 LICENSE.txt 为 Figma Developer Terms | 中；有设计稿后有用，本地已装，未覆盖 |
| `figma-create-design-system-rules` | 根据代码库生成 Figma 到代码的项目规则，要求 MCP | 对应 LICENSE.txt 未查到（404） | 中；本次没有 Figma 流程，不装 |
| `figma-code-connect-components` | 设计组件和代码组件映射 | 对应 LICENSE.txt 未查到（404） | 中；还没有成熟组件库和映射需求，不装 |
| `figma-create-new-file` | 创建 Figma / FigJam 文件，属于文件操作入口 | 对应 LICENSE.txt 未查到（404） | 低；不提升当前源码设计质量，不装 |
| `figma-generate-design` | 复用已发布设计系统，在 Figma 组装页面；还需 figma-use | 对应 LICENSE.txt 未查到（404） | 中；缺设计系统输入，不装 |
| `figma-generate-library` | 从代码建立 Figma tokens、组件、深浅主题；依赖 figma-use | 对应 LICENSE.txt 未查到（404） | 中；当前需要先决定本地设计语言，不装 |
| `figma-implement-design` | Figma 设计到生产代码，截图对照 | Figma Developer Terms | 中；非 Tailwind 限定，但没有 Figma 稿，不装 |
| `figma-use` | Figma Plugin API 操作规范 | 对应 LICENSE.txt 未查到（404） | 中；是工具使用能力，不是本次设计方向来源，不装 |
| `chatgpt-apps` | ChatGPT Apps SDK 的工具、widget 和 UI 集成 | Apache-2.0 | 低；不是 Electron 工作台，不装 |
| `winui-app` | C# / WinUI 桌面应用开发 | Apache-2.0 | 低；不是当前 Electron + React 栈，不装 |
| `playwright` | CLI 驱动浏览器验证 | Apache-2.0 | 高（验证）、中（设计）；本地已装，不重复安装 |
| `playwright-interactive` | 持久浏览器 / Electron 会话调试，要求相应运行工具 | Apache-2.0 | 高（后续验收）；本地已装，本次未运行界面验收 |
| `screenshot` | 系统截图辅助视觉检查 | Apache-2.0 | 中；不是设计技能，本次不额外安装 |

这里的“未查到”只说明检查的 LICENSE.txt 路径没有文件，不推断授权条款。`hatch-pet`、PDF、notebook 等虽可产出视觉内容，但不是此产品的前端设计能力，本次不作为 UI 候选。

## 安装与本地验证记录

使用预置 **skill-installer** 脚本安装，Windows 实际前缀为 `python -X utf8 C:/Users/张明/.codex/skills/.system/skill-installer/scripts/install-skill-from-github.py`；每项传 `--repo`、`--path`、固定 `--ref`，并显式指定 `--dest C:/Users/张明/.codex/skills`。以下参数可直接拼到前缀后复核来源；目录已存在时脚本会拒绝覆盖，复核不需要重装。

| 技能 | `--repo` | `--path` | 固定 `--ref` |
| --- | --- | --- | --- |
| frontend-design | anthropics/skills | skills/frontend-design | `8a1541c4a3ffa5a20a5a91de0dcf3f0bab1d1ef4` |
| web-design-guidelines | vercel-labs/agent-skills | skills/web-design-guidelines | `063bee94c3f4df8453406c830b0a7df0f2860278` |
| ui-ux-pro-max | nextlevelbuilder/ui-ux-pro-max-skill | .claude/skills/ui-ux-pro-max | `09170eec67eefd46a7ae85de61b40c194020f997` |

三个命令均返回 `Installed ... to C:/Users/张明/.codex/skills\<名字>`。安装前目录不存在；安装后 `Get-ChildItem C:/Users/张明/.codex/skills -Name`（PowerShell 的 `ls` 等价操作）确认三目录存在，原有技能保留。

已逐份读完安装后的 SKILL.md，并逐字节比对固定提交中的原始 SKILL.md，三项均相同。`ui-ux-pro-max` 的 `references/quick-reference.md`、`references/pro-rules.md`、`data/styles.csv` 均存在，五个 Python 脚本通过 AST 语法解析，设计系统、字体与 React 查询实际运行成功。使用 `python -B -X utf8` 避免生成字节码和 Windows 编码问题；无额外 pip 包安装。这里验证的是安装完整性和检索可运行，不是宣称技能已经让产品 UI 通过验收。

新增技能可在下一轮会话使用；本轮通过直接读取其内容完成应用。安装到 Codex 全局目录不会自动在 Claude Code / OpenCode 注册同名 slash command。

## 下一次怎么用

### frontend-design：先收敛方向，再实施

- 触发：`用 frontend-design 实施圆桌的冷静协作台方向`、新界面设计、重做页面层级。
- 输入：本产品说明、[设计方向](design-direction.md)、当前 tokens.css 与目标页面；明确中文、双主题、CSS Modules、依赖限制、具体真实内容。
- 步骤：说明使用者的当前任务 → 列紧凑的配色 / 字体 / 布局意图 → 检查是否只是换色模板 → 用推荐令牌实现有限页面 → 查看深浅色、长中文、空 / 错误 / 加载状态并批评结果。
- 输出：简短设计理由、令牌映射、页面改动和视觉验收依据。**本次只做到设计方案，不执行它的 build 阶段**。
- 校准：系统中文字体是有意识的性能与兼容选择；不为“与众不同”下载装饰字体或给工作台加 hero。

### web-design-guidelines：在现有文件上做可定位审查

- 触发：`用 web-design-guidelines 审计 packages/web/src，先报告不要修复`；也支持 review UI / audit design / check accessibility。
- 步骤：每次重新获取 [command.md](https://raw.githubusercontent.com/vercel-labs/web-interface-guidelines/main/command.md) → 读指定文件 → 逐分类审查 → 给出 `路径:行号 - 问题`，区分已证实、需运行验证、不适用。
- 输出：按文件定位的缺陷、严重度、具体修正目标；之后实施轮再用浏览器验证焦点、遮挡、断点和主题。
- 本次规则版本：`e3d624baaf29dc1fc645aff3e38f03e564d2d6b1`，`command.md` 最近提交时间 2026-08-18 00:21:06 UTC。技能本身被固定不意味着外部清单固定；审计时要记录两者。
- 校准：英文 Title Case、`&` 等文案规则不机械套到中文；原生 button 不需要额外造 Enter 处理；Vite 客户端页面不报告 SSR hydration 问题；“每个状态都进 URL”按实际返回 / 分享需要取舍。

### ui-ux-pro-max：查询资料，人工验收命中

- 触发：`用 ui-ux-pro-max 比较桌面生产力工具的配色、中文字体与密度`；也可针对焦点、表单、导航提出窄问题。
- 脚本实际路径：`C:/Users/张明/.codex/skills/ui-ux-pro-max/scripts/search.py`。不要照抄技能里的 `${CLAUDE_PLUGIN_ROOT}`，Codex 此安装方式没有那个项目路径。
- 步骤：提炼一个主要意图、少量关键词 → 全局方向用 `--design-system` → 检查返回类型与产品是否吻合 → 不吻合只缩窄重试一次 → 字体用 `--domain typography`，实现用 `--stack react` → 把合适的原则转换为本项目变量表。
- 输出：可复现查询、命中项、采纳 / 拒绝理由、人工整理的方案；**生成器不提供经过本项目验收的完整设计系统**。
- 本次实际查询：`productivity collaboration desktop --design-system -p Roundtable -f markdown`；重试 `developer tool dashboard --design-system -p Roundtable -f markdown`；补充 `Chinese readable interface --domain typography -n 2` 与 `keyboard focus accessible forms --stack react -n 2`。具体结果和筛选见设计方向文档。
- 不执行 `--persist` / `--force`，避免在允许目录之外生成 design-system；不运行 Tailwind / shadcn 安装脚本。即使结果给 Google Fonts、GSAP 或 Tailwind 示例，也不据此引入依赖。

## 建议的组合顺序

先读圆桌方向文档 → frontend-design 约束页面意图 → 仅对尚未解决的细节用 ui-ux-pro-max 检索 → 实施 → web-design-guidelines 对 diff 和关联界面复审 → 浏览器 / Electron 做范围明确的验收。不要每改一个按钮都同时加载完整风格库、全套审查和多个重复设计技能。
