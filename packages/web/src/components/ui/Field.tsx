// 字段容器：关联标签、提示与错误；只接收一个会透传原生属性的控件。
import { cloneElement, useId, type ReactElement, type ReactNode } from 'react'
import styles from './Field.module.css'

type ControlProps = {
  id?: string
  required?: boolean
  'aria-describedby'?: string
  'aria-invalid'?: boolean | 'true' | 'false' | 'grammar' | 'spelling'
}
export type FieldProps = {
  label: ReactNode
  hint?: ReactNode
  error?: ReactNode
  required?: boolean
  htmlFor?: string
  children: ReactElement<ControlProps>
}
export function Field({ label, hint, error, required, htmlFor, children }: FieldProps) {
  const generated = useId()
  const id = htmlFor ?? children.props.id ?? generated
  const describedBy =
    [children.props['aria-describedby'], hint ? `${id}-hint` : '', error ? `${id}-error` : ''].filter(Boolean).join(' ') || undefined
  return (
    <div className={styles.field}>
      <label htmlFor={id}>
        {label}
        {(required ?? children.props.required) && <span className={styles.required}>（必填）</span>}
      </label>
      {cloneElement(children, {
        id,
        required: required ?? children.props.required,
        'aria-describedby': describedBy,
        'aria-invalid': error ? true : children.props['aria-invalid'],
      })}
      {hint && (
        <p id={`${id}-hint`} className={styles.hint}>
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} className={styles.error} role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
