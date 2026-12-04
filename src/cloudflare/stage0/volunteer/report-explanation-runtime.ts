import type { ParticipationAssistantProvider } from './participation-assistant'
import { reportPriorities, type ReportExplanationProvider } from './participation-explanation'

const model = '@cf/meta/llama-3.3-70b-instruct-fp8-fast'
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
export function reportExplanationRuntime(env: Record<string, unknown>, environment: 'development' | 'production', feature: 'report' | 'assistant' = 'report'): ReportExplanationProvider | undefined {
  const { REPORT_AI: ai, REPORT_AI_RATE_LIMIT: limiter } = env
  const setting = feature === 'assistant' ? env.PARTICIPATION_ASSISTANT_AI_ENABLED : env.REPORT_AI_ENABLED
  if (env.APP_ENV !== environment || setting !== 'true' || !canRun(ai) || !canLimit(limiter)) return

  return {
    admit: async accountId => (await limiter.limit({ key: feature + '-explanation:' + accountId })).success === true,
    choose: async ({ openCheckouts, awaitingReview, noShows }) => {
      // Project again at the final provider boundary.
      const signals = { openCheckouts, awaitingReview, noShows }
      const actionable = reportPriorities.filter(priority => signals[priority] > 0)
      if (!actionable.length) return null
      const guidance = actionable.map(priority => playbook[priority]).join(' ')
      const value = await ai.run(model, {
        messages: [
          { role: 'system', content: system + ' ' + guidance },
          { role: 'user', content: JSON.stringify(signals) },
        ],
        response_format: {
          type: 'json_schema',
          json_schema: {
            type: 'object',
            properties: { priority: { type: 'string', enum: actionable } },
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


/** The operator admits only organizations that have opted in to managed reasoning. */
export function participationAssistantRuntime(env: Record<string, unknown>, environment: 'development' | 'production'): ParticipationAssistantProvider | undefined {
  const value = env.PARTICIPATION_ASSISTANT_AI_ORGANIZATIONS
  if (typeof value !== 'string' || value.length > 2048) return
  const organizations = value.split(',')
  if (organizations.some(id => !/^[A-Za-z0-9_-]{1,128}$/.test(id))) return
  const provider = reportExplanationRuntime(env, environment, 'assistant')
  return provider && { ...provider, allowsOrganization: id => organizations.includes(id) }
}
