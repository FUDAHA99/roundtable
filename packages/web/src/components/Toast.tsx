// 全局短反馈：Error 自动使用错误语义；错误常驻，悬停或聚焦暂停计时。
import { useEffect, useRef, useState } from 'react'
import { describeError } from '../api/errors'
import { Icon } from './ui/Icon'
import { IconButton } from './ui/IconButton'
import { inferToastTone, type ToastTone } from './ui/toastTone'
import styles from './Toast.module.css'

export type ToastProps = { message: unknown; onClose: () => void; tone?: ToastTone }
export function Toast({ message, onClose, tone }: ToastProps) {
  const resolved = inferToastTone(message, tone)
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const close = useRef(onClose)
  useEffect(() => {
    close.current = onClose
  }, [onClose])
  useEffect(() => {
    if (!message || resolved === 'error' || hovered || focused) return
    const timer = window.setTimeout(() => close.current(), 3500)
    return () => window.clearTimeout(timer)
  }, [message, resolved, hovered, focused])

  if (!message) return null
  return (
    <div
      className={`${styles.toast} ${styles[resolved]}`}
      role={resolved === 'error' ? 'alert' : 'status'}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocusCapture={() => setFocused(true)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false)
      }}
    >
      <Icon name={resolved === 'error' ? 'alert' : resolved === 'success' ? 'check' : 'info'} />
      <span className={styles.message}>{describeError(message)}</span>
      <IconButton label="关闭提示" variant="ghost" size="sm" onClick={onClose}>
        <Icon name="x" />
      </IconButton>
    </div>
  )
}
