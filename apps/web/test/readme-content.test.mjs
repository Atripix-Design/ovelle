import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

// Bundle the TSX into this workspace so its external packages resolve normally.
test('README renders GitHub Markdown, relative links, and an attachment video safely', async () => {
  const directory = await mkdtemp(join(process.cwd(), '.readme-render-test-'))
  try {
    const file = join(directory, 'content.mjs')
    await build({ entryPoints: ['apps/web/src/ReadmeContent.tsx'], outfile: file, bundle: true, platform: 'node', format: 'esm', packages: 'external', jsx: 'automatic', logLevel: 'silent' })
    const attachment = 'https://github.com/user-attachments/assets/084694bb-5ced-4bd9-ba7b-44d93e2df2c9'
    const markdown = `# Heading\n\n**Important**\n\n[Scope](docs/feature-list.md)\n\n| Service | Purpose |\n| --- | --- |\n| D1 | Storage |\n\n${attachment}\n\n<script>alert(1)</script>`
    const program = `import React from 'react'; import { renderToStaticMarkup } from 'react-dom/server'; import { ReadmeContent } from ${JSON.stringify(pathToFileURL(file).href)}; process.stdout.write(renderToStaticMarkup(React.createElement(ReadmeContent, ${JSON.stringify({ markdown, environment: 'development' })})));`
    const { stdout: html } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', program])
    assert.match(html, /<h1>Heading<\/h1>/)
    assert.match(html, /<strong>Important<\/strong>/)
    assert.match(html, /github\.com\/Atripix-Design\/ovelle\/blob\/development\/docs\/feature-list\.md/)
    assert.match(html, /<table>/)
    assert.match(html, /<video controls=""/)
    assert.match(html, /src="\/media\/ovelle-walkthrough\.mp4"/)
    assert.doesNotMatch(html, /<script>/)
  } finally { await rm(directory, { recursive: true, force: true }) }
})
