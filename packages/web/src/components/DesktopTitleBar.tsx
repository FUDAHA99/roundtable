import { useEffect, useState } from 'react'
import { useLocation, useParams } from 'react-router'
import { useCompanyStore } from '../stores/company'
import { useRoundtableStore } from '../stores/roundtable'
import { BrandMark } from './Brand'
import { SETTINGS_HUB_ITEMS } from './SettingsHubLayout'
import styles from './DesktopTitleBar.module.css'

const PAGE_LABELS: Record<string, string> = {
  '/': '数字总部',
  '/team': '团队',
  '/knowledge': '知识库',
  '/workflows': '工作流',
  '/usage': '用量账本',
  '/wizard': '初始化向导',
  '/login': '登录',
  '/setup': '设置密码',
  ...Object.fromEntries(SETTINGS_HUB_ITEMS.map((item) => [item.to, item.label])),
}

export function isElectronDesktopShell(): boolean {
  if (typeof window === 'undefined') return false
  return window.roundtableDesktop?.shell === 'electron' || /Electron\//.test(navigator.userAgent)
}

export function DesktopTitleBar() {
  const { pathname } = useLocation()
  const { roomId } = useParams()
  const companies = useCompanyStore((s) => s.companies)
  const currentId = useCompanyStore((s) => s.currentId)
  const rooms = useRoundtableStore((s) => s.rooms)
  const [maximized, setMaximized] = useState(false)

  const inElectron = isElectronDesktopShell()

  useEffect(() => {
    if (!inElectron) return
    const bridge = window.roundtableDesktop
    void bridge
      ?.isWindowMaximized?.()
      .then((v) => setMaximized(Boolean(v)))
      .catch((err: unknown) => {
        console.warn('[roundtable] 读取窗口最大化状态失败', err)
      })
    const off = bridge?.onMaximizedChange?.((v) => setMaximized(Boolean(v)))
    return () => {
      off?.()
    }
  }, [inElectron])

  if (!inElectron) return null

  const isMac = window.roundtableDesktop?.platform === 'darwin'
  const normalized = pathname.replace(/\/$/, '') || '/'
  const companyName = companies.find((c) => c.id === currentId)?.name
  const roomTitle = roomId ? rooms.find((r) => r.id === roomId)?.title : undefined
  const section = roomTitle || PAGE_LABELS[normalized] || ''

  return (
    <div
      className={`${styles.titlebar} ${isMac ? styles.macInset : ''}`}
      onDoubleClick={() => {
        if (!isMac) {
          void window.roundtableDesktop
            ?.toggleMaximizeWindow?.()
            .then((v) => setMaximized(Boolean(v)))
            .catch((err: unknown) => {
              console.warn('[roundtable] 切换窗口最大化状态失败', err)
            })
        }
      }}
    >
      <div className={styles.centerTitle} aria-hidden="true">
        <span className={styles.mark}>
          <BrandMark size={13} />
        </span>
        <span className={styles.label}>
          圆桌
          {companyName ? (
            <>
              <span className={styles.sep}> · </span>
              {companyName}
            </>
          ) : null}
          {section && section !== '数字总部' ? (
            <>
              <span className={styles.sep}> · </span>
              {section}
            </>
          ) : null}
        </span>
      </div>

      {!isMac && (
        <div className={styles.winControls} onDoubleClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            className={styles.winBtn}
            aria-label="最小化"
            title="最小化"
            onClick={() => window.roundtableDesktop?.minimizeWindow?.()}
          >
            <svg width="11" height="11" viewBox="0 0 11 11" fill="none" aria-hidden="true">
              <path d="M1.75 5.5H9.25" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
            </svg>
          </button>
          <button
            type="button"
            className={styles.winBtn}
            aria-label={maximized ? '向下还原' : '最大化'}
            title={maximized ? '向下还原' : '最大化'}
            onClick={() => {
              void window.roundtableDesktop
                ?.toggleMaximizeWindow?.()
                .then((v) => setMaximized(Boolean(v)))
                .catch((err: unknown) => {
                  console.warn('[roundtable] 切换窗口最大化状态失败', err)
                })
            }}
          >
            {maximized ? (
              <svg width="11" height="11" viewBox="0 0 11 11" fill="none" aria-hidden="true">
                <rect x="1.6" y="3.3" width="6.1" height="6.1" rx="1.1" stroke="currentColor" strokeWidth="1.2" />
                <path
                  d="M3.5 3.3V2.4C3.5 1.9 3.9 1.5 4.4 1.5H8.6C9.1 1.5 9.5 1.9 9.5 2.4V6.6C9.5 7.1 9.1 7.5 8.6 7.5H7.7"
                  stroke="currentColor"
                  strokeWidth="1.2"
                />
              </svg>
            ) : (
              <svg width="11" height="11" viewBox="0 0 11 11" fill="none" aria-hidden="true">
                <rect x="1.8" y="1.8" width="7.4" height="7.4" rx="1.3" stroke="currentColor" strokeWidth="1.25" />
              </svg>
            )}
          </button>
          <button
            type="button"
            className={`${styles.winBtn} ${styles.closeBtn}`}
            aria-label="关闭窗口"
            title="关闭"
            onClick={() => window.roundtableDesktop?.closeWindow?.()}
          >
            <svg width="11" height="11" viewBox="0 0 11 11" fill="none" aria-hidden="true">
              <path d="M2.2 2.2L8.8 8.8M8.8 2.2L2.2 8.8" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      )}
    </div>
  )
}
