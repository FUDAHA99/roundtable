// 设置页的"发现模型"：对 OpenAI 兼容端点发 GET /models，返回 id 列表。5 秒超时，错误转成中文。
import { ApiError } from './errors.js'

export async function discoverModels(
  baseUrl: string,
  apiKey: string | undefined,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 5_000,
): Promise<string[]> {
  const url = `${baseUrl.replace(/\/$/, '')}/models`
  let res: Response
  try {
    res = await fetchImpl(url, {
      headers: { authorization: `Bearer ${apiKey || 'local'}` },
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (e) {
    throw ApiError.badRequest(`无法连接模型端点 ${url}：${(e as Error).message}`, 'llm_unreachable')
  }
  if (!res.ok) throw ApiError.badRequest(`模型端点返回 HTTP ${res.status}：${url}`, 'llm_http_error')
  let body: unknown
  try {
    body = await res.json()
  } catch {
    throw ApiError.badRequest(`模型端点返回的不是 JSON：${url}`, 'llm_bad_response')
  }
  const data = (body as { data?: unknown })?.data
  if (!Array.isArray(data)) throw ApiError.badRequest(`模型端点的响应里没有 data 数组：${url}`, 'llm_bad_response')
  const ids = data.map((m) => (m as { id?: unknown })?.id).filter((id): id is string => typeof id === 'string')
  return [...new Set(ids)].sort()
}
