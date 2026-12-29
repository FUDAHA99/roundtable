import type { Health } from '../api/types'
import { StatusBadge, type StatusTone } from './ui'

export const healthLabels: Record<Health['state'], string> = {
  connected: '已连接',
  connecting: '连接中',
  reconnecting: '重连中',
  kicked: '已被顶替',
  auth_failed: '凭据无效',
  failed: '失败',
  stopped: '已停止',
}
export function healthTone(health?: Health): StatusTone {
  switch (health?.state) {
    case 'connected':
      return 'success'
    case 'connecting':
    case 'reconnecting':
      return 'info'
    case 'kicked':
      return 'warning'
    case 'auth_failed':
    case 'failed':
      return 'danger'
    default:
      return 'neutral'
  }
}
export function BridgeHealth({ health }: { health?: Health }) {
  return (
    <StatusBadge tone={healthTone(health)} dot title={health?.detail}>
      {health ? healthLabels[health.state] : '状态待同步'}
    </StatusBadge>
  )
}
