import { useRef, useState, type FormEvent } from 'react'
import { Button, Select } from '@ovelle/ui'
import { IncidentReportFields, incidentOccurrenceTime } from '../../shared/IncidentReportFields'
import { browserRequestOptions } from './browser-account-client'

type Organization = { id: string; name: string; hasReviewer: boolean }
export function VolunteerIncidentReport({ csrf }: { csrf: string }) {
  const [organizations,setOrganizations]=useState<Organization[]|null>(null)
  const [org,setOrg]=useState(''),[facts,setFacts]=useState(''),[occurred,setOccurred]=useState('')
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[sent,setSent]=useState(false)
  const attempt=useRef<string|null>(null)

  async function open() {
    setBusy(true); setError('')
    try {
      const result=await fetch('/api/v1/volunteer/incidents',browserRequestOptions)
      if (!result.ok) throw new Error()
      const data=await result.json() as { organizations:Organization[] }
      setOrganizations(data.organizations)
      setOrg(data.organizations.length===1?data.organizations[0].id:'')
    } catch { setError('Reporting could not open. Refresh your shifts and try again.') }
    finally { setBusy(false) }
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    const occurredAt=incidentOccurrenceTime(occurred)
    if (!org || !facts.trim()) { setError('Choose an organization and enter what happened.'); return }
    if (occurredAt!==null && (!Number.isFinite(occurredAt)||occurredAt>Date.now())) {
      setError('Enter a complete date and time in the past, or leave it blank.'); return
    }
    const key=attempt.current??crypto.randomUUID()
    attempt.current=key
    setBusy(true);setError('')
    try {
      const response=await fetch(`/api/v1/volunteer/incidents/${encodeURIComponent(org)}`,{
        ...browserRequestOptions,method:'POST',
        headers:{'Content-Type':'application/json','X-CSRF-Token':csrf,'Idempotency-Key':key},
        body:JSON.stringify({facts,occurredAt}),
      })
      if (!response.ok) throw new Error()
      setSent(true);setFacts('');setOccurred('');attempt.current=null
    } catch { setError('The report could not be confirmed. Retry before changing the details.') }
    finally { setBusy(false) }
  }

  return <section className="desktop-approval-account" aria-label="Incident reporting">
    <h2>Incident reporting</h2>
    {(!organizations || organizations.length === 0) && <Button variant="secondary" disabled={busy} onClick={()=>void open()}>Report a concern</Button>}
    {organizations && (
      sent ? <p role="status">Your report was saved.</p>
        : !organizations.length ? <p>No organization is linked to your volunteer account. <a href="mailto:support@ovelle.org">Ask Ovelle support for help</a>.</p>
          : <form className="account-fields" onSubmit={event=>void submit(event)}>
            <Select label="Organization" value={org} options={[{value:'',label:'Choose an organization'},...organizations.map(item=>({value:item.id,label:item.name}))]}
              disabled={busy} onValueChange={value=>{attempt.current=null;setOrg(value)}}/>
            {organizations.find(item => item.id === org)?.hasReviewer === false &&
              <p>Your report will be saved for review when the organization assigns a reviewer.</p>}
            <IncidentReportFields facts={facts} occurred={occurred} locked={busy} setFacts={value=>{attempt.current=null;setFacts(value)}}
              setOccurred={value=>{attempt.current=null;setOccurred(value)}}/>
            <Button type="submit" disabled={busy}>{busy?'Sending…':'Send report'}</Button>
          </form>
    )}
    {error && <p role="alert">{error}</p>}
  </section>
}
