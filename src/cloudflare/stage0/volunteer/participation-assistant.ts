import type { Principal, RequestContext } from '../contracts'
import { Bindings } from '../db'
import { Stage0Error } from '../errors'
import { chooseParticipationPriority, type ReportExplanationProvider } from './participation-explanation'
import { participationScopePredicate, readParticipationTotals } from './participation-report'

const monthlyTurnLimit = 2_000
export interface ParticipationAssistantProvider extends ReportExplanationProvider {
  allowsOrganization: (organizationId: string) => boolean
}

type DatesAndScope = { programId: string; locationId: string; from: string; until: string }

/** SQLite serializes the guarded insert with the count. A duplicate request or
 * exhausted month cannot create another reservation, including under concurrency. */
async function reserveTurn(ctx: RequestContext, principal: Principal, organizationId: string,
  input: DatesAndScope, requestKey: string): Promise<boolean> {
  const now = ctx.clock.now()
  const month = new Date(now).toISOString().slice(0, 7)
  const b = new Bindings()
  const org = b.add(organizationId)
  const period = b.add(month)
  const allowed = participationScopePredicate(b, principal, organizationId, input, now)
  const reservation = await ctx.db.prepare(`
    INSERT INTO participation_assistant_turns(organization_id, account_id, month_utc, request_key)
    SELECT ${org}, ${b.add(principal.accountId)}, ${period}, ${b.add(requestKey)}
    WHERE (${allowed}) AND (
      SELECT count(*) FROM participation_assistant_turns WHERE organization_id=${org} AND month_utc=${period}
    ) < ${b.add(monthlyTurnLimit)}
    ON CONFLICT(organization_id, account_id, request_key) DO NOTHING
    RETURNING request_key
  `).bind(...b.values).first<string>('request_key')
  return reservation !== null
}

/** Read-only product workflow. The optional provider receives the same three
 * signals as the existing report explanation, with a separate opt-in and
 * allowance. An issued reservation is retained even if the provider fails or
 * the response is lost. A replay can still produce a rules answer. */
export async function askParticipationAssistant(ctx: RequestContext, principal: Principal, organizationId: string,
  input: DatesAndScope, question: unknown, requestKey: string, provider?: ParticipationAssistantProvider) {
  if (question !== 'attendance' && question !== 'follow-up' && question !== 'prioritize') {
    throw new Stage0Error('invalid_input')
  }
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(requestKey)) throw new Stage0Error('invalid_input')

  const totals = await readParticipationTotals(ctx, principal, organizationId, input)
  if (question === 'attendance') {
    const { shifts, confirmed, attended, approvedMinutes } = totals
    return { kind: 'attendance' as const, shifts, confirmed, attended, approvedMinutes }
  }

  const managed = question === 'prioritize' && provider?.allowsOrganization(organizationId) ? {
    admit: async (actor: string, signal: AbortSignal) => await provider.admit(actor, signal) && !signal.aborted &&
      await reserveTurn(ctx, principal, organizationId, input, requestKey),
    choose: provider.choose,
  } : undefined
  return { kind: 'follow-up' as const, ...await chooseParticipationPriority(totals, principal.accountId, managed) }
}
