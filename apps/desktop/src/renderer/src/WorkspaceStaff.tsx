import { VolunteerAccommodations } from './VolunteerAccommodations'
import { RestrictedIncidents } from './RestrictedIncidents'
import { useCallback, useEffect, useState } from 'react'
import { Button, Checkbox, FAQRow, Field, LoadingBoundary, RecordDialog, RecordRow, Select } from '@ovelle/ui'
import { useWorkspaceCommand, WorkspaceCommandError } from './useWorkspaceCommand'
import { StaffContinuity } from './StaffContinuity'
import { OwnershipTransfer } from './OwnershipTransfer'
import type { Structure } from './WorkspaceAdministration'

type Request = (input:unknown)=>Promise<unknown>
type Member = { id:string; email:string; displayName:string; isOwner:boolean; preset:'admin'|'coordinator'; state:'active'|'revoked'; version:number }
type Invitation = { id:string; email:string; preset:'admin'|'coordinator'; state:string; version:number; delivery:'pending'|'accepted'|'failed'; expiresAt:number }
type Props = { organizationId:string; programs:Structure[]; locations:Structure[]; guest:boolean; request:Request }
const workflowPermissions = [
  ['people.read','View volunteer records'], ['people.create','Create volunteer records'],
  ['schedule.manage','Manage schedules'], ['assignment.manage','Manage assignments'],
  ['readiness.review','Review readiness'], ['attendance.manage','Manage attendance'], ['hours.review','Review service hours'],
] as const
const adminPermissions = [
  ['organization.update','Edit organization'], ['staff.read','View staff'],
  ['staff.manage_coordinators','Manage coordinator access'], ['audit.read','View audit history'],
] as const
type ScopeGrant = {action:string;scope:{kind:'organization'}|{kind:'program_location';programId?:string;locationId?:string}}
type VolunteerGrant = {action:string;programId:string;locationId:string}
type InviteScope = {programId:string;locationId:string;programRead:boolean;programManage:boolean;locationRead:boolean;locationManage:boolean;workflow:string[]}
// Delegated staff management is not yet available in this desktop view.
const selectableAdminPermissions = adminPermissions.filter(([action])=>action!=='staff.manage_coordinators')
const basePermissions = [
  ['program.read','View program'],['program.manage','Manage program'],['location.read','View location'],['location.manage','Manage location'],
  ...adminPermissions,
] as const

function InviteStaff({ organizationId, programs, locations, request, onClose, onSent }:Props & {onClose:()=>void;onSent:()=>void}) {
  const [email,setEmail]=useState(''),[preset,setPreset]=useState<'coordinator'|'admin'>('coordinator')
  const [program,setProgram]=useState(programs[0]?.id??''),[location,setLocation]=useState(locations[0]?.id??'')
  const [programRead,setProgramRead]=useState(false),[programManage,setProgramManage]=useState(false),[locationRead,setLocationRead]=useState(false),[locationManage,setLocationManage]=useState(false)
  const [workflow,setWorkflow]=useState<string[]>([]),[administrative,setAdministrative]=useState<string[]>([])
  const [additionalScopes,setAdditionalScopes]=useState<InviteScope[]>([])
  const {send,busy,error,retry}=useWorkspaceCommand(request),locked=busy||Boolean(retry)
  const toggle=(set:(value:string[])=>void,current:string[],action:string)=>set(current.includes(action)?current.filter(item=>item!==action):[...current,action])
  const submit=()=>{
    const grants:ScopeGrant[]=[]
    const scopes=[...additionalScopes,{programId:program,locationId:location,programRead,programManage,locationRead,locationManage,workflow}]
    const volunteerGrants:VolunteerGrant[]=[]
    for(const scope of scopes){
      if(scope.programRead||scope.programManage||scope.workflow.length)grants.push({action:'program.read',scope:{kind:'program_location',programId:scope.programId}})
      if(scope.programManage)grants.push({action:'program.manage',scope:{kind:'program_location',programId:scope.programId}})
      if(scope.locationRead||scope.locationManage)grants.push({action:'location.read',scope:{kind:'program_location',locationId:scope.locationId}})
      if(scope.locationManage)grants.push({action:'location.manage',scope:{kind:'program_location',locationId:scope.locationId}})
      volunteerGrants.push(...scope.workflow.map(action=>({action,programId:scope.programId,locationId:scope.locationId})))
    }
    if(preset==='admin')for(const action of administrative)grants.push({action,scope:{kind:'organization'}})
    const unique=<T,>(items:T[])=>[...new Map(items.map(item=>[JSON.stringify(item),item])).values()]
    void send({operation:'createStaffInvitation',organizationId,email:email.trim(),preset,grants:unique(grants),volunteerGrants:unique(volunteerGrants)},()=>onSent())
  }
  const needsProgram=programRead||programManage||workflow.length>0,needsLocation=locationRead||locationManage||workflow.length>0
  const canAddScope=(needsProgram||needsLocation) && (!needsProgram||Boolean(program)) && (!needsLocation||Boolean(location))
  return <RecordDialog title="Invite staff" description="Choose what this person can access. They will receive an email invitation." busy={busy} onClose={onClose} footer={<>
    <Button variant="secondary" disabled={locked} onClick={onClose}>Cancel</Button>
    <Button disabled={locked||!/^\S+@\S+\.\S+$/.test(email.trim())||(needsProgram&&!program)||(needsLocation&&!location)} onClick={submit}>Send invitation</Button>
  </>}><div className="workspace-form staff-invite-form">
    <section className="staff-invite-section" aria-labelledby="staff-invite-person"><h3 id="staff-invite-person">Person</h3><div className="staff-invite-fields">
    <Field label="Email address" type="email" value={email} maxLength={254} disabled={locked} onChange={event=>setEmail(event.target.value)}/>
    <Select label="Access level" value={preset} disabled={locked} onValueChange={value=>{setPreset(value as typeof preset);if(value==='coordinator')setAdministrative([])}} options={[{value:'coordinator',label:'Coordinator'},{value:'admin',label:'Administrator'}]}/>
    </div></section>
    <section className="staff-invite-section" aria-labelledby="staff-invite-scope"><h3 id="staff-invite-scope">Scope</h3><div className="staff-invite-fields">
    <Select label="Program" value={program} disabled={locked||!programs.length} onValueChange={setProgram} options={programs.length?programs.map(item=>({value:item.id,label:item.name})):[{value:'',label:'No program available'}]}/>
    <Select label="Location" value={location} disabled={locked||!locations.length} onValueChange={setLocation} options={locations.length?locations.map(item=>({value:item.id,label:item.name})):[{value:'',label:'No location available'}]}/>
    </div></section>
    <section className="staff-invite-section" aria-labelledby="staff-invite-permissions"><h3 id="staff-invite-permissions">Permissions</h3>
    <p className="staff-invite-help">Choose what this person can do at the selected program and location.</p>
    <div className="staff-invite-permission-groups"><FAQRow number="" className="staff-invite-disclosure" question={<><span>Program and location</span><small>{[programRead||programManage||workflow.length>0,programManage,locationRead||locationManage,locationManage].filter(Boolean).length} selected</small></>} answer={<fieldset className="workspace-permissions staff-invite-permission-group"><legend className="staff-invite-visually-hidden">Program and location</legend><div className="staff-invite-permission-options">
      <Checkbox label="View program" checked={programRead||programManage||workflow.length>0} disabled={locked||programManage||workflow.length>0} onChange={event=>setProgramRead(event.target.checked)}/>
      <Checkbox label="Manage program" checked={programManage} disabled={locked} onChange={event=>setProgramManage(event.target.checked)}/>
      <Checkbox label="View location" checked={locationRead||locationManage} disabled={locked||locationManage} onChange={event=>setLocationRead(event.target.checked)}/>
      <Checkbox label="Manage location" checked={locationManage} disabled={locked} onChange={event=>setLocationManage(event.target.checked)}/>
    </div></fieldset>}/>
    <FAQRow number="" className="staff-invite-disclosure" question={<><span>Volunteer work</span><small>{workflow.length} selected</small></>} answer={<fieldset className="workspace-permissions staff-invite-permission-group"><legend className="staff-invite-visually-hidden">Volunteer work</legend><div className="staff-invite-permission-options">{workflowPermissions.map(([action,label])=><Checkbox key={action} label={label} checked={workflow.includes(action)} disabled={locked} onChange={()=>toggle(setWorkflow,workflow,action)}/>)}</div></fieldset>}/>
    </div>
    <Button variant="secondary" size="compact" disabled={locked||!canAddScope} onClick={()=>{
      setAdditionalScopes([...additionalScopes,{programId:program,locationId:location,programRead,programManage,locationRead,locationManage,workflow}])
      setProgramRead(false);setProgramManage(false);setLocationRead(false);setLocationManage(false);setWorkflow([])
    }}>Add another scope</Button>
    {additionalScopes.length>0 && <><h3>Additional scopes</h3><ul className="workspace-record-list">{additionalScopes.map((scope,index)=><li key={index}><RecordRow title={`${programs.find(item=>item.id===scope.programId)?.name??'Program'} · ${locations.find(item=>item.id===scope.locationId)?.name??'Location'}`} subtitle={[scope.programManage?'Manage program':scope.programRead?'View program':'',scope.locationManage?'Manage location':scope.locationRead?'View location':'',...scope.workflow.map(action=>workflowPermissions.find(([key])=>key===action)?.[1]??action)].filter(Boolean).join(' · ')} actions={<Button variant="quiet" size="compact" disabled={locked} onClick={()=>setAdditionalScopes(additionalScopes.filter((_,i)=>i!==index))}>Remove</Button>}/></li>)}</ul></>}
    {preset==='admin' && <fieldset className="workspace-permissions"><legend>Organization permissions</legend>{selectableAdminPermissions.map(([action,label])=><Checkbox key={action} label={label} checked={administrative.includes(action)} disabled={locked} onChange={()=>toggle(setAdministrative,administrative,action)}/>)}</fieldset>}
    <p className="staff-invite-help">Management and volunteer permissions require passkey verification. Administrator invitations always require it.</p>
    </section>
    <WorkspaceCommandError error={error} retry={retry}/>
  </div></RecordDialog>
}

function EditStaff({member,organizationId,programs,locations,request,onClose,onSaved}:{member:Member;organizationId:string;programs:Structure[];locations:Structure[];request:Request;onClose:()=>void;onSaved:()=>void}) {
  const [grants,setGrants]=useState<ScopeGrant[]|null>(null),[workflow,setWorkflow]=useState<VolunteerGrant[]|null>(null),[loadError,setLoadError]=useState('')
  const [preset,setPreset]=useState(member.preset),[action,setAction]=useState('program.read')
  const [program,setProgram]=useState(programs[0]?.id??''),[location,setLocation]=useState(locations[0]?.id??'')
  const [version,setVersion]=useState(member.version)
  const {send,busy,error,retry}=useWorkspaceCommand(request),locked=busy||Boolean(retry)
  useEffect(()=>{let live=true
    void Promise.all([
      request({operation:'staffMember',organizationId,membershipId:member.id}) as Promise<{version:number;grants:ScopeGrant[]}>,
      request({operation:'volunteerGrants',organizationId,membershipId:member.id}) as Promise<{version:number;grants:VolunteerGrant[];truncated:boolean}>,
    ]).then(([base,volunteer])=>{if(!live)return;if(base.version!==volunteer.version||volunteer.truncated)throw new Error('stale');setVersion(base.version);setGrants(base.grants);setWorkflow(volunteer.grants)})
      .catch(()=>{if(live)setLoadError('Permissions could not be loaded safely. Close and try again.')})
    return ()=>{live=false}
  },[member.id,organizationId,request])
  const options=[...basePermissions.filter(([key])=>key!=='staff.manage_coordinators' && (preset==='admin'||!adminPermissions.some(([admin])=>admin===key))),...workflowPermissions].map(([value,label])=>({value,label}))
  function add() {
    if(!grants||!workflow)return
    if(workflowPermissions.some(([key])=>key===action)) {
      if(!program||!location)return
      const next={action,programId:program,locationId:location}
      if(!workflow.some(item=>JSON.stringify(item)===JSON.stringify(next)))setWorkflow([...workflow,next])
      if(!grants.some(g=>g.action==='program.read'&&(g.scope.kind==='organization'||(g.scope.programId===program&&(g.scope.locationId===undefined||g.scope.locationId===location)))))setGrants([...grants,{action:'program.read',scope:{kind:'program_location',programId:program}}])
      return
    }
    const scope:ScopeGrant['scope']=action.startsWith('program.')?{kind:'program_location',programId:program}:action.startsWith('location.')?{kind:'program_location',locationId:location}:{kind:'organization'}
    if(scope.kind==='program_location' && !(scope.programId||scope.locationId))return
    const next={action,scope}
    if(!grants.some(item=>JSON.stringify(item)===JSON.stringify(next)))setGrants([...grants,next])
  }
  const label=(key:string)=>[...basePermissions,...workflowPermissions].find(([action])=>action===key)?.[1]??key
  const scopeLabel=(grant:ScopeGrant)=>{
    const scope=grant.scope
    return scope.kind==='organization'?'Organization':[
      scope.programId && (programs.find(item=>item.id===scope.programId)?.name??scope.programId),
      scope.locationId && (locations.find(item=>item.id===scope.locationId)?.name??scope.locationId),
    ].filter(Boolean).join(' · ')
  }
  const invalidPreset=preset==='coordinator' && grants?.some(grant=>adminPermissions.some(([key])=>key===grant.action))
  const uncovered=workflow?.some(item=>!grants?.some(grant=>grant.action==='program.read' && (grant.scope.kind==='organization'||((grant.scope.programId===undefined||grant.scope.programId===item.programId)&&(grant.scope.locationId===undefined||grant.scope.locationId===item.locationId)))))
  return <RecordDialog title={`Edit access for ${member.displayName}`} description={member.email} busy={busy} onClose={onClose} footer={<>
    <Button variant="secondary" disabled={locked} onClick={onClose}>Cancel</Button>
    <Button disabled={locked||!grants||!workflow||Boolean(invalidPreset)||Boolean(uncovered)} onClick={()=>void send({operation:'replaceStaffGrants',organizationId,membershipId:member.id,expectedVersion:version,preset,grants,volunteerGrants:workflow},onSaved)}>Save access</Button>
  </>}><div className="workspace-form">
    {loadError && <p role="alert">{loadError}</p>}
    {!grants||!workflow ? !loadError && <p role="status">Loading permissions…</p> : <>
      <Select label="Access level" value={preset} disabled={locked} onValueChange={value=>{setPreset(value as typeof preset);if(value==='coordinator' && adminPermissions.some(([key])=>key===action))setAction('program.read')}} options={[{value:'coordinator',label:'Coordinator'},{value:'admin',label:'Administrator'}]}/>
      {invalidPreset && <p role="alert">Remove organization permissions before changing this person to coordinator.</p>}
      {uncovered && <p role="alert">Add program view access for each volunteer permission before saving.</p>}
      <h3>Current permissions</h3>
      {!grants.length&&!workflow.length && <p>No permissions assigned.</p>}
      <ul className="workspace-record-list">{grants.map((grant,index)=><li key={`base-${index}`}><RecordRow title={label(grant.action)} subtitle={scopeLabel(grant)} actions={<Button size="compact" variant="quiet" disabled={locked} onClick={()=>setGrants(grants.filter((_,i)=>i!==index))}>Remove</Button>}/></li>)}
        {workflow.map((grant,index)=><li key={`workflow-${index}`}><RecordRow title={label(grant.action)} subtitle={`${programs.find(item=>item.id===grant.programId)?.name??grant.programId} · ${locations.find(item=>item.id===grant.locationId)?.name??grant.locationId}`} actions={<Button size="compact" variant="quiet" disabled={locked} onClick={()=>setWorkflow(workflow.filter((_,i)=>i!==index))}>Remove</Button>}/></li>)}</ul>
      <Select label="Permission to add" value={action} disabled={locked} onValueChange={setAction} options={options}/>
      <Select label="Program" value={program} disabled={locked||!programs.length} onValueChange={setProgram} options={programs.length?programs.map(item=>({value:item.id,label:item.name})):[{value:'',label:'No program available'}]}/>
      <Select label="Location" value={location} disabled={locked||!locations.length} onValueChange={setLocation} options={locations.length?locations.map(item=>({value:item.id,label:item.name})):[{value:'',label:'No location available'}]}/>
      <Button variant="secondary" disabled={locked} onClick={add}>Add permission</Button>
      <p>Management and volunteer permissions require passkey verification. Program access must cover every volunteer permission.</p>
    </>}
    <WorkspaceCommandError error={error} retry={retry}/>
  </div></RecordDialog>
}

export function WorkspaceStaff(props:Props) {
  const {organizationId,request,guest}=props
  const [members,setMembers]=useState<Member[]>([]),[invitations,setInvitations]=useState<Invitation[]|null>(null),[email,setEmail]=useState('')
  const [loading,setLoading]=useState(true),[error,setError]=useState(''),[inviting,setInviting]=useState(false),[editing,setEditing]=useState<Member|null>(null),[revoking,setRevoking]=useState<Member|null>(null),[revision,setRevision]=useState(0)
  const {send,busy,error:commandError,retry}=useWorkspaceCommand(request)
  const refresh=useCallback(()=>setRevision(value=>value+1),[])
  useEffect(()=>{
    if(guest){setLoading(false);return}
    let live=true;setLoading(true);setError('')
    void Promise.allSettled([
      request({operation:'staffMembers',organizationId}) as Promise<{memberships:Member[]}>,
      request({operation:'staffInvitations',organizationId}) as Promise<{invitations:Invitation[]}>,
      request({operation:'accountProfile'}) as Promise<{email:string}>,
    ]).then(([directory,pending,account])=>{if(live){
      if(directory.status==='fulfilled')setMembers(directory.value.memberships)
      if(pending.status==='fulfilled')setInvitations(pending.value.invitations)
      if(account.status==='fulfilled')setEmail(account.value.email)
      if(directory.status==='rejected'||pending.status==='rejected'||account.status==='rejected')setError('Some staff information could not be loaded. Check your connection, permissions and passkey verification.')
    }})
      .finally(()=>{if(live)setLoading(false)})
    return ()=>{live=false}
  },[guest,organizationId,request,revision])
  if(guest)return <section className="workspace-panel"><h2>Staff access</h2><p>Staff invitations are available in an online organization.</p></section>
  const owner=members.some(member=>member.isOwner && member.email===email && member.state==='active')
  const rows=loading && !members.length?[{id:'loading',displayName:'Staff member',email:'staff@example.org',isOwner:false,preset:'coordinator' as const,state:'active' as const,version:1}]:members
  return <>
    {error && <div role="alert"><p>{error} Previously loaded information may be out of date.</p><Button variant="secondary" onClick={refresh}>Retry</Button></div>}
    <LoadingBoundary loading={loading} label="Loading staff access"><div className="workspace-admin">
      <section className="workspace-panel"><div className="workspace-panel-head"><h2>People with access</h2>{owner && <Button size="compact" onClick={()=>setInviting(true)}>Invite staff</Button>}</div>
        {owner && <p className="workspace-section-empty">Administrator and permission changes require a recently verified passkey. If verification has expired, sign out and sign back in, then verify your passkey in the account window.</p>}
        <ul className="workspace-record-list">{rows.map(member=><li key={member.id}><RecordRow title={member.displayName} subtitle={`${member.email} · ${member.isOwner?'Owner':member.preset==='admin'?'Administrator':'Coordinator'} · ${member.state}`} actions={owner && !member.isOwner && member.state==='active'?<><Button size="compact" variant="secondary" onClick={()=>setEditing(member)}>Edit access</Button><Button size="compact" variant="quiet" onClick={()=>setRevoking(member)}>Remove access</Button></>:undefined}/></li>)}</ul>
      </section>
      <section className="workspace-panel"><div className="workspace-panel-head"><h2>Invitations</h2></div>
        {invitations===null?<p className="workspace-section-empty">Invitations are unavailable.</p>:invitations.length===0?<p className="workspace-section-empty">No invitations yet.</p>:<ul className="workspace-record-list">{invitations.map(invite=><li key={invite.id}><RecordRow title={invite.email} subtitle={`${invite.state} · ${invite.delivery==='accepted'?'Email accepted by provider':invite.delivery==='failed'?'Email sending failed':'Email pending'}`} actions={owner && invite.state==='pending' ? <>
          <Button size="compact" variant="secondary" disabled={busy||Boolean(retry)} onClick={()=>void send({operation:'resendStaffInvitation',organizationId,invitationId:invite.id,expectedVersion:invite.version},refresh)}>Resend</Button>
          <Button size="compact" variant="quiet" disabled={busy||Boolean(retry)} onClick={()=>void send({operation:'revokeStaffInvitation',organizationId,invitationId:invite.id,expectedVersion:invite.version},refresh)}>Revoke invitation</Button>
        </>:undefined}/></li>)}</ul>}
      </section>
    </div></LoadingBoundary>
    <StaffContinuity key={'continuity:' + organizationId} organizationId={organizationId} staffRevision={revision} request={request}/>
    <OwnershipTransfer key={'ownership:' + organizationId} organizationId={organizationId} members={members} request={request} onChanged={refresh}/>
    <VolunteerAccommodations key={'accommodations:' + organizationId} organizationId={organizationId} request={request} members={members}/>
    <RestrictedIncidents key={'incidents:' + organizationId} organizationId={organizationId} request={request} members={members}/>
    <WorkspaceCommandError error={commandError} retry={retry}/>
    {inviting && <InviteStaff {...props} onClose={()=>setInviting(false)} onSent={()=>{setInviting(false);refresh()}}/>}
    {editing && <EditStaff member={editing} organizationId={organizationId} programs={props.programs} locations={props.locations} request={request} onClose={()=>setEditing(null)} onSaved={()=>{setEditing(null);refresh()}}/>}
    {revoking && <RecordDialog title="Remove staff access?" description={`${revoking.displayName} will no longer have access to this organization.`} busy={busy} onClose={()=>setRevoking(null)} footer={<><Button variant="secondary" disabled={busy||Boolean(retry)} onClick={()=>setRevoking(null)}>Cancel</Button><Button disabled={busy||Boolean(retry)} onClick={()=>void send({operation:'revokeStaffMembership',organizationId,membershipId:revoking.id,expectedVersion:revoking.version},()=>{setRevoking(null);refresh()})}>Remove access</Button></>}><WorkspaceCommandError error={commandError} retry={retry}/></RecordDialog>}
  </>
}
