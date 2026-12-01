// OPAQUE runs locally: only protocol messages and the encrypted ticket cross
// the network. Passwords and OPAQUE client state are never persisted or logged.
type Flow = 'signup' | 'reset'
const options: RequestInit = { credentials: 'same-origin', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer' }
const keyStretching = { 'argon2id-custom': { memory: 19456, iterations: 2, parallelism: 1 } } as const
const tokenPattern = /^[A-Za-z0-9_-]{43}$/

async function post(path: string, csrfToken: string, body: object): Promise<Record<string, unknown>> {
  if (!tokenPattern.test(csrfToken)) throw new Error('unavailable')
  const response = await fetch(path, { ...options, method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken }, body: JSON.stringify(body) })
  if (!response.ok) throw new Error('unavailable')
  if (response.status === 204) return {}
  const value: unknown = await response.json()
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('unavailable')
  return value as Record<string, unknown>
}
function text(value: unknown, length: number): string {
  if (typeof value !== 'string' || value.length !== length || !/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('unavailable')
  return value
}
function ticket(value: unknown): string {
  if (typeof value !== 'string' || value.length < 40 || value.length > 4096 || !/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('unavailable')
  return value
}
async function opaque() {
  const value = await import('@serenity-kit/opaque')
  await value.ready
  return value.client
}
export async function passwordFlowCsrf(flow: Flow): Promise<string> {
  const response = await fetch(`/api/v1/auth/password/${flow}/status`, options)
  if (!response.ok) throw new Error('unavailable')
  const value: unknown = await response.json()
  return text(value && typeof value === 'object' ? (value as Record<string, unknown>).csrfToken : null, 43)
}
export async function beginPasswordEmail(flow: Flow, input: { email: string; displayName?: string; delivery?: 'code'; turnstileToken: string; csrfToken: string }): Promise<void> {
  const body = flow === 'signup' ? { email: input.email, displayName: input.displayName ?? '', turnstileToken: input.turnstileToken } : { email: input.email, turnstileToken: input.turnstileToken }
  await post(`/api/v1/auth/password/${flow}/start`, input.csrfToken, { ...body, ...(input.delivery ? { delivery: input.delivery } : {}) })
}
export async function verifyPasswordEmailCode(flow: Flow, code: string): Promise<void> {
  const csrfToken = await passwordFlowCsrf(flow)
  await post(`/api/v1/auth/password/${flow}/confirm`, csrfToken, { contact: code })
}
export async function loginWithPassword(input: { email: string; password: string; turnstileToken: string; csrfToken: string }): Promise<void> {
  const client = await opaque(), started = client.startLogin({ password: input.password })
  const reply = await post('/api/v1/auth/password/login/start', input.csrfToken, { email: input.email, request: started.startLoginRequest, turnstileToken: input.turnstileToken })
  const result = client.finishLogin({ password: input.password, clientLoginState: started.clientLoginState, loginResponse: text(reply.response, 427), keyStretching })
  if (!result) throw new Error('unauthenticated')
  await post('/api/v1/auth/password/login/finish', text(reply.csrfToken, 43), { ticket: ticket(reply.ticket), request: result.finishLoginRequest })
}
export async function createPassword(flow: Flow, password: string, username?:string): Promise<void> {
  const csrfToken = await passwordFlowCsrf(flow), client = await opaque()
  const started = client.startRegistration({ password })
  const registration = await post(`/api/v1/auth/password/${flow}/registration`, csrfToken, { request: started.registrationRequest })
  const record = client.finishRegistration({ password, clientRegistrationState: started.clientRegistrationState, registrationResponse: text(registration.response, 86), keyStretching }).registrationRecord
  const login = client.startLogin({ password })
  const proof = await post(`/api/v1/auth/password/${flow}/proof`, csrfToken, { record, request: login.startLoginRequest })
  const result = client.finishLogin({ password, clientLoginState: login.clientLoginState, loginResponse: text(proof.response, 427), keyStretching })
  if (!result) throw new Error('unauthenticated')
  await post(`/api/v1/auth/password/${flow}/finish`, csrfToken, { record, ticket: ticket(proof.ticket), request: result.finishLoginRequest, ...(flow==='signup' && username!==undefined?{username}:{}) })
}
