# V2-B2：把圆桌的品牌与设计基础建成一个 Figma 文件

你在 roundtable 单仓的一个 git worktree 里工作（分支 `codex/V2-B2`，从 `app-v1` 切出）。这个目录已被 Codex 标记为信任，所以你能看到 Figma MCP 工具（前缀 `mcp__codex_apps__figma_…`，共 42 个）。这次主要产出在 **Figma 里**，仓库里只多一份说明文档。

## 先读

1. `~/.codex/skills/figma-use/SKILL.md`（**每次调用 `use_figma` 前必须加载**，含 Plugin API 规则：`return` 回传、颜色 0–1、字体先 `loadFontAsync`、分小步做）。
2. `~/.codex/skills/figma-generate-library/SKILL.md`（建变量 / 样式 / 组件的顺序与质量要求）。它要求"每阶段等用户确认"——**这次是无人值守运行，没人能确认**，你按下面锁定的范围直接做完，用 `use_figma` 的返回值自检代替截图确认。
3. 仓库：`packages/web/public/brand/*.svg`（标志、字标、横排组合、底板，最终稿）、`docs/superpowers/brand/brand.md`（品牌说明与三个方向）、`docs/superpowers/brand/concepts/*-mark.svg` / `*-lockup.svg`（另两个方向）、`packages/web/src/styles/tokens.css`（方向 A 全部令牌：浅深两套色、字号 / 行高、间距、圆角、阴影）、`packages/web/src/components/ui/README.md`（组件契约）、`docs/superpowers/ui/design-direction.md` A 节。

## 账号限制（必须遵守）

`whoami` 显示：账号 radius，团队「radius's team」（`planKey = team::1652968732877864449`），**Starter 计划、View 席位**。按 Figma 文档，这个档位的只读工具 **每月只有 20 次**（`get_metadata`、`get_screenshot`、`get_design_context`、`get_variable_defs`、`search_design_system`、`download_assets` 都算），写入类工具（`use_figma`、`create_new_file`、`upload_assets`）不限。所以：

- 整个任务里只读工具 **合计不超过 6 次**：开头 `whoami` 1 次（确认还是这个账号）、最后 `get_screenshot` 最多 2 次（品牌页、基础页各一张给人看）、其余留作备用。
- 所有结构检查都用 `use_figma` 里的代码 `return` 出节点名 / 数量 / 变量数来做。
- 如果 `create_new_file` 或 `use_figma` 因为席位 / 计划被拒（权限错误、文件数到上限之类），**立刻停下**，把原始错误写进总结，不要换方法硬试。

## 要建的东西（范围锁定，不要扩大）

1. **新建文件**：`create_new_file`，`editorType` Design，`fileName`「圆桌 · 品牌与设计基础」，`planKey` 用上面的团队。记下 `fileKey` 与文件 URL。
2. **页面结构**（`use_figma`）：`封面`、`品牌`、`基础 / 颜色`、`基础 / 字体与间距`、`组件`。删掉默认空页或改名为封面。
3. **品牌页**：用 `figma.createNodeFromSvg(svg字符串)` 把 `mark.svg`、`mark-mono.svg`、`mark-tile.svg`、`lockup-horizontal.svg`、`lockup-horizontal-mono.svg`、`wordmark.svg` 放进来（SVG 内容从仓库文件读出来后内嵌进 `use_figma` 的代码字符串；注意转义），每个外面套一个有名字的 Frame，排成一行一类；下面一行放 16 / 32 / 64 / 256 四个尺寸的 mark 实际大小示例，再下面放另外两个未选方向（`concepts/1-mark.svg`、`3-mark.svg` 与各自 lockup），标「未采用」。把 mark 做成一个 **Component**，命名 `Brand/Mark`，彩色与单色两个变体。
4. **基础 / 颜色**：按 `tokens.css` 建变量集合 `颜色`，两个模式 `浅色` / `深色`，变量名用 `bg` `surface` `surface-raised` `surface-inset` `text` `muted` `disabled-text` `border` `control-border` `hover` `pressed` `accent` `accent-hover` `accent-pressed` `on-accent` `accent-soft` `focus` `info` `info-soft` `warning` `warning-soft` `success` `success-soft` `danger` `danger-soft` `danger-hover` `danger-pressed` `overlay`（overlay 用 rgba，其它 hex→0–1），每个变量设 scopes 和 code syntax（WEB：`var(--xxx)`）。页面上放色板：每个变量一个 64×64 色块 + 名字 + 浅/深值文字，分两列。
5. **基础 / 字体与间距**：变量集合 `尺寸`（单模式）：`space-1…8`、`radius-sm/md/lg`、`control-sm/md`、`row`、`sidebar-width`、`details-width`、`page-gutter`、`panel-padding`；文本样式 `caption 12/18`、`meta 13/20`、`ui 14/22`、`body 15/26`、`section 16/24`、`title 20/28`、`display 24/32`、`code 13/20`（中文字体用 Figma 可用的「Microsoft YaHei」或退回「Noto Sans SC」，加载失败就用「Inter」并在总结里写明；code 用「Consolas」或「Roboto Mono」）；效果样式 `shadow-popover`、`shadow-dialog`（浅色值）。页面上放字阶样张（每级一行真实中文 + 数字）和间距条。
6. **组件**（只做四个，原子优先，全部绑定变量）：`Button`（variant：primary / secondary / danger / ghost × size：sm 32 / md 36，自动布局，文字属性，可选左侧图标实例位）、`StatusBadge`（tone：neutral / info / warning / success / danger，带可选小圆点布尔属性）、`Input`（default / focus / error / disabled 四态，surface-inset 底 + control-border）、`Panel`（标题 + 动作区 + 内容插槽，surface 底 1px border 6px 圆角 16px 内边距）。每个组件独立放在「组件」页里一个区块，带一行说明文字。
7. **封面页**：大 lockup + 一句话「一人公司的会议室兼执行台」+ 版本「v0.2.1 · 2026-10-01」+ 文件里有什么的目录。

每一步都拆成多次小的 `use_figma` 调用（技能里反复强调这点），每步 `return` 出创建的节点 id 和名字，下一步用这些 id。字体一律先 `loadFontAsync`。

## 产出到仓库

`docs/superpowers/brand/figma.md`：文件链接与 fileKey、页面与主要节点清单（名字 + id）、变量集合与数量、文本 / 效果样式清单、组件清单、你最终用了哪些字体、只读工具一共调了几次、遇到的限制。两张 `get_screenshot` 的图保存到 `docs/superpowers/brand/figma/`（PNG）。

## 约束

- 不改任何产品代码；不装依赖；不要 `git commit`。
- 只读 Figma 工具总次数 ≤ 6，超限前停手。
- 中文写作。结束时五到八句总结：文件链接、建了什么、字体回退情况、只读调用次数、被拒或没做成的部分。
