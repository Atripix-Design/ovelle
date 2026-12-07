import { createHash } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'

// Hash relative names and file contents, not absolute checkout paths or mtimes.
export async function fingerprintBuild(root) {
  const entries = await readdir(root, { recursive: true, withFileTypes: true })
  const files = entries.filter(entry => entry.isFile()).map(entry => {
    const absolute = join(entry.parentPath, entry.name)
    return { absolute, name: relative(root, absolute).split(sep).join('/') }
  }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
  const hash = createHash('sha256')
  const bytes = { main: 0, renderer: 0 }
  for (const file of files) {
    const content = await readFile(file.absolute)
    hash.update(file.name).update('\0').update(createHash('sha256').update(content).digest())
    for (const part of Object.keys(bytes)) if (file.name.startsWith(`${part}/`)) bytes[part] += content.length
  }
  return { sha256: hash.digest('hex'), fileCount: files.length, mainBytes: bytes.main, rendererBytes: bytes.renderer }
}
