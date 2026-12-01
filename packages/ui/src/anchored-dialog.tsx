import { useCallback, useId, useLayoutEffect, useRef, type ReactNode } from 'react'
import { useMaterial, type MaterialProps } from './material.js'

export interface AnchoredDialogProps extends MaterialProps {
  anchor: HTMLElement
  title: string
  children: ReactNode | ((dismiss: () => void) => ReactNode)
  onDismiss: () => void
  busy?: boolean
  className?: string
  contentClassName?: string
}

/** Keeps contextual controls beside their trigger without clipping them to a scroll container. */
export function AnchoredDialog({ anchor, title, children, onDismiss, busy, className, contentClassName, material = 'soft-glass', ...settings }: AnchoredDialogProps) {
  const id = useId()
  const dialog = useRef<HTMLDivElement>(null)
  const dismiss = useRef({ onDismiss, busy })
  const motionRevision = useRef(0)
  const visual = useMaterial({ ...settings, material, className }, 'anchored-dialog')
  useLayoutEffect(() => { dismiss.current = { onDismiss, busy } }, [onDismiss, busy])
  const close = useCallback(() => {
    const panel = dialog.current
    if (!panel?.matches(':popover-open') || dismiss.current.busy) return
    const revision = ++motionRevision.current
    const returnFocus = panel.contains(document.activeElement)
    panel.inert = true
    panel.hidePopover()
    if (anchor.isConnected && (returnFocus || document.activeElement === document.body)) anchor.focus({ preventScroll: true })
    // Let the native popover finish its short top-layer exit. A new trigger can
    // replace it immediately, and a second click on this trigger reverses it.
    const exits = panel.getAnimations().map(animation => animation.finished)
    void Promise.allSettled(exits).then(() => {
      if (revision === motionRevision.current && panel.isConnected && !panel.matches(':popover-open')) dismiss.current.onDismiss()
    })
  }, [anchor])
  useLayoutEffect(() => {
    const panel = dialog.current!
    const show = () => {
      motionRevision.current++
      panel.inert = false
      panel.showPopover()
      place()
      const initialFocus = panel.querySelector<HTMLElement>('[data-dialog-initial-focus]') ?? panel
      initialFocus.focus({ preventScroll: true })
    }
    const place = () => {
      if (!panel.matches(':popover-open')) return
      const margin = 12
      const width = document.documentElement.clientWidth
      const height = document.documentElement.clientHeight
      const { left, right, top, bottom } = anchor.getBoundingClientRect()
      const panelWidth = panel.offsetWidth, panelHeight = panel.offsetHeight
      const center = (top + bottom) / 2
      const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), Math.max(min, max))
      const marginLeft = right + margin
      const marginRight = left - margin - panelWidth
      const visible = bottom > 0 && top < height && right > 0 && left < width
      const side = !visible ? 'none' : marginLeft + panelWidth <= width - margin ? 'right' : marginRight >= margin ? 'left' : 'none'
      const y = side === 'none'
        ? clamp(bottom + margin + panelHeight <= height ? bottom + margin : (height - panelHeight) / 2, margin, height - panelHeight - margin)
        : clamp(center - 72, margin, height - panelHeight - margin)
      panel.dataset.side = side
      panel.style.left = `${side === 'right' ? marginLeft : side === 'left' ? marginRight : (width - panelWidth) / 2}px`
      panel.style.top = `${y}px`
      panel.style.setProperty('--ov-pointer-y', `${clamp(center - y, 22, panelHeight - 22)}px`)
    }
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && panel.matches(':popover-open')) {
        event.preventDefault()
        close()
      }
    }
    const outside = (event: PointerEvent) => {
      const path = event.composedPath()
      if (!path.includes(panel) && !path.includes(anchor)) close()
    }
    const toggle = () => panel.matches(':popover-open') ? close() : show()
    show()
    let frame = 0
    const schedulePlacement = () => {
      if (frame) return
      frame = requestAnimationFrame(() => { frame = 0; place() })
    }
    const observer = new ResizeObserver(schedulePlacement)
    observer.observe(panel)
    observer.observe(anchor)
    anchor.addEventListener('click', toggle)
    window.addEventListener('resize', schedulePlacement)
    window.addEventListener('scroll', schedulePlacement, true)
    document.addEventListener('keydown', key)
    document.addEventListener('pointerdown', outside, true)
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
      anchor.removeEventListener('click', toggle)
      window.removeEventListener('resize', schedulePlacement)
      window.removeEventListener('scroll', schedulePlacement, true)
      document.removeEventListener('keydown', key)
      document.removeEventListener('pointerdown', outside, true)
      const focusWasInside = panel.contains(document.activeElement)
      panel.hidePopover()
      if (anchor.isConnected && (focusWasInside || document.activeElement === document.body)) anchor.focus({ preventScroll: true })
    }
  }, [anchor, close])
  return <div {...visual} ref={dialog} popover="manual" role="dialog" aria-labelledby={id} aria-busy={busy} tabIndex={-1}>
    <div className={['ov-anchored-dialog-content', contentClassName].filter(Boolean).join(' ')}>
      <h2 id={id}>{title}</h2>
      {typeof children === 'function' ? children(close) : children}
    </div>
  </div>
}
