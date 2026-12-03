import { reportPriorities, type ReportExplanationProvider } from './participation-explanation'

const model = '@cf/meta/llama-3.2-3b-instruct'
const system = 'Choose the most actionable first follow-up for a volunteer coordinator. '
  + 'Prefer resolving incomplete attendance or reviewing pending service credit over recounting no-shows. '
  + 'Choose a key with a nonzero count. Return only the priority field.'

const playbook = {
  openCheckouts: 'openCheckouts means assignments on ended shifts lack checkout. Confirm departure times before reviewing related hours.',
  awaitingReview: 'awaitingReview means hours await a decision or clarification. Review attendance evidence before approving.',
  noShows: 'noShows means an explicit absence was recorded. Review whether reminders or different shifts are useful.',
}

type ModelInput = {
  messages: { role: 'system' | 'user'; content: string }[]
  response_format: { type: 'json_schema'; json_schema: object }
  max_tokens: number
  temperature: number
}

interface ModelBinding { run: (model: string, input: ModelInput) => Promise<unknown> }
interface RateBinding { limit: (options: { key: string }) => Promise<{ success: boolean }> }

function canRun(value: unknown): value is ModelBinding {
  return !!value && typeof value === 'object' && 'run' in value && typeof value.run === 'function'
}

function canLimit(value: unknown): value is RateBinding {
  return !!value && typeof value === 'object' && 'limit' in value && typeof value.limit === 'function'
}

/** The hosted entry point supplies the capability only when the operator has
 * installed both bindings and explicitly enabled it in the matching environment. */
export function reportExplanationRuntime(env: Record<string, unknown>, environment: 'development' | 'production'): ReportExplanationProvider | undefined {
  const { REPORT_AI: ai, REPORT_AI_RATE_LIMIT: limiter } = env
  if (env.APP_ENV !== environment || env.REPORT_AI_ENABLED !== 'true' || !canRun(ai) || !canLimit(limiter)) return

  return {
    admit: async accountId => (await limiter.limit({ key: 'report-explanation:' + accountId })).success === true,
    choose: async ({ openCheckouts, awaitingReview, noShows }) => {
      // Project again at the final provider boundary.
      const signals = { openCheckouts, awaitingReview, noShows }
      const guidance = reportPriorities.filter(priority => signals[priority] > 0).map(priority => playbook[priority]).join(' ')
      const value = await ai.run(model, {
        messages: [
          { role: 'system', content: system + ' ' + guidance },
          { role: 'user', content: JSON.stringify(signals) },
        ],
        response_format: {
          type: 'json_schema',
          json_schema: {
            type: 'object',
            properties: { priority: { type: 'string', enum: reportPriorities } },
            required: ['priority'],
            additionalProperties: false,
          },
        },
        max_tokens: 40,
        temperature: 0,
      })
      if (!value || typeof value !== 'object' || !('response' in value)) return null
      const response = value.response
      if (typeof response !== 'string') return response
      return response.length <= 256 ? JSON.parse(response) as unknown : null
    },
  }
}
