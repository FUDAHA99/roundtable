import { useEffect, type RefObject } from 'react'
import type { DrawerName } from './ShellContext'

const focusable =
  'a[href], button:not(:disabled), select:not(:disabled), input:not(:disabled), textarea:not(:disabled), summary, [tabindex]:not([tabindex="-1"])'

export function useDrawerFocus(
  drawer: DrawerName | null,
  rooms: RefObject<HTMLElement | null>,
  details: RefObject<HTMLElement | null>,
  close: () => void,
) {
  useEffect(() => {
    if (!drawer) return
    const panel = (drawer === 'rooms' ? rooms : details).current
    if (!panel) return
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const targets = () =>
      [...panel.querySelectorAll<HTMLElement>(focusable)].filter(
        (element) => element.tabIndex >= 0 && element.getClientRects().length && !element.closest('[inert]'),
      )
    ;(targets()[0] ?? panel).focus()
    const onKeyDown = (event: KeyboardEvent) => {
      // 内层的新建房间 dialog 自己接管焦点和 Escape。
      if (document.querySelector('dialog[open]')) return
      if (event.key === 'Escape') {
        event.preventDefault()
        close()
      }
      if (event.key !== 'Tab') return
      const elements = targets()
      const first = elements[0]
      const last = elements.at(-1)
      if (!first) {
        event.preventDefault()
        panel.focus()
        return
      }
      if (event.shiftKey && (document.activeElement === first || !panel.contains(document.activeElement))) {
        event.preventDefault()
        last?.focus()
      } else if (!event.shiftKey && (document.activeElement === last || !panel.contains(document.activeElement))) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      // 等 inert 移除后归还；切换断点时隐藏的触发器不应接收焦点。
      requestAnimationFrame(() => {
        if (document.activeElement !== document.body && !panel.contains(document.activeElement)) return
        if (
          trigger?.isConnected &&
          trigger.getClientRects().length &&
          !trigger.closest('[inert]') &&
          !document.querySelector('dialog[open]')
        )
          trigger.focus()
      })
    }
  }, [drawer, rooms, details, close])
}
