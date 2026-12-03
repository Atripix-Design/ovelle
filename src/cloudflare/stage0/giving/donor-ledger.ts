import type { RequestContext } from '../contracts'
import type { SqlValue } from '../db'

export type DonationRow = {
  id: string; supporter: string; organization: string; fund: string; amount: number; currency: string
  paidAt: number; confirmationUrl: string | null; disputed: 0 | 1; refunded: number
}

/** Callers supply a bound, live account-ownership or organization-owner predicate. */
export function donorPaymentRows(ctx: RequestContext, access: { sql: string; values: SqlValue[] }) {
  return ctx.db.prepare(`SELECT p.id, a.display_name AS supporter, o.name AS organization, c.fund_name AS fund, p.amount,
    p.currency, p.paid_at AS paidAt, p.confirmation_url AS confirmationUrl,
    EXISTS(SELECT 1 FROM donor_disputes d WHERE d.stripe_account=p.stripe_account AND d.payment_id=p.id
      AND d.status NOT IN ('won','warning_closed','prevented')) AS disputed,
    min(p.amount, COALESCE((SELECT sum(r.amount) FROM donor_refunds r
      WHERE r.stripe_account=p.stripe_account AND r.payment_id=p.id AND r.status='succeeded'),0)) AS refunded
    FROM donor_payments p JOIN donor_checkouts c ON c.id=p.checkout_id JOIN organizations o ON o.id=c.organization_id
    JOIN accounts a ON a.id=c.donor_id WHERE ${access.sql} ORDER BY p.paid_at DESC,p.id DESC LIMIT 100`).bind(...access.values)
}
