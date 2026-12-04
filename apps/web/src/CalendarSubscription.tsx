import { useEffect, useState } from 'react'
import { Button, Field } from '@ovelle/ui'
import { calendarSubscription, changeCalendarSubscription } from './volunteer-portal-client'

export function CalendarSubscription({ csrf }: { csrf: string }) {
  const [active, setActive] = useState<boolean | null>(null)
  const [url, setUrl] = useState('')
  const [pending, setPending] = useState(false)
  const [feedback, setFeedback] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    let current = true
    void calendarSubscription().then(
      result => { if (current) setActive(result.active) },
      () => { if (current) setError('Calendar subscription settings could not be loaded.') },
    )
    return () => { current = false }
  }, [])

  async function change(enabled: boolean) {
    setPending(true)
    setError('')
    setFeedback('')
    try {
      const result = await changeCalendarSubscription(csrf, enabled)
      setActive(result.active)
      setUrl(result.url ?? '')
      if (!enabled) setFeedback('Calendar link revoked.')
    } catch {
      setError('Calendar subscription settings could not be saved.')
    } finally {
      setPending(false)
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(url)
      setFeedback('Calendar link copied.')
    } catch {
      setFeedback('Select and copy the calendar link from the field.')
    }
  }

  return <section aria-labelledby="volunteer-calendar" className="desktop-approval-account">
    <h2 id="volunteer-calendar">Calendar subscription</h2>
    <p>Subscribe to your confirmed shifts from a calendar app. Keep this link private. Anyone with the link can see your shift details.</p>
    {active === false && <Button variant="secondary" disabled={pending} onClick={() => void change(true)}>Create calendar link</Button>}
    {active && <>
      {url ? <>
        <p>Copy this link and add it as a calendar subscription in your calendar app.</p>
        <Field label="Private calendar link" value={url} readOnly />
        <Button variant="secondary" onClick={() => void copy()} disabled={pending}>Copy calendar link</Button>
      </> : <p>Your subscription is active. Revoke it to create a fresh link.</p>}
      <Button variant="quiet" disabled={pending} onClick={() => void change(false)}>Revoke calendar link</Button>
    </>}
    <p role="status">{feedback}</p>
    {error && <p role="alert">{error}</p>}
  </section>
}
