# T5：前端空壳 `packages/web`

你在 roundtable 单仓的一个 git worktree 里工作（分支 `codex/T5`）。仓库是 npm workspaces（`packages/*`、`apps/*`），根目录已有 `packages/core`（核心库）和 `packages/server`（Hono 后端，已实现认证、设置、模型发现、执行者检测、WebSocket）。先在仓库根目录运行 `npm install`。

## 目标

建立 `packages/web`：React 19 + Vite + TypeScript 的单页应用骨架，能构建成静态文件由后端托管，也能在开发时用 Vite 代理连本机后端。本任务只做**壳和两个页面**：登录/初始化页、设置页；三栏布局先放占位。房间、讨论室等页面在后续任务做。

## 技术约定（不要换）

- React 19，Vite 6+，TypeScript strict，`"type": "module"`。
- 状态用 `zustand`；样式用 CSS Modules（`*.module.css`），不引 UI 框架、不引 CSS-in-JS。
- 路由用 `react-router` v7（`react-router-dom` 的现代形态，`createBrowserRouter`）。
- 全部文案中文。
- 不引其他运行时依赖。开发依赖只要 `vite`、`@vitejs/plugin-react`、`typescript`、`@types/react`、`@types/react-dom`。

## 后端接口契约（已实现，直接对接；所有请求同源，Cookie 会话，`credentials: 'include'`）

错误一律 `{ code: string, message: string }`，HTTP 状态：400 参数错、401 未登录、403 密码错/令牌无效、409 已初始化过、423 服务未初始化、429 尝试过多、404 不存在、500 内部错误。

| 方法 路径 | 请求 | 响应 |
|---|---|---|
| `GET /api/health` | — | `{ status: 'ok', mode: 'desktop'\|'server', version }` |
| `GET /api/auth/status` | — | `{ mode, passwordSet: boolean, authenticated: boolean }` |
| `POST /api/auth/setup` | `{ password }`（≥6 位） | `{ ok: true }` 并设 Cookie；已设过 → 409 |
| `POST /api/auth/login` | `{ password }` | `{ ok: true }` 并设 Cookie；错 → 403 `invalid_credentials`；锁定 → 429 |
| `POST /api/auth/logout` | — | `{ ok: true }` |
| `GET /api/auth/me` | — | `{ authenticated: true, createdAt }`；未登录 401 |
| `GET /api/settings` | — | 见下 Settings 视图 |
| `PUT /api/settings` | 任意子集：`{ llm?: { baseUrl?, defaultModel?, models?, apiKey? }, executors?: {...}, execution?: {...}, ui?: {...} }`；`llm.apiKey` 只写，传空串表示清除 | 更新后的 Settings 视图 |
| `POST /api/llm/discover-models` | `{ baseUrl?, apiKey? }`（都可省，省则用已保存的） | `{ baseUrl, models: string[] }`；失败 400，`code` 为 `llm_unreachable` / `llm_http_error` / `llm_bad_response` |
| `GET /api/executors?probeLogin=0|1` | — | `{ executors: ExecutorInfo[] }`，`ExecutorInfo = { id: 'claude'\|'codex'\|'opencode', found, path?, version?, loggedIn?, error? }`（现在可能返回空数组，页面要能处理） |

Settings 视图：
```ts
{
  auth: { passwordSet: boolean },
  llm: { baseUrl: string, defaultModel: string, models: string[], apiKeySet: boolean },
  executors: { default: 'claude'|'codex'|'opencode', claude: { enabled, path }, codex: {...}, opencode: {...} },
  execution: { defaultPolicy: 'sandbox'|'full', allowFull: boolean, timeoutMinutes: number, keepDiscardedDays: number },
  ui: { theme: 'system'|'light'|'dark', locale: 'zh-CN' },
  secretsEncrypted: boolean
}
```

WebSocket：`ws(s)://<同源>/ws`，升级时带 Cookie；客户端发 `{ type: 'subscribe', roomId }` / `{ type: 'unsubscribe', roomId }` / `{ type: 'ping' }`；服务端发 `{ type: 'batch', events: ServerEvent[] }`（`ServerEvent = { type: string, roomId?: string, ...其他字段 }`）和 `{ type: 'pong' }`。本任务只要把连接、重连、订阅封装好并在首页显示"已连接/重连中"，不处理具体事件。

桌面模式登录：窗口会打开 `/api/auth/local?token=...`，后端设 Cookie 后 302 到 `/`。前端不用管令牌，只要 `/` 加载时按 `GET /api/auth/status` 判断去向。

## 必须产出

```
packages/web/
  package.json            name @roundtable/web；scripts: dev / build / typecheck（tsc --noEmit）
  tsconfig.json           extends ../../tsconfig.base.json，加 jsx: react-jsx、lib DOM、module ESNext、moduleResolution Bundler、noEmit
  vite.config.ts          plugin-react；dev server 代理 /api 与 /ws（ws: true）到 http://127.0.0.1:8787；build.outDir 'dist'
  index.html
  src/main.tsx            挂载 + RouterProvider
  src/app/router.tsx      路由：/ 、/setup、/login、/settings；根 loader 调 /api/auth/status 决定跳转：未初始化→/setup，未登录→/login
  src/api/client.ts       `api<T>(path, init?)`：同源 fetch，credentials include，非 2xx 抛 ApiError { status, code, message }；401 时全局跳 /login，423 时跳 /setup
  src/api/ws.ts           `connectWs()` 返回 { subscribe(roomId), unsubscribe(roomId), onBatch(handler), status$ }；指数退避重连（1s 起，最多 30s），重连后重新发所有订阅
  src/stores/session.ts   zustand：status（mode/passwordSet/authenticated）、refresh()、logout()
  src/stores/settings.ts  zustand：settings、load()、save(patch)、discoverModels()、executors、loadExecutors(probeLogin)
  src/pages/SetupPage.tsx / LoginPage.tsx   密码表单；错误信息显示后端 message；429 显示秒数
  src/pages/SettingsPage.tsx  三块：模型端点（baseUrl、密钥输入框（已设时显示"已保存，留空不改"）、发现模型按钮、模型下拉选默认）、执行者（三行：名字、启用开关、找到/未找到、版本、登录状态、错误原文；"重新检测"与"检测并试登录"两个按钮）、执行（默认权限档、允许全权限、超时分钟、保留天数）；保存按钮；保存成功 toast
  src/pages/HomePage.tsx  三栏布局壳：左栏（"房间"占位列表 + 底部"公司档案 / 团队 / 设置"入口）、中栏（占位文字"选择或新建一个房间"）、右栏抽屉占位；顶部显示 WS 连接状态与"退出登录"
  src/components/Toast.tsx、Layout.module.css 等
  src/styles/tokens.css   CSS 变量：颜色（浅色/深色两套，按 prefers-color-scheme 与 data-theme）、间距、字号、圆角
```

`packages/server/src/app.ts` 会用 `--web-dist packages/web/dist` 托管你构建的产物，路径都是相对 `/` 的，别用绝对 CDN 地址。

## 验收

- 根目录 `npm run typecheck` 与 `npm test` 通过（web 包没有测试也要有 `typecheck` 脚本并通过；`npm test -ws --if-present` 会跳过没有 test 脚本的包）。
- `npm -w @roundtable/web run build` 成功产出 `packages/web/dist/index.html`。
- 手工验证（你自己做）：终端 A `npx tsx packages/server/bin/roundtable-server.ts --mode server --port 8787 --data-dir .tmp-data`；终端 B `npm -w @roundtable/web run dev`；浏览器打开 Vite 地址：进入 /setup 设密码 → 跳首页 → 进设置页保存 baseUrl 与密钥 → 点"发现模型"（本机 9router 在 http://localhost:20128/v1 运行，如果连不上就看错误提示是否清楚）→ 退出登录 → /login 用错密码看到 403 文案。把你看到的结果写在总结里。跑完把 `.tmp-data` 删掉。

## 约束

- 只新建 `packages/web/**`；根 `package.json` 不用改（workspaces 通配已覆盖）；`package-lock.json` 由 `npm install` 自动更新是允许的。
- 不要 `git commit`。
- 组件保持小而平，不做过度抽象；注释中文。
- 最后用三到五句话总结：做了什么、验收结果、没把握的地方。
