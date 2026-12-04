import type { IntakeAnswer, IntakeForm } from '../../shared/recruitment-intake'
import { browserRequestOptions as requestOptions } from './browser-account-client'
export { browserAccountCsrf as volunteerSession } from './browser-account-client'
type Shift = {
  title: string
  organizationName: string
  role: string
  startsAt: number
  endsAt: number
  timeZone: string
}
export type Invitation = Shift & { accepted: boolean; replacement?: true; offerDeadline?: number }
export type Placement = Shift & {
  id: string
  organizationId?: string
  assignmentStatus: 'confirmed'|'canceled'
  checkedInAt: number|null
  checkedOutAt: number|null
  hoursState: 'pending'|'clarification'|'approved'|'rejected'|null
  approvedMinutes: number|null
}
const secret = /^[A-Za-z0-9_-]{43}$/

export function takeVolunteerInvite(location: Location, history: History) {
  if (location.pathname !== '/volunteer' || !location.hash) return null
  const token = location.hash.slice(1)
  history.replaceState(history.state, '', '/volunteer')
  const group = token.startsWith('group=')
  const value = group ? token.slice('group='.length) : token
  return secret.test(value) ? { token: value, kind: group ? 'group' : 'invitation' } as const : null
}

export class VolunteerRequestError extends Error {
  readonly status: number
  constructor(status: number) {
    super('Volunteer request unavailable')
    this.status = status
  }
}

async function request<Result>(path: string, csrf?: string, data?: object, idempotencyKey?: string): Promise<Result> {
  const response = await fetch(`/api/v1/volunteer${path}`, csrf ? {
    ...requestOptions,
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf, ...(idempotencyKey && { 'Idempotency-Key': idempotencyKey }) },
    body: JSON.stringify(data),
  } : requestOptions)
  if (!response.ok) throw new VolunteerRequestError(response.status)
  return await response.json() as Result
}

export function placements() { return request<{ placements: Placement[] }>('/placements') }
export type ShiftUpdate = {
  placementId: string
  sequence: number
  kind: 'confirmed' | 'changed' | 'canceled'
  title: string
  occurredAt: number
}
export function shiftUpdates() { return request<{ updates: ShiftUpdate[] }>('/updates') }
export type VolunteerEmailPreference = {
  available: boolean
  enabled: boolean
  activity: {
    id: number
    kind: 'shift_confirmed' | 'shift_changed' | 'shift_canceled' | 'shift_reminder' | 'waitlist_offer' | 'hours_approved' | 'hours_adjusted' | 'hours_clarification' | 'hours_declined'
    title: string
    state: 'queued' | 'sending' | 'retry' | 'accepted' | 'failed' | 'unknown' | 'skipped'
    occurredAt: number
  }[]
}
export function emailPreferences() { return request<VolunteerEmailPreference>('/email-preferences') }
export function updateEmailPreference(csrf: string, enabled: boolean) {
  return request<VolunteerEmailPreference>('/email-preferences', csrf, { enabled })
}
export function calendarSubscription() {
  return request<{ active: boolean }>('/calendar-subscription')
}
export function changeCalendarSubscription(csrf: string, enabled: boolean) {
  return request<{ active: boolean; url?: string }>('/calendar-subscription', csrf, { enabled })
}
async function invitationConsent(organization: string, csrf?: string, enabled?: boolean) {
  const result = await request<{ enabled: boolean }>(`/organizations/${encodeURIComponent(organization)}/calendar-invitation-consent`, csrf,
    enabled === undefined ? undefined : { enabled })
  if (typeof result.enabled !== 'boolean') throw new Error('Invalid calendar invitation preference')
  return result
}
export function volunteerCalendarInvitations(organization: string) { return invitationConsent(organization) }
export function changeVolunteerCalendarInvitations(organization: string, csrf: string, enabled: boolean) {
  return invitationConsent(organization, csrf, enabled)
}

export function getRecognitionPreference() {
  return request<{ available: boolean; enabled: boolean }>('/recognition-preference')
}
export function setRecognitionPreference(csrf: string, enabled: boolean) {
  return request<{ available: boolean; enabled: boolean }>('/recognition-preference', csrf, { enabled })
}

export type LocalHours = { start: number; end: number }
export type AvailabilitySettings = {
  timeZone: string
  weekly: (LocalHours & { weekday: number })[]
  overrides: { date: string; hours: LocalHours | null }[]
}
export type OrganizationAvailability = {
  organizationId: string
  organizationName: string
  revision: number
  settings: AvailabilitySettings | null
}
export function ownAvailability() {
  return request<{ organizations: OrganizationAvailability[]; truncated: boolean }>('/availability')
}
export function saveAvailability(csrf: string, input: Pick<OrganizationAvailability, 'organizationId' | 'revision' | 'settings'>) {
  return request<Pick<OrganizationAvailability, 'revision' | 'settings'>>('/availability', csrf, input)
}
export type GroupChangeKind = 'release' | 'increase'
export type GroupChange = { id: string; kind: GroupChangeKind; outcome: 'pending'|'approved'|'declined'; requestedPlaces: number }
export type GroupMove = {
  id: string; outcome: 'pending'|'approved'|'declined'; preferredDate: string | null; preferredRole: string | null
  targetTitle: string | null; targetRole: string | null; targetStartsAt: number | null
}
export type LedGroupBooking = {
  id: string
  name: string
  organization: string
  shift: string
  role: string
  startsAt: number
  timeZone: string
  reservedPlaces: number
  canRequestRelease: boolean
  canRequestIncrease: boolean
  changeRequest: GroupChange | null
  moveRequest: GroupMove | null
  heldPlaces: number
  confirmedPlaces: number
  members: { name: string; readiness: 'ready'|'pending'|'blocked' }[]
}
export function ledGroupBookings() {
  return request<{ bookings: LedGroupBooking[]; truncated: boolean }>('/group-bookings')
}
export type GroupSignup = { title: string; startsAt: number; signupClosesAt?: number; timeZone: string; status: 'open'|'requested'|'confirmed'|'filled'|'closed' }
export function previewGroupSignup(csrf: string, token: string) {
  return request<GroupSignup>('/group-signup/preview', csrf, { token })
}
export function requestGroupSignup(csrf: string, token: string) {
  return request<{ status: 'requested'|'confirmed' }>('/group-signup/request', csrf, { token })
}
export function requestGroupChange(csrf: string, bookingId: string, kind: GroupChangeKind, count: number, key: string) {
  const payload = kind === 'release' ? { expectedHeldPlaces: count } : { additionalPlaces: count }
  return request<{ changeRequest: GroupChange }>(`/group-bookings/${encodeURIComponent(bookingId)}/${kind}-request`, csrf, payload, key)
}
export function requestGroupMove(csrf: string, bookingId: string, preferredDate: string | null, preferredRole: string | null, key: string) {
  return request<{ moveRequest: GroupMove }>(`/group-bookings/${encodeURIComponent(bookingId)}/move-request`, csrf, { preferredDate, preferredRole }, key)
}
export function placementCalendarHref(id: string) {
  return `/api/v1/volunteer/placements/${encodeURIComponent(id)}/calendar`
}
export function previewInvitation(csrf: string, token: string) {
  return request<Invitation>('/invitation/preview', csrf, { token })
}
export function acceptInvitation(csrf: string, token: string) {
  return request<{ id: string }>('/invitation/accept', csrf, { token })
}
export function submitVolunteerHours(csrf: string, id: string, hours: { startAt: number; endAt: number; breakMinutes: number }) {
  return request<{ submitted: true }>(`/placements/${encodeURIComponent(id)}/hours`, csrf, hours)
}

export type Opportunity = Omit<Shift, 'role'> & { id: string; form?: IntakeForm }
export type Application = Pick<Shift, 'organizationName'|'title'> & { id: string; status: 'pending'|'confirmed'|'closed'|'next_step'|'declined'; message?:string }
export function opportunities() { return request<{ opportunities: Opportunity[] }>('/opportunities') }
export function applications() { return request<{ applications: Application[] }>('/applications') }
export function applyToOpportunity(csrf: string, id: string, intake?: { version: number; answers: IntakeAnswer[] }) {
  return request<{ applied: true }>(`/opportunities/${encodeURIComponent(id)}/apply`, csrf, intake ?? {})
}
export const formatVolunteerTime = (value: number, timeZone: string) =>
  new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(value)

export const supportStates = {
  open: 'Open', in_progress: 'In progress', awaiting_volunteer: 'Awaiting your reply',
  resolved: 'Resolved', closed: 'Closed',
}
type SupportState = keyof typeof supportStates
export type SupportHome = {
  placements: { id: string; organizationId: string; organizationName: string; shiftTitle: string }[]
  requests: { id: string; organizationName: string; concern: string; openedAt: number; state: SupportState }[]
}
export type SupportDetail = {
  id: string; version: number; state: SupportState; concern: string; openedAt: number
  updates: { version: number; actor: 'staff' | 'volunteer'; message: string; createdAt: number }[]
}
export function supportRequests() {
  return request<SupportHome>('/support')
}
export function supportRequest(id: string) {
  return request<SupportDetail>('/support/' + encodeURIComponent(id))
}
export function submitSupportRequest(csrf: string, key: string, data: { organizationId: string; placementId: string; concern: string }) {
  return request<{ id: string }>('/support', csrf, data, key)
}
export function sendSupportReply(csrf: string, key: string, id: string, data: { expectedVersion: number; message: string }) {
  return request<{ version: number }>('/support/' + encodeURIComponent(id), csrf, data, key)
}
