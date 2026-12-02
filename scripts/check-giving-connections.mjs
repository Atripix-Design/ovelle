import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import { chromium } from 'playwright'

// This fixture exercises renderer behavior only. It never connects to providers
// or reads live donor data; backend reconciliation is tested separately.
const root=process.cwd(),directory=await mkdtemp(join(root,'.giving-ui-test-'))
let server,browser
try {
  await writeFile(join(directory,'index.html'),'<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="./fixture.jsx"></script></body></html>')
  await writeFile(join(directory,'fixture.jsx'),`
import React from 'react'
import { createRoot } from 'react-dom/client'
import '@ovelle/ui/styles.css'
import '/apps/desktop/src/renderer/src/workflow.css'
import '/apps/desktop/src/renderer/src/workspace.css'
import { WorkspaceConnections } from '/apps/desktop/src/renderer/src/WorkspaceConnections.tsx'
const id='a'.repeat(64)
window.fixtureCalls=[]
window.fixtureStatuses={square:'authorized',stripe:'authorization_saved',justGiving:'authorization_saved'}
const request=async input=>{
  window.fixtureCalls.push(input)
  if(input.operation==='squareStatus')return {authorization:window.fixtureStatuses.square,authorizationId:id}
  if(['squareStart','stripeStart','justGivingStart'].includes(input.operation))return {opened:true}
  if(input.operation==='stripeStatus')return {authorization:window.fixtureStatuses.stripe,authorizationId:id}
  if(input.operation==='justGivingStatus')return {authorization:window.fixtureStatuses.justGiving,authorizationId:id}
  if(input.operation==='giving')return {records:[{id:'gift',supporter:'Example donor',fund:'Pantry',amountCents:800,date:'2026-11-01',status:'received',intervalCount:null,intervalUnit:null}],truncated:false}
  if(input.operation==='stripePreview')return {createdLt:1796000000,unlinkedRefundCount:0,unlinkedDisputeCount:0,payments:[{id:'ch_test',status:'succeeded',paid:true,amount:1000,currency:'USD',created:1795000000,netAmount:800,refundConsistency:'matched',disputeCount:0,hasUnsettledRefund:false,donorMatch:'not_identified',match:null}]}
  if(input.operation==='squarePreview')return {beginTime:'2026-09-01T00:00:00Z',endTime:'2026-12-01T00:00:00Z',unlinkedRefundCount:0,payments:[{id:'payment',status:'COMPLETED',amount:800,currency:'USD',createdAt:'2026-11-01T00:00:00Z',netAmount:800,refundConsistency:'matched',donorMatch:'not_identified',match:null}]}
  if(input.operation==='justGivingPreview')return {start:1793000000000,end:1795600000000,donations:[{reference:'DON-1',date:'2026-11-01T12:00:00Z',currency:'GBP',amount:12.5,status:'Completed',frequency:'Monthly',duplicateReference:true}]}
  if(input.operation==='stripeLink'||input.operation==='squareLink')return {recordId:input.recordId}
  if(input.operation==='stripeRetire'||input.operation==='justGivingRetire')return {retired:true}
  if(input.operation==='squareRevoke')return {outcome:'revoked'}
  throw new Error('Unexpected fixture request')
}
createRoot(document.getElementById('root')).render(<div className="workflow-app" data-workspace><WorkspaceConnections organizationId="org-a" request={request}/></div>)
`)
  server=await createServer({root,plugins:[react()],server:{host:'127.0.0.1',port:0,strictPort:false},logLevel:'error'})
  await server.listen()
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH || '/usr/bin/google-chrome',args:['--no-sandbox']})
  const page=await browser.newPage({viewport:{width:1100,height:760}})
  const errors=[];page.on('pageerror',error=>errors.push(String(error)))
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/${relative(root,directory)}/index.html`)
  const row=name=>page.getByRole('listitem').filter({hasText:name}).getByRole('button',{name:'Review connection'})
  await row('Square').click()
  const outsideDialog=page.getByRole('dialog',{name:'Connect Square'})
  await outsideDialog.getByText('Information requested').click()
  assert.equal(await outsideDialog.isVisible(),true,'Clicks inside keep the drawer open')
  await page.mouse.click(20, 400)
  await outsideDialog.waitFor({state:'hidden'})
  assert.equal(await row('Square').evaluate(element=>element===document.activeElement),true,'Outside dismissal restores focus')
  for (const [name, key, operation] of [['Square','square','squareStart'],['Stripe','stripe','stripeStart'],['JustGiving','justGiving','justGivingStart']]) {
    await page.evaluate(key=>{window.fixtureStatuses[key]='not_authorized'},key)
    await row(name).click()
    const connection=page.getByRole('dialog',{name:`Connect ${name}`})
    await connection.getByRole('button',{name:'Refresh status'}).click()
    if (process.env.GIVING_CAPTURE && name==='Square') await page.screenshot({path:process.env.GIVING_CAPTURE})
    await connection.getByRole('button',{name:'Connect',exact:true}).click()
    await connection.getByText(/opened in your browser/).waitFor()
    assert.ok((await page.evaluate(()=>window.fixtureCalls)).some(call=>call.operation===operation))
    await connection.getByRole('button',{name:'Close'}).click()
  }
  await page.evaluate(()=>{window.fixtureStatuses={square:'authorized',stripe:'authorization_saved',justGiving:'authorization_saved'}})
  await page.reload()
  await row('JustGiving').click()
  let dialog=page.getByRole('dialog',{name:'Connect JustGiving'})
  await dialog.getByRole('button',{name:'Review donations'}).click()
  await dialog.getByText('Donation · DON-1').waitFor()
  assert.match(await dialog.innerText(),/Duplicate reference needs review/)
  assert.match(await dialog.innerText(),/not imported or included in totals/)
  await dialog.getByRole('button',{name:'Remove access'}).click()
  await dialog.getByText(/First disconnect the app in Blackbaud Marketplace/).waitFor()
  await dialog.getByRole('button',{name:'Confirm removal'}).click()
  assert.ok((await page.evaluate(()=>window.fixtureCalls)).some(call=>call.operation==='justGivingRetire' && call.confirmedRemovedInBlackbaud && call.authorizationId==='a'.repeat(64)))
  await dialog.getByRole('button',{name:'Close'}).click()
  await row('Stripe').click();dialog=page.getByRole('dialog',{name:'Connect Stripe'})
  await dialog.getByRole('button',{name:'Review recent payments'}).click()
  await dialog.getByRole('button',{name:'Match donation'}).click()
  await dialog.getByRole('combobox',{name:'Recorded donation'}).click()
  await dialog.getByRole('option',{name:/Example donor/}).click()
  await dialog.getByRole('button',{name:'Confirm match'}).click()
  assert.ok((await page.evaluate(()=>window.fixtureCalls)).some(call=>call.operation==='stripeLink' && call.chargeId==='ch_test' && call.recordId==='gift'))
  await page.evaluate(()=>{window.fixtureStatuses.stripe='attention_required'})
  await dialog.getByRole('button',{name:'Refresh status'}).click()
  await dialog.getByText(/Uninstall the app in Stripe, then remove access here/).waitFor()
  assert.equal(await dialog.getByRole('button',{name:'Remove access'}).isEnabled(),true)
  await dialog.getByRole('button',{name:'Close'}).click()
  await row('JustGiving').click();dialog=page.getByRole('dialog',{name:'Connect JustGiving'})
  await page.evaluate(()=>{window.fixtureStatuses.justGiving='attention_required'})
  await dialog.getByRole('button',{name:'Refresh status'}).click()
  await dialog.getByText(/Remove the app in Blackbaud, then remove access here/).waitFor()
  assert.equal(await dialog.getByRole('button',{name:'Remove access'}).isEnabled(),true)
  await dialog.getByRole('button',{name:'Close'}).click()
  await page.setViewportSize({width:360,height:640})
  await row('Square').click();dialog=page.getByRole('dialog',{name:'Connect Square'})
  const mobileBounds=await dialog.boundingBox()
  assert.ok(mobileBounds && mobileBounds.x>=0 && mobileBounds.x+mobileBounds.width<=360,'Connection drawer fits the compact viewport')
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'Connection drawer does not cause horizontal page overflow')
  await dialog.getByRole('button',{name:'Review recent payments'}).click()
  await dialog.getByRole('button',{name:'Match donation'}).click()
  await dialog.getByRole('combobox',{name:'Recorded donation'}).click()
  await dialog.getByRole('option',{name:/Example donor/}).click()
  await dialog.getByRole('button',{name:'Confirm match'}).click()
  assert.ok((await page.evaluate(()=>window.fixtureCalls)).some(call=>call.operation==='squareLink' && call.paymentId==='payment' && call.recordId==='gift'))
  assert.deepEqual(errors,[])
  console.log('Giving connection fixture passed: report review, recovery, Stripe and Square matching, and compact layout.')
} finally {
  await browser?.close()
  await server?.close()
  await rm(directory,{recursive:true,force:true})
}
