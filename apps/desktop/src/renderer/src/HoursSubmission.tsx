import { useId, useState } from 'react'
import { Button, DateTimePicker, Field, RecordDialog } from '@ovelle/ui'
import { localDateTime, localDateTimeMs } from './schedule-dates'
import { formatHours } from './WorkspaceRecords'

type Props = { request: (input: unknown) => Promise<unknown>; scope: { organizationId: string; programId: string; locationId: string }; assignmentId: string; name: string; checkedInAt?: number | null; checkedOutAt?: number | null; onSubmitted: (id: string) => void; onCancel: () => void; onBusyChange: (busy: boolean) => void }
/** Submission is separate from attendance and does not approve hours. */
export default function HoursSubmission({ request, scope, assignmentId, name, checkedInAt, checkedOutAt, onSubmitted, onCancel, onBusyChange }: Props) {
  const id = useId()
  const [start, setStart] = useState(localDateTime(checkedInAt)), [end, setEnd] = useState(localDateTime(checkedOutAt)), [breaks, setBreaks] = useState('0')
  const [startEdited, setStartEdited] = useState(false), [endEdited, setEndEdited] = useState(false)
  const [confirm, setConfirm] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [pending, setPending] = useState<{ startAt: number; endAt: number; breakMinutes: number; key: string } | null>(null)
  const startAt = localDateTimeMs(start), endAt = localDateTimeMs(end), breakMinutes = Number(breaks)
  const validStart = Number.isSafeInteger(startAt) && startAt >= 0
  const validEnd = Number.isSafeInteger(endAt)
  const elapsedMinutes = (endAt - startAt) / 60_000
  const validInterval = validStart && validEnd && Number.isSafeInteger(elapsedMinutes) && elapsedMinutes > 0
  const startError = !validStart && startEdited ? 'Enter a start date and time.' : ''
  const endError = !validEnd && endEdited ? 'Enter an end date and time.'
    : validStart && validEnd && !validInterval ? 'End time must be after start time.' : ''
  const breakError = breaks.trim() === '' || !Number.isSafeInteger(breakMinutes) || breakMinutes < 0 ? 'Enter zero or a positive whole number of minutes.'
    : validInterval && breakMinutes >= elapsedMinutes ? 'The break must be shorter than the reported time.' : ''
  const valid = validInterval && !breakError
  const total = formatHours(elapsedMinutes - breakMinutes)
  const submit = async () => {
    const command = pending ?? { startAt, endAt, breakMinutes, key: crypto.randomUUID() }
    setPending(command); setBusy(true); onBusyChange(true); setError('')
    try { const result = await request({ operation: 'submitHours', ...scope, assignmentId, startAt: command.startAt, endAt: command.endAt, breakMinutes: command.breakMinutes, idempotencyKey: command.key }) as { id: string }; onSubmitted(result.id) }
    catch { setError('The submission could not be confirmed. Retry these same hours or check Hours review before starting over.') }
    finally { setBusy(false); onBusyChange(false) }
  }
  return <>
    <RecordDialog title={`Submit hours for ${name}`} busy={busy} onClose={onCancel} footer={<>
      <Button variant="secondary" disabled={busy} onClick={onCancel}>Cancel</Button>
      <Button disabled={busy || !valid || !!pending} onClick={() => setConfirm(true)}>Review submission</Button>
    </>}>
      <div className="workspace-form">
        <div className="workspace-field-pair">
          <div>
            <DateTimePicker hourCycle="h12" label="Hours start" value={start} disabled={busy || !!pending} invalid={Boolean(startError)} describedBy={startError ? id + '-start' : undefined} onValueChange={value => { setStart(value); setStartEdited(true) }} />
            {startError && <p id={id + '-start'} role="status" className="ov-hint">{startError}</p>}
          </div>
          <div>
            <DateTimePicker hourCycle="h12" label="Hours end" value={end} disabled={busy || !!pending} invalid={Boolean(endError)} describedBy={endError ? id + '-end' : undefined} onValueChange={value => { setEnd(value); setEndEdited(true) }} />
            {endError && <p id={id + '-end'} role="status" className="ov-hint">{endError}</p>}
          </div>
        </div>
        <Field label="Unpaid break minutes" type="number" min="0" step="1" value={breaks} error={breakError} disabled={busy || !!pending} onChange={e => setBreaks(e.target.value)} />
        {valid && <p><strong>Submitted total</strong> {total}</p>}
      </div>
    </RecordDialog>
    {confirm && <RecordDialog title="Confirm hours submission" description={`${name} · ${total}`}
      busy={busy} onClose={pending ? onCancel : () => setConfirm(false)} footer={<>
        <Button variant="secondary" disabled={busy} onClick={pending ? onCancel : () => setConfirm(false)}>{pending ? 'Close' : 'Back'}</Button>
        <Button disabled={busy} onClick={() => void submit()}>{pending ? 'Retry submission' : 'Confirm submission'}</Button>
      </>}>
      <p>Submit these hours for staff review?</p>
      {error && <p role="alert">{error}</p>}
    </RecordDialog>}
  </>
}
