import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const result=await build({stdin:{contents:"import React from 'react'; import {createRoot} from 'react-dom/client'; import Page from './apps/web/src/StaffInvitationPage'; createRoot(document.getElementById('root')).render(React.createElement(React.StrictMode,null,React.createElement(Page)));",resolveDir:process.cwd(),loader:'tsx'},bundle:true,format:'esm',platform:'browser',jsx:'automatic',loader:{'.css':'empty'},write:false})
const browser=await chromium.launch({headless:true}),token='T'.repeat(43),csrf='C'.repeat(43)
try {
 const context=await browser.newContext({serviceWorkers:'block'}),calls=[]
 let signedIn=false,assurance='authenticated'
 await context.route('**/*',async route=>{
  const request=route.request(),url=new URL(request.url())
  if(url.origin!=='https://dev.ovelle.org')return route.abort()
  if(url.pathname==='/account/staff-invitation')return route.fulfill({status:200,contentType:'text/html',body:'<div id="root"></div><script type="module" src="/invitation.js"></script>'})
  if(url.pathname==='/invitation.js')return route.fulfill({status:200,contentType:'text/javascript',body:result.outputFiles[0].text})
  if(url.pathname==='/api/v1/me')return route.fulfill({status:signedIn?200:401,json:signedIn?{account:{email:'staff@example.test'},session:{assurance},csrfToken:csrf}:{error:'unauthenticated'}})
  if(url.pathname==='/api/v1/invitations/preview'){calls.push({path:url.pathname,headers:request.headers()});return route.fulfill({status:200,json:{organizationName:'Example organization',state:'pending',expiresAt:Date.now()+60000,requiresPasskey:true}})}
  if(url.pathname==='/api/v1/invitations/accept'){calls.push({path:url.pathname,headers:request.headers(),body:request.postDataJSON()});return route.fulfill({status:200,json:{state:'active'}})}
  return route.abort()
 })
 const page=await context.newPage()
 await page.goto(`https://dev.ovelle.org/account/staff-invitation#token=${token}`)
 await page.getByRole('button',{name:'Check sign-in'}).waitFor()
 assert.equal(new URL(page.url()).hash,'');assert.equal(calls.length,0)
 signedIn=true;await page.getByRole('button',{name:'Check sign-in'}).click()
 await page.getByRole('button',{name:'Check verification'}).waitFor()
 assert.equal(await page.getByRole('button',{name:'Accept invitation'}).count(),0)
 assert.equal(calls[0].headers['x-invitation-token'],token)
 assurance='passkey';await page.getByRole('button',{name:'Check verification'}).click()
 await page.getByRole('button',{name:'Accept invitation'}).click()
 await page.getByText('Invitation accepted. You can now sign in to the Ovelle app.').waitFor()
 const accepted=calls.find(call=>call.path.endsWith('/accept'))
 assert.deepEqual(accepted.body,{token});assert.equal(accepted.headers['x-csrf-token'],csrf)
 assert.match(accepted.headers['idempotency-key'],/^[A-Za-z0-9_-]{16,128}$/)
 const invalid=await context.newPage();await invalid.goto(`https://dev.ovelle.org/account/staff-invitation#token=${token}&token=${token}`)
 await invalid.getByRole('alert').waitFor();assert.equal(new URL(invalid.url()).hash,'')
 console.log('Staff invitation browser: fragment removal, sign-in, passkey gate and explicit acceptance passed with fixture HTTP.')
} finally {await browser.close()}
