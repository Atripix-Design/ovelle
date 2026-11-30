import type { CSSProperties } from 'react'

export type DemoPointerProps = {
  point: { x: number; y: number }
  pressed?: boolean
  reduceMotion?: boolean
  className?: string
}

/** Decorative presentation pointer with its tip anchored at the supplied viewport point. */
export function DemoPointer({ point, pressed, reduceMotion, className }: DemoPointerProps) {
  const style = { '--ov-pointer-x': `${point.x}px`, '--ov-pointer-y': `${point.y}px` } as CSSProperties
  return <span className={['ov-demo-pointer', className].filter(Boolean).join(' ')} style={style}
    data-pressed={pressed || undefined} data-reduce-motion={reduceMotion || undefined} aria-hidden="true">
    <span className="ov-demo-pointer__pulse" />
    <svg width="37" height="43" viewBox="0 0 37 43" fill="none" aria-hidden="true">
      <path d="M2.2 2.3c-.8-.7-2 .1-1.7 1.1L8 36.9c.2 1 1.6 1.2 2.1.3l6-11 12.5-.4c1 0 1.5-1.3.7-1.9L2.2 2.3Z"
        fill="var(--ov-action-brand)" stroke="var(--ov-text-on-brand, white)" strokeWidth="2.2" strokeLinejoin="round" />
    </svg>
  </span>
}
