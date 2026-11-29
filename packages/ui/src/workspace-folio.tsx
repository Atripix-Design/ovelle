import { useId } from 'react'
import type { ReactNode } from 'react'
import { useMaterial } from './material.js'
import type { MaterialProps } from './material.js'

export interface WorkspaceFolioProps extends MaterialProps {
  organizationName: string
  eventTitle?: string
  actions: ReactNode
  className?: string
}

// Normalized outlines preserve the sloping edges as the frame grows for longer names.
// The two surfaces overlap; their text and interactive children stay on a level plane.
const sheet = 'M.173 .041 L.908 .003 Q.996 -.002 .995 .098 L.923 .782 Q.92 .813 .882 .814 L.555 .814 Q.523 .814 .495 .834 Q.479 .845 .45 .845 L.175 .845 Q.146 .845 .136 .877 L.116 .942 L.047 .942 Q0 .942 .005 .896 L.126 .094 Q.132 .044 .173 .041Z'
const dock = 'M.183 .84 L.464 .84 Q.487 .84 .504 .825 Q.524 .808 .55 .808 L.883 .808 Q.915 .809 .925 .778 L.907 .963 Q.902 .999 .871 .999 L.14 .999 Q.097 .999 .111 .959 L.139 .874 Q.149 .84 .183 .84Z'

function GlassOutline({ path, id, className }: { path: string; id: string; className: string }) {
  return (
    <div aria-hidden="true" className={`ov-folio-outline ${className}`}>
      <div className="ov-folio-pane" style={{ clipPath: `url(#${id})` }} />
      <svg viewBox="0 0 1 1" preserveAspectRatio="none">
        <defs>
          <filter id={id + '-shadow'} x="-.1" y="-.1" width="1.2" height="1.25">
            <feGaussianBlur in="SourceAlpha" stdDeviation=".012" />
            <feOffset dy=".018" />
            <feComposite in2="SourceAlpha" operator="out" result="rim" />
            <feFlood floodColor="#247baf" floodOpacity=".23" />
            <feComposite in2="rim" operator="in" />
          </filter>
          <clipPath id={id} clipPathUnits="objectBoundingBox"><path d={path} /></clipPath>
        </defs>
        <path d={path} filter={`url(#${id}-shadow)`} />
        <path d={path} fill="none" stroke="currentColor" vectorEffect="non-scaling-stroke" strokeWidth="1.6" />
      </svg>
    </div>
  )
}

export function WorkspaceFolio({ organizationName, eventTitle, actions, className, ...material }: WorkspaceFolioProps) {
  const id = useId()
  const visual = useMaterial({ ...material, className }, 'workspace-folio')
  return (
    <section {...visual} aria-labelledby={id}>
      <GlassOutline path={sheet} id={id + '-sheet'} className="ov-folio-sheet" />
      <div className="ov-folio-body">
        <div className="ov-folio-name">
          <small>Your workspace</small>
          <h2 id={id}>{organizationName}</h2>
        </div>
        <dl className="ov-folio-details">
          <div>
            <dt>
              <svg viewBox="0 0 28 28" aria-hidden="true">
                <path d="M2 9 14 3l12 6M5 9v16m18-16v16M2 25h24M10 25V12h8v13m-6-10h4m-4 4h4" />
              </svg>
              Organization details
            </dt>
            <dd data-ready>
              <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m2 8 4 4 8-9" /></svg>
              Ready
            </dd>
          </div>
          <div>
            <dt>
              <svg viewBox="0 0 28 28" aria-hidden="true">
                <rect x="3" y="5" width="22" height="20" rx="2" />
                <path d="M3 11h22M8 3v5m12-5v5" />
              </svg>
              First event
            </dt>
            <dd>{eventTitle || 'Add later'}</dd>
          </div>
        </dl>
        <div className="ov-folio-preview">
          <strong>Your next chapter starts here</strong>
          <svg viewBox="0 0 500 120" preserveAspectRatio="none" aria-hidden="true">
            <path d="M0 28h500M42 28v92m100-92v92m100-92v92m100-92v92m100-92v92" stroke="currentColor" opacity=".32" />
            <g fill="currentColor">
              <path d="M25 15h13m90 0h13m90 0h13m90 0h13m90 0h13" stroke="currentColor" strokeWidth="5" strokeLinecap="round" />
              <rect x="59" y="54" width="141" height="14" rx="7" />
              <rect x="205" y="91" width="110" height="14" rx="7" />
              <rect x="370" y="60" width="99" height="14" rx="7" />
            </g>
          </svg>
        </div>
      </div>
      <GlassOutline path={dock} id={id + '-dock'} className="ov-folio-dock" />
      <div className="ov-folio-actions">{actions}</div>
    </section>
  )
}
