const secretPattern = /^[A-Za-z0-9_-]{43}$/

/** Strip the bearer capability from the address bar before any request or UI.
 * It remains in this tab's memory only; a reload requires reopening the email. */
export function takeInvitationToken(url: URL, replace: (url: string) => void): string | null {
  const fields = new URLSearchParams(url.hash.slice(1))
  url.hash = ''
  replace(url.pathname + url.search)
  const values = [...fields.keys()]
  const token = fields.get('token')
  return !url.search && values.length === 1 && values[0] === 'token' && token && secretPattern.test(token) ? token : null
}

type Preview = { organizationName: string; state: 'pending' | 'accepted' | 'revoked' | 'expired'; expiresAt: number; requiresPasskey: boolean }
const options: RequestInit = { credentials: 'same-origin', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer' }

export async function previewStaffInvitation(token: string): Promise<Preview> {
  if (!secretPattern.test(token)) throw new Error('invalid invitation')
  const response = await fetch('/api/v1/invitations/preview', { ...options, headers: { 'X-Invitation-Token': token } })
  if (!response.ok) throw new Error('invitation unavailable')
  const value: unknown = await response.json()
  if (!value || typeof value !== 'object') throw new Error('invitation unavailable')
  const { organizationName, state, expiresAt, requiresPasskey } = value as Record<string, unknown>
  if (typeof organizationName !== 'string' || !['pending','accepted','revoked','expired'].includes(state as string) || !Number.isSafeInteger(expiresAt) || typeof requiresPasskey !== 'boolean') throw new Error('invitation unavailable')
  return { organizationName, state, expiresAt, requiresPasskey } as Preview
}

/** Reuse the key on a retry so a lost response cannot create a second command. */
export async function acceptStaffInvitation(token: string, csrfToken: string, idempotencyKey: string): Promise<void> {
  if (!secretPattern.test(token) || !secretPattern.test(csrfToken) || !/^[A-Za-z0-9_-]{16,128}$/.test(idempotencyKey)) throw new Error('invalid invitation')
  const response = await fetch('/api/v1/invitations/accept', { ...options, method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken, 'Idempotency-Key': idempotencyKey }, body: JSON.stringify({ token }) })
  if (!response.ok) throw new Error(response.status === 403 ? 'account or passkey required' : 'invitation unavailable')
}
