import { Privacy } from './Privacy'
import { Terms } from './Terms'

export const policies = {
  '/terms': { label: 'Terms of Service', updated: '2026-11-29', Content: Terms },
  '/privacy': { label: 'Privacy Policy', updated: '2026-11-29', Content: Privacy },
} as const

export type PolicyPath = keyof typeof policies
export const policyLinks = (Object.keys(policies) as PolicyPath[]).map(href => ({ href, label: policies[href].label }))
