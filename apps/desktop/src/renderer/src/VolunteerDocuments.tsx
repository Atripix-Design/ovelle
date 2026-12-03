import { useEffect, useId, useRef, useState } from 'react'
import { Button, Field, FileUpload, LoadingBoundary, RecordRow } from '@ovelle/ui'
import type { Scope } from './WorkspaceRecords'

type Version = {
  id: string
  documentId: string
  title: string
  number: number
  uploadedAt: number
  acknowledgementCount: number
  acknowledgedAt: number | null
}
type Props = { scope: Scope; personId: string; request: (input: unknown) => Promise<unknown> }

function saveVersion(data: string, version: Version) {
  const bytes = Uint8Array.from(atob(data), character => character.charCodeAt(0))
  const link = document.createElement('a')
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }))
  link.href = url
  link.download = `volunteer-document-v${version.number}.pdf`
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1_000)
}

function readFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('The PDF could not be read.'))
    reader.onload = () => resolve(String(reader.result).slice('data:'.length).split(',', 2)[1])
    reader.readAsDataURL(file)
  })
}

export function VolunteerDocuments({ scope, personId, request }: Props) {
  const { organizationId, programId, locationId } = scope
  const identity = { organizationId, programId, locationId, personId }
  const heading = useId()
  const [versions, setVersions] = useState<Version[] | null>(null)
  const [refresh, setRefresh] = useState(0)
  const [unavailable, setUnavailable] = useState(false)
  const [busy, setBusy] = useState(false)
  const [form, setForm] = useState<{ replaces: string | null; title: string } | null>(null)
  const [file, setFile] = useState<File | null>(null)
  const [fileError, setFileError] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [downloaded, setDownloaded] = useState<Set<string>>(() => new Set())
  const [reviewing, setReviewing] = useState<Version | null>(null)
  const uploadKey = useRef('')
  const operationBusy = useRef(false)

  useEffect(() => {
    let active = true
    setUnavailable(false)
    request({ operation: 'volunteerDocuments', organizationId, programId, locationId, personId })
      .then(result => { if (active) setVersions((result as { versions: Version[] }).versions) })
      .catch(() => { if (active) { setVersions(null); setUnavailable(true) } })
    return () => { active = false }
  }, [request, organizationId, programId, locationId, personId, refresh])

  function start(version?: Version) {
    setForm({ replaces: version?.documentId ?? null, title: version?.title ?? '' })
    setFile(null)
    setFileError('')
    setMessage('')
    setError('')
    uploadKey.current = ''
  }

  function chooseFile(next: File) {
    uploadKey.current = ''
    const pdf = next.name.toLowerCase().endsWith('.pdf') && (!next.type || next.type === 'application/pdf')
    if (!pdf || next.size > 256 * 1024 || next.size < 12) {
      setFile(null)
      setFileError('Choose a PDF up to 256 KB.')
      return
    }
    setFile(next)
    setFileError('')
  }

  async function run(work: () => Promise<void>, failure: string) {
    if (operationBusy.current) return
    operationBusy.current = true
    setBusy(true)
    setError('')
    setMessage('')
    try { await work() }
    catch { setError(failure) }
    finally { operationBusy.current = false; setBusy(false) }
  }

  function submit() {
    if (!form || !file || !form.title.trim()) return
    void run(async () => {
      const data = await readFile(file)
      uploadKey.current ||= crypto.randomUUID()
      await request({ operation: 'uploadVolunteerDocument', ...identity, ...form, data, idempotencyKey: uploadKey.current })
      setForm(null)
      setFile(null)
      setMessage('Document version saved.')
      setRefresh(current => current + 1)
    }, 'Could not save this PDF version. Check the file and try again.')
  }

  function download(version: Version) {
    void run(async () => {
      const result = await request({ operation: 'downloadVolunteerDocument', ...identity, versionId: version.id }) as { data: string }
      saveVersion(result.data, version)
      setDownloaded(current => new Set(current).add(version.id))
      setMessage('Download requested. Open the PDF to review this version.')
    }, 'Could not download this version.')
  }

  function acknowledge(version: Version) {
    void run(async () => {
      await request({ operation: 'acknowledgeVolunteerDocument', ...identity, versionId: version.id, idempotencyKey: crypto.randomUUID() })
      setReviewing(null)
      setMessage('Review acknowledged for this version.')
      setRefresh(current => current + 1)
    }, 'Could not save your acknowledgement. Try again.')
  }

  const currentIds = new Set(versions?.filter((item, index) => index === 0 || versions[index - 1].documentId !== item.documentId).map(item => item.id))
  return <section className="workspace-panel" aria-labelledby={heading}>
    <div className="workspace-panel-head">
      <h3 id={heading}>Private documents</h3>
      {versions && currentIds.size < 5 && !form && <Button variant="secondary" disabled={busy} onClick={() => start()}>Add document</Button>}
    </div>
    {unavailable ? <div className="live-actions">
      <p role="alert">Private documents are unavailable.</p>
      <Button variant="quiet" onClick={() => setRefresh(current => current + 1)}>Retry</Button>
    </div> : <LoadingBoundary loading={!versions} label="Loading private documents">
      <p className="workspace-section-empty">Only the organization owner can access these files in this program and location.</p>
      {versions?.length === 0 && <p className="workspace-section-empty">No documents in this scope.</p>}
      {versions && versions.length > 0 && <ul className="workspace-record-list">
        {versions.map(version => <li key={version.id}>
          <RecordRow title={version.title}
            subtitle={`Version ${version.number} · ${new Date(version.uploadedAt).toLocaleDateString()}`}
            details={version.acknowledgedAt !== null ? 'Review acknowledged' : version.acknowledgementCount ? 'Previously acknowledged' : 'Awaiting review'}
            actions={<>
              <Button variant="quiet" size="compact" disabled={busy} onClick={() => download(version)} aria-label={`Download ${version.title} version ${version.number}`}>Download PDF</Button>
              {downloaded.has(version.id) && version.acknowledgedAt === null &&
                <Button variant="quiet" size="compact" disabled={busy} onClick={() => setReviewing(version)}>Acknowledge review</Button>}
              {currentIds.has(version.id) && version.number < 10 && !form &&
                <Button variant="quiet" size="compact" disabled={busy} onClick={() => start(version)}>Add version</Button>}
            </>} />
        </li>)}
      </ul>}
      {reviewing && <div className="workflow-card workspace-form">
        <p>Confirm you reviewed {reviewing.title}, version {reviewing.number}.</p>
        <div className="live-actions">
          <Button disabled={busy} onClick={() => acknowledge(reviewing)}>Confirm review</Button>
          <Button variant="quiet" disabled={busy} onClick={() => setReviewing(null)}>Cancel</Button>
        </div>
      </div>}
      {form && <form className="workflow-card workspace-form" onSubmit={event => { event.preventDefault(); submit() }}>
        {form.replaces ? <p>Add a new version of {form.title}. Previous versions keep their review history.</p> :
          <Field label="Document title" value={form.title} maxLength={100} required disabled={busy} onChange={event => {
            uploadKey.current = ''
            setForm({ ...form, title: event.target.value })
          }} />}
        <FileUpload label="Private PDF" hint="One PDF up to 256 KB" accept=".pdf,application/pdf" fileName={file?.name}
          error={fileError} disabled={busy} onFile={chooseFile}
          onInvalidDrop={() => { setFile(null); setFileError('Choose one PDF at a time.') }} />
        <div className="live-actions">
          <Button type="submit" disabled={busy || !file || !form.title.trim()}>Save version</Button>
          <Button type="button" variant="quiet" disabled={busy} onClick={() => { setForm(null); setFile(null) }}>Cancel</Button>
        </div>
      </form>}
      {message && <p role="status">{message}</p>}
      {error && <p role="alert">{error}</p>}
    </LoadingBoundary>}
  </section>
}
