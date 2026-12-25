import { readFile } from 'node:fs/promises'
import { z } from 'zod'

const RawConfigSchema = z.object({
  llm: z.object({
    baseUrl: z.string().min(1),
    model: z.string().min(1),
    apiKeyEnv: z.string().optional(),
    // 有些模型只接受固定温度（实测 ocg/kimi-k2.7-code 只允许 1）；不填时 llm.ts 用 0.2
    temperature: z.number().min(0).max(2).optional(),
  }),
  qunica: z
    .object({
      baseUrl: z.string().optional(),
      tokenEnv: z.string().optional(),
    })
    .optional(),
  multica: z.object({
    bin: z.string().optional(),
    projectId: z.string().optional(),
    roleToAgent: z.record(z.string(), z.string()).optional(),
    defaultAgent: z.string().min(1),
  }),
  sessionsDir: z.string().optional(),
})

export type Config = {
  llm: { baseUrl: string; model: string; apiKeyEnv: string; temperature?: number }
  qunica: { baseUrl: string; tokenEnv: string }
  multica: { bin: string; projectId?: string; roleToAgent: Record<string, string>; defaultAgent: string }
  sessionsDir: string
}

export function normalizeConfig(raw: z.infer<typeof RawConfigSchema>): Config {
  return {
    llm: {
      baseUrl: raw.llm.baseUrl,
      model: raw.llm.model,
      apiKeyEnv: raw.llm.apiKeyEnv ?? 'ROUNDTABLE_LLM_KEY',
      ...(raw.llm.temperature !== undefined ? { temperature: raw.llm.temperature } : {}),
    },
    qunica: { baseUrl: raw.qunica?.baseUrl ?? 'http://127.0.0.1:8765', tokenEnv: raw.qunica?.tokenEnv ?? 'QUNICA_TOKEN' },
    multica: {
      bin: raw.multica.bin ?? 'multica',
      projectId: raw.multica.projectId,
      roleToAgent: raw.multica.roleToAgent ?? {},
      defaultAgent: raw.multica.defaultAgent,
    },
    sessionsDir: raw.sessionsDir ?? 'sessions',
  }
}

export async function loadConfig(file = 'roundtable.config.json'): Promise<Config> {
  let raw: unknown
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (e) {
    throw new Error(`读取配置 ${file} 失败：${(e as Error).message}。可从 roundtable.config.example.json 复制一份。`, { cause: e })
  }
  try {
    raw = JSON.parse(text)
  } catch (e) {
    throw new Error(`配置 ${file} 不是合法 JSON：${(e as Error).message}`, { cause: e })
  }
  const r = RawConfigSchema.safeParse(raw)
  if (!r.success) throw new Error(`配置 ${file} 不合法：\n${z.prettifyError(r.error)}`)
  return normalizeConfig(r.data)
}

export function resolveAgent(cfg: Config, role: string): string {
  const want = role.trim().toLowerCase()
  for (const [k, v] of Object.entries(cfg.multica.roleToAgent)) {
    if (k.toLowerCase() === want) return v
  }
  return cfg.multica.defaultAgent
}
