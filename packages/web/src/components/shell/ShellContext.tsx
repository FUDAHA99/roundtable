import type { ToastTone } from '../ui'
import { createContext, useCallback, useContext, useEffect, useState } from 'react'

export type DrawerName = 'rooms' | 'details'
export type ShellState = {
  onToast(message: unknown, tone?: ToastTone): void
  detailsDocked: boolean
  detailsOpen: boolean
  toggleDetails(): void
  openDrawer(name: DrawerName): void
  closeDrawers(): void
}

export const ShellContext = createContext<ShellState | null>(null)

export function useShell(): ShellState {
  const shell = useContext(ShellContext)
  if (!shell) throw new Error('useShell 必须在主壳内使用')
  return shell
}

// 与 Layout 的两个断点保持一致；跨断点清理抽屉，避免遗留背景锁定。
export function useShellController() {
  const [mobile, setMobile] = useState(() => matchMedia('(max-width: 768px)').matches)
  const [detailsDocked, setDetailsDocked] = useState(() => matchMedia('(min-width: 1200px)').matches)
  const [drawer, setDrawer] = useState<DrawerName | null>(null)
  const closeDrawers = useCallback(() => setDrawer(null), [])
  useEffect(() => {
    const narrow = matchMedia('(max-width: 768px)')
    const wide = matchMedia('(min-width: 1200px)')
    const update = () => {
      setMobile(narrow.matches)
      setDetailsDocked(wide.matches)
      setDrawer(null)
    }
    narrow.addEventListener('change', update)
    wide.addEventListener('change', update)
    return () => {
      narrow.removeEventListener('change', update)
      wide.removeEventListener('change', update)
    }
  }, [])
  const openDrawer = useCallback(
    (name: DrawerName) => {
      if ((name === 'rooms' && mobile) || (name === 'details' && !detailsDocked)) setDrawer(name)
    },
    [mobile, detailsDocked],
  )
  const toggleDetails = useCallback(() => {
    if (!detailsDocked) setDrawer((current) => (current === 'details' ? null : 'details'))
  }, [detailsDocked])
  return { mobile, drawer, detailsDocked, detailsOpen: detailsDocked || drawer === 'details', openDrawer, toggleDetails, closeDrawers }
}
