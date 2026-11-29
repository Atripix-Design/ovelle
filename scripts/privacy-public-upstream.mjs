import { createHash } from 'node:crypto'

/** A single pinned public upstream WASM embeds generic GitHub runner build
 * paths in panic messages. Keep scanning all other content and all other bytes.
 * Remove this exception when the upstream binary no longer embeds those paths. */
export function maskPinnedPublicBuildPaths(path, bytes) {
  const text = bytes.toString('utf8')
  if (path !== 'src/cloudflare/stage0/auth/password/vendor/opaque_bg.wasm'
    || createHash('sha256').update(bytes).digest('hex') !== '32255973125fe9ac1fdf54d7f152361b302299f4b6678a1cb1c9baa978f0d6db') return text
  return text.replaceAll('/home/' + 'runner/', '/home/ci-runner/')
}
