import { encodeBase64Url } from '../domain/base64url'
import { Stage0Error } from '../errors'
import { justGivingAuthorizationUrl } from './justgiving'
import type { JustGivingConnectionConfig } from './justgiving-connection'

/** Development-only staging configuration from trusted Worker bindings. */
export function developmentJustGivingRuntime(bindings:Record<string,unknown>):JustGivingConnectionConfig|undefined {
  if(bindings.GIVING_JUSTGIVING_ENABLED===undefined || bindings.GIVING_JUSTGIVING_ENABLED==='false')return undefined
  if(bindings.GIVING_JUSTGIVING_ENABLED!=='true' || bindings.APP_ENV!=='development')throw new Stage0Error('configuration')
  const id=bindings.GIVING_JUSTGIVING_CLIENT_ID,secret=bindings.GIVING_JUSTGIVING_CLIENT_SECRET,subscriptionKey=bindings.GIVING_JUSTGIVING_SUBSCRIPTION_KEY,encoded=bindings.GIVING_JUSTGIVING_VAULT_KEY,keyVersion=bindings.GIVING_JUSTGIVING_KEY_VERSION
  if(typeof id!=='string' || typeof secret!=='string' || typeof subscriptionKey!=='string' || typeof encoded!=='string' || !/^[A-Za-z0-9_-]{43}$/.test(encoded) || encoded===bindings.GIVING_SQUARE_VAULT_KEY || encoded===bindings.GIVING_STRIPE_VAULT_KEY || typeof keyVersion!=='string' || !/^[A-Za-z0-9_-]{1,100}$/.test(keyVersion))throw new Stage0Error('configuration')
  let keyMaterial:Uint8Array
  try{keyMaterial=Uint8Array.from(atob(encoded.replaceAll('-','+').replaceAll('_','/')+'='),character=>character.charCodeAt(0))}catch{throw new Stage0Error('configuration')}
  if(keyMaterial.length!==32 || encodeBase64Url(keyMaterial)!==encoded)throw new Stage0Error('configuration')
  const provider={clientId:id,clientSecret:secret,subscriptionKey,redirectUri:'https://dev.ovelle.org/api/v1/giving/connections/justgiving/callback',realm:'staging' as const,host:'development' as const}
  try{justGivingAuthorizationUrl(provider,'A'.repeat(43))}catch{throw new Stage0Error('configuration')}
  return {provider,keyVersion,keyMaterial}
}
