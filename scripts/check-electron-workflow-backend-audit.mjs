import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { readD1Migrations } from '@cloudflare/vitest-plugin'
import { _electron, chromium } from 'playwright'
import { fillOvelleDateTime } from './fill-ovelle-date-time.mjs'

// This harness uses a synthetic browser session and a disposable local DB.
// It is not a deployment, real user sign-in, or a designed approval UI.
const origin='https://dev.ovelle.org',control=randomBytes(32).toString('hex')
const bundle=await build({entryPoints:['tests/worker/stage0/desktop-workflow-fixture-worker.ts'],bundle:true,format:'esm',platform:'node',write:false,banner:{js:"import {createRequire} from 'node:module'; const require=createRequire('/script-0.mjs');"}})
const runtime=new Miniflare(convertV4MiniflareOptions({modules:true,script:bundle.outputFiles[0].text,compatibilityDate:'2026-10-06',compatibilityFlags:['nodejs_compat'],d1Databases:['DB'],bindings:{CONTROL:control},outboundService:()=>new Response(null,{status:503})}))
async function checkAccountMenu(page, db) {
 const account = page.getByRole('button',{name:'Account menu',exact:true})
 const accountActions = page.getByRole('group',{name:'Account actions'})
 await account.click()
 await accountActions.getByRole('button',{name:'Profile',exact:true}).click()
 const profile = page.getByRole('dialog',{name:'Profile'})
 await profile.getByText('Owner',{exact:true}).waitFor()
 await profile.getByText('owner@example.test',{exact:true}).waitFor()
 await profile.getByRole('button',{name:'Close',exact:true}).click()
 await account.click()
 await accountActions.getByRole('button',{name:'Sign Out',exact:true}).click()
 await page.getByRole('heading',{name:'Create your organization'}).waitFor()
 assert.equal(await account.count(), 0)
 assert.equal(await page.evaluate(async()=> (await window.ovelleWorkflow.status()).signedIn), false)
 assert.equal(await db.prepare("SELECT count(*) AS n FROM sessions WHERE transport='desktop' AND revoked_at IS NULL").first('n'), 0)
 console.log('Electron account profile and session revocation passed.')
}
let server,app,browserApp,userData
fixture: try {
 const db=await runtime.getD1Database('DB')
 for(const migration of await readD1Migrations('./migrations'))await db.batch(migration.queries.map(query=>db.prepare(query)))
 const now=Date.now()
 await db.batch([
  db.prepare("INSERT INTO accounts(id,email,display_name,email_verified_at,created_at) VALUES('owner','owner@example.test','Owner',?,?)").bind(now,now),
    db.prepare("INSERT INTO passkey_users(account_id,user_handle) VALUES('owner','ooooooooooooooooooooooooooooooooooooooooooo')"),
    db.prepare("INSERT INTO passkey_credentials(id,account_id,public_key,counter,device_type,backed_up,transports,name,created_at) VALUES('owner-key','owner','AA',0,'singleDevice',0,'[]','Fixture',?)").bind(now),
  db.prepare("INSERT INTO accounts(id,email,display_name,email_verified_at,created_at) VALUES('coordinator','coordinator@example.test','Coordinator',?,?)").bind(now,now),
  db.prepare("INSERT INTO accounts(id,email,display_name,email_verified_at,created_at) VALUES('new-owner','new-owner@example.test','New Owner',?,?)").bind(now,now),
  db.prepare("INSERT INTO organizations(id,name,owner_account_id,created_by_account_id,created_at) VALUES('org-a','Fixture','owner','owner',?)").bind(now),
  db.prepare("INSERT INTO programs(id,organization_id,name) VALUES('program','org-a','Program')"),
  db.prepare("INSERT INTO locations(id,organization_id,name) VALUES('site','org-a','Site')"),
  db.prepare("INSERT INTO organization_memberships(id,organization_id,account_id,preset) VALUES('member','org-a','coordinator','coordinator')"),
  db.prepare("INSERT INTO membership_grants(id,membership_id,organization_id,action,scope_kind,program_id,location_id) VALUES('read','member','org-a','program.read','program_location','program','site')"),
 ])
 const boot=await runtime.dispatchFetch(`${origin}/__fixture/bootstrap`,{method:'POST',headers:{'X-Fixture-Control':control}})
 assert.equal(boot.status,200);const browser=await boot.json()
 let receiveApproval
 let approvalOpened=new Promise(resolve=>{receiveApproval=resolve})
 server=createServer(async(req,res)=>{
  try {
   if(req.socket.remoteAddress!=='127.0.0.1')throw new Error('outside fixture')
   const chunks=[];let size=0
   for await(const chunk of req){size+=chunk.length;if(size>20_000)throw new Error('too large');chunks.push(chunk)}
   if(req.url==='/__fixture/open'){
    if(req.headers['x-fixture-control']!==control || req.method!=='POST'){res.statusCode=404;res.end();return}
    receiveApproval(Buffer.concat(chunks).toString());res.statusCode=204;res.end();return
   }
   const result=await runtime.dispatchFetch(origin+req.url,{method:req.method,headers:req.headers,...(chunks.length?{body:Buffer.concat(chunks)}:{})})
   res.statusCode=result.status
   for(const [name,value] of result.headers)if(name!=='set-cookie')res.setHeader(name,value)
   res.end(Buffer.from(await result.arrayBuffer()))
  } catch {res.statusCode=500;res.end('fixture failure')}
 })
 server.listen(0,'127.0.0.1');await once(server,'listening')
 const local=`http://127.0.0.1:${server.address().port}`
 const require=createRequire(import.meta.url)
 userData=await mkdtemp(join(tmpdir(),'ovelle-electron-backend-'))
 app=await _electron.launch({executablePath:require('electron'),args:[fileURLToPath(new URL('../apps/desktop/out/main/index.js',import.meta.url)),`--user-data-dir=${userData}`,'--disable-gpu']})
 const page=await app.firstWindow();page.setDefaultTimeout(10000);await page.waitForFunction(()=>Boolean(window.ovelleWorkflow))
 await app.evaluate(({app,shell},{local,control,origin})=>{
  const nativeFetch=globalThis.fetch
  globalThis.fetch=(value,init)=>{
   const url=new URL(String(value))
   if(url.origin!==origin)throw new Error('unexpected outbound request')
   return nativeFetch(local+url.pathname+url.search,init)
  }
  app.on('browser-window-created', (_event, window) => {
   if (!window.getParentWindow()) return
   window.webContents.session.protocol.handle('https', request => {
    const url = new URL(request.url)
    if(url.origin !== origin || url.pathname !== '/desktop/authorize') return new Response(null, {status:404})
    return new Response('<a href="/desktop/provider-browser" target="_blank">Continue with a provider in your browser</a>', {headers:{'Content-Type':'text/html'}})
   })
  })
  shell.openExternal=async value=>{
   const opened=await nativeFetch(local+'/__fixture/open',{method:'POST',headers:{'X-Fixture-Control':control},body:value})
   if(!opened.ok)throw new Error('fixture browser launch failed')
  }
 },{local,control,origin})
 const approvalBundle=await build({stdin:{contents:`import React from 'react'; import {createRoot} from 'react-dom/client'; import Approval from './apps/web/src/DesktopApprovalPage'; createRoot(document.getElementById('root')).render(React.createElement(React.StrictMode,null,React.createElement(Approval)));`,resolveDir:process.cwd(),loader:'tsx'},bundle:true,format:'esm',platform:'browser',jsx:'automatic',loader:{'.css':'empty'},write:false})
 browserApp=await chromium.launch({headless:true, executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe', chromiumSandbox:true})
 const context=await browserApp.newContext({serviceWorkers:'block'})
 await context.addCookies([{name:'__Host-ovelle_session',value:browser.token,domain:'dev.ovelle.org',path:'/',secure:true,httpOnly:true,sameSite:'Strict'}])
 await context.route('**/*',async route=>{
  const request=route.request(),url=new URL(request.url())
  if(url.hostname==='127.0.0.1' && url.pathname==='/ovelle-auth/callback')return route.continue()
  if(url.origin!==origin)return route.abort()
  if(url.pathname==='/desktop/authorize')return route.fulfill({status:200,contentType:'text/html',body:'<!doctype html><title>Approval test fixture</title><div id="root"></div><script type="module" src="/__fixture/approval.js"></script>'})
  if(url.pathname==='/__fixture/approval.js')return route.fulfill({status:200,contentType:'text/javascript',body:approvalBundle.outputFiles[0].text})
  const response=await fetch(local+url.pathname+url.search,{method:request.method(),headers:await request.allHeaders(),...(request.postDataBuffer()?{body:request.postDataBuffer()}:{})})
  return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:Buffer.from(await response.arrayBuffer())})
 })
 const modalOpened=app.waitForEvent('window')
 const signIn=page.evaluate(()=>window.ovelleWorkflow.signIn()); signIn.catch(error=>console.error('Native sign-in failed:', error))
 const modalPage=await modalOpened
 await modalPage.getByRole('link',{name:'Continue with a provider in your browser'}).click()
 const browserPage=await context.newPage(); browserPage.on('pageerror', error=>console.error('Approval page error:',error.message))
 const approvalUrl=await approvalOpened
 await browserPage.goto(approvalUrl)
 await browserPage.getByRole('button',{name:'Approve device'}).waitFor({timeout:8000}).catch(async error=>{console.error('Approval page:',await browserPage.locator('body').innerText());throw error})
 assert.equal(new URL(browserPage.url()).hash,'')
 await browserPage.getByRole('button',{name:'Approve device'}).click()
 const openOvelle=browserPage.getByRole('link',{name:'Open Ovelle'})
 await openOvelle.waitFor()
 const appLink=await openOvelle.getAttribute('href')
 assert.equal(appLink,'ovelle://open')
 assert.match(browserPage.url(),/^http:\/\/127\.0\.0\.1:[0-9]+\/ovelle-auth\/callback/)
 await signIn
 // Xvfb has no installed protocol registration. Exercise the real Electron
 // handler by delivering the same event Launch Services would send on macOS.
 const focused=await app.evaluate(({app,BrowserWindow},url)=>{
  const workspace=BrowserWindow.getAllWindows().find(window=>!window.getParentWindow())
  const focus=workspace.focus
  let calls=0
  workspace.focus=function(){calls++;return focus.call(this)}
  try {
   const event={preventDefault(){}}
   app.emit('open-url',event,url+'?code=fixture')
   const invalid=calls
   app.emit('open-url',event,url)
   return {invalid,valid:calls}
  } finally {workspace.focus=focus}
 },appLink)
 assert.deepEqual(focused,{invalid:0,valid:1})
 console.log('Browser handoff reached Electron, rendered the app link, and passed native focus event handling.')
 if (process.argv.includes('--handoff-only')) break fixture
 if (process.argv.includes('--account-menu-only')) {
  await page.reload()
  await checkAccountMenu(page, db)
  break fixture
 }
 const result=await page.evaluate(async()=>{
  const api=window.ovelleWorkflow,scope={organizationId:'org-a',programId:'program',locationId:'site'}
  let sequence=0
  const write=(operation,fields)=>api.request({operation,...scope,...fields,idempotencyKey:`electron-workflow-${++sequence}`})
  const organizations=await api.request({operation:'organizations'})
  await api.request({operation:'replaceVolunteerGrants',organizationId:'org-a',membershipId:'member',expectedVersion:1,grants:[{action:'assignment.manage',programId:'program',locationId:'site'}],idempotencyKey:'electron-grants-0001'})
  const grants=await api.request({operation:'volunteerGrants',organizationId:'org-a',membershipId:'member'})
  const start=Date.now()+60_000,end=start+60_000
  const occurrence=await write('createOccurrence',{title:'Fixture shift',startsAt:start,endsAt:end,capacity:1})
  const role=await write('createRole',{occurrenceId:occurrence.id,name:'Volunteer',capacity:1})
  const criterion=await write('createCriterion',{occurrenceId:occurrence.id,roleId:role.id,name:'Waiver'})
  await write('publishOccurrence',{occurrenceId:occurrence.id})
  const person=await write('createVolunteer',{displayName:'Fixture volunteer'})
  const search=await api.request({operation:'searchVolunteers',...scope,search:'Fixture'})
  const identity={occurrenceId:occurrence.id,roleId:role.id,personId:person.id}
  await write('openReadiness',identity)
  await write('recordEvidence',{...identity,criterionId:criterion.id,state:'verified',validFrom:start-1,validUntil:end,note:'Verified in fixture',expectedEvidenceId:null})
  await write('decideReadiness',{...identity,state:'ready',evidenceNote:'Reviewed'})
  const assigned=await write('assign',identity)
  const roster=await api.request({operation:'roster',...scope,occurrenceId:occurrence.id})
  await write('checkIn',{assignmentId:assigned.id});await write('checkOut',{assignmentId:assigned.id})
  const submission=await write('submitHours',{assignmentId:assigned.id,startAt:0,endAt:60_000,breakMinutes:0})
  const before=await api.request({operation:'serviceHistory',...scope})
  const question=await write('reviewHours',{submissionId:submission.id,decision:'clarify',approvedMinutes:null,reason:'Was there a break?'})
  await write('recordClarification',{submissionId:submission.id,expectedDecisionId:question.id,response:'Volunteer reported no break'})
  const decision=await write('reviewHours',{submissionId:submission.id,decision:'approve',approvedMinutes:1,reason:null,expectedDecisionId:question.id})
  const reviewHistory=await api.request({operation:'hoursHistory',...scope,submissionId:submission.id})
  const after=await api.request({operation:'serviceHistory',...scope})
  const correction=await write('requestCorrection',{assignmentId:assigned.id,reason:'Fixture checkout correction'})
  const queue=await api.request({operation:'corrections',...scope})
  await write('resolveCorrection',{correctionId:correction.id,expectedDecisionId:decision.id,checkedInAt:0,checkedOutAt:120_000,approvedMinutes:2,reason:'Confirmed corrected time'})
  const amended=await api.request({operation:'serviceHistory',...scope})
  const replacementShift=await write('createOccurrence',{title:'Replacement shift',startsAt:start+180_000,endsAt:end+180_000,capacity:1})
  const replacementRole=await write('createRole',{occurrenceId:replacementShift.id,name:'Volunteer',capacity:1})
  await write('publishOccurrence',{occurrenceId:replacementShift.id})
  const replacement=await write('createVolunteer',{displayName:'Replacement volunteer'})
  for(const personId of [person.id,replacement.id]){
   const candidate={occurrenceId:replacementShift.id,roleId:replacementRole.id,personId}
   await write('openReadiness',candidate);await write('decideReadiness',{...candidate,state:'ready',evidenceNote:'Reviewed'})
  }
  const initial=await write('assign',{occurrenceId:replacementShift.id,roleId:replacementRole.id,personId:person.id})
  const waiting=await write('joinWaitlist',{occurrenceId:replacementShift.id,roleId:replacementRole.id,personId:replacement.id})
  await write('cancelAssignment',{assignmentId:initial.id,reason:'Unavailable'})
  const offer=await write('offerWaitlist',{waitlistId:waiting.id,expiresAt:Date.now()+30_000})
  await write('confirmOffer',{offerId:offer.id,confirmationNote:'Accepted by phone'})
  const replacementRoster=await api.request({operation:'roster',...scope,occurrenceId:replacementShift.id})
  const uiReplacement=await write('createOccurrence',{title:'UI replacement coverage',startsAt:start+3_600_000,endsAt:end+3_600_000,capacity:1})
  const uiReplacementRole=await write('createRole',{occurrenceId:uiReplacement.id,name:'Delivery',capacity:1})
  await write('publishOccurrence',{occurrenceId:uiReplacement.id})
  for(const personId of [person.id,replacement.id]){
   const candidate={occurrenceId:uiReplacement.id,roleId:uiReplacementRole.id,personId}
   await write('openReadiness',candidate);await write('decideReadiness',{...candidate,state:'ready',evidenceNote:'Reviewed for replacement'})
  }
  await write('assign',{occurrenceId:uiReplacement.id,roleId:uiReplacementRole.id,personId:person.id})
  const uiGroup=await write('createOccurrence',{title:'UI group change',startsAt:start+7_200_000,endsAt:end+7_200_000,capacity:3})
  await write('createRole',{occurrenceId:uiGroup.id,name:'Group helper',capacity:3})
  await write('createRole',{occurrenceId:uiGroup.id,name:'Stock helper',capacity:3})
  await write('publishOccurrence',{occurrenceId:uiGroup.id})
  const walkShift=await write('createOccurrence',{title:'Walk-in shift',startsAt:start+360_000,endsAt:end+360_000,capacity:1})
  const walkRole=await write('createRole',{occurrenceId:walkShift.id,name:'Volunteer',capacity:1})
  await write('publishOccurrence',{occurrenceId:walkShift.id})
  const walkIdentity={occurrenceId:walkShift.id,roleId:walkRole.id,personId:person.id}
  await write('openReadiness',walkIdentity);await write('decideReadiness',{...walkIdentity,state:'ready',evidenceNote:'Reviewed'})
  await write('registerWalkIn',walkIdentity)
  const walkRoster=await api.request({operation:'roster',...scope,occurrenceId:walkShift.id})
  return {organizations,grants,search,roster,before,after,reviewHistory,queue,amended,replacementRoster,walkRoster}
 })
 assert.equal(result.organizations.organizations[0].id,'org-a')
 assert.deepEqual(result.grants.grants,[{action:'assignment.manage',programId:'program',locationId:'site'}])
 assert.equal(result.search.volunteers[0].displayName,'Fixture volunteer')
 assert.equal(result.roster.volunteers[0].name,'Fixture volunteer');assert.equal(result.roster.volunteers[0].readiness,'ready')
 assert.deepEqual(result.before.records,[]);assert.equal(result.after.records[0].approvedMinutes,1);assert.equal(result.after.records[0].name,'Fixture volunteer')
 assert.equal(result.reviewHistory.decisions[0].responseSource,'staff_recorded');assert.equal(result.reviewHistory.decisions[0].response,'Volunteer reported no break')
 assert.equal(result.queue.corrections[0].latestDecisionId,result.after.records[0].decisionId);assert.equal(result.amended.records[0].approvedMinutes,2)
 assert.equal(result.replacementRoster.volunteers[0].name,'Replacement volunteer')
 assert.equal(result.walkRoster.summary.onSite,1);assert.equal(result.walkRoster.volunteers[0].presence,'on_site')
 // The fixture authenticated through IPC; remount the renderer to observe that session.
 await page.reload()
 const rail=page.getByRole('navigation',{name:'Workspace'})
 await rail.getByRole('button',{name:'Schedule'}).click()
 await page.getByRole('button',{name:'Agenda',exact:true}).click()
 await page.getByRole('button',{name:'New shift'}).click()
 const localInput = value => { const d = new Date(value); return new Date(d.getTime() - d.getTimezoneOffset()*60000).toISOString().slice(0,16) }
 await page.getByLabel('Title',{exact:true}).fill('UI-created shift')
 await fillOvelleDateTime(page,'Start',localInput(Date.now()+86400000))
 await fillOvelleDateTime(page,'End',localInput(Date.now()+90000000))
 await page.getByLabel('Capacity',{exact:true}).fill('2')
 await page.getByRole('button',{name:'Create draft'}).click()
 const draftEditor=page.getByRole('dialog',{name:'Edit shift draft'})
 await draftEditor.waitFor()
 await draftEditor.getByLabel('Title',{exact:true}).fill('UI-created shift revised')
 await draftEditor.getByRole('button',{name:'Save changes'}).click()
 await draftEditor.getByRole('button',{name:'Save changes'}).waitFor({state:'hidden'})
 await page.getByLabel('Role name').fill('UI role')
 await page.getByRole('button',{name:'Add role'}).click()
 await page.getByLabel('Role for requirement').selectOption({label:'UI role'})
 await page.getByLabel('Requirement name').fill('UI briefing')
 await page.getByRole('button',{name:'Add requirement'}).click()
 await page.getByText('UI briefing',{exact:false}).waitFor()
 await page.getByRole('button',{name:'Review publication'}).click()
 await page.getByRole('button',{name:'Confirm publication'}).click()
 await draftEditor.waitFor({state:'hidden'})
 await rail.getByRole('button',{name:'Volunteers'}).click()
 await page.getByRole('heading',{name:'Volunteers',exact:true}).waitFor()
 await page.getByRole('button',{name:'New volunteer'}).click()
 await page.getByLabel('Volunteer name').fill('UI New Person')
 await page.getByRole('button',{name:'Search existing volunteers'}).click()
 await page.getByText('No matches found in this scope.').waitFor()
 await page.getByRole('button',{name:'Review new volunteer'}).click()
 await page.getByRole('button',{name:'Confirm new volunteer'}).click()
 await page.getByRole('heading',{name:'UI New Person',exact:true}).waitFor()
 await page.getByRole('button',{name:'Edit volunteer',exact:true}).click()
 await page.getByLabel('Volunteer name').fill('UI New Person Revised')
 await page.getByRole('button',{name:'Save changes'}).click()
 await page.getByRole('heading',{name:'UI New Person Revised',exact:true}).waitFor()
 const selectShift = async title => {
  await rail.getByRole('button',{name:'Schedule'}).click()
  await page.getByRole('list',{name:'Scheduled shifts'}).getByRole('button',{name:title,exact:true}).click()
 }
 await selectShift('UI-created shift revised')
 await page.getByRole('button',{name:'Roster',exact:true}).click()
 const recruitment=page.getByRole('region',{name:'Volunteer recruitment',exact:true}).filter({visible:true})
 await recruitment.getByRole('button',{name:'Recruit volunteers'}).click()
 await recruitment.getByRole('button',{name:'Edit application questions'}).press('Enter')
 await recruitment.getByRole('button',{name:'Add question'}).press('Enter')
 await recruitment.getByRole('button',{name:'Save application questions'}).press('Enter')
 await recruitment.getByText('Enter a question.',{exact:true}).waitFor()
 await recruitment.getByRole('textbox',{name:'Question 1 label'}).fill('Which sorting task would you prefer?')
 await recruitment.getByRole('button',{name:'Save application questions'}).press('Enter')
 await recruitment.getByRole('region',{name:'Edit intake questions'}).waitFor({state:'hidden'})
 await recruitment.getByRole('button',{name:'Open public applications'}).press('Enter')
 await recruitment.getByRole('button',{name:'Publish opportunity'}).press('Enter')
 await recruitment.getByText('This shift is open to public applications.',{exact:true}).waitFor()
 const enrollee=await (await runtime.dispatchFetch(origin+'/__fixture/bootstrap',{
  method:'POST',headers:{'X-Fixture-Control':control,'X-Fixture-Account':'new-owner'},
 })).json()
 const opportunities=await (await runtime.dispatchFetch(origin+'/api/v1/volunteer/opportunities')).json()
 const publicShift=opportunities.opportunities.find(entry=>entry.title==='UI-created shift revised')
 assert.equal(publicShift.form.version,1)
 const application=await runtime.dispatchFetch(origin+`/api/v1/volunteer/opportunities/${publicShift.id}/apply`,{
  method:'POST',headers:{Cookie:`__Host-ovelle_session=${enrollee.token}`,Origin:origin,'X-CSRF-Token':enrollee.csrfToken,'Content-Type':'application/json'},
  body:JSON.stringify({version:1,answers:['Sort pantry boxes']}),
 })
 assert.equal(application.status,201)
 await recruitment.getByRole('button',{name:'Refresh applications'}).press('Enter')
 await recruitment.getByText('Which sorting task would you prefer?',{exact:true}).waitFor()
 await recruitment.getByText('Sort pantry boxes',{exact:true}).waitFor()
 const nextStep='Contact the volunteer desk for the pantry orientation.'
 await recruitment.getByRole('button',{name:'Review application'}).click()
 const reviewApplication=page.getByRole('dialog',{name:'Review volunteer application'})
 await reviewApplication.getByLabel('Message for the volunteer').fill(nextStep)
 await reviewApplication.getByRole('button',{name:'Save application decision'}).click()
 await recruitment.getByText('Updated by Owner. '+nextStep,{exact:true}).waitFor()
 const volunteerBundle=await build({stdin:{contents:`import React from 'react'; import {createRoot} from 'react-dom/client'; import Opportunities from './apps/web/src/VolunteerOpportunitiesPage'; createRoot(document.getElementById('root')).render(React.createElement(Opportunities));`,resolveDir:process.cwd(),loader:'tsx'},bundle:true,format:'esm',platform:'browser',jsx:'automatic',loader:{'.css':'empty'},write:false})
 const volunteerContext=await browserApp.newContext({serviceWorkers:'block'})
 await volunteerContext.addCookies([{name:'__Host-ovelle_session',value:enrollee.token,domain:'dev.ovelle.org',path:'/',secure:true,httpOnly:true,sameSite:'Strict'}])
 await volunteerContext.route('**/*',async route=>{
  const url=new URL(route.request().url())
  if(url.origin!==origin)return route.abort()
  if(url.pathname==='/volunteer/opportunities')return route.fulfill({contentType:'text/html',body:'<!doctype html><title>Application fixture</title><div id="root"></div><script type="module" src="/__fixture/opportunities.js"></script>'})
  if(url.pathname==='/__fixture/opportunities.js')return route.fulfill({contentType:'text/javascript',body:volunteerBundle.outputFiles[0].text})
  const result=await runtime.dispatchFetch(url.href,{headers:await route.request().allHeaders()})
  return route.fulfill({status:result.status,headers:Object.fromEntries(result.headers),body:Buffer.from(await result.arrayBuffer())})
 })
 const volunteerPage=await volunteerContext.newPage()
 await volunteerPage.goto(origin+'/volunteer/opportunities')
 const ownApplication=volunteerPage.getByRole('region',{name:'My applications'})
 await ownApplication.getByText(/Next step from the coordinator/).waitFor()
 await ownApplication.getByText(nextStep,{exact:true}).waitFor()
 await volunteerContext.close()

 await recruitment.getByRole('button',{name:'Close recruitment'}).press('Enter')
 console.log('Electron recruitment intake preserved the submitted form, recorded the contributor, and showed the decision in the applicant’s portal.')
 await page.getByRole('button',{name:'Add volunteer',exact:true}).click()
 await page.getByRole('combobox', { name:'Volunteer',exact:true }).click()
 await page.getByRole('option', { name:'UI New Person Revised',exact:true }).click()
 await page.getByRole('combobox', { name:'Role',exact:true }).click()
 await page.getByRole('option', { name:'UI role',exact:true }).click()
 await page.getByRole('button',{name:'Continue',exact:true}).click()
 await page.getByRole('heading',{name:'Review UI New Person Revised'}).waitFor()
 await page.getByRole('button',{name:'Record evidence for UI briefing'}).click()
 await fillOvelleDateTime(page,'Valid from',localInput(Date.now()-86400000))
 await page.getByLabel('Evidence note').fill('Briefing verified')
 await page.getByRole('button',{name:'Review evidence'}).click()
 await page.getByRole('button',{name:'Confirm evidence'}).click()
 await page.getByRole('region',{name:'Evidence for UI briefing'}).waitFor({state:'hidden'})
 await page.getByText(/UI briefing:\s*verified/).waitFor()
 await page.getByLabel('Review note').fill('Requirements reviewed')
 await page.getByRole('button',{name:'Review ready decision'}).click()
 await page.getByRole('button',{name:'Confirm decision'}).click()
 await page.getByRole('button',{name:'Review assignment'}).click()
 await page.getByText('Availability is unknown for this shift.',{exact:true}).waitFor()
 await page.getByRole('button',{name:'Confirm assignment'}).click()
 await page.getByRole('button',{name:'Day-of roster'}).waitFor()
 await page.getByRole('rowheader',{name:'UI New Person Revised',exact:true}).waitFor()
 await page.getByRole('button',{name:'Check in'}).click()
 await page.getByRole('button',{name:'Check out'}).click()
 await page.getByRole('button',{name:'Submit hours'}).click()
 await fillOvelleDateTime(page,'Hours start',localInput(Date.now()-7200000))
 await fillOvelleDateTime(page,'Hours end',localInput(Date.now()-3600000))
 await page.getByLabel('Unpaid break minutes').fill('15')
 await page.getByRole('button',{name:'Review submission'}).click()
 await page.getByRole('button',{name:'Confirm submission'}).click()
 await page.getByRole('button',{name:'Approve hours'}).click()
 await page.getByRole('button',{name:'Confirm approval'}).click()
 await page.getByRole('heading',{name:'Approved submissions'}).waitFor()
 await selectShift('Walk-in shift')
 await page.getByRole('button',{name:'Roster',exact:true}).click()
 await page.getByText('on site',{exact:true}).waitFor()
 await selectShift('Replacement shift')
 await page.getByRole('button',{name:'Roster',exact:true}).click()
 await page.getByRole('rowheader',{name:'Replacement volunteer',exact:true}).waitFor()
 assert.equal(await page.getByRole('heading',{name:'Coverage and waitlist'}).count(),0)
 assert.equal(await page.getByRole('heading',{name:'Assignment requirements'}).count(),0)
 await selectShift('UI replacement coverage')
 await page.getByRole('button',{name:'Roster',exact:true}).click()
 await page.getByRole('button',{name:'Add volunteer',exact:true}).click()
 await page.getByRole('combobox',{name:'Volunteer',exact:true}).click()
 await page.getByRole('option',{name:'Replacement volunteer',exact:true}).click()
 await page.getByRole('combobox',{name:'Role',exact:true}).click()
 await page.getByRole('option',{name:'Delivery',exact:true}).click()
 await page.getByRole('button',{name:'Add to waitlist'}).press('Enter')
 await page.getByText('Volunteer added to the waitlist.',{exact:true}).waitFor()
 await page.getByRole('button',{name:'Done adding'}).click()
 await page.getByRole('button',{name:'Waitlist',exact:true}).click()
 const waitlist=page.getByRole('region',{name:'Waitlist and replacement offers'})
 await waitlist.getByText('Delivery · Waiting · Ready',{exact:true}).waitFor()
 await page.getByRole('button',{name:'Cancel assignment',exact:true}).click()
 await page.getByRole('textbox',{name:'Reason for canceling assignment'}).fill('Fixture volunteer unavailable')
 await page.getByRole('button',{name:'Confirm assignment cancellation'}).press('Enter')
 await page.getByRole('rowheader',{name:'Fixture volunteer',exact:true}).waitFor({state:'hidden'})
 await waitlist.getByRole('button',{name:'Offer a place'}).click()
 await waitlist.getByRole('button',{name:'Hold place'}).press('Enter')
 await waitlist.getByRole('textbox',{name:'Volunteer’s verified email'}).fill('new-owner@example.test')
 await waitlist.getByRole('button',{name:'Generate private link'}).press('Enter')
 const replacementField=waitlist.getByRole('textbox',{name:'Private replacement link'})
 await replacementField.waitFor()
 const replacementToken=new URL(await replacementField.inputValue()).hash.slice(1)
 const replacementAccepted=await runtime.dispatchFetch(origin+'/api/v1/volunteer/invitation/accept',{
  method:'POST',headers:{Cookie:`__Host-ovelle_session=${enrollee.token}`,Origin:origin,'X-CSRF-Token':enrollee.csrfToken,'Content-Type':'application/json'},
  body:JSON.stringify({token:replacementToken}),
 })
 assert.equal(replacementAccepted.status,200)
 await waitlist.getByRole('button',{name:'Refresh coverage'}).click()
 await waitlist.getByText('Delivery · Assigned',{exact:true}).waitFor()
 await page.getByRole('rowheader',{name:'Replacement volunteer',exact:true}).waitFor()
 console.log('Electron roster waitlist, cancellation, expiring replacement link and verified portal acceptance passed.')
 await selectShift('UI group change')
 await page.getByRole('button',{name:'Roster',exact:true}).click()
 await page.getByRole('button',{name:'Group bookings',exact:true}).click()
 const groupBookingPanel=page.getByRole('region',{name:'Group bookings',exact:true})
 await groupBookingPanel.getByRole('textbox',{name:'Group name'}).fill('Test group')
 await groupBookingPanel.getByRole('combobox',{name:'Role for reservation'}).click()
 await page.getByRole('option',{name:'Group helper',exact:true}).click()
 await groupBookingPanel.getByRole('textbox',{name:'Places to reserve'}).fill('2')
 await groupBookingPanel.getByRole('button',{name:'Reserve places'}).press('Enter')
 const testedGroup=groupBookingPanel.getByRole('region',{name:'Test group',exact:true})
 await testedGroup.getByRole('button',{name:'Appoint group leader'}).click()
 await testedGroup.getByRole('textbox',{name:'Group leader’s verified email'}).fill('new-owner@example.test')
 await testedGroup.getByRole('button',{name:'Grant roster access'}).press('Enter')
 await testedGroup.getByRole('button',{name:'Change group leader'}).waitFor()
 const testedBookingId=await db.prepare("SELECT id FROM volunteer_group_bookings WHERE name='Test group'").first('id')
 const requestIncrease=await runtime.dispatchFetch(origin+`/api/v1/volunteer/group-bookings/${testedBookingId}/increase-request`,{
  method:'POST',headers:{Cookie:`__Host-ovelle_session=${enrollee.token}`,Origin:origin,'X-CSRF-Token':enrollee.csrfToken,
   'Content-Type':'application/json','Idempotency-Key':'electron-group-increase'},body:JSON.stringify({additionalPlaces:1}),
 })
 assert.equal(requestIncrease.status,200)
 await groupBookingPanel.getByRole('button',{name:'Refresh bookings'}).click()
 await testedGroup.getByRole('button',{name:'Approve capacity increase request'}).click()
 await testedGroup.getByText('Capacity increase approved.',{exact:true}).waitFor()
 await testedGroup.getByText('Group helper · 3 reserved · 0 assigned · 3 held',{exact:true}).waitFor()
 const requestGroup=key=>runtime.dispatchFetch(origin+`/api/v1/volunteer/group-bookings/${testedBookingId}/release-request`,{
  method:'POST',headers:{Cookie:`__Host-ovelle_session=${enrollee.token}`,Origin:origin,'X-CSRF-Token':enrollee.csrfToken,
   'Content-Type':'application/json','Idempotency-Key':key},body:JSON.stringify({expectedHeldPlaces:3}),
 })
 assert.equal((await requestGroup('electron-group-change-one')).status,200)
 await groupBookingPanel.getByRole('button',{name:'Refresh bookings'}).click()
 await testedGroup.getByRole('button',{name:'Decline release request'}).click()
 await testedGroup.getByText('Release request declined.',{exact:true}).waitFor()
 await testedGroup.getByText('Group helper · 3 reserved · 0 assigned · 3 held',{exact:true}).waitFor()
 assert.equal((await requestGroup('electron-group-change-two')).status,200)
 await groupBookingPanel.getByRole('button',{name:'Refresh bookings'}).click()
 await testedGroup.getByRole('button',{name:'Approve release request'}).click()
 await testedGroup.getByText('Release request approved.',{exact:true}).waitFor()
 await testedGroup.getByText('Group helper · 3 reserved · 0 assigned · 0 held',{exact:true}).waitFor()
 await groupBookingPanel.getByRole('textbox',{name:'Group name'}).fill('Move test crew')
 await groupBookingPanel.getByRole('combobox',{name:'Role for reservation'}).click()
 await page.getByRole('option',{name:'Group helper',exact:true}).click()
 await groupBookingPanel.getByRole('textbox',{name:'Places to reserve'}).fill('1')
 await groupBookingPanel.getByRole('button',{name:'Reserve places'}).press('Enter')
 const movingCrew=groupBookingPanel.getByRole('region',{name:'Move test crew',exact:true})
 await movingCrew.getByRole('button',{name:'Appoint group leader'}).click()
 await movingCrew.getByRole('textbox',{name:'Group leader’s verified email'}).fill('new-owner@example.test')
 await movingCrew.getByRole('button',{name:'Grant roster access'}).press('Enter')
 await movingCrew.getByRole('button',{name:'Change group leader'}).waitFor()
 const movingId=await db.prepare("SELECT id FROM volunteer_group_bookings WHERE name='Move test crew'").first('id')
 const requestedMove=await runtime.dispatchFetch(origin+`/api/v1/volunteer/group-bookings/${movingId}/move-request`,{
  method:'POST',headers:{Cookie:`__Host-ovelle_session=${enrollee.token}`,Origin:origin,'X-CSRF-Token':enrollee.csrfToken,
   'Content-Type':'application/json','Idempotency-Key':'electron-move-request'},body:JSON.stringify({preferredDate:null,preferredRole:'Stock helper'}),
 })
 assert.equal(requestedMove.status,200)
 await groupBookingPanel.getByRole('button',{name:'Refresh bookings'}).click()
 await movingCrew.getByRole('button',{name:'Choose destination'}).click()
 await movingCrew.getByRole('combobox',{name:'Destination role'}).click()
 await page.getByRole('option',{name:'Stock helper',exact:true}).click()
 await movingCrew.getByRole('button',{name:'Approve group move'}).click()
 await groupBookingPanel.getByText('Moved to UI group change · Stock helper.',{exact:true}).waitFor()
 await groupBookingPanel.getByText('Stock helper · 1 reserved · 0 assigned · 1 held',{exact:true}).waitFor()
 console.log('Electron group leader appointment, decision controls and held-place outcomes passed.')
 await rail.getByRole('button',{name:'Service hours'}).click()
 await page.getByRole('heading',{name:'Service hours',exact:true}).waitFor()
 await page.getByRole('button',{name:'Approved',exact:true}).click()
 await page.getByRole('listitem').getByRole('button',{name:'Fixture volunteer',exact:true}).waitFor()
 await rail.getByRole('button',{name:'Administration',exact:true}).click()
 await page.getByRole('navigation',{name:'Administration views'}).getByRole('button',{name:'Staff',exact:true}).click()
 const coverageNow=Date.now()
 const coverageStart=coverageNow+60_000
 const coverageSession=await db.prepare("SELECT id FROM stage0_live_sessions WHERE account_id='owner' AND transport='desktop' ORDER BY created_at DESC LIMIT 1").first('id')
 await db.batch([
  db.prepare("INSERT INTO volunteer_occurrences VALUES('continuity-shift','org-a','program','site','Continuity fixture shift',?,?,5,'published')").bind(coverageStart,coverageStart+3600000),
  db.prepare("INSERT INTO volunteer_occurrences VALUES('continuity-past-shift','org-a','program','site','Continuity prior shift',?,?,2,'published')").bind(coverageNow-7200000,coverageNow-3600000),
  db.prepare("INSERT INTO volunteer_people VALUES('continuity-pending','org-a','Onboarding volunteer',?),('continuity-attended','org-a','Attendance volunteer',?)").bind(coverageNow,coverageNow),
  db.prepare("INSERT INTO volunteer_role_requirements VALUES('org-a','continuity-shift','coverage-role','Delivery',4),('org-a','continuity-past-shift','coverage-role','Delivery',2)"),
  db.prepare("INSERT INTO volunteer_readiness VALUES('org-a','continuity-shift','coverage-role','continuity-pending','pending',NULL,NULL),('org-a','continuity-past-shift','coverage-role','continuity-attended','ready','owner',?)").bind(coverageNow),
  db.prepare("INSERT INTO volunteer_readiness_open_events VALUES('continuity-readiness','org-a','continuity-shift','coverage-role','continuity-pending','owner',?,'coverage-opened',?)").bind(coverageSession,coverageNow),
  db.prepare("INSERT INTO volunteer_assignments VALUES('continuity-assignment','org-a','continuity-past-shift','continuity-attended','coverage-role','confirmed',?)").bind(coverageNow),
  db.prepare("INSERT INTO volunteer_attendance VALUES('org-a','continuity-assignment',?,?)").bind(coverageNow-7200000,coverageNow-3600000),
  db.prepare("INSERT INTO volunteer_hours_submissions VALUES('continuity-hours','org-a','continuity-assignment',?,?,0,'pending')").bind(coverageNow-7200000,coverageNow-3600000),
  db.prepare("INSERT INTO volunteer_correction_requests VALUES('continuity-correction','org-a','continuity-assignment','Correct fixture attendance','owner',?,'coverage-filed',?)").bind(coverageSession,coverageNow),
  db.prepare("INSERT INTO volunteer_group_bookings(organization_id,id,occurrence_id,role_id,name,reserved_places,held_places,leader_account_id,released_at,created_at) VALUES('org-a','continuity-group','continuity-shift','coverage-role','Coverage contact group',1,1,'coordinator',NULL,?)").bind(coverageNow),
 ])
 const coverage=page.getByRole('region',{name:'Staff coverage'})
 await coverage.getByRole('button',{name:'Refresh coverage'}).click()
 const continuityDialog=page.getByRole('dialog',{name:'Assign coverage'})
 const workTypes=[
  ['shift','continuity-shift','Continuity fixture shift','Shift coverage'],
  ['hours','continuity-hours','Continuity prior shift','Hours review for Attendance volunteer'],
  ['onboarding','continuity-readiness','Continuity fixture shift','Onboarding review for Onboarding volunteer'],
  ['correction','continuity-correction','Continuity prior shift','Attendance correction for Attendance volunteer'],
  ['group-contact','continuity-group','Coverage contact group','Group contact'],
 ]
 for(const [kind,workId,title,label] of workTypes){
  const row=coverage.getByRole('listitem').filter({hasText:title}).filter({hasText:label})
  await row.getByRole('button',{name:'Manage coverage'}).click()
  await continuityDialog.getByRole('combobox',{name:'Replacement'}).click()
  await page.getByRole('option',{name:'Owner',exact:true}).click()
  await continuityDialog.getByRole('button',{name:'Assign coverage'}).click()
  await row.getByText(/Owner until/).waitFor()
  await row.getByRole('button',{name:'Manage coverage'}).click()
  await continuityDialog.getByRole('button',{name:'Clear coverage'}).click()
  await row.getByText(/Unassigned/).waitFor()
  const history=await db.prepare("SELECT source_membership_id AS source, recipient_membership_id AS recipient, actor_account_id AS actor FROM staff_continuity_events WHERE work_kind=? AND work_id=? ORDER BY rowid").bind(kind,workId).all()
  assert.deepEqual(history.results,[{source:null,recipient:'owner:org-a',actor:'owner'},{source:'owner:org-a',recipient:null,actor:'owner'}])
 }
 console.log('Electron assigned and cleared coverage for shifts, hours, onboarding, corrections and active group contacts against the isolated Worker.')

 assert.equal((await page.evaluate(()=>window.ovelleWorkflow.request({operation:'incidentAccess',organizationId:'org-a'}))).manage,true)
 const reporting=page.getByRole('region',{name:'Restricted incident reports'})
 await reporting.getByRole('combobox',{name:'Assigned incident reviewer',exact:true}).click()
 await page.getByRole('option',{name:'Owner',exact:true}).click()
 await reporting.getByRole('button',{name:'Save reviewer'}).press('Enter')
 await reporting.getByText('No cases to review.').waitFor()
 const privateFacts='Restricted native reviewer test report'
 await db.prepare(`INSERT INTO incident_reports(organization_id,id,reporter_account_id,reporter_transport,facts,occurred_at,reported_at,request_key)
    VALUES('org-a','native-incident','coordinator','desktop',?,NULL,?,'native-incident-fixture')`).bind(privateFacts,Date.now()).run()
 await reporting.getByRole('button',{name:'Refresh incident access'}).press('Enter')
 await reporting.getByRole('button',{name:'Open case'}).press('Enter')
 const reviewing=page.getByRole('dialog',{name:'Review incident'})
 await reviewing.getByText(privateFacts,{exact:true}).waitFor()
 await reviewing.getByLabel('Staff assessment',{exact:true}).fill('Reviewed in the isolated fixture')
 await reviewing.getByRole('button',{name:'Record review'}).press('Enter')
 await reviewing.waitFor({state:'hidden'})
 assert.equal(await db.prepare("SELECT assessment FROM incident_reviews WHERE incident_id='native-incident'").first('assessment'),'Reviewed in the isolated fixture')
 assert.equal(await page.getByText(privateFacts,{exact:true}).count(),0)
 assert.equal(await db.prepare('SELECT count(*) AS n FROM volunteer_hours_decisions').first('n'),4)
 const adjustments=page.getByRole('region',{name:'Restricted volunteer adjustments'})
 await adjustments.getByRole('combobox',{name:'Assigned adjustment reviewer'}).click()
 await page.getByRole('option',{name:'Owner',exact:true}).click()
 await adjustments.getByRole('button',{name:'Save adjustment reviewer'}).press('Enter')
 await adjustments.getByText('No adjustment requests to review.').waitFor()
 const personForRecognition=await db.prepare("SELECT id FROM volunteer_people WHERE display_name='UI New Person Revised'").first('id')
 const stamp=Date.now()
 const seriesStart=stamp-5*86400000
 const fixtureRole='recognition-role', fixtureShift='recognition-fixture-shift', fixtureAssignment='recognition-fixture-assignment'
 await db.batch([
  db.prepare("INSERT INTO volunteer_occurrences VALUES(?,'org-a','program','site','Recognition fixture',?,?,1,'published')").bind(fixtureShift,seriesStart,seriesStart+12*3600000),
  db.prepare("INSERT INTO volunteer_role_requirements VALUES('org-a',? ,? ,'Volunteer',1)").bind(fixtureShift,fixtureRole),
  db.prepare("INSERT INTO volunteer_readiness VALUES('org-a',?,?,?,'ready','owner',?)").bind(fixtureShift,fixtureRole,personForRecognition,stamp),
  db.prepare("INSERT INTO volunteer_assignments VALUES(?,'org-a',?,?,?,'confirmed',?)").bind(fixtureAssignment,fixtureShift,personForRecognition,fixtureRole,stamp),
  db.prepare("INSERT INTO volunteer_hours_submissions VALUES('recognition-hours','org-a',?,?,?,0,'approved')").bind(fixtureAssignment,seriesStart,seriesStart+12*3600000),
  db.prepare("INSERT INTO volunteer_hours_decisions VALUES('recognition-approval','org-a','recognition-hours','owner','approve',600,NULL,?)").bind(stamp),
  db.prepare("INSERT INTO volunteer_recognition_preferences VALUES('coordinator','recognition-consent','coordinator@example.test',?)").bind(stamp),
  db.prepare(`INSERT INTO volunteer_portal_invitations (id,token_digest,organization_id,occurrence_id,role_id,person_id,contact_proof,issuer_membership_id,issuer_membership_version,created_at,expires_at,account_id,assignment_id)
    VALUES('recognition-invite',?,'org-a',?,?,?,?,
      (SELECT id FROM organization_memberships WHERE organization_id='org-a' AND account_id='owner'),1,?,?,'coordinator',?)`)
    .bind('a'.repeat(64),fixtureShift,fixtureRole,personForRecognition,'b'.repeat(43),stamp,stamp+3600000,fixtureAssignment),
 ])
 await rail.getByRole('button',{name:'Volunteers'}).click()
 await page.getByRole('button',{name:'UI New Person Revised',exact:true}).click()
 const recognition=page.getByRole('region',{name:'Volunteer recognition'})
 await recognition.getByText('25 approved hours',{exact:true}).waitFor()
 const thankYou=recognition.getByRole('button',{name:'Queue private thank-you for 10 approved hours'})
 await thankYou.focus()
 await page.keyboard.press('Enter')
 await recognition.getByText('Queued',{exact:true}).waitFor()
 assert.equal(await recognition.getByRole('button',{name:'Queue private thank-you for 10 approved hours'}).count(),0)
 assert.equal(await db.prepare("SELECT count(*) AS count FROM volunteer_recognition_outbox WHERE state='queued'").first('count'),1)
 console.log('Electron recognition queued one scoped, opted-in milestone through desktop IPC.')
 const support=page.getByRole('region',{name:'Volunteer support',exact:true})
 await support.getByRole('button',{name:'Record support request'}).press('Enter')
 const intake=page.getByRole('dialog',{name:'Record support request',exact:true})
 await intake.getByRole('textbox',{name:'Volunteer’s request'}).fill('Needs directions to the service site.')
 await intake.getByRole('button',{name:'Record request',exact:true}).press('Enter')
 await support.getByText('Support request recorded.',{exact:true}).waitFor()
 await rail.getByRole('button',{name:'Service hours'}).click()
 await page.getByRole('button',{name:'Follow-up',exact:true}).click()
 await support.getByText('Needs directions to the service site.',{exact:true}).waitFor()
 await support.getByRole('button',{name:'Review support request'}).press('Enter')
 const supportEdit=page.getByRole('dialog',{name:'Review support request',exact:true})
 await supportEdit.getByRole('combobox',{name:'Assigned coordinator'}).click()
 await page.getByRole('option',{name:'Owner',exact:true}).click()
 await supportEdit.getByRole('combobox',{name:'Request status'}).click()
 await page.getByRole('option',{name:'Closed',exact:true}).click()
 const due=new Date(Date.now()+86_400_000)
 const localDue=new Date(due.getTime()-due.getTimezoneOffset()*60_000).toISOString().slice(0,16)
 await fillOvelleDateTime(page,'Follow-up due',localDue)
 await supportEdit.getByLabel('Update for the volunteer').fill('The site is next to the community center.')
 await supportEdit.getByLabel('Private staff note').fill('Remember to update the site handout.')
 await supportEdit.getByRole('button',{name:'Save support update'}).press('Enter')
 await support.getByText('Support request updated.',{exact:true}).waitFor()
 assert.deepEqual(await db.prepare(`SELECT state,assignee_id,due_at,internal_note FROM volunteer_support_updates
   WHERE organization_id='org-a'`).first(), {state:'closed',assignee_id:'owner:org-a',due_at:new Date(localDue).getTime(),internal_note:'Remember to update the site handout.'})
 console.log('Electron recorded, triaged, assigned and closed a routine support request through desktop IPC.')

 await rail.getByRole('button',{name:'Administration',exact:true}).click()
 await page.getByRole('navigation',{name:'Administration views'}).getByRole('button',{name:'Staff',exact:true}).click()
 await adjustments.getByRole('button',{name:'Enter an assisted request'}).press('Enter')
 const assisted=page.getByRole('dialog',{name:'Enter an assisted request'})
 await assisted.getByRole('combobox',{name:'Volunteer'}).click()
 await page.getByRole('option',{name:'Coordinator',exact:true}).click()
 const requestedAdjustment='A lighter lifting task'
 await assisted.getByRole('textbox',{name:'Practical adjustment'}).fill(requestedAdjustment)
 await assisted.getByRole('button',{name:'Save assisted request'}).press('Enter')
 await assisted.waitFor({state:'hidden'})
 await adjustments.getByRole('button',{name:'Review adjustment'}).press('Enter')
 const reviewingAdjustment=page.getByRole('dialog',{name:'Review adjustment'})
 await reviewingAdjustment.getByText(requestedAdjustment,{exact:true}).waitFor()
 await reviewingAdjustment.getByRole('combobox',{name:'Adjustment outcome'}).click()
 await page.getByRole('option',{name:'Alternative offered',exact:true}).click()
 await reviewingAdjustment.getByRole('textbox',{name:'Response to the volunteer'}).fill('A supplies check-in role is available')
 await reviewingAdjustment.getByRole('button',{name:'Save adjustment outcome'}).press('Enter')
 await reviewingAdjustment.waitFor({state:'hidden'})
 await adjustments.getByText('Alternative offered',{exact:true}).waitFor()
 assert.equal(await db.prepare('SELECT plan FROM accommodation_responses').first('plan'),'A supplies check-in role is available')
 assert.equal(await page.getByText(requestedAdjustment,{exact:true}).count(),0)
 console.log('Electron recorded a private assisted adjustment and a versioned alternative outcome.')
 await checkAccountMenu(page, db)
 const uiApproved = await db.prepare(`SELECT d.approved_minutes FROM volunteer_hours_decisions d JOIN volunteer_hours_submissions h ON h.id=d.submission_id AND h.organization_id=d.organization_id JOIN volunteer_assignments a ON a.id=h.assignment_id AND a.organization_id=h.organization_id JOIN volunteer_occurrences o ON o.id=a.occurrence_id AND o.organization_id=a.organization_id WHERE o.title='UI-created shift revised' AND d.decision='approve'`).first('approved_minutes')
 assert.equal(uiApproved,45)
 // A second synthetic passkey-verified account starts with no organizations.
 const newBoot=await runtime.dispatchFetch(`${origin}/__fixture/bootstrap`,{method:'POST',headers:{'X-Fixture-Control':control,'X-Fixture-Account':'new-owner'}})
 assert.equal(newBoot.status,200); const newBrowser=await newBoot.json()
 await context.addCookies([{name:'__Host-ovelle_session',value:newBrowser.token,domain:'dev.ovelle.org',path:'/',secure:true,httpOnly:true,sameSite:'Strict'}])
 approvalOpened=new Promise(resolve=>{receiveApproval=resolve})
 const nextModalOpened=app.waitForEvent('window')
 await page.getByRole('button',{name:'Sign in to an existing account'}).click()
 const nextModal=await nextModalOpened
 await nextModal.getByRole('link',{name:'Continue with a provider in your browser'}).click()
 await browserPage.goto(await approvalOpened)
 await browserPage.getByRole('button',{name:'Approve device'}).click()
 await page.getByLabel('Organization name').fill('UI New Organization')
 await page.getByLabel('Organization contact email').fill('org@example.test')
 await page.getByLabel('Home office address').fill('First office')
 await page.getByRole('button',{name:'Continue',exact:true}).click()
 await page.getByLabel('Program title').fill('First program')
 await page.getByLabel('Event address').fill('First site')
 await page.getByRole('button',{name:'Review details'}).click()
 await page.getByRole('button',{name:'Create organization'}).click()
 await page.getByText('UI New Organization',{exact:true}).first().waitFor()
 const newOrganization=await db.prepare("SELECT id FROM organizations WHERE name='UI New Organization' AND owner_account_id='new-owner'").first()
 assert.ok(newOrganization)
 await rail.getByRole('button',{name:'Administration',exact:true}).press('Enter')
 await page.getByRole('button',{name:'Edit organization'}).press('Enter')
 const editor=page.getByRole('dialog',{name:'Edit organization'})
 await editor.getByLabel('Organization name').fill('Revised Organization')
 await editor.getByLabel('Contact email').fill('revised@example.test')
 await editor.getByLabel('Time zone').fill('America/New_York')
 await editor.getByRole('button',{name:'Save changes'}).press('Enter')
 await editor.waitFor({state:'hidden'})
 assert.deepEqual({ ...await db.prepare('SELECT name,contact_email,time_zone,version FROM organizations WHERE id=?').bind(newOrganization.id).first() },
  {name:'Revised Organization',contact_email:'revised@example.test',time_zone:'America/New_York',version:2})
 const groupPolicy=page.getByRole('region',{name:'Group signup policy'})
 await groupPolicy.getByText('New signup links close when the shift starts.',{exact:true}).waitFor()
 await groupPolicy.getByRole('textbox',{name:'Minutes before the shift starts'}).fill('30')
 await groupPolicy.getByRole('button',{name:'Save group signup policy'}).press('Enter')
 await groupPolicy.getByText('New signup links close 30 minutes before the shift starts.',{exact:true}).waitFor()
 assert.deepEqual({ ...await db.prepare('SELECT cutoff_minutes,version FROM organization_group_signup_policies WHERE organization_id=?').bind(newOrganization.id).first() },
  {cutoff_minutes:30,version:1})
 assert.equal(await db.prepare('SELECT count(*) AS changes FROM organization_group_signup_policy_events WHERE organization_id=? AND previous_cutoff_minutes=0 AND cutoff_minutes=30').bind(newOrganization.id).first('changes'),1)
 await db.batch([
  db.prepare("INSERT INTO organization_memberships(id,organization_id,account_id,preset) VALUES('receiving-admin',?,'coordinator','admin')").bind(newOrganization.id),
  db.prepare("INSERT INTO passkey_users(account_id,user_handle) VALUES('coordinator',?)").bind('c'.repeat(43)),
  db.prepare("INSERT INTO passkey_credentials(id,account_id,public_key,counter,device_type,backed_up,transports,name,created_at) VALUES('receiving-passkey','coordinator','AA',0,'singleDevice',0,'[]','Fixture',?)").bind(Date.now()),
 ])
 await page.getByRole('button',{name:'Staff',exact:true}).press('Enter')
 await page.getByRole('combobox',{name:'Receiving administrator'}).click()
 await page.getByRole('option',{name:'Coordinator (coordinator@example.test)'}).click()
 await page.getByRole('button',{name:'Review transfer'}).press('Enter')
 const confirmation=page.getByRole('dialog',{name:'Revised Organization'})
 await confirmation.getByText(/Coordinator \(coordinator@example\.test\)/).waitFor()
 assert.equal(await db.prepare('SELECT count(*) AS n FROM ownership_transfer_requests').first('n'),0)
 await confirmation.getByRole('button',{name:'Request transfer'}).press('Enter')
 await page.getByText('Ownership transfer requested.',{exact:true}).waitFor()
 const transfer=await db.prepare('SELECT id,target_membership_id,version FROM ownership_transfer_requests WHERE organization_id=?').bind(newOrganization.id).first()
 assert.equal(transfer?.target_membership_id,'receiving-admin')
 assert.equal(await db.prepare('SELECT owner_account_id FROM organizations WHERE id=?').bind(newOrganization.id).first('owner_account_id'),'new-owner')

 const targetBootstrap=await runtime.dispatchFetch(`${origin}/__fixture/bootstrap`,{method:'POST',headers:{
  'X-Fixture-Control':control,'X-Fixture-Account':'coordinator','X-Fixture-Transport':'desktop',
 }})
 assert.equal(targetBootstrap.status,200)
 const target=await targetBootstrap.json()
 const ownershipPath=`${origin}/api/v1/native/organizations/${newOrganization.id}/ownership-transfer`
 const accepted=await runtime.dispatchFetch(ownershipPath+'/'+transfer.id+'/accept',{method:'POST',headers:{
  Authorization:`Bearer ${target.token}`,'Content-Type':'application/json','Idempotency-Key':'electron-ownership-accept',
 },body:JSON.stringify({expectedVersion:transfer.version})})
 assert.equal(accepted.status,200)
 await page.getByRole('button',{name:'Refresh',exact:true}).press('Enter')
 await page.getByText('coordinator@example.test · Owner · active',{exact:true}).waitFor()
 assert.equal(await page.getByRole('button',{name:'Invite staff',exact:true}).count(),0)
 assert.equal(await db.prepare('SELECT owner_account_id FROM organizations WHERE id=?').bind(newOrganization.id).first('owner_account_id'),'coordinator')
 console.log('Electron + Chromium + local Stage 0 fixture: browser approval, organization setup, settings and group signup policy, schedule, eligibility, roster, hours correction, replacement and explicit ownership handoff passed with synthetic sessions and disposable data.')
} finally {
 if(browserApp)await browserApp.close()
 if(app)await app.close()
 if(userData)console.log('Preserved isolated test profile:',userData)
 if(server?.listening)await new Promise(resolve=>{server.closeAllConnections();server.close(resolve)})
 await runtime.dispose()
}
