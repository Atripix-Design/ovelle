import { expect, it } from 'vitest'
import { openSquareToken, sealSquareToken } from '../../../src/cloudflare/stage0/giving/square-vault'
const token={accessToken:'access-secret',refreshToken:'refresh-secret',merchantId:'merchant',expiresAt:'2026-12-31T00:00:00Z'}
const key=new Uint8Array(32).fill(7)
const context={organizationId:'org-a',merchantId:'merchant',environment:'sandbox' as const,keyVersion:'v1'}
it('encrypts tokens with random nonces and binds them to the organization, merchant, environment and key version',async()=>{
  const first=await sealSquareToken(token,key,context), second=await sealSquareToken(token,key,context)
  expect(first).not.toBe(second)
  expect(first).not.toContain(token.accessToken)
  expect(await openSquareToken(first,key,context)).toEqual(token)
  for (const changed of [{...context,organizationId:'org-b'},{...context,merchantId:'other'},{...context,environment:'production' as const},{...context,keyVersion:'v2'}]) await expect(openSquareToken(first,key,changed)).rejects.toThrow('Square token unavailable')
  await expect(openSquareToken(first,new Uint8Array(32).fill(8),context)).rejects.toThrow('Square token unavailable')
  await expect(openSquareToken(first+'A',key,context)).rejects.toThrow('Square token unavailable')
})
it('rejects incomplete credentials and invalid key material',async()=>{
  await expect(sealSquareToken({...token,merchantId:'other'},key,context)).rejects.toThrow('Invalid Square token')
  await expect(sealSquareToken(token,new Uint8Array(31),context)).rejects.toThrow('Invalid Square vault key')
})
