import { WorkspaceExcerpt } from './WorkspaceExcerpt';

export function CompanionExcerpt() {
  return <WorkspaceExcerpt className="home-companion-excerpt"
    label="Example Ovelle workspace showing a volunteer match for Riverside cleanup. Avery Chen is available and has completed orientation. Morgan Reed’s availability still needs confirmation.">
    <h2>Schedule</h2>
    <div className="home-app-tabs">
      <span>Calendar</span><span>Group bookings</span><span>Day-of roster</span><span data-current>Match review</span>
    </div>
    <div className="home-match-shift">
      <div><h3>Riverside cleanup</h3><p>Trail crew · Sat, Dec 5 · 9–11 AM</p></div>
      <span>1 place open</span>
    </div>
    <div className="home-match-review">
      <div className="home-match-candidates">
        <h3>Volunteers</h3>
        <ul>
          <li data-selected><strong>Avery Chen</strong><span>Suggested for review</span></li>
          <li><strong>Morgan Reed</strong><span>Availability unconfirmed</span></li>
        </ul>
      </div>
      <div className="home-match-record">
        <h3>Why Avery is suggested</h3>
        <dl>
          <div><dt>Availability</dt><dd>Confirmed for this shift</dd></div>
          <div><dt>Interests</dt><dd>Outdoor projects</dd></div>
          <div><dt>Readiness</dt><dd>Orientation complete</dd></div>
        </dl>
      </div>
    </div>
  </WorkspaceExcerpt>;
}
