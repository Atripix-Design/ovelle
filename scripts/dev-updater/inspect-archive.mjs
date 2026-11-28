import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { open, stat } from 'node:fs/promises'

/** Inspect only the bundled main-process source. Bound all archive reads. */
export async function inspectDevelopmentArchive(path) {
  const file = await open(path, 'r')
  let source
  try {
    const size = (await stat(path)).size
    const prefix = Buffer.alloc(8)
    if ((await file.read(prefix, 0, 8, 0)).bytesRead !== 8 || prefix.readUInt32LE(0) !== 4) throw Error('Invalid app archive header')
    const headerSize = prefix.readUInt32LE(4)
    if (headerSize < 8 || headerSize > 20_000_000 || headerSize + 8 > size) throw Error('Invalid app archive header size')
    const header = Buffer.alloc(headerSize)
    if ((await file.read(header, 0, headerSize, 8)).bytesRead !== headerSize) throw Error('Incomplete app archive header')
    const jsonSize = header.readUInt32LE(4)
    if (jsonSize > headerSize - 8) throw Error('Invalid app archive index')
    const entry = JSON.parse(header.subarray(8, 8 + jsonSize).toString('utf8'))?.files?.out?.files?.main?.files?.['index.js']
    const offset = Number(entry?.offset), length = entry?.size
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 1 || length > 10_000_000 || 8 + headerSize + offset + length > size || entry.unpacked) throw Error('Invalid app main entry')
    const body = Buffer.alloc(length)
    if ((await file.read(body, 0, length, 8 + headerSize + offset)).bytesRead !== length) throw Error('Incomplete app main entry')
    source = body.toString('utf8')
  } finally { await file.close() }
  // The existing app must explicitly register its native workflow against the
  // development origin, not merely contain that URL as a help or download link.
  if (!/registerWorkflowHandlers\(\s*rendererURL\s*,\s*["']https:\/\/dev\.ovelle\.org["']\s*\)/.test(source)) throw Error('Installed app does not prove development workflow configuration')
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}
