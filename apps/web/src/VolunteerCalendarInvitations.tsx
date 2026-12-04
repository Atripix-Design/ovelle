import { useEffect, useId, useState } from 'react'
import { Button, LoadingBoundary } from '@ovelle/ui'
import { VolunteerRequestError, changeVolunteerCalendarInvitations, volunteerCalendarInvitations, type Placement } from './volunteer-portal-client'

function CalendarInvitationPreference({ csrf, organization, name }: { csrf: string; organization: string; name: string }) {
  const heading = useId()
  const [enabled, setEnabled] = useState<boolean | null>(null)
  const [unavailable, setUnavailable] = useState(false)
  const [checking, setChecking] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState('')
  const [revision, retry] = useState(0)
  useEffect(() => {
    let current = true
    setChecking(true); setError('')
    void volunteerCalendarInvitations(organization).then(
      result => { if (current) setEnabled(result.enabled) },
      failure => {
        if (!current) return
        if (failure instanceof VolunteerRequestError && failure.status === 404) setUnavailable(true)
        else setError('Calendar invitation settings could not be loaded.')
      },
    ).finally(() => { if (current) setChecking(false) })
    return () => { current = false }
  }, [organization, revision])

  async function change() {
    if (busy || enabled === null) return
    setBusy(true); setError(''); setFeedback('')
    try {
      const result = await changeVolunteerCalendarInvitations(organization, csrf, !enabled)
      setEnabled(result.enabled)
      setFeedback(result.enabled ? 'Calendar invitations turned on.' : 'Calendar invitations turned off.')
    } catch (failure) {
      if (failure instanceof VolunteerRequestError && failure.status === 404) setUnavailable(true)
      else setError('Calendar invitation settings could not be saved. Try again.')
    } finally { setBusy(false) }
  }

  if (unavailable || (checking && enabled === null)) return null
  return <section aria-labelledby={heading} className="desktop-approval-account">
    <h2 id={heading}>Calendar invitations from {name}</h2>
    <LoadingBoundary loading={checking} label="Loading calendar invitation settings">
      <p>Choose whether to receive calendar invitations for your confirmed shifts from this organization. Your private calendar subscription is separate.</p>
      {enabled !== null && <Button className="calendar-invitation-action" variant="secondary" disabled={busy || checking} onClick={() => void change()}>
        {enabled ? 'Turn off calendar invitations' : 'Turn on calendar invitations'}
      </Button>}
      {feedback && <p role="status">{feedback}</p>}
      {error && <p role="alert">{error}</p>}
      {error && enabled === null && <Button className="calendar-invitation-action" variant="secondary" onClick={() => retry(value => value + 1)}>Retry calendar invitation settings</Button>}
    </LoadingBoundary>
  </section>
}

export function VolunteerCalendarInvitations({ csrf, placements }: { csrf: string; placements: Placement[] }) {
  const organizations = new Map<string, string>()
  for (const row of placements) if (typeof row.organizationId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(row.organizationId)) {
    organizations.set(row.organizationId, row.organizationName)
  }
  return <>{[...organizations].map(([id, name]) => <CalendarInvitationPreference key={id} organization={id} name={name} csrf={csrf}/>)}</>
}
