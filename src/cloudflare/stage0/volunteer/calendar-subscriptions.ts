import { randomSecret, secretDigest, secretPattern } from '../auth/secrets'
import { liveSessionCondition } from '../auth/sessions'
import type { CommandContext, RequestContext } from '../contracts'
import { guardedBatch } from '../db'
import { Stage0Error } from '../errors'
import { serializePlacementCalendar } from './placement-calendar'
import { subscribedPlacementNotices } from './placement-notices'

const subscriptionPath = '/api/v1/volunteer/calendar-subscription'
const tokenDigest = (token: string) => secretDigest(`ovelle-volunteer-calendar-v1:${token}`)

export async function calendarSubscriptionStatus(ctx: CommandContext) {
  const session = liveSessionCondition(ctx.principal, ctx.clock.now())
  const active = await ctx.db.prepare(`SELECT 1 FROM volunteer_calendar_subscriptions
    WHERE account_id=? AND (${session.sql})`).bind(ctx.principal.accountId, ...session.values).first()
  return { active: active !== null }
}

export async function changeCalendarSubscription(ctx: CommandContext, enabled: unknown) {
  if (typeof enabled !== 'boolean') throw new Stage0Error('invalid_input')
  const session = liveSessionCondition(ctx.principal, ctx.clock.now())
  const accountId = ctx.principal.accountId
  if (!enabled) {
    await guardedBatch(ctx, session.sql, session.values, [
      ctx.db.prepare('DELETE FROM volunteer_calendar_subscriptions WHERE account_id=?').bind(accountId),
    ])
    return { active: false }
  }

  const token = randomSecret()
  await guardedBatch(ctx, session.sql, session.values, [
    ctx.db.prepare(`INSERT INTO volunteer_calendar_subscriptions (account_id, token_digest) VALUES (?,?)
      ON CONFLICT(account_id) DO UPDATE SET token_digest=excluded.token_digest`)
      .bind(accountId, await tokenDigest(token)),
  ])
  return { active: true, url: `${ctx.config.origin}${subscriptionPath}/${token}.ics` }
}

export async function exportCalendarSubscription(ctx: RequestContext, token: string) {
  if (!secretPattern.test(token)) throw new Stage0Error('not_found')
  return serializePlacementCalendar(ctx.config.origin, await subscribedPlacementNotices(ctx, await tokenDigest(token)))
}
