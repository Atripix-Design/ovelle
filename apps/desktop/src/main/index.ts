import { app, BrowserWindow, shell } from 'electron'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isOpenOvelleUrl } from './app-link.js'
import { registerDownloadHandlers } from './downloads.js'
import { registerWorkflowHandlers } from './workflow-ipc.js'
import { startDevelopmentUpdateGate } from './development-update-gate.js'
import { developmentRestartSafetyScript } from './development-update-safety.js'
import { macFullScreenChanged } from '../contracts/window-chrome.js'

const currentDir = dirname(fileURLToPath(import.meta.url))
declare const __OVELLE_LIVE_URL__: string
declare const __OVELLE_STAGE0_ORIGIN__: string
declare const __OVELLE_RELEASE_SHA__: string
const liveURL = __OVELLE_LIVE_URL__
const workflowEnabled=!liveURL && !process.env.ELECTRON_RENDERER_URL
const developmentUpdatesEnabled = workflowEnabled && !!__OVELLE_STAGE0_ORIGIN__
const primaryInstance=!workflowEnabled || app.requestSingleInstanceLock()

function createWindow(): void {
  const window = new BrowserWindow({
    width: 1100,
    height: 760,
    minWidth: 640,
    minHeight: 480,
    show: !workflowEnabled,
    backgroundColor: '#ffffff',
    autoHideMenuBar: true,
    // Preserve native window controls while letting the app header occupy their title bar.
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' as const } : {}),
    ...(process.platform === 'win32' ? { titleBarStyle: 'hidden' as const, titleBarOverlay: { color: '#ffffff', symbolColor: '#20394b', height: 58 } } : {}),
    webPreferences: {
      // The remote development renderer does not receive native capabilities.
      preload: liveURL ? undefined : join(currentDir, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  // Wait for the bundled renderer’s first paint before revealing the app window.
  if (workflowEnabled) window.once('ready-to-show', () => window.show())

  if (process.platform === 'darwin' && !liveURL) {
    // A zoomed window still has traffic lights. Only native full screen frees their inset.
    const publishFullScreen = () => window.webContents.send(macFullScreenChanged, window.isFullScreen())
    window.on('enter-full-screen', publishFullScreen)
    window.on('leave-full-screen', publishFullScreen)
    window.webContents.on('did-finish-load', publishFullScreen)
  }

  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url === 'https://github.com/Atripix-Design/ovelle' || /^https:\/\/github\.com\/Atripix-Design\/ovelle\/releases\/download\/desktop-dev-[a-f0-9]{40}\/Ovelle-[\w.-]+-(?:mac-(?:arm64|x64)\.(?:dmg|zip)|win-x64\.exe)$/.test(url) || /^https:\/\/cdn\.dev\.ovelle\.org\/releases\/desktop\/Ovelle-[\w.-]+\.(?:dmg|zip|exe)(?:\?v=[\w.-]+)?$/.test(url)) {
      void shell.openExternal(url)
    }
    return { action: 'deny' }
  })

  if (liveURL) {
    void window.loadURL(liveURL)
  } else if (process.env.ELECTRON_RENDERER_URL) {
    void window.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void window.loadFile(join(currentDir, '../renderer/index.html')).catch(error => {
      if (window.isDestroyed()) return
      console.error('Could not load the Ovelle renderer', error)
      window.show()
    })
  }
}

function showWorkspace(): void {
  const window = BrowserWindow.getAllWindows().find(candidate => !candidate.getParentWindow())
  if (!window) { createWindow(); return }
  if (window.isMinimized()) window.restore()
  if (process.platform === 'darwin') app.focus({ steal: true })
  window.focus()
}

// macOS can deliver open-url before ready on a cold launch. The normal
// startup below will show the workspace in that case.
if (primaryInstance && workflowEnabled) app.on('open-url', (event, url) => {
  event.preventDefault()
  if (isOpenOvelleUrl(url) && app.isReady()) showWorkspace()
})

if (!primaryInstance) app.quit()
else void app.whenReady().then(() => {
  let hasPendingWorkflow = () => false
  if (!liveURL) {
    const rendererURL=process.env.ELECTRON_RENDERER_URL || new URL('../renderer/index.html', import.meta.url).href
    registerDownloadHandlers(rendererURL)
    // Native workflow authority belongs only to the bundled file renderer.
    if (workflowEnabled) hasPendingWorkflow = registerWorkflowHandlers(rendererURL,__OVELLE_STAGE0_ORIGIN__, app.isPackaged ? join(process.resourcesPath, 'migrations') : join(currentDir, '../../../../migrations'))
  }
  // Portable Windows builds must point the OS at the launcher, not the
  // temporary executable extracted by NSIS. macOS registers via Info.plist.
  if (workflowEnabled && app.isPackaged && process.platform === 'win32') {
    app.setAsDefaultProtocolClient('ovelle', process.env.PORTABLE_EXECUTABLE_FILE || process.execPath)
  }
  if (!BrowserWindow.getAllWindows().length) createWindow()
  if (process.platform === 'darwin' && app.isPackaged && developmentUpdatesEnabled && /^[a-f0-9]{40}$/.test(__OVELLE_RELEASE_SHA__)) {
    let disabledWindow: BrowserWindow | null = null
    const checkSafe = (window: BrowserWindow) => Promise.race([
      window.webContents.executeJavaScript(developmentRestartSafetyScript),
      new Promise<boolean>(resolve => setTimeout(() => resolve(false), 1000)),
    ])
    const enableWindow = () => { if (disabledWindow && !disabledWindow.isDestroyed()) disabledWindow.setEnabled(true); disabledWindow = null }
    void startDevelopmentUpdateGate({
      socketPath: join(app.getPath('userData'), 'development-updater', 'gate.sock'),
      revision: __OVELLE_RELEASE_SHA__,
      inspect: async () => {
        const windows = BrowserWindow.getAllWindows()
        if (hasPendingWorkflow() || windows.length > 1) return false
        if (windows.length === 0) return true
        // Only the idle workspace opts in; setup, dialogs and editing defer updates.
        return Boolean(await checkSafe(windows[0])) && !hasPendingWorkflow()
      },
      prepare: async () => {
        const windows = BrowserWindow.getAllWindows()
        if (hasPendingWorkflow() || windows.length > 1) return false
        if (windows.length === 0) return true
        const window = windows[0]
        // Check focus before disabling the window, which can blur an active editor.
        try { if (!await checkSafe(window) || hasPendingWorkflow()) return false } catch { return false }
        window.setEnabled(false)
        disabledWindow = window
        try {
          const safe = await checkSafe(window)
          if (!safe || hasPendingWorkflow()) { enableWindow(); return false }
          return true
        } catch { enableWindow(); return false }
      },
      cancel: enableWindow,
      quit: () => app.quit(),
    }).catch(() => { /* An unavailable gate leaves the running app untouched. */ })
  }
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
  app.on('second-instance', (_event, argv) => {
    const links = argv.filter(arg => /^ovelle:/i.test(arg))
    if (links.length && (links.length !== 1 || !isOpenOvelleUrl(links[0]))) return
    showWorkspace()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
