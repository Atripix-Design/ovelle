import { useRef, useState } from 'react'
import { Button, FileUpload, LoadingBoundary, RecordRow } from '@ovelle/ui'
import { useWorkspaceCommand, WorkspaceCommandError } from './useWorkspaceCommand'

type Scope = { organizationId: string; programId: string; locationId: string }
type Receipt = { id: string; importedCount: number }
type Preview = {
  rows: { line: number; displayName: string }[]
  issues: { line: number; message: string }[]
  previewDigest: string | null
  completed: Receipt | null
}

export function WorkspaceImports({ scope, locationName, request, onImported }: {
  scope: Scope
  locationName: string
  request: (input: unknown) => Promise<unknown>
  onImported: () => void
}) {
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<{ result: Preview; csv: string } | null>(null)
  const [receipt, setReceipt] = useState<Receipt | null>(null)
  const [previewing, setPreviewing] = useState(false)
  const [fileError, setFileError] = useState('')
  const [committing, setCommitting] = useState(false)
  const reading = useRef(false)
  const command = useWorkspaceCommand(request)
  const locked = previewing || command.busy || command.retry !== null

  function clearSelection() {
    setFile(null)
    setCommitting(false)
    setPreview(null)
    setReceipt(null)
  }

  function chooseFile(next: File) {
    clearSelection()
    if (!next.name.toLowerCase().endsWith('.csv') || next.size > 6000) {
      setFileError('Choose a CSV file up to 6,000 bytes.')
      return
    }
    setFile(next)
    setFileError('')
  }

  async function review() {
    if (!file || reading.current || locked) return
    reading.current = true
    setCommitting(false)
    setPreviewing(true)
    setFileError('')
    try {
      const csv = await file.text()
      const result = await request({ operation: 'previewVolunteerImport', ...scope, csv }) as Preview
      setPreview({ result, csv })
      setReceipt(result.completed)
    } catch {
      setPreview(null)
      setReceipt(null)
      setFileError('Could not preview the CSV. Check access to this program and location, then try again.')
    } finally {
      reading.current = false
      setPreviewing(false)
    }
  }

  function commit() {
    if (!preview?.result.previewDigest || receipt || locked) return
    setCommitting(true)
    void command.send<Receipt>({
      operation: 'commitVolunteerImport', ...scope, csv: preview.csv, previewDigest: preview.result.previewDigest,
    }, result => {
      setReceipt(result)
      onImported()
    })
  }

  const issues = preview?.result.issues ?? []
  return <section className="workflow-card workspace-form" aria-label="Volunteer CSV import">
    <p>Import volunteer names into {locationName || 'the selected location'}. Use a UTF-8 CSV with a single <code>display_name</code> column and up to 25 names.</p>
    <FileUpload label="Volunteer CSV" hint="CSV with one name per line · up to 6,000 bytes" accept=".csv,text/csv"
      fileName={file?.name} error={fileError} disabled={locked} onFile={chooseFile}
      onInvalidDrop={() => { clearSelection(); setFileError('Choose one CSV file at a time.') }} />
    <div className="live-actions">
      <Button type="button" variant="secondary" disabled={!file || locked} onClick={() => void review()}>Preview import</Button>
      <Button type="button" disabled={!preview?.result.previewDigest || !!receipt || locked} onClick={commit}>Import volunteers</Button>
    </div>
    <WorkspaceCommandError error={committing ? command.error : ''} retry={command.retry} />
    <LoadingBoundary loading={previewing} label="Checking volunteer CSV">
      {receipt ? <p role="status">{preview?.result.completed ? 'This batch already imported ' : ''}{receipt.importedCount}{' '}
        {receipt.importedCount === 1 ? 'volunteer' : 'volunteers'}{preview?.result.completed ? ' into the selected directory.' : ' imported into the selected directory.'}</p>
        : preview && <>
          <h2>Import review</h2>
          {issues.length > 0 && <div role="alert">
            <p>Correct these lines and preview the file again.</p>
            <ul>{issues.map(issue => <li key={issue.line}>Line {issue.line}. {issue.message}</li>)}</ul>
          </div>}
          {preview.result.rows.map(row => <RecordRow key={row.line} title={row.displayName} subtitle={`Line ${row.line}`} />)}
        </>}
    </LoadingBoundary>
  </section>
}
