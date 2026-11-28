import { createServer, createConnection } from 'node:net'
import { chmod, lstat, mkdir, unlink } from 'node:fs/promises'
import { dirname } from 'node:path'

/** A per-user local gate lets the verified development installer request a
 * cooperative restart. Refuse to interrupt editing or a native request. */
export async function startDevelopmentUpdateGate(options: {
  socketPath: string
  revision: string
  inspect: () => Promise<boolean>
  prepare: () => Promise<boolean>
  cancel: () => void
  quit: () => void
}) {
  if (!/^[a-f0-9]{40}$/.test(options.revision)) throw new Error('A verified development revision is required')
  await mkdir(dirname(options.socketPath), { recursive: true, mode: 0o700 })
  await chmod(dirname(options.socketPath), 0o700)
  try {
    const entry = await lstat(options.socketPath)
    if (!entry.isSocket()) throw new Error('Update gate path is not a socket')
    // Do not replace a live listener, including one owned by another app process.
    const live = await new Promise<boolean>(resolve => {
      const probe = createConnection(options.socketPath)
      probe.once('connect', () => { probe.destroy(); resolve(true) })
      probe.once('error', () => resolve(false))
    })
    if (live) throw new Error('Update gate already active')
    await unlink(options.socketPath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  let preparing = false
  const server = createServer(socket => {
    socket.on('error', () => { /* A disconnected client cannot terminate the app. */ })
    socket.setTimeout(2000, () => socket.destroy())
    let request = ''
    socket.on('data', chunk => {
      request += chunk.toString('utf8')
      if (request.length > 128) return socket.destroy()
      if (!request.includes('\n')) return
      if (request === 'status\n') { void options.inspect().then(safe => socket.end(JSON.stringify({ revision: options.revision, safe }) + '\n')).catch(() => socket.end(JSON.stringify({ revision: options.revision, safe: false }) + '\n')); return }
      if (request !== 'prepare\n' || preparing) { socket.end('{"ready":false}\n'); return }
      preparing = true
      void options.prepare().then(ready => {
        if (!ready) { preparing = false; if (!socket.destroyed) socket.end('{"ready":false}\n'); return }
        // The installer can disappear while the renderer is being checked.
        // Re-enable the window if the acknowledgement cannot be delivered.
        if (socket.destroyed) { preparing = false; options.cancel(); return }
        let committed = false
        socket.once('close', () => { if (!committed) { preparing = false; options.cancel() } })
        socket.end('{"ready":true}\n', () => { committed = true; options.quit() })
      }).catch(() => { preparing = false; options.cancel(); if (!socket.destroyed) socket.end('{"ready":false}\n') })
    })
  })
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(options.socketPath, () => { server.off('error', reject); resolve() }) })
  server.on('error', () => { /* Fail closed if the local gate becomes unavailable. */ })
  await chmod(options.socketPath, 0o600)
  return () => server.close()
}
