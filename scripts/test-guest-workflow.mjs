import { build } from 'esbuild'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'

const processExecPath = process.execPath
const directory = await mkdtemp(join(tmpdir(), 'ovelle-guest-test-bundle-'))
try {
  const outfile = join(directory, 'runtime.test.mjs')
  await build({ entryPoints: ['apps/desktop/src/local-workflow/runtime.test.mjs'], bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent' })
  const exitCode = await new Promise((resolve, reject) => {
    const child = spawn(processExecPath, ['--experimental-sqlite', '--test', outfile], { stdio: 'inherit' })
    child.once('error', reject)
    child.once('exit', code => resolve(code ?? 1))
  })
  if (exitCode !== 0) process.exitCode = Number(exitCode)
} finally { await rm(directory, { recursive: true, force: true }) }
