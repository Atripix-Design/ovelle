import { useRef } from 'react';
import { Button, SectionLabel, workflowContent } from '@ovelle/ui';
import type { PinnedWalkthroughState, WorkflowStage } from '@ovelle/ui';
import { WorkflowExcerpt } from './WorkflowExcerpt';
import { underlineTransform, useUnderlineEdges, walkthroughMotion } from './walkthroughMotion';
import './home-walkthrough.css';

const stages: readonly WorkflowStage[] = ['find', 'enrich', 'follow-up'];

export function HomeWalkthrough({ stage, scrollProgress, selectStage, onExplore }: PinnedWalkthroughState & { onExplore: () => void }) {
  const active = stages.indexOf(stage);
  const motion = walkthroughMotion(active, scrollProgress);
  const steps = useRef<HTMLDivElement>(null);
  const underline = underlineTransform(useUnderlineEdges(steps), motion);

  return <>
    <div className="home-workflow-steps" ref={steps} data-workflow-controls role="group" aria-label="Walkthrough step"
      onKeyDown={event => {
        const index = Array.from(event.currentTarget.querySelectorAll('button')).indexOf(event.target as HTMLButtonElement);
        if (index < 0) return;
        const count = stages.length;
        const destinations: Record<string, number> = { Home: 0, End: count - 1, ArrowLeft: (index + count - 1) % count, ArrowRight: (index + 1) % count };
        const next = destinations[event.key];
        if (next === undefined) return;
        event.preventDefault();
        selectStage(stages[next]);
        event.currentTarget.querySelectorAll('button')[next].focus({ preventScroll: true });
      }}>
      {stages.map(key => <button key={key} type="button" aria-pressed={stage === key} data-underline-target
        onClick={() => selectStage(key)}>{workflowContent[key].label}</button>)}
      <span className="home-workflow-underline" hidden={!underline} style={{ transform: underline }}/>
    </div>
    <div className="home-workflow-stage">
      <div className="home-workflow-layers home-workflow-story">
        {stages.map((key, index) => {
          const data = workflowContent[key];
          return <div className="ov-workflow-copy" key={key} inert={active !== index} style={{ opacity: motion.fade[index] }}>
            <SectionLabel material="liquid-glass">{data.marker}</SectionLabel>
            <h3>{data.title}</h3>
            <p>{data.body}</p>
            <Button material="liquid-glass" onClick={onExplore}>{data.action}</Button>
          </div>;
        })}
      </div>
      <WorkflowExcerpt active={active} motion={motion}/>
    </div>
    {scrollProgress !== undefined && <small className="home-workflow-caption">Scroll to explore</small>}
  </>;
}
