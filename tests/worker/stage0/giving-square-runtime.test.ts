import { expect, it } from 'vitest'
import { squareRuntime } from '../../../src/cloudflare/stage0/giving/square-runtime'

const key=btoa(String.fromCharCode(...new Uint8Array(32).fill(7))).replaceAll('=','').replaceAll('+','-').replaceAll('/','_')
const bindings={APP_ENV:'development',GIVING_SQUARE_ENABLED:'true',GIVING_SQUARE_CLIENT_ID:'sandbox-fixture',GIVING_SQUARE_CLIENT_SECRET:'server-secret',GIVING_SQUARE_VAULT_KEY:key,GIVING_SQUARE_KEY_VERSION:'v1'}

it('enables only a complete development sandbox registration',()=>{
  expect(squareRuntime({APP_ENV:'development'},'development')).toBeUndefined()
  expect(squareRuntime({...bindings,GIVING_SQUARE_ENABLED:'false'},'development')).toBeUndefined()
  const runtime=squareRuntime(bindings,'development')!
  expect(runtime.provider).toEqual({environment:'sandbox',clientId:'sandbox-fixture',clientSecret:'server-secret',redirectUri:'https://dev.ovelle.org/api/v1/giving/connections/square/callback'})
  expect(runtime.keyMaterial).toEqual(new Uint8Array(32).fill(7))
  for(const invalid of [{...bindings,APP_ENV:'production'},{...bindings,GIVING_SQUARE_CLIENT_ID:'production-id'},{...bindings,GIVING_SQUARE_VAULT_KEY:'bad'},{...bindings,GIVING_SQUARE_KEY_VERSION:''}]) expect(()=>squareRuntime(invalid,'development')).toThrow('configuration')
})

it('requires production credentials and never falls back to a sandbox app in production',()=>{
  const production={...bindings,APP_ENV:'production',GIVING_SQUARE_CLIENT_ID:'sq0idp-fixture',GIVING_SQUARE_CLIENT_SECRET:'sq0csp-fixture'}
  expect(squareRuntime({APP_ENV:'production'},'production')).toBeUndefined()
  expect(squareRuntime(production,'production')?.provider).toEqual({environment:'production',clientId:'sq0idp-fixture',clientSecret:'sq0csp-fixture',redirectUri:'https://ovelle.org/api/v1/giving/connections/square/callback'})
  for(const invalid of [
    {...production,GIVING_SQUARE_CLIENT_ID:bindings.GIVING_SQUARE_CLIENT_ID},
    {...production,GIVING_SQUARE_CLIENT_SECRET:'sandbox-sq0csp-fixture'},
    {...production,GIVING_SQUARE_CLIENT_SECRET:'EAAA-fixture-personal-access-token'},
    {...production,APP_ENV:'development'},
    {...production,GIVING_STRIPE_VAULT_KEY:key},
  ]) expect(()=>squareRuntime(invalid,'production')).toThrow('configuration')
})
