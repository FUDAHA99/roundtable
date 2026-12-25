// 兼容原有调用：字符串仍为成功，Error 自动为错误；显式 tone 优先。
export type ToastTone = 'success' | 'error' | 'info'
export function inferToastTone(message: unknown, tone?: ToastTone): ToastTone {
  return tone ?? (message instanceof Error ? 'error' : 'success')
}
