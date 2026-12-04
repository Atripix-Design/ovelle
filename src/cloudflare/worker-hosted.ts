import type { D1Database, SendEmail } from '@cloudflare/workers-types'
import publicWorker from './worker'
import { createStage0Backend } from './stage0/backend'
import { developmentPasswordRuntime, productionPasswordRuntime } from './stage0/auth/password/runtime'
import { developmentSquareRuntime } from './stage0/giving/square-runtime'
import { donorPath, donorRuntime } from './stage0/giving/donor-config'
import { developmentStripeRuntime } from './stage0/giving/stripe-runtime'
import { developmentJustGivingRuntime } from './stage0/giving/justgiving-runtime'

import { participationAssistantRuntime, reportExplanationRuntime } from './stage0/volunteer/report-explanation-runtime'
import { recognitionEmailRuntime, runRecognitionDelivery } from './stage0/volunteer/recognition-delivery'
import { runScheduledVolunteerEmail, volunteerEmailRuntime } from './stage0/volunteer/placement-email-delivery'
import { backupAuthorizationOrganizations, backupAuthorizationRoute } from './stage0/backup/schedule-authorization-runtime'
import { calendarOrganizerRoute, calendarOrganizerRuntime } from './stage0/volunteer/calendar-organizer-runtime'
import { runScheduledCalendarInvitations } from './stage0/volunteer/calendar-invitation-schedule'

interface Env { APP_ENV: string; DB: D1Database; AUTH_EMAIL?: SendEmail; [key: string]: unknown }

/** Hosted entry points expose only the reviewed account, workflow and staff routes.
 * Identity linking, recovery and unrelated administration remain separate. */
function workflowPath(path: string): boolean {
  if (/^\/api\/v1\/(?:volunteer\/support|native\/organizations\/[^/]+\/volunteer-support)(?:\/[^/]+)?$/.test(path)) return true
  if (/^\/api\/v1\/(?:volunteer\/(?:incidents|accommodations)(?:\/[^/]+)?|native\/organizations\/[^/]+\/(?:incidents(?:\/[^/]+(?:\/review)?)?|accommodations(?:\/[^/]+(?:\/respond)?)?))$/.test(path)) return true
  if (donorPath(path)) return true
  if (['/api/v1/auth/prelogin', '/api/v1/auth/enrollment', '/api/v1/auth/enrollment/contact', '/api/v1/auth/enrollment/confirm', '/api/v1/me', '/api/v1/auth/logout', '/api/v1/auth/logout-all', '/api/v1/auth/desktop/requests', '/api/v1/auth/desktop/exchange', '/api/v1/auth/desktop/approve', '/api/v1/native/me', '/api/v1/native/auth/logout', '/api/v1/native/me/organizations', '/api/v1/native/organizations'].includes(path)) return true
  if (/^\/api\/v1\/auth\/oidc\/(google|microsoft)\/(start|callback)$/.test(path)) return true
  if (/^\/api\/v1\/auth\/saml\/(start|callback|enrollment(?:\/(contact|confirm))?)$/.test(path)) return true
  if (path === '/api/v1/auth/passkeys') return true
  if (/^\/api\/v1\/auth\/passkeys\/(register|step-up)\/(start|finish)$/.test(path)) return true
  if (/^\/api\/v1\/auth\/password\/(login|signup|reset)\/(start|status|confirm|registration|proof|finish)$/.test(path)) return true
  if (/^\/api\/v1\/(?:volunteer\/(?:invitation\/(?:preview|accept)|placements(?:\/[^/]+\/hours)?|opportunities(?:\/[^/]+\/apply)?|applications)|native\/organizations\/[^/]+\/(?:volunteer-invitations|volunteer-recruitment\/[^/]+\/(?:overview|listing|form|decision)))$/.test(path)) return true
  if (/^\/api\/v1\/volunteer\/(?:group-bookings(?:\/[^/]+\/(?:release|increase|move)-request)?|group-signup\/(?:preview|request))$/.test(path) || /^\/api\/v1\/native\/organizations\/[^/]+\/volunteer-groups\/[^/]+(?:\/[^/]+\/(?:assign|admit|release|release-decision|increase-decision|move-decision|leader|signup-link|revoke-signup-link))?$/.test(path)) return true
  if (/^\/api\/v1\/volunteer\/(?:updates|placements\/[^/]+\/calendar|calendar-subscription(?:\/[^/]+\.ics)?)$/.test(path)) return true
  if (path === '/api/v1/volunteer/email-preferences' || path === '/api/v1/volunteer/recognition-preference') return true
  if (path === '/api/v1/volunteer/availability' || /^\/api\/v1\/native\/organizations\/[^/]+\/volunteer-occurrences\/[^/]+\/availability$/.test(path)) return true
  if (/^\/api\/v1\/native\/organizations\/[^/]+\/volunteer-series(?:\/[^/]+\/reschedule)?$/.test(path)) return true
  if (/^\/api\/v1\/native\/organizations\/[^/]+\/volunteer-recognition\/[^/]+$/.test(path)) return true
  if (/^\/api\/v1\/native\/organizations\/[^/]+\/volunteer-documents\/[^/]+(?:\/[^/]+(?:\/acknowledge)?)?$/.test(path)) return true
  if (/^\/api\/v1\/native\/organizations\/[^/]+\/volunteer-imports\/(?:preview|commit)$/.test(path)) return true
  if (/^\/api\/v1\/native\/organizations\/[^/]+\/group-signup-policy$/.test(path)) return true
  if (/^\/api\/v1\/native\/organizations\/[^/]+\/(?:volunteer-walk-ins|staff-continuity)$/.test(path)) return true
  if (/^\/api\/v1\/native\/organizations\/[^/]+\/ownership-transfer(?:\/[^/]+\/(?:accept|revoke))?$/.test(path)) return true
  if (/^\/api\/v1\/invitations\/(preview|accept)$/.test(path)) return true
  if (/^\/api\/v1\/native\/organizations\/[^/]+\/(?:invitations(?:\/[^/]+(?:\/(?:resend|revoke))?)?|memberships(?:\/[^/]+(?:\/(?:grants|volunteer-grants|revoke))?)?)$/.test(path)) return true
  if (path === '/api/v1/giving/connections/square/callback' || /^\/api\/v1\/native\/organizations\/[^/]+\/giving\/connections\/square\/(status|preview|start|revoke|link|unlink)$/.test(path)) return true
  if (path === '/api/v1/giving/connections/stripe/callback' || /^\/api\/v1\/native\/organizations\/[^/]+\/giving\/connections\/stripe\/(status|preview|start|retire|link|unlink)$/.test(path)) return true
  if (path === '/api/v1/giving/connections/justgiving/callback' || /^\/api\/v1\/native\/organizations\/[^/]+\/giving\/connections\/justgiving\/(status|preview|start|retire)$/.test(path)) return true
  return /^\/api\/v1\/native\/organizations\/[^/]+(?:\/(?:programs(?:\/[^/]+)?|locations(?:\/[^/]+)?|event-drafts|giving(?:\/[^/]+\/end)?|volunteers(?:\/[^/]+)?|volunteer-schedule|volunteer-readiness(?:\/(?:decision|evidence))?|volunteer-occurrences\/[^/]+(?:\/(?:roster|roles|publish|waitlist)|\/roles\/[^/]+\/criteria)?|volunteer-assignments(?:\/[^/]+\/(?:check-in|check-out|hours|cancel|presence|corrections))?|volunteer-hours(?:\/[^/]+\/(?:review|history|clarification))?|volunteer-waitlist\/[^/]+\/(?:offers|withdraw)|volunteer-offers\/[^/]+\/(?:confirm|withdraw)|volunteer-corrections(?:\/[^/]+\/resolve)?|volunteer-service-history|volunteer-participation-report(?:\/(?:explain|assistant))?))?$/.test(path)
}
function unavailable(): Response {
  return Response.json({ error: 'unavailable' }, { status: 503, headers: { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'" } })
}

/** The caller fixes the environment and origin at build time. Request headers
 * cannot select a different environment or relax edge-IP admission. */
export function createHostedWorker(environment: 'development' | 'production', origin: string) {
  const expectedOrigin = environment === 'development' ? 'https://dev.ovelle.org' : 'https://ovelle.org'
  if (origin !== expectedOrigin) throw new Error('Invalid hosted Worker origin')
  return {
    async scheduled(controller: ScheduledController, env: Env) {
      const recognition = recognitionEmailRuntime(env, environment)
      const calendar = runScheduledCalendarInvitations(env, environment, origin, controller.scheduledTime)
      try { await Promise.all([runScheduledVolunteerEmail(env, environment), recognition && runRecognitionDelivery(env.DB, recognition)]) }
      finally { await calendar }
    },
    async fetch(request: Parameters<NonNullable<import('@cloudflare/workers-types').ExportedHandler<Env>['fetch']>>[0], env: Env, executionContext?: ExecutionContext) {
      const url = new URL(request.url)
      if (env.APP_ENV !== environment || url.origin !== origin) return publicWorker.fetch(request, env as never)
      const calendarRoute = calendarOrganizerRoute(url.pathname)
      const calendarCandidate = calendarRoute ? calendarOrganizerRuntime(env) : undefined
      const calendarOrganizer = calendarRoute && calendarCandidate
        && (!('organizationId' in calendarRoute) || calendarCandidate.organizations.has(calendarRoute.organizationId))
        && (!('provider' in calendarRoute) || calendarCandidate.providers[calendarRoute.provider]) ? calendarCandidate : undefined
      const backupRoute = backupAuthorizationRoute(url.pathname)
      const backupOwnerOrganizations = backupRoute ? backupAuthorizationOrganizations(env) : undefined
      if (!workflowPath(url.pathname) && !calendarOrganizer &&
          (!backupRoute || !backupOwnerOrganizations?.has(backupRoute.organizationId))) return publicWorker.fetch(request, env as never)
      // Reject Worker subrequests: their CF-Connecting-IP is not an edge client IP.
      const ip = request.headers.get('CF-Connecting-IP')
      if (!request.cf || request.headers.has('CF-Worker') || !ip || ip.length > 64 || !/^[a-f0-9:.]+$/i.test(ip)) return unavailable()
      if (!env.AUTH_EMAIL) return unavailable()
      try {
        const defer = executionContext?.waitUntil?.bind(executionContext)
        // A request lifetime is required for scheduled verification mail.
        // Production remains unbound until its key backup and rollout gates pass.
        const password = defer ? await (environment === 'development' ? developmentPasswordRuntime(env) : productionPasswordRuntime(env)) : undefined
        const square = environment === 'development' && url.pathname.includes('/giving/connections/square/') ? developmentSquareRuntime(env) : undefined
        const stripe = environment === 'development' && url.pathname.includes('/giving/connections/stripe/') ? developmentStripeRuntime(env) : undefined
        const justGiving = environment === 'development' && url.pathname.includes('/giving/connections/justgiving/') ? developmentJustGivingRuntime(env) : undefined
        const donor = donorPath(url.pathname)
          ? donorRuntime(env, environment) : undefined
        return await createStage0Backend(env, {
          db: env.DB, email: env.AUTH_EMAIL, password, defer, square, stripe, justGiving, donor, calendarOrganizer, backupOwnerOrganizations,
          reportExplanation: reportExplanationRuntime(env, environment),
          participationAssistant: participationAssistantRuntime(env, environment),
          recognitionEmailAvailable: Boolean(recognitionEmailRuntime(env, environment)),
          volunteerEmailAvailable: Boolean(volunteerEmailRuntime(env, environment)),
        }).fetch(request, ip)
      } catch { return unavailable() }
    },
  }
}
