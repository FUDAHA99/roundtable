// 页面页头：20px 标题、13px 说明；窄窗口动作折行，标题不截断。
import type { ComponentPropsWithRef, ReactNode } from 'react'
import styles from './PageHeader.module.css'

export type PageHeaderProps = Omit<ComponentPropsWithRef<'header'>, 'title'> & {
  title: ReactNode
  description?: ReactNode
  actions?: ReactNode
}
export function PageHeader({ title, description, actions, className = '', ...props }: PageHeaderProps) {
  return (
    <header {...props} className={`${styles.header} ${className}`}>
      <div className={styles.text}>
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      {actions && <div className={styles.actions}>{actions}</div>}
    </header>
  )
}
