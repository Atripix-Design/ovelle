import { useRef, useState, type FormEvent } from 'react'
import { Button, Select } from '@ovelle/ui'
import { browserRequestOptions } from './browser-account-client'

type Accommodation = {
  id: string
  organizationName: string
  requestedAdjustment: string
  decision: 'agreed' | 'alternative' | 'declined' | null
  plan: string | null
}
type VolunteerAccommodationsData = {
  organizations: Array<{ id: string; name: string }>
  requests: Accommodation[]
}
const path = '/api/v1/volunteer/accommodations'
const outcomes = { agreed: 'Agreed', alternative: 'Alternative offered', declined: 'Declined' }

export function VolunteerAccommodations({ csrf }: { csrf: string }) {
  const [data, setData] = useState<VolunteerAccommodationsData | null>(null)
  const [organization, setOrganization] = useState('')
  const [adjustment, setAdjustment] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const attempt = useRef<string | null>(null)

  async function load() {
    const response = await fetch(path, browserRequestOptions)
    if (!response.ok) throw new Error()
    const next: VolunteerAccommodationsData = await response.json()
    setData(next)
    setOrganization(current => next.organizations.some(item => item.id === current)
      ? current : next.organizations.length === 1 ? next.organizations[0].id : '')
  }

  async function refresh() {
    setBusy(true)
    setError('')
    try { await load() }
    catch { setError('Your adjustment requests could not load. Try again.') }
    finally { setBusy(false) }
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy || !organization || !adjustment.trim()) return
    const key = attempt.current ?? crypto.randomUUID()
    attempt.current = key
    setBusy(true)
    setError('')
    setStatus('')
    try {
      const response = await fetch(`${path}/${encodeURIComponent(organization)}`, {
        ...browserRequestOptions,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf, 'Idempotency-Key': key },
        body: JSON.stringify({ adjustment }),
      })
      if (!response.ok) throw new Error()
      setAdjustment('')
      attempt.current = null
      setStatus('Your organization received your request.')
      try { await load() }
      catch { setError('Refresh to see the latest requests.') }
    } catch { setError('Your request could not be confirmed. Retry before editing it.') }
    finally { setBusy(false) }
  }

  return <section className="desktop-approval-account" aria-label="Volunteer adjustments">
    <h2>Accessibility</h2>
    <Button variant="secondary" disabled={busy} onClick={() => void refresh()}>
      {data ? 'Refresh adjustment requests' : 'Volunteer adjustments'}
    </Button>
    {data && <>
      {data.organizations.length > 0 && <form className="account-fields" onSubmit={event => void submit(event)}>
        <Select label="Organization for the adjustment" value={organization}
          options={[{ value: '', label: 'Choose an organization' }, ...data.organizations.map(item => ({ value: item.id, label: item.name }))]}
          disabled={busy} onValueChange={value => { setOrganization(value); attempt.current = null }}/>
        <label>Practical adjustment
          <textarea rows={3} value={adjustment} maxLength={1200} disabled={busy} onChange={event => {
            setAdjustment(event.target.value)
            attempt.current = null
          }}/>
        </label>
        <p>Describe what would help you participate. Keep medical details out of your request.</p>
        <Button type="submit" disabled={busy || !organization || !adjustment.trim()}>Send adjustment request</Button>
      </form>}
      {data.requests.length === 0 ? <p>You have no adjustment requests.</p> : <ul>
        {data.requests.map(item => <li key={item.id}>
          <h3>{item.organizationName} · {item.decision ? outcomes[item.decision] : 'Awaiting review'}</h3>
          <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{item.requestedAdjustment}</p>
          {item.plan && <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{item.plan}</p>}
        </li>)}
      </ul>}
    </>}
    {status && <p role="status">{status}</p>}
    {error && <p role="alert">{error}</p>}
  </section>
}
