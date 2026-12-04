import type { EmailMessageBuilder, SendEmail } from '@cloudflare/workers-types'
import { hostedAuthOrigins, type Stage0Config } from '../config'
import type { AuthEmail, AuthMailer, DeliveryResult } from '../contracts'
import { Stage0Error } from '../errors'
import { normalizedEmail } from './contact'
import { secretPattern } from './secrets'

/** Transport accepts one plain mailbox, never a header/address-list expression.
 * Keep nominated-contact normalization shared; structured addresses plus this
 * transport restriction avoid interpreting its permissive local part as headers.
 */
export function deliveryMailbox(value: unknown): string {
  const address = normalizedEmail(value)
  if (/[\p{Cc},;:"\\()[\]]/u.test(address)) throw new Stage0Error('invalid_input')
  return address
}
const failed = (): DeliveryResult => ({ status: 'failed', retryable: false })
const escapeHtml = (value: string) => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll("'", '&#39;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

export function acceptedEmailMessageId(value: unknown): string | undefined {
  // Preserve the provider's RFC-style acknowledgement without storing raw diagnostics.
  const safeId = /^(?:[A-Za-z0-9][A-Za-z0-9._:@/-]*|<[A-Za-z0-9][A-Za-z0-9._:/-]*@[A-Za-z0-9][A-Za-z0-9.-]*>)$/
  return typeof value === 'string' && value.length <= 256 && !/\p{Cc}/u.test(value) && safeId.test(value) ? value : undefined
}

function compose(origin: string, sender: string, input: AuthEmail): EmailMessageBuilder {
  if (!input || typeof input !== 'object') throw new Stage0Error('invalid_input')
  const { to, kind, url } = input
  const recipient = deliveryMailbox(to)
  if (kind === 'signup_code' || kind === 'reset_code') {
    const { code } = input
    if (typeof code !== 'string' || !/^[0-9]{6}$/.test(code)) throw new Stage0Error('invalid_input')
    const action = kind === 'reset_code' ? 'reset your Ovelle password' : 'verify your Ovelle email'
    const guidance = 'Enter it in the Ovelle Account window. It expires within 15 minutes. If you did not request this, you can ignore this email.'
    return {
      from: { email: sender, name: 'Ovelle' }, to: { email: recipient, name: '' },
      subject: kind === 'reset_code' ? 'Your Ovelle password reset code' : 'Your Ovelle verification code',
      text: `Use this code to ${action}:\n\n${code}\n\n${guidance}`,
      html: `<p>Use this code to ${action}:</p><p><strong>${code}</strong></p><p>${guidance}</p>`,
    }
  }
  // Only existing service destinations are supported. A future reset flow must
  // establish its credential authority and URL contract before adding a template.
  const path = kind === 'verification' ? '/account/verify-contact' : kind === 'staff_invitation' ? '/account/staff-invitation' : null
  if (!path || typeof url !== 'string') throw new Stage0Error('invalid_input')
  const prefix = `${origin}${path}#token=`
  if (!url.startsWith(prefix)) throw new Stage0Error('invalid_input')
  const suffix = url.slice(prefix.length)
  const token = kind === 'verification' ? suffix.replace(/&flow=(?:saml|password|password-reset)$/, '') : suffix
  if (!secretPattern.test(token)) throw new Stage0Error('invalid_input')
  const verification = kind === 'verification'
  const reset = verification && suffix.endsWith('&flow=password-reset')
  const subject = reset ? 'Reset your Ovelle password' : verification ? 'Verify your Ovelle contact email' : 'Your Ovelle staff invitation'
  const action = reset ? 'Continue resetting your password' : verification ? 'Review and confirm your contact email' : 'Review your staff invitation'
  const explanation = reset
    ? 'This link expires within 15 minutes. Opening it does not reset your password; complete the steps in the browser where you started your request.'
    : verification
    ? 'This link expires within 15 minutes and may expire sooner when your sign-in attempt ends. Opening it does not confirm your email; confirmation requires an explicit action in Ovelle.'
    : 'This invitation expires after 72 hours. Opening it does not grant access; acceptance requires the intended verified account in Ovelle.'
  return {
    from: { email: sender, name: 'Ovelle' },
    to: { email: recipient, name: '' },
    subject,
    text: `${action}:\n${url}\n\n${explanation}\nIf you did not request this, you can ignore this email.`,
    html: `<p>${action}:</p><p><a href="${escapeHtml(url)}">${action}</a></p><p>${explanation}</p><p>If you did not request this, you can ignore this email.</p>`,
  }
}

/** Internal composition only: this does not install a binding, verify a sender,
 * enable public auth, consume tokens or prove inbox delivery. Token persistence,
 * expiry, quotas and explicit confirmation remain owned by the calling services.
 */
export function createAuthMailer(config: Stage0Config, binding: Pick<SendEmail, 'send'>): AuthMailer {
  let origin: string, sender: string, send: SendEmail['send']
  try {
    const { environment, origin: configuredOrigin, rpId, emailFrom } = config
    const expected = environment === 'production' || environment === 'development' ? hostedAuthOrigins[environment] : null
    if (!expected || configuredOrigin !== expected || rpId !== new URL(expected).hostname || typeof binding?.send !== 'function') throw new Stage0Error('configuration')
    origin = configuredOrigin
    sender = deliveryMailbox(emailFrom)
    // Capture authority once: later mutation of the caller's config or binding
    // cannot redirect this mailer or replace its transport.
    send = binding.send.bind(binding)
  } catch { throw new Stage0Error('configuration') }
  return {
    async send(input): Promise<DeliveryResult> {
      try {
        const message = compose(origin, sender, input)
        const result = await send(message)
        const id = acceptedEmailMessageId(result?.messageId)
        if (!id) return failed()
        return { status: 'accepted', providerId: id }
      } catch {
        // A thrown request or malformed acknowledgement can follow acceptance.
        // Never expose provider diagnostics or retry an uncertain send here;
        // explicit service resend rotates the credential and owns its budget.
        return failed()
      }
    },
  }
}
