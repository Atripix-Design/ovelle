import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Button, DatePicker, EmptyState, LoadingBoundary } from '@ovelle/ui'
import { localDateTime, shiftDay } from './schedule-dates'
import { formatHours } from './WorkspaceRecords'

type Scope = { organizationId: string; programId: string; locationId: string }
type Dates = { first: string; last: string }
type Filter = 'all' | 'attention'
type Selection = Dates & { filter: Filter }
type Counts = { confirmed: number; attended: number; noShows: number; openCheckouts: number; awaitingReview: number; approvedMinutes: number }
type Report = {
  totals: Counts & { shifts: number }
  matchingShifts: number
  shifts: (Counts & { id: string; title: string; startsAt: number })[]
}
type Result = { report: Report; selection: Selection } | { error: string }
type FollowUpPriority = 'openCheckouts' | 'awaitingReview' | 'noShows'
type Question = 'attendance' | 'follow-up' | 'prioritize'
type Answer = { kind: 'attendance'; shifts: number; confirmed: number; attended: number; approvedMinutes: number }
  | { kind: 'follow-up'; priority: FollowUpPriority | null; source: 'rules' | 'ai' }
type Attempt = { report: Report; question: Question; key: string; trigger: HTMLButtonElement }
type Guidance = Attempt & ({ status: 'loading' | 'error' } | { status: 'ready'; answer: Answer })

const followUpCopy: Record<FollowUpPriority, string> = {
  openCheckouts: 'Start with missing checkouts on ended shifts. Confirm when volunteers left before reviewing the related hours.',
  awaitingReview: 'Start with submitted hours awaiting review. Check the attendance records and ask for clarification when needed.',
  noShows: 'Start with recorded no-shows. Check whether volunteers need a reminder or a different shift.',
}

const emptyCounts = { confirmed: 0, attended: 0, noShows: 0, openCheckouts: 0, awaitingReview: 0, approvedMinutes: 0 }
const expectedReport: Report = {
  totals: { ...emptyCounts, shifts: 0 },
  matchingShifts: 1,
  shifts: [{ ...emptyCounts, id: 'loading', title: 'Published shift', startsAt: Date.now() }],
}

const calendarDay = (date: Date) => localDateTime(date.getTime()).slice(0, 10)
const formatDay = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone

function recent(days: number): Dates {
  const today = new Date()
  return { first: calendarDay(shiftDay(today, 1 - days)), last: calendarDay(today) }
}

/** Convert the inclusive local calendar selection to a half-open instant window.
 * Advancing the date before reading the instant preserves DST-short/long days. */
function reportWindow(dates: Dates) {
  const start = new Date(dates.first + 'T00:00')
  const last = new Date(dates.last + 'T00:00')
  const from = start.getTime()
  const until = shiftDay(last, 1).getTime()
  if (!Number.isFinite(from) || !Number.isFinite(until) || from >= until || from < 0) return null
  // Count calendar days independently of the number of hours on each day.
  if (Date.parse(dates.last) - Date.parse(dates.first) >= 92 * 86_400_000) return null
  return { from, until }
}

function followUp(counts: Counts): string {
  const items = [
    [counts.awaitingReview, 'hours submission awaits review', 'hours submissions await review'],
    [counts.openCheckouts, 'assignment on an ended shift needs checkout', 'assignments on ended shifts need checkout'],
    [counts.noShows, 'recorded no-show', 'recorded no-shows'],
  ] as const
  return items.filter(([count]) => count > 0).map(([count, one, many]) => count + ' ' + (count === 1 ? one : many)).join(', ')
}

function downloadReport(report: Report, selection: Selection) {
  const columns = ['Shift', 'Shift date', 'Confirmed', 'Attended', 'Approved minutes', 'Hours awaiting review', 'Missing checkouts', 'Recorded no-shows']
  const { totals } = report
  const rows = [
    ['From', 'Through', 'Time zone', 'Shift filter', 'Published shifts', 'Matching shifts', 'Exported shifts', ''],
    [selection.first, selection.last, zone, selection.filter === 'attention' ? 'Needs attention' : 'All shifts', totals.shifts, report.matchingShifts, report.shifts.length, ''],
    columns,
    ['Date range totals', '', totals.confirmed, totals.attended, totals.approvedMinutes, totals.awaitingReview, totals.openCheckouts, totals.noShows],
    ...report.shifts.map(shift => [
      shift.title, calendarDay(new Date(shift.startsAt)), shift.confirmed, shift.attended, shift.approvedMinutes,
      shift.awaitingReview, shift.openCheckouts, shift.noShows,
    ]),
  ]
  const csv = rows.map(row => row.map(value => {
    if (typeof value === 'number') return String(value)
    // Quote every string and neutralize spreadsheet formulas in shift titles.
    const field = /^[\s\uFEFF]*[=+@-]|^[\t\r\n]/u.test(value) ? "'" + value : value
    return '"' + field.replaceAll('"', '""') + '"'
  }).join(',')).join('\r\n') + '\r\n'
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
  link.download = 'ovelle-participation-' + selection.first + '-to-' + selection.last + '.csv'
  link.click()
  // The browser starts the download on a later task.
  setTimeout(() => URL.revokeObjectURL(link.href), 1_000)
}

function readAnswer(value: unknown, question: Question): Answer {
  if (value && typeof value === 'object' && 'kind' in value) {
    if (question === 'attendance' && value.kind === 'attendance' &&
      'shifts' in value && 'confirmed' in value && 'attended' in value && 'approvedMinutes' in value &&
      [value.shifts, value.confirmed, value.attended, value.approvedMinutes].every(count =>
        typeof count === 'number' && Number.isSafeInteger(count) && count >= 0)) return value as Answer
    if (question !== 'attendance' && value.kind === 'follow-up' && 'priority' in value && 'source' in value &&
      (value.priority === null || (typeof value.priority === 'string' && Object.hasOwn(followUpCopy, value.priority))) &&
      (value.source === 'rules' || (question === 'prioritize' && value.source === 'ai'))) return value as Answer
  }
  throw new Error('Invalid participation answer')
}

export function WorkspaceReports({ request, scope, local }: { request: (input: unknown) => Promise<unknown>; scope: Scope; local: boolean }) {
  const [dates, setDates] = useState(() => recent(30))
  const [pending, setPending] = useState<Selection>(() => ({ ...dates, filter: 'all' }))
  const [result, setResult] = useState<Result | null>(null)
  const [busy, setBusy] = useState(true)
  const [guidance, setGuidance] = useState<Guidance | null>(null)
  const activeAttempt = useRef<Attempt | null>(null)
  const answerElement = useRef<HTMLDivElement>(null)
  const { organizationId, programId, locationId } = scope

  useEffect(() => {
    const range = reportWindow(pending)
    if (!range) return
    let active = true
    request({ operation: 'participationReport', organizationId, programId, locationId, ...range, filter: pending.filter })
      .then(report => {
        if (active) setResult({ report: report as Report, selection: pending })
      }, (error: unknown) => {
        if (active) setResult({ error: error instanceof Error && error.message.toLowerCase().includes('access denied')
          ? 'Report unavailable. Check your access to attendance and hours review for this program and location.'
          : 'Could not load the participation report. Run the report again to retry.' })
      }).finally(() => { if (active) setBusy(false) })
    return () => { active = false }
  }, [request, organizationId, programId, locationId, pending])

  const window = reportWindow(dates)
  function run(selection: Dates, filter: Filter) {
    if (!reportWindow(selection)) return
    setBusy(true)
    setDates(selection)
    setPending({ ...selection, filter })
  }

  async function ask(report: Report, selection: Selection, question: Question, trigger: HTMLButtonElement) {
    const range = reportWindow(selection)
    if (!range || activeAttempt.current?.report === report) return
    const previous = guidance?.report === report && guidance.question === question ? guidance : null
    if (previous?.status === 'ready') return
    const attempt = { report, question, key: previous?.key ?? crypto.randomUUID(), trigger }
    activeAttempt.current = attempt
    setGuidance({ ...attempt, status: 'loading' })
    try {
      const value = await request({ operation: 'participationAssistant', ...scope, ...range, question, idempotencyKey: attempt.key })
      const answer = readAnswer(value, question)
      if (activeAttempt.current === attempt) setGuidance({ ...attempt, status: 'ready', answer })
    } catch {
      if (activeAttempt.current === attempt) setGuidance({ ...attempt, status: 'error' })
    } finally {
      if (activeAttempt.current === attempt) activeAttempt.current = null
    }
  }

  // Render the expected measurement structure before the first report arrives.
  const loaded = result ? 'report' in result ? result : null : { report: expectedReport, selection: pending }
  const currentGuidance = guidance?.report === loaded?.report ? guidance : null
  useLayoutEffect(() => {
    // Reveal a completed answer without moving focus or interrupting someone who has moved on.
    if (currentGuidance && currentGuidance.status !== 'loading' && document.activeElement === currentGuidance.trigger) {
      answerElement.current?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
    }
  }, [currentGuidance])
  return <section className="workflow-card workspace-report" aria-label="Participation report">
    <form className="workspace-form" onSubmit={event => { event.preventDefault(); run(dates, 'all') }}>
      <p>Reports use published shifts starting in the selected date range ({zone}).</p>
      <div className="live-actions" role="group" aria-label="Date presets">
        <Button type="button" size="compact" variant="secondary" onClick={() => run(recent(7), 'all')}>Last 7 days</Button>
        <Button type="button" size="compact" variant="secondary" onClick={() => run(recent(30), 'all')}>Last 30 days</Button>
      </div>
      <div className="workspace-report-dates">
        <DatePicker label="From" value={dates.first} max={dates.last} onValueChange={first => setDates({ ...dates, first })} required />
        <DatePicker label="Through" value={dates.last} min={dates.first} onValueChange={last => setDates({ ...dates, last })} required />
      </div>
      {!window && <p role="status">Choose an inclusive range of up to 92 days.</p>}
      <div className="live-actions">
        <Button type="submit" disabled={!window}>Run report</Button>
        <Button type="button" variant="secondary" disabled={!window} onClick={() => run(dates, 'attention')}>Needs attention</Button>
      </div>
    </form>
    <LoadingBoundary loading={busy} label="Loading participation report">
      {result && 'error' in result && <p className="live-error" role="alert">{result.error}</p>}
      {loaded && <>
        <div role="status" className="workspace-report-heading">
          <h2>{loaded.selection.filter === 'attention' ? 'Shifts needing attention' : 'Participation summary'}</h2>
          <p><time dateTime={loaded.selection.first}>{formatDay.format(new Date(loaded.selection.first + 'T12:00'))}</time>
            {' through '}<time dateTime={loaded.selection.last}>{formatDay.format(new Date(loaded.selection.last + 'T12:00'))}</time></p>
        </div>
        <dl className="workspace-report-totals" aria-label="Date range totals">
          <div><dt>Published shifts</dt><dd>{loaded.report.totals.shifts}</dd></div>
          <div><dt>Attendance</dt><dd>{loaded.report.totals.attended} of {loaded.report.totals.confirmed} confirmed</dd></div>
          <div><dt>Approved service</dt><dd>{formatHours(loaded.report.totals.approvedMinutes)}</dd></div>
        </dl>
        <div className="live-actions">
          <Button variant="secondary" size="compact" onClick={() => downloadReport(loaded.report, loaded.selection)}>Download CSV</Button>
        </div>
        <section aria-labelledby="participation-questions">
          <h3 id="participation-questions">Participation questions</h3>
          <div className="live-actions">
            <Button variant="secondary" size="compact" aria-disabled={currentGuidance?.status === 'loading'}
              onClick={event => void ask(loaded.report, loaded.selection, 'attendance', event.currentTarget)}>Summarize attendance</Button>
            <Button variant="secondary" size="compact" aria-disabled={currentGuidance?.status === 'loading'}
              onClick={event => void ask(loaded.report, loaded.selection, 'follow-up', event.currentTarget)}>Explain follow-up</Button>
            {!local && <Button variant="secondary" size="compact" aria-disabled={currentGuidance?.status === 'loading'}
              aria-describedby="participation-ai-privacy"
              onClick={event => void ask(loaded.report, loaded.selection, 'prioritize', event.currentTarget)}>Ask AI to prioritize</Button>}
          </div>
          {!local && <p id="participation-ai-privacy">If available, AI receives only counts for missing checkouts, pending reviews, and recorded no-shows.</p>}
          {currentGuidance && <div ref={answerElement} role="status" aria-label="Participation answer">
            {currentGuidance.status === 'loading' && <p>Checking the selected date range…</p>}
            {currentGuidance.status === 'error' && <p>Could not answer for this date range. Check your connection and report access, then choose the question again.</p>}
            {currentGuidance.status === 'ready' && (currentGuidance.answer.kind === 'attendance' ?
              <p>{currentGuidance.answer.attended} of {currentGuidance.answer.confirmed} confirmed assignments attended
                {' across '}{currentGuidance.answer.shifts} published shifts. Approved service totaled {formatHours(currentGuidance.answer.approvedMinutes)}.</p>
              : <>
                {currentGuidance.question === 'prioritize' && <p>{currentGuidance.answer.source === 'ai' ? 'AI-selected priority' : 'Priority based on report rules'}</p>}
                <p>{currentGuidance.answer.priority ? followUpCopy[currentGuidance.answer.priority] : 'No follow-up is flagged for this date range.'}</p>
              </>)}
          </div>}
        </section>
        <p>{followUp(loaded.report.totals) || 'No hours awaiting review, missing checkouts on ended shifts, or recorded no-shows.'}</p>
        {loaded.report.shifts.length === 0 ? <EmptyState material="solid" align="start" title={loaded.selection.filter === 'attention'
          ? 'No shifts need attention in this date range' : 'No published shifts in this date range'} /> :
          <div className="workspace-report-table" role="region" aria-label="Shift table" tabIndex={0}>
            <table aria-label="Participation by shift">
              <thead><tr><th scope="col">Shift</th><th scope="col">Attendance</th><th scope="col">Approved</th><th scope="col">Follow-up</th></tr></thead>
              <tbody>{loaded.report.shifts.map(shift => <tr key={shift.id}>
                <th scope="row">{shift.title}<br /><time dateTime={new Date(shift.startsAt).toISOString()}>{formatDay.format(shift.startsAt)}</time></th>
                <td>{shift.attended} of {shift.confirmed}</td>
                <td>{formatHours(shift.approvedMinutes)}</td>
                <td>{followUp(shift) || 'None'}</td>
              </tr>)}</tbody>
            </table>
          </div>}
        {loaded.report.matchingShifts > loaded.report.shifts.length &&
          <p>Showing the {loaded.report.shifts.length} most recent of {loaded.report.matchingShifts} matching shifts. Narrow the dates to view earlier shifts.</p>}
      </>}
    </LoadingBoundary>
  </section>
}
