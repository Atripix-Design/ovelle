import { useState } from 'react'
import type { ReactNode } from 'react'
import { Button, EmptyState, Field, LoadingBoundary, RecordRow, SegmentedControl, workspaceIcons } from '@ovelle/ui'
import pantryImage from './assets/pantry.jpg'
import type { WorkspaceView } from './WorkspaceNavigation'

export type Scope = { organizationId: string; programId: string; locationId: string }
export type Shift = { id: string; title: string; startsAt: number; endsAt: number; assigned: number; capacity: number; held: number; status: string; seriesId?: string | null; canEdit?: number; canMove?: number }
export type Volunteer = { id: string; displayName: string }
export type EventDraft = { id: string; title: string; address: string; description: string; banner: string | null }
export type ServiceRecord = { submissionId: string; personId: string; name: string; title: string; role: string; approvedMinutes: number; approvedAt: number }
export type TodayData = { shifts: Shift[] | null; pending: number | null; hoursPartial: boolean }

const day = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' })
const month = new Intl.DateTimeFormat(undefined, { month: 'short' })
const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
export function formatHours(minutes: number) {
  const rounded = Math.round(minutes)
  return [Math.floor(rounded / 60) ? `${Math.floor(rounded / 60)} h` : '', rounded % 60 ? `${rounded % 60} min` : ''].filter(Boolean).join(' ') || '0 min'
}

export function Initials({ name }: { name: string }) {
  const initials = name.trim().split(/\s+/).slice(0, 2).map(part => Array.from(part)[0]).join('').toLocaleUpperCase()
  return <span className="workspace-initials" aria-hidden="true">{initials}</span>
}

export function EventDraftCard({ event, onSchedule }: { event: EventDraft; onSchedule: () => void }) {
  return <section className="onboarding-event-card workspace-event-feature">
    <img src={event.banner || pantryImage} alt="" />
    <div className="workspace-event-copy">
      <span className="workspace-state" data-state="draft">Event draft</span>
      <h2>{event.title}</h2>
      <p>{event.address}</p>
      {event.description && <p>{event.description}</p>}
      <Button size="compact" onClick={onSchedule} aria-haspopup="dialog">Add date and time</Button>
    </div>
  </section>
}

export function ShiftRows({ entries, onOpen, activeId, editInPlace, renderDetails }: {
  entries: readonly Shift[]; onOpen: (item: Shift, anchor: HTMLButtonElement) => void; activeId?: string; editInPlace?: boolean; renderDetails?: (item: Shift) => ReactNode
}) {
  return <ul className="workspace-record-list" aria-label="Scheduled shifts">
    {entries.map(item => {
      const date = new Date(item.startsAt)
      const draft = item.status === 'draft'
      const used = item.assigned + item.held
      return <li key={item.id}>
        <RecordRow title={item.title} onOpen={event => onOpen(item, event.currentTarget)}
          openButtonProps={editInPlace ? { 'aria-haspopup': 'dialog', 'aria-expanded': activeId === item.id } : renderDetails ? { 'aria-expanded': activeId === item.id } : undefined}
          leading={<time className="workspace-date-block" dateTime={date.toISOString()} aria-label={day.format(date)}><strong>{date.getDate()}</strong>{month.format(date)}</time>}
          subtitle={<>{day.format(date)} · {time.format(date)}</>}
          details={draft ? <span className="workspace-state" data-state="draft">Draft</span> : <div className="workspace-capacity">
            <span>{item.assigned} / {item.capacity} filled{item.held > 0 && ` · ${item.held} held`}</span>
            {item.capacity > 0 && <meter min={0} max={item.capacity} value={Math.min(used, item.capacity)} aria-label="Filled and held places" />}
          </div>}
        />
        {renderDetails && activeId === item.id && renderDetails(item)}
      </li>
    })}
  </ul>
}

export function WorkspaceToday({ data, scoped, event, navigate, openShift, createShift, scheduleEvent, locationName, banner, context, scopeSetup }: {
  data: TodayData | null; scoped: boolean; event: EventDraft | null; navigate: (view: WorkspaceView) => void
  openShift: (item: Shift) => void; createShift: () => void; scheduleEvent: () => void
  locationName: string; banner?: string | null; context: ReactNode; scopeSetup: ReactNode
}) {
  const [next, ...agenda] = data?.shifts?.slice(0, 5) ?? []
  const openSeats = next ? Math.max(0, next.capacity - next.assigned - next.held) : 0
  return <>
    <div className="workspace-today-context">
      <p className="workspace-today-date">{day.format(new Date())}</p>
      {context}
    </div>
    {scopeSetup}
    <LoadingBoundary loading={scoped && !data} label="Loading workspace overview">
      <div className="workspace-today">
        <div className="workspace-today-primary">
          {event && !next && <EventDraftCard event={event} onSchedule={scheduleEvent} />}
          {next && <section className="workspace-panel workspace-event-feature">
            <img src={banner || pantryImage} alt="" />
            <div className="workspace-event-copy">
              <h2>{next.title}</h2>
              <p>{day.format(next.startsAt)} · {time.formatRange(next.startsAt, next.endsAt)}</p>
              <p>{locationName}</p><p>{next.assigned} of {next.capacity} assigned</p>
              <Button onClick={() => openShift(next)}>Open roster</Button>
            </div>
          </section>}
          <section className="workspace-panel">
            <div className="workspace-panel-head"><h2>Agenda</h2><Button size="compact" variant="quiet" onClick={() => navigate('schedule')}>Open calendar</Button></div>
            {agenda.length ? <ShiftRows entries={agenda} onOpen={item => openShift(item)} />
              : <div className="workspace-section-empty"><p>{!scoped ? 'Choose a program and service location to view shifts.' : data && !data.shifts ? 'Schedule could not be loaded.' : next ? 'No other upcoming shifts in this view.' : 'No upcoming published shifts.'}</p>
                {scoped && !event && !next && <Button variant="secondary" size="compact" onClick={createShift}>New shift</Button>}</div>}
          </section>
        </div>
        <section className="workspace-panel workspace-today-queue">
          <div className="workspace-panel-head"><h2>Tasks</h2></div>
          <ul className="workspace-record-list">
            {event && next && <li><RecordRow title="Schedule event draft" subtitle={event.title} leading={<WorkspaceRecordIcon icon={workspaceIcons.schedule} />} onOpen={scheduleEvent} /></li>}
            {next && <li><RecordRow title={openSeats ? `Fill ${openSeats} ${openSeats === 1 ? 'opening' : 'openings'}` : 'Review coverage'} subtitle={next.title}
              leading={<WorkspaceRecordIcon icon={workspaceIcons.schedule} />} onOpen={() => openShift(next)} /></li>}
            <li><RecordRow title={data?.pending ? `Review ${data.hoursPartial ? 'submitted hours' : `${data.pending} ${data.pending === 1 ? 'submission' : 'submissions'}`}` : 'Service hours'}
              onOpen={() => navigate('hours')} leading={<WorkspaceRecordIcon icon={workspaceIcons.hours} />}
              subtitle={data?.pending == null ? (scoped ? 'Review queue unavailable' : 'Choose a program and service location') : data.hoursPartial ? 'Additional submissions may be available.' : data.pending === 0 ? 'No submissions pending' : undefined} /></li>
          </ul>
        </section>
      </div>
    </LoadingBoundary>
  </>
}

export function WorkspaceRecordIcon({ icon }: { icon: string }) {
  return <span aria-hidden="true" className="workspace-record-icon" style={{ maskImage: `url("${icon}")` }} />
}

export function VolunteerDirectory({ volunteers, onOpen, onMore, truncated, context, scoped, loading }: {
  volunteers: Volunteer[]; context: ReactNode; scoped: boolean; loading: boolean
  onOpen: (person: Volunteer) => void; truncated: boolean; onMore: () => void
}) {
  const [search, setSearch] = useState('')
  const [layout, setLayout] = useState<'line' | 'tile'>('line')
  const term = search.trim().toLocaleLowerCase()
  const matches = volunteers.filter(person => person.displayName.toLocaleLowerCase().includes(term))
  return <div className="workspace-directory-view">
    {(scoped || context) && <div className="workspace-directory-toolbar">
      {scoped && <div className="workspace-directory-view-tools">
        <Field label={truncated ? 'Find a loaded volunteer' : 'Find a volunteer'} kind="search" supportingText="hidden"
          value={search} onChange={event => setSearch(event.target.value)} />
        <SegmentedControl className="workspace-directory-layout" label="Directory layout" value={layout} iconOnly
          onValueChange={value => setLayout(value === 'tile' ? 'tile' : 'line')} options={[
            { value: 'line', label: 'List', icon: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M9 6h11M9 12h11M9 18h11" /><path d="M4 6h1M4 12h1M4 18h1" strokeWidth="2.8" /></svg> },
            { value: 'tile', label: 'Cards', icon: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round"><rect x="3.5" y="3.5" width="7" height="7" rx="1" /><rect x="13.5" y="3.5" width="7" height="7" rx="1" /><rect x="3.5" y="13.5" width="7" height="7" rx="1" /><rect x="13.5" y="13.5" width="7" height="7" rx="1" /></svg> },
          ]} />
      </div>}
      {context}
    </div>}
    {scoped && <LoadingBoundary loading={loading} label="Loading volunteer directory">
      {matches.length ? <ul className="workspace-record-list" data-layout={layout} aria-label="Volunteer directory">
        {matches.map(person => <li key={person.id}><RecordRow title={person.displayName}
          leading={<Initials name={person.displayName} />} layout={layout} onOpen={() => onOpen(person)} /></li>)}
      </ul> : <EmptyState material="solid" align="start" title={term ? 'No matching volunteers' : 'No volunteers yet'} />}
      {truncated && <Button className="workspace-directory-more" size="compact" variant="secondary" onClick={onMore}>Load more volunteers</Button>}
    </LoadingBoundary>}
  </div>
}
