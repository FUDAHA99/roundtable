// 就地反馈：错误用 alert，其余用 status；支持重试等后续操作。
import type { ReactNode } from 'react'
import { Icon } from './Icon'
import type { StatusTone } from './statusTone'
import styles from './InlineAlert.module.css'

export type InlineAlertProps = { tone?: StatusTone; children: ReactNode; actions?: ReactNode }
export function InlineAlert({ tone = 'info', children, actions }: InlineAlertProps) {
  return (
    <div className={`${styles.alert} ${styles[tone]}`} role={tone === 'danger' ? 'alert' : 'status'}>
      <Icon name={tone === 'danger' || tone === 'warning' ? 'alert' : tone === 'success' ? 'check' : 'info'} />
      <div className={styles.message}>{children}</div>
      {actions && <div className={styles.actions}>{actions}</div>}
    </div>
  )
}
