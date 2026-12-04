export const browserRequestOptions = {
  credentials: 'same-origin',
  cache: 'no-store',
  redirect: 'error',
  referrerPolicy: 'no-referrer',
} as const

export async function browserAccountCsrf() {
  const response = await fetch('/api/v1/me', browserRequestOptions)
  if (response.status === 401) return null
  if (!response.ok) throw new Error('unavailable')
  const { csrfToken } = await response.json() as { csrfToken?: string }
  if (typeof csrfToken !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(csrfToken)) throw new Error('unavailable')
  return csrfToken
}

export type BrowserAccount = {
  name: string
  email: string
  assurance: 'authenticated' | 'passkey' | 'enrollment'
  csrf: string
}

export async function browserAccount(): Promise<BrowserAccount | null> {
  const response = await fetch('/api/v1/me', browserRequestOptions)
  if (response.status === 401) return null
  if (!response.ok) throw new Error('unavailable')
  const data = await response.json() as {
    account?: { displayName?: unknown; email?: unknown }
    session?: { assurance?: unknown }
    csrfToken?: unknown
  } | null
  const { displayName: name, email } = data?.account ?? {}
  const { assurance } = data?.session ?? {}
  const csrf = data?.csrfToken
  if (typeof name !== 'string' || typeof email !== 'string' ||
    (assurance !== 'authenticated' && assurance !== 'passkey' && assurance !== 'enrollment') ||
    typeof csrf !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(csrf)) throw new Error('unavailable')
  return { name, email, assurance, csrf }
}

export type Prelogin = { csrfToken: string; siteKey: string; passwordEnabled: boolean }
const secretPattern = /^[A-Za-z0-9_-]{43}$/
export async function prelogin(): Promise<Prelogin> {
  const response = await fetch('/api/v1/auth/prelogin', browserRequestOptions)
  if (!response.ok) throw new Error('unavailable')
  const data: unknown = await response.json()
  if (!data || typeof data !== 'object') throw new Error('unavailable')
  const { csrfToken, siteKey } = data as Record<string, unknown>
  if (typeof csrfToken !== 'string' || !secretPattern.test(csrfToken) || typeof siteKey !== 'string' || !/^[A-Za-z0-9_-]{1,256}$/.test(siteKey)) throw new Error('unavailable')
  return { csrfToken, siteKey, passwordEnabled: (data as Record<string, unknown>).passwordEnabled === true }
}
