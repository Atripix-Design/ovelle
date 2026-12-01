import { encodeBase64Url } from '../domain/base64url'
import { Stage0Error } from '../errors'
import type { SquareConnectionConfig } from './square-connection'

/** Development-only server composition. Provider secrets and vault key are
 * read from trusted bindings, never from an HTTP request or renderer. An
 * explicit switch prevents incomplete registrations from appearing available. */
export function developmentSquareRuntime(bindings:Record<string,unknown>):SquareConnectionConfig|undefined {
  if (bindings.GIVING_SQUARE_ENABLED === undefined || bindings.GIVING_SQUARE_ENABLED === 'false') return undefined
  if (bindings.GIVING_SQUARE_ENABLED !== 'true' || bindings.APP_ENV !== 'development') throw new Stage0Error('configuration')
  const id=bindings.GIVING_SQUARE_CLIENT_ID, secret=bindings.GIVING_SQUARE_CLIENT_SECRET, encoded=bindings.GIVING_SQUARE_VAULT_KEY, keyVersion=bindings.GIVING_SQUARE_KEY_VERSION
  if (typeof id!=='string' || !/^sandbox-[A-Za-z0-9_-]{1,180}$/.test(id) || typeof secret!=='string' || !secret || secret.length>1024 || /\p{Cc}/u.test(secret) || typeof encoded!=='string' || !/^[A-Za-z0-9_-]{43}$/.test(encoded) || encoded===bindings.GIVING_STRIPE_VAULT_KEY || encoded===bindings.GIVING_JUSTGIVING_VAULT_KEY || typeof keyVersion!=='string' || !/^[A-Za-z0-9_-]{1,100}$/.test(keyVersion)) throw new Stage0Error('configuration')
  let keyMaterial:Uint8Array
  try { keyMaterial=Uint8Array.from(atob(encoded.replaceAll('-','+').replaceAll('_','/')+'='),character=>character.charCodeAt(0)) } catch { throw new Stage0Error('configuration') }
  if (keyMaterial.length!==32 || encodeBase64Url(keyMaterial)!==encoded) throw new Stage0Error('configuration')
  return {provider:{environment:'sandbox',clientId:id,clientSecret:secret,redirectUri:'https://dev.ovelle.org/api/v1/giving/connections/square/callback'},keyVersion,keyMaterial}
}
