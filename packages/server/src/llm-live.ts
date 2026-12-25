// 跟着设置走的 LLM 客户端：每次调用都按当前 settings.json 与密钥库构造（有缓存），改了端点或模型不用重启。
import { createLlm, type LlmClient, type StreamRequest } from '@roundtable/core/llm'
import type { z } from 'zod'
import type { SecretStore } from './secrets.js'
import type { SettingsStore } from './settings.js'

const LLM_API_KEY = 'llm.apiKey'

export class LlmNotConfiguredError extends Error {
  constructor() {
    super('还没有配置讨论模型：请在设置里填写模型端点并选择默认模型')
    this.name = 'LlmNotConfiguredError'
  }
}

export function createLiveLlm(settings: SettingsStore, secrets: SecretStore, fetchImpl?: typeof fetch): LlmClient {
  let cacheKey = ''
  let cached: LlmClient | undefined

  async function current(): Promise<LlmClient> {
    const s = await settings.load()
    const apiKey = await secrets.get(LLM_API_KEY)
    if (!s.llm.baseUrl || !s.llm.defaultModel) throw new LlmNotConfiguredError()
    const key = JSON.stringify([s.llm.baseUrl, s.llm.defaultModel, apiKey ?? ''])
    if (!cached || key !== cacheKey) {
      cached = createLlm({ baseUrl: s.llm.baseUrl, model: s.llm.defaultModel, apiKey }, { fetchImpl })
      cacheKey = key
    }
    return cached
  }

  return {
    async chatJson<T>(schema: z.ZodType<T>, system: string, user: string): Promise<T> {
      return (await current()).chatJson(schema, system, user)
    },
    async chatText(system: string, user: string): Promise<string> {
      return (await current()).chatText(system, user)
    },
    async chatStream(req: StreamRequest) {
      return (await current()).chatStream(req)
    },
    async ping() {
      return (await current()).ping()
    },
  }
}
