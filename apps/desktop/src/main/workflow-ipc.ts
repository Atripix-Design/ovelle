import { app, BrowserWindow, ipcMain, safeStorage } from 'electron'
import { access, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { demoAuthQuery, workflowChannels } from '../contracts/workflow.js'
import { openGuestRuntime } from '../local-workflow/runtime'
import { desktopHandoff } from './handoff.js'
import { createWorkflowService } from './workflow-service.js'
import { createSessionVault } from './session-vault.js'
import { openAccountApproval } from './auth-window.js'
import { registerDemoHandlers } from './demo-workspace.js'

/** Only the packaged renderer's current main frame may invoke native workflows. */

export function registerWorkflowHandlers(rendererURL: string, origin: string, migrations: string): () => boolean {
  let pending = 0
  const track = async <T>(operation: () => Promise<T>): Promise<T> => { pending++; try { return await operation() } finally { pending-- } }
  let remote: ReturnType<typeof createWorkflowService> | null = null
  function remoteService() {
    if (!origin) return null
    remote ??= createWorkflowService({ origin, handoff: desktopHandoff, openApproval: async () => { throw new Error('Ovelle Account window is unavailable') }, vault: createSessionVault(app.getPath('userData'), safeStorage, process.platform) })
    return remote
  }
  const marker = join(app.getPath('userData'), 'guest-mode')
  const guestDatabase = join(app.getPath('userData'), 'guest-workspace.sqlite')
  let local: Awaited<ReturnType<typeof openGuestRuntime>> | null = null
  let guest: ReturnType<typeof createWorkflowService> | null = null
  let transition: Promise<void> | null = null
  let renewal: Promise<void> | null = null
  let switching = false
  const guestRequests = new Set<Promise<unknown>>()
  async function closeGuest() {
    await Promise.allSettled(guestRequests)
    guest = null; local?.close(); local = null
  }
  async function startGuest() {
    if (guest) return
    if (transition) return transition
    transition = (async () => {
      const runtime = await openGuestRuntime(guestDatabase, migrations)
      try {
        const service = createWorkflowService({ origin: 'https://dev.ovelle.org', fetcher: runtime.fetch as typeof fetch,
          handoff: async () => runtime.session, openApproval: async () => { throw new Error('Local guest mode has no browser approval') } })
        await service.signIn()
        local = runtime; guest = service
      } catch (error) { runtime.close(); throw error }
    })()
    try { await transition } finally { transition = null }
  }
  async function currentGuest() {
    if (renewal) { await renewal; return guest }
    const observed = guest
    if (!observed) return null
    const active = (await observed.status()).signedIn
    if (switching) return null
    if (guest !== observed) return currentGuest()
    if (!active) {
      // Several renderer requests can discover expiry at once. Share one
      // renewal, drain requests using the old database, and never recreate a
      // guest workspace after an explicit switch has begun.
      if (!renewal) renewal = (async () => {
        await closeGuest()
        if (!switching) await startGuest()
      })()
      const pendingRenewal = renewal
      try { await pendingRenewal } finally { if (renewal === pendingRenewal) renewal = null }
    }
    return guest
  }
  const ready = (async () => {
    const enabled = await access(marker).then(() => true, error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
      throw error
    })
    if (enabled) {
      // A marker represents an existing workspace. Do not replace a missing
      // database with a new empty one during restoration.
      await access(guestDatabase)
      await startGuest()
    }
  })()
  const trusted = (event: Electron.IpcMainInvokeEvent) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window || !event.senderFrame || event.senderFrame !== event.sender.mainFrame || event.senderFrame.url.split(/[?#]/)[0] !== rendererURL.split(/[?#]/)[0] ||
      new URL(event.senderFrame.url).searchParams.has(demoAuthQuery)) throw new Error('Untrusted workflow request')
    return window
  }
  const demoActive = registerDemoHandlers(rendererURL, migrations, trusted)
  ipcMain.handle(workflowChannels.enterGuest, async event => {
    trusted(event); await ready; await track(() => startGuest())
    await writeFile(marker, 'local\n', { mode: 0o600 })
    return { signedIn: true, guest: true }
  })
  ipcMain.handle(workflowChannels.signIn, async (event, intent: unknown) => {
    const parent = trusted(event); await ready
    if (intent !== undefined && intent !== 'create') throw new Error('Invalid sign-in request')
    const account = remoteService()
    if (!account) throw new Error('Account sign-in is unavailable in this build')
    await track(() => account.signIn((url, attempt) => openAccountApproval(parent, url, attempt, intent === 'create' ? 'create' : 'sign-in')))
    switching = true
    try {
      if (renewal) await renewal
      await unlink(marker).catch(error => { if (error.code !== 'ENOENT') throw error })
      await closeGuest()
    } finally { switching = false }
    const status = await account.status()
    if (status.signedIn && !parent.isDestroyed()) {
      // The browser may be foregrounded while the loopback exchange finishes.
      if (parent.isMinimized()) parent.restore()
      if (process.platform === 'darwin') app.focus({ steal: true })
      parent.focus()
    }
    return { ...status, guest: false }
  })
  ipcMain.handle(workflowChannels.signOut, async event => {
    trusted(event); await ready
    if (guest || renewal || transition) {
      switching = true
      try {
        if (renewal) await renewal
        if (transition) await transition
        await unlink(marker).catch(error => { if (error.code !== 'ENOENT') throw error })
        await closeGuest()
      } finally { switching = false }
      return { revoked: true, localCleared: true }
    }
    const account = remoteService()
    return account ? track(() => account.signOut()) : { revoked: true, localCleared: true }
  })
  ipcMain.handle(workflowChannels.status, async event => {
    trusted(event); await ready
    const activeGuest = await currentGuest()
    const guestAvailable = await access(guestDatabase).then(() => true, error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
      throw error
    })
    if (activeGuest) return { ...await activeGuest.status(), guest: true, guestAvailable }
    const account = remoteService()
    return { ...(account ? await account.status() : { signedIn: false, persistent: false }), guest: false, guestAvailable }
  })
  ipcMain.handle(workflowChannels.request, async (event, input: unknown) => {
    trusted(event); await ready
    if (switching) throw new Error('Workspace change in progress')
    const service = await currentGuest() ?? remoteService()
    if (switching) throw new Error('Workspace change in progress')
    if (!service) throw new Error('Account sign-in is unavailable in this build')
    const request = track(() => service.request(input))
    if (service === guest) guestRequests.add(request)
    try { return await request } finally { guestRequests.delete(request) }
  })

  return () => demoActive() || pending > 0 || switching || !!transition || !!renewal || guestRequests.size > 0
}
