// 原生选择器：保留平台键盘与弹出行为，仅统一箭头和主题外观。
import type { ComponentPropsWithRef } from 'react'
import styles from './Select.module.css'

export type SelectProps = ComponentPropsWithRef<'select'>
export function Select({ className = '', ...props }: SelectProps) {
  return <select {...props} className={`${styles.select} ${className}`} />
}
