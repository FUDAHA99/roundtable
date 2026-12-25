# 国内版讨论模型预置

日期：2026-10-19
状态：已同意

## 范围

只做国内版的讨论模型入口。同一个应用，不拆安装包。执行者、飞书、企业微信、界面语言都不改。

## 行为

向导的「讨论模型」和设置的「模型端点」都有三张卡片：DeepSeek、通义千问、智谱。点卡片只改当前表单，不立刻保存。

| 厂商 | 地址 | 预置模型 |
|---|---|---|
| DeepSeek | `https://api.deepseek.com` | `deepseek-flash`（默认）、`deepseek-v4-pro` |
| 通义千问 | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `qwen3.8-max` |
| 智谱 | `https://open.bigmodel.cn/api/paas/v4` | 不预置，点「发现模型」拉取 |

地址框始终可编辑。没有卡片的服务，直接把兼容 OpenAI 的地址填进去。密钥和「发现模型」仍按现在的方式工作。点卡片不清除已保存的密钥。

新装时地址默认为空，不再填 `http://localhost:20128/v1`。已经写进 `settings.json` 的地址保持原样。连不上端点时，提示说的是「模型端点」，不要求先启动 9router。

## 不做

不删 Claude Code、Codex、Gemini CLI、Qwen Code。不改群聊。不做英文界面。不把 9router 做成一张卡片。
