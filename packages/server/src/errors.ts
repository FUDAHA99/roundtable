// 接口错误的统一形状：{ code, message }。路由里 throw ApiError，app.onError 统一转成 JSON。
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'ApiError'
  }

  static badRequest(message: string, code = 'invalid_input'): ApiError {
    return new ApiError(400, code, message)
  }
  static unauthorized(message = '请先登录'): ApiError {
    return new ApiError(401, 'unauthorized', message)
  }
  static forbidden(message: string, code = 'forbidden'): ApiError {
    return new ApiError(403, code, message)
  }
  static notFound(message = '没有这个资源'): ApiError {
    return new ApiError(404, 'not_found', message)
  }
  static conflict(message: string, code = 'conflict'): ApiError {
    return new ApiError(409, code, message)
  }
  static setupRequired(): ApiError {
    return new ApiError(423, 'setup_required', '服务尚未初始化，请先设置密码')
  }
}

export type ErrorBody = { code: string; message: string }

export function toErrorBody(err: unknown): { status: number; body: ErrorBody } {
  if (err instanceof ApiError) return { status: err.status, body: { code: err.code, message: err.message } }
  const message = err instanceof Error ? err.message : String(err)
  return { status: 500, body: { code: 'internal', message: `服务器内部错误：${message}` } }
}
