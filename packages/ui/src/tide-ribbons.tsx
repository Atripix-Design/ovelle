import { useId } from 'react';

type Anchor = readonly [x: number, crest: number, spread: number]

// Each group starts on the upper contour. Spacing opens toward the viewer, and
// the control points carry the rows up the right edge without crossing the form.
function ribbon(plane: string, rows: number, start: Anchor, curves: readonly (readonly [Anchor, Anchor, Anchor])[]) {
  const lines = Array.from({ length: rows }, (_, row) => {
    const depth = row / (rows - 1)
    const perspective = depth ** 1.5
    const point = ([x, crest, spread]: Anchor) => `${x} ${Math.round(crest + spread * perspective)}`
    return {
      path: `M${point(start)}${curves.map(curve => `C${curve.map(point).join(' ')}`).join('')}`,
      opacity: .15 + .53 * Math.sin(Math.PI * depth) ** .75,
      dash: depth < .3 ? '.65 5.8' : depth < .65 ? '1.5 6.6' : '3 6.3',
      // Stagger adjacent dashes so they read as a mesh instead of ladder rungs.
      offset: row * 2.37 % 8,
    }
  })
  return { plane, lines }
}

const tideRibbons = [
  ribbon('back', 25, [-35, 769, 78], [
    [[94, 758, 44], [179, 742, 54], [258, 661, 107]],
    [[340, 553, 121], [450, 578, 86], [541, 516, 112]],
    [[640, 466, 140], [706, 301, 163], [828, 230, 140]],
  ]),
  ribbon('middle', 24, [-30, 786, 97], [
    [[103, 784, 75], [123, 657, 105], [245, 638, 94]],
    [[349, 625, 122], [369, 748, 134], [492, 674, 147]],
    [[637, 588, 127], [662, 348, 157], [828, 365, 154]],
  ]),
  ribbon('front', 20, [-30, 840, 71], [
    [[113, 805, 84], [200, 712, 95], [319, 716, 108]],
    [[449, 721, 118], [476, 781, 103], [568, 696, 137]],
    [[658, 613, 134], [720, 472, 147], [828, 519, 92]],
  ]),
]

export type TideRibbonsProps = {
  /** Applied to each decorative ribbon SVG so the scene can position and animate its layers. */
  className?: string;
};

/** The decorative three-layer wave shared by Ovelle’s opening and onboarding. */
export function TideRibbons({ className }: TideRibbonsProps) {
  const tideId = useId();

  return tideRibbons.map(({ plane, lines }) => {
    const inkId = `${tideId}-${plane}`;
    return (
      <svg key={plane} className={className} data-plane={plane} viewBox="0 0 800 800" preserveAspectRatio="none" aria-hidden="true" focusable="false">
        <defs>
          <linearGradient id={inkId}>
            <stop offset="0%" stopColor="currentColor" stopOpacity="0" />
            <stop offset="23%" stopColor="currentColor" stopOpacity=".75" />
            <stop offset="64%" stopColor="currentColor" />
            <stop offset="100%" stopColor="currentColor" stopOpacity=".84" />
          </linearGradient>
        </defs>
        <g fill="none" stroke={`url(#${inkId})`} strokeLinecap="round">
          {lines.map(({ path, opacity, dash, offset }) => (
            <path key={path} d={path} opacity={opacity} strokeDasharray={dash} strokeDashoffset={offset} vectorEffect="non-scaling-stroke" />
          ))}
        </g>
      </svg>
    );
  });
}
