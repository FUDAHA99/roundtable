// 原生复选框：整条标签可点，支持选中、未选中与禁用。
import type { ComponentPropsWithRef, ReactNode } from 'react'
import styles from './Checkbox.module.css'

export type CheckboxProps = Omit<ComponentPropsWithRef<'input'>, 'type' | 'children'> & { label: ReactNode }
export function Checkbox({ label, className = '', ...props }: CheckboxProps) {
  return (
    <label className={`${styles.label} ${className}`}>
      <input {...props} type="checkbox" />
      <span>{label}</span>
    </label>
  )
}
