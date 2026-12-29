// 单行原生输入；URL、邮箱及路径关闭拼写检查，path 是 text 的语义别名。
import type { ComponentPropsWithRef } from 'react'
import styles from './Input.module.css'

export type InputProps = ComponentPropsWithRef<'input'> & { pathLike?: boolean }
export function Input({ type = 'text', pathLike = false, spellCheck, className = '', ...props }: InputProps) {
  return (
    <input
      {...props}
      type={type === 'path' ? 'text' : type}
      spellCheck={spellCheck ?? !(pathLike || type === 'path' || type === 'url' || type === 'email')}
      className={`${styles.input} ${className}`}
    />
  )
}
