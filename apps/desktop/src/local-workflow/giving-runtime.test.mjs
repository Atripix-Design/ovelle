import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openGuestRuntime } from './runtime.ts'

test('giving records survive local workspace restart through the real workflow route', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ovelle-giving-'))
  const path = join(dir, 'workspace.sqlite'), migrations = join(process.cwd(), 'migrations')
  try {
    const runtime = await openGuestRuntime(path, migrations)
    const request = (route, options = {}) => runtime.fetch(`https://dev.ovelle.org/api/v1/native${route}`, { ...options, headers: { Authorization:`Bearer ${runtime.session.token}`, ...options.headers } })
    const organizationResponse = await request('/organizations', { method:'POST', headers:{'Content-Type':'application/json','Idempotency-Key':'giving-runtime-create-org'}, body:JSON.stringify({name:'Local group',contactEmail:'test@example.test',timeZone:'UTC',firstProgram:'Pantry',officeAddress:'Center'}) })
    assert.equal(organizationResponse.status, 201, await organizationResponse.clone().text())
    const { id } = await organizationResponse.json()
    const route = `/organizations/${id}/giving`
    const record = { supporter:'Local donor',fund:'Pantry',amountCents:2500,date:'2026-12-01',status:'scheduled',intervalCount:1,intervalUnit:'month' }
    const create = () => request(route,{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':'giving-runtime-create-one'},body:JSON.stringify(record)})
    const created = await create()
    assert.equal(created.status,201,await created.clone().text())
    assert.deepEqual(await (await create()).json(),await created.json())
    const custom={...record,supporter:'Custom donor',date:'2026-12-02',intervalCount:3,intervalUnit:'week'}
    const received={...record,supporter:'One-time donor',date:'2026-12-03',status:'received',intervalCount:null,intervalUnit:null}
    for(const [entry,key] of [[custom,'giving-runtime-custom'],[received,'giving-runtime-received']]) {
      const result=await request(route,{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':key},body:JSON.stringify(entry)})
      assert.equal(result.status,201,await result.clone().text())
    }
    runtime.close()
    const reopened = await openGuestRuntime(path,migrations)
    const response = await reopened.fetch(`https://dev.ovelle.org/api/v1/native${route}`,{headers:{Authorization:`Bearer ${reopened.session.token}`}})
    assert.equal(response.status,200,await response.clone().text())
    const rows=(await response.json()).records
    assert.deepEqual(rows.map(({id, ...item}) => item),[received,custom,record].map(item=>({...item,squareCheckedThrough:null,stripeCheckedThrough:null,scheduleEndedAt:null})))
    const end=await reopened.fetch(`https://dev.ovelle.org/api/v1/native${route}/${rows[1].id}/end`,{method:'POST',headers:{Authorization:`Bearer ${reopened.session.token}`,'Content-Type':'application/json','Idempotency-Key':'giving-runtime-end-custom'},body:'{}'})
    assert.equal(end.status,200,await end.clone().text())
    reopened.close()
    const again=await openGuestRuntime(path,migrations)
    const saved=await again.fetch(`https://dev.ovelle.org/api/v1/native${route}`,{headers:{Authorization:`Bearer ${again.session.token}`}})
    const ended=(await saved.json()).records.find(item=>item.id===rows[1].id)
    assert.equal(ended.status,'scheduled');assert.equal(typeof ended.scheduleEndedAt,'number')
    again.close()
  } finally { await rm(dir,{recursive:true,force:true}) }
})
