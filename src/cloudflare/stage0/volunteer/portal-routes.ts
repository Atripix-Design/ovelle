import { requestGroupMove } from './group-moves'
import { requestGroupChange } from './group-booking-changes'
import { accommodationAccess, accommodationVolunteers, listAccommodations, listOwnAccommodations, requestAccommodation, respondToAccommodation, setAccommodationReviewer } from './accommodations'
import { manageSupport, openVolunteerSupport, recordStaffSupport, replyToSupport, staffSupportQueue, supportDetail, volunteerSupportHome } from './support'
import { listOwnAvailability, saveOwnAvailability } from './availability'
import { getIncident, incidentAccess, listIncidentReportDestinations, listIncidents, reviewIncident, setIncidentReviewer, submitIncidentReport } from './incidents'
import { listLedGroupBookings } from './group-bookings'
import { previewGroupSignup, requestGroupSignup } from './group-signup'
import { applyForOpportunity, decideRecruitmentIntake, getOwnApplications, getRecruitmentReview, listPublicOpportunities, saveRecruitmentForm, setRecruitmentListing } from './recruitment'
import { authenticateRequest } from '../auth/http'
import type { Principal, RequestContext } from '../contracts'
import { Stage0Error } from '../errors'
import { exactObject } from '../domain/input'
import { boundedJsonBody } from '../http/body'
import { segment } from '../http/input'
import { authResponse } from '../http/response'
import { calendarSubscriptionStatus, changeCalendarSubscription, exportCalendarSubscription } from './calendar-subscriptions'
import { exportPlacementCalendar } from './placement-calendar'
import { listPlacementNotices } from './placement-notices'
import { recognitionEmailPreference, setRecognitionEmailPreference, setVolunteerEmailPreference, volunteerEmailPreferences } from './placement-email-preferences'
import { acceptPortalInvite, createPortalInvite, listPortalPlacements, previewPortalInvite, submitPortalHours } from './portal'

export async function handleVolunteerPortal(ctx: RequestContext, request: Request, transport: Principal['transport'], emailAvailable = false, recognitionAvailable = false) {
  const path = new URL(request.url).pathname
  const feed = /^\/api\/v1\/volunteer\/calendar-subscription\/([^/]+)\.ics$/.exec(path)
  if (transport === 'browser' && feed) {
    if (request.method !== 'GET') return authResponse(ctx, { error: 'method_not_allowed' }, 405, { Allow: 'GET' })
    return new Response(await exportCalendarSubscription(ctx, feed[1]), {
      headers: { 'Content-Type': 'text/calendar; charset=utf-8' },
    })
  }
  const incident = transport === 'desktop'
    ? /^\/api\/v1\/organizations\/([^/]+)\/incidents(?:\/([^/]+)(\/review)?)?$/.exec(path)
    : /^\/api\/v1\/volunteer\/incidents(?:\/([^/]+))?$/.exec(path)
  if (incident) return incidentRequest(ctx, request, transport, incident)
  const accommodation = transport === 'desktop'
    ? /^\/api\/v1\/organizations\/([^/]+)\/accommodations(?:\/([^/]+)(\/respond)?)?$/.exec(path)
    : /^\/api\/v1\/volunteer\/accommodations(?:\/([^/]+))?$/.exec(path)
  if (accommodation) return accommodationRequest(ctx, request, transport, accommodation)
  const support = transport === 'desktop'
    ? /^\/api\/v1\/organizations\/([^/]+)\/volunteer-support(?:\/([^/]+))?$/.exec(path)
    : /^\/api\/v1\/volunteer\/support(?:\/([^/]+))?$/.exec(path)
  if (support) return supportRequest(ctx, request, transport, support)
  const native = /^\/api\/v1\/organizations\/([^/]+)\/volunteer-invitations$/.exec(path)
  const recruitment = /^\/api\/v1\/organizations\/([^/]+)\/volunteer-recruitment\/([^/]+)\/(overview|listing|form|decision)$/.exec(path)
  const opportunity = /^\/api\/v1\/volunteer\/opportunities\/([^/]+)\/apply$/.exec(path)
  const opportunities = path === '/api/v1/volunteer/opportunities'
  const applications = path === '/api/v1/volunteer/applications'
  const updates = path === '/api/v1/volunteer/updates'
  const appreciation = path === '/api/v1/volunteer/recognition-preference'
  const preferences = appreciation || path === '/api/v1/volunteer/email-preferences'
  const availability = path === '/api/v1/volunteer/availability'
  const subscription = path === '/api/v1/volunteer/calendar-subscription'
  const calendar = /^\/api\/v1\/volunteer\/placements\/([^/]+)\/calendar$/.exec(path)
  const hours = /^\/api\/v1\/volunteer\/placements\/([^/]+)\/hours$/.exec(path)
  const invite = /^\/api\/v1\/volunteer\/invitation\/(preview|accept)$/.exec(path)
  const groupSignup = /^\/api\/v1\/volunteer\/group-signup\/(preview|request)$/.exec(path)
  const groupChange = /^\/api\/v1\/volunteer\/group-bookings\/([^/]+)\/(release|increase|move)-request$/.exec(path)
  const groups = path === '/api/v1/volunteer/group-bookings'
  const list = path === '/api/v1/volunteer/placements'
  if (transport === 'desktop' ? !native && !recruitment : !list && !hours && !invite && !opportunities && !opportunity && !applications && !updates && !calendar && !groups && !groupSignup && !groupChange && !preferences && !availability && !subscription) return authResponse(ctx, { error: 'not_found' }, 404)
  const method = list || opportunities || applications || updates || calendar || groups ? 'GET' : 'POST'
  const supported = preferences || availability || subscription ? ['GET', 'POST'] : [method]
  if (!supported.includes(request.method)) return authResponse(ctx, { error: 'method_not_allowed' }, 405, { Allow: supported.join(', ') })
  if (opportunities) return authResponse(ctx, { opportunities: await listPublicOpportunities(ctx) })
  const principal = await authenticateRequest(ctx, request, transport)
  if (transport === 'browser' && principal.assurance === 'enrollment') return authResponse(ctx, { error: 'forbidden' }, 403)
  const command = { ...ctx, principal, idempotencyKey: request.headers.get('Idempotency-Key') ?? '' }
  if (list) return authResponse(ctx, { placements: await listPortalPlacements(command) })
  if (applications) return authResponse(ctx, { applications: await getOwnApplications(command) })
  if (groups) return authResponse(ctx, await listLedGroupBookings(command))
  if (updates) return authResponse(ctx, { updates: await listPlacementNotices(command) })
  if (availability && request.method === 'GET') return authResponse(ctx, await listOwnAvailability(command))
  if (preferences && request.method === 'GET') return authResponse(ctx, appreciation ? await recognitionEmailPreference(command, recognitionAvailable) : await volunteerEmailPreferences(command, emailAvailable))
  if (subscription && request.method === 'GET') return authResponse(ctx, await calendarSubscriptionStatus(command))
  if (calendar) return new Response(await exportPlacementCalendar(command, segment(calendar[1])), {
    headers: {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': 'attachment; filename="ovelle-shift.ics"',
    },
  })
  const body = await boundedJsonBody(request, recruitment?.[3] === 'form' ? 6144 : 4096)
  if (subscription) {
    const { enabled } = exactObject(body, ['enabled'], true)
    return authResponse(ctx, await changeCalendarSubscription(command, enabled))
  }
  if (availability) return authResponse(ctx, await saveOwnAvailability(command, body))
  if (preferences) {
    const { enabled } = exactObject(body, ['enabled'], true)
    return authResponse(ctx, appreciation ? await setRecognitionEmailPreference(command, enabled, recognitionAvailable) : await setVolunteerEmailPreference(command, enabled, emailAvailable))
  }
  if (opportunity) {
    return authResponse(ctx, await applyForOpportunity(command, segment(opportunity[1]), body), 201)
  }
  if (recruitment) {
    const actions = { overview: getRecruitmentReview, listing: setRecruitmentListing, form: saveRecruitmentForm, decision: decideRecruitmentIntake } as const
    const action = actions[recruitment[3] as keyof typeof actions]
    return authResponse(ctx, await action(command, segment(recruitment[1]), segment(recruitment[2]), body))
  }
  if (native) return authResponse(ctx, await createPortalInvite(command, segment(native[1]), body), 201)
  if (hours) return authResponse(ctx, await submitPortalHours(command, segment(hours[1]), body), 201)
  if (groupChange) {
    if (groupChange[2] === 'move') return authResponse(ctx, await requestGroupMove(command, segment(groupChange[1]), body))
    return authResponse(ctx, await requestGroupChange(command, segment(groupChange[1]), groupChange[2] === 'release' ? 'release' : 'increase', body))
  }
  const { token } = exactObject(body, ['token'], true)
  if (groupSignup) return authResponse(ctx, await (groupSignup[1] === 'request' ? requestGroupSignup : previewGroupSignup)(command, token))
  return authResponse(ctx, await (invite?.[1] === 'accept' ? acceptPortalInvite : previewPortalInvite)(command, token))
}

async function incidentRequest(ctx: RequestContext, request: Request, transport: Principal['transport'], route: RegExpExecArray) {
  if (ctx.config.environment === 'local') return authResponse(ctx, { error: 'not_found' }, 404)
  const principal = await authenticateRequest(ctx, request, transport)
  if (principal.assurance === 'enrollment') return authResponse(ctx, { error: 'not_found' }, 404)
  const command = { ...ctx, principal, idempotencyKey: request.headers.get('Idempotency-Key') ?? '' }
  const method = (expected: string) => authResponse(ctx, { error: 'method_not_allowed' }, 405, { Allow: expected })
  if (transport === 'browser' && !route[1]) {
    return request.method === 'GET' ? authResponse(ctx, await listIncidentReportDestinations(command)) : method('GET')
  }
  const organization = segment(route[1])
  if (transport === 'browser' || route[2] === 'report' && !route[3]) {
    if (request.method !== 'POST') return method('POST')
    const input = exactObject(await boundedJsonBody(request, 16000), ['facts','occurredAt'], true)
    return authResponse(ctx, await submitIncidentReport(command, organization, input), 201)
  }
  if (route[3]) {
    if (request.method !== 'POST') return method('POST')
    const input = exactObject(await boundedJsonBody(request, 8000), ['assessment'], true)
    return authResponse(ctx, await reviewIncident(command, organization, segment(route[2]), input))
  }
  if (route[2] === 'reviewer') {
    if (request.method !== 'POST') return method('POST')
    const input = exactObject(await boundedJsonBody(request, 2048), ['membershipId','expectedVersion'], true)
    return authResponse(ctx, await setIncidentReviewer(command, organization, input))
  }
  if (request.method !== 'GET') return method('GET')
  if (route[2] === 'access') return authResponse(ctx, await incidentAccess(command, organization))
  if (route[2]) return authResponse(ctx, await getIncident(command, organization, segment(route[2])))
  return authResponse(ctx, await listIncidents(command, organization))
}

async function accommodationRequest(ctx: RequestContext, request: Request, transport: Principal['transport'], route: RegExpExecArray) {
  if (ctx.config.environment === 'local') return authResponse(ctx, { error: 'not_found' }, 404)
  const principal = await authenticateRequest(ctx, request, transport)
  if (principal.assurance === 'enrollment') return authResponse(ctx, { error: 'not_found' }, 404)
  const command = { ...ctx, principal, idempotencyKey: request.headers.get('Idempotency-Key') ?? '' }
  const method = (expected: string) => authResponse(ctx, { error: 'method_not_allowed' }, 405, { Allow: expected })
  if (transport === 'browser' && !route[1]) {
    return request.method === 'GET' ? authResponse(ctx, await listOwnAccommodations(command)) : method('GET')
  }
  const organization = segment(route[1])
  if (transport === 'browser') {
    if (request.method !== 'POST') return method('POST')
    const { adjustment } = exactObject(await boundedJsonBody(request, 8192), ['adjustment'], true)
    return authResponse(ctx, await requestAccommodation(command, organization, adjustment), 201)
  }
  const action = route[2]
  if (route[3] || action === 'request' || action === 'reviewer') {
    if (request.method !== 'POST') return method('POST')
    const body = await boundedJsonBody(request, 8192)
    if (route[3]) {
      const input = exactObject(body, ['decision', 'plan', 'expectedVersion'], true)
      return authResponse(ctx, await respondToAccommodation(command, organization, segment(action), input))
    }
    if (action === 'reviewer') {
      const input = exactObject(body, ['membershipId', 'expectedVersion'], true)
      return authResponse(ctx, await setAccommodationReviewer(command, organization, input))
    }
    const { adjustment, volunteerAccountId } = exactObject(body, ['adjustment', 'volunteerAccountId'], true)
    if (typeof volunteerAccountId !== 'string' || !/^[A-Za-z0-9_:-]{1,256}$/.test(volunteerAccountId)) throw new Stage0Error('invalid_input')
    return authResponse(ctx, await requestAccommodation(command, organization, adjustment, volunteerAccountId), 201)
  }
  if (request.method !== 'GET') return method('GET')
  if (action === 'access') return authResponse(ctx, await accommodationAccess(command, organization))
  if (action === 'volunteers') return authResponse(ctx, await accommodationVolunteers(command, organization))
  if (action) return authResponse(ctx, { error: 'not_found' }, 404)
  return authResponse(ctx, await listAccommodations(command, organization))
}

async function supportRequest(ctx: RequestContext, request: Request, transport: Principal['transport'], route: RegExpExecArray) {
  if (ctx.config.environment === 'local') return authResponse(ctx, { error: 'not_found' }, 404)
  if (request.method !== 'GET' && request.method !== 'POST') {
    return authResponse(ctx, { error: 'method_not_allowed' }, 405, { Allow: 'GET, POST' })
  }
  const principal = await authenticateRequest(ctx, request, transport)
  if (principal.assurance === 'enrollment') return authResponse(ctx, { error: 'not_found' }, 404)
  const command = { ...ctx, principal, idempotencyKey: request.headers.get('Idempotency-Key') ?? '' }
  const read = request.method === 'GET'
  if (transport === 'browser') {
    const id = route[1] && segment(route[1])
    if (read) return authResponse(ctx, id ? await supportDetail(command, id) : await volunteerSupportHome(command))
    const body = await boundedJsonBody(request, 4096)
    return id
      ? authResponse(ctx, await replyToSupport(command, id, exactObject(body, ['expectedVersion', 'message'], true)))
      : authResponse(ctx, await openVolunteerSupport(command, exactObject(body, ['organizationId', 'placementId', 'concern'], true)), 201)
  }

  const organizationId = segment(route[1]), id = route[2] && segment(route[2])
  if (read) {
    const fields = new Map<string, string>()
    for (const [key, value] of new URL(request.url).searchParams) {
      if (fields.has(key) || !(['programId', 'locationId'].includes(key) || key === 'personId' && !id)) {
        throw new Stage0Error('invalid_input')
      }
      fields.set(key, segment(value))
    }
    const programId = fields.get('programId'), locationId = fields.get('locationId')
    if (!programId || !locationId) throw new Stage0Error('invalid_input')
    const scope = { organizationId, programId, locationId }
    return authResponse(ctx, id ? await supportDetail(command, id, scope) : await staffSupportQueue(command, {
      ...scope, personId: fields.get('personId'),
    }))
  }
  const fields = id
    ? ['programId', 'locationId', 'expectedVersion', 'state', 'assigneeId', 'dueAt', 'nextAction', 'message', 'internalNote']
    : ['programId', 'locationId', 'personId', 'source', 'concern']
  const input = exactObject(await boundedJsonBody(request, 10000), fields, true)
  const scope = { organizationId, programId: bodySegment(input.programId), locationId: bodySegment(input.locationId) }
  return id ? authResponse(ctx, await manageSupport(command, scope, id, input)) : authResponse(ctx, await recordStaffSupport(command, {
    ...scope, personId: bodySegment(input.personId),
  }, input), 201)
}

function bodySegment(value: unknown) {
  return segment(typeof value === 'string' ? value : '')
}
