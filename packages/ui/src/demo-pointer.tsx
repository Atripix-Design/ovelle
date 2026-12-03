import { useLayoutEffect, useRef } from 'react'

const cursor = new URL('../assets/demo-cursor.svg', import.meta.url).href

type Point = { x: number; y: number }

export type DemoPointerProps = {
  point: Point
  pressed?: boolean
  /** Thumbnail carried by a simulated file drag. */
  dragImage?: string
  /** Travel time in milliseconds so a walkthrough can synchronize its next action. */
  travelMs?: number
  reduceMotion?: boolean
  className?: string
}

function pose({ x, y }: Point, tilt = 0) {
  return `translate3d(${x}px, ${y}px, 0) rotate(${tilt}deg)`
}

function flightFrames(from: Point, to: Point, viewport: Point, carrying: boolean): Keyframe[] {
  const dx = to.x - from.x, dy = to.y - from.y
  const distance = Math.hypot(dx, dy)
  const side = Math.abs(dx) > Math.abs(dy)
    ? Math.sign(from.y + to.y - viewport.y) * Math.sign(dx)
    : Math.sign(viewport.x - from.x - to.x) * Math.sign(dy)
  const bow = Math.min(64, distance * .19) * (side || 1)
  const control = (along: number, across: number): Point => ({
    x: Math.max(0, Math.min(viewport.x, from.x + dx * along + dy / distance * bow * across)),
    y: Math.max(0, Math.min(viewport.y, from.y + dy * along - dx / distance * bow * across)),
  })
  const a = control(.25, 1), b = control(.76, .68)
  const tilt = carrying ? 0 : Math.max(-8, Math.min(8, dx / 38))
  // Bake the path into transform keyframes. The compositor can play the whole
  // flight while React renders input, with no animation-frame loop.
  return Array.from({ length: 25 }, (_, index) => {
    const t = index / 24, u = 1 - t
    const x = u ** 3 * from.x + 3 * u ** 2 * t * a.x + 3 * u * t ** 2 * b.x + t ** 3 * to.x
    const y = u ** 3 * from.y + 3 * u ** 2 * t * a.y + 3 * u * t ** 2 * b.y + t ** 3 * to.y
    return { offset: t, transform: pose({ x, y }, tilt * Math.sin(Math.PI * t) ** 2) }
  })
}

/** Decorative presentation pointer with its tip anchored at the supplied viewport point. */
export function DemoPointer({ point, pressed, dragImage, travelMs = 380, reduceMotion, className }: DemoPointerProps) {
  const tip = useRef<HTMLSpanElement>(null)
  const flight = useRef<Animation>(null)
  const previous = useRef(point)
  const { x, y } = point
  const carrying = Boolean(dragImage)

  useLayoutEffect(() => {
    const element = tip.current
    if (!element) return
    const to = { x, y }
    let from = previous.current
    if (flight.current?.playState === 'running') {
      // If a new target interrupts a flight, resume from its painted position.
      const matrix = new DOMMatrixReadOnly(getComputedStyle(element).transform)
      from = { x: matrix.m41, y: matrix.m42 }
    }
    flight.current?.cancel()
    flight.current = null
    previous.current = to
    element.style.transform = pose(to)
    if (reduceMotion || matchMedia('(prefers-reduced-motion: reduce)').matches || travelMs <= 0
      || Math.hypot(x - from.x, y - from.y) < 1) return
    flight.current = element.animate(flightFrames(from, to, { x: window.innerWidth, y: window.innerHeight }, carrying),
      { duration: travelMs, easing: 'cubic-bezier(.42, 0, .23, 1)' })
  }, [x, y, travelMs, reduceMotion, carrying])

  useLayoutEffect(() => () => flight.current?.cancel(), [])

  return <span ref={tip} className={['ov-demo-pointer', className].filter(Boolean).join(' ')}
    data-pressed={pressed || undefined} data-reduce-motion={reduceMotion || undefined} aria-hidden="true">
    {dragImage && <span className="ov-demo-pointer__drag">
      <img src={dragImage} width={52} height={34} alt="" draggable={false} />
      <svg className="ov-demo-pointer__copy" width="16" height="16" viewBox="0 0 16 16" fill="none">
        <circle cx="8" cy="8" r="6.75" fill="#1c953e" stroke="white" strokeWidth="1.5" />
        <path d="M8 4.7v6.6m-3.3-3.3h6.6" stroke="white" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    </span>}
    <span className="ov-demo-pointer__pulse" />
    <img className="ov-demo-pointer__art" src={cursor} width={36} height={36} alt="" draggable={false} />
  </span>
}
