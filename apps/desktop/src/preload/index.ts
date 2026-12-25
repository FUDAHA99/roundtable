// 前端主通信走 HTTP / WebSocket；此处暴露桌面壳标识、无框窗口控制、主题背景同步与安全的只读原生文件夹选择弹窗 IPC。
import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('roundtableDesktop', {
  shell: 'electron',
  platform: process.platform,
  version: process.env.npm_package_version ?? '',
  pickDirectory: (defaultPath?: string): Promise<string | null> =>
    ipcRenderer.invoke('roundtable:pick-directory', defaultPath),
  syncTitleBarTheme: (dark: boolean): void => {
    ipcRenderer.send('roundtable:titlebar-theme', Boolean(dark))
  },
  minimizeWindow: (): void => {
    ipcRenderer.send('roundtable:window-minimize')
  },
  toggleMaximizeWindow: (): Promise<boolean> =>
    ipcRenderer.invoke('roundtable:window-toggle-maximize'),
  isWindowMaximized: (): Promise<boolean> =>
    ipcRenderer.invoke('roundtable:window-is-maximized'),
  closeWindow: (): void => {
    ipcRenderer.send('roundtable:window-close')
  },
  onMaximizedChange: (listener: (maximized: boolean) => void): (() => void) => {
    const handler = (_event: unknown, value: unknown) => listener(Boolean(value))
    ipcRenderer.on('roundtable:window-maximized', handler)
    return () => {
      ipcRenderer.removeListener('roundtable:window-maximized', handler)
    }
  },
})
