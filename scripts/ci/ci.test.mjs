import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../..')
const node = process.execPath

function copyPublicDeployFixture(directory) {
  for (const file of ['deliver.mjs', 'deploy-worker.mjs', 'hosted-worker-target.mjs', 'production-auth-secrets.mjs', 'verify-delivery-source.mjs']) {
    copyFileSync(join(root, 'scripts/ci', file), join(directory, 'scripts/ci', file))
  }
  const config = JSON.parse(readFileSync(join(root, 'wrangler.jsonc'), 'utf8'))
  config.env.production.main = 'src/cloudflare/worker.ts'
  writeFileSync(join(directory, 'wrangler.jsonc'), JSON.stringify(config))
}

test('branch pushes coalesce without canceling a running workflow', async () => {
  const { load } = await import('js-yaml')
  const workflow = load(readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8'))
  assert.equal(workflow.concurrency.group, "ci-${{ github.event_name }}-${{ github.event_name == 'push' && github.ref || github.event.pull_request.head.sha || github.run_id }}")
  assert.equal(workflow.concurrency['cancel-in-progress'], false)
  // GitHub's default single pending slot replaces older waiting runs.
  assert.equal(workflow.concurrency.queue, undefined)
  assert.equal(workflow.jobs.deploy.concurrency['cancel-in-progress'], false)
})

test('website delivery never requires database write access', () => {
  const dir = mkdtempSync(join(root, '.ci-email-db-test-'))
  try {
    for (const path of ['scripts/ci', 'node_modules/.bin']) mkdirSync(join(dir, path), { recursive: true })
    copyPublicDeployFixture(dir)
    const wrangler = join(dir, 'node_modules/.bin/wrangler')
    writeFileSync(wrangler, '#!/bin/sh\nprintf "%s\n" "$*"\n'); chmodSync(wrangler, 0o755)
    const accountId = 'a'.repeat(32)
    for (const environment of ['development', 'production']) {
      const result = spawnSync(node, [join(dir, 'scripts/ci/deploy-worker.mjs'), environment], {
        env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: accountId }, encoding: 'utf8',
      })
      assert.equal(result.status, 0, result.stderr)
      assert.equal(result.stdout.trim(), `deploy --env ${environment} --var R2_ACCOUNT_ID:${accountId}`)
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('packaging stays secret-free while delivery and cleanup require a separate runner group', async () => {
  const { load } = await import('js-yaml')
  const { jobs } = load(readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8'))
  assert.equal(jobs.build['runs-on'].group, 'atripix-private-builders')
  const prepare = jobs.build.steps.find(step => step.id === 'prepare_desktop_packaging')
  assert.equal(prepare.if, "github.event_name == 'push' && (github.ref == 'refs/heads/development' || github.ref == 'refs/heads/main')")
  for (const name of ['Package desktop applications', 'Verify local packages', 'Transfer packages to isolated delivery']) {
    assert.equal(jobs.build.steps.find(step => step.name === name).if, "steps.prepare_desktop_packaging.outcome == 'success'")
  }
  const packaging = jobs.build.steps.find(step => step.name === 'Package desktop applications')
  assert.match(packaging.run.trimEnd(), /\nnpm run package:all -w @ovelle\/desktop$/)
  assert.equal(packaging.env.ELECTRON_BUILDER_COMPRESSION_LEVEL, '1')
  assert.equal(packaging.env.OVELLE_STAGE0_ORIGIN, undefined)
  assert.match(packaging.run, /node scripts\/ci\/hosted-worker-target\.mjs "\$OVELLE_DOWNLOAD_ENV"/)
  assert.equal(packaging.env.OVELLE_DOWNLOAD_ENV, "${{ github.ref == 'refs/heads/main' && 'production' || 'development' }}")
  assert.ok(!JSON.stringify(jobs.build).includes('secrets.'))
  const transfer = jobs.build.steps.find(step => step.id === 'packages')
  assert.match(transfer.uses, /^actions\/upload-artifact@[a-f0-9]{40}$/)
  assert.equal(transfer.with['retention-days'], 1)
  assert.equal(transfer.with['compression-level'], 0)
  assert.equal(transfer.with['if-no-files-found'], 'error')
  assert.equal(transfer.with.path.trim().split('\n').length, 3)
  assert.equal(jobs.deploy['runs-on'].group, 'atripix-ovelle-publishers')
  assert.ok(!jobs.deploy.steps.some(step => step.run?.includes('package:all')))
  for (const job of [jobs.deploy, jobs['cleanup-packages']]) assert.ok(job.steps.some(step => step.uses === './.github/actions/setup-github-cli'))
  assert.equal(jobs.deploy.permissions.contents, 'write')
  const releaseSteps = jobs.deploy.steps.map(step => step.run ?? '')
  const schemaCheck = jobs.deploy.steps.find(step => step.name === 'Verify target event schema')
  assert.equal(schemaCheck.if, undefined)
  assert.equal(schemaCheck.env.APP_ENV, '${{ steps.source.outputs.environment }}')
  assert.ok(releaseSteps.findIndex(step => step.includes('require-event-schema')) < releaseSteps.findIndex(step => step.includes('publish-github-release')))
  const givingCheck = jobs.deploy.steps.find(step => step.name === 'Verify target Giving schema')
  assert.equal(givingCheck.if, undefined)
  assert.equal(givingCheck.env.APP_ENV, '${{ steps.source.outputs.environment }}')
  assert.ok(releaseSteps.findIndex(step => step.includes('require-giving-schema')) < releaseSteps.findIndex(step => step.includes('publish-github-release')))
  assert.ok(releaseSteps.findIndex(step => step.includes('publish-github-release')) > releaseSteps.findIndex(step => step.includes('verify-desktop-releases.mjs local')))
  assert.ok(releaseSteps.findIndex(step => step.includes('verify-github-downloads')) > releaseSteps.findIndex(step => step.includes('deliver.mjs')))
  const download = jobs.deploy.steps.find(step => step.uses?.startsWith('actions/download-artifact@'))
  assert.equal(download.with.name, undefined)
  assert.equal(download.with['artifact-ids'], '${{ needs.build.outputs.package_artifact_id }}')
  assert.equal(download.with['merge-multiple'], true)
  assert.ok(jobs.typecheck.steps.some(step => step.run === 'npm run test:stage0 -- --maxWorkers=1'))
  assert.equal(download.with.path, 'release/desktop')
  assert.equal(jobs['cleanup-packages']['runs-on'].group, 'atripix-ovelle-publishers')
  assert.equal(jobs['cleanup-packages'].if, "${{ always() && needs.deploy.result == 'success' && needs.build.outputs.package_artifact_id != '' }}")
  assert.equal(jobs['cleanup-packages'].permissions.actions, 'write')
  assert.ok(jobs['cleanup-packages'].needs.includes('deploy'))
  assert.ok(jobs['cleanup-packages'].steps.find(step => step.name === 'Delete temporary package transfer').run.includes('--method DELETE'))
})

test('production promotions retain real exact-SHA checks from trusted branch pushes', async () => {
  const { load } = await import('js-yaml')
  const workflow = load(readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8'))
  assert.deepEqual(workflow.on.pull_request.branches, ['development'])
  assert.deepEqual(workflow.on.push.branches, ['development', 'main', 'codex/*-production'])
  const predecessors = { lint: undefined, typecheck: 'lint', build: 'typecheck', 'saml-browser': 'build' }
  for (const [name, predecessor] of Object.entries(predecessors)) {
    const job = workflow.jobs[name]
    assert.equal(job.name, name === 'saml-browser' ? 'Identity browser acceptance' : name)
    assert.equal(job.needs, predecessor)
    assert.equal(job.if, predecessor ? '${{ !cancelled() }}' : undefined)
    assert.equal(job['runs-on'].group, 'atripix-private-builders')
    assert.match(job.steps.find(step => step.uses?.startsWith('actions/checkout@')).with.ref, /github\.sha/)
  }
  assert.deepEqual(new Set(workflow.jobs.deploy.needs), new Set([...Object.keys(predecessors), 'sign-mac']))
  assert.equal(workflow.jobs.deploy.if.replace(/\s+/g, ' '), [
    "${{ !cancelled() && github.actor != 'dependabot[bot]' && github.event_name == 'push'",
    "&& (github.ref == 'refs/heads/development' || github.ref == 'refs/heads/main')",
    "&& needs.build.result == 'success' && needs.typecheck.result == 'success'",
    "&& needs.lint.result == 'success' && needs.saml-browser.result == 'success'",
    "&& ((github.ref == 'refs/heads/main' && vars.OVELLE_MAC_SIGNING_ENABLED == 'true' && needs.sign-mac.result == 'success')",
    "|| ((github.ref != 'refs/heads/main' || vars.OVELLE_MAC_SIGNING_ENABLED != 'true') && needs.sign-mac.result == 'skipped')) }}",
  ].join(' '))
})

test('Mac signing is authorized only on the isolated hosted production artifact path', async () => {
  const { load } = await import('js-yaml')
  const { jobs } = load(readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8'))
  const job = jobs['sign-mac']
  assert.equal(job.if.replace(/\s+/g, ' '),
    "${{ github.actor != 'dependabot[bot]' && github.event_name == 'push' && github.ref == 'refs/heads/main' && vars.OVELLE_MAC_SIGNING_ENABLED == 'true' }}")
  assert.equal(job.environment, 'production-mac-signing')
  assert.deepEqual(job.permissions, { contents: 'read' })
  assert.deepEqual(job['runs-on'], { group: 'atripix-ovelle-publishers', labels: ['self-hosted', 'macOS', 'ovelle-mac-signing', 'atripix-ephemeral'] })
  assert.deepEqual(job.needs, ['build', 'typecheck', 'lint', 'saml-browser'])
  assert.equal(job.steps.find(step => step.uses?.startsWith('actions/checkout@')).with['persist-credentials'], false)
  const secretSteps = job.steps.filter(step => JSON.stringify(step).includes('secrets.'))
  assert.equal(secretSteps.length, 1)
  assert.match(secretSteps[0].run, /sign-mac-release\.mjs/)
  const unsigned = job.steps.find(step => step.uses?.startsWith('actions/download-artifact@'))
  assert.equal(unsigned.with['artifact-ids'], '${{ needs.build.outputs.package_artifact_id }}')
  assert.ok(job.steps.findIndex(step => step.run === 'node scripts/ci/verify-delivery-source.mjs') < job.steps.indexOf(secretSteps[0]))
  const signed = job.steps.find(step => step.id === 'signed')
  assert.equal(signed.with['if-no-files-found'], 'error')
  assert.match(signed.with.path, /verified-mac-distribution\.json/)
  assert.ok(job.steps.indexOf(signed) > job.steps.indexOf(secretSteps[0]))
  const fetchSigned = jobs.deploy.steps.find(step => step.name === 'Receive verified Mac packages from the signing job')
  assert.equal(fetchSigned.with['artifact-ids'], '${{ needs.sign-mac.outputs.package_artifact_id }}')
  assert.equal(fetchSigned.if, "needs.sign-mac.result == 'success'")
  const stageSigned = jobs.deploy.steps.find(step => step.name === 'Replace unsigned Mac archives before publication')
  const publish = jobs.deploy.steps.find(step => step.name === 'Publish verified GitHub Release')
  assert.equal(stageSigned.if, "needs.sign-mac.result == 'success'")
  assert.ok(jobs.deploy.steps.indexOf(stageSigned) < jobs.deploy.steps.indexOf(publish))
  assert.match(publish.env.OVELLE_MAC_SIGNED_RECEIPT, /needs\.sign-mac\.result == 'success'/)
  assert.match(publish.env.OVELLE_MAC_SIGNED_RECEIPT, /verified-mac-distribution\.json/)
})

test('identity deployment gate requires protocol matrices and the existing passkey ceremony', async () => {
  const { load } = await import('js-yaml')
  const { jobs } = load(readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8'))
  const browser = jobs['saml-browser']
  assert.equal(browser.name, 'Identity browser acceptance')
  assert.equal(browser['runs-on'].group, 'atripix-private-builders')
  assert.ok(browser['runs-on'].labels.includes('atripix-browser'))
  assert.ok(browser.steps.some(step => step.with?.['node-version'] === '22.12.0'))
  assert.deepEqual(browser.permissions, { contents: 'read' })
  assert.ok(jobs.deploy.needs.includes('saml-browser'))
  assert.ok(!browser['continue-on-error'])
  assert.ok(!JSON.stringify(browser).includes('secrets.'))
  assert.ok(browser.steps.some(step => step.run === 'npx playwright install chromium firefox webkit'))
  assert.ok(browser.steps.some(step => step.run === 'npm run build -w @ovelle/ui'))
  assert.ok(browser.steps.some(step => step.run === 'npm run check:desktop-approval'))
  assert.ok(browser.steps.some(step => step.run === 'npm run check:desktop-approval-page'))
  assert.ok(browser.steps.some(step => step.run === 'npm run check:account-sign-in'))
  assert.ok(browser.steps.some(step => step.run === 'npm run check:account-enrollment'))
  assert.ok(browser.steps.some(step => step.run === 'node --test scripts/stage0-browser-proxy.test.mjs'))
  assert.ok(browser.steps.some(step => step.run === 'npm run test:stage0-saml-browser'))
  assert.ok(browser.steps.some(step => step.run === 'npm run test:stage0-oidc-browser'))
  assert.ok(browser.steps.some(step => step.run === 'npm run test:stage0-passkey-browser'))
  assert.ok(browser.steps.some(step => step.run === 'npm run test:stage0-opaque-fixture'))
  assert.ok(browser.steps.some(step => step.run === 'npm run test:stage0-opaque-boundary'))
  assert.ok(browser.steps.some(step => step.name === 'Verify the bundled production password candidate' && step.run.includes('verify-stage0-password-worker.mjs') && step.run.includes('production')))
})

test('delivery accepts only the exact current SHA of an application-branch push', () => {
  const dir = mkdtempSync(join(root, '.ci-source-test-'))
  try {
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
    const gh = join(dir, 'gh')
    writeFileSync(gh, '#!/bin/sh\nprintf "%s\\n" "$TEST_BRANCH_SHA"\n'); chmodSync(gh, 0o755)
    const env = { ...process.env, PATH: `${dir}:${process.env.PATH}`, GITHUB_REPOSITORY: 'example/app',
      GITHUB_OUTPUT: join(dir, 'output'), TEST_BRANCH_SHA: sha, DELIVERY_SOURCE_EVENT: 'push',
      DELIVERY_SOURCE_REF: 'refs/heads/development', DELIVERY_SOURCE_SHA: sha }
    const run = changes => spawnSync(node, ['scripts/ci/verify-delivery-source.mjs'], { cwd: root, env: { ...env, ...changes }, encoding: 'utf8' })
    const successful = run({})
    assert.equal(successful.status, 0, successful.stderr)
    assert.equal(readFileSync(env.GITHUB_OUTPUT, 'utf8'), 'environment=development\n')
    assert.equal(run({ DELIVERY_SOURCE_REF: 'refs/heads/main' }).status, 0)
    for (const changes of [
      { DELIVERY_SOURCE_EVENT: 'pull_request' }, { DELIVERY_SOURCE_REF: 'refs/heads/feature' },
      { DELIVERY_SOURCE_SHA: 'invalid' }, { TEST_BRANCH_SHA: 'b'.repeat(40) },
      { TEST_BRANCH_SHA: 'a'.repeat(40), DELIVERY_SOURCE_SHA: 'a'.repeat(40) },
    ]) assert.notEqual(run(changes).status, 0)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('publishing uploads all packages before deployment and injects account configuration', () => {
  const dir = mkdtempSync(join(root, '.ci-publish-test-'))
  try {
    for (const path of ['scripts/ci', 'apps/desktop', 'node_modules/.bin']) mkdirSync(join(dir, path), { recursive: true })
    copyPublicDeployFixture(dir)
    writeFileSync(join(dir, 'apps/desktop/package.json'), JSON.stringify({ version: '1.2.3' }))
    const wrangler = join(dir, 'node_modules/.bin/wrangler')
    writeFileSync(wrangler, '#!/bin/sh\nprintf "%s\\n" "$*" >> "$TEST_COMMAND_LOG"\nif [ "$TEST_FAIL_UPLOAD" = 1 ] && [ "$1" = r2 ]; then exit 1; fi\n'); chmodSync(wrangler, 0o755)
    const log = join(dir, 'commands')
    const run = changes => spawnSync(node, [join(dir, 'scripts/ci/deliver.mjs'), 'development'], { env: {
      ...process.env, CLOUDFLARE_ACCOUNT_ID: 'a'.repeat(32), CLOUDFLARE_API_TOKEN: 'test-only', TEST_COMMAND_LOG: log, ...changes }, encoding: 'utf8' })
    const successful = run({})
    assert.equal(successful.status, 0, successful.stderr)
    const commands = readFileSync(log, 'utf8').trim().split('\n')
    assert.equal(commands.length, 4)
    assert.ok(commands.slice(0, 3).every(command => command.startsWith('r2 object put ovelle-storage-development/releases/desktop/Ovelle-1.2.3-') && command.includes('--cache-control no-store')))
    assert.equal(commands[3], `deploy --env development --var R2_ACCOUNT_ID:${'a'.repeat(32)}`)
    writeFileSync(log, '')
    assert.notEqual(run({ TEST_FAIL_UPLOAD: '1' }).status, 0)
    assert.ok(!readFileSync(log, 'utf8').includes('deploy --env'))
    writeFileSync(log, '')
    assert.notEqual(run({ CLOUDFLARE_ACCOUNT_ID: '' }).status, 0)
    assert.equal(readFileSync(log, 'utf8'), '')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('a transient R2 upload failure uses the existing token and still requires the exact source', () => {
  const dir = mkdtempSync(join(root, '.ci-r2-fallback-test-'))
  try {
    for (const path of ['scripts/ci', 'apps/desktop', 'node_modules/.bin']) mkdirSync(join(dir, path), { recursive: true })
    copyPublicDeployFixture(dir)
    writeFileSync(join(dir, 'apps/desktop/package.json'), JSON.stringify({ version: '1.2.3' }))
    const wrangler = join(dir, 'node_modules/.bin/wrangler')
    writeFileSync(wrangler, `#!/bin/sh
test -z "$GH_TOKEN" && test -z "$OVELLE_PRODUCTION_AUTH_SECRETS" || exit 3
printf '%s\\n' "$*" >> "$TEST_COMMAND_LOG"
case "$*" in
  r2*arm64.dmg*) printf 'Failed to fetch /accounts/%s/r2/buckets/ovelle-storage-development/objects/releases/desktop/Ovelle-1.2.3-mac-arm64.dmg - %s: fixture\\n' "$CLOUDFLARE_ACCOUNT_ID" "$TEST_STATUS" >&2; exit 1 ;;
esac
`); chmodSync(wrangler, 0o755)
    const gh = join(dir, 'gh')
    writeFileSync(gh, `#!/bin/sh
case "$2" in
  */releases/tags/*) printf '%s\\n' "$TEST_RELEASE" ;;
  *) printf '%s\\n' "$TEST_BRANCH_SHA" ;;
esac
`); chmodSync(gh, 0o755)
    writeFileSync(join(dir, 'scripts/ci/upload-r2-multipart.mjs'), `
      import { appendFileSync } from 'node:fs'
      export function createR2MultipartClient(account, token) {
        if (account !== 'a'.repeat(32) || token !== 'fixture-token') throw new Error('incorrect credentials')
        return { destroy() {} }
      }
      export async function uploadVerifiedMultipart(client, target, path, expected, metadata, checkSource) {
        if (!path.endsWith('/release/desktop/Ovelle-1.2.3-mac-arm64.dmg') || metadata.CacheControl !== 'no-store' ||
            expected.size !== 123456 || expected.sha256 !== 'b'.repeat(64)) {
          throw new Error('incorrect upload scope')
        }
        checkSource()
        appendFileSync(process.env.TEST_COMMAND_LOG, 'multipart ' + target.Bucket + '/' + target.Key + '\\n')
      }
    `)
    const log = join(dir, 'commands')
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
    const tag = `desktop-dev-${sha}`
    const name = 'Ovelle-1.2.3-mac-arm64.dmg'
    const release = { tag_name: tag, draft: false, prerelease: true, assets: [{ name, state: 'uploaded',
      size: 123456, digest: `sha256:${'b'.repeat(64)}`,
      browser_download_url: `https://github.com/Atripix-Design/ovelle/releases/download/${tag}/${name}` }] }
    const run = changes => {
      writeFileSync(log, '')
      return spawnSync(node, [join(dir, 'scripts/ci/deliver.mjs'), 'development'], { cwd: root, env: {
        ...process.env, CLOUDFLARE_ACCOUNT_ID: 'a'.repeat(32), CLOUDFLARE_API_TOKEN: 'fixture-token',
        GH_TOKEN: 'fixture-github', TEST_COMMAND_LOG: log, TEST_STATUS: '500', TEST_BRANCH_SHA: sha,
        DELIVERY_SOURCE_EVENT: 'push', DELIVERY_SOURCE_REF: 'refs/heads/development', DELIVERY_SOURCE_SHA: sha,
        TEST_RELEASE: JSON.stringify(release),
        PATH: `${dir}:${process.env.PATH}`, ...changes,
      }, encoding: 'utf8' })
    }
    const valid = run({})
    assert.equal(valid.status, 0, valid.stderr)
    assert.match(readFileSync(log, 'utf8'), /^multipart ovelle-storage-development\/releases\/desktop\/Ovelle-1.2.3-mac-arm64.dmg$/m)
    assert.match(readFileSync(log, 'utf8'), /^deploy --env development /m)
    for (const changes of [{ TEST_STATUS: '403' }, { TEST_BRANCH_SHA: 'f'.repeat(40) }, { DELIVERY_SOURCE_REF: 'refs/heads/main' },
      { TEST_RELEASE: JSON.stringify({ ...release, draft: true }) }]) {
      assert.notEqual(run(changes).status, 0)
      assert.doesNotMatch(readFileSync(log, 'utf8'), /multipart|deploy --env/)
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('every workflow fails closed to isolated self-hosted capacity', async () => {
  const { load } = await import('js-yaml')
  const { readdirSync } = await import('node:fs')
  function validate(workflow) {
    for (const job of Object.values(workflow.jobs)) {
      const route = job['runs-on']
      assert.ok(route && typeof route === 'object', 'explicit grouped routing required')
      assert.ok(route.labels.includes('self-hosted'), 'hosted capacity forbidden')
      assert.ok(route.labels.includes('atripix-ephemeral'), 'disposable capacity required')
      const publisher = route.group === 'atripix-ovelle-publishers'
      assert.ok(publisher || route.group === 'atripix-private-builders', 'unknown trust boundary')
      if (!publisher) {
        assert.ok(!JSON.stringify(job).includes('secrets.'), 'secrets forbidden on ordinary builders')
        assert.ok(!Object.values(job.permissions || {}).includes('write'), 'write tokens require publisher isolation')
      }
      assert.ok(!JSON.stringify(job).includes('--with-deps'), 'OS dependencies must be provisioned in the runner image')
    }
  }
  for (const file of readdirSync(join(root, '.github/workflows'))) {
    const workflow = load(readFileSync(join(root, '.github/workflows', file), 'utf8'))
    validate(workflow)
    assert.ok(!JSON.stringify(workflow).includes('force_hosted'))
    assert.ok(!JSON.stringify(workflow).includes('dispatch-hosted-fallback'))
  }
  const control = load(readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8'))
  validate(control)
  const hosted = structuredClone(control)
  hosted.jobs.build['runs-on'] = 'ubuntu-latest'
  assert.throws(() => validate(hosted), /grouped routing/)
  const leaked = structuredClone(control)
  leaked.jobs.build.steps.push({ env: { TOKEN: '${{ secrets.PROVIDER_TOKEN }}' }, run: 'publish' })
  assert.throws(() => validate(leaked), /secrets forbidden/)
  const privileged = structuredClone(control)
  privileged.jobs.build.steps.push({ run: 'npx playwright install --with-deps' })
  assert.throws(() => validate(privileged), /OS dependencies/)
})

test('deployment mail bindings isolate account and download senders by environment', () => {
  const config = JSON.parse(readFileSync(join(root, 'wrangler.jsonc'), 'utf8'))
  assert.equal(config.main, 'src/cloudflare/worker.ts')
  assert.equal(config.env.development.main, 'src/cloudflare/worker-development.ts')
  assert.deepEqual(config.env.development.compatibility_flags, ['nodejs_compat'])
  assert.equal(config.env.production.main, 'src/cloudflare/worker-production.ts')
  assert.deepEqual(config.env.production.compatibility_flags, ['nodejs_compat'])
  assert.equal(config.env.production.vars.AUTH_ORIGIN, 'https://ovelle.org')
  assert.equal(config.env.production.vars.AUTH_RP_ID, 'ovelle.org')
  assert.equal(config.env.production.vars.AUTH_PASSWORD_ENABLED, 'true')
  assert.equal(config.env.development.vars.VOLUNTEER_EMAIL_ENABLED, 'true')
  assert.equal(config.env.development.vars.VOLUNTEER_RECOGNITION_ENABLED, 'true')
  assert.deepEqual(config.env.development.triggers.crons, ['*/5 * * * *'])
  assert.equal(config.env.production.vars.VOLUNTEER_EMAIL_ENABLED, 'true')
  assert.deepEqual(config.env.production.triggers.crons, ['*/5 * * * *'])
  assert.equal(config.env.production.vars.VOLUNTEER_RECOGNITION_ENABLED, 'true')
  const bindings = config.env.development.send_email
  assert.deepEqual(bindings.find(binding => binding.name === 'AUTH_EMAIL'), {
    name: 'AUTH_EMAIL', allowed_sender_addresses: ['accounts@dev.mail.ovelle.org'],
  })
  assert.deepEqual(bindings.find(binding => binding.name === 'EMAIL').allowed_sender_addresses, ['downloads@dev.mail.ovelle.org'])
  assert.deepEqual(config.env.production.send_email, [
    { name: 'EMAIL', allowed_sender_addresses: ['downloads@mail.ovelle.org'] },
    { name: 'AUTH_EMAIL', allowed_sender_addresses: ['accounts@mail.ovelle.org'] },
  ])
  assert.equal(config.env.production.vars.DOWNLOAD_EMAIL_FROM, 'downloads@mail.ovelle.org')
  assert.equal(config.env.production.vars.AUTH_EMAIL_FROM, 'accounts@mail.ovelle.org')
  assert.ok(config.env.production.assets.run_worker_first.includes('/api/*'))
  for (const name of ['AUTH_ADMISSION_KEY', 'TURNSTILE_SECRET_KEY']) {
    assert.ok(!(name in config.env.development.vars), 'secret values must stay out of deployment vars')
  }
})

test('each deployment has an isolated assistant limiter and requires explicit opt-in', () => {
  const { env } = JSON.parse(readFileSync(join(root, 'wrangler.jsonc'), 'utf8'))
  const namespaces = new Set()
  for (const config of [env.development, env.production]) {
    assert.deepEqual(config.ai, { binding: 'REPORT_AI' })
    const limit = config.ratelimits.find(binding => binding.name === 'REPORT_AI_RATE_LIMIT')
    assert.deepEqual(limit.simple, { limit: 6, period: 60 })
    namespaces.add(limit.namespace_id)
    assert.equal(config.vars.REPORT_AI_ENABLED, undefined)
    assert.equal(config.vars.PARTICIPATION_ASSISTANT_AI_ENABLED, undefined)
    assert.equal(config.vars.PARTICIPATION_ASSISTANT_AI_ORGANIZATIONS, undefined)
  }
  assert.equal(namespaces.size, 2)
})

test('vendored CI components match their recorded reviewed source adaptations', async () => {
  const { createHash } = await import('node:crypto')
  const manifest = JSON.parse(readFileSync(join(root, '.github/ci-platform-source.json'), 'utf8'))
  for (const component of manifest.components) {
    assert.match(component.commit, /^[a-f0-9]{40}$/)
    assert.equal(createHash('sha256').update(readFileSync(join(root, component.target))).digest('hex'), component.vendoredSha256)
  }
})

test('live verifier distinguishes successful PR checks from successful delivery', () => {
  const dir = mkdtempSync(join(root, '.ci-monitor-test-'))
  try {
    const gh = join(dir, 'gh')
    writeFileSync(gh, `#!/bin/sh
case "$2" in
  */git/ref/heads/*) printf '%s' aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa ;;
  */workflows/ci.yml/runs*) printf '%s' '{"workflow_runs":[{"id":1,"event":"pull_request","conclusion":"success"},{"id":2,"event":"push","conclusion":"success"}]}' ;;
  */runs/2/jobs*) if [ "$TEST_DELIVERY_OK" = 1 ]; then printf '%s' '{"jobs":[{"name":"build","conclusion":"success"},{"name":"typecheck","conclusion":"success"},{"name":"lint","conclusion":"success"},{"name":"Deploy application","conclusion":"success"}]}'; else printf '%s' '{"jobs":[]}'; fi ;;
  *) exit 1 ;;
esac
`); chmodSync(gh, 0o755)
    const run = success => spawnSync(node, ['scripts/verify-ci-live.mjs', 'development'], { cwd: root, encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, TEST_DELIVERY_OK: success ? '1' : '0' } })
    const valid = run(true); assert.equal(valid.status, 0, valid.stderr)
    assert.notEqual(run(false).status, 0)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('required typecheck job enforces architecture and exercises its negative fixtures', async () => {
  const { load } = await import('js-yaml')
  const { jobs } = load(readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8'))
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  assert.ok(pkg.scripts.check.startsWith('npm run check:architecture && '))
  assert.ok(jobs.typecheck.steps.some(step => step.run === 'npm run check'))
  assert.ok(jobs.typecheck.steps.some(step => step.run === 'npm run test:architecture'))
  assert.ok(jobs.typecheck.steps.some(step => step.run === 'npm run test:browser-tooling'))
  assert.ok(jobs.deploy.needs.includes('typecheck'))
  assert.ok(!jobs.typecheck['continue-on-error'])
})
