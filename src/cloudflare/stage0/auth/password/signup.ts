import type { RequestContext } from '../../contracts'
import { guardedBatch } from '../../db'
import { Stage0Error } from '../../errors'
import { normalizedContactName, normalizedEmail } from '../contact'
import { schedulePasswordVerification } from '../contact-delivery'
import { consumeAuthEmailBudget, consumePasswordCodeAttempt, finishAuthAttempt, reserveAuthAttempt } from '../limits'
import { isPasswordCode, newPasswordEmailProof, passwordEmailProofDigest } from './email-proof'
import { randomSecret, secretDigest, secretPattern } from '../secrets'

/** Internal email-proof boundary. The HTTP adapter must enforce Origin, CSRF,
 * Turnstile and keep the browser selector/binding in secure cookies, never URLs.
 * A verified row grants no session or account access on its own. */
export async function beginPasswordSignup(ctx: RequestContext, input: { email: string; displayName: string; ip: string; delivery?: 'link' | 'code' }, budgetKey: Uint8Array): Promise<{ token: string; binding: string }> {
  const email = normalizedEmail(input.email), name = normalizedContactName(input.displayName)
  await consumeAuthEmailBudget(ctx, { email, ip: input.ip }, budgetKey)
  const exists = Boolean(await ctx.db.prepare('SELECT 1 FROM accounts WHERE email=?').bind(email).first())
  const token = randomSecret(), binding = randomSecret(), contact = newPasswordEmailProof(input.delivery), now = ctx.clock.now()
  await ctx.db.batch([
    ctx.db.prepare('DELETE FROM password_signup_transactions WHERE token_digest IN (SELECT token_digest FROM password_signup_transactions WHERE expires_at<=? LIMIT 100)').bind(now),
    ctx.db.prepare(`INSERT INTO password_signup_transactions(token_digest,binding_digest,email,display_name,account_id,contact_digest,created_at,expires_at)
      VALUES(?,?,?,?,?,?,?,?)`).bind(await secretDigest(token), await secretDigest(binding), email, name, ctx.ids.next(), exists ? null : await passwordEmailProofDigest('signup', { token, binding }, contact, budgetKey), now, now + 900_000),
  ])
  await schedulePasswordVerification(ctx, email, contact, 'password', !exists, input.delivery)
  // Both existing and new addresses receive the same public result. Delivery
  // outcome is intentionally not part of the response.
  return { token, binding }
}

/** Explicit confirmation in the originating browser; opening the email alone
 * cannot consume the token or authenticate the recipient. */
export async function confirmPasswordSignupEmail(ctx: RequestContext, input: { token: string; binding: string; contact: string; ip: string }, budgetKey: Uint8Array): Promise<void> {
  input = Object.freeze({ ...input })
  if (![input.token, input.binding].every(value => typeof value === 'string' && secretPattern.test(value))) throw new Stage0Error('invalid_input')
  if (isPasswordCode(input.contact)) await consumePasswordCodeAttempt(ctx, 'signup', input.token, budgetKey)
  const tokenDigest = await secretDigest(input.token), bindingDigest = await secretDigest(input.binding), contactDigest = await passwordEmailProofDigest('signup', input, input.contact, budgetKey), now = ctx.clock.now()
  const row = await ctx.db.prepare(`SELECT email FROM password_signup_transactions WHERE token_digest=? AND binding_digest=? AND contact_digest=?
    AND verified_at IS NULL AND consumed_at IS NULL AND created_at<=? AND expires_at>?`).bind(tokenDigest, bindingDigest, contactDigest, now, now).first<{ email: string }>()
  // All confirmation attempts consume an IP budget, including unknown tokens.
  const lease = await reserveAuthAttempt(ctx, { email: row?.email ?? 'password-signup-confirm', ip: input.ip }, budgetKey)
  let success = false
  try {
    if (!row) throw new Stage0Error('unauthenticated')
    const commitAt = ctx.clock.now()
    if (commitAt < now) throw new Stage0Error('unauthenticated')
    await guardedBatch(ctx, `EXISTS(SELECT 1 FROM password_signup_transactions WHERE token_digest=? AND binding_digest=? AND contact_digest=?
      AND verified_at IS NULL AND consumed_at IS NULL AND created_at<=? AND expires_at>?) AND NOT EXISTS(SELECT 1 FROM accounts WHERE email=?)`,
    [tokenDigest, bindingDigest, contactDigest, commitAt, commitAt, row.email], [
      ctx.db.prepare('UPDATE password_signup_transactions SET verified_at=? WHERE token_digest=?').bind(commitAt, tokenDigest),
    ])
    success = true
  } finally { await finishAuthAttempt(ctx, lease, success) }
}
