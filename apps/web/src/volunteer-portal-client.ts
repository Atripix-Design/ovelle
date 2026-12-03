type Shift = {
  title: string
  organizationName: string
  role: string
  startsAt: number
  endsAt: number
  timeZone: string
}
export type Invitation = Shift & { accepted: boolean }
export type Placement = Shift & {
  id: string
  assignmentStatus: 'confirmed'|'canceled'
  checkedInAt: number|null
  checkedOutAt: number|null
  hoursState: 'pending'|'clarification'|'approved'|'rejected'|null
  approvedMinutes: number|null
}
const requestOptions = {
  credentials: 'same-origin',
  cache: 'no-store',
  redirect: 'error',
  referrerPolicy: 'no-referrer',
} as const
const secret = /^[A-Za-z0-9_-]{43}$/

export function takeVolunteerInvite(location: Location, history: History) {
  if (location.pathname !== '/volunteer' || !location.hash) return null
  const token = location.hash.slice(1)
  history.replaceState(history.state, '', '/volunteer')
  return secret.test(token) ? token : null
}

export async function volunteerSession() {
  const response = await fetch('/api/v1/me', requestOptions)
  if (response.status === 401) return null
  if (!response.ok) throw new Error('unavailable')
  const { csrfToken } = await response.json() as { csrfToken?: string }
  if (typeof csrfToken !== 'string' || !secret.test(csrfToken)) throw new Error('unavailable')
  return csrfToken
}

export class VolunteerRequestError extends Error {
  readonly status: number
  constructor(status: number) {
    super('Volunteer request unavailable')
    this.status = status
  }
}

async function request<Result>(path: string, csrf?: string, data?: object): Promise<Result> {
  const response = await fetch(`/api/v1/volunteer${path}`, csrf ? {
    ...requestOptions,
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
    body: JSON.stringify(data),
  } : requestOptions)
  if (!response.ok) throw new VolunteerRequestError(response.status)
  return await response.json() as Result
}

export function placements() { return request<{ placements: Placement[] }>('/placements') }
export function previewInvitation(csrf: string, token: string) {
  return request<Invitation>('/invitation/preview', csrf, { token })
}
export function acceptInvitation(csrf: string, token: string) {
  return request<{ id: string }>('/invitation/accept', csrf, { token })
}
export function submitVolunteerHours(csrf: string, id: string, hours: { startAt: number; endAt: number; breakMinutes: number }) {
  return request<{ submitted: true }>(`/placements/${encodeURIComponent(id)}/hours`, csrf, hours)
}
