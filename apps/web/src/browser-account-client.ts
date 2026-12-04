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
