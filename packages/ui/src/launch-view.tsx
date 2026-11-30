import type { CSSProperties } from 'react';
import { useOvelleSettings } from './material.js';
import { TideRibbons } from './tide-ribbons.js';

export type LaunchViewProps = {
  className?: string;
};

const loadingText = 'Loading';

export function LaunchView({ className }: LaunchViewProps) {
  const { reduceMotion, theme = 'light' } = useOvelleSettings();

  return (
    <main className={['ov-launch', className].filter(Boolean).join(' ')} data-ovelle-theme={theme}
      data-ovelle-reduced-motion={reduceMotion || undefined}>
      <div className="ov-launch__waves" aria-hidden="true">
        <TideRibbons className="ov-launch__ribbon" />
      </div>
      <h1 className="ov-launch__title" aria-label="Ovelle">ovelle</h1>
      <p className="ov-launch__loading" role="status">
        <span className="ov-sr-only">{loadingText}</span>
        <span aria-hidden="true">
          {Array.from(loadingText, (letter, index) => (
            <span key={index} className="ov-launch__letter" style={{ '--letter-index': index } as CSSProperties}>{letter}</span>
          ))}
        </span>
      </p>
    </main>
  );
}
