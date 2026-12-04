import type { D1Database } from '@cloudflare/workers-types'
import { randomSecret } from '../auth/secrets'
import type { CommandContext } from '../contracts'

const hour = 60 * 60 * 1000
const reminderLead = 24 * hour
const reminderCatchUp = hour

// Reissuing a link for the same recipient keeps their email reference usable
// without placing a second message in the outbox.
export function prepareWaitlistOfferEmail(ctx: CommandContext, invitationId: string, email: string, now: number) {
  return ctx.db.prepare(`INSERT INTO volunteer_scheduled_email_outbox(
    organization_id,invitation_id,offer_reference,recipient_account_id,preference_id,kind,event_key,shift_title,service_starts_at,
    created_at,updated_at,next_attempt_at
  )
  SELECT i.organization_id,i.id,?,recipient.account_id,recipient.preference_id,'waitlist_offer',link.offer_id,o.title,o.starts_at,?,?,?
  FROM volunteer_portal_invitations i
  JOIN volunteer_replacement_links link ON link.invitation_id=i.id AND link.organization_id=i.organization_id
  JOIN volunteer_occurrences o ON o.organization_id=i.organization_id AND o.id=i.occurrence_id
  JOIN volunteer_email_recipients recipient ON recipient.recipient_email=?
  WHERE i.id=?
  ON CONFLICT(organization_id,event_key,recipient_account_id) WHERE kind='waitlist_offer'
  DO UPDATE SET invitation_id=excluded.invitation_id`).bind(randomSecret(), now, now, now, email, invitationId)
}

// A reminder is due 24 hours in advance. The one-hour catch-up window avoids
// issuing a backlog when a new rollout or scheduler pause ends.
export async function queuePlacementReminders(db: D1Database, now: number, limit: number) {
  await db.prepare(`INSERT INTO volunteer_scheduled_email_outbox(
    organization_id,assignment_id,recipient_account_id,preference_id,kind,event_key,shift_title,service_starts_at,
    created_at,updated_at,next_attempt_at
  )
  SELECT o.organization_id,a.id,recipient.account_id,recipient.preference_id,'shift_reminder',
    CAST(n.sequence AS TEXT),o.title,o.starts_at,?,?,?
  FROM volunteer_occurrences o
  JOIN volunteer_assignments a ON a.organization_id=o.organization_id AND a.occurrence_id=o.id AND a.status='confirmed'
  JOIN volunteer_portal_invitations i ON i.organization_id=a.organization_id AND i.assignment_id=a.id
  JOIN volunteer_email_recipients recipient ON recipient.account_id=i.account_id
  JOIN volunteer_email_preferences p ON p.preference_id=recipient.preference_id
  JOIN volunteer_placement_notices n ON n.organization_id=a.organization_id AND n.assignment_id=a.id
    AND n.sequence=(SELECT MAX(latest.sequence) FROM volunteer_placement_notices latest
      WHERE latest.organization_id=a.organization_id AND latest.assignment_id=a.id)
  WHERE o.status='published' AND o.starts_at BETWEEN ? AND ?
    AND n.kind<>'canceled' AND n.starts_at=o.starts_at AND n.title=o.title
    AND n.occurred_at<=o.starts_at-? AND p.opted_in_at<=o.starts_at-?
    AND NOT EXISTS(SELECT 1 FROM volunteer_scheduled_email_outbox x WHERE x.organization_id=a.organization_id
      AND x.assignment_id=a.id AND x.kind='shift_reminder' AND (
        x.event_key=CAST(n.sequence AS TEXT)
        OR (x.service_starts_at=o.starts_at AND x.state IN ('sending','accepted','unknown'))
      ))
  ORDER BY o.starts_at,o.organization_id,o.id,a.id LIMIT ?
  ON CONFLICT(organization_id,assignment_id,kind,event_key) WHERE kind='shift_reminder' DO NOTHING`).bind(
    now, now, now, now + reminderLead - reminderCatchUp, now + reminderLead, reminderLead, reminderLead, limit,
  ).run()
}
