import { useEffect, useState } from 'react'
import { Button, RecordDialog, RecordRow, Select } from '@ovelle/ui'
import { useWorkspaceCommand, WorkspaceCommandError } from './useWorkspaceCommand'

type StaffCandidate = { id: string; email: string; displayName: string; isOwner: boolean; preset: 'admin'|'coordinator'; state: 'active'|'revoked'; version: number }
type PendingTransfer = {
  id: string; version: number; expiresAt: number; direction: 'incoming'|'outgoing'
  initiatorName: string; initiatorEmail: string; recipientName: string; recipientEmail: string
}
type Status = {
  organizationName: string; organizationVersion: number; isOwner: boolean; isAdministrator: boolean
  verificationExpiresAt: number | null; pending: PendingTransfer | null
}
type Confirmation = { organizationName: string; description: string; label: string; message: string; input: Record<string, unknown> }

export function OwnershipTransfer({ organizationId, members, request, onChanged }: {
  organizationId: string; members: StaffCandidate[]; request: (input: unknown) => Promise<unknown>; onChanged: () => void
}) {
  const [status, setStatus] = useState<Status | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [revision, setRevision] = useState(0)
  const [now, setNow] = useState(Date.now)
  const [targetId, setTargetId] = useState('')
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null)
  const command = useWorkspaceCommand(request)
  const locked = command.busy || !!command.retry

  useEffect(() => {
    let active = true
    void (request({ operation: 'ownershipTransfer', organizationId }) as Promise<Status>)
      .then(result => { if (active) { setNow(Date.now()); setStatus(result); setError('') } })
      .catch(() => { if (active) { setStatus(null); setError('Ownership information could not be loaded.') } })
    return () => { active = false }
  }, [organizationId, request, revision])

  const pending = status?.pending && status.pending.expiresAt > now ? status.pending : null
  const verificationExpiresAt = status?.verificationExpiresAt ?? 0
  const verified = verificationExpiresAt > now
  const nextExpiry = Math.min(verified ? verificationExpiresAt : Infinity, pending?.expiresAt ?? Infinity)
  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return
    const timer = setTimeout(() => setNow(Date.now()), Math.max(1, nextExpiry - Date.now()))
    return () => clearTimeout(timer)
  }, [nextExpiry])

  if (!status) return error ? <section className="workspace-panel">
    <div className="workspace-panel-head"><h2>Ownership transfer</h2><Button size="compact" variant="secondary" onClick={() => setRevision(value => value + 1)}>Retry</Button></div>
    <p role="alert">{error}</p>
  </section> : null

  const candidates = members.filter(member => member.state === 'active' && member.preset === 'admin' && !member.isOwner)
  const target = candidates.find(member => member.id === targetId)
  const refresh = () => { setStatus(null); setRevision(value => value + 1); onChanged() }
  function reviewRequest() {
    if (!status?.isOwner || !target) return
    setConfirmation({
      organizationName: status.organizationName,
      description: `Send this request to ${target.displayName} (${target.email}). They must accept within 15 minutes. Stay signed in until they accept. You will remain an administrator.`,
      label: 'Request transfer', message: 'Ownership transfer requested.',
      input: { operation: 'requestOwnershipTransfer', organizationId, targetMembershipId: target.id,
        expectedOwnerVersion: status.organizationVersion, expectedTargetVersion: target.version },
    })
  }
  function reviewResponse() {
    if (!status || !pending) return
    const incoming = pending.direction === 'incoming'
    setConfirmation({
      organizationName: status.organizationName,
      description: incoming
        ? `Accept ownership from ${pending.initiatorName} (${pending.initiatorEmail}). You will become the owner. The previous owner will remain an administrator.`
        : `Cancel the request to transfer ownership to ${pending.recipientName} (${pending.recipientEmail}).`,
      label: incoming ? 'Accept ownership' : 'Cancel transfer',
      message: incoming ? 'Ownership transferred.' : 'Ownership transfer canceled.',
      input: { operation: incoming ? 'acceptOwnershipTransfer' : 'cancelOwnershipTransfer',
        organizationId, transferId: pending.id, expectedVersion: pending.version },
    })
  }
  function confirm() {
    if (!confirmation || !verified || Date.now() >= verificationExpiresAt) return
    void command.send(confirmation.input, () => {
      setConfirmation(null)
      setNotice(confirmation.message)
      setTargetId('')
      refresh()
    })
  }
  const showVerification = !verified && (pending || (status.isOwner && candidates.length > 0))
  if (!status.isOwner && !pending && !notice) {
    return status.isAdministrator ? <Button variant="quiet" size="compact" onClick={refresh}>Check for ownership requests</Button> : null
  }
  return <section className="workspace-panel">
    <div className="workspace-panel-head"><h2>Ownership transfer</h2><Button size="compact" variant="secondary" disabled={locked || !!confirmation} onClick={refresh}>Refresh</Button></div>
    {notice && <p role="status">{notice}</p>}
    {showVerification && <p className="workspace-section-empty">Verify your passkey within five minutes of confirming. Sign out of the app and start sign-in again. In the account window, open account security, verify your passkey, then return to approve this device.{pending?.direction === 'outgoing' && ' Signing out ends the request you sent from this session.'}</p>}
    {pending ? <RecordRow title={pending.direction === 'incoming' ? `From ${pending.initiatorName}` : `To ${pending.recipientName}`}
      subtitle={`Expires ${new Date(pending.expiresAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`}
      actions={<Button variant="secondary" size="compact" onClick={reviewResponse}>Review transfer</Button>}/>
      : status.isOwner && (candidates.length > 0 ? <div className="workspace-form">
        <Select label="Receiving administrator" value={targetId} options={[
          { value: '', label: 'Choose an administrator' },
          ...candidates.map(member => ({ value: member.id, label: `${member.displayName} (${member.email})` })),
        ]} onValueChange={setTargetId}/>
        <Button variant="secondary" size="compact" disabled={!target} onClick={reviewRequest}>Review transfer</Button>
      </div> : <p className="workspace-section-empty">An active administrator with a verified email and passkey can receive ownership.</p>)}
    {confirmation && <RecordDialog title={confirmation.organizationName} description={confirmation.description} busy={command.busy}
      onClose={() => setConfirmation(null)} footer={<>
        <Button variant="secondary" disabled={locked} onClick={() => setConfirmation(null)}>Go back</Button>
        <Button disabled={locked || !verified || (confirmation.input.operation !== 'requestOwnershipTransfer' && !pending)} onClick={confirm}>{confirmation.label}</Button>
      </>}>
      <div className="workspace-form">
        {!verified && <p role="status">Verify your passkey before confirming this change.</p>}
        <WorkspaceCommandError error={command.error} retry={command.retry}/>
      </div>
    </RecordDialog>}
  </section>
}
