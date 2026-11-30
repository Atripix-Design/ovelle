import { useRef } from 'react';
import type { ReactNode } from 'react';
import { WorkspaceExcerpt } from './WorkspaceExcerpt';
import { underlineTransform, useUnderlineEdges } from './walkthroughMotion';
import type { WalkthroughMotion } from './walkthroughMotion';

const scheduleTabs = ['Calendar', 'Opportunities', 'Group bookings', 'Day-of roster', 'Coverage'];
const volunteerTabs = ['Directory', 'Readiness', 'Intake setup', 'Possible duplicates'];

const views = [
  { page: 'Schedule', tabs: scheduleTabs, tab: 'Group bookings', title: 'Find a team for Riverside cleanup', description: 'Partner interests and team size', detail: '3 partner records',
    label: 'Group bookings view showing three teams, with Northlight Labs highlighted for its environmental interests.' },
  { page: 'Volunteers', tabs: volunteerTabs, tab: 'Directory', title: 'Maya Chen', description: 'Northlight Labs · Volunteer', detail: 'Active',
    label: 'Maya Chen’s example volunteer record shows outdoor interests, Friday availability, and 12 verified service hours.' },
  { page: 'Schedule', tabs: scheduleTabs, tab: 'Opportunities', title: 'Riverside cleanup', description: 'Friday · 9 AM–noon', detail: 'Northlight Labs',
    label: 'Riverside cleanup opportunity with 12 confirmed volunteers, 4 open places, a planned briefing, and a draft invitation.' },
] as const;

type Row = readonly [name: string, detail: string, status: string];
function RecordsTable({ headings, rows, highlighted }: { headings: Row; rows: readonly Row[]; highlighted?: string }) {
  return <div className="home-workflow-record">
    <table className="home-workflow-table">
      <thead><tr>{headings.map(heading => <th key={heading} scope="col">{heading}</th>)}</tr></thead>
      <tbody>{rows.map(([name, detail, status]) => <tr key={name} data-highlighted={name === highlighted || undefined}>
        <th scope="row">{name}</th><td>{detail}</td><td>{status}</td>
      </tr>)}</tbody>
    </table>
  </div>;
}

const records: readonly ReactNode[] = [
  <RecordsTable headings={['Partner', 'Volunteering interests', 'Team size']} highlighted="Northlight Labs" rows={[
    ['Northlight Labs', 'Environment', '24 volunteers'], ['Helix Studio', 'Mentoring', '12 volunteers'], ['Tideway', 'Community support', '40 volunteers'],
  ]}/>,
  <div className="home-workflow-profile">
    <div className="home-workflow-record">
      <h4>Volunteer details</h4>
      <dl><div><dt>Interests</dt><dd>Outdoor projects</dd></div><div><dt>Availability</dt><dd>Fri · 9 AM–noon</dd></div></dl>
    </div>
    <div className="home-workflow-record">
      <h4>Participation</h4>
      <dl><div><dt>Service hours</dt><dd>12 verified hours</dd></div><div><dt>Most recent</dt><dd>Park restoration</dd></div></dl>
    </div>
  </div>,
  <>
    <dl className="home-workflow-capacity">
      <div><dt>Confirmed</dt><dd>12</dd></div><div><dt>Open places</dt><dd>4</dd></div><div><dt>Capacity</dt><dd>16</dd></div>
    </dl>
    <RecordsTable headings={['Next step', 'Details', 'Status']} rows={[
      ['Team briefing', 'Thursday · 10 AM', 'Planned'], ['Volunteer invitation', 'Ready for review', 'Draft'],
    ]}/>
  </>,
];

export function WorkflowExcerpt({ active, motion }: { active: number; motion: WalkthroughMotion }) {
  const tabs = useRef<HTMLDivElement>(null);
  const underline = underlineTransform(useUnderlineEdges(tabs), motion);
  return <WorkspaceExcerpt className="home-workflow-excerpt" label={views[active].label} activePage={views[active].page}>
    <div className="home-workflow-layers home-workflow-window-title">
      {views.map((view, index) => <h2 key={view.title} style={{ opacity: motion.fade[index] }}>{view.page}</h2>)}
    </div>
    <div className="home-workflow-layers home-workflow-tabs" ref={tabs}>
      {views.map((view, index) => <div key={view.title} className="home-app-tabs" style={{ opacity: motion.fade[index] }}>
        {view.tabs.map(tab => <span key={tab} data-underline-target={tab === view.tab || undefined}>{tab}</span>)}
      </div>)}
      <span className="home-workflow-underline" hidden={!underline} style={{ transform: underline }}/>
    </div>
    <div className="home-workflow-layers">
      {views.map((view, index) => <div data-walkthrough-view={index} key={view.title} style={{ opacity: motion.fade[index] }}>
        <header className="home-workflow-window-context">
          <div><h3>{view.title}</h3><p>{view.description}</p></div><span>{view.detail}</span>
        </header>
        {records[index]}
      </div>)}
    </div>
  </WorkspaceExcerpt>;
}
