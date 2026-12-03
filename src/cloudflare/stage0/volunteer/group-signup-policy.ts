import { accessPredicate } from '../access/policy'
import type { CommandContext, Principal, RequestContext } from '../contracts'
import { Bindings, guardedBatch } from '../db'
import { exactObject } from '../domain/input'
import { Stage0Error } from '../errors'

type Policy = { cutoffMinutes: number; version: number }
const organizationScope = { kind: 'organization' } as const

/** The caller supplies a trusted SQL reference, never a request field. */
export function configuredGroupCutoff(organization: string) {
  return `COALESCE((SELECT policy.cutoff_minutes FROM organization_group_signup_policies policy
    WHERE policy.organization_id=${organization}),0)`
}

export async function readGroupSignupPolicy(ctx: RequestContext, principal: Principal, organizationId: string) {
  const b = new Bindings(), now = ctx.clock.now()
  const read = accessPredicate(b, principal, organizationId, 'organization.read', organizationScope, now)
  const update = accessPredicate(b, principal, organizationId, 'organization.update', organizationScope, now)
  const policy = await ctx.db.prepare(`SELECT COALESCE(p.cutoff_minutes,0) AS cutoffMinutes,
    COALESCE(p.version,0) AS version, (${update}) AS canEdit
    FROM organizations org LEFT JOIN organization_group_signup_policies p ON p.organization_id=org.id
    WHERE org.id=${b.add(organizationId)} AND (${read})`).bind(...b.values).first<Policy & { canEdit: number }>()
  if (!policy) throw new Stage0Error('not_found')
  return { ...policy, canEdit: policy.canEdit === 1 }
}

export async function updateGroupSignupPolicy(ctx: CommandContext, organizationId: string, value: unknown): Promise<Policy> {
  const { cutoffMinutes, expectedVersion } = exactObject(value, ['cutoffMinutes', 'expectedVersion'], true)
  if (typeof cutoffMinutes !== 'number' || !Number.isInteger(cutoffMinutes) || cutoffMinutes < 0 || cutoffMinutes > 10080
    || typeof expectedVersion !== 'number' || !Number.isSafeInteger(expectedVersion) || expectedVersion < 0
    || !/^[A-Za-z0-9_-]{16,128}$/.test(ctx.idempotencyKey)) throw new Stage0Error('invalid_input')
  const current = await readGroupSignupPolicy(ctx, ctx.principal, organizationId)
  if (!current.canEdit) throw new Stage0Error('forbidden')
  const replay = async () => {
    const b = new Bindings()
    const authorized = accessPredicate(b, ctx.principal, organizationId, 'organization.update', organizationScope, ctx.clock.now())
    const existing = await ctx.db.prepare(`SELECT cutoff_minutes AS cutoffMinutes, version FROM organization_group_signup_policy_events
      WHERE organization_id=${b.add(organizationId)} AND actor_account_id=${b.add(ctx.principal.accountId)}
        AND idempotency_key=${b.add(ctx.idempotencyKey)} AND (${authorized})`).bind(...b.values).first<Policy>()
    if (existing && (existing.version !== expectedVersion + 1 || existing.cutoffMinutes !== cutoffMinutes)) throw new Stage0Error('conflict')
    return existing
  }
  const existing = await replay()
  if (existing) return existing
  if (current.version !== expectedVersion || current.cutoffMinutes === cutoffMinutes) throw new Stage0Error('conflict')

  const version = expectedVersion + 1, now = ctx.clock.now(), b = new Bindings()
  const allowed = accessPredicate(b, ctx.principal, organizationId, 'organization.update', organizationScope, now)
  const guard = `(${allowed}) AND COALESCE((SELECT version FROM organization_group_signup_policies
    WHERE organization_id=${b.add(organizationId)}),0)=${b.add(expectedVersion)}`
  try {
    await guardedBatch(ctx, guard, b.values, [
      ctx.db.prepare(`INSERT INTO organization_group_signup_policies(organization_id,cutoff_minutes,version) VALUES(?,?,?)
        ON CONFLICT(organization_id) DO UPDATE SET cutoff_minutes=excluded.cutoff_minutes,version=excluded.version`)
        .bind(organizationId, cutoffMinutes, version),
      ctx.db.prepare(`INSERT INTO organization_group_signup_policy_events VALUES(?,?,?,?,?,?,?,?,?)`)
        .bind(organizationId, version, current.cutoffMinutes, cutoffMinutes, ctx.principal.accountId, ctx.principal.sessionId, ctx.requestId, ctx.idempotencyKey, now),
    ])
  } catch (error) {
    if (error instanceof Stage0Error && error.code === 'conflict') {
      const saved = await replay()
      if (saved) return saved
    }
    throw error
  }
  return { cutoffMinutes, version }
}
