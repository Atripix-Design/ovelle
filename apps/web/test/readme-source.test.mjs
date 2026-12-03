import assert from 'node:assert/strict'
import { test } from 'node:test'
import { access, readFile } from 'node:fs/promises'
import { fetchReadme, readmeSource, readmeVideoSource, resolveReadmeLink } from '../src/readme-source.ts'

test('environment selects the matching GitHub branch', () => {
  assert.equal(readmeSource('production').github, 'https://github.com/Atripix-Design/ovelle/blob/main/README.md')
  assert.equal(readmeSource('development').raw, 'https://raw.githubusercontent.com/Atripix-Design/ovelle/development/README.md')
})

test('relative links point to GitHub and unsafe links are rejected', () => {
  assert.equal(resolveReadmeLink('docs/feature-list.md', 'development'), 'https://github.com/Atripix-Design/ovelle/blob/development/docs/feature-list.md')
  assert.equal(resolveReadmeLink('#demonstration', 'production'), 'https://github.com/Atripix-Design/ovelle/blob/main/README.md#demonstration')
  assert.equal(resolveReadmeLink('javascript:alert(1)', 'development'), undefined)
})

test('fetch returns current content and reports GitHub failures', async () => {
  const original = globalThis.fetch
  try {
    globalThis.fetch = async () => new Response('# Current README')
    assert.equal(await fetchReadme('development'), '# Current README')
    globalThis.fetch = async () => new Response('', { status: 503 })
    await assert.rejects(fetchReadme('development'), /503/)
  } finally { globalThis.fetch = original }
})

test('only GitHub attachment URLs are eligible for inline attachment playback', async () => {
  const { isGitHubVideoAttachment } = await import('../src/readme-source.ts')
  assert.equal(isGitHubVideoAttachment('https://github.com/user-attachments/assets/01234567-89ab-cdef-0123-456789abcdef'), true)
  assert.equal(isGitHubVideoAttachment('https://github.com.evil.example/user-attachments/assets/0123'), false)
  assert.equal(isGitHubVideoAttachment('javascript:alert(1)'), false)
})

// A changed recording must update its same-origin copy before deployment.
test('the repository README recording has a playable website asset', async () => {
  const markdown = await readFile('README.md', 'utf8')
  const attachments = markdown.match(/https:\/\/github\.com\/user-attachments\/assets\/[a-f0-9-]+/gi) ?? []
  for (const attachment of attachments) {
    const source = readmeVideoSource(attachment)
    assert.ok(source, `README recording is missing a website asset: ${attachment}`)
    await access(`apps/web/public${source}`)
  }
})
