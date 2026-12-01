import { useRef, useState } from 'react'
import { Button } from '@ovelle/ui'

type Retry = () => void

/** A lost response can follow a successful write. Retry the original payload and receipt key in that case. */
export function useWorkspaceCommand(request: (input: unknown) => Promise<unknown>) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState<Retry | null>(null)
  const inFlight = useRef(false)
  async function run<T>(input: Record<string, unknown>, accept: (result: T) => void, idempotencyKey: string) {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setError('')
    setRetry(null)
    try {
      const result = await request({ ...input, idempotencyKey }) as T
      accept(result)
    } catch (error) {
      const message = error instanceof Error ? error.message : ''
      if (!message || message.includes('Workflow service unavailable')) {
        setError('The save could not be confirmed. Retrying checks the same request.')
        setRetry(() => () => { void run(input, accept, idempotencyKey) })
      } else setError(message)
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }
  function send<T>(input: Record<string, unknown>, accept: (result: T) => void) {
    if (retry) return
    return run(input, accept, crypto.randomUUID())
  }
  return { send, busy, error, retry }
}

export function WorkspaceCommandError({ error, retry }: { error: string; retry: Retry | null }) {
  return error ? <div className="workspace-command-error">
    <p role="alert">{error}</p>
    {retry && <Button variant="secondary" onClick={retry}>Retry save</Button>}
  </div> : null
}
