import { encodeBase64Url } from '../domain/base64url'
import { Stage0Error } from '../errors'
import { stripeAuthorizationUrl } from './stripe'
import type { StripeConnectionConfig } from './stripe-connection'

/** Trusted, explicitly enabled development configuration only. The install
 * link must be obtained from the registered app's external-test dashboard. */
export function developmentStripeRuntime(bindings:Record<string,unknown>):StripeConnectionConfig|undefined {
  if(bindings.GIVING_STRIPE_ENABLED===undefined || bindings.GIVING_STRIPE_ENABLED==='false')return undefined
  if(bindings.GIVING_STRIPE_ENABLED!=='true' || bindings.APP_ENV!=='development')throw new Stage0Error('configuration')
  const id=bindings.GIVING_STRIPE_CLIENT_ID,key=bindings.GIVING_STRIPE_DEVELOPER_KEY,installLink=bindings.GIVING_STRIPE_INSTALL_LINK,encoded=bindings.GIVING_STRIPE_VAULT_KEY,keyVersion=bindings.GIVING_STRIPE_KEY_VERSION
  if(typeof id!=='string' || typeof key!=='string' || typeof installLink!=='string' || typeof encoded!=='string' || !/^[A-Za-z0-9_-]{43}$/.test(encoded) || encoded===bindings.GIVING_SQUARE_VAULT_KEY || encoded===bindings.GIVING_JUSTGIVING_VAULT_KEY || typeof keyVersion!=='string' || !/^[A-Za-z0-9_-]{1,100}$/.test(keyVersion))throw new Stage0Error('configuration')
  let keyMaterial:Uint8Array
  try {keyMaterial=Uint8Array.from(atob(encoded.replaceAll('-','+').replaceAll('_','/')+'='),character=>character.charCodeAt(0))}catch{throw new Stage0Error('configuration')}
  if(keyMaterial.length!==32 || encodeBase64Url(keyMaterial)!==encoded)throw new Stage0Error('configuration')
  const provider={clientId:id,developerKey:key,redirectUri:'https://dev.ovelle.org/api/v1/giving/connections/stripe/callback',livemode:false}
  try {stripeAuthorizationUrl(provider,installLink,'A'.repeat(43))}catch{throw new Stage0Error('configuration')}
  return {provider,installLink,keyVersion,keyMaterial}
}
