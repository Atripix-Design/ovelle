import { DateTimePicker } from '@ovelle/ui'

export function incidentOccurrenceTime(value: string): number | null {
  if (!value) return null
  const parts = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value)
  if (!parts) return NaN
  const [year, month, day, hour, minute] = parts.slice(1).map(Number)
  const date = new Date(year, month - 1, day, hour, minute)
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day ||
    date.getHours() !== hour || date.getMinutes() !== minute) return NaN
  return date.getTime()
}

export function IncidentReportFields({ facts, occurred, setFacts, setOccurred, locked }: {
  facts: string
  occurred: string
  setFacts: (value: string) => void
  setOccurred: (value: string) => void
  locked: boolean
}) {
  return <>
    <p>For immediate danger, contact local emergency services or your on-site organization contact. This form has no real-time monitoring.</p>
    <DateTimePicker label="When it happened (optional, device time)" value={occurred} onValueChange={setOccurred} disabled={locked}/>
    <label>What happened?
      <textarea rows={5} className="incident-facts" value={facts} maxLength={2000} disabled={locked} onChange={event=>setFacts(event.target.value)}/>
    </label>
  </>
}
