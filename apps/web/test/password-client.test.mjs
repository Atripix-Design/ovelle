import assert from 'node:assert/strict'
import test from 'node:test'
import * as opaque from '@serenity-kit/opaque'
import { beginPasswordEmail, createPassword, loginWithPassword } from '../src/password-client.ts'

test('browser protocol signup, login and reset never send the password', async () => {
  await opaque.ready
  const setup = opaque.server.createSetup(), csrf = 'A'.repeat(43), secretTicket = 'T'.repeat(100)
  let record, serverState, expectedPassword = 'synthetic old password', finished = 0
  const original = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    const bodyText = String(init.body ?? '')
    assert.equal(bodyText.includes('synthetic old password'), false)
    assert.equal(bodyText.includes('synthetic new password'), false)
    const body = bodyText ? JSON.parse(bodyText) : {}
    if (url.endsWith('/status')) return Response.json({ csrfToken: csrf })
    assert.equal(init.headers['X-CSRF-Token'], csrf)
    if (url.endsWith('/signup/start')) return Response.json({ accepted: true })
    if (url.endsWith('/registration')) return Response.json({ response: opaque.server.createRegistrationResponse({ serverSetup: setup, userIdentifier: 'fixture', registrationRequest: body.request }).registrationResponse })
    if (url.endsWith('/proof') || url.endsWith('/login/start')) {
      const result = opaque.server.startLogin({ serverSetup: setup, userIdentifier: 'fixture', registrationRecord: body.record ?? record, startLoginRequest: body.request })
      serverState = result.serverLoginState
      if (body.record) record = body.record
      return Response.json({ response: result.loginResponse, ticket: secretTicket, csrfToken: csrf })
    }
    if (url.endsWith('/finish')) {
      assert.equal(body.ticket, secretTicket)
      assert.ok(opaque.server.finishLogin({ serverLoginState: serverState, finishLoginRequest: body.request }).sessionKey)
      finished++
      return Response.json({})
    }
    throw new Error(`Unexpected fixture route: ${url}`)
  }
  try {
    await beginPasswordEmail('signup', { email: 'fixture@example.test', displayName: 'Fixture', turnstileToken: 'fixture', csrfToken: csrf })
    await createPassword('signup', expectedPassword)
    await loginWithPassword({ email: 'fixture@example.test', password: expectedPassword, turnstileToken: 'fixture', csrfToken: csrf })
    expectedPassword = 'synthetic new password'
    await createPassword('reset', expectedPassword)
    await assert.rejects(loginWithPassword({ email: 'fixture@example.test', password: 'synthetic old password', turnstileToken: 'fixture', csrfToken: csrf }), /unauthenticated/)
    await loginWithPassword({ email: 'fixture@example.test', password: expectedPassword, turnstileToken: 'fixture', csrfToken: csrf })
    assert.equal(finished, 4)
  } finally { globalThis.fetch = original }
})
