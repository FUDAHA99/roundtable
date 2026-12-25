// 多行原生输入：正文行高、可垂直调整，支持错误与禁用状态。
import type { ComponentPropsWithRef } from 'react'
import styles from './Textarea.module.css'

export type TextareaProps = ComponentPropsWithRef<'textarea'>
export function Textarea({ className = '', rows = 3, ...props }: TextareaProps) {
  return <textarea {...props} rows={rows} className={`${styles.textarea} ${className}`} />
}
