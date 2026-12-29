// 状态徽标：五种语义始终配文字；圆点仅作辅助，不单靠颜色表达。
import type { ComponentPropsWithRef } from 'react'
import type { StatusTone } from './statusTone'
import styles from './StatusBadge.module.css'

export type StatusBadgeProps = ComponentPropsWithRef<'span'> & { tone?: StatusTone; dot?: boolean }
export function StatusBadge({ tone = 'neutral', dot = false, children, className = '', ...props }: StatusBadgeProps) {
  return (
    <span {...props} className={`${styles.badge} ${styles[tone]} ${className}`}>
      {dot && <span className={styles.dot} aria-hidden="true" />}
      {children}
    </span>
  )
}
