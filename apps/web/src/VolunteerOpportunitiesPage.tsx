import { useCallback, useEffect, useRef, useState } from 'react'
import { Button, LoadingBoundary } from '@ovelle/ui'
import {
  applications, applyToOpportunity, formatVolunteerTime, opportunities, volunteerSession,
  type Application, type Opportunity,
} from './volunteer-portal-client'
import './desktop-approval.css'

const sample: Opportunity = {
  id: 'loading', title: 'Community service shift', organizationName: 'Organization', timeZone: 'UTC', startsAt: 0, endsAt: 3600000,
}
const status = { pending: 'Awaiting coordinator review', confirmed: 'Shift confirmed', closed: 'Applications closed' } as const

export default function VolunteerOpportunitiesPage() {
  const [rows, setRows] = useState<Opportunity[]|null>(null)
  const [responses, setResponses] = useState<Application[]>([])
  const [csrf, setCsrf] = useState<string|null>(null)
  const [selected, setSelected] = useState<Opportunity|null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [accountError, setAccountError] = useState(false)
  const source = useRef<HTMLButtonElement|null>(null)
  const selectionHeading = useRef<HTMLHeadingElement|null>(null)
  useEffect(() => { if (selected) selectionHeading.current?.focus() }, [selected])
  const load = useCallback(async () => {
    await Promise.all([
      opportunities().then(value => setRows(value.opportunities)).catch(() => {
        setRows(null); setError('Volunteer opportunities could not load. Try again in a moment.')
      }),
      volunteerSession().then(async token => {
        setCsrf(token)
        setResponses(token ? (await applications()).applications : [])
        setAccountError(false)
      }).catch(() => {
        setCsrf(null); setResponses([]); setAccountError(true)
      }),
    ])
    setLoading(false)
  }, [])
  useEffect(() => { void load() }, [load])
  function refresh() {
    setLoading(true); setError('')
    return load()
  }
  async function apply() {
    if (!csrf || !selected || busy) return
    setBusy(true); setError('')
    try {
      await applyToOpportunity(csrf, selected.id)
      setSelected(null)
      await refresh()
    } catch {
      setError('Your application could not be confirmed. Refresh to check whether the listing is still open.')
    } finally { setBusy(false) }
  }
  return <main className="desktop-approval signin-page">
    <div className="desktop-approval-brand">ovelle</div>
    <section className="desktop-approval-card" aria-labelledby="find-shifts">
      <h1 id="find-shifts">Volunteer opportunities</h1>
      <p><a href="/volunteer">My volunteer shifts</a></p>
      {error && <p role="alert">{error}</p>}
      {accountError && <p role="status">Account sign-in is currently unavailable.</p>}
      <Button variant="secondary" disabled={loading || busy} onClick={() => void refresh()}>Refresh opportunities</Button>
      {(loading || rows) && <LoadingBoundary loading={loading} label="Loading opportunities">
        {rows?.length === 0 ? <p>No volunteer opportunities are open right now.</p> : (rows ?? [sample]).map(row =>
          <section className="desktop-approval-account" key={row.id} aria-label={row.title}>
            <h2>{row.title}</h2><p>{row.organizationName}</p>
            <p>{formatVolunteerTime(row.startsAt, row.timeZone)} – {formatVolunteerTime(row.endsAt, row.timeZone)} ({row.timeZone})</p>
            {responses.some(item => item.id === row.id) ? <p>Application submitted</p> :
              <Button disabled={busy} variant="secondary" onClick={event => { source.current = event.currentTarget; setSelected(row) }}>Apply to volunteer</Button>}
          </section>)}
      </LoadingBoundary>}
      {selected && <section className="desktop-approval-account" aria-label="Volunteer application">
        <h2 ref={selectionHeading} tabIndex={-1}>Apply for {selected.title}</h2>
        <p>Your name and verified email will be shared with {selected.organizationName} so they can review your application.</p>
        <p>Your place is confirmed after a coordinator reviews your readiness and you accept an invitation.</p>
        {csrf ? <Button disabled={busy || loading} onClick={() => void apply()}>Submit application</Button>
          : <><p><a href="/account/sign-in" target="_blank" rel="noopener noreferrer">Sign in</a>{' or '}
            <a href="/account/sign-in?intent=sign-up" target="_blank" rel="noopener noreferrer">Create an account</a>, then return here.</p>
            <Button disabled={loading} onClick={() => void refresh()}>Check sign-in</Button></>}
        <Button variant="quiet" disabled={busy} onClick={() => { setSelected(null); source.current?.focus() }}>Close application</Button>
      </section>}
      {responses.length > 0 && <section aria-label="My applications">
        <h2>My applications</h2>
        {responses.map(entry => <p key={entry.id}><strong>{entry.title}</strong> · {entry.organizationName} · {status[entry.status]}</p>)}
      </section>}
    </section>
  </main>
}
