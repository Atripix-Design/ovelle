import { useState } from 'react'
import { Button, workspaceIcons } from '@ovelle/ui'

export const workspacePages = {
  today: { label: 'Today', icon: workspaceIcons.today, views: [['today', 'Today']] },
  volunteers: { label: 'Volunteers', icon: workspaceIcons.volunteers, views: [
    ['directory', 'Directory'], ['person', 'Volunteer record'], ['readiness', 'Readiness'], ['intake', 'Intake setup'], ['duplicates', 'Possible duplicates'],
  ], records: [
    ['form-templates', 'Form templates', 'intake'], ['role-requirements', 'Role requirements', 'intake'],
  ] },
  schedule: { label: 'Schedule', icon: workspaceIcons.schedule, views: [
    ['schedule', 'Calendar'], ['opportunities', 'Opportunities'], ['groups', 'Group bookings'],
    ['roster', 'Day-of roster'], ['coverage', 'Coverage'],
  ] },
  hours: { label: 'Service hours', icon: workspaceIcons.hours, views: [
    ['hours', 'Pending'], ['follow-up', 'Follow-up'], ['recognition', 'Approved'],
  ] },
  giving: { label: 'Giving', icon: workspaceIcons.giving, views: [
    ['giving', 'Giving'],
  ] },
  administration: { label: 'Administration', icon: workspaceIcons.administration, views: [
    ['administration', 'Organization'], ['access', 'My access'], ['data-operations', 'Data operations'],
  ], records: [
    ['imports', 'Imports', 'data-operations'], ['reports', 'Reports', 'data-operations'],
  ] },
} as const

export type WorkspacePage = keyof typeof workspacePages
type PageConfiguration = (typeof workspacePages)[WorkspacePage]
type RecordPage = Extract<PageConfiguration, { records: unknown }>['records'][number]
export type WorkspaceView = PageConfiguration['views'][number][0] | RecordPage[0]
const pages = Object.keys(workspacePages) as WorkspacePage[]

export function workspaceRoute(view: WorkspaceView) {
  for (const page of pages) {
    const config = workspacePages[page]
    const records = 'records' in config ? config.records : []
    const record = records.find(([id]) => id === view)
    if (record || config.views.some(([id]) => id === view)) {
      const tab = record?.[2] ?? view
      return { page, config, tab, record, destinations: records.filter(([, , parent]) => parent === view) }
    }
  }
  return { page: 'today' as const, config: workspacePages.today, tab: 'today' as const, record: undefined, destinations: [] }
}

export function WorkspaceRail({ page, onNavigate, disabled }: {
  page: WorkspacePage; onNavigate: (view: WorkspaceView) => void; disabled: boolean
}) {
  const [dismissed, setDismissed] = useState<WorkspacePage | null>(null)
  return (
    <nav aria-label="Workspace" className="workspace-rail">
      {pages.map(key => {
        const { icon, label, views } = workspacePages[key]
        return (
          <div key={key} className="workspace-rail-entry"
            data-tooltip-dismissed={dismissed === key || undefined}
            onPointerEnter={() => setDismissed(null)}
            onFocus={() => setDismissed(null)}
            onKeyDown={event => { if (event.key === 'Escape') setDismissed(key) }}>
            <Button variant="quiet" aria-label={label} size="compact" tone="neutral" material="solid"
              className="workspace-rail-button" aria-current={page === key ? 'page' : undefined}
              disabled={disabled} onClick={() => onNavigate(views[0][0])}>
              <span className="workspace-rail-icon" aria-hidden="true" style={{ maskImage: `url("${icon}")` }} />
              <span className="workspace-rail-label">{label}</span>
            </Button>
            <span className="workspace-rail-tooltip" aria-hidden="true">{label}</span>
          </div>
        )
      })}
    </nav>
  )
}
