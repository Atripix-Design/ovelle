import { useEffect, useRef, useState } from 'react'

const minimumLaunchMs = 4_200
const startupLimitMs = 12_000

type LaunchPhase = 'minimum' | 'waiting' | 'fading' | 'finished'

export function useDesktopLaunch(ready: boolean, reduceMotion: boolean | undefined, skip = false) {
  const [phase, setPhase] = useState<LaunchPhase>(skip ? 'finished' : 'minimum')
  const overlay = useRef<HTMLDivElement>(null)
  const holding = phase === 'minimum' || phase === 'waiting'

  useEffect(() => {
    if (!holding) return
    let minimum: number | undefined
    let deadline: number | undefined
    // Start the hold on the opening's first frame. Unresolved startup can continue in the app.
    const firstFrame = window.requestAnimationFrame(() => {
      minimum = window.setTimeout(() => setPhase('waiting'), minimumLaunchMs)
      deadline = window.setTimeout(() => setPhase('fading'), startupLimitMs)
    })
    return () => {
      window.cancelAnimationFrame(firstFrame)
      window.clearTimeout(minimum)
      window.clearTimeout(deadline)
    }
  }, [holding])

  useEffect(() => {
    if (phase === 'waiting' && ready) setPhase('fading')
  }, [phase, ready])

  useEffect(() => {
    if (phase !== 'fading' || !overlay.current) return
    const shorterFade = reduceMotion || window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const animation = overlay.current.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: shorterFade ? 180 : 320,
      easing: 'cubic-bezier(.23, 1, .32, 1)',
      fill: 'forwards',
    })
    animation.onfinish = () => setPhase('finished')
    return () => animation.cancel()
  }, [phase, reduceMotion])

  return { phase, holding, overlay }
}
