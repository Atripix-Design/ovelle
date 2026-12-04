import { useState } from 'react'
import { Button, DatePicker, Field, Select } from '@ovelle/ui'
import {
  ownAvailability, saveAvailability, VolunteerRequestError,
  type AvailabilitySettings, type LocalHours, type OrganizationAvailability,
} from './volunteer-portal-client'

const weekdays = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday']
  .map((label, index) => ({ value: String(index), label }))
const maxEntries = 14
const businessHours = { start: 540, end: 1020 }

function clockLabel(value: number) {
  const hours = String(Math.floor(value / 60)).padStart(2, '0')
  return `${hours}:${String(value % 60).padStart(2, '0')}`
}
function timeOptions(value: number, end: boolean) {
  const minutes = Array.from({ length: 97 }, (_, index) => index * 15)
  if (!minutes.includes(value)) minutes.push(value)
  return minutes.filter(minute => end ? minute > 0 : minute < 1440)
    .sort((left, right) => left - right).map(minute => ({ value: String(minute), label: clockLabel(minute) }))
}

function HoursFields({ label, value, onChange, disabled }: {
  label: string; value: LocalHours; onChange: (hours: LocalHours) => void; disabled: boolean;
}) {
  return <>
    <Select label={`${label} start`} value={String(value.start)} options={timeOptions(value.start, false)}
      onValueChange={start => onChange({ ...value, start: Number(start) })} disabled={disabled}/>
    <Select label={`${label} end`} value={String(value.end)} options={timeOptions(value.end, true)}
      onValueChange={end => onChange({ ...value, end: Number(end) })} disabled={disabled}/>
  </>
}

function initialSettings(): AvailabilitySettings {
  return { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, weekly: [], overrides: [] }
}

export default function VolunteerAvailability({ csrf }: { csrf: string }) {
  const [organizations, setOrganizations] = useState<OrganizationAvailability[] | null>(null)
  const [selectedId, select] = useState('')
  const [draft, setDraft] = useState<AvailabilitySettings>(initialSettings)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [truncated, setTruncated] = useState(false)
  const selected = organizations?.find(item => item.organizationId === selectedId)
  function choose(next?: OrganizationAvailability) {
    select(next?.organizationId ?? '')
    setDraft(next?.settings ?? initialSettings())
    setError(''); setNotice('')
  }
  async function reload() {
    setBusy(true); setError('')
    try {
      const result = await ownAvailability()
      setOrganizations(result.organizations)
      setTruncated(result.truncated)
      choose(result.organizations.find(item => item.organizationId === selectedId) ?? result.organizations[0])
    } catch { setError('Availability could not load. Try again.') }
    finally { setBusy(false) }
  }
  function changeWeekly(index: number, hours: AvailabilitySettings['weekly'][number] | null) {
    setDraft(previous => ({ ...previous, weekly: hours
      ? previous.weekly.map((window, position) => position === index ? hours : window)
      : previous.weekly.filter((_, position) => position !== index) }))
  }
  function changeOverride(index: number, override: AvailabilitySettings['overrides'][number] | null) {
    setDraft(previous => ({ ...previous, overrides: override
      ? previous.overrides.map((item, position) => position === index ? override : item)
      : previous.overrides.filter((_, position) => position !== index) }))
  }
  async function save(settings: AvailabilitySettings | null) {
    if (!selected || busy) return
    setNotice(''); setError('')
    if (settings) {
      try { new Intl.DateTimeFormat('en-US', { timeZone: settings.timeZone }) }
      catch { setError('Enter a time zone such as America/New_York.'); return }
      if (settings.weekly.some(window => window.start >= window.end) ||
        settings.overrides.some(override => !override.date || override.hours && override.hours.start >= override.hours.end)) {
        setError('Choose a date for every exception and make each end time later than its start.'); return
      }
    }
    setBusy(true)
    try {
      const result = await saveAvailability(csrf, { organizationId: selected.organizationId, revision: selected.revision, settings })
      setOrganizations(previous => previous?.map(item => item.organizationId === selected.organizationId ? { ...item, ...result } : item) ?? null)
      setDraft(result.settings ?? initialSettings())
      setNotice(settings ? 'Availability saved.' : 'Availability is no longer shared.')
    } catch (failure) {
      setError(failure instanceof VolunteerRequestError && failure.status === 409
        ? 'Refresh availability before saving. Your saved preference or roster access has changed.'
        : failure instanceof VolunteerRequestError && failure.status === 400
          ? 'Check for overlapping weekly windows, duplicate dates, or an invalid time zone.'
          : 'Availability could not be saved. Try again.')
    } finally { setBusy(false) }
  }
  return <section aria-labelledby="volunteer-availability" className="desktop-approval-account">
    <h2 id="volunteer-availability">Availability</h2>
    {!organizations && <Button variant="secondary" disabled={busy} onClick={() => void reload()}>
      {busy ? 'Loading availability…' : 'Manage availability'}
    </Button>}
    {organizations?.length === 0 && <p>Confirm a shift with a coordinator before sharing availability.</p>}
    {truncated && <p>Showing the first 100 organizations.</p>}
    {selected && <form onSubmit={event => { event.preventDefault(); void save(draft) }}>
      <p>Coordinators see whether a shift fits your hours. Changing availability leaves confirmed shifts in place.</p>
      {organizations && organizations.length > 1
        ? <Select label="Organization" value={selectedId} disabled={busy}
          onValueChange={id => choose(organizations.find(item => item.organizationId === id))}
          options={organizations.map(item => ({ value: item.organizationId, label: item.organizationName }))}/>
        : <p>{selected.organizationName}</p>}
      <Field label="Availability time zone" hint="Use a time zone name such as America/New_York." required maxLength={100}
        value={draft.timeZone} disabled={busy} onChange={event => {
          setDraft(previous => ({ ...previous, timeZone: event.target.value }))
        }}/>
      <h3>Weekly hours</h3>
      <p>Days without a window are outside your shared availability.</p>
      {draft.weekly.map((window, index) => <div role="group" aria-label={`Weekly window ${index + 1}`} key={index}>
        <Select label={`Weekday ${index + 1}`} options={weekdays} value={String(window.weekday)} disabled={busy}
          onValueChange={weekday => changeWeekly(index, { ...window, weekday: Number(weekday) })}/>
        <HoursFields label={`Weekly window ${index + 1}`} value={window} disabled={busy}
          onChange={hours => changeWeekly(index, { ...window, ...hours })}/>
        <Button variant="secondary" type="button" disabled={busy} onClick={() => changeWeekly(index, null)}>Remove weekly window {index + 1}</Button>
      </div>)}
      <Button variant="secondary" type="button" disabled={busy || draft.weekly.length >= maxEntries}
        onClick={() => setDraft(previous => ({ ...previous, weekly: [...previous.weekly, { weekday: 1, ...businessHours }] }))}>Add weekly window</Button>
      <h3>Date exceptions</h3>
      <p>An exception replaces the weekly hours for that date.</p>
      {draft.overrides.map((override, index) => <div role="group" aria-label={`Date exception ${index + 1}`} key={index}>
        <DatePicker label={`Exception date ${index + 1}`} value={override.date} required disabled={busy}
          onValueChange={date => changeOverride(index, { ...override, date })}/>
        <Select label={`Exception hours ${index + 1}`} value={override.hours ? 'window' : 'closed'} disabled={busy}
          options={[{ value: 'closed', label: 'Unavailable all day' }, { value: 'window', label: 'Available during a different window' }]}
          onValueChange={kind => changeOverride(index, { ...override, hours: kind === 'window' ? businessHours : null })}/>
        {override.hours && <HoursFields label={`Exception window ${index + 1}`} value={override.hours} disabled={busy}
          onChange={hours => changeOverride(index, { ...override, hours })}/>}
        <Button variant="secondary" type="button" disabled={busy} onClick={() => changeOverride(index, null)}>Remove exception {index + 1}</Button>
      </div>)}
      <Button variant="secondary" type="button" disabled={busy || draft.overrides.length >= maxEntries}
        onClick={() => setDraft(previous => ({ ...previous, overrides: [...previous.overrides, { date: '', hours: null }] }))}>Add date exception</Button>
      <div className="desktop-approval-actions">
        <Button type="submit" disabled={busy}>Save availability</Button>
        {selected.settings && <Button variant="secondary" type="button" disabled={busy} onClick={() => void save(null)}>Stop sharing availability</Button>}
      </div>
    </form>}
    {organizations && <Button variant="secondary" disabled={busy} onClick={() => void reload()}>Refresh availability</Button>}
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
  </section>
}
