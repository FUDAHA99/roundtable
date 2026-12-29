<p align="center">
  <img src="packages/web/public/brand/lockup-horizontal.svg" width="340" alt="圆桌 Roundtable">
</p>

<p align="center">
  <strong>简体中文</strong> · <a href="README.en.md">English</a>
</p>

<p align="center">
  <a href="https://github.com/FUDAHA99/roundtable/releases/latest"><img src="https://img.shields.io/github/v/release/FUDAHA99/roundtable?style=flat-square&color=B45309" alt="Latest Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-157347?style=flat-square" alt="License: Apache-2.0"></a>
  <a href="https://github.com/FUDAHA99/roundtable/pkgs/container/roundtable"><img src="https://img.shields.io/badge/docker-ghcr.io%2Ffudaha99%2Froundtable-1E56A0?style=flat-square" alt="Docker Image"></a>
</p>

# Roundtable（圆桌）

**一个人，加一屋子 AI 岗位：开会查证、分叉推演、拍板拆单、隔离编码、自愈质检与远程控场，全在一个本地优先应用里。**

Roundtable 是面向独立开发者和一人公司的「多角色决策会议室 + 多 Agent 隔离研发交付台」。你维护一页公司档案，房间里坐着公司的各个岗位——项目经理、产品经理、架构师、前后端研发、测试、增长、财务法务……它们围着议题自主调用只读代码探针、知识库与已授权 MCP 工具现场查证、逐个交锋，主持人调度、拍板人收敛；讨论结束自动提取决议与带依赖拓扑（DAG）的行动项；研发行动项由你本机已装好的编码 Agent（Claude Code、Codex、OpenCode、Gemini CLI、Qwen Code 等）在独立 Git Worktree 分支上并行或接力执行，非代码行动项可直接由「岗位直出」撰写交付文档；完工后自动运行质检自愈与圆桌岗位 AI 交叉预审，你在右侧滑出抽屉审阅 Diff、按拓扑批量合并或一键推送创建 GitHub PR。

全部本机运行，数据就是透明的本地文本文件；只有模型请求离开你的机器。

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/dashboard-light.png" alt="Roundtable 数字总部（亚麻暖砂浅色主题）" />
      <br />
      <sub>亚麻暖砂（浅色主题）· 数字总部虚拟办公室与四阶作战泳道</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/dashboard-dark.png" alt="Roundtable 数字总部（暖曜石深色主题）" />
      <br />
      <sub>暖曜石（深色主题）· 实时观点冒泡与 Git Worktree 研发隔离工位</sub>
    </td>
  </tr>
</table>

## 核心亮点

- **讨论期现场查证与远程 / 本地 MCP 白名单**：开会不再盲猜代码。在座岗位可按需调用只读工作区探针（目录树、正则检索、文件读取）、知识库检索，以及显式开启讨论期权限的本地 `stdio` 或远程 `Streamable HTTP / SSE` MCP 服务，支持**单工具级只读白名单**与全链路凭据自动脱敏。
- **圆桌分叉平行推演（Fork Room）**：遇到「方案 A vs 方案 B」路线抉择时，可从任意历史轮次或决议节点一键分叉克隆出平行讨论室，完整继承阵容、工作区与多模态上下文，分别推演对比后再拍板。
- **DAG 拓扑拆单与无损快照分支接力**：提取行动项时自动识别预计涉及文件与先后依赖（`depends_on`），无依赖任务在最多 4 个独立 Git Worktree 工位并行编码，有前置依赖的任务自动通过 `git commit-tree` / `merge-tree` 无损快照接力（不污染本地暂存区 Diff 不变量）。
- **自动质检自愈 + 岗位 AI 交叉预审 + 一键建 PR**：工位完成后自动运行工作区 `typecheck / test` 质检并在报错时自动喂回原工位自愈修复；进入待审阅前自动邀请非本人技术/质量岗位做 AI Diff 交叉预审；支持按拓扑一键批量合并，或无损推送远端分支并创建 GitHub Pull Request。
- **研发与非研发全岗位闭环**：除驱动 8 家主流编码 CLI 外，内置免外部 CLI、免强制绑定代码目录的「岗位直出（`builtin`）」执行器，让产品、市场、运营、法务岗位直接产出结构化 Markdown 方案并一键归档至公司知识库。
- **每日 Token 预算护栏与 Telegram / 飞书 / 企微远程控场**：支持公司级每日 Token 软告警与硬熔断上限（定时 Cron / Webhook / 群聊自动开会达上限自动暂停防超额烧钱）；支持零审核一分钟接入 **Telegram Bot**、飞书或企业微信，在手机私聊直接回复工位提问、远程派单与安全合并。

## 工作流闭环

```
 公司档案 ─┐   知识库（源码符号级切块 / 文档 / 网址 / 过往会议，BM25 + 可选 Embedding 混合检索）
 团队模板 ─┼─► 房间（议题 + 阵容 + 模式 + 预算 + 工作区，支持任意节点「分叉平行推演」）
 岗位备忘 ─┘      │  开始（受每日 Token 预算护栏保护）
                  ▼
               讨论室：岗位流式发言，自主调用只读代码探针 / 知识库 / 白名单 MCP 现场查证；
                       支持粘贴设计稿或报错截图多模态评审、随时 @点名插话，超长会议自动折成前情提要
                  │  收敛
                  ▼
               提取：摘要 / 决议 / 分歧 / 待定 / 代码库感知行动项（含预计涉及文件与先后依赖 DAG）
                  │  勾选、调整前置依赖、选执行者、加入队列
                  ▼
               任务：编码任务按依赖拓扑在 git worktree 中并行或快照接力执行，完工自动质检与报错自愈；
                     产品/市场/法务等非代码行动项由「岗位直出」直接撰写 Markdown 交付文档
                  │  岗位 AI 交叉预审 → 待你审阅
                  ▼
               审阅：看 AI 预审意见与 diff / 富文本交付物 → 单项或按拓扑一键批量合并 / 推送建 GitHub PR /
                     一键存入公司知识库 / 丢弃（保留标签）/ 追加指令继续
                  │
                  └──► 进度摘要贴回房间 ──► 以此开下一轮

 工作流：手动、Cron 定时或外部 Webhook（含 GitHub Issue）把「开会 → 提取 → 派发门 → 等任务 → 审阅门 → 通知 → 摘要」串成自动化流水线
```

## 安装

### 桌面版（Windows / macOS）

从 [GitHub Releases](https://github.com/FUDAHA99/roundtable/releases/latest) 下载：

- **Windows**：`Roundtable-<版本>-win-x64.exe`（安装版）或 `Roundtable-<版本>-portable.exe`（免安装便携版），双击运行。
- **macOS**：`Roundtable-<版本>-mac-arm64.dmg`（Apple Silicon）或 `Roundtable-<版本>-mac-x64.dmg`（Intel）。当前发行包尚未附带 Apple 开发者公证签名，首次打开若提示无法验证开发者，请在访达（Finder）中**按住 Control 右键点击应用 → 选择「打开」**即可。

桌面版自带运行时，不需要另装 Node。

运行前你需要：

1. **一个 OpenAI 兼容的模型端点**给岗位开会用。向导里可直接选 DeepSeek、通义千问或智谱，也可以填任意自定义端点、本机 [9router](https://github.com/decolua/9router) 或 Ollama。
2. **（可选）至少一个编码 Agent CLI** 且已登录：[Claude Code](https://docs.anthropic.com/claude-code)、[Codex CLI](https://github.com/openai/codex)、[OpenCode](https://opencode.ai)、[Gemini CLI](https://github.com/google-gemini/gemini-cli)、[Qwen Code](https://github.com/QwenLM/qwen-code)、[Cursor Agent CLI](https://cursor.com)、[GitHub Copilot CLI](https://github.com/features/copilot/cli) 或 [Aider](https://aider.chat)。不装任何外部 CLI 也能正常开会并用内置「岗位直出」产出文档方案。
3. **（研发任务）一个 Git 管理的项目目录做工作区**。非 Git 目录也能运行，但会原地执行、无法享受分支隔离与 Diff 审阅（应用会明确提示，也支持一键将空目录初始化为 Git 仓库）。

### 服务器版（Docker）

同一套前后端可部署到云服务器，通过桌面或手机浏览器（已做移动端窄屏专门适配）随时访问。详见 [deploy/README.md](deploy/README.md)。

```bash
docker pull ghcr.io/fudaha99/roundtable:latest
```

**注意：编码 Agent 会在宿主机/容器内执行命令，请部署在专用 VPS 或隔离容器中。**

### 从源码运行

需要 Node 22+：

```bash
npm install
npx tsx packages/server/bin/roundtable-server.ts --mode server --port 8787 --data-dir ./data
```

另开终端运行前端热更新：`npm -w @roundtable/web run dev`。桌面开发：`npm -w @roundtable/desktop run dev`；打包桌面端：`npm -w @roundtable/desktop run dist`（Windows 上建议将 `ELECTRON_BUILDER_CACHE` 指向纯 ASCII 路径）。

## 群聊接入与手机远程控场（Telegram / 飞书 / 企业微信）

把客户/同事群接入房间讨论，或用你自己的手机私聊机器人远程拍板控场：

| 特性                   | Telegram（推荐个人开发者）                                                    | 飞书                                 | 企业微信               |
| ---------------------- | ----------------------------------------------------------------------------- | ------------------------------------ | ---------------------- |
| 创建门槛               | **零审核**：找 `@BotFather` 发送 `/newbot` 一分钟拿 Token                     | 企业自建应用 + 应用版本发布          | 智能机器人（API 模式） |
| 需要公网服务器或域名吗 | **不需要**（长轮询直连）                                                      | **不需要**（长连接）                 | **不需要**（长连接）   |
| 支持外部客户群吗       | 支持                                                                          | 支持（需开启对外共享并认证）         | 仅支持企业内部群       |
| 群消息接收策略         | 默认只收 `@机器人` / 回复机器人 / 斜杠指令；关闭 `/setprivacy` 后可收全群消息 | 默认只收 `@机器人`；开通权限可收全群 | 只收 `@机器人`         |

- **私聊远程控场**：在「群聊连接」页开启「远程控场」并生成六位码，在手机上私聊机器人发送 `绑定控场 123456`（或 `/control 123456`）。工位提问与审批提醒仅推送到你的私聊，可直接发送 `状态`（`/status`）、`回答 #T1 用 SQLite`、`派发 全部`、`合并 #T1`、`继续 #W1` 随时拍板。
- **绑定群聊讨论**：在房间右侧「群聊」生成绑定码，在群里发送 `/bind 123456` 或 `@机器人 绑定 123456`。一轮讨论结束后生成的「对外摘要」默认经你确认后才发回群里，内部争论原文与成本绝不外发。

## 核心概念一览

| 概念               | 说明                                                                                                                                                                                    |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 公司与迁移         | 每家公司拥有完全隔离的档案、岗位、模板、房间、知识库、密钥、MCP 工具与工作流；支持一键导出 / 导入 `.roundtable-company.json` 跨设备迁移。                                               |
| 数字总部与搜索     | 首页融合实时虚拟办公室（圆桌议事厅观点冒泡 + Git Worktree 研发工位区）与四阶决策→交付泳道；侧栏 `Ctrl+B` 可折叠，`Ctrl+K` 全局检索议题、决议、任务与发言。                              |
| 岗位与岗位备忘     | 支持 AI 一句话自动生成专业人设、一键克隆或手工定制；每轮会后自动为发言岗位提炼经验备忘，下场会议带着记忆进场。                                                                          |
| 分叉平行推演       | 讨论室顶栏或任意决议备忘录支持「分叉推演」，按指定轮次克隆历史消息与图片附件并注入新分支假设，平行探索多套技术或商业路线。                                                              |
| 知识库             | 支持本地文件夹（源码自动按函数/类符号边界结构化切块）、网址、粘贴文本与过往会议；内置零依赖 BM25，设置页可一键开启并探测 OpenAI 兼容 Embedding 混合检索。                               |
| MCP 工具           | 支持本地 `stdio` 与远程 `Streamable HTTP / SSE`（自动双协议协商），一键探测工具清单；支持透传给 Claude Code / Codex / OpenCode / Gemini CLI / Qwen Code，讨论期支持单工具级只读白名单。 |
| 用量账本与预算护栏 | 按模型、岗位、执行者与房间统计 Token 消耗；支持配置每日 Token 软告警与硬熔断上限，自动阻断失控的定时任务与群聊自动触发，支持创始人手动单轮强制放行。                                    |
| 插件扩展           | 基于 `plugin.json` 扩展自定义执行者、本地/远程 MCP、岗位模板包、工作流预置与通知器；支持本机目录或 `github:owner/repo` 一键安装更新，内置三套行业扩展包。                               |

## 数据与隐私安全

- **数据目录**：桌面版默认位于 `%APPDATA%\@roundtable\desktop\data`（macOS 为 `~/Library/Application Support/@roundtable/desktop/data`），Docker 服务器版位于 `/data`。备份只需复制该目录。
- **凭据加密与脱敏**：API 密钥与公司密钥库在桌面版使用操作系统原生加密（Windows DPAPI / macOS Keychain），服务器版使用 `DATA_KEY` 派生密钥加密；注入子进程与 MCP 调用回显中的敏感值全程自动脱敏遮蔽（`***`）。
- **只读讨论安全边界**：圆桌讨论期内置探针强制校验 `realpath` 防软链越界，并硬性拦截 `.env*`、私钥与凭据文件读取。

## 参与贡献与许可证

欢迎提交 Issue 与 Pull Request！请参阅 [CONTRIBUTING.md](CONTRIBUTING.md) 与安全漏洞报告指南 [SECURITY.md](SECURITY.md)。

本项目基于 [Apache License 2.0](LICENSE) 开源发布。
