// 纯图标动作：必须提供中文 label，同时作为可访问名称和悬停提示。
import { Button, type ButtonProps } from './Button'
import styles from './IconButton.module.css'

export type IconButtonProps = Omit<ButtonProps, 'icon' | 'aria-label' | 'title'> & { label: string }
export function IconButton({ label, size = 'md', className = '', ...props }: IconButtonProps) {
  return <Button {...props} size={size} aria-label={label} title={label} className={`${styles.button} ${styles[size]} ${className}`} />
}
