import { useId, useRef, type CSSProperties } from 'react'
import type { MaterialProps } from './material.js'
import { useMaterial } from './material.js'
import { Button } from './actions.js'

export interface AccountMenuProps extends MaterialProps {
  title: string
  subtitle?: string
  signOutDisabled?: boolean
  className?: string
  panelClassName?: string
  onProfile: () => void
  onSettings: () => void
  onSignOut: () => void
  onOpenChange?: (open: boolean) => void
}

function AccountIcon({ kind }: { kind: 'profile' | 'settings' | 'exit' }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {kind === 'profile' ? <>
      <circle cx="12" cy="12" r="9.5" />
      <circle cx="12" cy="9.5" r="2.75" />
      <path d="M5.8 19.1a6.5 6.5 0 0 1 12.4 0" />
    </> : kind === 'settings' ? <>
      <path d="m9.5 3-.6 2.2-1.7 1-2.2-.6-2.5 4.3L4.1 11v2l-1.6 1.5L5 18.8l2.2-.6 1.7 1 .6 2.2h5l.6-2.2 1.7-1 2.2.6 2.5-4.3-1.6-1.5v-2l1.6-1.5L19 5.2l-2.2.6-1.7-1-.6-2.2z" />
      <circle cx="12" cy="12" r="3" />
    </> : <>
      <path d="M11 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5M9 12h11m-4-4 4 4-4 4" />
    </>}
  </svg>
}

/** An anchored, light-dismiss account popover. The consuming app owns all account actions. */
export function AccountMenu({
  title, subtitle, className, panelClassName, material = 'soft-glass', glassFrost, reduceTransparency,
  signOutDisabled, onProfile, onSettings, onSignOut, onOpenChange,
}: AccountMenuProps) {
  const id = useId()
  const anchor = `--ov-account-${id.replace(/[^a-zA-Z0-9_-]/g, '')}`
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const visual = useMaterial({ material, glassFrost, reduceTransparency, className: panelClassName }, 'account-menu-panel')
  const choose = (action: () => void) => {
    panel.current?.hidePopover()
    trigger.current?.focus({ preventScroll: true })
    action()
  }
  return <div className={['ov-account-menu', className].filter(Boolean).join(' ')}
    style={{ '--ov-account-anchor': anchor } as CSSProperties}>
    <Button ref={trigger} className="ov-account-menu-trigger" variant="secondary" tone="neutral" size="compact"
      material={material} glassFrost={glassFrost} reduceTransparency={reduceTransparency}
      aria-label="Account menu" aria-controls={id} popoverTarget={id}>
      <AccountIcon kind="profile" />
    </Button>
    <div ref={panel} {...visual} id={id} popover="auto" role="group" aria-label="Account actions"
      onToggle={event => onOpenChange?.(event.newState === 'open')}>
      <div className="ov-account-menu-identity">
        <AccountIcon kind="profile" />
        <div><strong>{title}</strong>{subtitle && <span>{subtitle}</span>}</div>
      </div>
      <Button className="ov-account-menu-action" variant="quiet" tone="neutral" onClick={() => choose(onProfile)} autoFocus>
        <AccountIcon kind="profile" />Profile
      </Button>
      <Button className="ov-account-menu-action" variant="quiet" tone="neutral" onClick={() => choose(onSettings)}>
        <AccountIcon kind="settings" />Settings
      </Button>
      <div className="ov-account-menu-exit">
        <Button className="ov-account-menu-action" variant="quiet" tone="neutral" disabled={signOutDisabled} onClick={() => choose(onSignOut)}>
          <AccountIcon kind="exit" />Sign Out
        </Button>
      </div>
    </div>
  </div>
}
