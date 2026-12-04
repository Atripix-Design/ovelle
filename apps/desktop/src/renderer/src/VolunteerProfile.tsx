import { useEffect, useState } from 'react'
import { Button, LoadingBoundary, RecordRow } from '@ovelle/ui'
import { formatHours, Initials } from './WorkspaceRecords'
import type { Scope, ServiceRecord, Volunteer } from './WorkspaceRecords'
import VolunteerSetup from './VolunteerSetup'
import { VolunteerDocuments } from './VolunteerDocuments'
import { VolunteerSupportQueue } from './VolunteerSupportQueue'
import { VolunteerRecognition } from './VolunteerRecognition'

export function VolunteerProfile({ personId, scope, request, local, onBack, onShift, onSaved, onHours }: {
  personId: string; scope: Scope; local: boolean; request: (input: unknown) => Promise<unknown>;
  onBack: () => void; onShift: (id: string) => void; onSaved: () => void; onHours: (id: string) => void
}) {
  const [person, setPerson] = useState<(Volunteer & { editable?: boolean }) | null>(null)
  const [history, setHistory] = useState<{ records: (ServiceRecord & { occurrenceId: string })[]; nextCursor: string | null } | null>(null)
  const [historyError, setHistoryError] = useState(false)
  const [error, setError] = useState(false)
  const [editing, setEditing] = useState(false)
  useEffect(() => {
    let active = true
    request({ operation: 'volunteer', ...scope, personId })
      .then(value => { if (active) setPerson(value as typeof person) }).catch(() => { if (active) setError(true) })
    request({ operation: 'serviceHistory', ...scope, personId })
      .then(value => { if (active) setHistory(value as typeof history) }).catch(() => { if (active) setHistoryError(true) })
    return () => { active = false }
  }, [request, personId, scope.organizationId, scope.programId, scope.locationId])
  return <>
    <div className="workspace-panel-head workspace-profile-heading"><Button variant="quiet" onClick={onBack}>Back</Button>
      {person?.editable && <Button variant="secondary" onClick={() => setEditing(true)}>Edit volunteer</Button>}</div>
    {error ? <p role="alert">This volunteer record is unavailable in this scope.</p> : <LoadingBoundary loading={!person} label="Loading volunteer">
      <section className="workspace-panel">
        <div className="workspace-profile-identity">{person && <><Initials name={person.displayName} /><h2>{person.displayName}</h2></>}</div>
        <div className="workspace-panel-head"><h3>Approved service history</h3></div>
        {historyError ? <p className="workspace-section-empty" role="alert">Service history is unavailable in this scope.</p> :
          !history ? <p className="workspace-section-empty" role="status">Loading service history…</p> :
          history.records.length ? <ul className="workspace-record-list">{history.records.map(item => <li key={item.submissionId}>
            <RecordRow title={item.title} subtitle={item.role} details={formatHours(item.approvedMinutes)}
              onOpen={() => onShift(item.occurrenceId)} actions={<Button size="compact" variant="quiet" onClick={() => onHours(item.submissionId)}>Open hours</Button>} />
          </li>)}</ul> : <p className="workspace-section-empty">No approved service in this scope.</p>}
        {history?.nextCursor && <p className="workspace-section-empty">Additional service records are available in Service hours.</p>}
      </section>
    </LoadingBoundary>}
    {person && !error && <VolunteerRecognition key={JSON.stringify([scope, personId])} personId={personId} scope={scope} request={request} />}
    {person && !error && !local && <VolunteerSupportQueue personId={personId} scope={scope} request={request} />}
    {person?.editable && !error && <VolunteerDocuments personId={personId} scope={scope} request={request} />}
    {editing && person && <VolunteerSetup person={person} scope={scope} request={request} onClose={() => setEditing(false)}
      onSaved={saved => { setPerson({ ...saved, editable: true }); setEditing(false); onSaved() }} />}
  </>
}
