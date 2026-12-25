export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly files: string[] = [],
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers)
  if (typeof init?.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }

  let response: Response
  try {
    response = await fetch(path, { ...init, headers, credentials: 'include' })
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw error
    throw new ApiError(0, 'network_error', '无法连接服务器，请检查服务是否启动或稍后重试')
  }

  if (response.status === 204) return undefined as T
  const body: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const error = body as { code?: unknown; message?: unknown; files?: unknown } | null
    const destination = response.status === 401 ? '/login' : response.status === 423 ? '/setup' : null
    if (destination && window.location.pathname !== destination) window.location.replace(destination)
    throw new ApiError(
      response.status,
      typeof error?.code === 'string' ? error.code : 'request_failed',
      typeof error?.message === 'string' ? error.message : `请求失败（${response.status}），请稍后重试`,
      Array.isArray(error?.files) ? error.files.filter((file): file is string => typeof file === 'string') : [],
    )
  }
  if (body === null) throw new ApiError(response.status, 'invalid_response', '服务器返回的内容无法解析，请稍后重试')
  return body as T
}
