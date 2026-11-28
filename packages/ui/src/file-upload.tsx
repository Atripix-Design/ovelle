import { useId, useRef, useState } from 'react'
import type { CSSProperties, DragEvent, ReactNode } from 'react'
import { useMaterial } from './material.js'
import type { MaterialProps } from './material.js'

export type FileUploadProps = MaterialProps & {
  label: string
  hint: ReactNode
  accept?: string
  fileName?: string | null
  error?: string
  disabled?: boolean
  onFile: (file: File) => void
  onInvalidDrop?: () => void
  className?: string
  style?: CSSProperties
}

/** A single-file input retains its native keyboard picker; the drop surface is
 * an additional way to choose a file, not a replacement for the input. */
export function FileUpload({ label, hint, accept, fileName, error, disabled, onFile, onInvalidDrop, material, glassFrost, reduceTransparency, className, style }: FileUploadProps) {
  const id = useId(), depth = useRef(0)
  const [dragging, setDragging] = useState(false)
  const visual = useMaterial({ material, glassFrost, reduceTransparency, className, style }, 'file-upload')
  function drop(event: DragEvent<HTMLLabelElement>) {
    event.preventDefault(); depth.current = 0; setDragging(false)
    if (disabled) return
    if (event.dataTransfer.files.length !== 1) { onInvalidDrop?.(); return }
    onFile(event.dataTransfer.files[0])
  }
  return <div {...visual} data-dragging={dragging || undefined} data-disabled={disabled || undefined} data-error={!!error || undefined}>
    <label className="ov-file-upload__drop" htmlFor={id} onDragEnter={event => { event.preventDefault(); if (!disabled) { depth.current++; setDragging(true) } }}
      onDragOver={event => { event.preventDefault(); event.dataTransfer.dropEffect = disabled ? 'none' : 'copy' }}
      onDragLeave={event => { event.preventDefault(); depth.current = Math.max(0, depth.current - 1); if (depth.current === 0) setDragging(false) }} onDrop={drop}>
      <input id={id} className="ov-file-upload__input" type="file" accept={accept} disabled={disabled} aria-label={label} aria-describedby={`${id}-hint${error ? ` ${id}-error` : ''}`}
        aria-invalid={!!error || undefined} onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) onFile(file) }} />
      <svg className="ov-file-upload__icon" aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M12 15V4m0 0L8 8m4-4 4 4M5 15v3a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-3" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
      <span className="ov-file-upload__text"><strong>{fileName || 'Drag and drop a file'}</strong><span className="ov-file-upload__browse">{fileName ? 'Drop or choose a different file' : 'or choose a file'}</span><small id={`${id}-hint`}>{hint}</small></span>
    </label>
    {error && <p className="ov-file-upload__error" id={`${id}-error`} role="alert">{error}</p>}
  </div>
}
