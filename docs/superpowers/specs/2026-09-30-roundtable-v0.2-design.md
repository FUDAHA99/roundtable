# Roundtable v0.2 设计文档：多公司、记忆、知识库、求助、插件、工作流、更多执行者

日期：2026-09-30（同日第二版，按用户反馈扩大范围）
状态：用户已同意按此推进（"暂时先按照这个来"），细节可随时调整
前置：`2026-09-30-roundtable-desktop-design.md`（v0.1，已发布）

## 1. 背景与目标

v0.1 把闭环跑通：开会 → 提取 → 执行 → 审阅合并 → 回流。用户装好后提出：批量 / 多家公司、知识库、微调、每家公司不同的工作流、执行者太少；随后追问三件更根本的事：上下文和记忆怎么管、执行中需要外部力量怎么办、能不能一切皆插件。

v0.2 回答这些问题，范围分两层：

- **v0.2 做**：多公司（单机）、会议内滚动摘要、三种记忆、知识库、执行中求助协议、公司密钥库、MCP 工具清单、声明式插件层、工作流模板、Gemini / Qwen 适配器。
- **v0.3 预留**：代码插件、审批式执行、webhook 触发、插件市场。

**不做**：模型微调（用户同意放一边：提示词加知识库能拿到九成效果；数据还没积累；微调绑死供应商）；多租户 SaaS（agent 执行 shell 命令，多客户共机等于互相能删库；卖给别人走"一客户一实例"，v0.1 的 Docker 部署已是此形态）。

## 2. 范围

1. 公司实体与切换；v0.1 数据自动迁移到默认公司，迁移前备份。
2. 上下文三层预算；历史超预算时滚动摘要而非直接丢弃。
3. 记忆：事实（公司档案）、决策（过往会议自动入库）、岗位备忘（每轮提炼，可关）。
4. 知识库：文件夹 / 网址 / 文本 / 过往会议四种来源；BM25 零依赖检索，embedding 可选；注入发言与任务说明；页面。
5. 执行中求助：agent 卡住时按协议提问，任务进入"等待回答"，回答后自动续跑。
6. 公司密钥库：按公司存密钥，任务与工作流声明需要哪些，以环境变量注入 agent，不进提示词。
7. MCP 工具清单：按公司维护，起 agent 时传给三家 CLI。
8. 声明式插件：一个文件夹一份 `plugin.json`，覆盖自定义执行者、MCP 服务器、岗位与模板包、工作流预置、知识来源预置、通知渠道；插件页安装启停。
9. 工作流模板：触发（手动、定时）、派发门、审阅门、通知步骤、摘要与开下一轮；预置三个。
10. 执行者：Gemini CLI、Qwen Code 适配器；自定义执行者由插件承载。
11. 桌面版与 Docker 同步升级；内部代码按五个注册接口整理，为 v0.3 代码插件铺路。

## 3. v0.3 预留（本版不做，但接口留位）

- **代码插件**：Node 模块实现固定接口（注册执行者 / 知识加载器 / 触发器 / 工作流步骤 / 通知器），在后端进程内运行，权限等于应用，需显式启用并警告。
- **审批式执行**：Claude Code 可把工具审批请求路由到一个 MCP 工具，Roundtable 在界面弹"它想执行 X，允许吗"。比沙箱档精细，先只有 Claude 支持。
- **webhook 触发**：外部事件（新 issue、新投诉）自动开会。
- **插件市场**：一个 git 仓库放插件文件夹，界面里按地址安装。

## 4. 多公司

### 4.1 模型与目录

```ts
Company { id, name, slug, createdAt, updatedAt }
```

```
data/
  settings.json  settings.key                 全局：模型端点、执行者、执行策略、界面、embedding 端点
  plugins/<pluginId>/                         已安装插件（第 10 节）
  companies/<companyId>/
    company.json    profile.md                 元信息、公司档案（原 company.md）
    personas/  templates/  rooms/              原顶层三目录；personas 下多出 <id>.memory.md
    knowledge/                                 第 7 节
    workflows/                                 第 9 节
    tools/mcp.json                             第 8.3 节
    secrets.key                                第 8.2 节（加密方式与全局密钥库相同）
```

岗位与团队模板**按公司**存，新建公司时导入一份预置（含插件提供的包），之后各改各的。

### 4.2 迁移

启动时发现旧布局（有 `data/company.md` 或 `data/rooms/`，没有 `data/companies/`）：先把 `data/` 整目录复制到 `data.backup-<时间戳>/`，再把 `company.md → companies/default/profile.md`，`personas/ templates/ rooms/` 移入 `companies/default/`，写 `company.json`（名称取公司档案第一行标题，否则"我的公司"）。幂等，日志写明搬了什么，失败提示用备份恢复。

### 4.3 接口与事件

公司范围接口全部挪到 `/api/companies/:cid/...`；`/api/companies` CRUD；删除公司要输入名称确认，目录移到 `data/trash/`（30 天后清理）。全局接口不变。WebSocket 事件带 `companyId`，客户端按当前公司过滤；前端左上角切换器，当前公司记 `localStorage`。

## 5. 上下文管理（会议内）

发言提示词的预算分三层，各有上限，总和不超过模型上下文的可用部分（设置里按模型填 `contextChars`，默认 24 000 字）：

| 层 | 内容 | 预算 |
|---|---|---|
| 固定层 | 公司档案（截断到 1 200 字）、岗位设定、阵容表、规则、岗位记忆（第 6.3 节，≤ 600 字） | 约 30% |
| 滚动摘要层 | "前情提要"（第 5.1 节）+ 未被摘要的近期历史 | 约 50% |
| 检索层 | 知识库命中的资料（第 7.3 节） | 约 20% |

### 5.1 滚动摘要

历史超出滚动层预算时，不再直接丢最早的发言：

1. 取出要丢的那段（按整条消息切，至少保留最近 6 条不动）。
2. 一次 `chatText` 调用：输入"已有前情提要 + 这段发言"，输出新的前情提要（≤ 800 字，保留谁提了什么、已定与未定）。
3. 前情提要按轮存 `rooms/<id>/summaries/<turnId>.json { upToSeq, text, updatedAt }`，后续步骤复用，只在再次超预算时增量更新。
4. 渲染时历史开头是"【前情提要】…（覆盖到第 N 条发言）"，其后接完整的近期发言。

主持人决策与收敛陈述同样使用"前情提要 + 近期历史"。提取（转录整轮）不受影响，它读全部消息。摘要失败时退回 v0.1 的直接截断并告警，不阻塞讨论。

## 6. 记忆（会与会之间）

三种记忆都是文本文件，用户能看、能改、能删。

### 6.1 事实记忆

公司档案，用户手写，永远注入固定层。不变。

### 6.2 决策记忆

每轮结束后，收敛陈述、提取结果（摘要、决议、待定、行动项）、任务结果摘要自动追加到知识库的内置来源"过往会议"（第 7 节），按相关性检索进入检索层。这就是跨会议记忆，不需要额外机制。

### 6.3 岗位备忘（可关）

每轮提取完成后，对本轮发过言的每个岗位做一次 `chatJson`：输入该岗位本轮的发言与收敛陈述，输出 1–3 条"我在这场会里学到或坚持的事"（每条 ≤ 60 字，带日期与房间名）。追加到 `personas/<id>.memory.md`。上限 200 条或 20 000 字，超出时把最早的 50 条压成一段总结。

注入：开会时用议题对该岗位的备忘做 BM25 检索，取前 5 条进固定层的"你记得"一节。界面：岗位编辑页多一个"记忆"标签，可编辑、删除、清空。公司级开关 `memory.personaNotes`（默认开）。

## 7. 知识库

### 7.1 来源

```ts
KnowledgeSource {
  id, companyId, kind: 'folder' | 'url' | 'text' | 'meetings', name,
  folder?: { path, include: string[], exclude: string[] },   // 默认只收 md / txt / mdx / README / docs/**；排除 node_modules .git dist
  url?: { href, fetchedAt?, etag? },
  text?: { content },
  enabled, lastIndexedAt?, chunkCount, error?, createdAt, updatedAt
}
```

代码文件默认不进知识库：agent 自己会读代码，知识库放"人写给人看的东西"。单文件 ≤ 1 MB，来源总量默认 ≤ 20 MB。`meetings` 每家公司自动有一个，不可删。

### 7.2 切块与检索

- 切块按 Markdown 标题与空行，目标 400–800 字，超长硬切；每块记来源、标题路径、起止行。
- **默认 BM25，零依赖**：中文二元组、英文数字按空白标点，全部小写；倒排索引内存中，序列化到 `knowledge/index.json`。本机 9router 没有 embedding 模型、Ollama 未装，所以向量不是默认。
- **可选 embedding**：全局设置里填 OpenAI 兼容 `/v1/embeddings` 端点与模型；开启后 RRF 融合 BM25 与余弦；向量存 `knowledge/vectors.bin`，暴力余弦。
- 索引时机：来源变更后；启动时对 folder 按修改时间增量；"重新索引"按钮；`meetings` 在每轮提取后追加。索引是后台任务，界面有进度。

### 7.3 注入

- 岗位发言：查询 = 议题 + 最近三条发言；前 6 块、≤ 2 000 字，带来源名，进检索层。主持人决策不注入。
- 提取：不注入。
- 任务说明：查询 = 标题 + 描述；前 4 块、≤ 1 500 字，进 `buildTaskPrompt` 的"相关背景"。
- 界面：发言与任务卡片显示"引用了 N 条资料"，点开看块与来源；知识库页有检索测试框。

## 8. 执行中的外部力量

### 8.1 求助协议

任务说明的约束里加一段：**"如果缺少只有人能提供的信息（凭据、取舍、业务规则）而无法继续，不要猜。停下来，在最后一条消息里以 `【需要你回答】` 开头，逐条列出问题，然后结束。"**

运行器在 `finalize` 后检查 `summary`：以该标记开头 → 任务状态 `needs_input`（新增），`result.questions` 存问题原文；界面任务卡片显示问题与回答框；用户提交后调用续跑（v0.1 的 `continueTask`），追加指令为"你上次提出的问题：… 我的回答：…"，同一 worktree、同一 agent 会话。工作流运行遇到 `needs_input` 停在 `waiting_input`，并可通过通知渠道提醒。

### 8.2 公司密钥库

每家公司一个加密密钥库（与全局 `settings.key` 同一套加密：桌面 safeStorage，服务器 `DATA_KEY`）。界面"密钥"页只写不读（显示名称与设置时间）。任务与工作流可声明 `secrets: ['STRIPE_KEY', ...]`，运行器以环境变量注入 agent 进程；提示词里只出现名字，永不出现值。事件流与日志里按值做脱敏替换（值长度 ≥ 8 时）。

### 8.3 MCP 工具清单

每家公司 `tools/mcp.json`：`[{ id, name, command, args, env: { KEY: '$secret:NAME' }, enabled }]`。起 agent 时按适配器传入：

- Claude Code：写临时 `mcp.json`，`--mcp-config <文件> --strict-mcp-config`。
- Codex：`-c mcp_servers.<name>.command=... -c mcp_servers.<name>.args=[...]`（以真机核实的写法为准）。
- Gemini / Qwen：临时 settings 文件或对应参数（核实后定）。
- OpenCode：其配置文件挂载方式（核实后定）。

`$secret:NAME` 在启动时从公司密钥库解出。MCP 服务器定义也可由插件提供（第 10 节）。

## 9. 工作流模板

```ts
Workflow {
  id, companyId, name, description,
  trigger: { kind: 'manual' } | { kind: 'schedule', cron, timezone },
  steps: {
    meeting: { templateId, topicTemplate /* {{date}} {{lastDigest}} {{company}} {{input}} */, mode?, budget? },
    extract: { enabled: true },
    enqueue: { mode: 'confirm' | 'auto', autoFilter?: { priorities?, executors?, maxTasks? }, secrets?: string[] },
    review: { mode: 'manual' | 'auto_merge_sandbox', autoMergeWhen?: { exitCode0: true, maxFiles?, requireTestsCommand? } },
    notify?: { channelId, on: ('waiting_approval' | 'waiting_input' | 'done' | 'failed')[] },
    digest: { enabled: true, startNextTurn?: boolean }
  },
  enabled, createdAt, updatedAt
}
WorkflowRun { id, workflowId, startedAt, endedAt?, status: 'running'|'waiting_approval'|'waiting_input'|'done'|'failed'|'cancelled', roomId, turnId?, sessionId?, taskIds, log: string[] }
```

预置三个：**研发迭代周会**（每周一 09:00，产品研发小队，high 自动派发，其余待确认，审阅手动）、**用户问题复盘**（手动，全部待确认）、**上线前检查**（手动，只产出人工待办）。

执行语义与护栏：`confirm` 门停在 `waiting_approval`，界面用 v0.1 的行动项面板确认；自动合并只对沙箱档、退出 0、有改动、文件数不超上限、可选测试命令返回 0 的任务开放，仍用 `--no-ff`，`full` 永不自动，所有预置默认手动合并；定时只在应用运行时生效、错过不补跑；同一工作流不并发；每次运行新建房间"<工作流名> <日期>"，也可指定复用房间。

## 10. 声明式插件

### 10.1 形态

`data/plugins/<pluginId>/plugin.json`，可附带资源文件（提示词 md、图标）。不含代码，用 zod 校验后才加载。

```jsonc
{
  "id": "acme-tools", "name": "Acme 工具包", "version": "1.0.0", "author": "…", "description": "…",
  "provides": {
    "executors": [ { "id": "aider", "name": "Aider", "command": "aider", "args": ["--message-file", "{prompt_file}", "--yes", "--no-git"], "promptVia": "file", "output": "text", "timeoutMinutes": 30 } ],
    "mcpServers": [ { "id": "db", "name": "公司数据库", "command": "npx", "args": ["-y", "@acme/db-mcp"], "env": { "DB_URL": "$secret:DB_URL" } } ],
    "personaPacks": [ { "id": "ecommerce", "name": "电商团队", "personas": [ /* Persona 去掉时间戳 */ ], "templates": [ /* TeamTemplate */ ] } ],
    "workflowPresets": [ /* Workflow 去掉 id/companyId/时间戳 */ ],
    "knowledgePresets": [ { "kind": "url", "name": "产品文档", "url": { "href": "https://…" } } ],
    "notifiers": [ { "id": "feishu-ops", "name": "飞书运维群", "type": "webhook", "url": "$secret:FEISHU_WEBHOOK", "template": "feishu" } ]
  }
}
```

### 10.2 六类扩展点

| 扩展点 | 用途 | 进入系统的方式 |
|---|---|---|
| executors | 自定义执行者：任何能接收提示词（stdin / 文件 / 参数）并输出文本或 JSONL 的命令 | 注册到执行者表，id `plugin:<pluginId>:<id>`，设置页可见可测试运行 |
| mcpServers | 给 agent 的工具 | 合并进每家公司的 MCP 清单（公司可单独启停） |
| personaPacks | 岗位与团队模板包 | 新建公司时可选导入；已有公司在团队页"从插件导入" |
| workflowPresets | 工作流预置 | 工作流页"从预置新建" |
| knowledgePresets | 知识来源预置 | 知识库页"从预置添加" |
| notifiers | 通知渠道：通用 webhook、飞书、企微机器人模板 | 工作流 notify 步骤可选；`$secret:` 引用公司密钥 |

内置的三家执行者、14 岗位、5 模板、3 工作流预置也用同一套声明格式表达（`packages/core/presets/*.json`），插件和内置走同一条路。

### 10.3 安装与安全

插件页：从本机文件夹或 zip 安装、启用 / 停用、卸载。安装时校验 manifest，列出它会提供什么，`executors` 与 `mcpServers` 类型显著提示"会在你机器上执行命令"。声明式插件本身不执行代码，风险只在它声明的命令；命令仍受工作区隔离与沙箱档约束。

### 10.4 为 v0.3 铺路

后端内部把执行者、知识加载器、触发器、工作流步骤、通知器改成五个注册表；v0.2 由内置代码与声明式插件填充，v0.3 的代码插件用同一接口注册。

## 11. 执行者扩展

- **Gemini CLI**：`gemini -p "<提示>" --output-format stream-json`；审批 `--approval-mode auto_edit`（沙箱）/ `yolo`（全权限）。
- **Qwen Code**：Gemini CLI 分支，`qwen -p ... --output-format stream-json`。
- 两者共用一个家族解析器；参数以真机 `--help` 与录下的事件夹具为准；本机目前未安装，用户装了再验，不装则只写适配器。
- 自定义执行者由插件 `executors` 承载（第 10 节），不再单独做一套。

## 12. 迁移与兼容

数据迁移见 4.2；`settings.json` 加 `knowledge.embeddings?`、`executors.gemini / qwen`、`memory.personaNotes`；任务状态多一个 `needs_input`；前端全部改到 `/api/companies/:cid/...`，旧路径不保留；命令行工具不受影响。

## 13. 风险与探测

| # | 风险 | 探测 | 兜底 |
|---|---|---|---|
| K1 | 二元组 BM25 的中文检索质量 | 真实文档 20 条查询看前 5 | 开 embedding 混合；避免引原生分词库 |
| K2 | 滚动摘要丢失关键决定 | 长会（40 步）后核对前情提要是否含全部已定事项 | 摘要提示词强制"已定 / 未定"两节；保留最近 6 条不摘 |
| K3 | 岗位备忘越积越偏 | 跑 10 轮看备忘是否漂移 | 上限与压缩；用户可清空；开关 |
| K4 | 求助标记被 agent 误用或漏用 | 三家各跑一次"缺凭据"的任务 | 标记未出现但 summary 含问号结尾时提示用户"可能在等你回答" |
| K5 | 密钥泄漏到日志或提示词 | 用假密钥跑任务，全文搜事件流与 raw.log | 脱敏替换；提示词只放名字 |
| K6 | MCP 传参三家各异 | 各家跑一个最小 MCP（echo 工具） | 哪家不通就在设置里标"暂不支持 MCP" |
| K7 | 自动合并把坏改动合进主分支 | 故意失败的任务验证每条护栏 | 默认关；merge commit 可 revert |
| K8 | 迁移中断 | 旧数据拷贝上跑迁移并中途 kill | 备份 + 幂等 |
| K9 | 多公司事件串台 | 两公司同时开会 | 事件带 companyId，客户端过滤 |
| K10 | Gemini / Qwen 参数与格式 | 安装后录夹具 | raw 事件兜底 |

## 14. 测试

核心：迁移幂等与备份；预算分配与滚动摘要（触发点、缓存、失败退回截断）；岗位备忘提炼与压缩；BM25 分词排序与切块；注入预算；求助标记识别与续跑拼接；密钥注入与脱敏；MCP 清单到各适配器参数的映射；工作流状态机与护栏；插件 manifest 校验与六类注册；Gemini / Qwen 解析器夹具。后端：公司路由、trash、`needs_input` 接口、插件安装接口。前端：公司切换、知识库、工作流、插件、密钥页的 store 测试。真机：迁移一份 v0.1 数据；挂本仓库 docs 开会看引用；跑研发迭代周会到确认、合并、摘要、下一轮；一次求助往返；一个 webhook 通知；安装一个示例插件（自定义执行者 `node -e`）。

## 15. 里程碑

1. **V2-M1 多公司与注册表**：实体、目录、迁移、接口搬家、前端切换器；后端五个注册表就位，内置实现改走注册表。
2. **V2-M2 上下文与记忆**：三层预算、滚动摘要、岗位备忘、记忆标签页。
3. **V2-M3 知识库**：来源、切块、BM25、注入、meetings 来源、页面；embedding 可选。
4. **V2-M4 求助、密钥、MCP**：求助协议与 `needs_input`、公司密钥库与注入脱敏、MCP 清单与三家传参。
5. **V2-M5 声明式插件**：manifest、六类扩展点、安装页；内置预置改为同一格式。
6. **V2-M6 工作流**：模型、运行器、门、定时、通知、预置、页面。
7. **V2-M7 执行者与收尾**：Gemini / Qwen、真机冒烟、文档、v0.2.0 发布。

执行方式沿用 v0.1：Claude 负责边界、状态机、接线与评审合并；Codex 负责独立模块（BM25 与切块、Gemini / Qwen 适配器、插件 manifest 与页面、知识库 / 工作流 / 插件 / 密钥前端页），每个任务一份说明书、worktree 内运行、评审后合并。

## 16. 已定与待议

用户已同意整体范围与 v0.2 / v0.3 的切分。仍开放的小问题，开工时按默认值走，随时可改：

1. 岗位备忘默认开还是关（默认开）。
2. 通知渠道内置模板先做哪些（默认：通用 webhook、飞书、企微）。
3. Gemini / Qwen 用户是否安装（不装则只写适配器）。
4. 滚动摘要用的模型是否与讨论模型相同（默认相同）。
