export type LlmPreset = {
  id: string
  name: string
  baseUrl: string
  models: string[]
  defaultModel: string
  hint: string
}

export const llmPresets: LlmPreset[] = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com',
    models: ['deepseek-flash', 'deepseek-v4-pro'],
    defaultModel: 'deepseek-flash',
    hint: '密钥在 platform.deepseek.com 创建。讨论用 deepseek-flash，提取可以换 deepseek-v4-pro。',
  },
  {
    id: 'qwen',
    name: '通义千问',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    models: ['qwen3.8-max'],
    defaultModel: 'qwen3.8-max',
    hint: '用阿里云百炼北京地域的 API Key。换模型可以点「发现模型」。',
  },
  {
    id: 'zhipu',
    name: '智谱',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    models: [],
    defaultModel: '',
    hint: '填好密钥后点「发现模型」，再选默认模型。',
  },
]

export function findLlmPreset(baseUrl: string): LlmPreset | undefined {
  const normalized = baseUrl.trim().replace(/\/+$/, '')
  return llmPresets.find((preset) => preset.baseUrl === normalized)
}

export function applyLlmPreset<T extends { baseUrl: string; defaultModel: string; models: string[] }>(llm: T, preset: LlmPreset): T {
  return { ...llm, baseUrl: preset.baseUrl, models: [...preset.models], defaultModel: preset.defaultModel }
}
