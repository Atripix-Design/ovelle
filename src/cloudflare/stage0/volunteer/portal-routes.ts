import { listOwnAvailability, saveOwnAvailability } from './availability'
import { listLedGroupBookings } from './group-bookings'
import { previewGroupSignup, requestGroupRelease, requestGroupSignup } from './group-signup'
import { applyForOpportunity, getOwnApplications, getRecruitmentReview, listPublicOpportunities, saveRecruitmentForm, setRecruitmentListing } from './recruitment'
import { authenticateRequest } from '../auth/http'
import type { Principal, RequestContext } from '../contracts'
import { exactObject } from '../domain/input'
import { boundedJsonBody } from '../http/body'
import { segment } from '../http/input'
import { authResponse } from '../http/response'
import { exportPlacementCalendar } from './placement-calendar'
import { listPlacementNotices } from './placement-notices'
import { recognitionEmailPreference, setRecognitionEmailPreference, setVolunteerEmailPreference, volunteerEmailPreferences } from './placement-email-preferences'
import { acceptPortalInvite, createPortalInvite, listPortalPlacements, previewPortalInvite, submitPortalHours } from './portal'

export async function handleVolunteerPortal(ctx: RequestContext, request: Request, transport: Principal['transport'], emailAvailable = false, recognitionAvailable = false) {
  const path = new URL(request.url).pathname
  const native = /^\/api\/v1\/organizations\/([^/]+)\/volunteer-invitations$/.exec(path)
  const recruitment = /^\/api\/v1\/organizations\/([^/]+)\/volunteer-recruitment\/([^/]+)\/(overview|listing|form)$/.exec(path)
  const opportunity = /^\/api\/v1\/volunteer\/opportunities\/([^/]+)\/apply$/.exec(path)
  const opportunities = path === '/api/v1/volunteer/opportunities'
  const applications = path === '/api/v1/volunteer/applications'
  const updates = path === '/api/v1/volunteer/updates'
  const appreciation = path === '/api/v1/volunteer/recognition-preference'
  const preferences = appreciation || path === '/api/v1/volunteer/email-preferences'
  const availability = path === '/api/v1/volunteer/availability'
  const calendar = /^\/api\/v1\/volunteer\/placements\/([^/]+)\/calendar$/.exec(path)
  const hours = /^\/api\/v1\/volunteer\/placements\/([^/]+)\/hours$/.exec(path)
  const invite = /^\/api\/v1\/volunteer\/invitation\/(preview|accept)$/.exec(path)
  const groupSignup = /^\/api\/v1\/volunteer\/group-signup\/(preview|request)$/.exec(path)
  const release = /^\/api\/v1\/volunteer\/group-bookings\/([^/]+)\/release-request$/.exec(path)
  const groups = path === '/api/v1/volunteer/group-bookings'
  const list = path === '/api/v1/volunteer/placements'
  if (transport === 'desktop' ? !native && !recruitment : !list && !hours && !invite && !opportunities && !opportunity && !applications && !updates && !calendar && !groups && !groupSignup && !release && !preferences && !availability) return authResponse(ctx, { error: 'not_found' }, 404)
  const method = list || opportunities || applications || updates || calendar || groups ? 'GET' : 'POST'
  const supported = preferences || availability ? ['GET', 'POST'] : [method]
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
  if (calendar) return new Response(await exportPlacementCalendar(command, segment(calendar[1])), {
    headers: {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': 'attachment; filename="ovelle-shift.ics"',
    },
  })
  const body = await boundedJsonBody(request, recruitment?.[3] === 'form' ? 6144 : 4096)
  if (availability) return authResponse(ctx, await saveOwnAvailability(command, body))
  if (preferences) {
    const { enabled } = exactObject(body, ['enabled'], true)
    return authResponse(ctx, appreciation ? await setRecognitionEmailPreference(command, enabled, recognitionAvailable) : await setVolunteerEmailPreference(command, enabled, emailAvailable))
  }
  if (opportunity) {
    return authResponse(ctx, await applyForOpportunity(command, segment(opportunity[1]), body), 201)
  }
  if (recruitment) {
    const actions = { overview: getRecruitmentReview, listing: setRecruitmentListing, form: saveRecruitmentForm } as const
    const action = actions[recruitment[3] as keyof typeof actions]
    return authResponse(ctx, await action(command, segment(recruitment[1]), segment(recruitment[2]), body))
  }
  if (native) return authResponse(ctx, await createPortalInvite(command, segment(native[1]), body), 201)
  if (hours) return authResponse(ctx, await submitPortalHours(command, segment(hours[1]), body), 201)
  if (release) {
    exactObject(body, [], true)
    return authResponse(ctx, await requestGroupRelease(command, segment(release[1])))
  }
  const { token } = exactObject(body, ['token'], true)
  if (groupSignup) return authResponse(ctx, await (groupSignup[1] === 'request' ? requestGroupSignup : previewGroupSignup)(command, token))
  return authResponse(ctx, await (invite?.[1] === 'accept' ? acceptPortalInvite : previewPortalInvite)(command, token))
}
