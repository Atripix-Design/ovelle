import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { readFileSync, existsSync, lstatSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// After the first verified installation, run the updater shipped inside the
// signed package. The independent trust anchor remains in the private state dir.
const dir = dirname(fileURLToPath(import.meta.url))
let state
try { state = JSON.parse(readFileSync(join(dir, 'installed.json'), 'utf8')) } catch { process.exit(1) }
const bundled = join(homedir(), 'Applications', 'Ovelle.app', 'Contents', 'Resources', 'dev-updater', 'updater.mjs')
// A replacement may have stopped between its two renames. The fixed bootstrap
// runner lives outside the app and can restore it even if the bundle is missing.
const recovery = existsSync(join(dir, 'install-journal.json'))
const fallback = state?.bootstrap === true || recovery
const runner = fallback ? join(dir, 'bootstrap-runner', 'updater.mjs') : bundled
if (!existsSync(runner)) { console.error('Verified updater program is unavailable.'); process.exit(1) }
{
  let hashes
  try { hashes = fallback ? JSON.parse(readFileSync(join(dir, 'bootstrap-runner.json'), 'utf8')) : state?.runnerDigests } catch { console.error('Bootstrap integrity metadata is unavailable.'); process.exit(1) }
  const names = ['manifest.mjs', 'update-policy.mjs', 'updater.mjs']
  if (!hashes || Object.keys(hashes).sort().join(',') !== names.join(',')) { console.error('Updater integrity metadata is unavailable.'); process.exit(1) }
  for (const name of names) {
    const file = join(dirname(runner), name)
    try {
      const info = lstatSync(file)
      if (!info.isFile() || info.isSymbolicLink() || info.size > 1_000_000 || createHash('sha256').update(readFileSync(file)).digest('hex') !== hashes[name]) throw Error('mismatch')
    } catch { console.error('Installed updater integrity check failed.'); process.exit(1) }
  }
}
// launchd may omit HOME; gh needs the user's normal configuration directory.
const result = spawnSync(process.execPath, [runner], { stdio: 'inherit', env: { ...process.env, HOME: homedir() } })
if (result.error) { console.error('Could not start development updater.'); process.exit(1) }
process.exit(result.status ?? 1)
