import { expect, it } from 'vitest'
import { databaseFixture } from './database'
import { passkeyFixture } from './passkey-fixture'
import { issueSession } from '../../../src/cloudflare/stage0/auth/sessions'
import { beginPasswordSignup, confirmPasswordSignupEmail } from '../../../src/cloudflare/stage0/auth/password/signup'
import { finishPasswordSignup, proveSignupCredential, startSignupCredential, type SignupOpaqueServer } from '../../../src/cloudflare/stage0/auth/password/signup-credential'
import { startPasswordLogin } from '../../../src/cloudflare/stage0/auth/password/login'
import { beginPasskeyRegistration, finishPasskeyRegistration } from '../../../src/cloudflare/stage0/auth/passkeys/service'
import { acceptStaffInvitation, createStaffInvitation, previewStaffInvitation } from '../../../src/cloudflare/stage0/staff/invitations'
import { volunteerWritePredicate } from '../../../src/cloudflare/stage0/volunteer/policy'
import { Bindings } from '../../../src/cloudflare/stage0/db'

it('joins a mailed invitation, verified username signup and signed passkey to scoped staff access', async () => {
  const f=await databaseFixture(), key=new Uint8Array(32).fill(21), ticketKey=new Uint8Array(32).fill(22), ip='192.0.2.1'
  const setup={id:'fixture',secret:'S'.repeat(171)},record='R'.repeat(256)
  const server:SignupOpaqueServer={createRegistrationResponse:()=>({registrationResponse:'G'.repeat(86)}),startLogin:()=>({serverLoginState:'T'.repeat(171),loginResponse:'L'.repeat(427)}),finishLogin:()=>({sessionKey:'K'.repeat(86)})}
  const owner=(await issueSession(f.ctx,{accountId:'a',method:'passkey'},'browser')).principal
  const admission={ip,budgetKey:key}
  await createStaffInvitation({...f.ctx,principal:owner,idempotencyKey:'onboarding-invite-command-01'}, {organizationId:'org-a',email:'staff@example.test',preset:'coordinator',grants:[{action:'program.read',scope:{kind:'program_location',programId:'a1'}}],volunteerGrants:[{action:'assignment.manage',programId:'a1',locationId:'ax'}]},admission)
  const invitationToken=new URLSearchParams(new URL(f.ctx.sent.at(-1)!.url!).hash.slice(1)).get('token')!
  expect(await previewStaffInvitation(f.ctx,invitationToken)).toMatchObject({organizationName:'A',state:'pending',requiresPasskey:true})
  const signup=await beginPasswordSignup(f.ctx,{email:'staff@example.test',displayName:'Staff',ip},key)
  const contactToken=new URLSearchParams(new URL(f.ctx.sent.at(-1)!.url!).hash.slice(1)).get('token')!
  await confirmPasswordSignupEmail(f.ctx,{...signup,contact:contactToken,ip},key)
  await startSignupCredential(f.ctx,{...signup,request:'Q'.repeat(43)},setup,server)
  const proof=await proveSignupCredential(f.ctx,{...signup,record,request:'Q'.repeat(128)},setup,ticketKey,server)
  const passwordSession=await finishPasswordSignup(f.ctx,{...signup,record,ticket:proof.ticket,request:'F'.repeat(86),username:'staff.user'},setup,ticketKey,server)
  const command={...f.ctx,principal:passwordSession.principal,idempotencyKey:'onboarding-accept-command-01'}
  await expect(acceptStaffInvitation(command,{token:invitationToken},admission)).rejects.toMatchObject({code:'forbidden'})
  const started=await beginPasskeyRegistration(f.ctx,passwordSession.principal,ip,key),authenticator=await passkeyFixture()
  const stepped=(await finishPasskeyRegistration(f.ctx,passwordSession.principal,started.flowToken,await authenticator.registration(started.options.challenge),'Staff passkey',ip,key)).session
  const member=await acceptStaffInvitation({...command,principal:stepped.principal},{token:invitationToken},admission)
  expect(member).toMatchObject({organizationId:'org-a',accountId:stepped.principal.accountId,state:'active'})
  const b=new Bindings(), allowed=volunteerWritePredicate(b,stepped.principal,'org-a',{kind:'program_location',programId:'a1',locationId:'ax'},'assignment.manage',f.ctx.clock.now())
  expect(await f.ctx.db.prepare(`SELECT 1 WHERE ${allowed}`).bind(...b.values).first()).toBeTruthy()
  const other=new Bindings(), denied=volunteerWritePredicate(other,stepped.principal,'org-a',{kind:'program_location',programId:'a1',locationId:'ay'},'assignment.manage',f.ctx.clock.now())
  expect(await f.ctx.db.prepare(`SELECT 1 WHERE ${denied}`).bind(...other.values).first()).toBeNull()
  let identity='';await startPasswordLogin(f.ctx,{email:'staff.user',request:'Q'.repeat(128),ip},setup,ticketKey,key,{...server,startLogin:args=>{identity=args.userIdentifier;return server.startLogin(args)}})
  expect(identity).toBe(stepped.principal.accountId)
})
