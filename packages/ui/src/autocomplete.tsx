import { useEffect, useId, useRef, useState } from 'react';
import { Field } from './controls.js';
import { useMaterial } from './material.js';
import type { MaterialProps } from './material.js';

export type AutocompleteOption = { value: string; label: string };
export type AutocompleteProps = MaterialProps & {
  label: string; value: string; options: readonly AutocompleteOption[]; onChange: (value: string) => void;
  onSelect: (option: AutocompleteOption) => void; loading?: boolean; disabled?: boolean;
  placeholder?: string; maxLength?: number; className?: string; menuClassName?: string; emptyMessage?: string;
};

/** Editable selection; filtering and remote request lifecycle belong to the caller. */
export function Autocomplete({ label, value, options, onChange, onSelect, loading, disabled, placeholder, maxLength, className, menuClassName, emptyMessage = 'No matches found', material, glassFrost, reduceTransparency }: AutocompleteProps) {
  const id = useId(), root = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false), [active, setActive] = useState(-1);
  const menu = useMaterial({ material, glassFrost, reduceTransparency, className: menuClassName }, 'select-menu');
  const optionKey = JSON.stringify(options.map(option => [option.value, option.label]));
  useEffect(() => { setActive(-1); }, [optionKey]);
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
  useEffect(() => { if (!open) return; const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); }; document.addEventListener('pointerdown', outside); return () => document.removeEventListener('pointerdown', outside); }, [open]);
  const choose = (index: number) => { const option = options[index]; if (option) { onSelect(option); setOpen(false); setActive(-1); } };
  return <div className={['ov-autocomplete', className].filter(Boolean).join(' ')} ref={root} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
    <Field label={label} kind="search" supportingText="hidden" material={material} glassFrost={glassFrost} reduceTransparency={reduceTransparency} value={value} disabled={disabled} placeholder={placeholder} maxLength={maxLength} autoComplete="off" role="combobox" aria-autocomplete="list" aria-expanded={open} aria-controls={`${id}-list`} aria-activedescendant={open && active >= 0 && active < options.length ? `${id}-${active}` : undefined} onFocus={() => setOpen(true)} onChange={event => { onChange(event.target.value); setActive(-1); setOpen(true); }} onKeyDown={event => {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setOpen(true); setActive(current => options.length ? current < 0 ? (event.key === 'ArrowDown' ? 0 : options.length - 1) : (current + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length : -1); }
      else if (event.key === 'Enter' && open && active >= 0) { event.preventDefault(); choose(active); }
      else if (event.key === 'Escape' && open) { event.preventDefault(); setOpen(false); }
    }} />
    {open && <div {...menu} id={`${id}-list`} role="listbox" aria-label={`${label} suggestions`} aria-busy={loading || undefined}>{options.map((option, index) => <div key={option.value} id={`${id}-${index}`} role="option" aria-selected={index === active} data-active={index === active || undefined} onPointerMove={() => setActive(index)} onMouseDown={event => event.preventDefault()} onClick={() => choose(index)}>{option.label}</div>)}{(loading || !options.length) && <div className="ov-autocomplete-status" role="status">{loading ? 'Searching…' : emptyMessage}</div>}</div>}
  </div>;
}
