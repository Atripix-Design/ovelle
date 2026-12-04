import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const source=`import React from 'react'; import {createRoot} from 'react-dom/client'; import {WorkspaceStaff} from './apps/desktop/src/renderer/src/WorkspaceStaff';
window.calls=[];
const incoming=new URLSearchParams(location.search).has('receiving');
window.verificationExpired=incoming;
window.transferAccepted=false;
const request=async input=>{window.calls.push(input); switch(input.operation){
case 'staffMembers': if(incoming)return {memberships:[{id:'receiver',displayName:'Receiving admin',email:'receiver@example.test',isOwner:window.transferAccepted,preset:'admin',state:'active',version:1}]}; return {memberships:[{id:'owner',displayName:'Owner',email:'owner@example.test',isOwner:true,preset:'admin',state:'active',version:1},{id:'member',displayName:'Staff Member',email:'staff@example.test',isOwner:false,preset:'coordinator',state:'active',version:1}]};
case 'staffInvitations':return {invitations:[]}; case 'accountProfile':return {email:incoming?'receiver@example.test':'owner@example.test'};
case 'staffContinuity':return {items:[],nextCursor:null};
case 'accommodationAccess':return {manage:false,review:false,reviewer:null};
case 'incidentAccess':return {manage:false,review:false,report:false,reviewer:null};
case 'ownershipTransfer':return {organizationName:'Garden Volunteers',organizationVersion:1,isOwner:!incoming||window.transferAccepted,isAdministrator:true,verificationExpiresAt:window.verificationExpired?Date.now()-1000:Date.now()+300000,pending:incoming&&!window.transferAccepted?{id:'incoming-transfer',version:1,direction:'incoming',expiresAt:Date.now()+900000,initiatorName:'Prior owner',initiatorEmail:'prior@example.test',recipientName:'Receiving admin',recipientEmail:'receiver@example.test'}:null};
case 'acceptOwnershipTransfer':window.transferAccepted=true;return {};
case 'staffMember':return {version:1,grants:[{action:'program.read',scope:{kind:'program_location',programId:'program'}}]};
case 'volunteerGrants':return {version:1,truncated:false,grants:[{action:'assignment.manage',programId:'program',locationId:'site'}]};
case 'createStaffInvitation':return {state:'pending'};
case 'replaceStaffGrants': case 'revokeStaffMembership':return {};
default:throw new Error('Missing staff workspace fixture for '+input.operation);}};
createRoot(document.getElementById('root')).render(React.createElement(WorkspaceStaff,{organizationId:'org',programs:[{id:'program',name:'Program'},{id:'other',name:'Other program'}],locations:[{id:'site',name:'Site'},{id:'other-site',name:'Other site'}],guest:false,request}));`
const result=await build({stdin:{contents:source,resolveDir:process.cwd(),loader:'tsx'},bundle:true,format:'esm',platform:'browser',jsx:'automatic',loader:{'.css':'empty'},write:false})
const browser=await chromium.launch({headless:true})
try {
 const page=await browser.newPage({viewport:{width:1280,height:900}})
 await page.route('**/*',route=>route.request().url().endsWith('/app.js')?route.fulfill({status:200,contentType:'text/javascript',body:result.outputFiles[0].text}):route.fulfill({status:200,contentType:'text/html',body:'<div id="root"></div><script type="module" src="/app.js"></script>'}))
 await page.goto('https://fixture.test/')
 await page.getByText('owner@example.test · Owner · active').waitFor()
 await page.getByRole('button',{name:'Invite staff'}).click()
 await page.getByLabel('Email address').fill('new@example.test')
 const volunteerGroup=page.locator('details').filter({has:page.locator('summary').filter({hasText:'Volunteer work'})})
 assert.equal(await volunteerGroup.evaluate(node=>node.open),false)
 await volunteerGroup.locator('summary').focus()
 await page.keyboard.press('Enter')
 await page.getByLabel('Manage assignments').check()
 assert.match(await volunteerGroup.locator('summary').innerText(),/1 selected/)
 await volunteerGroup.locator('summary').click()
 assert.equal(await volunteerGroup.evaluate(node=>node.open),false)
 assert.match(await volunteerGroup.locator('summary').innerText(),/1 selected/)
 await page.getByRole('button',{name:'Add another scope'}).click()
 await page.getByRole('combobox',{name:'Program'}).click()
 await page.getByRole('option',{name:'Other program'}).click()
 await page.getByRole('combobox',{name:'Location'}).click()
 await page.getByRole('option',{name:'Other site'}).click()
 await volunteerGroup.locator('summary').click()
 await page.getByLabel('Manage attendance').check()
 await page.getByRole('button',{name:'Send invitation'}).click()
 await page.waitForFunction(()=>window.calls.some(call=>call.operation==='createStaffInvitation'))
 const invite=await page.evaluate(()=>window.calls.find(call=>call.operation==='createStaffInvitation'))
 assert.deepEqual(invite.grants,[{action:'program.read',scope:{kind:'program_location',programId:'program'}},{action:'program.read',scope:{kind:'program_location',programId:'other'}}])
 assert.deepEqual(invite.volunteerGrants,[{action:'assignment.manage',programId:'program',locationId:'site'},{action:'attendance.manage',programId:'other',locationId:'other-site'}])
 await page.getByRole('button',{name:'Edit access'}).click()
 await page.locator('strong').filter({hasText:'Manage assignments'}).waitFor()
 await page.getByRole('combobox',{name:'Permission to add'}).click()
 await page.getByRole('option',{name:'Review service hours'}).click()
 await page.getByRole('button',{name:'Add permission'}).click()
 await page.getByRole('button',{name:'Save access'}).click()
 await page.waitForFunction(()=>window.calls.some(call=>call.operation==='replaceStaffGrants'))
 const changed=await page.evaluate(()=>window.calls.find(call=>call.operation==='replaceStaffGrants'))
 assert.equal(changed.expectedVersion,1);assert.equal(changed.grants.length,1)
 assert.deepEqual(changed.volunteerGrants.map(grant=>grant.action),['assignment.manage','hours.review'])
 await page.getByRole('button',{name:'Remove access'}).click()
 assert.equal(await page.evaluate(()=>window.calls.some(call=>call.operation==='revokeStaffMembership')),false)
 await page.getByRole('dialog').getByRole('button',{name:'Remove access'}).click()
 await page.waitForFunction(()=>window.calls.some(call=>call.operation==='revokeStaffMembership'))
 await page.goto('https://fixture.test/?receiving')
 await page.getByRole('button',{name:'Review transfer'}).press('Enter')
 const transfer=page.getByRole('dialog',{name:'Garden Volunteers'})
 await transfer.getByText(/Prior owner/).waitFor()
 assert.equal(await transfer.getByRole('button',{name:'Accept ownership'}).isEnabled(),false)
 assert.equal(await page.evaluate(()=>window.calls.some(call=>call.operation==='acceptOwnershipTransfer')),false)
 await transfer.getByRole('button',{name:'Go back'}).click()
 await page.evaluate(()=>{window.verificationExpired=false})
 await page.getByRole('button',{name:'Refresh',exact:true}).click()
 await page.getByRole('button',{name:'Review transfer'}).press('Enter')
 await transfer.getByRole('button',{name:'Accept ownership'}).press('Enter')
 await page.getByText('Ownership transferred.',{exact:true}).waitFor()
 const acceptance=await page.evaluate(()=>window.calls.find(call=>call.operation==='acceptOwnershipTransfer'))
 assert.equal(acceptance.organizationId,'org')
 assert.equal(acceptance.transferId,'incoming-transfer')
 assert.equal(acceptance.expectedVersion,1)
 console.log('Staff workspace: invitations, permission edits, removal and reverified recipient confirmation passed with fixture requests.')
} finally {await browser.close()}
