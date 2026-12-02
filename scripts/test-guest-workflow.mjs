import { build } from 'esbuild'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'

const processExecPath = process.execPath
const directory = await mkdtemp(join(tmpdir(), 'ovelle-guest-test-bundle-'))
try {
  const tests = ['runtime.test.mjs', 'giving-runtime.test.mjs']
  await build({ entryPoints: tests.map(file => `apps/desktop/src/local-workflow/${file}`), bundle: true, platform: 'node', format: 'esm', outdir: directory, outExtension: { '.js': '.mjs' }, logLevel: 'silent' })
  const exitCode = await new Promise((resolve, reject) => {
    const child = spawn(processExecPath, ['--experimental-sqlite', '--test', ...tests.map(file => join(directory, file))], { stdio: 'inherit' })
    child.once('error', reject)
    child.once('exit', code => resolve(code ?? 1))
  })
  if (exitCode !== 0) process.exitCode = Number(exitCode)
} finally { await rm(directory, { recursive: true, force: true }) }
