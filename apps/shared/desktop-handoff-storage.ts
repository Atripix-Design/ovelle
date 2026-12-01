const storageKey = 'ovelle.desktop-handoff.v1'
const secretPattern = /^[A-Za-z0-9_-]{43}$/
const lifetimeMs = 5 * 60 * 1000

type Handoff = { requestId: string; state: string; createdAt: number }

function valid(value: unknown, now: number): value is Handoff {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const data = value as Record<string, unknown>
  return Object.keys(data).sort().join(',') === 'createdAt,requestId,state'
    && typeof data.requestId === 'string' && data.requestId.length > 0 && data.requestId.length <= 256 && !/\p{Cc}/u.test(data.requestId)
    && typeof data.state === 'string' && secretPattern.test(data.state)
    && typeof data.createdAt === 'number' && Number.isSafeInteger(data.createdAt)
    && data.createdAt <= now && now - data.createdAt < lifetimeMs
}

/** Tab-scoped continuation only. The server still checks expiry, browser session,
 * CSRF and explicit approval before producing a one-use desktop exchange code. */
export function readDesktopHandoff(storage: Storage, now = Date.now()): Handoff | null {
  try {
    const raw = storage.getItem(storageKey)
    if (!raw) return null
    const value: unknown = JSON.parse(raw)
    if (valid(value, now)) return value
  } catch { /* Treat unavailable or malformed storage as no handoff. */ }
  try { storage.removeItem(storageKey) } catch { /* Storage is unavailable. */ }
  return null
}

export function saveDesktopHandoff(storage: Storage, requestId: string, state: string, now = Date.now()): void {
  const value = { requestId, state, createdAt: now }
  if (!valid(value, now)) throw new Error('Invalid desktop handoff')
  storage.setItem(storageKey, JSON.stringify(value))
}

export function clearDesktopHandoff(storage: Storage): void {
  try { storage.removeItem(storageKey) } catch { /* No continuation remains available. */ }
}
