import { exactObject } from '../domain/input'
import { Stage0Error } from '../errors'

type IntakeField = {
  label: string
  instructions: string
  kind: 'text' | 'yes_no'
  required: boolean
}
type FormRow = { formVersion: number | null; formFields: string | null }

export const latestIntakeForm = `LEFT JOIN volunteer_intake_forms intake
  ON intake.listing_id=listing.id AND intake.version=(
    SELECT max(version) FROM volunteer_intake_forms WHERE listing_id=listing.id)`

export function intakeForm({ formVersion, formFields }: FormRow) {
  return { version: formVersion ?? 0, fields: formFields === null ? [] : JSON.parse(formFields) as IntakeField[] }
}

function intakeText(value: unknown, maximum: number, required: boolean) {
  if (typeof value !== 'string' || /\p{Cc}/u.test(value)) throw new Stage0Error('invalid_input')
  const text = value.trim()
  if (text.length > maximum || (required && !text)) throw new Stage0Error('invalid_input')
  return text
}

function versionNumber(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Stage0Error('invalid_input')
  return value
}

export function parseIntakeForm(version: unknown, fields: unknown) {
  if (!Array.isArray(fields) || fields.length > 5) throw new Stage0Error('invalid_input')
  const normalized = fields.map((field): IntakeField => {
    const { label, instructions, kind, required } = exactObject(field, ['label', 'instructions', 'kind', 'required'], true)
    if ((kind !== 'text' && kind !== 'yes_no') || typeof required !== 'boolean') throw new Stage0Error('invalid_input')
    return { label: intakeText(label, 80, true), instructions: intakeText(instructions, 120, false), kind, required }
  })
  if (new Set(normalized.map(field => field.label.toLowerCase())).size !== normalized.length) throw new Stage0Error('invalid_input')
  return { version: versionNumber(version), fields: normalized }
}

export function parseIntakeAnswers(version: unknown, answers: unknown, form: ReturnType<typeof intakeForm>) {
  if (versionNumber(version) !== form.version) throw new Stage0Error('conflict')
  if (!Array.isArray(answers) || answers.length !== form.fields.length) throw new Stage0Error('invalid_input')
  return form.fields.map((field, index): string | boolean | null => {
    const answer = answers[index]
    if (answer === null && !field.required) return null
    if (field.kind === 'yes_no') {
      if (typeof answer !== 'boolean') throw new Stage0Error('invalid_input')
      return answer
    }
    return intakeText(answer, 160, field.required) || null
  })
}
