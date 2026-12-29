// 布尔开关：原生 checkbox 保留 Space 操作；支持受控及 defaultChecked。
import { useState, type ComponentPropsWithRef, type ReactNode } from 'react'
import styles from './Switch.module.css'

export type SwitchProps = Omit<ComponentPropsWithRef<'input'>, 'type' | 'role' | 'children' | 'aria-checked'> & { label: ReactNode }
export function Switch({ label, checked, defaultChecked = false, onChange, className = '', ...props }: SwitchProps) {
  const [internal, setInternal] = useState(defaultChecked)
  const selected = checked ?? internal
  return (
    <label className={`${styles.label} ${className}`}>
      <input
        {...props}
        type="checkbox"
        role="switch"
        checked={selected}
        aria-checked={selected}
        onChange={(event) => {
          setInternal(event.currentTarget.checked)
          onChange?.(event)
        }}
      />
      <span>{label}</span>
    </label>
  )
}
