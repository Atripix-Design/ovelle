import { useState } from 'react'
import { Button, Checkbox, Field, Select } from '@ovelle/ui'
import type { IntakeField, IntakeForm } from '../../../../shared/recruitment-intake'

const responseTypes = [{ value: 'text', label: 'Short text' }, { value: 'yes_no', label: 'Yes or no' }]
type EditableQuestion = IntakeField & { editorId: string }

export default function RecruitmentIntakeEditor({ form, busy, save, cancel }: {
  form: IntakeForm
  busy: boolean
  save: (version: number, fields: IntakeField[]) => void
  cancel: () => void
}) {
  const [fields, setFields] = useState<EditableQuestion[]>(() =>
    form.fields.map(field => ({ ...field, editorId: crypto.randomUUID() })))
  const [showErrors, setShowErrors] = useState(false)
  function update(editorId: string, changes: Partial<IntakeField>) {
    setFields(current => current.map(field => field.editorId === editorId ? { ...field, ...changes } : field))
  }
  function labelError(label: string) {
    if (!label.trim()) return 'Enter a question.'
    if (fields.filter(field => field.label.trim().toLowerCase() === label.trim().toLowerCase()).length > 1) {
      return 'Use each question only once.'
    }
  }
  function commit() {
    if (fields.some(({ label }) => labelError(label))) {
      setShowErrors(true)
      return
    }
    save(form.version, fields.map(({ label, instructions, kind, required }) => ({ label, instructions, kind, required })))
  }

  return <section aria-label="Edit intake questions">
    <h4>Application questions</h4>
    <p>Ask only about this shift. Keep contact, emergency and medical details out of the form. New versions apply to future submissions.</p>
    {fields.map((field, index) => <fieldset key={field.editorId}>
      <legend>Question {index + 1}</legend>
      <Field label={`Question ${index + 1} label`} value={field.label} maxLength={80} disabled={busy}
        error={showErrors ? labelError(field.label) : undefined}
        onChange={event => update(field.editorId, { label: event.currentTarget.value })}/>
      <Field label="Instructions (optional)" value={field.instructions} maxLength={120} disabled={busy}
        onChange={event => update(field.editorId, { instructions: event.currentTarget.value })}/>
      <Select label="Answer type" options={responseTypes} value={field.kind} disabled={busy}
        onValueChange={kind => { if (kind === 'yes_no' || kind === 'text') update(field.editorId, { kind }) }}/>
      <Checkbox label="Required answer" checked={field.required} disabled={busy}
        onChange={event => update(field.editorId, { required: event.currentTarget.checked })}/>
      <Button variant="quiet" disabled={busy} onClick={() => setFields(current => current.filter(item => item.editorId !== field.editorId))}>
        Remove question {index + 1}
      </Button>
    </fieldset>)}
    {fields.length < 5 && <Button variant="secondary" disabled={busy} onClick={() => {
      setFields(current => [...current, { editorId: crypto.randomUUID(), label: '', instructions: '', kind: 'text', required: true }])
    }}>Add question</Button>}
    <Button disabled={busy} onClick={commit}>Save application questions</Button>
    <Button variant="quiet" disabled={busy} onClick={cancel}>Cancel editing</Button>
  </section>
}
