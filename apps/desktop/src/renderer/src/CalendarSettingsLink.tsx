import { useEffect, useState } from 'react'
import { Button } from '@ovelle/ui'

/** Calendar accounts are managed in a same-origin browser session. The
 * desktop bridge checks availability and never handles that session. */
export function CalendarSettingsLink({ organization, request }: {
  organization: string; request: (input: unknown) => Promise<unknown>
}) {
  const [available, setAvailable] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  useEffect(() => {
    let active = true
    void request({ operation: 'calendarSettingsAvailability', organizationId: organization }).then(
      value => { if (active) setAvailable((value as { available?: boolean } | null)?.available === true) },
      () => { if (active) setAvailable(false) },
    )
    return () => { active = false }
  }, [organization, request])

  async function open() {
    if (busy) return
    setBusy(true); setError(false)
    try { await request({ operation: 'openCalendarSettings', organizationId: organization }) }
    catch { setError(true) }
    finally { setBusy(false) }
  }

  if (!available) return null
  return <div>
    <Button variant="secondary" size="compact" disabled={busy} onClick={() => void open()}>Calendar settings</Button>
    {error && <p role="alert" className="live-error">Could not open calendar settings. Try again.</p>}
  </div>
}
