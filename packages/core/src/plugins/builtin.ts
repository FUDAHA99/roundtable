// 内置预置用与插件相同的声明形状表达（v0.2 设计 10.2："插件和内置走同一条路"）：
// 14 个岗位 + 5 个团队模板是一个岗位包，3 个工作流预置直接复用 WORKFLOW_PRESETS。新建公司、"从预置导入"都走这里。
import { PRESET_PERSONAS, PRESET_TEMPLATES } from '../engine/presets.js'
import { WORKFLOW_PRESETS } from '../workflow/presets.js'
import type { PluginKnowledgePreset, PluginPersonaPack } from './manifest.js'
import type { WorkflowPreset } from '../workflow/types.js'

export const BUILTIN_SOURCE_ID = 'builtin'

export const BUILTIN_PERSONA_PACK: PluginPersonaPack = {
  id: 'company-core',
  name: '一人公司标准团队',
  description: '管理、产品、设计、工程、质量、增长、运营、财务法务、外部顾问共 14 个岗位，5 个团队模板。',
  personas: PRESET_PERSONAS.map(({ createdAt: _c, updatedAt: _u, ...p }) => p),
  templates: PRESET_TEMPLATES.map(({ createdAt: _c, updatedAt: _u, builtin: _b, ...t }) => t),
}

export type PresetCatalog = {
  personaPacks: Array<{ source: string; pack: PluginPersonaPack }>
  workflowPresets: Array<{ source: string; preset: WorkflowPreset }>
  knowledgePresets: Array<{ source: string; index: number; preset: PluginKnowledgePreset }>
}

export function builtinCatalog(): PresetCatalog {
  return {
    personaPacks: [{ source: BUILTIN_SOURCE_ID, pack: BUILTIN_PERSONA_PACK }],
    workflowPresets: WORKFLOW_PRESETS.map((preset) => ({ source: BUILTIN_SOURCE_ID, preset })),
    knowledgePresets: [],
  }
}
