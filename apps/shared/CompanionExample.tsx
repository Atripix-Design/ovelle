import { useState } from 'react';
import { SegmentedControl } from '@ovelle/ui';

const candidates = [
  { value: 'avery', label: 'Avery Chen', availability: 'Confirmed for this shift', interests: 'Outdoor projects', readiness: 'Orientation complete', outcome: 'Suggested for review' },
  { value: 'morgan', label: 'Morgan Reed', availability: 'Not confirmed', interests: 'Outdoor projects', readiness: 'Orientation complete', outcome: 'Needs availability confirmation' },
] as const;

export function CompanionExample() {
  // The example compares two fixture records locally, without assigning anyone.
  const [selection, setSelection] = useState<string>(candidates[0].value);
  const candidate = candidates.find(item => item.value === selection) ?? candidates[0];

  return <aside className="home-match-example" aria-label="Volunteer matching example">
    <div className="home-match-heading">
      <div>
        <h3>Volunteer match</h3>
        <p>Riverside cleanup · Sat, Dec 5 · 9–11 AM</p>
      </div>
      <span className="home-match-fixture">Example data</span>
    </div>
    <SegmentedControl className="home-match-picker" label="Compare volunteers" options={candidates}
      value={selection} onValueChange={setSelection} material="solid"/>
    <div className="home-match-result" aria-live="polite" aria-atomic="true">
      <p className="home-match-outcome">{candidate.outcome}</p>
      <dl className="home-match-evidence">
        <div><dt>Availability</dt><dd>{candidate.availability}</dd></div>
        <div><dt>Interests</dt><dd>{candidate.interests}</dd></div>
        <div><dt>Readiness</dt><dd>{candidate.readiness}</dd></div>
      </dl>
    </div>
    <p className="home-match-note">Compare the records before making an assignment.</p>
  </aside>;
}
