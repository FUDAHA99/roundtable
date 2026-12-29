// 空态：页级留阅读空间，面板级紧凑；解释原因并给出下一步。
import type { ReactNode } from 'react'
import styles from './EmptyState.module.css'

export type EmptyStateProps = { size?: 'page' | 'panel'; title: ReactNode; description: ReactNode; action?: ReactNode }
export function EmptyState({ size = 'panel', title, description, action }: EmptyStateProps) {
  const Heading = size === 'page' ? 'h2' : 'h3'
  return (
    <div className={`${styles.empty} ${styles[size]}`}>
      <Heading>{title}</Heading>
      <p>{description}</p>
      {action && <div className={styles.action}>{action}</div>}
    </div>
  )
}
