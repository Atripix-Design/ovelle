import { Select } from '@ovelle/ui'

/** A fixed scope is context, not a menu. Show a picker only when a choice exists. */
export function WorkspaceScopeField({ label, value, items, disabled, onChange }: {
  label: string; value: string; items: readonly { id: string; name: string }[]
  disabled: boolean; onChange: (value: string) => void
}) {
  const fixed = items.length === 1 && items[0].id === value
  if (fixed) return <div className="workspace-context-value"><span>{label}</span><strong>{items[0].name}</strong></div>
  return <Select label={label} material="solid" value={value} disabled={disabled} onValueChange={onChange}
    options={[{ value: '', label: `Choose ${label.toLowerCase()}`, disabled: true },
      ...items.map(item => ({ value: item.id, label: item.name }))]} />
}
