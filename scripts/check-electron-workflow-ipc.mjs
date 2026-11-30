import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright'

const require=createRequire(import.meta.url)
const userData=await mkdtemp(join(tmpdir(),'ovelle-electron-ipc-'))
const app=await _electron.launch({executablePath:require('electron'),args:[fileURLToPath(new URL('../apps/desktop/out/main/index.js',import.meta.url)),`--user-data-dir=${userData}`,'--disable-gpu']})
try {
  const page=await app.firstWindow()
  await page.waitForFunction(()=>Boolean(window.ovelleWorkflow))
  await app.evaluate(({app})=>{
    globalThis.workflowCalls=[]
    globalThis.fetch=async(url,init)=>{
      globalThis.workflowCalls.push({url:String(url),headers:init?.headers,body:init?.body})
      if(String(url).endsWith('/auth/desktop/requests')) {
        globalThis.workflowPending=JSON.parse(init.body)
        return Response.json({requestId:'fixture-request',expiresAt:Date.now()+60_000})
      }
      if(String(url).endsWith('/auth/desktop/exchange'))return Response.json({token:'T'.repeat(43),expiresAt:Date.now()+60_000})
      if(String(url).endsWith('/native/me/organizations'))return Response.json({organizations:[{id:'fixture-org'}],nextCursor:null})
      if(String(url).endsWith('/native/auth/logout'))return new Response(null,{status:204})
      return new Response(null,{status:404})
    }
    app.on('browser-window-created', (_event, win) => {
      if (!win.getParentWindow()) return
      win.webContents.session.protocol.handle('https', request => {
        const url = new URL(request.url)
        if (url.origin !== 'https://dev.ovelle.org' || url.pathname !== '/desktop/authorize') return new Response(null, { status: 404 })
        const pending = globalThis.workflowPending
        const callback = `${pending.callbackUri}?code=${'c'.repeat(43)}&state=${pending.state}`
        return new Response(`<a href="${callback}">Approve device</a>`, { headers: { 'Content-Type': 'text/html' } })
      })
    })
  })
  assert.deepEqual(await page.evaluate(()=>window.ovelleWorkflow.status()),{signedIn:false,persistent:false,guest:false,guestAvailable:false})
  const cancellation = page.evaluate(() => window.ovelleWorkflow.signIn())
  const cancelled = assert.rejects(cancellation, /Desktop sign-in unavailable/)
  const cancelledPopup = await app.waitForEvent('window')
  await cancelledPopup.getByRole('link', { name: 'Approve device' }).waitFor()
  const cancelledWindow = await app.browserWindow(cancelledPopup)
  await cancelledWindow.evaluate(win => win.close())
  await cancelled
  const popupOpened = app.waitForEvent('window')
  const signIn = page.evaluate(() => window.ovelleWorkflow.signIn('create'))
  const auth = await popupOpened
  await auth.getByRole('link', { name: 'Approve device' }).waitFor()
  assert.equal(new URL(auth.url()).search, '?window=create')
  assert.equal(await auth.evaluate(() => [typeof window.ovelleWorkflow, typeof require].join(',')), 'undefined,undefined')
  const childWindow = await app.browserWindow(auth)
  const shape = await childWindow.evaluate(win => ({ modal: win.isModal(), bounds: win.getBounds() }))
  assert.ok(shape.modal && shape.bounds.width < shape.bounds.height)
  await auth.getByRole('link', { name: 'Approve device' }).click({ noWaitAfter: true })
  const signedIn = await signIn
  assert.equal(signedIn.signedIn,true);assert.equal(typeof signedIn.persistent,'boolean')
  const result=await page.evaluate(()=>window.ovelleWorkflow.request({operation:'organizations'}))
  assert.deepEqual(result,{organizations:[{id:'fixture-org'}],nextCursor:null})
  assert.equal(JSON.stringify(result).includes('T'.repeat(43)),false)
  const calls=await app.evaluate(()=>globalThis.workflowCalls)
  assert.equal(calls.at(-1).headers.Authorization,`Bearer ${'T'.repeat(43)}`)
  await assert.rejects(page.evaluate(()=>window.ovelleWorkflow.request({operation:'fetch',url:'https://evil.test'})),/Invalid workflow request/)
  await page.goto('about:blank')
  await page.waitForFunction(()=>Boolean(window.ovelleWorkflow))
  await assert.rejects(page.evaluate(()=>window.ovelleWorkflow.status()),/Untrusted workflow request/)
  await assert.rejects(page.evaluate(()=>window.ovelleWorkflow.enterGuest()),/Untrusted workflow request/)
  await assert.rejects(page.evaluate(()=>window.ovelleWorkflow.request({operation:'organizations'})),/Untrusted workflow request/)
  console.log('Electron workflow IPC: native modal close and retry, fixture PKCE exchange, bearer isolation and navigation revocation passed.')
} finally {await app.close();await rm(userData,{recursive:true,force:true})}
