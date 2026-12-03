import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type { DemoPointerProps } from '@ovelle/ui'

type DemoPointerState = Pick<DemoPointerProps, 'point' | 'pressed' | 'travelMs' | 'dragImage'>
type Point = DemoPointerState['point']
type FileDrop = { file: File; preview: string; ready: string }

function pause(duration: number, signal: AbortSignal) {
  signal.throwIfAborted()
  return new Promise<void>((resolve, reject) => {
    const cancel = () => {
      window.clearTimeout(timer)
      reject(signal.reason)
    }
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', cancel)
      resolve()
    }, duration)
    signal.addEventListener('abort', cancel, { once: true })
  })
}

type Playback = ReturnType<typeof createPlayback>
function createPlayback(root: HTMLElement, signal: AbortSignal, reduced: boolean,
  currentPoint: React.RefObject<Point | null>, show: (pointer: DemoPointerState) => void) {
  function findTarget(selector: string) {
    const element = root.querySelector<HTMLElement>(selector)
    if (!element) throw new Error('Missing demo target: ' + selector)
    return element
  }

  async function travelTo(point: Point, dragImage?: string) {
    const previous = currentPoint.current
    const distance = previous ? Math.hypot(point.x - previous.x, point.y - previous.y) : 0
    const travelMs = reduced || distance < 1 ? 0 : Math.round(dragImage
      ? Math.min(550, Math.max(310, 180 + distance * .55))
      : Math.min(500, Math.max(175, 130 + distance * .42)))
    currentPoint.current = point
    const tracking = { point, travelMs, dragImage }
    show(tracking)
    await pause(reduced ? 130 : travelMs + 70, signal)
    return tracking
  }

  async function pointAt(target: string, type?: { value: string; update: (value: string) => void }) {
    const element = findTarget(target)
    element.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
    // Account review animates into place. Wait for that real transition before
    // measuring its button so the pointer lands on the painted control.
    const transitions = element.closest('[data-account-review]')?.getAnimations({ subtree: true })
      .filter(animation => animation instanceof CSSTransition) ?? []
    if (transitions.length) {
      const remaining = Math.max(...transitions.map(animation => Number(animation.effect?.getComputedTiming().endTime) - Number(animation.currentTime)))
      await pause(Math.max(0, remaining), signal)
    }
    const bounds = element.getBoundingClientRect()
    const point = { x: type ? bounds.left + 17 : bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 }
    const tracking = await travelTo(point)
    show({ ...tracking, pressed: true })
    await pause(95, signal)
    show(tracking)
    if (type) {
      element.focus({ preventScroll: true })
      if (reduced) type.update(type.value)
      else for (let end = 1; end <= type.value.length; end++) {
        type.update(type.value.slice(0, end))
        await pause(23 + (end % 3) * 6, signal)
      }
      await pause(170, signal)
    } else {
      element.click()
    }
  }

  async function dropFile(selector: string, { file, preview, ready }: FileDrop) {
    const element = findTarget(selector)
    let bounds = element.getBoundingClientRect()
    // Leave the form still when the target is already on screen.
    if (bounds.top < 12 || bounds.bottom > window.innerHeight - 12) {
      element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
      bounds = element.getBoundingClientRect()
    }
    const { left, top, right, width, height } = bounds
    const target = { x: left + width / 2, y: top + height / 2 }
    const pickup = { x: Math.min(window.innerWidth - 68, right + 76), y: Math.max(22, top - 86) }
    const atPickup = await travelTo(pickup)
    show({ ...atPickup, dragImage: preview })
    await pause(160, signal)
    const atTarget = await travelTo(target, preview)

    // The thumbnail is decorative, but the drop goes through the same uploader
    // and image preparation as a real file dragged into the form.
    const dataTransfer = new DataTransfer()
    dataTransfer.effectAllowed = 'copy'
    dataTransfer.items.add(file)
    const send = (kind: 'dragenter' | 'dragover' | 'dragleave' | 'drop') =>
      element.dispatchEvent(new DragEvent(kind, { bubbles: true, cancelable: true, dataTransfer,
        clientX: target.x, clientY: target.y }))
    send('dragenter')
    send('dragover')
    try {
      await pause(280, signal)
    } catch (error) {
      send('dragleave')
      throw error
    }
    send('drop')
    show({ ...atTarget, dragImage: undefined })
    for (let attempt = 0; attempt < 80 && !root.querySelector(ready); attempt++) await pause(25, signal)
    if (!root.querySelector(ready)) throw new Error('The demo cover did not load')
    await pause(320, signal)
  }

  return { pointAt, dropFile }
}

/** One playback task per mounted step. Cancelling clears timers before further input. */
export function useDemoPlayback(options: {
  root: React.RefObject<HTMLElement | null>
  enabled: boolean
  step: number
  reduceMotion?: boolean
  play: (playback: Playback) => Promise<void>
  onFailure: () => void
}) {
  const [pointer, show] = useState<DemoPointerState | null>(null)
  const currentPoint = useRef<Point | null>(null)
  const play = useEffectEvent(options.play)
  const fail = useEffectEvent(options.onFailure)
  const { enabled, step, root, reduceMotion } = options
  useEffect(() => {
    if (!enabled || !root.current) {
      currentPoint.current = null
      show(null)
      return
    }
    const controller = new AbortController()
    const reduced = Boolean(reduceMotion || window.matchMedia('(prefers-reduced-motion: reduce)').matches)
    const playback = createPlayback(root.current, controller.signal, reduced, currentPoint, show)
    if (step === 0) {
      currentPoint.current = { x: 80, y: window.innerHeight - 38 }
      show({ point: currentPoint.current, travelMs: 0 })
    }
    void pause(step === 0 ? 250 : 360, controller.signal).then(() => play(playback)).catch(error => {
      if (!controller.signal.aborted) {
        console.error(error)
        fail()
      }
    })
    return () => controller.abort()
  }, [enabled, step, root, reduceMotion])
  return enabled ? pointer : null
}
