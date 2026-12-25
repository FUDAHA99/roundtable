// 五类扩展点的注册项形状（设计 10.4）。M1 只把容器立起来并接通执行者；其余四类的字段在各自里程碑补齐：
// 知识加载器 M3、通知器与工作流步骤 M6、触发器 M6（定时）/ v0.3（webhook）。
import type { ExecutorAdapter } from '../executor/adapter.js'

/** 注册项来自哪里：内置代码，还是某个插件 */
export type RegistrySource = { kind: 'builtin' } | { kind: 'plugin'; pluginId: string }

export type ExecutorDefinition = {
  /** 内置三家用短 id（claude / codex / opencode）；插件提供的用 plugin:<pluginId>:<id> */
  id: string
  name: string
  adapter: ExecutorAdapter
  /** 检测用的命令名或路径；内置三家沿用 detect.ts 里的专门逻辑，此处可省 */
  command?: string
  /** 插件声明的卡死超时（分钟） */
  timeoutMinutes?: number
  source: RegistrySource
}

export type KnowledgeLoaderDefinition = {
  id: string
  name: string
  /** 能处理的来源类型，如 folder / url / text / meetings */
  kinds: string[]
  source: RegistrySource
}

export type TriggerDefinition = {
  id: string
  name: string
  source: RegistrySource
}

export type WorkflowStepDefinition = {
  id: string
  name: string
  source: RegistrySource
}

export type NotifierDefinition = {
  id: string
  name: string
  /** 声明式通知器：通用 webhook、飞书、企微机器人；url 可为 $secret:NAME */
  type?: 'webhook' | 'feishu' | 'wecom'
  url?: string
  template?: string
  source: RegistrySource
}
