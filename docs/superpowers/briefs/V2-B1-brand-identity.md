# V2-B1：圆桌品牌全套 —— 标志、字标、应用图标、站点图标与界面接入

你在 roundtable 单仓的一个 git worktree 里工作（分支 `codex/V2-B1`，从 `app-v1` 切出），依赖已装好，有完整本机权限（npm、Playwright、Python、看图、内置图像生成）。

## 背景与现状

产品「圆桌 / Roundtable」是一人公司的会议室兼执行台：一个人带一屋子 AI 岗位开会、拍板、派活、审阅。界面方向是 A「冷静协作台」（`docs/superpowers/ui/design-direction.md`，令牌在 `packages/web/src/styles/tokens.css`，主色 `#315F9D` 系）。

品牌现状很差：

- 桌面应用**没有图标**——`apps/desktop/electron-builder.yml` 没配 `icon`，打包日志写着 `default Electron icon is used`，用户装好后任务栏和标题栏是 Electron 默认图标。
- 网页没有 favicon（`packages/web/index.html` 里没有 `<link rel="icon">`，`packages/web/public/` 不存在）。
- 界面里的"品牌"只有侧栏左上角一个 home 图标按钮（`pages/HomePage.tsx` 的 `.brand`），空态用的是一个手画的"圆圈四点"图形（`WelcomePage`），登录 / 初始化 / 向导页只有文字标题。
- 用户原话："logo 也还是那样，没点新意，全套做吧。"

**Figma 说明**：本机 Codex 没有连接 Figma MCP（`~/.codex/config.toml` 里没有 figma 服务器），所以这次**直接以 SVG 为源文件设计**——这也是最终进仓库、进安装包的格式。如果以后接上 Figma，再把成品导进去。不要为此卡住。

## 先读

- `~/.codex/skills/frontend-design/SKILL.md`（先定意图再动手、结束前自我批评）；`~/.codex/skills/ui-ux-pro-max`（可查配色 / 风格资料，不照搬营销模板）。
- `docs/superpowers/ui/design-direction.md` A 方向的色板与字体表。
- `packages/web/src/pages/HomePage.tsx`（`.brand`）、`components/Layout.module.css`（`.brand`、`.emptyGlyph` 之类）、`pages/LoginPage.tsx` / `pages/SetupPage.tsx` / `components/AuthForm.tsx`、`pages/WizardPage.tsx` 头部、`pages/StyleguidePage.tsx`（总览页，最后要加一节「品牌」）、`packages/web/index.html`、`apps/desktop/electron-builder.yml`、`apps/desktop/src/main/index.ts`（`new BrowserWindow`）。

## 第一步：三个方向，各出一张概念板

用 SVG 手工绘制（干净的路径，不要位图描摹）。每个方向包含：标志（mark）、单色版、与中文字标「圆桌」+ 英文「Roundtable」的横排组合（lockup）。方向之间要有真实差异，例如：

1. **座席环**：一个圆环被切成若干段（座席），其中一段缺口像一个对话气泡的嘴——"围桌而坐、有人在说"。
2. **收敛**：几条弧线从不同方向汇聚到一点——"多个视角收敛成一个决定"，也呼应产品里的"收敛陈述"。
3. **「圆」字的负空间 / 几何化**：从汉字出发做一个能同时被中英文用户读懂的几何符号。

你也可以提出更好的第四个，但三个里必须有一个不是字面意义的"圆桌"。可以用内置图像生成工具出几张情绪参考图帮自己思考（放进 `docs/superpowers/brand/moodboard/`，标明是 AI 生成的参考，不是成品），但**成品必须是 SVG**。

硬性要求（三个方向都要满足）：

- 16px 下仍可辨认（这是 favicon 和标题栏的实际尺寸）；1024px 下耐看。
- 单色可用（纯 `currentColor`），在浅色底 `#F4F6F8` 与深色底 `#161B22` 上都成立；彩色版用 A 色板的蓝（`#315F9D` / 深色 `#A1C3F4`），最多再加一个克制的辅色。
- 没有渐变、发光、长阴影、3D；不要用 Inter 风格的默认感字标——中文字标用系统中文字体栈的粗体渲染后**转成路径**（或者手工绘制），避免安装机器缺字体。
- 作为 Windows 应用图标时放在一个圆角方块底板上（Windows 11 风格，圆角约 22%），底板用品牌蓝，标志用白；同时提供无底板的透明版。

把三个概念板渲染成 PNG（浅 / 深各一张，含 16 / 32 / 64 / 256 四个尺寸的标志和 lockup）放到 `docs/superpowers/brand/concepts/`，然后在 `docs/superpowers/brand/brand.md` 里写：三个方向各一段说明、16px 可辨认性对比、你的推荐与理由。**选定一个继续做全套**（用户没时间逐个审，你来决定，但要写清为什么；另外两个保留在 concepts 里）。

## 第二步：全套资产（选定方向）

源文件统一放 `packages/web/public/brand/`：

| 文件 | 说明 |
| --- | --- |
| `mark.svg` | 彩色标志，viewBox 正方形，无底板 |
| `mark-mono.svg` | 单色标志，`fill="currentColor"` |
| `mark-tile.svg` | 圆角方块底板 + 白色标志（应用图标用） |
| `lockup-horizontal.svg` | 标志 + 「圆桌」+ 「Roundtable」横排，文字已转路径 |
| `lockup-horizontal-mono.svg` | 单色横排 |
| `wordmark.svg` | 仅字标 |
| `favicon.svg` | 站点图标（深浅自适应：用 `<style>@media (prefers-color-scheme: dark)</style>` 切换填色） |
| `favicon.ico` | 16 / 32 / 48 多尺寸 |
| `apple-touch-icon.png` | 180×180，带底板 |
| `icon-192.png`、`icon-512.png` | 带底板，供 `manifest.webmanifest` |
| `manifest.webmanifest` | name「圆桌」、short_name「圆桌」、theme_color 随 A 色板、icons 指向上面两张 |

桌面图标放 `apps/desktop/build/`：`icon.ico`（16 / 24 / 32 / 48 / 64 / 128 / 256）、`icon.png`（1024×1024，带底板）。

**栅格化方法**（不加任何依赖）：用 Playwright CLI 把 SVG 渲染成 PNG，例如 `npx -y playwright@1.63.0 screenshot --channel chrome --viewport-size=256,256 "file:///<绝对路径>/mark-tile.svg" out-256.png`（SVG 根元素设 `width="100%" height="100%"`，或者写一个只含该 SVG 的最小 HTML 页面来精确控制尺寸与透明背景——Playwright 截图默认白底，透明底需要 `--omit-background`，CLI 若不支持就写一个 Node 脚本调用缓存里的 playwright 包：`node -e` 配合 `require('<npx 缓存里的 playwright>')`，U1a 的 `packages/web/tests/ui-browser-check.mjs` 里有拿缓存路径的办法）。多尺寸 ICO 用本机 Python 的 Pillow 12 组装：`Image.open(png).save('icon.ico', sizes=[(16,16),(24,24),...])`，或者逐尺寸渲染后合并。把整套生成过程写成可重复的脚本 `scripts/build-brand-assets.mjs`（或 `.py`），在 `brand.md` 里写明怎么跑。生成的 PNG / ICO **要提交进仓库**（构建时不重新生成），但要用脚本生成、不要手工导出。

## 第三步：接入

- `apps/desktop/electron-builder.yml`：`win.icon: build/icon.ico`；`apps/desktop/src/main/index.ts` 的 `BrowserWindow` 加 `icon`（开发态指向 `build/icon.png`，打包后 electron-builder 会嵌入 exe，看它的文档决定是否需要 `icon` 选项）。`npm -w @roundtable/desktop run dist:dir` 跑一遍确认不再出现 `default Electron icon is used`（设 `ELECTRON_BUILDER_CACHE=F:/.electron-cache`；这一步几分钟）。
- `packages/web/index.html`：`<link rel="icon" href="/brand/favicon.svg" type="image/svg+xml">`、`<link rel="alternate icon" href="/brand/favicon.ico">`、`<link rel="apple-touch-icon" href="/brand/apple-touch-icon.png">`、`<link rel="manifest" href="/brand/manifest.webmanifest">`；注意 Vite 的 `public/` 目录会原样拷到 dist 根，路径以 `/brand/...` 引用；后端静态服务（`--web-dist`）要能命中这些文件，起服务验证一次（`curl -I http://127.0.0.1:18795/brand/favicon.svg` 应为 200）。
- 新建 `packages/web/src/components/Brand.tsx`：`<BrandMark size />`（内联 SVG，`currentColor`，`aria-hidden`）和 `<BrandLockup />`；侧栏 `.brand` 按钮用 `BrandMark` 替代 home 图标（保留 `aria-label="圆桌首页"`）；`WelcomePage` 空态的"圆圈四点"改为由标志派生的插图（克制、单色、与 mark 同一几何语言）；登录 / 初始化卡片与向导头部加横排 lockup（深浅随主题）；`document.title` 不动。
- `/styleguide` 加一节「品牌」：标志各版本、16 / 32 / 64 / 256 尺寸、浅深底、lockup、应用图标预览、使用规则一句话。
- README 顶部加 `<p align="center"><img src="packages/web/public/brand/lockup-horizontal.svg" width="360"></p>`（GitHub 能渲染仓库内 SVG）。

## 自测与验收

1. `npm run typecheck`、`npm test`、`npm -w @roundtable/web run build`（dist 里有 `brand/`）、`npm -w @roundtable/desktop run dist:dir` 都通过；用 Pillow 读回 `icon.ico` 和 `favicon.ico` 列出所含尺寸。
2. 起服务（样例数据在 `.tmp-data/ui`，端口 **18795**；18787 / 18790 别碰）用 Playwright 截：侧栏标志（1440 浅 / 深）、登录页（新上下文）、向导头部、`/styleguide` 品牌一节、浏览器标签页图标无法截就用 `curl -I` 证明文件可达。逐张**看图**：16px 下标志是否糊成一团、深色底上是否够亮、和 A 方向的界面是否一个气质。不满意就改、再截。
3. `frontend-design` 自我批评：这是"又一个蓝色圆圈"，还是能在任务栏一堆图标里被认出来？

## 约束

- 不加运行时依赖，不加 devDependency（Playwright 走 npx 缓存，ICO 用本机 Pillow）。
- 只改：`packages/web/public/brand/**`、`packages/web/index.html`、`packages/web/src/components/Brand.tsx`（新）、`pages/HomePage.tsx` 与 `Layout.module.css` 里与品牌相关的几行、`LoginPage` / `SetupPage` / `AuthForm` / `WizardPage` 的头部、`StyleguidePage`、`apps/desktop/build/**`、`apps/desktop/electron-builder.yml`、`apps/desktop/src/main/index.ts` 的 icon 一行、`scripts/build-brand-assets.*`、`docs/superpowers/brand/**`、README 顶部。不动令牌、不动 `components/ui/*`。
- 中文注释与文案。不要 `git commit`。`.tmp-shots/`、`output/` 不要进仓库（已在 .gitignore）。
- 结束时五到八句总结：选了哪个方向、为什么、资产清单、生成脚本怎么跑、`dist:dir` 日志里图标那行现在怎么写、截图里发现并修掉的问题、剩余问题。
