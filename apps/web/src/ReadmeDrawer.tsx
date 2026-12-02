import { useEffect, useRef, useState } from 'react'
import { Button, Drawer, LoadingBoundary } from '@ovelle/ui'
import { ReadmeContent } from './ReadmeContent'
import { fetchReadme, readmeSource, type ReadmeEnvironment } from './readme-source'
import './readme-drawer.css'

const example = '# Ovelle\n\nA volunteer-management application for nonprofits.\n\n## About the project\n\nLearn how Ovelle brings its website, desktop application and cloud services together.'

/** Website data loading stays separate from the shared presentation component. */
export function ReadmeDrawer() {
  const environment: ReadmeEnvironment = import.meta.env.VITE_APP_ENV === 'production' ? 'production' : 'development'
  const [open, setOpen] = useState(false)
  const entry = useRef<HTMLElement>(null)
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('readme') !== '1' || !entry.current) return
    const target = entry.current
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (reduced) { target.scrollIntoView({ behavior: 'instant', block: 'center' }); setOpen(true); return }
    // The fallback handles browsers that do not fire scrollend for an already-visible target.
    let opened = false
    const show = () => { if (!opened) { opened = true; setOpen(true) } }
    window.addEventListener('scrollend', show, { once: true })
    target.scrollIntoView({ behavior: 'smooth', block: 'center' })
    const timer = window.setTimeout(show, 5000)
    return () => { window.clearTimeout(timer); window.removeEventListener('scrollend', show) }
  }, [])
  const [markdown, setMarkdown] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    setLoading(true); setError(false)
    fetchReadme(environment, controller.signal).then(text => { if (!controller.signal.aborted) setMarkdown(text) }).catch(() => { if (!controller.signal.aborted) setError(true) }).finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [open, environment, attempt])
  const source = readmeSource(environment)
  return <section ref={entry} className="readme-entry" aria-labelledby="readme-entry-title">
    <div><p className="readme-entry-eyebrow">The project</p><h2 id="readme-entry-title">Explore how Ovelle is built.</h2><p>Read our project overview, cloud architecture, and repository guide.</p></div>
    <Button variant="secondary" tone="blue" onClick={() => setOpen(true)}>Read the project overview</Button>
    <Drawer material="soft-glass" open={open} onOpenChange={setOpen} title="Ovelle project overview" description="The README from our GitHub repository." contentClassName="readme-drawer-body">
      <div className="readme-source"><span>GitHub · {source.branch}</span><a href={source.github} target="_blank" rel="noopener noreferrer">View on GitHub</a></div>
      {error && <div className="readme-error" role="alert"><p>The README couldn’t be loaded from GitHub.</p><Button size="compact" variant="secondary" onClick={() => setAttempt(value => value + 1)}>Try again</Button></div>}
      {!error && <LoadingBoundary loading={loading || !markdown} label="Loading the project overview"><article className="readme-markdown"><ReadmeContent markdown={markdown ?? example} environment={environment}/></article></LoadingBoundary>}
    </Drawer>
  </section>
}
