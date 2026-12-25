import OpenAI from 'openai'
import { z } from 'zod'

export type CompleteRequest = { system: string; user: string; json: boolean }
export type CompleteFn = (req: CompleteRequest) => Promise<string>

export type ImagePart = { url: string }

export type LlmTool = {
  name: string
  /** 给前端显示的简短中文名称（如 "读取工作区文件" / "MCP · 查询"） */
  label?: string
  description: string
  parameters: Record<string, unknown>
  execute: (args: Record<string, unknown>, signal?: AbortSignal) => Promise<string>
}

export type ToolCallTrace = {
  id: string
  name: string
  label?: string
  argsSummary: string
  resultPreview: string
  durationMs: number
  ok: boolean
}

/** 流式请求：多轮消息、可中止、逐增量回调；model / temperature 可按请求覆盖（岗位级模型设置）；images 供多模态看图岗位附带图片；tools 供圆桌讨论期调用只读工具 */
export type StreamRequest = {
  system: string
  messages: Array<{ role: 'user' | 'assistant'; content: string }>
  images?: ImagePart[]
  tools?: LlmTool[]
  /** 最多允许连续调用几轮工具（默认 3 轮，达到上限后强制直接发言） */
  maxToolRounds?: number
  onDelta: (text: string) => void
  onToolStart?: (info: { id: string; name: string; label?: string; argsSummary: string }) => void
  onToolEnd?: (trace: ToolCallTrace) => void
  signal?: AbortSignal
  model?: string
  temperature?: number
}
export type StreamResult = {
  text: string
  model: string
  usage?: { prompt: number; completion: number }
  toolCalls?: ToolCallTrace[]
}
export type StreamFn = (req: StreamRequest) => Promise<StreamResult>

/** apiKey 直接给（应用从密钥库取）优先于 apiKeyEnv 环境变量（命令行用） */
export type LlmConfig = { baseUrl: string; model: string; apiKey?: string; apiKeyEnv?: string; temperature?: number }

export type LlmClient = {
  /** 要求模型返回 JSON，并用 schema 校验；失败重试一次 */
  chatJson<T>(schema: z.ZodType<T>, system: string, user: string): Promise<T>
  /** 普通文本回复 */
  chatText(system: string, user: string): Promise<string>
  /** 流式回复：讨论室逐字显示用；被 signal 中止时抛出，已收到的增量由调用方决定是否保留 */
  chatStream(req: StreamRequest): Promise<StreamResult>
  /** 探测端点是否可达 */
  ping(): Promise<void>
}

export class LlmJsonError extends Error {
  constructor(message: string, readonly raw: string) {
    super(message)
    this.name = 'LlmJsonError'
  }
}

export function extractJsonBlock(text: string): string | null {
  // 任意语言标签（json/JSON/javascript…）；取第一个以 { 开头的围栏
  for (const m of text.matchAll(/```[^\n`]*\n?([\s\S]*?)```/g)) {
    const inner = m[1].trim()
    if (inner.startsWith('{')) return inner
  }
  return braceSlice(text)
}

function braceSlice(text: string): string | null {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  return start === -1 || end <= start ? null : text.slice(start, end + 1)
}

export function parseJsonLoose<T>(
  schema: z.ZodType<T>,
  text: string,
): { ok: true; value: T } | { ok: false; error: string } {
  const candidates = [...new Set([text.trim(), extractJsonBlock(text), braceSlice(text)])].filter((c): c is string => !!c)
  let lastError = '回复里没有 JSON'
  for (const c of candidates) {
    let parsed: unknown
    try {
      parsed = JSON.parse(c)
    } catch (e) {
      lastError = (e as Error).message
      continue
    }
    const r = schema.safeParse(parsed)
    if (r.success) return { ok: true, value: r.data }
    lastError = z.prettifyError(r.error)
  }
  return { ok: false, error: lastError }
}

function resolveApiKey(cfg: LlmConfig): string {
  return cfg.apiKey || process.env[cfg.apiKeyEnv ?? 'ROUNDTABLE_LLM_KEY'] || 'local'
}

function makeOpenAiComplete(cfg: LlmConfig, fetchImpl?: typeof fetch): CompleteFn {
  const client = new OpenAI({
    baseURL: cfg.baseUrl,
    apiKey: resolveApiKey(cfg),
    maxRetries: 1,
    timeout: 120_000,
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
  })
  return async ({ system, user, json }) => {
    const res = await client.chat.completions.create({
      model: cfg.model,
      temperature: cfg.temperature ?? 0.2,
      // 9router 0.5.91 实测：请求里不带 stream 时按流式处理，返回 text/event-stream 且 JSON 后面拖一个 `data: [DONE]`；
      // 显式 stream:false 才拿到干净的 application/json（见 docs/probe-results.md R4）
      stream: false,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      ...(json ? { response_format: { type: 'json_object' as const } } : {}),
    })
    return res.choices[0]?.message?.content ?? ''
  }
}

const MAX_TOOL_OUTPUT_CHARS = 8000
const MAX_PARALLEL_TOOL_CALLS = 4

export function summarizeToolArgs(args: Record<string, unknown>, maxLen = 120): string {
  const entries = Object.entries(args).filter(([, v]) => v !== undefined && v !== null && v !== '')
  if (entries.length === 0) return ''
  const preferredKey = ['path', 'query', 'subpath', 'url', 'sql', 'name'].find((k) => typeof args[k] === 'string' && String(args[k]).trim())
  if (preferredKey && entries.length === 1) {
    return String(args[preferredKey]).trim().slice(0, maxLen)
  }
  const text = entries
    .map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`)
    .join(', ')
  return text.length > maxLen ? `${text.slice(0, maxLen)}…` : text
}

function clampToolText(s: string, maxChars: number): string {
  const clean = s.replace(/\r\n/g, '\n').trim()
  if (clean.length <= maxChars) return clean
  return `${clean.slice(0, maxChars)}\n…（输出过长，已截断）`
}

function isToolUnsupportedError(err: unknown): boolean {
  if (err instanceof OpenAI.APIError) {
    if (err.status === 400 || err.status === 422 || err.status === 501) return true
  }
  const msg = (err as Error)?.message ?? ''
  return /tool|function.?call|not support/i.test(msg) && !/abort|cancel/i.test(msg)
}

function makeOpenAiStream(cfg: LlmConfig, fetchImpl?: typeof fetch): StreamFn {
  const client = new OpenAI({
    baseURL: cfg.baseUrl,
    apiKey: resolveApiKey(cfg),
    maxRetries: 0,
    timeout: 300_000,
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
  })
  return async (req) => {
    const model = req.model ?? cfg.model
    const lastUserIdx = req.images && req.images.length > 0
      ? req.messages.map((m) => m.role).lastIndexOf('user')
      : -1
    const apiMessages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
      { role: 'system', content: req.system },
      ...req.messages.map((m, idx): OpenAI.Chat.Completions.ChatCompletionMessageParam => {
        if (m.role === 'user' && idx === lastUserIdx && req.images && req.images.length > 0) {
          return {
            role: 'user',
            content: [
              { type: 'text', text: m.content },
              ...req.images.map((img) => ({ type: 'image_url' as const, image_url: { url: img.url } })),
            ],
          }
        }
        return m.role === 'user'
          ? { role: 'user', content: m.content }
          : { role: 'assistant', content: m.content }
      }),
    ]

    const activeTools = req.tools && req.tools.length > 0 ? req.tools : undefined
    if (!activeTools) {
      const stream = await client.chat.completions.create(
        {
          model,
          temperature: req.temperature ?? cfg.temperature ?? 0.2,
          stream: true,
          messages: apiMessages,
        },
        { signal: req.signal },
      )
      let text = ''
      let usage: StreamResult['usage']
      let seenModel = model
      for await (const chunk of stream) {
        const delta = chunk.choices?.[0]?.delta?.content
        if (delta) {
          text += delta
          req.onDelta(delta)
        }
        // 9router 每个事件都带 usage（D6 实测），标准 OpenAI 只在最后一个事件带；有就取，以最后一次为准
        if (chunk.usage) usage = { prompt: chunk.usage.prompt_tokens ?? 0, completion: chunk.usage.completion_tokens ?? 0 }
        if (chunk.model) seenModel = chunk.model
      }
      return { text, model: seenModel, usage }
    }

    // ---------- 带 Function Calling 的多轮工具流式对话（不支持 tools 的端点自动无感降级） ----------
    const toolMap = new Map(activeTools.map((t) => [t.name, t]))
    const openAiTools: OpenAI.Chat.Completions.ChatCompletionTool[] = activeTools.map((t) => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      },
    }))
    const maxRounds = Math.max(1, Math.min(req.maxToolRounds ?? 3, 6))
    const conversation: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [...apiMessages]
    const traces: ToolCallTrace[] = []
    let fullText = ''
    let totalPrompt = 0
    let totalCompletion = 0
    let hasUsage = false
    let seenModel = model
    let toolsDisabledFallback = false

    for (let round = 0; round <= maxRounds; round++) {
      const allowToolsThisRound = !toolsDisabledFallback && round < maxRounds
      let stream
      try {
        stream = await client.chat.completions.create(
          {
            model,
            temperature: req.temperature ?? cfg.temperature ?? 0.2,
            stream: true,
            messages: conversation,
            ...(allowToolsThisRound ? { tools: openAiTools, tool_choice: 'auto' as const } : {}),
          },
          { signal: req.signal },
        )
      } catch (err) {
        if (allowToolsThisRound && round === 0 && isToolUnsupportedError(err)) {
          console.warn(`[llm] 模型端点不支持 tools 参数，本步自动降级为纯流式发言：${(err as Error).message}`)
          toolsDisabledFallback = true
          round = -1
          continue
        }
        throw err
      }

      let roundText = ''
      let roundUsage: { prompt: number; completion: number } | undefined
      const pendingCalls = new Map<number, { id: string; name: string; argsRaw: string }>()

      for await (const chunk of stream) {
        const choice = chunk.choices?.[0]
        const delta = choice?.delta?.content
        if (delta) {
          if (fullText.length > 0 && roundText.length === 0 && !fullText.endsWith('\n')) {
            fullText += '\n'
            req.onDelta('\n')
          }
          roundText += delta
          fullText += delta
          req.onDelta(delta)
        }
        const deltaCalls = choice?.delta?.tool_calls
        if (deltaCalls && deltaCalls.length > 0) {
          for (const tc of deltaCalls) {
            const idx = tc.index ?? 0
            const cur = pendingCalls.get(idx) ?? { id: tc.id || `call_${round}_${idx}`, name: '', argsRaw: '' }
            if (tc.id) cur.id = tc.id
            if (tc.function?.name) cur.name += tc.function.name
            if (tc.function?.arguments) cur.argsRaw += tc.function.arguments
            pendingCalls.set(idx, cur)
          }
        }
        if (chunk.usage) {
          roundUsage = { prompt: chunk.usage.prompt_tokens ?? 0, completion: chunk.usage.completion_tokens ?? 0 }
        }
        if (chunk.model) seenModel = chunk.model
      }

      if (roundUsage) {
        hasUsage = true
        totalPrompt += roundUsage.prompt
        totalCompletion += roundUsage.completion
      }

      if (pendingCalls.size === 0 || !allowToolsThisRound) {
        break
      }

      const orderedCalls = [...pendingCalls.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([, v]) => v)

      conversation.push({
        role: 'assistant',
        content: roundText || null,
        tool_calls: orderedCalls.map((c) => ({
          id: c.id,
          type: 'function' as const,
          function: { name: c.name, arguments: c.argsRaw || '{}' },
        })),
      })

      for (let i = 0; i < orderedCalls.length; i++) {
        const call = orderedCalls[i]!
        if (i >= MAX_PARALLEL_TOOL_CALLS) {
          conversation.push({
            role: 'tool',
            tool_call_id: call.id,
            content: `单步最多调用 ${MAX_PARALLEL_TOOL_CALLS} 个工具，本调用已跳过，请基于已有结果发言。`,
          })
          continue
        }
        const def = toolMap.get(call.name)
        let parsedArgs: Record<string, unknown> = {}
        try {
          const parsed: unknown = call.argsRaw ? JSON.parse(call.argsRaw) : {}
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            parsedArgs = parsed as Record<string, unknown>
          }
        } catch {
          parsedArgs = {}
        }
        const argsSummary = summarizeToolArgs(parsedArgs)
        req.onToolStart?.({ id: call.id, name: call.name, label: def?.label, argsSummary })
        const t0 = Date.now()
        let ok = true
        let output = ''
        if (!def) {
          ok = false
          output = `错误：未知工具 "${call.name}"`
        } else {
          try {
            output = await def.execute(parsedArgs, req.signal)
            if (output.startsWith('错误：')) ok = false
          } catch (err) {
            ok = false
            output = `工具执行异常：${(err as Error).message}`
          }
        }
        const clampedOutput = clampToolText(output, MAX_TOOL_OUTPUT_CHARS)
        const durationMs = Math.max(1, Date.now() - t0)
        const trace: ToolCallTrace = {
          id: call.id,
          name: call.name,
          ...(def?.label ? { label: def.label } : {}),
          argsSummary,
          resultPreview: clampToolText(output, 220),
          durationMs,
          ok,
        }
        traces.push(trace)
        req.onToolEnd?.(trace)
        conversation.push({
          role: 'tool',
          tool_call_id: call.id,
          content: clampedOutput || '（空结果）',
        })
      }
    }

    return {
      text: fullText,
      model: seenModel,
      ...(hasUsage ? { usage: { prompt: totalPrompt, completion: totalCompletion } } : {}),
      ...(traces.length > 0 ? { toolCalls: traces } : {}),
    }
  }
}

export function createLlm(
  cfg: LlmConfig,
  deps: { complete?: CompleteFn; stream?: StreamFn; fetchImpl?: typeof fetch } = {},
): LlmClient {
  const complete = deps.complete ?? makeOpenAiComplete(cfg, deps.fetchImpl)
  const stream = deps.stream ?? makeOpenAiStream(cfg, deps.fetchImpl)
  const fetchImpl = deps.fetchImpl ?? fetch
  return {
    async ping() {
      const url = `${cfg.baseUrl.replace(/\/$/, '')}/models`
      let res: Response
      try {
        res = await fetchImpl(url, { signal: AbortSignal.timeout(5_000), headers: { authorization: `Bearer ${resolveApiKey(cfg)}` } })
      } catch (e) {
        throw new Error(`无法连接模型端点：${url}（${(e as Error).message}）。请检查地址是否可访问。`, { cause: e })
      }
      if (!res.ok) throw new Error(`模型端点已响应但返回 HTTP ${res.status}：${url}。请检查地址与密钥。`)
    },
    async chatText(system, user) {
      return complete({ system, user, json: false })
    },
    chatStream(req) {
      return stream(req)
    },
    async chatJson(schema, system, user) {
      let jsonMode = true
      let text: string
      try {
        text = await complete({ system, user, json: true })
      } catch (e) {
        // 只在端点明确拒绝请求（400，通常是不支持 response_format）时降级；连接/鉴权/限流错误直接抛出
        if (e instanceof OpenAI.APIError && e.status !== 400) throw e
        console.warn(`[llm] json 模式失败，退回文本模式：${(e as Error).message}`)
        jsonMode = false
        text = await complete({ system, user, json: false })
      }
      let r = parseJsonLoose(schema, text)
      if (r.ok) return r.value
      const first = text
      const retryUser = `${user}\n\n上一次输出无法解析为要求的 JSON：${r.error}\n请只输出一个合法的 JSON 对象，不要任何解释或围栏。`
      text = await complete({ system, user: retryUser, json: jsonMode })
      r = parseJsonLoose(schema, text)
      if (r.ok) return r.value
      throw new LlmJsonError(`模型两次都没有返回合法 JSON：${r.error}`, `${first}\n---\n${text}`)
    },
  }
}
