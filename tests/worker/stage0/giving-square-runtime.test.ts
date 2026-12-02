import { expect, it } from 'vitest'
import { developmentSquareRuntime } from '../../../src/cloudflare/stage0/giving/square-runtime'

const key=btoa(String.fromCharCode(...new Uint8Array(32).fill(7))).replaceAll('=','').replaceAll('+','-').replaceAll('/','_')
const bindings={APP_ENV:'development',GIVING_SQUARE_ENABLED:'true',GIVING_SQUARE_CLIENT_ID:'sandbox-fixture',GIVING_SQUARE_CLIENT_SECRET:'server-secret',GIVING_SQUARE_VAULT_KEY:key,GIVING_SQUARE_KEY_VERSION:'v1'}

it('enables only a complete development sandbox registration',()=>{
  expect(developmentSquareRuntime({APP_ENV:'development'})).toBeUndefined()
  expect(developmentSquareRuntime({...bindings,GIVING_SQUARE_ENABLED:'false'})).toBeUndefined()
  const runtime=developmentSquareRuntime(bindings)!
  expect(runtime.provider).toEqual({environment:'sandbox',clientId:'sandbox-fixture',clientSecret:'server-secret',redirectUri:'https://dev.ovelle.org/api/v1/giving/connections/square/callback'})
  expect(runtime.keyMaterial).toEqual(new Uint8Array(32).fill(7))
  for(const invalid of [{...bindings,APP_ENV:'production'},{...bindings,GIVING_SQUARE_CLIENT_ID:'production-id'},{...bindings,GIVING_SQUARE_VAULT_KEY:'bad'},{...bindings,GIVING_SQUARE_KEY_VERSION:''}]) expect(()=>developmentSquareRuntime(invalid)).toThrow('configuration')
})
