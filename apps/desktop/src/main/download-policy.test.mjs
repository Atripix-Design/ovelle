import { test } from 'node:test'
import assert from 'node:assert/strict'
import { downloadOrigin, isAllowedDownloadLink } from './download-policy.ts'

const sha = 'a'.repeat(40)
const link = channel => `https://github.com/Atripix-Design/ovelle/releases/download/desktop-${channel}-${sha}/Ovelle-0.1.0-mac-arm64.dmg`
test('production and development desktop packages use their own services and downloads', () => {
  assert.equal(downloadOrigin('production'), 'https://ovelle.org')
  assert.equal(downloadOrigin('development'), 'https://dev.ovelle.org')
  assert.equal(isAllowedDownloadLink(link('prod'), 'production'), true)
  assert.equal(isAllowedDownloadLink(link('dev'), 'development'), true)
  assert.equal(isAllowedDownloadLink(link('dev'), 'production'), false)
  assert.equal(isAllowedDownloadLink(link('prod'), 'development'), false)
  assert.equal(isAllowedDownloadLink('https://cdn.ovelle.org/releases/desktop/Ovelle-0.1.0-win-x64.exe?v=abc', 'production'), true)
  assert.equal(isAllowedDownloadLink('https://cdn.dev.ovelle.org/releases/desktop/Ovelle-0.1.0-win-x64.exe', 'production'), false)
  assert.equal(isAllowedDownloadLink('https://cdn.ovelle.org.evil.example/releases/desktop/Ovelle-0.1.0-win-x64.exe', 'production'), false)
  assert.throws(() => downloadOrigin('other'), /Invalid download environment/)
})
