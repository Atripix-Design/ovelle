import { useEffect, useState, type FormEvent } from 'react'
import { Button, LoadingBoundary, RecordDialog, RecordRow, Select } from '@ovelle/ui'
import { IncidentReportFields, incidentOccurrenceTime } from '../../../../shared/IncidentReportFields'
import { useWorkspaceCommand, WorkspaceCommandError } from './useWorkspaceCommand'

type Member = { id:string; displayName:string; preset:'admin'|'coordinator'; state:'active'|'revoked' }
type Access = { manage:boolean; review:boolean; report:boolean; reviewer:{membershipId:string|null;version:number}|null }
type Summary = { id:string;occurredAt:number|null;reportedAt:number;reviewedAt:number|null }
type Detail = Summary & { facts:string; assessment:string|null }
type Props = { organizationId:string; request:(input:unknown)=>Promise<unknown>; members:Member[] }
const date = (value: number) => new Date(value).toLocaleString()

export function RestrictedIncidents({ organizationId,request,members }: Props) {
  const [access,setAccess]=useState<Access|null>(null),[revision,setRevision]=useState(0)
  const [list,setList]=useState<Summary[]|null>(null),[selected,setSelected]=useState<string|null>(null)
  const [detail,setDetail]=useState<Detail|null>(null),[detailError,setDetailError]=useState('')
  const [showReport,setShowReport]=useState(false),[notice,setNotice]=useState('')
  const [facts,setFacts]=useState(''),[occurred,setOccurred]=useState('')
  const [assessment,setAssessment]=useState(''),[reviewerId,setReviewerId]=useState<string|null>(null)
  const {send,busy,error,retry}=useWorkspaceCommand(request)
  const locked=busy||!!retry

  useEffect(()=>{
    let live=true
    void request({operation:'incidentAccess',organizationId}).then(async value=>{
      const next=value as Access
      if(!live)return
      setAccess(next)
      setReviewerId(next.reviewer?.membershipId??null)
      if(!next.review){setList(null);setSelected(null);setDetail(null);return}
      const valueList=await request({operation:'incidentList',organizationId}) as {incidents:Summary[]}
      if(live)setList(valueList.incidents)
    }).catch(()=>{if(live){setAccess(null);setList(null);setSelected(null);setDetail(null)}})
    return ()=>{live=false}
  },[organizationId,request,revision])

  useEffect(()=>{
    if(!selected)return
    let live=true
    void request({operation:'incidentDetails',organizationId,incidentId:selected})
      .then(value=>{if(live)setDetail(value as Detail)})
      .catch(()=>{if(live)setDetailError('This case is unavailable. Refresh access before trying again.')})
    return ()=>{live=false}
  },[organizationId,request,selected])

  function open(id:string) { setDetail(null);setDetailError('');setAssessment('');setSelected(id) }
  function close() { setSelected(null);setDetail(null);setAssessment('') }
  function submitReport(event:FormEvent) {
    event.preventDefault()
    if(locked)return
    const occurredAt=incidentOccurrenceTime(occurred)
    if(!facts.trim()){setNotice('Enter what happened before sending.');return}
    if(occurredAt!==null&&(!Number.isFinite(occurredAt)||occurredAt>Date.now())){
      setNotice('Enter a complete date and time in the past, or leave it blank.');return
    }
    setNotice('')
    void send({operation:'submitIncident',organizationId,facts,occurredAt},()=>{
      setShowReport(false);setFacts('');setOccurred('');setNotice('The organization received your report.')
    })
  }

  if(!access || (!access.manage&&!access.review&&!access.report))return null
  const inactive = {value:'',label:'Reporting disabled'}
  const eligible=members.filter(member=>member.preset==='admin'&&member.state==='active')
  return <section className="workspace-panel" aria-label="Restricted incident reports">
    <div className="workspace-panel-head"><h2>Incident reports</h2>
      <Button size="compact" variant="secondary" disabled={locked} onClick={()=>{close();setRevision(value=>value+1)}}>Refresh incident access</Button>
      {access.report && <Button size="compact" disabled={locked} onClick={()=>{setShowReport(true);setNotice('')}}>Report a concern</Button>}
    </div>
    {access.manage && access.reviewer && <div className="workspace-form">
      <p>Choose one administrator to review cases. Changing the reviewer gives the new reviewer access to existing cases. Verify your passkey before saving.</p>
      <Select label="Assigned incident reviewer" value={reviewerId??''} options={[inactive,...eligible.map(item=>({value:item.id,label:item.displayName}))]}
        disabled={locked} onValueChange={value=>setReviewerId(value||null)}/>
      <Button disabled={locked||reviewerId===access.reviewer.membershipId} onClick={()=>{
        void send({operation:'setIncidentReviewer',organizationId,membershipId:reviewerId,expectedVersion:access.reviewer!.version},()=>{
          close();setRevision(value=>value+1)
        })
      }}>Save reviewer</Button>
    </div>}
    {access.review && <LoadingBoundary loading={list===null} label="Loading restricted cases">
      {list?.length===0 ? <p>No cases to review.</p> : <ul className="workspace-record-list">
        {list?.map(item=><li key={item.id}><RecordRow title={item.reviewedAt?'Reviewed':'Received'} subtitle={date(item.reportedAt)}
          actions={<Button size="compact" variant="secondary" disabled={locked} onClick={()=>open(item.id)}>Open case</Button>}/></li>)}
      </ul>}
    </LoadingBoundary>}
    {notice && !showReport && <p role="status">{notice}</p>}
    {!showReport&&!selected && <WorkspaceCommandError error={error} retry={retry}/>}
    {showReport && <RecordDialog title="Report a concern" busy={busy}
      onClose={()=>{if(!locked){setShowReport(false);setFacts('');setOccurred('');setNotice('')}}}>
      <form className="workspace-form" onSubmit={submitReport}>
        <IncidentReportFields facts={facts} occurred={occurred} setFacts={setFacts} setOccurred={setOccurred} locked={locked}/>
        {notice && <p role="alert">{notice}</p>}
        <WorkspaceCommandError error={error} retry={retry}/>
        <Button type="submit" disabled={locked}>Send report</Button>
      </form>
    </RecordDialog>}
    {selected && <RecordDialog title="Review incident" busy={busy} onClose={()=>{if(!locked)close()}}>
      {detailError && <p role="alert">{detailError}</p>}
      <LoadingBoundary loading={!detail&&!detailError} label="Loading case">
        {detail && <div className="workspace-form">
          <p>Reported {date(detail.reportedAt)}</p>
          {detail.occurredAt!==null && <p>Occurred {date(detail.occurredAt)}</p>}
          <h3>Reported facts</h3><p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{detail.facts}</p>
          {detail.reviewedAt!==null ? <>
            <h3>Recorded assessment</h3><p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{detail.assessment}</p>
          </> : <>
            <label>Staff assessment<textarea rows={4} value={assessment} maxLength={1000} disabled={locked} onChange={event=>setAssessment(event.target.value)}/></label>
            <Button disabled={locked||!assessment.trim()} onClick={()=>void send({operation:'reviewIncident',organizationId,incidentId:selected,assessment},()=>{
              close();setRevision(value=>value+1)
            })}>Record review</Button>
          </>}
          <WorkspaceCommandError error={error} retry={retry}/>
        </div>}
      </LoadingBoundary>
    </RecordDialog>}
  </section>
}
