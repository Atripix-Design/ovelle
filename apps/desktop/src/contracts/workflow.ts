/** Narrow desktop workflow bridge; native credentials never cross these channels. */
export const workflowChannels = Object.freeze({
  signIn: 'ovelle:workflow-sign-in',
  enterGuest: 'ovelle:workflow-enter-guest',
  signOut: 'ovelle:workflow-sign-out',
  status: 'ovelle:workflow-status',
  request: 'ovelle:workflow-request',
})

export const demoUsername = 'fbla-sample'
export const demoAuthQuery = 'fbla-demo-auth'
export const demoChannels = Object.freeze({
  start: 'ovelle:demo-start',
  stop: 'ovelle:demo-stop',
  request: 'ovelle:demo-request',
  authorize: 'ovelle:demo-authorize',
  cancel: 'ovelle:demo-cancel',
})

export type DemoWorkspace = {
  organizationId: string
  programId: string
  locationId: string
  stripeTestGiftIds: string[]
}

export type AccountProfile = { displayName: string; email: string }
