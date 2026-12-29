// 分组面板：普通表面、细分隔、无阴影；标题与动作可选。
import type { ComponentPropsWithRef, ReactNode } from 'react'
import styles from './Panel.module.css'

export type PanelProps = Omit<ComponentPropsWithRef<'section'>, 'title'> & { title?: ReactNode; actions?: ReactNode }
export function Panel({ title, actions, children, className = '', ...props }: PanelProps) {
  return (
    <section {...props} className={`${styles.panel} ${className}`}>
      {(title || actions) && (
        <header className={styles.header}>
          {title && <h2>{title}</h2>}
          {actions && <div className={styles.actions}>{actions}</div>}
        </header>
      )}
      {children}
    </section>
  )
}
