// 五个注册表的装配点。后端启动时 createRegistries() 一次，内置实现与插件都往里登记。
import { claudeAdapter } from '../executor/adapters/claude.js'
import { codexAdapter } from '../executor/adapters/codex.js'
import { opencodeAdapter } from '../executor/adapters/opencode.js'
import { geminiAdapter, qwenAdapter } from '../executor/adapters/gemini-family.js'
import { cursorAdapter } from '../executor/adapters/cursor.js'
import { copilotAdapter } from '../executor/adapters/copilot.js'
import { aiderAdapter } from '../executor/adapters/aider.js'
import { Registry } from './registry.js'
import type {
  ExecutorDefinition,
  KnowledgeLoaderDefinition,
  NotifierDefinition,
  TriggerDefinition,
  WorkflowStepDefinition,
} from './types.js'

export type Registries = {
  executors: Registry<ExecutorDefinition>
  knowledgeLoaders: Registry<KnowledgeLoaderDefinition>
  triggers: Registry<TriggerDefinition>
  workflowSteps: Registry<WorkflowStepDefinition>
  notifiers: Registry<NotifierDefinition>
}

export function createRegistries(): Registries {
  return {
    executors: new Registry('执行者'),
    knowledgeLoaders: new Registry('知识加载器'),
    triggers: new Registry('触发器'),
    workflowSteps: new Registry('工作流步骤'),
    notifiers: new Registry('通知器'),
  }
}

/** 内置八家 CLI 的执行者 */
export function registerBuiltinExecutors(executors: Registry<ExecutorDefinition>): void {
  const builtin: Array<[string, string, ExecutorDefinition['adapter']]> = [
    ['claude', 'Claude Code', claudeAdapter],
    ['codex', 'Codex', codexAdapter],
    ['opencode', 'OpenCode', opencodeAdapter],
    ['gemini', 'Gemini CLI', geminiAdapter],
    ['qwen', 'Qwen Code', qwenAdapter],
    ['cursor', 'Cursor Agent', cursorAdapter],
    ['copilot', 'GitHub Copilot CLI', copilotAdapter],
    ['aider', 'Aider', aiderAdapter],
  ]
  for (const [id, name, adapter] of builtin) executors.register({ id, name, adapter, source: { kind: 'builtin' } }, { replace: true })
}

/** 注册表 → 队列要的 adapters 表 */
export function adaptersOf(executors: Registry<ExecutorDefinition>): Record<string, ExecutorDefinition['adapter']> {
  return Object.fromEntries(executors.list().map((d) => [d.id, d.adapter]))
}

export { Registry } from './registry.js'
export type * from './types.js'
