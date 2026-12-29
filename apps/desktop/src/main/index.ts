// 桌面壳：单实例；启动内嵌后端（随机端口，桌面模式）；系统托盘常驻与待拍板原生系统通知（v0.6 M3）；退出时优雅关后端。
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, nativeTheme, Notification, shell, Tray } from 'electron'
import { startServer, type RunningServer } from '@roundtable/server'
import { InboxNotificationMatcher } from '@roundtable/server/notifications'
import { SafeStorageSecretStore } from './safe-storage-store.js'

const APP_ID = 'com.fudaha.roundtable'
const here = fileURLToPath(new URL('.', import.meta.url))
const BG_LIGHT = '#EAE6DF'
const BG_DARK = '#121110'

if (process.platform === 'win32') {
  app.setAppUserModelId(APP_ID)
}

function resolveWebDist(): string | undefined {
  const candidates = app.isPackaged
    ? [join(process.resourcesPath, 'web')]
    : [resolve(here, '../../../../packages/web/dist'), resolve(process.cwd(), 'packages/web/dist')]
  return candidates.find((p) => existsSync(join(p, 'index.html')))
}

function resolveIconPath(): string | undefined {
  const names = process.platform === 'win32' ? ['icon.ico', 'icon.png'] : ['icon.png', 'icon.ico']
  const dirs = app.isPackaged
    ? [join(process.resourcesPath, 'icons'), process.resourcesPath]
    : [resolve(here, '../../build'), resolve(process.cwd(), 'apps/desktop/build')]
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = join(dir, name)
      if (existsSync(candidate)) return candidate
    }
  }
  return undefined
}

let running: RunningServer | undefined
let mainWindow: BrowserWindow | undefined
let tray: Tray | undefined
let offNotifications: (() => void) | undefined
let quitting = false
let trayHintShown = false

function showMainWindow(targetPath?: string): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  if (!mainWindow.isVisible()) mainWindow.show()
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.focus()
  if (targetPath && /^\/[A-Za-z0-9/_%-]*$/.test(targetPath)) {
    const safeLiteral = JSON.stringify(targetPath)
    void mainWindow.webContents
      .executeJavaScript(`window.history.pushState(null, '', ${safeLiteral}); window.dispatchEvent(new PopStateEvent('popstate'));`)
      .catch((err: unknown) => console.warn(`[roundtable] 托盘跳转路由失败：${(err as Error).message}`))
  }
}

function setupTray(iconPath: string | undefined, log: (line: string) => void): void {
  if (!iconPath) {
    log('未找到托盘图标资源，跳过创建系统托盘')
    return
  }
  try {
    const image = nativeImage.createFromPath(iconPath)
    if (image.isEmpty()) return
    tray = new Tray(image)
    tray.setToolTip('Roundtable 圆桌')
    const menu = Menu.buildFromTemplate([
      { label: '打开圆桌主窗口', click: () => showMainWindow() },
      { label: '后台工作流与群聊连接运行中', enabled: false },
      { type: 'separator' },
      {
        label: '退出圆桌',
        click: () => {
          quitting = true
          app.quit()
        },
      },
    ])
    tray.setContextMenu(menu)
    tray.on('click', () => showMainWindow())
    tray.on('double-click', () => showMainWindow())
  } catch (err) {
    log(`创建系统托盘失败：${(err as Error).message}`)
  }
}

function attachNativeNotifications(srv: RunningServer): () => void {
  const matcher = new InboxNotificationMatcher()
  return srv.broadcaster.subscribe((event) => {
    if (!Notification.isSupported()) return
    const desktopCfg = srv.settings.peek()?.desktop
    if (desktopCfg && !desktopCfg.notifications) return
    // 当窗口正在前台聚焦阅读时，界面内已有实时提示，无需额外打扰操作系统通知栏
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && mainWindow.isFocused()) {
      return
    }
    const item = matcher.match(event)
    if (!item) return
    const n = new Notification({
      title: item.title,
      body: item.body,
    })
    n.on('click', () => showMainWindow(item.path))
    n.show()
  })
}

async function boot(): Promise<void> {
  const dataDir = join(app.getPath('userData'), 'data')
  const log = (line: string) => console.log(`[roundtable] ${line}`)
  running = await startServer({
    mode: 'desktop',
    dataDir,
    port: 0,
    host: '127.0.0.1',
    webDist: resolveWebDist(),
    secretStore: new SafeStorageSecretStore(join(dataDir, 'settings.key'), log),
    secretStoreFactory: (file) => new SafeStorageSecretStore(file, log),
    log,
  })
  // 预热一次设置缓存，确保窗口 close 同步回调能读到 closeToTray
  await running.settings.load().catch((err: unknown) => log(`启动预热设置缓存失败：${(err as Error).message}`))

  const iconPath = resolveIconPath()
  setupTray(iconPath, log)
  offNotifications = attachNativeNotifications(running)

  const savedTheme = running.settings.peek()?.ui.theme ?? 'system'
  const initialDark = savedTheme === 'dark' ? true : savedTheme === 'light' ? false : nativeTheme.shouldUseDarkColors

  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    title: '圆桌',
    icon: iconPath,
    backgroundColor: initialDark ? BG_DARK : BG_LIGHT,
    autoHideMenuBar: true,
    ...(process.platform === 'win32'
      ? {
          frame: false,
        }
      : process.platform === 'darwin'
        ? {
            titleBarStyle: 'hiddenInset' as const,
            trafficLightPosition: { x: 14, y: 10 },
          }
        : {}),
    webPreferences: {
      preload: join(here, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  if (process.platform === 'win32' && iconPath) {
    try {
      const img = nativeImage.createFromPath(iconPath)
      if (!img.isEmpty()) mainWindow.setIcon(img)
    } catch {
      /* ignore */
    }
  }
  mainWindow.on('maximize', () => {
    mainWindow?.webContents.send('roundtable:window-maximized', true)
  })
  mainWindow.on('unmaximize', () => {
    mainWindow?.webContents.send('roundtable:window-maximized', false)
  })
  // 外部链接交给系统浏览器，窗口只留本机后端
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (!url.startsWith(running!.url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  mainWindow.on('close', (event) => {
    const closeToTray = running?.settings.peek()?.desktop.closeToTray ?? true
    if (!quitting && tray && closeToTray && mainWindow) {
      event.preventDefault()
      mainWindow.hide()
      if (!trayHintShown && Notification.isSupported() && (running?.settings.peek()?.desktop.notifications ?? true)) {
        trayHintShown = true
        new Notification({
          title: '圆桌仍在后台运行',
          body: '定时工作流与群聊连接保持在线。右键托盘图标可彻底退出。',
        }).show()
      }
    }
  })
  mainWindow.on('closed', () => {
    mainWindow = undefined
  })
  await mainWindow.loadURL(`${running.url}/api/auth/local?token=${running.localToken}`)
}

async function shutdown(): Promise<void> {
  offNotifications?.()
  offNotifications = undefined
  if (tray) {
    tray.destroy()
    tray = undefined
  }
  const r = running
  running = undefined
  if (r) await r.shutdown()
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    showMainWindow()
  })

  app.whenReady().then(async () => {
    ipcMain.on('roundtable:titlebar-theme', (_event, dark?: unknown) => {
      if (!mainWindow || mainWindow.isDestroyed()) return
      mainWindow.setBackgroundColor(dark ? BG_DARK : BG_LIGHT)
    })
    ipcMain.on('roundtable:window-minimize', () => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.minimize()
    })
    ipcMain.handle('roundtable:window-toggle-maximize', () => {
      if (!mainWindow || mainWindow.isDestroyed()) return false
      if (mainWindow.isMaximized()) mainWindow.unmaximize()
      else mainWindow.maximize()
      return mainWindow.isMaximized()
    })
    ipcMain.handle('roundtable:window-is-maximized', () => {
      if (!mainWindow || mainWindow.isDestroyed()) return false
      return mainWindow.isMaximized()
    })
    ipcMain.on('roundtable:window-close', () => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close()
    })
    ipcMain.handle('roundtable:pick-directory', async (_event, defaultPath?: unknown) => {
      const opts = {
        title: '选择本地文件夹',
        properties: ['openDirectory'] as Array<'openDirectory'>,
        ...(typeof defaultPath === 'string' && defaultPath.trim() ? { defaultPath: defaultPath.trim() } : {}),
      }
      const res =
        mainWindow && !mainWindow.isDestroyed() ? await dialog.showOpenDialog(mainWindow, opts) : await dialog.showOpenDialog(opts)
      if (res.canceled || !res.filePaths[0]) return null
      return res.filePaths[0]
    })
    try {
      await boot()
    } catch (e) {
      dialog.showErrorBox('Roundtable 启动失败', (e as Error).stack ?? String(e))
      quitting = true
      app.quit()
    }
  })

  app.on('window-all-closed', () => {
    if (!tray) app.quit()
  })

  app.on('before-quit', (event) => {
    if (quitting && !running) return
    quitting = true
    if (running) {
      event.preventDefault()
      void shutdown().finally(() => app.quit())
    }
  })
}
