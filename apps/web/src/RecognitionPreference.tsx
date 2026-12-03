import { useEffect, useState } from 'react'
import { Button } from '@ovelle/ui'
import { getRecognitionPreference, setRecognitionPreference } from './volunteer-portal-client'

export function RecognitionPreference({ csrf }: { csrf: string }) {
  const [preference, setPreference] = useState<{ available: boolean; enabled: boolean } | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    let current = true
    getRecognitionPreference().then(value => { if (current) setPreference(value) }).catch(() => undefined)
    return () => { current = false }
  }, [])

  async function toggle(enabled: boolean) {
    setPending(true)
    setError('')
    try { setPreference(await setRecognitionPreference(csrf, !enabled)) }
    catch { setError('Your appreciation preference could not be saved. Try again.') }
    finally { setPending(false) }
  }

  if (!preference || (!preference.available && !preference.enabled)) return null
  return <section aria-labelledby="volunteer-recognition" className="desktop-approval-account">
    <h2 id="volunteer-recognition">Appreciation email</h2>
    <p>Receive private thank-yous for approved service milestones at your verified account email. You can change this separately from shift updates.</p>
    <Button variant="secondary" disabled={pending} onClick={() => void toggle(preference.enabled)}>
      {preference.enabled ? 'Turn off appreciation email' : 'Enable appreciation email'}
    </Button>
    {error && <p role="alert">{error}</p>}
  </section>
}
