import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createConnection } from 'node:net'
import { startDevelopmentUpdateGate } from './development-update-gate.ts'

function query(path, command) {
  return new Promise((resolve, reject) => {
    const socket = createConnection(path); let response = ''
    socket.on('connect', () => socket.write(command + '\n'))
    socket.on('data', data => { response += data })
    socket.on('end', () => resolve(JSON.parse(response)))
    socket.on('error', reject)
  })
}
test('the local gate refuses interruption until the app explicitly reports it is safe', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ovelle-gate-')), socketPath = join(dir, 'gate.sock')
  let safe = false, quits = 0
  const close = await startDevelopmentUpdateGate({ socketPath, revision: 'a'.repeat(40), inspect: async () => safe, prepare: async () => safe, cancel: () => {}, quit: () => quits++ })
  try {
    assert.deepEqual(await query(socketPath, 'status'), { revision: 'a'.repeat(40), safe: false })
    assert.deepEqual(await query(socketPath, 'prepare'), { ready: false })
    assert.equal(quits, 0)
    assert.deepEqual(await query(socketPath, 'unknown'), { ready: false })
    safe = true
    assert.deepEqual(await query(socketPath, 'prepare'), { ready: true })
    assert.equal(quits, 1)
  } finally { close(); await rm(dir, { recursive: true, force: true }) }
})

test('a disconnected installer cancels a pending restart instead of quitting', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ovelle-gate-')), socketPath = join(dir, 'gate.sock')
  let release, cancelled = 0, quits = 0
  const close = await startDevelopmentUpdateGate({ socketPath, revision: 'b'.repeat(40), inspect: async () => true,
    prepare: () => new Promise(resolve => { release = resolve }), cancel: () => cancelled++, quit: () => quits++ })
  try {
    const client = createConnection(socketPath)
    await new Promise(resolve => client.once('connect', resolve))
    client.write('prepare\n')
    for (let i = 0; !release && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 2))
    assert.ok(release)
    client.destroy()
    await new Promise(resolve => setTimeout(resolve, 20))
    release(true)
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(cancelled, 1); assert.equal(quits, 0)
  } finally { close(); await rm(dir, { recursive: true, force: true }) }
})
