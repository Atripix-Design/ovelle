import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const targets = {
  development: { entry: 'src/cloudflare/worker-development.ts', domain: 'dev.ovelle.org' },
  production: { entry: 'src/cloudflare/worker-production.ts', domain: 'ovelle.org' },
}

/** Keep packaging and publishing on the same reviewed Worker entry point.
 * The production public Worker serves downloads but has no account authority. */
export function hostedWorkerOrigin(environment, config) {
  if (environment !== 'production' && environment !== 'development') throw new Error('Invalid delivery environment')
  const deployment = config?.env?.[environment]
  if (deployment?.vars?.APP_ENV !== environment) throw new Error('Hosted Worker target mismatch')
  const entry = deployment.main ?? config.main
  if (environment === 'production' && entry === 'src/cloudflare/worker.ts') return ''
  const target = targets[environment]
  if (entry !== target.entry) throw new Error('Unreviewed Worker entry point')
  if (!deployment.routes?.some(route => route.pattern === target.domain && route.custom_domain === true)
    || !deployment.compatibility_flags?.includes('nodejs_compat')) throw new Error('Hosted Worker domain or runtime mismatch')
  return `https://${target.domain}`
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  console.log(hostedWorkerOrigin(process.argv[2], JSON.parse(readFileSync(new URL('../../wrangler.jsonc', import.meta.url), 'utf8'))))
}
