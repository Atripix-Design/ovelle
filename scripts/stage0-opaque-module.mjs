import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'

/** Test-only, reproducible adaptation. Unexpected upstream bytes fail closed. */
export async function opaqueWorkerModules() {
  const source = await readFile('node_modules/@serenity-kit/opaque/esm/index.js', 'utf8')
  const sha256 = value => createHash('sha256').update(value).digest('hex')
  assert.equal(sha256(source), '1e8d56383a77948e453085b6d4f52dcb9645f8bfff32395738b63d3a2e2fcb52', 'Unexpected OPAQUE package JavaScript')
  const matcher = /function wasmData\(imports\)\{return _loadWasmModule\(0, null, '([A-Za-z0-9+/=]+)'\)\}/g
  const matches = [...source.matchAll(matcher)]
  assert.equal(matches.length, 1, 'Expected one embedded module')
  const wasm = Buffer.from(matches[0][1], 'base64')
  assert.equal(sha256(wasm), '32255973125fe9ac1fdf54d7f152361b302299f4b6678a1cb1c9baa978f0d6db', 'Unexpected OPAQUE WebAssembly')
  const adapted = (`import wasmModule from './opaque_bg.wasm';\n` + source.replace(matcher, 'function wasmData(){return wasmModule}')).replace(/[ \t]+$/gm, '')
  return { wasm, adapted }
}
