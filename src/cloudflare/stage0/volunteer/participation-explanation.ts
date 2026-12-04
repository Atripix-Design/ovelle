import type { Principal, RequestContext } from '../contracts'
import { readParticipationTotals } from './participation-report'

export const reportPriorities = ['openCheckouts', 'awaitingReview', 'noShows'] as const
type ReportPriority = typeof reportPriorities[number]
type ReportSignals = Readonly<Record<ReportPriority, number>>

export interface ReportExplanationProvider {
  admit: (accountId: string, signal: AbortSignal) => Promise<boolean>
  choose: (signals: ReportSignals) => Promise<unknown>
}

const providerDeadlineMs = 2_500

/** All provider input is derived after the same live scoped read as Reports.
 * The provider chooses a priority code. It cannot supply copy or totals. */
export async function explainParticipationReport(
  ctx: RequestContext,
  principal: Principal,
  organizationId: string,
  query: Record<string, string>,
  provider?: ReportExplanationProvider,
) {
  const totals = await readParticipationTotals(ctx, principal, organizationId, query)
  return chooseParticipationPriority(totals, principal.accountId, provider)
}

export async function chooseParticipationPriority(totals: ReportSignals, accountId: string, provider?: ReportExplanationProvider) {
  const signals: ReportSignals = Object.freeze({
    openCheckouts: totals.openCheckouts,
    awaitingReview: totals.awaitingReview,
    noShows: totals.noShows,
  })
  const selected = reportPriorities.filter(priority => signals[priority] > 0)
  const fallback = { source: 'rules' as const, priority: selected[0] ?? null }
  if (!provider || selected.length < 2 || !Object.values(signals).every(Number.isSafeInteger)) return fallback

  let timer: ReturnType<typeof setTimeout> | undefined
  const admission = new AbortController()
  try {
    const suggestion = await Promise.race([
      (async () => {
        const admitted = await provider.admit(accountId, admission.signal)
        return admitted && !admission.signal.aborted ? provider.choose(signals) : null
      })(),
      new Promise<null>(resolve => {
        timer = setTimeout(() => {
          admission.abort()
          resolve(null)
        }, providerDeadlineMs)
      }),
    ])
    if (!suggestion || typeof suggestion !== 'object' || Object.keys(suggestion).join() !== 'priority') return fallback
    const { priority: proposed } = suggestion as { priority: unknown }
    const priority = selected.find(value => proposed === value)
    return priority ? { source: 'ai' as const, priority } : fallback
  } catch {
    return fallback
  } finally {
    clearTimeout(timer)
  }
}
