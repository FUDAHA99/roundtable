// 动作按钮：主 / 次 / 危险 / 轻量；busy 保留原内容宽度并阻止重复提交。
import type { ComponentPropsWithRef, ReactNode } from 'react'
import { Icon } from './Icon'
import styles from './Button.module.css'

export type ButtonProps = ComponentPropsWithRef<'button'> & {
  variant?: 'primary' | 'secondary' | 'danger' | 'ghost'
  size?: 'sm' | 'md'
  busy?: boolean
  busyLabel?: string
  icon?: ReactNode
}

export function Button({
  variant = 'secondary',
  size = 'md',
  busy = false,
  busyLabel = '正在处理…',
  icon,
  children,
  className = '',
  disabled,
  type = 'button',
  onClick,
  ...props
}: ButtonProps) {
  // busy 时不加 disabled：禁用会让按钮失焦、aria-busy 与进行中文案无法播报。改用 aria-disabled 并拦截点击（含表单隐式提交触发的 click）。
  return (
    <button
      {...props}
      type={type}
      disabled={disabled}
      aria-disabled={busy || disabled || undefined}
      aria-busy={busy || undefined}
      onClick={(event) => {
        if (busy) {
          event.preventDefault()
          event.stopPropagation()
          return
        }
        onClick?.(event)
      }}
      className={`${styles.button} ${styles[variant]} ${styles[size]} ${className}`}
    >
      <span className={styles.content} aria-hidden={busy || undefined}>
        {icon && <span className={styles.icon}>{icon}</span>}
        {children}
      </span>
      {busy && (
        <span className={styles.busy}>
          <Icon name="loader" />
          <span className={styles.srOnly}>{busyLabel}</span>
        </span>
      )}
    </button>
  )
}
