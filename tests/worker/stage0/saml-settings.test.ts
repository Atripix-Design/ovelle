import { beforeEach, expect, it } from 'vitest'
import { databaseFixture } from './database'
import { persistent, publicKey, samlIssuer } from './saml-fixture'
import { createSamlEmailResolver, createSamlSettingsResolver } from '../../../src/cloudflare/stage0/auth/saml/settings'

let fixture: Awaited<ReturnType<typeof databaseFixture>>
const profile = () => ({ connectionId: 'saml-a', connectionVersion: 1, organizationId: 'org-a', issuer: samlIssuer,
  audience: 'https://dev.ovelle.org/saml/metadata', signingKeys: [publicKey], nameIdFormat: persistent, entryPoint: 'https://idp.example.test/sso' })
const bindings = (value: unknown) => ({ AUTH_SAML_PROFILES: JSON.stringify(value) })

beforeEach(async () => {
  fixture = await databaseFixture()
  await fixture.execute("INSERT INTO identity_connections(id,organization_id,protocol,provider,issuer,created_at) VALUES('saml-a','org-a','saml','enterprise_saml',?,1)", samlIssuer).run()
})

it('uses only a reviewed profile and rechecks the live connection on every lookup', async () => {
  const source = profile(), get = createSamlSettingsResolver(fixture.db, bindings([source]))
  source.signingKeys[0] = 'changed after capture'
  const result = await get('saml-a')
  expect(result.signingKeys[0]).toBe(publicKey)
  expect(Object.isFrozen(result)).toBe(true)
  expect(Object.isFrozen(result.signingKeys)).toBe(true)
  await expect(get('saml-b')).rejects.toMatchObject({ code: 'configuration' })
  await fixture.execute("UPDATE identity_connections SET enabled=0,version=2 WHERE id='saml-a'").run()
  await expect(get('saml-a')).rejects.toMatchObject({ code: 'configuration' })
})

it('fails closed for absent, malformed, duplicate and request-like profile configuration', async () => {
  await expect(createSamlSettingsResolver(fixture.db, {})('saml-a')).rejects.toMatchObject({ code: 'configuration' })
  for (const source of ['{', 'null', '{}', JSON.stringify([profile(), profile()]), JSON.stringify([{ ...profile(), metadataUrl: 'https://evil.test' }]),
    JSON.stringify([{ ...profile(), connectionId: '__proto__!' }]), JSON.stringify([{ ...profile(), entryPoint: 'http://evil.test' }])]) {
    await expect(createSamlSettingsResolver(fixture.db, { AUTH_SAML_PROFILES: source })('saml-a')).rejects.toMatchObject({ code: 'configuration' })
  }
})

it('refuses a changed issuer, organization or connection version', async () => {
  for (const changed of [{ issuer: 'urn:other' }, { organizationId: 'org-b' }, { connectionVersion: 2 }]) {
    await expect(createSamlSettingsResolver(fixture.db, bindings([{ ...profile(), ...changed }]))('saml-a')).rejects.toMatchObject({ code: 'configuration' })
  }
})

it('allows assertion-only signing only through an explicit valid provider profile', async () => {
  const get = createSamlSettingsResolver(fixture.db, bindings([{ ...profile(), signatureRequirement: 'assertion' }]))
  expect((await get('saml-a')).signatureRequirement).toBe('assertion')
  await expect(createSamlSettingsResolver(fixture.db, bindings([{ ...profile(), signatureRequirement: 'none' }]))('saml-a')).rejects.toMatchObject({ code: 'configuration' })
})

it('does not read or validate SAML configuration until an SSO profile is requested', async () => {
  let reads = 0
  const get = createSamlSettingsResolver(fixture.db, { get AUTH_SAML_PROFILES() { reads++; return JSON.stringify([profile()]) } })
  expect(reads).toBe(0)
  await get('saml-a')
  await get('saml-a')
  expect(reads).toBe(1)
})


it('routes a work email only through a configured exact domain and live provider', async () => {
  const get = createSamlSettingsResolver(fixture.db, bindings([profile()]))
  const lookup = createSamlEmailResolver({ AUTH_SAML_EMAIL_DOMAINS: JSON.stringify([{ domain: 'example.org', connectionId: 'saml-a' }]) }, get)
  expect((await lookup(' Person@Example.ORG ')).connectionId).toBe('saml-a')
  for (const address of ['person@sub.example.org', 'person@example.org.evil.test', 'person@other.org'])
    await expect(lookup(address)).rejects.toMatchObject({ code: 'configuration' })
  await fixture.execute("UPDATE identity_connections SET enabled=0,version=2 WHERE id='saml-a'").run()
  await expect(lookup('person@example.org')).rejects.toMatchObject({ code: 'configuration' })
})

it('fails closed on ambiguous, malformed, or request-controlled mappings', async () => {
  const get = createSamlSettingsResolver(fixture.db, bindings([profile()]))
  for (const entries of [
    [{ domain: 'example.org', connectionId: 'saml-a' }, { domain: 'example.org', connectionId: 'other' }],
    [{ domain: 'Example.org', connectionId: 'saml-a' }], [{ domain: '*.example.org', connectionId: 'saml-a' }],
    [{ domain: 'example.org', connectionId: 'saml-a', url: 'https://evil.test' }],
  ]) await expect(createSamlEmailResolver({ AUTH_SAML_EMAIL_DOMAINS: JSON.stringify(entries) }, get)('user@example.org')).rejects.toMatchObject({ code: 'configuration' })
  await expect(createSamlEmailResolver({}, get)('user@example.org')).rejects.toMatchObject({ code: 'configuration' })
})
