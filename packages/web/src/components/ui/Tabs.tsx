// 受控横向标签：沿用房间面板的 roving tabindex、方向键、Home / End 自动激活。
import { useRef, type ReactNode } from 'react'
import { nextTabIndex } from './nextTabIndex'
import styles from './Tabs.module.css'

export type TabsProps<T extends string> = {
  tabs: readonly { id: T; label: ReactNode }[]
  value: T
  onChange: (value: T) => void
  panelId: string
  label: string
  className?: string
}
export function Tabs<T extends string>({ tabs, value, onChange, panelId, label, className = '' }: TabsProps<T>) {
  const buttons = useRef<(HTMLButtonElement | null)[]>([])
  return (
    <div className={`${styles.tabs} ${className}`} role="tablist" aria-label={label}>
      {tabs.map((tab, index) => (
        <button
          key={tab.id}
          ref={(node) => {
            buttons.current[index] = node
          }}
          type="button"
          role="tab"
          id={`${panelId}-tab-${tab.id}`}
          aria-controls={`${panelId}-panel-${tab.id}`}
          aria-selected={tab.id === value}
          tabIndex={tab.id === value ? 0 : -1}
          onClick={() => onChange(tab.id)}
          onKeyDown={(event) => {
            const next = nextTabIndex(index, event.key, tabs.length)
            if (next !== null) {
              event.preventDefault()
              onChange(tabs[next].id)
              buttons.current[next]?.focus()
            }
          }}
        >
          {tab.label}
        </button>
      ))}
    </div>
  )
}
