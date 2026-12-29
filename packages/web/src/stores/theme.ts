// 主题偏好：存储失败时仍可切换，system 交给 CSS 实时跟随系统。
import { create } from 'zustand'

export type Theme = 'system' | 'light' | 'dark'

function readTheme(): Theme {
  try {
    const saved = localStorage.getItem('rt.theme')
    if (saved === 'light' || saved === 'dark') return saved
  } catch {
    /* 隐私模式下使用系统主题。 */
  }
  return 'system'
}

function resolveIsDark(theme: Theme): boolean {
  if (theme === 'dark') return true
  if (theme === 'light') return false
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches
  }
  return false
}

function applyTheme(theme: Theme) {
  if (typeof document !== 'undefined') {
    if (theme === 'system') delete document.documentElement.dataset.theme
    else document.documentElement.dataset.theme = theme
    document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((meta) => {
      const dark = theme === 'system' ? meta.media.includes('dark') : theme === 'dark'
      meta.content = dark ? '#121110' : '#EAE6DF'
    })
  }
  if (typeof window !== 'undefined') {
    window.roundtableDesktop?.syncTitleBarTheme?.(resolveIsDark(theme))
  }
}

export const useThemeStore = create<{ theme: Theme; setTheme: typeof setTheme }>(() => ({ theme: readTheme(), setTheme }))

export function setTheme(theme: Theme) {
  applyTheme(theme)
  try {
    localStorage.setItem('rt.theme', theme)
  } catch {
    /* 保留本窗口选择。 */
  }
  useThemeStore.setState({ theme })
}

let mediaBound = false
export function initializeTheme() {
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    if (window.roundtableDesktop?.shell === 'electron' || /Electron\//.test(navigator.userAgent)) {
      document.documentElement.dataset.desktopShell = 'electron'
    }
    if (!mediaBound && typeof window.matchMedia === 'function') {
      mediaBound = true
      const mq = window.matchMedia('(prefers-color-scheme: dark)')
      mq.addEventListener?.('change', () => {
        if (useThemeStore.getState().theme === 'system') {
          window.roundtableDesktop?.syncTitleBarTheme?.(mq.matches)
        }
      })
    }
  }
  applyTheme(useThemeStore.getState().theme)
}
