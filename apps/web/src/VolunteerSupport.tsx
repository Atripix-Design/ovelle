import { useRef, useState } from 'react'
import { Button, Field, LoadingBoundary, Select } from '@ovelle/ui'
import {
  sendSupportReply, submitSupportRequest, supportRequest, supportRequests, supportStates,
  VolunteerRequestError, type SupportDetail, type SupportHome,
} from './volunteer-portal-client'

export function VolunteerSupport({ csrf }: { csrf: string }) {
  const [home, setHome] = useState<SupportHome | null>(null)
  const [detail, setDetail] = useState<SupportDetail | null>(null)
  const [placement, setPlacement] = useState('')
  const [concern, setConcern] = useState('')
  const [reply, setReply] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const retry = useRef<{ payload: string; key: string } | null>(null)

  const optionId = (item: SupportHome['placements'][number]) => JSON.stringify([item.organizationId, item.id])
  const selected = home?.placements.find(item => optionId(item) === placement)
  const finished = detail?.state === 'closed' || detail?.state === 'resolved'

  function attemptKey(data: object) {
    const payload = JSON.stringify(data)
    if (retry.current?.payload !== payload) retry.current = { payload, key: crypto.randomUUID() }
    return retry.current.key
  }
  async function run(task: () => Promise<void>) {
    if (busy) return
    setBusy(true); setError(''); setNotice('')
    try { await task() }
    catch (failure) {
      setError(failure instanceof VolunteerRequestError && failure.status === 409
        ? 'This request changed. Refresh the conversation before replying.'
        : 'Volunteer support could not complete that action. Try again.')
    } finally { setBusy(false) }
  }
  async function refreshHome() {
    const result = await supportRequests()
    setHome(result)
    setPlacement(old => result.placements.some(item => optionId(item) === old) ? old
      : result.placements[0] ? optionId(result.placements[0]) : '')
  }
  async function openRequest(id: string) {
    setDetail(await supportRequest(id))
    setReply('')
  }
  async function submit() {
    if (!selected || !concern.trim()) return
    const data = { organizationId: selected.organizationId, placementId: selected.id, concern: concern.trim() }
    await run(async () => {
      const { id } = await submitSupportRequest(csrf, attemptKey(data), data)
      await openRequest(id)
      await refreshHome()
      retry.current = null
      setConcern('')
      setNotice('Your support request was submitted.')
    })
  }
  async function send() {
    if (!detail || !reply.trim()) return
    const data = { expectedVersion: detail.version, message: reply.trim() }
    await run(async () => {
      await sendSupportReply(csrf, attemptKey({ id: detail.id, ...data }), detail.id, data)
      await openRequest(detail.id)
      await refreshHome()
      retry.current = null
      setNotice('Your reply was added.')
    })
  }

  return <section aria-labelledby="volunteer-support" className="desktop-approval-account">
    <h2 id="volunteer-support">Volunteer support</h2>
    {!home && <Button variant="secondary" disabled={busy} onClick={() => void run(refreshHome)}>Manage support requests</Button>}
    <LoadingBoundary loading={busy} label="Loading support requests">
      {home && !detail && <>
        <h3>Your requests</h3>
        {home.requests.length ? <ul>{home.requests.map(item => <li key={item.id}>
          <Button variant="quiet" onClick={() => void run(() => openRequest(item.id))}>
            {item.concern} · {item.organizationName} · {supportStates[item.state]}
          </Button>
        </li>)}</ul> : <p>You have no support requests.</p>}
        {selected ? <form onSubmit={event => { event.preventDefault(); void submit() }}>
          <h3>Ask for help</h3>
          <Select label="Confirmed placement" value={placement} onValueChange={setPlacement}
            options={home.placements.map(item => ({ value: optionId(item), label: item.organizationName + ' · ' + item.shiftTitle }))} />
          <Field label="What do you need help with?" hint="Use this for routine questions. Use the incident form for a safety concern."
            value={concern} onChange={event => setConcern(event.target.value)} required maxLength={600} />
          <Button type="submit">Submit support request</Button>
        </form> : <p>A confirmed placement is required to start a request.</p>}
      </>}
      {detail && <>
        <Button variant="quiet" onClick={() => void run(async () => { await refreshHome(); setDetail(null) })}>Back to requests</Button>
        <h3>{detail.concern}</h3>
        <p>{supportStates[detail.state]}</p>
        {detail.updates.length > 0 && <ol>{detail.updates.map(item => <li key={item.version}>
          <p>{item.actor === 'staff' ? 'Coordinator' : 'You'} · {new Date(item.createdAt).toLocaleString()}</p>
          <p>{item.message}</p>
        </li>)}</ol>}
        {!finished && <form onSubmit={event => { event.preventDefault(); void send() }}>
          <Field label="Your reply" value={reply} onChange={event => setReply(event.target.value)} required maxLength={600} />
          <Button type="submit">Send reply</Button>
        </form>}
        <Button variant="secondary" onClick={() => void run(() => openRequest(detail.id))}>Refresh conversation</Button>
      </>}
    </LoadingBoundary>
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
  </section>
}
