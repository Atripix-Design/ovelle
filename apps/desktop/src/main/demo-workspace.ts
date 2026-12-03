import { BrowserWindow, ipcMain } from 'electron'
import { fileURLToPath } from 'node:url'
import { demoAuthQuery, demoChannels, demoUsername } from '../contracts/workflow.js'
import { openGuestRuntime } from '../local-workflow/runtime'
import { createAuthWindow } from './auth-window.js'
import { seedDemoWorkspace } from './demo-data.js'
import { createWorkflowService } from './workflow-service.js'

type Demo = {
  parent: BrowserWindow
  auth: BrowserWindow | null
  approve: (() => void) | null
  close: (() => void) | null
  request: ((input: unknown) => Promise<unknown>) | null
  requests: Set<Promise<unknown>>
  detach: () => void
}

export function registerDemoHandlers(rendererURL: string, migrations: string, trusted: (event: Electron.IpcMainInvokeEvent) => BrowserWindow) {
  let active: Demo | null = null
  async function dispose(demo: Demo) {
    if (active === demo) active = null
    demo.detach()
    if (demo.auth && !demo.auth.isDestroyed()) demo.auth.destroy()
    await Promise.allSettled(demo.requests)
    demo.close?.()
    demo.close = null
  }
  function authSession(event: Electron.IpcMainInvokeEvent) {
    const demo = active
    if (!demo?.auth || event.sender !== demo.auth.webContents || !event.senderFrame || event.senderFrame !== event.sender.mainFrame ||
      event.senderFrame.url.split(/[?#]/)[0] !== rendererURL || new URL(event.senderFrame.url).searchParams.get(demoAuthQuery) !== '1') throw new Error('Sample workspace authentication unavailable')
    return demo
  }
  ipcMain.handle(demoChannels.authorize, (event, username: unknown) => {
    const demo = authSession(event)
    if (username !== demoUsername || !demo.approve) return false
    demo.approve()
    return true
  })
  ipcMain.handle(demoChannels.cancel, event => { authSession(event).auth?.close() })
  ipcMain.handle(demoChannels.start, async (event, details: unknown, playback: unknown) => {
    const parent = trusted(event)
    if (active || typeof playback !== 'boolean' || !details || typeof details !== 'object' || Array.isArray(details)) {
      throw new Error('Could not start the sample workspace')
    }
    const parentClosed = () => { void dispose(demo) }
    const parentNavigated = (event: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>) => {
      if (event.isMainFrame && !event.isSameDocument) parentClosed()
    }
    const demo: Demo = {
      parent, auth: null, approve: null, close: null, request: null, requests: new Set(),
      detach: () => {
        parent.removeListener('closed', parentClosed)
        if (!parent.isDestroyed()) parent.webContents.removeListener('did-start-navigation', parentNavigated)
      },
    }
    active = demo
    parent.once('closed', parentClosed)
    parent.webContents.on('did-start-navigation', parentNavigated)
    try {
      const preload = new URL('../preload/index.cjs', import.meta.url)
      const auth = createAuthWindow(parent, 'Sample workspace sign-in', fileURLToPath(preload))
      demo.auth = auth
      const url = new URL(rendererURL)
      url.searchParams.set(demoAuthQuery, '1')
      if (playback) url.searchParams.set('play', '1')
      auth.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      auth.webContents.on('will-navigate', event => event.preventDefault())
      auth.once('ready-to-show', () => auth.show())
      const approved = await new Promise<boolean>((resolve, reject) => {
        demo.approve = () => { demo.approve = null; resolve(true) }
        auth.once('closed', () => { demo.auth = null; resolve(false) })
        void auth.loadURL(url.href).catch(reject)
      })
      if (!approved || active !== demo) { await dispose(demo); return false }
      // Keep the modal visible until its local workspace is ready to display.
      const runtime = await openGuestRuntime(':memory:', migrations)
      demo.close = runtime.close
      if (active !== demo) { await dispose(demo); return false }
      const service = createWorkflowService({ origin: 'https://dev.ovelle.org', fetcher: runtime.fetch as typeof fetch,
        handoff: async () => runtime.session, openApproval: async () => { throw new Error('The sample workspace is local') } })
      const seed = (async () => {
        await service.signIn()
        return seedDemoWorkspace(service.request, details as Record<string, unknown>)
      })()
      demo.requests.add(seed)
      try {
        const scope = await seed
        if (active !== demo) return false
        demo.request = service.request
        auth.close()
        return scope
      } finally { demo.requests.delete(seed) }
    } catch (error) {
      await dispose(demo)
      console.error('Sample workspace setup failed', error instanceof Error ? error.message : 'Unknown error')
      throw new Error('Could not prepare the sample workspace')
    }
  })
  ipcMain.handle(demoChannels.stop, async event => {
    const parent = trusted(event)
    if (active?.parent === parent) await dispose(active)
  })
  ipcMain.handle(demoChannels.request, async (event, input: unknown) => {
    const parent = trusted(event)
    const demo = active
    if (!demo?.request || demo.parent !== parent) throw new Error('Sample workspace is closed')
    const request = demo.request(input)
    demo.requests.add(request)
    try { return await request } finally { demo.requests.delete(request) }
  })
  return () => active !== null
}
