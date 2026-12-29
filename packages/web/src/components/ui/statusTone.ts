// 任务状态统一语义；Record 确保已有任务状态不能漏映射。
import type { TaskStatus } from '../../api/types'

export type StatusTone = 'neutral' | 'info' | 'warning' | 'success' | 'danger'
const taskTones: Record<TaskStatus, StatusTone> = {
  queued: 'info',
  running: 'info',
  needs_input: 'warning',
  needs_review: 'warning',
  merged: 'success',
  done: 'success',
  failed: 'danger',
  discarded: 'neutral',
  cancelled: 'neutral',
  todo: 'neutral',
}
export function taskStatusTone(status: string): StatusTone {
  return Object.hasOwn(taskTones, status) ? taskTones[status as TaskStatus] : 'neutral'
}
