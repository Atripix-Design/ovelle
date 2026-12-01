import { useEffect, useId, useRef } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { Button } from './actions.js';
import { useMaterial } from './material.js';
import type { MaterialProps } from './material.js';

export type DrawerProps = MaterialProps & {
  open: boolean;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  onOpenChange: (open: boolean) => void;
  className?: string;
  style?: CSSProperties;
  contentClassName?: string;
};

/** A modal side panel whose content can scroll independently of its title. */
export function Drawer({ open, title, description, children, onOpenChange, className, contentClassName, style, material, glassFrost, reduceTransparency }: DrawerProps) {
  const ref = useRef<HTMLDialogElement>(null), restoreFocus = useRef<HTMLElement | null>(null), id = useId();
  const visual = useMaterial({ material, glassFrost, reduceTransparency, className, style }, 'drawer');
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      restoreFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
      restoreFocus.current?.focus();
      restoreFocus.current = null;
    }
  }, [open]);
  return <dialog ref={ref} {...visual} aria-labelledby={`${id}-title`} aria-describedby={description ? `${id}-description` : undefined} onCancel={event => { event.preventDefault(); onOpenChange(false); }} onClose={() => { if (open) onOpenChange(false); }}>
    <header className="ov-drawer-header"><div><h2 id={`${id}-title`}>{title}</h2>{description && <p id={`${id}-description`}>{description}</p>}</div><Button material={material} glassFrost={glassFrost} reduceTransparency={reduceTransparency} variant="secondary" tone="neutral" size="compact" onClick={() => onOpenChange(false)}>Close</Button></header>
    <div className={['ov-drawer-content', contentClassName].filter(Boolean).join(' ')}>{children}</div>
  </dialog>;
}
