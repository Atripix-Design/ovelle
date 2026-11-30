import type { ReactNode } from 'react';
import { IconAction, workspaceIcons } from '@ovelle/ui';

const rail = [
  ['Today', workspaceIcons.today], ['Volunteers', workspaceIcons.volunteers], ['Schedule', workspaceIcons.schedule],
  ['Service hours', workspaceIcons.hours], ['Giving', workspaceIcons.giving], ['Administration', workspaceIcons.administration],
] as const;

/** The homepage renders examples as screenshots, not as controls or real workspaces. */
export function WorkspaceExcerpt({ className, label, children, activePage = 'Schedule' }: { className: string; label: string; children: ReactNode; activePage?: typeof rail[number][0] }) {
  return <figure className={`home-workspace-excerpt ${className}`} role="img" aria-label={label}>
    <div className="home-app-depiction" inert aria-hidden="true">
      <div className="home-app-chrome"><strong>Riverkeepers</strong><span>Sign out</span></div>
      <div className="home-app-layout">
        <div className="home-app-rail">
          {rail.map(([name, icon]) => <IconAction key={name} className="home-app-rail-action"
            label={name} material="solid" tone="neutral" size="compact" aria-current={name === activePage ? 'page' : undefined}
            icon={<span className="home-app-icon" style={{ maskImage: `url("${icon}")` }}/>}/>)}
        </div>
        <div className="home-app-main">{children}</div>
      </div>
    </div>
  </figure>;
}
