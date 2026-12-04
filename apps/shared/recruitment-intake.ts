export type IntakeField = {
  label: string
  instructions: string
  kind: 'text' | 'yes_no'
  required: boolean
}
export type IntakeForm = { version: number; fields: IntakeField[] }
export type IntakeAnswer = string | boolean | null
export type ReviewedIntake = {
  version: number
  responses: { label: string; answer: IntakeAnswer }[]
}
