import { BrowserWindow, screen, shell } from 'electron'
import { randomUUID } from 'node:crypto'

/** A compact modal centered in the parent display, including on smaller screens. */
export function createAuthWindow(parent: BrowserWindow, title: string, preload?: string) {
  const workArea = screen.getDisplayMatching(parent.getBounds()).workArea
  const bounds = parent.getBounds()
  const width = Math.min(456, workArea.width)
  const height = Math.min(690, workArea.height - 32)
  return new BrowserWindow({
    parent, modal: true, show: false, width, height, title, autoHideMenuBar: true,
    x: Math.max(workArea.x, Math.min(bounds.x + Math.round((bounds.width - width) / 2), workArea.x + workArea.width - width)),
    y: Math.max(workArea.y, Math.min(bounds.y + Math.round((bounds.height - height) / 2), workArea.y + workArea.height - height)),
    minimizable: false, maximizable: false, fullscreenable: false, backgroundColor: '#f5f8fa',
    webPreferences: { preload, partition: 'ovelle-auth-' + randomUUID(), contextIsolation: true, nodeIntegration: false, sandbox: true },
  })
}

export async function openAccountApproval(parent: BrowserWindow, url: string, attempt: {
  callbackUri: string; signal: AbortSignal
}, intent: 'create' | 'sign-in') {
  attempt.signal.throwIfAborted()
  const original = new URL(url)
  const embedded = new URL(original)
  embedded.searchParams.set('window', intent)
  const callback = new URL(attempt.callbackUri)
  const auth = createAuthWindow(parent, 'Ovelle Account')
  auth.webContents.session.setPermissionRequestHandler((_contents, _permission, decide) => decide(false))
  auth.webContents.setWindowOpenHandler(({ url: destination }) => {
    if (destination === original.origin + '/desktop/provider-browser') {
      // The external user agent must start its own provider flow and own its cookies.
      void shell.openExternal(original.href).catch(() => auth.close())
    } else if (destination === original.origin + '/desktop/cancel') {
      auth.close()
    }
    return { action: 'deny' }
  })
  const canNavigate = (destination: string) => {
    const next = new URL(destination)
    if (next.username || next.password) return false
    if (next.origin === callback.origin) return next.pathname === callback.pathname
    return next.origin === original.origin && (next.pathname === '/desktop/authorize' ||
      next.pathname === '/account' || next.pathname.startsWith('/account/'))
  }
  auth.webContents.on('will-navigate', event => { if (!canNavigate(event.url)) event.preventDefault() })
  auth.webContents.on('will-redirect', event => { if (event.isMainFrame && !canNavigate(event.url)) event.preventDefault() })
  auth.once('ready-to-show', () => { if (!auth.isDestroyed()) auth.show() })
  const close = () => { if (!auth.isDestroyed()) auth.destroy() }
  attempt.signal.addEventListener('abort', close, { once: true })
  try {
    // Keep this pending so closing the modal aborts the native handoff immediately.
    await new Promise<void>((_resolve, reject) => {
      auth.once('closed', () => reject(new Error('Ovelle Account was closed')))
      void auth.loadURL(embedded.href).catch(reject)
    })
  } finally {
    attempt.signal.removeEventListener('abort', close)
    close()
  }
}
