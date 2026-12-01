import { useState } from 'react'
import { Button } from '@ovelle/ui'
import { pages, workspacePages } from './WorkspaceNavigation'
import type { WorkspacePage, WorkspaceView } from './WorkspaceNavigation'
import './workspace-rail.css'

// OV-UI-001 — explicit owner constraint. Visible labels belong in tooltips.
export function WorkspaceRail({ page, onNavigate, disabled }: {
  page: WorkspacePage; onNavigate: (view: WorkspaceView) => void; disabled: boolean
}) {
  const [dismissed, setDismissed] = useState<WorkspacePage | null>(null)
  return (
    <nav aria-label="Workspace" className="workspace-rail" data-design-constraint="OV-UI-001">
      {pages.map(key => {
        const { icon, label, views } = workspacePages[key]
        return (
          <div key={key} className="workspace-rail-entry"
            data-tooltip-dismissed={dismissed === key || undefined}
            onPointerEnter={() => setDismissed(null)}
            onFocus={() => setDismissed(null)}
            onKeyDown={event => {
              if (event.key === 'Escape' && dismissed !== key && event.currentTarget.matches(':hover, :has(button:focus-visible)')) {
                event.preventDefault()
                setDismissed(key)
              }
            }}>
            <Button variant="quiet" aria-label={label} size="compact" tone="neutral" material="solid"
              className="workspace-rail-button" aria-current={page === key ? 'page' : undefined}
              disabled={disabled} onClick={() => onNavigate(views[0][0])}>
              <span className="workspace-rail-icon" aria-hidden="true" style={{ maskImage: `url("${icon}")` }} />
            </Button>
            <span className="workspace-rail-tooltip" role="tooltip" aria-hidden="true">{label}</span>
          </div>
        )
      })}
    </nav>
  )
}
