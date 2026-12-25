# 圆桌品牌：合流定点

2026-10-01 · V2-B1 · 方向 A「冷静协作台」。三组标志均为手绘 SVG 路径；未使用位图描摹、图像生成或在线字体。最终采用第二方向，另外两个方向保留用于追溯，不作为可切换皮肤。

## 三个方向与选择

**座席环**把四个座席编排成开口圆环，右下座席伸出一个发言口。它最直接地解释「圆桌」，单色与反白都成立；但缩小后首先被看成分段圆圈，发言口的意义要到 32px 才清楚，与常见协作、加载类图形的距离不足。[浅色概念板](concepts/1-light.png) / [深色概念板](concepts/1-dark.png)。

**合流定点（选定）**让上下两条弧线汇入同一出口，再以独立方点结束。弧线对应不同岗位的意见，方点对应人的确认与可执行的决定，间隙表达「讨论之后还有判断」。它不画桌子、不画聊天气泡：产品既开会也执行，品牌应当记住讨论如何落地。左侧开放、右侧收束的不对称轮廓是辨识点，蓝色只负责与工作台融合。[浅色概念板](concepts/2-light.png) / [深色概念板](concepts/2-dark.png)。

**圆字印**以「囗」构成外框，将内部「员」压缩为两层横向结构，下面留出口，兼有汉字与桌面/终端的读法。对中文用户关联较强，在 16px 仍能分开内外两层；但容易被误读为「月」、显示器或终端图标，应用底板又叠了一层方框，因此未选。[浅色概念板](concepts/3-light.png) / [深色概念板](concepts/3-dark.png)。

每张 1200×800 概念板包含彩色、纯单色的 16 / 32 / 64 / 256px 实际尺寸标志、两种横排组合，以及蓝底白标应用预览。对应 SVG 与独立标志/组合源文件均在 `concepts/`。最终应用图另检查了 1024px 渲染。

| 16px 实际显示比较 | 保留下来的特征 | 代价 |
| --- | --- | --- |
| 座席环 | 四段粗弧、中心留白、右下外伸 | 最先读成圆环，发言语义较弱 |
| 合流定点 | 开叉弧线、独立方点、两者间隙 | 无法仅靠图形读出「圆桌」，需靠连续使用建立关联 |
| 圆字印 | 方框与双层内横 | 汉字细节被压缩，易与终端图形混淆 |

推荐第二方向的理由是轮廓而非故事：它是三者中唯一没有闭合外框的标志，在一排蓝底图标里仍有「两路 → 一点」的区别。最小尺寸不添加座位点、细线或字幕；主干与方点在 64 单位母版中间隔 6 单位，即 16px 下 1.5px，带底板缩至 80% 后仍保留约 1.2px。

## 几何、颜色、字标

- 标志母版 `viewBox="0 0 64 64"`，仅填充路径，无描边、渐变、阴影、发光或滤镜；上下镜像保持稳定，右侧方点提供视觉方向。
- 浅底 #F4F6F8 使用 #315F9D，深底 #161B22 使用 #A1C3F4；纯单色用 `currentColor`，应用底板固定 #315F9D，标志 #FFFFFF。没有增加辅色。
- 应用底板半径 14/64 = 21.875%；内部标志缩至 80%，四角透明。透明独立标志是 `mark.svg` / `mark-mono.svg`。
- 中文为本机 **Microsoft YaHei UI Bold 48**，英文为 **Segoe UI Semibold 32**；中文更有重量，英文以正常大小写安静并列，不使用 Inter 或全大写字距。
- 使用 Windows WPF `FormattedText.BuildGeometry().GetOutlinedPathGeometry()` 将两段字标直接转成矢量路径，非栅格描摹；最终字标不含 `<text>`，不需要安装字体。`wordmark.svg` 是提交的字体轮廓母版，重建时直接复用，避免操作系统字体升级改变字形。
- 组合母版宽高 366:64；不要拉伸、旋转、替换方点或额外加框。透明标志外侧至少留出边长 1/8 的安全空间；独立标志最小 16px，完整双语横排建议至少 220px 宽。
- `mark.svg` 是浅底固定蓝。深色界面使用继承主题色的 `BrandMark`；`mark-mono.svg` / `lockup-horizontal-mono.svg` 需内联才能继承宿主 `currentColor`，通过 `<img>` 打开时默认黑色。`favicon.svg` 自带系统主题媒体查询，彩色横排也自适应系统主题，适用于 README 图片。

## 资产清单

Web 源文件与发布文件都在 `packages/web/public/brand/`：

| 文件 | 用途 |
| --- | --- |
| `mark.svg` / `mark-mono.svg` | 透明彩色 / 单色标志 |
| `mark-tile.svg` | 应用底板矢量母版 |
| `lockup-horizontal.svg` / `lockup-horizontal-mono.svg` | 彩色 / 单色双语横排 |
| `wordmark.svg` | 已转路径的双语字标母版 |
| `favicon.svg` / `favicon.ico` | 系统浅深自适应 SVG / 16、32、48px ICO |
| `apple-touch-icon.png` | 180×180，带底板 |
| `icon-192.png` / `icon-512.png` | 192×192 / 512×512，带底板 |
| `manifest.webmanifest` | 名称「圆桌」、A 方向蓝、上述图标路径 |

桌面文件在 `apps/desktop/build/`：`icon.png` 为 1024×1024；`icon.ico` 含 16 / 24 / 32 / 48 / 64 / 128 / 256。PNG、ICO 均为脚本生成的仓库文件，正常构建不重新生成。Manifest 的图标声明为 `any`，没有误标为需要额外安全区的 `maskable`。

## 重建

仓库根目录运行（无需安装项目依赖）：

```powershell
node scripts/build-brand-assets.mjs
```

脚本从本机 npm 的 `_npx` 缓存寻找 Playwright，使用已安装的 Chrome 无头渲染与 Python Pillow 组装 ICO。如需指定缓存路径：

```powershell
node scripts/build-brand-assets.mjs 'C:/完整路径/node_modules/playwright/index.mjs'
```

没有缓存时先运行 `npx -y playwright --version`；可用 `PLAYWRIGHT_MODULE` 指定模块、`PYTHON` 指定 Python 可执行文件。环境需要 Node 22+、Chrome 和 Pillow，本次 Pillow 为 12.2.0，不向 package.json 添加任何依赖。

脚本会重建三方向 SVG / 六张概念板、发布 SVG、PNG、ICO、manifest 以及 `Brand.tsx`，字标从已提交的 `wordmark.svg` 读取。修改几何请改脚本中的路径；修改字形请更新字标母版后重建。临时逐尺寸 PNG 放 `.tmp-shots/brand-build/`。每个 ICO 帧独立按目标分辨率渲染，不靠缩小一张大 PNG，也不手工导出。

## 接入与桌面图标依据

侧栏首页链接保留 `aria-label="圆桌首页"`，标志本身 `aria-hidden`；欢迎页使用同一标志放大为克制的单色插图。登录卡片上方使用双语组合，初始化页实际复用 `WizardPage`，因此在共享向导头部接入一次即可覆盖两个入口。`BrandLockup` 暴露「圆桌 Roundtable」可访问名称，图形文字不重复朗读。`document.title` 未改。

样式总览的「品牌」位于首屏，分别锁定浅深样本的 `color-scheme`，并展示尺寸、单色、组合、应用图标和用法。README 顶部引用仓库 SVG；HTML 声明 SVG favicon、ICO 后备、Apple 图标与 manifest。Vite 将 `brand/` 原样复制，后端 `--web-dist` 直接提供这些资源。

`win.icon: build/icon.ico` 负责 EXE 资源；开发时 `BrowserWindow.icon` 指向 `out/main/../../build/icon.png`，打包后为 `undefined`，由 Windows 读取 EXE 图标。依据 [Electron BaseWindowConstructorOptions 的 icon 说明](https://www.electronjs.org/docs/latest/api/structures/base-window-options)：Windows 可省略该项以使用可执行文件图标。本次另用 Windows `ExtractAssociatedIcon` 读回生成的 EXE 并看图，确认其图形是新标志。

## 验证记录与自我批评

- `npm run typecheck` 通过。
- `npm test` 通过：core 540、server 36、web 105，共 681 项，0 失败、0 跳过。
- `npm -w @roundtable/web run build` 通过，dist 中有完整 `brand/`。仍有现有主包大于 500kB 的 Vite 提示，不在本次品牌范围内调整拆包。
- 设置 `ELECTRON_BUILDER_CACHE=F:/.electron-cache` 后，`npm -w @roundtable/desktop run dist:dir` 通过。**日志没有新增「icon=…」成功行，原来的 `default Electron icon is used` 警告消失**；真实后续行是 `updating asar integrity executable resource executablePath=release\win-unpacked\Roundtable.exe` 和 `signing with signtool.exe path=release\win-unpacked\Roundtable.exe`，不把这些行单独当成图标正确的证据，另有 EXE 图标读回检查。
- Pillow 读回确认两个 ICO 尺寸分别为上述 7 档和 3 档。
- 用 `.tmp-data/ui` 样例在 **18795** 启动真实后端，`curl -I /brand/favicon.svg` 为 **200 OK**、`image/svg+xml`；随后复制到 `.tmp-shots/brand-fixture`，仅在副本设置临时密码，以新上下文验证真正的登录页。18787 / 18790 未操作。
- Playwright 1440×900 浅深色：侧栏、欢迎空态、向导头部、品牌总览、真实登录页均截图并逐张看图；375px 登录页和向导无横向溢出；页面 JS 异常为 0。12 个品牌资源全部 HTTP 200，响应与 source/dist 逐字节一致；另检查 favicon 的计算填色确实随系统媒体查询切换。截图、检查脚本与日志在 `.tmp-shots/brand-*`，不纳入仓库。
- 看图修正：首次字体转路径因 PowerShell 5 的 UTF-8 解码出现错误字形，改为明确 Unicode 字符后重导；概念板单色组合曾未传递 `currentColor`，现已修正；总览两个样本最初都跟随宿主主题，现已各自固定；固定蓝资产在深主题预览时加浅底，避免误导其用法。

**frontend-design 自我批评：**它没有依赖「蓝色圆圈」来获得产品感。识别来自开叉曲线与停顿方点，16px 的关键间隙仍可见，1024px 没有靠细节填空；在工作台中标志保持小而清楚，字标没有夺走页面标题的任务。它的代价是抽象，初看也可能联想到合流或分叉工具，不能承诺用户第一次看到就联想到会议。对比三个方向后，这个代价比座席环的泛化和圆字印的终端误读更可接受。

验证边界：已完成解包桌面构建和 EXE 图标读回；没有执行安装向导，也没有验证 Windows 任务栏旧图标缓存刷新。favicon 跟随系统主题，页面中的标志跟随应用显式主题。没有变更已有后端改动、设计令牌或 UI 基础组件，也未创建 git commit。
