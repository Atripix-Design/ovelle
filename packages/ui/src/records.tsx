import { useId, useLayoutEffect, useRef } from 'react'
import type { ComponentPropsWithoutRef, MouseEvent, ReactNode } from 'react'
import { useMaterial } from './material.js'
import type { MaterialProps } from './material.js'

export interface RecordRowProps {
  title: string
  subtitle?: ReactNode
  leading?: ReactNode
  details?: ReactNode
  actions?: ReactNode
  onOpen?: (event: MouseEvent<HTMLButtonElement>) => void
  openButtonProps?: Pick<ComponentPropsWithoutRef<'button'>, 'aria-haspopup' | 'aria-expanded'>
  layout?: 'line' | 'tile'
  className?: string
}

export function RecordRow({ title, subtitle, leading, details, actions, onOpen, openButtonProps, layout = 'line', className }: RecordRowProps) {
  return (
    <div className={['ov-record-row', className].filter(Boolean).join(' ')} data-layout={layout}>
      {leading && <div className="ov-record-leading">{leading}</div>}
      <div className="ov-record-identity">
        {onOpen ? <button type="button" {...openButtonProps} className="ov-record-title" onClick={onOpen}>{title}</button> : <strong>{title}</strong>}
        {subtitle && <div className="ov-record-subtitle">{subtitle}</div>}
      </div>
      {details && <div className="ov-record-details">{details}</div>}
      {actions && <div className="ov-record-actions">{actions}</div>}
    </div>
  )
}

export interface RecordDialogProps extends MaterialProps {
  title: string
  description?: string
  children: ReactNode
  footer?: ReactNode
  busy?: boolean
  onClose: () => void
  className?: string
  bodyClassName?: string
}

/** Mount only while editing. Native modal focus and background inertness apply to every caller. */
export function RecordDialog({ title, description, children, footer, busy, onClose, className, bodyClassName, ...material }: RecordDialogProps) {
  const id = useId()
  const ref = useRef<HTMLDialogElement>(null)
  const visual = useMaterial({ ...material, className }, 'record-dialog')
  useLayoutEffect(() => {
    const dialog = ref.current!
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
    dialog.showModal()
    dialog.querySelector<HTMLElement>('[data-record-autofocus], input:not([disabled]), textarea:not([disabled]), select:not([disabled])')?.focus()
    return () => {
      dialog.close()
      if (trigger?.isConnected) trigger.focus({ preventScroll: true })
    }
  }, [])
  return (
    <dialog ref={ref} {...visual} aria-labelledby={id} aria-describedby={description ? id + '-description' : undefined}
      aria-busy={busy || undefined} onCancel={event => { event.preventDefault(); if (!busy) onClose() }}>
      <header className="ov-record-dialog-header">
        <div><h2 id={id}>{title}</h2>{description && <p id={id + '-description'}>{description}</p>}</div>
        <button type="button" className="ov-record-close" aria-label="Close" disabled={busy} onClick={onClose}>
          <svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="m5 5 10 10M15 5 5 15" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
        </button>
      </header>
      <div className={['ov-record-dialog-body', bodyClassName].filter(Boolean).join(' ')}>{children}</div>
      {footer && <footer className="ov-record-dialog-footer">{footer}</footer>}
    </dialog>
  )
}
