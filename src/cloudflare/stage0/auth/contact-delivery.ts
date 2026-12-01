import type { RequestContext } from '../contracts'

/** Delivery failure is a persisted outcome, not evidence of contact verification. */
export async function sendContactVerification(ctx: RequestContext, email: string, secret: string, flow?: 'saml' | 'password' | 'password-reset'): Promise<'accepted' | 'failed'> {
  try {
    const sent = await ctx.mailer.send({ to: email, kind: 'verification', url: `${ctx.config.origin}/account/verify-contact#token=${secret}${flow ? `&flow=${flow}` : ''}` })
    return sent.status === 'accepted' ? 'accepted' : 'failed'
  } catch { return 'failed' }
}

/** Keep mail-provider latency out of unauthenticated password responses. A
 * no-op follows the same scheduling path for addresses that must be suppressed.
 * Local fixtures without a request lifetime await delivery deterministically. */
export async function schedulePasswordVerification(ctx: RequestContext, email: string, secret: string, flow: 'password' | 'password-reset', deliver: boolean, delivery: 'link' | 'code' = 'link'): Promise<void> {
  const work = Promise.resolve().then(async () => {
    if (!deliver) return
    if (delivery === 'link') { await sendContactVerification(ctx, email, secret, flow); return }
    try { await ctx.mailer.send({ to: email, kind: flow === 'password' ? 'signup_code' : 'reset_code', code: secret }) }
    catch { /* Do not expose delivery outcomes to unauthenticated callers. */ }
  })
  if (ctx.defer) ctx.defer(work)
  else await work
}
