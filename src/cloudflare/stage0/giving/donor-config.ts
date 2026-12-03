import { Stage0Error } from '../errors'

export type DonationFund = Readonly<{ slug: string; organizationId: string; stripeAccount: string; name: string; programId: string | null }>
export type DonorRuntime = Readonly<{
  funds: readonly DonationFund[]
  key: string
  signingSecret: string
  livemode: boolean
  collecting: boolean
  fetcher?: typeof fetch
}>

export const donorFundSlug = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/
export const stripeIdentifier = (value: unknown, prefix: string): value is string =>
  typeof value === 'string' && value.startsWith(prefix) && value.length <= 191 && /^[A-Za-z0-9_]+$/.test(value)

export function donorRuntime(bindings: Record<string, unknown>, environment: 'development' | 'production'): DonorRuntime | undefined {
  if (bindings.DONOR_STRIPE_ENABLED === undefined || bindings.DONOR_STRIPE_ENABLED === 'false') return undefined
  if (bindings.DONOR_STRIPE_ENABLED !== 'true' || bindings.APP_ENV !== environment) throw new Stage0Error('configuration')
  const livemode = environment === 'production'
  const collection = bindings.DONOR_STRIPE_COLLECTION_ENABLED
  if (collection !== undefined && collection !== 'true' && collection !== 'false') throw new Stage0Error('configuration')
  const { DONOR_STRIPE_KEY: key, DONOR_STRIPE_SIGNING_SECRET: signingSecret, DONOR_STRIPE_FUNDS: raw } = bindings
  if (typeof key !== 'string' || !new RegExp(`^rk_${livemode ? 'live' : 'test'}_[A-Za-z0-9]{20,500}$`).test(key) ||
      typeof signingSecret !== 'string' || !/^whsec_[A-Za-z0-9]{20,200}$/.test(signingSecret) ||
      typeof raw !== 'string' || raw.length > 12000) throw new Stage0Error('configuration')
  try {
    const values: unknown = JSON.parse(raw)
    if (!Array.isArray(values) || !values.length || values.length > 25) throw new Error()
    const slugs = new Set<string>()
    const recipients = new Map<string, string>()
    const funds = values.map((value): DonationFund => {
      const { slug, organizationId, stripeAccount, name, programId } = value
      if (typeof slug !== 'string' || !donorFundSlug.test(slug) || slugs.has(slug) ||
          typeof organizationId !== 'string' || !/^[A-Za-z0-9_:-]{1,128}$/.test(organizationId) ||
          !stripeIdentifier(stripeAccount, 'acct_') ||
          typeof name !== 'string' || name !== name.trim() || !name || name.length > 100 || /\p{Cc}/u.test(name) ||
          (programId !== null && (typeof programId !== 'string' || !/^[A-Za-z0-9_:-]{1,128}$/.test(programId))) ||
          (recipients.has(stripeAccount) && recipients.get(stripeAccount) !== organizationId)) throw new Error()
      slugs.add(slug)
      recipients.set(stripeAccount, organizationId)
      return Object.freeze({ slug, organizationId, stripeAccount, name, programId })
    })
    return Object.freeze({ funds: Object.freeze(funds), key, signingSecret, livemode, collecting: collection !== 'false' })
  } catch { throw new Stage0Error('configuration') }
}

export const donorPath = (path: string): boolean =>
  /^\/api\/v1\/giving\/(?:funds\/[^/]+(?:\/checkout)?|history|subscriptions\/[^/]+\/(?:cancel|manage)|stripe\/events)$/.test(path)
