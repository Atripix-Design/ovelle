import { useEffect, useState } from 'react'
import { Button, LoadingBoundary } from '@ovelle/ui'
import { formatHours } from './WorkspaceRecords'
import type { Scope } from './WorkspaceRecords'

const status = {
  queued: 'Queued', sending: 'Sending', retry: 'Waiting to retry', accepted: 'Accepted by email service',
  failed: 'Delivery failed', unknown: 'Delivery could not be confirmed', skipped: 'No longer eligible when delivery was checked',
} as const
type Recognition = {
  available: boolean; approvedMinutes: number; optedIn: boolean
  milestones: { hours: number; state: keyof typeof status | null }[]
}

export function VolunteerRecognition({ personId, scope, request }: {
  personId: string; scope: Scope; request: (input: unknown) => Promise<unknown>
}) {
  const [data, setData] = useState<Recognition | null>(null)
  const [pending, setPending] = useState<number | null>(null)
  const [error, setError] = useState('')
  const { organizationId, programId, locationId } = scope

  useEffect(() => {
    let current = true
    request({ operation: 'volunteerRecognition', organizationId, programId, locationId, personId }).then(value => {
      if (current) setData(value as Recognition)
    }).catch(() => undefined)
    return () => { current = false }
  }, [request, organizationId, programId, locationId, personId])

  async function queue(hours: number) {
    setPending(hours)
    setError('')
    try { setData(await request({ operation: 'queueVolunteerRecognition', ...scope, personId, hours, idempotencyKey: crypto.randomUUID() }) as Recognition) }
    catch { setError('The thank-you could not be queued. Reopen this profile to check eligibility and delivery status.') }
    finally { setPending(null) }
  }

  if (!data || (!data.available && !data.milestones.some(milestone => milestone.state))) return null
  return <section className="workspace-panel" aria-label="Volunteer recognition">
    <div className="workspace-panel-head"><h3>Recognition</h3></div>
    <p className="workspace-section-empty">{formatHours(data.approvedMinutes)} approved in this organization.</p>
    <LoadingBoundary loading={pending !== null} label="Queueing private thank-you">
      {!data.optedIn && <p className="workspace-section-empty">This volunteer has no verified account opted in to appreciation email.</p>}
      <ul className="workspace-record-list">
        {data.milestones.map(({ hours, state }) => <li key={hours} className="workspace-section-empty">
          <strong>{hours} approved hours</strong>
          {state ? <p role="status">{status[state]}</p> : data.approvedMinutes < hours * 60 ? <p>Milestone not reached</p> :
            <Button variant="secondary" size="compact" disabled={!data.available || !data.optedIn || pending !== null}
              onClick={() => void queue(hours)} aria-label={`Queue private thank-you for ${hours} approved hours`}>Queue private thank-you</Button>}
        </li>)}
      </ul>
    </LoadingBoundary>
    {error && <p role="alert" className="workspace-section-empty">{error}</p>}
  </section>
}
