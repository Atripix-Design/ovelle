import type { CSSProperties } from 'react'

const cursor = new URL('../assets/demo-cursor.svg', import.meta.url).href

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
    <img className="ov-demo-pointer__art" src={cursor} width={146} height={198} alt="" draggable={false} />
  </span>
}
