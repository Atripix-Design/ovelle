import { expect, it } from 'vitest'
import { databaseFixture } from './database'
import { issueSession } from '../../../src/cloudflare/stage0/auth/sessions'
import { beginJustGivingConnection, finishJustGivingConnection, type JustGivingConnectionConfig } from '../../../src/cloudflare/stage0/giving/justgiving-connection'
import { currentJustGivingCredential } from '../../../src/cloudflare/stage0/giving/justgiving-credentials'

const provider={clientId:'fixture-app',clientSecret:'server-secret',subscriptionKey:'subscription-secret',redirectUri:'https://dev.ovelle.org/api/v1/giving/connections/justgiving/callback',realm:'staging' as const,host:'development' as const}
const token={access_token:'access-old',refresh_token:'refresh-old',user_id:'user',environment_id:'charity',token_type:'Bearer',expires_in:3600}
const config:JustGivingConnectionConfig={provider,keyVersion:'v1',keyMaterial:new Uint8Array(32).fill(9),fetcher:async()=>Response.json(token)}
async function connected(){
  const f=await databaseFixture(),owner=(await issueSession(f.ctx,{accountId:'a',method:'password'},'desktop')).principal
  const state=new URL((await beginJustGivingConnection(f.ctx,owner,'org-a',config)).url).searchParams.get('state')!
  await finishJustGivingConnection(f.ctx,state,'code',config);f.advance(55*60_000)
  const current=(await issueSession(f.ctx,{accountId:'a',method:'password'},'desktop')).principal
  return {f,current}
}

it('refreshes once per charity and user and stores the rotated token encrypted',async()=>{
  const {f,current}=await connected();let calls=0
  const rotating={...config,fetcher:async()=>{calls++;await new Promise(resolve=>setTimeout(resolve,20));return Response.json({...token,access_token:'access-new',refresh_token:'refresh-new'})}}
  const results=await Promise.allSettled([currentJustGivingCredential(f.ctx,current,'org-a',rotating),currentJustGivingCredential(f.ctx,current,'org-a',rotating)])
  expect(results.filter(result=>result.status==='fulfilled')).toHaveLength(1);expect(calls).toBe(1)
  expect((await currentJustGivingCredential(f.ctx,current,'org-a',rotating)).token.refreshToken).toBe('refresh-new')
  expect(await f.execute('SELECT status FROM giving_justgiving_refreshes').first('status')).toBe('completed')
  expect(await f.execute('SELECT ciphertext FROM giving_justgiving_token_versions').first('ciphertext')).not.toContain('refresh-new')
})

it('does not reuse a refresh token after a lost response',async()=>{
  const {f,current}=await connected();let calls=0
  const lost={...config,fetcher:async()=>{calls++;throw new Error('response lost')}}
  await expect(currentJustGivingCredential(f.ctx,current,'org-a',lost)).rejects.toMatchObject({code:'conflict'})
  await expect(currentJustGivingCredential(f.ctx,current,'org-a',lost)).rejects.toMatchObject({code:'conflict'})
  expect(await f.execute('SELECT status FROM giving_justgiving_refreshes').first('status')).toBe('unknown');expect(calls).toBe(1)
})
