import { useState } from 'react'
import type { ReactNode } from 'react'
import { Button, EmptyState, Field, LoadingBoundary, RecordRow, workspaceIcons } from '@ovelle/ui'
import pantryImage from './assets/pantry.jpg'
import type { WorkspaceView } from './WorkspaceNavigation'

export type Scope = { organizationId: string; programId: string; locationId: string }
export type Shift = { id: string; title: string; startsAt: number; endsAt: number; assigned: number; capacity: number; held: number; status: string; canEdit?: number; canMove?: number }
export type Volunteer = { id: string; displayName: string }
export type DirectoryReview = { personId: string; role: string; title: string; state: string; startsAt: number; reviewedAt: number | null }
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

export function ShiftRows({ entries, onOpen, onCoverage, activeId, editInPlace }: {
  entries: readonly Shift[]; onOpen: (item: Shift, anchor: HTMLButtonElement) => void; onCoverage?: (item: Shift) => void; activeId?: string; editInPlace?: boolean
}) {
  return <ul className="workspace-record-list" aria-label="Scheduled shifts">
    {entries.map(item => {
      const date = new Date(item.startsAt)
      const draft = item.status === 'draft'
      const used = item.assigned + item.held
      return <li key={item.id}>
        <RecordRow title={item.title} onOpen={event => onOpen(item, event.currentTarget)}
          openButtonProps={editInPlace ? { 'aria-haspopup': 'dialog', 'aria-expanded': activeId === item.id } : undefined}
          leading={<time className="workspace-date-block" dateTime={date.toISOString()} aria-label={day.format(date)}><strong>{date.getDate()}</strong>{month.format(date)}</time>}
          subtitle={<>{day.format(date)} · {time.format(date)}</>}
          details={draft ? <span className="workspace-state" data-state="draft">Draft</span> : <div className="workspace-capacity">
            <span>{item.assigned} / {item.capacity} filled{item.held > 0 && ` · ${item.held} held`}</span>
            {item.capacity > 0 && <meter min={0} max={item.capacity} value={Math.min(used, item.capacity)} aria-label="Filled and held places" />}
          </div>}
          actions={!draft && onCoverage && <Button variant="quiet" size="compact" onClick={() => onCoverage(item)} aria-label={`Coverage for ${item.title}`}>Coverage</Button>}
        />
      </li>
    })}
  </ul>
}

export function WorkspaceToday({ data, scoped, event, navigate, openShift, createShift, scheduleEvent, locationName, banner, context, scopeSetup }: {
  data: TodayData | null; scoped: boolean; event: EventDraft | null; navigate: (view: WorkspaceView) => void
  openShift: (item: Shift, destination?: 'roster' | 'coverage') => void; createShift: () => void; scheduleEvent: () => void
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
              leading={<WorkspaceRecordIcon icon={workspaceIcons.schedule} />} onOpen={() => openShift(next, 'coverage')} /></li>}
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

export function VolunteerDirectory({ volunteers, reviews, onOpen, onReadiness, onMore, truncated, context, scoped, loading }: {
  volunteers: Volunteer[]; reviews: DirectoryReview[]; context: ReactNode; scoped: boolean; loading: boolean
  onOpen: (person: Volunteer) => void; onReadiness: (person: Volunteer) => void; truncated: boolean; onMore: () => void
}) {
  const [search, setSearch] = useState('')
  const [layout, setLayout] = useState<'line' | 'tile'>('line')
  const term = search.trim().toLocaleLowerCase()
  const matches = volunteers.filter(person => person.displayName.toLocaleLowerCase().includes(term))
  const recent = new Map<string, DirectoryReview>()
  for (const review of reviews) {
    const previous = recent.get(review.personId)
    if (!previous || (review.reviewedAt ?? review.startsAt) > (previous.reviewedAt ?? previous.startsAt)) recent.set(review.personId, review)
  }
  return <div className="workspace-directory-view">
    {(scoped || context) && <div className="workspace-directory-toolbar">
      {scoped && <div className="workspace-directory-view-tools">
        <Field label={truncated ? 'Find a loaded volunteer' : 'Find a volunteer'} kind="search" supportingText="hidden"
          value={search} onChange={event => setSearch(event.target.value)} />
        <div className="live-actions" role="group" aria-label="Directory layout">
          <Button size="compact" variant={layout === 'line' ? 'secondary' : 'quiet'} aria-pressed={layout === 'line'} onClick={() => setLayout('line')}>List</Button>
          <Button size="compact" variant={layout === 'tile' ? 'secondary' : 'quiet'} aria-pressed={layout === 'tile'} onClick={() => setLayout('tile')}>Cards</Button>
        </div>
      </div>}
      {context}
    </div>}
    {scoped && <LoadingBoundary loading={loading} label="Loading volunteer directory">
      {matches.length ? <ul className="workspace-record-list" data-layout={layout} aria-label="Volunteer directory">
        {matches.map(person => {
          const review = recent.get(person.id)
          return <li key={person.id}><RecordRow title={person.displayName}
            leading={<Initials name={person.displayName} />} layout={layout} onOpen={() => onOpen(person)}
            subtitle={review && `${review.role} · ${review.title}`}
            actions={review && <Button size="compact" variant="quiet" aria-label={`Readiness for ${person.displayName}`} onClick={() => onReadiness(person)}>
              <span className="workspace-state" data-state={review.state}>{review.state.replaceAll('_', ' ')}</span>
            </Button>} /></li>
        })}
      </ul> : <EmptyState material="solid" align="start" title={term ? 'No matching volunteers' : 'No volunteers yet'} />}
      {truncated && <Button className="workspace-directory-more" size="compact" variant="secondary" onClick={onMore}>Load more volunteers</Button>}
    </LoadingBoundary>}
  </div>
}
