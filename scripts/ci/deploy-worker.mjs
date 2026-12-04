import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { withProductionAuthSecrets } from './production-auth-secrets.mjs'

export function deployWorker(environment, environmentVars = process.env) {
  if (!['development', 'production'].includes(environment)) throw new Error('Expected development or production')
  const accountId = environmentVars.CLOUDFLARE_ACCOUNT_ID
  if (!/^[a-f0-9]{32}$/.test(accountId ?? '')) throw new Error('Configure CLOUDFLARE_ACCOUNT_ID before deployment')
  const root = resolve(import.meta.dirname, '../..')
  const wrangler = resolve(root, 'node_modules/.bin/wrangler')
  const config = JSON.parse(readFileSync(resolve(root, 'wrangler.jsonc'), 'utf8'))
  withProductionAuthSecrets(environment, config, environmentVars, (secretArgs, env) => {
    execFileSync(wrangler, ['deploy', '--env', environment, '--var', `R2_ACCOUNT_ID:${accountId}`, ...secretArgs],
      { cwd: root, env, stdio: 'inherit' })
  })
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) deployWorker(process.argv[2])
