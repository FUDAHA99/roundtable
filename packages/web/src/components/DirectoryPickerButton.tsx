import { useState } from 'react'
import { Button, Icon } from './ui'

declare global {
  interface Window {
    roundtableDesktop?: {
      shell?: string
      platform?: string
      version?: string
      pickDirectory?: (defaultPath?: string) => Promise<string | null>
      syncTitleBarTheme?: (dark: boolean) => void
      minimizeWindow?: () => void
      toggleMaximizeWindow?: () => Promise<boolean>
      isWindowMaximized?: () => Promise<boolean>
      closeWindow?: () => void
      onMaximizedChange?: (listener: (maximized: boolean) => void) => () => void
    }
  }
}

export function hasDesktopDirectoryPicker(): boolean {
  return typeof window !== 'undefined' && typeof window.roundtableDesktop?.pickDirectory === 'function'
}

export function DirectoryPickerButton({
  currentPath,
  disabled,
  label = '浏览…',
  onPick,
}: {
  currentPath?: string
  disabled?: boolean
  label?: string
  onPick: (pickedPath: string) => void
}) {
  const [picking, setPicking] = useState(false)
  if (!hasDesktopDirectoryPicker()) return null

  async function handlePick() {
    const picker = window.roundtableDesktop?.pickDirectory
    if (!picker || picking || disabled) return
    setPicking(true)
    try {
      const selected = await picker(currentPath)
      if (selected) onPick(selected)
    } finally {
      setPicking(false)
    }
  }

  return (
    <Button
      size="sm"
      variant="secondary"
      type="button"
      icon={<Icon name="folder" />}
      disabled={disabled || picking}
      onClick={() => void handlePick()}
    >
      {picking ? '选择中…' : label}
    </Button>
  )
}
