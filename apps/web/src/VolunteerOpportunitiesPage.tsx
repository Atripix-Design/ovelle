import { useCallback, useEffect, useRef, useState } from 'react'
import { Button, Field, LoadingBoundary, Select } from '@ovelle/ui'
import type { IntakeAnswer } from '../../shared/recruitment-intake'
import {
  applications, applyToOpportunity, formatVolunteerTime, opportunities, volunteerSession, VolunteerRequestError,
  type Application, type Opportunity,
} from './volunteer-portal-client'
import './desktop-approval.css'

const sample: Opportunity = {
  id: 'loading', title: 'Community service shift', organizationName: 'Organization', timeZone: 'UTC', startsAt: 0, endsAt: 3600000,
}
const status = { pending: 'Awaiting coordinator review', confirmed: 'Shift confirmed', closed: 'Applications closed', next_step: 'Next step from the coordinator', declined: 'Application declined' } as const

export default function VolunteerOpportunitiesPage() {
  const [rows, setRows] = useState<Opportunity[]|null>(null)
  const [responses, setResponses] = useState<Application[]>([])
  const [csrf, setCsrf] = useState<string|null>(null)
  const [selected, setSelected] = useState<Opportunity|null>(null)
  const [answers, setAnswers] = useState<IntakeAnswer[]>([])
  const [checkRequired, setCheckRequired] = useState(false)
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
    setCheckRequired(true)
    const form = selected.form
    const response = form?.fields.map((_, index) => {
      const value = answers[index]
      return typeof value === 'string' ? value.trim() || null : value ?? null
    })
    if (form?.fields.some((field, index) => field.required && response?.[index] === null)) return
    setBusy(true); setError('')
    try {
      await applyToOpportunity(csrf, selected.id, form && response ? { version: form.version, answers: response } : undefined)
      setSelected(null)
      await refresh()
    } catch (failure) {
      if (failure instanceof VolunteerRequestError && failure.status === 409) {
        setSelected(null); setAnswers([])
        await refresh()
        setError('The application questions may have changed or the listing closed. Open the opportunity again to continue.')
      } else {
        setError('Your application could not be confirmed. Check the answers and try again.')
      }
    } finally { setBusy(false) }
  }
  function answer(index: number, value: IntakeAnswer) {
    setAnswers(current => {
      const next = [...current]
      next[index] = value
      return next
    })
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
              <Button disabled={busy} variant="secondary" onClick={event => { source.current = event.currentTarget; setAnswers([]); setCheckRequired(false); setSelected(row) }}>Apply to volunteer</Button>}
          </section>)}
      </LoadingBoundary>}
      {selected && <section className="desktop-approval-account" aria-label="Volunteer application">
        <h2 ref={selectionHeading} tabIndex={-1}>Apply for {selected.title}</h2>
        <p>Your name and verified email will be shared with {selected.organizationName} so they can review your application.</p>
        <p>Your place is confirmed after a coordinator reviews your readiness and you accept an invitation.</p>
        {csrf ? <form onSubmit={event => { event.preventDefault(); void apply() }}>
          {!!selected.form?.fields.length && <p>Answers are shared with the coordinator. Share only information relevant to this shift.</p>}
          {selected.form?.fields.map((field, index) => {
            const value = answers[index]
            const missing = value === undefined || value === null || (typeof value === 'string' && !value.trim())
            const error = checkRequired && field.required && missing ? 'Answer this question to continue.' : undefined
            const label = field.required ? field.label : `${field.label} (optional)`
            if (field.kind === 'yes_no') return <Select key={index} label={label} hint={field.instructions} error={error}
              disabled={busy || loading} value={typeof value === 'boolean' ? String(value) : ''}
              options={[{ value: '', label: field.required ? 'Choose an answer' : 'No answer' }, { value: 'true', label: 'Yes' }, { value: 'false', label: 'No' }]}
              onValueChange={next => answer(index, next === '' ? null : next === 'true')}/>
            return <Field key={index} label={label} hint={field.instructions} error={error} aria-required={field.required}
              maxLength={160} disabled={busy || loading} value={typeof value === 'string' ? value : ''}
              onChange={event => answer(index, event.currentTarget.value)}/>
          })}
          <Button type="submit" disabled={busy || loading}>Submit application</Button>
        </form>
          : <><p><a href="/account/sign-in" target="_blank" rel="noopener noreferrer">Sign in</a>{' or '}
            <a href="/account/sign-in?intent=sign-up" target="_blank" rel="noopener noreferrer">Create an account</a>, then return here.</p>
            <Button disabled={loading} onClick={() => void refresh()}>Check sign-in</Button></>}
        <Button variant="quiet" disabled={busy} onClick={() => { setSelected(null); source.current?.focus() }}>Close application</Button>
      </section>}
      {responses.length > 0 && <section aria-label="My applications">
        <h2>My applications</h2>
        {responses.map(entry => <div key={entry.id}><p><strong>{entry.title}</strong> · {entry.organizationName} · {status[entry.status]}</p>{entry.message && <p>{entry.message}</p>}</div>)}
      </section>}
    </section>
  </main>
}
