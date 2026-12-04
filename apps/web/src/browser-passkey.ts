import { browserRequestOptions } from './browser-account-client'

export type PasskeyAction = 'register' | 'step-up'

export async function completeBrowserPasskey(csrf: string, action: PasskeyAction) {
  if (!window.PublicKeyCredential || !navigator.credentials ||
    typeof PublicKeyCredential.parseCreationOptionsFromJSON !== 'function' ||
    typeof PublicKeyCredential.parseRequestOptionsFromJSON !== 'function') throw new Error('unsupported')
  const post = (step: 'start' | 'finish', body: object) => fetch(`/api/v1/auth/passkeys/${action}/${step}`, {
    ...browserRequestOptions, method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }, body: JSON.stringify(body),
  })
  const started = await post('start', {})
  if (!started.ok) throw new Error('unavailable')
  const data: unknown = await started.json()
  if (!data || typeof data !== 'object' || !('options' in data)) throw new Error('unavailable')
  const credential = action === 'register'
    ? await navigator.credentials.create({ publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(data.options as PublicKeyCredentialCreationOptionsJSON) })
    : await navigator.credentials.get({ publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(data.options as PublicKeyCredentialRequestOptionsJSON) })
  if (!(credential instanceof PublicKeyCredential) || typeof credential.toJSON !== 'function') throw new Error('unavailable')
  const response = credential.toJSON()
  const finished = await post('finish', action === 'register' ? { response, name: 'My passkey' } : { response })
  if (!finished.ok) throw new Error('unavailable')
}

export type BrowserPasskeys = {
  passkeys: { name: string; createdAt: number; disabledAt: number | null }[]
  registration: 'ready' | 'verify' | 'sign-in' | 'limit'
}

export async function loadBrowserPasskeys(): Promise<BrowserPasskeys> {
  const response = await fetch('/api/v1/auth/passkeys', browserRequestOptions)
  if (!response.ok) throw new Error('unavailable')
  return response.json()
}
