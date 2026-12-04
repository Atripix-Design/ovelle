import { useEffect, useRef, useState } from 'react'
import { Button, DemoPointer, Field, useOvelleSettings } from '@ovelle/ui'
import { demoAuthQuery, demoUsername, type DemoWorkspace } from '../../contracts/workflow'
import type { MouseEvent } from 'react'
import LiveWorkspace from './LiveWorkspace'
import OrganizationSetup from './OrganizationSetup'
import { useDemoPlayback } from './demo-playback'
import './fbla-demo.css'

declare global {
  interface Window {
    ovelleDemo?: {
      start: (details: unknown, playback: boolean) => Promise<DemoWorkspace | false>
      stop: () => Promise<void>
      request: (input: unknown) => Promise<unknown>
    }
    ovelleDemoAuth?: {
      authorize: (username: string) => Promise<boolean>
      cancel: () => Promise<void>
    }
  }
}

const query = new URLSearchParams(window.location.search)
export const isDemoAuth = query.get(demoAuthQuery) === '1'

function exitOnPlaybackClick(event: MouseEvent, exit: () => void) {
  // The demo advances through synthetic clicks on its own controls.
  if (!event.nativeEvent.isTrusted) return
  event.preventDefault()
  event.stopPropagation()
  exit()
}

export function DemoAuth() {
  const root = useRef<HTMLElement>(null)
  const { reduceMotion } = useOvelleSettings()
  const [playing, setPlaying] = useState(query.get('play') === '1')
  const [username, setUsername] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const pointer = useDemoPlayback({
    root, step: 0, enabled: playing, reduceMotion,
    play: async ({ pointAt }) => {
      await pointAt('#demo-username', { value: demoUsername, update: setUsername })
      await pointAt('[type="submit"]')
    },
    onFailure: () => setPlaying(false),
  })
  const signIn = async () => {
    if (busy) return
    setPlaying(false)
    setError('')
    setBusy(true)
    try {
      if (await window.ovelleDemoAuth?.authorize(username.trim())) return
      setError('Enter the sample workspace username to continue.')
    } catch { setError('The sample workspace sign-in could not be completed.') }
    setBusy(false)
  }
  return <main className="fbla-auth" ref={root}
    onClickCapture={playing ? event => exitOnPlaybackClick(event, () => {
      setPlaying(false)
      void window.ovelleDemoAuth?.cancel()
    }) : undefined}
    onKeyDownCapture={event => {
      setPlaying(false)
      if (event.key === 'Escape') { event.preventDefault(); void window.ovelleDemoAuth?.cancel() }
    }}>
    <header className="workflow-brand">ovelle</header>
    <section className="fbla-auth__card" aria-labelledby="fbla-auth-title">
      <h1 id="fbla-auth-title">Sign in to the sample workspace</h1>
      <p>Explore Ovelle with sample volunteers, shifts, and service hours.</p>
      <form onSubmit={event => { event.preventDefault(); void signIn() }}>
        <Field id="demo-username" label="Sample username" value={username} onChange={event => setUsername(event.target.value)}
          hint={`Use ${demoUsername} for this sample workspace.`} error={error} autoComplete="off" spellCheck={false} disabled={busy} required />
        <Button type="submit" state={busy ? 'loading' : 'default'} loadingLabel="Preparing the sample workspace…" disabled={!username.trim()}>
          Open sample workspace
        </Button>
        <Button type="button" variant="quiet" onClick={() => void window.ovelleDemoAuth?.cancel()}>Cancel</Button>
      </form>
    </section>
    {pointer && <DemoPointer {...pointer} reduceMotion={reduceMotion} />}
  </main>
}

export function FblaDemo() {
  const api = window.ovelleDemo
  const [active, setActive] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [scope, setScope] = useState<DemoWorkspace | null>(null)
  const [error, setError] = useState('')
  const [working, setWorking] = useState(false)
  const [run, setRun] = useState(0)
  const toggle = useRef<HTMLButtonElement>(null)
  const scroll = useRef(0)
  const generation = useRef(0)
  const busy = useRef(false)
  const canStart = api && location.protocol === 'file:'

  const exit = () => {
    generation.current++
    setActive(false)
    setPlaying(false)
    setScope(null)
    setError('')
    setWorking(false)
    void api?.stop().catch(() => {})
    requestAnimationFrame(() => {
      toggle.current?.focus({ preventScroll: true })
      window.scrollTo({ top: scroll.current, behavior: 'instant' })
    })
  }
  const start = () => {
    scroll.current = window.scrollY
    setRun(value => value + 1)
    setActive(true)
    setPlaying(true)
    requestAnimationFrame(() => window.scrollTo({ top: 0, behavior: 'instant' }))
  }
  useEffect(() => {
    if (!active) return
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented) exit() }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [active])

  async function authenticate(details: unknown) {
    if (!api || busy.current) return
    const started = generation.current
    const shouldPlay = playing
    busy.current = true
    setWorking(true)
    setPlaying(false)
    setError('')
    try {
      const result = await api.start(details, shouldPlay)
      if (started !== generation.current) return
      if (result) setScope(result)
      else if (shouldPlay) exit()
      else setError('Sample workspace sign-in was cancelled. Try again.')
    } catch {
      if (started === generation.current) setError('The sample workspace could not be opened. Try again.')
    } finally {
      busy.current = false
      if (started === generation.current) setWorking(false)
    }
  }
  if (!canStart) return <LiveWorkspace />
  const demoToggle = <Button ref={toggle} className="desktop-corner-dock__button" variant="secondary" material="liquid-glass"
    onClick={start}>Sample workspace</Button>
  const demoExit = <Button className="fbla-exit" size="compact" variant="secondary" material="solid"
    onClick={exit}>Exit sample workspace</Button>
  return <>
    <div hidden={active} inert={active}><LiveWorkspace demoToggle={active ? undefined : demoToggle} /></div>
    {active && (scope
      ? <LiveWorkspace demo={{ request: api.request, scope }} demoExit={demoExit} />
      : <div className="workflow-app fbla-setup" data-organization-setup data-dev-update-safe="false"
          onClickCapture={playing ? event => exitOnPlaybackClick(event, exit) : undefined}
          onKeyDownCapture={event => { if (event.key !== 'Escape') setPlaying(false) }}>
          <header className="workflow-topbar" data-fbla-autoplay={playing || undefined}>
            <strong className="workflow-brand">ovelle</strong>
            {demoExit}
          </header>
          <OrganizationSetup key={run} mode="demo" playing={playing} busy={working} error={error} onAuthenticate={authenticate}
            onPlaybackFailure={() => setPlaying(false)} />
        </div>)}
  </>
}
