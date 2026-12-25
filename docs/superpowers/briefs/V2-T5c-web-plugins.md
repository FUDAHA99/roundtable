# V2-T5c：前端插件页、从预置导入岗位包 / 知识来源、设置页显示插件执行者

你在 roundtable 单仓的一个 git worktree 里工作（分支 `codex/V2-T5c`），依赖已装好（缺 `node_modules` 就在仓库根目录 `npm install`）。前端 `packages/web`（React 19 + Vite + zustand + CSS Modules + react-router v7，`node:test` 测 store，测试在 `packages/web/tests/*.test.ts`）。公司范围请求一律用 `companyPath()` 做前缀；全局接口直接写路径。

## 背景

v0.2 设计文档 `docs/superpowers/specs/2026-09-30-roundtable-v0.2-design.md` 第 10 节：声明式插件，一个文件夹一份 `plugin.json`，可提供六类扩展点（自定义执行者、MCP 服务器、岗位包、工作流预置、知识来源预置、通知渠道）。后端已实现（同一分支）：安装 / 启停 / 卸载会刷新注册表、把插件的 MCP 服务器同步进各公司清单；"预置目录"把内置的 14 岗位 5 模板与各插件的岗位包、知识来源预置放在一起供导入。

**先读**：`src/pages/KnowledgePage.tsx` + `src/stores/knowledge.ts`（列表页与 store 的写法）、`src/pages/TeamPage.tsx`（要加"从预置导入"）、`src/pages/SettingsPage.tsx` + `src/stores/settings.ts`（执行者检测表）、`src/pages/McpPage.tsx`（插件提供的 MCP 条目已带 `source`）、`src/pages/HomePage.tsx`（侧栏）、`tests/mcp.test.ts`。

## 接口契约（后端已按此实现）

```ts
type PluginView = {
  id: string; name: string; version: string; author?: string; description: string
  enabled: boolean; installedAt: string
  provides: {
    executors: Array<{ id: string; name: string; command: string }>
    mcpServers: Array<{ id: string; name: string }>
    personaPacks: Array<{ id: string; name: string; personas: number; templates: number }>
    workflowPresets: string[]
    knowledgePresets: Array<{ kind: 'folder' | 'url' | 'text'; name: string }>
    notifiers: Array<{ id: string; name: string; type: 'webhook' | 'feishu' | 'wecom' }>
  }
  /** 清单里引用到的公司密钥名（$secret:NAME），提示用户去密钥页设置 */
  secretRefs: string[]
}
type PresetCatalog = {
  personaPacks: Array<{ source: string /* 'builtin' 或插件 id */; id: string; name: string; description: string; personas: number; templates: number }>
  workflowPresets: Array<{ source: string; name: string; description: string; trigger: 'manual' | 'schedule' }>
  knowledgePresets: Array<{ source: string; index: number; kind: 'folder' | 'url' | 'text'; name: string }>
}
```
全局：
- `GET    /api/plugins` → `{ plugins: PluginView[] }`
- `GET    /api/plugins/catalog` → `PresetCatalog`（内置 + 已启用插件）
- `POST   /api/plugins/install` `{ dir: string; replace?: boolean }` → `201 PluginView`；失败 `400 { code: 'install_failed', message }`（重复安装且未带 replace 也是 400）
- `POST   /api/plugins/:id/enable` / `POST /api/plugins/:id/disable` → `PluginView`；不存在 `404 { code: 'plugin_not_found' }`
- `DELETE /api/plugins/:id` → `{ ok: true }`；不存在 404

公司范围（`${companyPath()}` 下）：
- `POST /personas/import` `{ source: string; packId: string }` → `{ imported: { personas: number; templates: number }; skipped: string[] }`（已存在的跳过；插件包的岗位 / 模板 id 会加 `插件id.` 前缀）
- `POST /knowledge/sources/from-preset` `{ source: string; index: number }` → `201 KnowledgeSource`

执行者检测 `GET /api/executors` 的返回里，插件执行者多出 `name` 与 `source: { kind: 'plugin', pluginId }`，`id` 形如 `plugin:<插件id>:<执行者id>`，没有 `version` / `loggedIn`。

## 要产出

### 类型（`src/api/types.ts`）
加 `PluginView`、`PresetCatalog`；`ExecutorInfo` 加可选 `name`、`source`。

### 插件页 `src/pages/PluginsPage.tsx`（+ `.module.css`），路由 `plugins`，侧栏"插件"（放在"设置"旁，它是全局的，不随公司切换）
- `src/stores/plugins.ts`：`{ plugins, catalog, loading, error, load(), install(dir, replace?), setEnabled(id, on), remove(id) }`（`load` 同时拉列表与目录）。
- 列表：名称 + 版本 + 作者、描述、启用开关、"卸载"（`window.confirm`），展开显示六类提供的东西（执行者 / MCP 服务器 / 岗位包 / 工作流预置 / 知识来源预置 / 通知渠道，各自计数与名字）；`secretRefs` 非空时显示黄色提示"这个插件用到密钥：X, Y，请到密钥页设置"（链接到 `/secrets`）。
- 安装表单：输入本机插件文件夹路径 + "安装"按钮；`install_failed` 的错误原文显示在表单下；已存在时提供"覆盖安装"复选框（即 `replace: true`）。
- 页顶说明："声明式插件不含代码，只声明它提供什么；执行者与 MCP 类会在你机器上执行命令，请只安装你信任的插件。"
- 安装 / 启停 / 卸载后，`useMcpStore`（若已加载）与 `useSettingsStore` 的执行者表要刷新（直接调用它们的 load 即可）。

### 团队页"从预置导入"（`src/pages/TeamPage.tsx`）
岗位列表上方加一个下拉 + 按钮："从预置导入岗位包"，选项来自 `catalog.personaPacks`（显示 `名称（来源 · N 岗位 / M 模板）`，内置的来源显示"内置"）；导入后提示"导入 N 个岗位、M 个模板，跳过 K 个"，并刷新岗位与模板。

### 知识库页"从预置添加"（`src/pages/KnowledgePage.tsx`）
"新建来源"按钮旁加下拉"从预置添加"，选项来自 `catalog.knowledgePresets`（没有时不显示）；选中即调用接口并把返回的来源合并进 store。

### 设置页执行者表（`src/pages/SettingsPage.tsx`）
插件执行者一行显示 `name`（副标题为 id），来源徽标"插件"，没有版本 / 登录列时显示"—"；`found` 为 false 时显示 `error`。

### 测试
- `tests/plugins.test.ts`：`load()` 合并 plugins 与 catalog；`install()` 请求体与 201 后插入；`setEnabled()` 替换；`remove()` 移除；`install_failed` 抛出的错误信息可读。
- 现有测试若因类型变化需要调整，一并处理。

## 验收

仓库根目录 `npm run typecheck` 无输出、`npm test` 全绿、`npm -w @roundtable/web run build` 成功。

## 约束

- 只改 `packages/web`。不改 server / core。不引新依赖。
- 不要 `git commit`。中文注释与文案。
- 结束时三到五句总结：改了哪些文件、测试数、契约里有没有你觉得不对或不够的地方。
