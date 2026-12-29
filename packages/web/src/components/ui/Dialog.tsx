// 原生模态对话框：初始焦点、Escape、背景隔离及关闭后归还触发焦点。
import { useEffect, useId, useRef, type ReactNode, type RefObject } from 'react'
import { Icon } from './Icon'
import { IconButton } from './IconButton'
import styles from './Dialog.module.css'

export type DialogProps = {
  open: boolean
  onClose: () => void
  title: ReactNode
  description?: ReactNode
  initialFocusRef?: RefObject<HTMLElement | null>
  children: ReactNode
}
export function Dialog({ open, onClose, title, description, initialFocusRef, children }: DialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const id = useId()
  useEffect(() => {
    const dialog = dialogRef.current
    if (!open || !dialog) return
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
    dialog.showModal()
    ;(initialFocusRef?.current ?? closeRef.current)?.focus()
    return () => {
      dialog.close()
      if (trigger?.isConnected) trigger.focus()
    }
  }, [open, initialFocusRef])

  return (
    <dialog
      ref={dialogRef}
      className={styles.dialog}
      aria-labelledby={`${id}-title`}
      aria-describedby={description ? `${id}-description` : undefined}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      onClose={() => {
        if (dialogRef.current && !dialogRef.current.open && open) onClose()
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Tab') return
        // 原生模态隔离背景；补上首尾循环，避免焦点移到浏览器地址栏。
        const controls = [
          ...event.currentTarget.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href], [tabindex]'),
        ].filter((node) => !node.matches(':disabled, [tabindex="-1"]') && node.getClientRects().length > 0)
        const first = controls[0]
        const last = controls.at(-1)
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault()
          last?.focus()
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault()
          first?.focus()
        }
      }}
    >
      <header className={styles.header}>
        <h2 id={`${id}-title`}>{title}</h2>
        <IconButton ref={closeRef} label="关闭对话框" variant="ghost" onClick={onClose}>
          <Icon name="x" />
        </IconButton>
      </header>
      {description && (
        <p className={styles.description} id={`${id}-description`}>
          {description}
        </p>
      )}
      {children}
    </dialog>
  )
}
