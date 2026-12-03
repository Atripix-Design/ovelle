import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { FormEvent, KeyboardEvent } from 'react'
import { Button, DemoPointer, Field, FileUpload, TideRibbons, useOvelleSettings, WorkspaceFolio } from '@ovelle/ui'
import { useDemoPlayback } from './demo-playback'
import demoCover from './assets/demo-pantry-cover.jpg'
import { addressLimit, useAddressSuggestions } from './onboarding-address'
import './organization-setup.css'
import './account-setup.css'

type SetupAccess = { kind: 'ready' }
  | { kind: 'signed-out'; busy: boolean; error: string; continueToAccount: () => void }
  | { kind: 'checking' }
  | { kind: 'unavailable'; error: string; retry: () => void }

type Props =
  | { mode: 'setup'; focusEnabled: boolean; access: SetupAccess; request: (input: unknown) => Promise<unknown>; guestAvailable: boolean; startGuest: () => Promise<void>; onCreated: (organization: { id: string; name: string; initialScope?: { programId: string; locationId: string } }, guest: boolean) => void; onBusyChange: (busy: boolean) => void }
  | { mode: 'preview'; onFinish: () => void }
  | { mode: 'demo'; playing: boolean; busy: boolean; error: string; onAuthenticate: (details: unknown) => void; onPlaybackFailure: () => void }
type Details = { name: string; contactEmail: string; timeZone: string; firstProgram: string; officeAddress: string; eventAddress: string }
type Detail = Exclude<keyof Details, 'timeZone'>
const steps = [
  { label: 'Organization', title: 'Create your organization', intro: 'Give your volunteer team a place to plan shifts, coordinate people, and track hours.' },
  { label: 'Event', title: 'Create an event', intro: 'Start with the basics. You can add dates and other details later.' },
  { label: 'Account', title: <>Make it <span>your space.</span></>, intro: 'Create your account by finishing setup...' },
]
const fields = {
  name: { label: 'Organization name', example: 'e.g. Harbor Community Center…', autoComplete: 'organization', hint: '' },
  contactEmail: { label: 'Organization contact email', example: 'e.g. team@example.org…', autoComplete: 'email', hint: 'This can be different from your sign-in email.' },
  firstProgram: { label: 'Program title', example: 'e.g. Community Pantry…', autoComplete: 'off', hint: '' },
  eventAddress: { label: 'Event address', example: 'Start with a street number and name…', autoComplete: 'street-address', hint: 'Choose an address from the list or enter it manually.' },
  officeAddress: { label: 'Home office address', example: 'Start with a street number and name…', autoComplete: 'street-address', hint: 'Choose an address from the list or enter it manually.' },
} satisfies Record<Detail, { label: string; example: string; autoComplete: string; hint: string }>
const sampleDetails = {
  name: 'Harbor Community Pantry', contactEmail: 'team@harborpantry.example',
  officeAddress: '420 Harbor Ave, Tampa, FL', firstProgram: 'Community Pantry Distribution',
  eventAddress: '128 Market St, Tampa, FL', description: 'Pack and distribute groceries for neighborhood families.',
}
const demoCoverName = 'Pantry volunteers.jpg'

function demoCoverFile() {
  // The packaged renderer embeds this JPEG so a demo never has to fetch a file URL.
  const bytes = Uint8Array.from(atob(demoCover.slice('data:image/jpeg;base64,'.length)), char => char.charCodeAt(0))
  return new File([bytes], demoCoverName, { type: 'image/jpeg' })
}

const groups: readonly (readonly Detail[])[] = [['name', 'contactEmail', 'officeAddress'], ['firstProgram', 'eventAddress']]

function fieldError(key: Detail, raw: string) {
  const value = raw.trim()
  if (!value) return `Enter the ${fields[key].label.toLowerCase()}.`
  if ([...value].some(character => character.charCodeAt(0) < 32 || (character.charCodeAt(0) >= 127 && character.charCodeAt(0) <= 159))) return 'Remove any line breaks or special control characters.'
  if (key === 'contactEmail' && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value)) return 'Enter an email address like team@example.org.'
  return undefined
}

/** Compose shared controls without moving the service’s passkey or write authority into the renderer. */
export default function OrganizationSetup(props: Props) {
  const setup = useRef<HTMLElement>(null)
  const inputPrefix = props.mode === 'demo' ? 'demo-setup' : 'setup'
  const [destination, setDestination] = useState<1 | 2 | null>(null)
  const { reduceMotion } = useOvelleSettings()
  const [details, setDetails] = useState<Details>(() => ({
    name: '', contactEmail: '', timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC', firstProgram: '', officeAddress: '', eventAddress: '',
  }))
  const access = props.mode === 'setup' ? props.access : { kind: 'ready' } as const
  const focusEnabled = props.mode !== 'setup' || props.focusEnabled
  const [description, setDescription] = useState('')
  const [descriptionError, setDescriptionError] = useState('')
  const [banner, setBanner] = useState<string | null>(null)
  const [bannerName, setBannerName] = useState('')
  const [bannerError, setBannerError] = useState('')
  const [bannerLoading, setBannerLoading] = useState(false)
  const bannerVersion = useRef(0)
  const [skipped, setSkipped] = useState(false)
  const [addressOpen, setAddressOpen] = useState(false)
  const [addressIndex, setAddressIndex] = useState(-1)
  const [chosenAddress, setChosenAddress] = useState('')
  const [{ step, direction }, setPhase] = useState<{ step: number; direction?: 'forward' | 'back' }>({ step: 0 })
  const [errors, setErrors] = useState<Partial<Record<Detail, string>>>({})
  const [creating, setBusy] = useState(false)
  const busy = props.mode === 'demo' ? props.busy : creating
  const demoPlaying = props.mode === 'demo' && props.playing
  const [failed, setFailed] = useState(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const alert = useRef<HTMLDivElement>(null)
  const inFlight = useRef(false)
  // When the response is lost, the request may already have succeeded. Never regenerate the key on retry.
  const pending = useRef<{ values: Details; event: { firstEventAddress: string; firstEventDescription: string; firstEventBanner: string | null } | null; guest: boolean; key: string } | null>(null)
  const addressKey = step === 0 ? 'officeAddress' : 'eventAddress'
  const { options, unavailable } = useAddressSuggestions(details[addressKey].trim(),
    props.mode !== 'demo' && step < 2 && addressOpen && details[addressKey] !== chosenAddress)
  const expanded = addressOpen && options.length > 0
  useEffect(() => {
    if (expanded && addressIndex >= 0) document.getElementById(`setup-address-${addressIndex}`)?.scrollIntoView({ block: 'nearest' })
  }, [addressIndex, expanded])
  function update(key: Detail, value: string) {
    setDetails(prior => ({ ...prior, [key]: value }))
    setErrors(prior => prior[key] ? { ...prior, [key]: undefined } : prior)
  }
  const pointer = useDemoPlayback({
    root: setup, enabled: demoPlaying, step, reduceMotion,
    play: async ({ pointAt, dropFile }) => {
      if (step < 2) {
        for (const key of groups[step]) {
          await pointAt(`#${inputPrefix}-${key}`, { value: sampleDetails[key], update: value => update(key, value) })
        }
        if (step === 1) {
          await pointAt(`#${inputPrefix}-description`, { value: sampleDetails.description, update: setDescription })
          await dropFile('[data-demo-cover] label', { file: demoCoverFile(), preview: demoCover, ready: '[data-demo-cover-ready]' })
        }
      }
      await pointAt('[data-setup-forward]')
    },
    onFailure: () => { if (props.mode === 'demo') props.onPlaybackFailure() },
  })
  function chooseAddress(value: string) {
    update(addressKey, value)
    setChosenAddress(value)
    setAddressOpen(false)
    setAddressIndex(-1)
  }
  function addressKeys(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Escape') { setAddressOpen(false); setAddressIndex(-1); return }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!expanded) { setAddressOpen(true); return }
      event.preventDefault()
      const direction = event.key === 'ArrowDown' ? 1 : -1
      setAddressIndex(index => index < 0 ? (direction > 0 ? 0 : options.length - 1) : (index + direction + options.length) % options.length)
    } else if (event.key === 'Enter' && expanded && options[addressIndex]) {
      event.preventDefault()
      chooseAddress(options[addressIndex].value)
    }
  }
  function chooseBanner(file: File) {
    const version = ++bannerVersion.current
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 20 * 1024 * 1024) {
      setBannerLoading(false); setBannerError('Choose a JPEG, PNG, or WebP image under 20 MB.'); return
    }
    setBannerError(''); setBannerLoading(true)
    const reader = new FileReader()
    reader.onload = () => {
      if (version !== bannerVersion.current || typeof reader.result !== 'string') return
      const image = new Image(), data = reader.result
      image.onload = () => {
        if (version !== bannerVersion.current) return
        try {
          let output = data
          // Encoded length includes the MIME prefix, which differs by format.
          if (file.size > 1024 * 1024 || data.length > 1_398_126) {
            const canvas = document.createElement('canvas')
            const scale = Math.min(1, 2400 / Math.max(image.naturalWidth, image.naturalHeight))
            const context = canvas.getContext('2d')
            if (!context) throw new Error('Image processing unavailable')
            for (const factor of [1, .65]) {
              canvas.width = Math.max(1, Math.round(image.naturalWidth * scale * factor)); canvas.height = Math.max(1, Math.round(image.naturalHeight * scale * factor))
              context.drawImage(image, 0, 0, canvas.width, canvas.height)
              for (const quality of [.88, .75, .6, .45, .3]) {
                output = canvas.toDataURL('image/webp', quality)
                if (output.startsWith('data:image/webp;base64,') && output.length <= 1_398_126) break
              }
              if (output.startsWith('data:image/webp;base64,') && output.length <= 1_398_126) break
            }
            if (!output.startsWith('data:image/webp;base64,') || output.length > 1_398_126) throw new Error('Image too large after optimization')
          }
          setBanner(output); setBannerName(file.name); setBannerLoading(false)
        } catch { setBannerLoading(false); setBannerError('This image could not be prepared. Choose a smaller image.') }
      }
      image.onerror = () => { if (version === bannerVersion.current) { setBannerLoading(false); setBannerError('This image could not be opened. Choose another file.') } }
      image.src = data
    }
    reader.onerror = () => { if (version === bannerVersion.current) { setBannerLoading(false); setBannerError('Could not read the image. Try another file.') } }
    reader.readAsDataURL(file)
  }


  function changeStep(next: number) {
    if (destination !== null) return
    if (step === 1 && next === 2) setDestination(2)
    else if (step === 2 && next === 1) setDestination(1)
    else setPhase({ step: next, direction: next > step ? 'forward' : 'back' })
  }
  useLayoutEffect(() => {
    if (destination === null) return
    // Keep outgoing glass mounted until its fade finishes. The wave keeps travelling
    // on its own layer across the form swap, including when Back interrupts an entrance.
    const fades = setup.current?.getAnimations({ subtree: true }).filter(animation =>
      animation instanceof CSSTransition && animation.transitionProperty === 'opacity') ?? []
    let active = true
    void Promise.allSettled(fades.map(fade => fade.finished)).then(() => {
      if (!active) return
      setPhase({ step: destination, direction: destination === 2 ? 'forward' : 'back' })
      setDestination(null)
    })
    return () => { active = false }
  }, [destination])
  useLayoutEffect(() => {
    if (!focusEnabled) return
    heading.current?.focus({ preventScroll: step === 2 })
    // The event actions can be far down a narrow window. Open review at its phase indicator.
    if (step === 2) window.scrollTo({ top: 0, behavior: 'instant' })
  }, [step, focusEnabled])
  useEffect(() => { if (failed) alert.current?.focus() }, [failed])

  async function create(guest = false) {
    if (props.mode !== 'setup' || (!guest && props.access.kind !== 'ready') || inFlight.current) return
    if (pending.current && pending.current.guest !== guest) return
    inFlight.current = true
    const command = pending.current ?? {
      key: crypto.randomUUID(),
      guest,
      values: { name: details.name.trim(), contactEmail: details.contactEmail.trim(),
        timeZone: details.timeZone.trim(), firstProgram: skipped ? '' : details.firstProgram.trim(), officeAddress: details.officeAddress.trim(), eventAddress: details.eventAddress.trim() },
      event: skipped ? null : { firstEventAddress: details.eventAddress.trim(), firstEventDescription: description.trim(), firstEventBanner: banner },
    }
    pending.current = command
    setBusy(true)
    props.onBusyChange(true)
    setFailed(false)
    try {
      if (guest) {
        await props.startGuest()
        const existing = await props.request({ operation: 'organizations' }) as { organizations: { id: string; name: string }[] }
        if (existing.organizations.length > 0) { pending.current = null; props.onCreated(existing.organizations[0], true); return }
      }
      const receipt = await props.request({ operation: 'createOrganization', name: command.values.name, contactEmail: command.values.contactEmail, timeZone: command.values.timeZone, firstProgram: command.event ? command.values.firstProgram : null, officeAddress: command.values.officeAddress, ...command.event, idempotencyKey: command.key }) as { id?: unknown; name?: unknown; initialScope?: { programId: string; locationId: string } }
      if (!receipt || typeof receipt.id !== 'string' || !receipt.id || typeof receipt.name !== 'string' || !receipt.name.trim()) {
        throw new Error('Organization creation receipt is incomplete')
      }
      props.onCreated({ id: receipt.id, name: receipt.name, initialScope: receipt.initialScope }, guest)
    } catch {
      setFailed(true)
    } finally {
      inFlight.current = false
      setBusy(false)
      props.onBusyChange(false)
    }
  }

  function advance(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (destination !== null || busy) return
    if (step === 2) {
      // The preview has no organization bridge or write callback.
      if (props.mode === 'demo') {
        props.onAuthenticate({ name: details.name.trim(), contactEmail: details.contactEmail.trim(),
          timeZone: details.timeZone, officeAddress: details.officeAddress.trim(), firstProgram: details.firstProgram.trim(),
          firstEventAddress: details.eventAddress.trim(), firstEventDescription: description.trim(), firstEventBanner: banner })
      } else if (props.mode === 'preview') props.onFinish()
      else if (props.access.kind === 'signed-out' && !props.access.busy) props.access.continueToAccount()
      else if (props.access.kind === 'unavailable') props.access.retry()
      else if (props.access.kind === 'ready') void create()
      return
    }
    const nextErrors: Partial<Record<Detail, string>> = {}
    for (const key of groups[step]) nextErrors[key] = fieldError(key, details[key])
    setErrors(nextErrors)
    const invalid = groups[step].find(key => nextErrors[key])
    if (invalid) {
      // Allow React to commit the description before moving focus.
      requestAnimationFrame(() => setup.current?.querySelector<HTMLElement>(`#${inputPrefix}-${invalid}`)?.focus())
      return
    }
    if (step === 1 && [...description].some(character => {
      const code = character.charCodeAt(0)
      return (code < 32 && ![9, 10, 13].includes(code)) || (code >= 127 && code <= 159)
    })) {
      setDescriptionError('Remove unsupported control characters from the description.')
      requestAnimationFrame(() => setup.current?.querySelector<HTMLElement>(`#${inputPrefix}-description`)?.focus())
      return
    }
    if (step === 1) {
      setDescriptionError('')
      setSkipped(false)
      changeStep(2)
    } else {
      changeStep(1)
    }
  }

  const current = steps[step]
  const connecting = access.kind === 'checking' || (access.kind === 'signed-out' && access.busy)
  const reviewLabel = props.mode !== 'setup' ? 'Create account'
    : access.kind === 'signed-out' ? 'Create account'
    : access.kind === 'unavailable' ? 'Retry workspace check'
    : 'Create organization'
  // An update must not discard event details retained after navigating back.
  const pristine = step === 0 && !busy && !connecting && !failed && !pending.current &&
    !Object.values(errors).some(Boolean) && groups.flat().every(key => details[key] === '') &&
    !description && !descriptionError && !banner && !bannerName && !bannerError && !bannerLoading && !skipped &&
    access.kind !== 'unavailable' && (access.kind !== 'signed-out' || !access.error)
  const reviewing = step === 2
  const approved = props.mode === 'setup' && access.kind === 'ready'
  const opensBrowser = props.mode === 'setup' && access.kind === 'signed-out'
  const back = step > 0 && !pending.current && !connecting && (
    <Button variant="quiet" className="organization-setup__back" onClick={() => { setErrors({}); changeStep(step - 1) }}>
      <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M21 12H3m7-7-7 7 7 7"/></svg>Back
    </Button>
  )
  const submit = <Button type="submit" data-setup-forward disabled={(step === 1 && (bannerLoading || !!bannerError)) || !!pending.current?.guest}
    className="organization-setup__next" surfaceClassName="organization-setup__next-surface" material="solid"
    state={busy || (reviewing && connecting) ? 'loading' : 'default'}
    loadingLabel={busy ? props.mode === 'demo' ? 'Preparing the sample workspace…' : 'Creating organization…' : access.kind === 'checking' ? 'Checking your workspace…' : 'Waiting for account sign-in…'}>
    {failed ? 'Retry setup' : ['Continue', 'Review details', reviewLabel][step]}
    {(!reviewing || opensBrowser || props.mode !== 'setup') && <svg aria-hidden="true" width="18" height="18" viewBox="0 0 20 20" fill="none">
      <path d={reviewing ? 'M4 16 16 4M5 4h11v11' : 'M4.25 10h10.5m-4.7-4.55L14.75 10l-4.7 4.55'} stroke="white" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/>
    </svg>}
  </Button>
  return <main ref={setup} className="organization-setup" data-ovelle-theme="light" data-account-review={reviewing || undefined}
    data-wave-expanded={(destination ?? step) === 2 || undefined}
    data-wave-moving={reviewing || destination !== null || (step === 1 && direction === 'back') || undefined}
    data-leaving-step={destination !== null || undefined}
    data-reduce-motion={reduceMotion || undefined}
    data-dev-update-pristine={pristine ? 'true' : 'false'} data-event-preview={step === 1 || undefined}>
    <div className="organization-setup__content">
      <div className="organization-setup__tracker">
        <div className="organization-setup__progress" aria-hidden="true">
          {steps.map((item, index) => <span key={item.label} data-current={index === step || undefined} />)}
        </div>
        <p className="organization-setup__step">Step {step + 1} of {steps.length} / {current.label}</p>
      </div>
      <div className="organization-setup__stack" key={step} data-direction={direction}>
        <form noValidate onSubmit={advance} inert={destination !== null}>
          <div className="organization-setup__copy">
            <h1 className="organization-setup__title" tabIndex={-1} ref={heading}>{approved && reviewing ? 'Finish setting up' : current.title}</h1>
            <p className="organization-setup__intro">{approved && reviewing ? 'Create your organization to finish setting up your workspace.' : current.intro}</p>
            {reviewing && <>
              <div className="account-handoff">
                <svg viewBox="0 0 52 40" aria-hidden="true"><rect x="1" y="1" width="50" height="38" rx="3"/><path d="M1 11h50"/><g fill="currentColor"><circle cx="7" cy="6" r="1"/><circle cx="13" cy="6" r="1"/><circle cx="19" cy="6" r="1"/></g></svg>
                <p>{props.mode === 'preview' ? 'Preview only. No organization will be created or changed.'
                  : approved ? 'Your account is verified. Create your workspace when you’re ready.'
                  : props.mode === 'demo' ? 'Use the sample username to open the sample workspace.'
                  : opensBrowser ? <>Sign in or create your account in the Ovelle Account window.<br/>Your setup stays here.</>
                  : 'Your setup stays in this window.'}</p>
              </div>
              {back}
            </>}
          </div>
          {!reviewing && <div className="organization-setup__fields">
            {groups[step].map(key => {
              const address = key === 'officeAddress' || key === 'eventAddress'
              const control = <Field id={`${inputPrefix}-${key}`} name={key}
                label={fields[key].label} placeholder={fields[key].example} autoComplete={fields[key].autoComplete}
                type={key === 'contactEmail' ? 'email' : 'text'} spellCheck={key !== 'contactEmail' && !address}
                autoCapitalize={key === 'contactEmail' ? 'none' : undefined} required
                maxLength={key === 'contactEmail' ? 254 : address ? addressLimit : 120}
                value={details[key]} hint={address && unavailable ? 'Enter the full address manually.' : fields[key].hint} error={errors[key]}
                supportingText={fields[key].hint ? 'visible' : 'hidden'}
                material="solid" className="organization-setup__field"
                {...(address ? {
                  role: 'combobox', 'aria-autocomplete': 'list', 'aria-expanded': expanded,
                  'aria-controls': expanded ? 'setup-address-options' : undefined,
                  'aria-activedescendant': expanded && options[addressIndex] ? `setup-address-${addressIndex}` : undefined,
                  onFocus: () => setAddressOpen(true),
                  onBlur: () => { setAddressOpen(false); setAddressIndex(-1) },
                  onKeyDown: addressKeys,
                } as const : {})}
                onChange={event => {
                  update(key, event.target.value)
                  if (address) { setAddressOpen(true); setAddressIndex(-1) }
                }} />
              return <div key={key} className={address ? "organization-setup__address" : undefined}>{control}
                {address && expanded && <div className="organization-setup__address-menu">
                  <ul id="setup-address-options" role="listbox" aria-label="Address suggestions">
                  {options.map((option, index) => <li key={option.value} id={`setup-address-${index}`} role="option" aria-label={option.value}
                    aria-selected={index === addressIndex} onPointerDown={event => event.preventDefault()}
                    onClick={() => chooseAddress(option.value)}>
                    <span className="organization-setup__address-street">{option.street}</span>
                    {option.locality && <span className="organization-setup__address-locality">{option.locality}</span>}
                  </li>)}
                  </ul>
                  <small className="organization-setup__address-source">© OpenStreetMap contributors</small>
                </div>}
                {address && <span className="ov-sr-only" role="status">
                  {unavailable ? 'Address suggestions are unavailable.' : expanded ? `${options.length} address suggestions available.` : ''}
                </span>}
              </div>
            })}
            {step === 1 && <>
              <label className="organization-setup__extra"><span className="organization-setup__extra-label">Description <small>(optional)</small></span><textarea id={`${inputPrefix}-description`} value={description} maxLength={2000} rows={2} aria-invalid={!!descriptionError || undefined} aria-describedby={descriptionError ? `${inputPrefix}-description-error` : undefined} onChange={event => { setDescription(event.target.value); setDescriptionError('') }} />{descriptionError && <span id={`${inputPrefix}-description-error`} role="alert">{descriptionError}</span>}</label>
              <div className="organization-setup__extra" data-demo-cover={demoPlaying || undefined}
                data-demo-cover-ready={demoPlaying && !!banner && bannerName === demoCoverName || undefined}><span className="organization-setup__extra-label">Event cover <small>(optional)</small></span>
                <FileUpload label="Banner image" hint="JPEG, PNG or WebP · up to 20 MB" accept="image/jpeg,image/png,image/webp" fileName={bannerName} error={bannerError} onFile={chooseBanner} onInvalidDrop={() => { bannerVersion.current++; setBannerLoading(false); setBannerError('Drop one image at a time.') }} />
              </div>
              {banner && <Button variant="quiet" className="organization-setup__upload-remove" onClick={() => { bannerVersion.current++; setBanner(null); setBannerName(''); setBannerLoading(false); setBannerError('') }}>Remove banner</Button>}
              {!banner && bannerError && <Button variant="quiet" className="organization-setup__upload-remove" onClick={() => setBannerError('')}>Clear upload error</Button>}
              {bannerLoading && <p role="status">Loading image…</p>}
            </>}
          </div>}
          {(access.kind === 'signed-out' || access.kind === 'unavailable') && access.error && (
            <p className="organization-setup__alert" role="alert">{access.error}</p>
          )}
          {props.mode === 'demo' && props.error && <p className="organization-setup__alert" role="alert">{props.error}</p>}
          {failed && <div className="organization-setup__alert" tabIndex={-1} ref={alert} role="alert">
            <strong>Creation could not be confirmed.</strong>
            <p>Retry the same request to avoid creating a duplicate. If your session isn’t passkey verified, sign out and approve this device again.</p>
          </div>}
          {reviewing ? <WorkspaceFolio material="liquid-glass" organizationName={details.name.trim()} eventTitle={skipped ? undefined : details.firstProgram.trim()}
            actions={<>
              {(props.mode === 'preview' || access.kind !== 'ready' || pending.current?.guest) && !connecting &&
                <Button variant="secondary" disabled={busy || (!!pending.current && !pending.current.guest)}
                  onClick={() => { if (props.mode === 'preview') props.onFinish(); else void create(true) }}>
                  {pending.current?.guest ? 'Retry guest setup' : 'Continue as a guest'}
                </Button>}
              <div className="account-primary">{submit}{opensBrowser && !connecting && <small>Opens in the Ovelle Account window</small>}</div>
            </>} /> : <div className="organization-setup__actions">
            {back}
            <div className="organization-setup__forward-actions">
              {step === 1 && props.mode !== 'demo' && <Button variant="quiet" material="solid" className="organization-setup__skip" onClick={() => { setSkipped(true); setErrors({}); changeStep(2) }}>Skip</Button>}
              {submit}
            </div>
          </div>}
          <span className="ov-sr-only" role="status">{busy ? props.mode === 'demo' ? 'Preparing the sample workspace…' : 'Creating organization…' : ''}</span>
          {step === 2 && props.mode === 'setup' && props.guestAvailable && access.kind !== 'ready' && <p className="organization-setup__note">Continuing as a guest opens the existing guest workspace on this device. The details entered here will not be saved.</p>}
        </form>
      </div>
    </div>
    <div className="organization-setup__art" aria-hidden="true" data-reduce-motion={reduceMotion || undefined}>
      {step === 1 && <div className="organization-setup__event-wash" />}
      <div className="organization-setup__wave">
        <div className="organization-setup__wave-field">
          <TideRibbons className="organization-setup__tide" />
        </div>
      </div>
      {step === 1 && <div className="organization-setup__event-preview" aria-hidden="true">
        <div className="organization-setup__preview-image">{banner && <img src={banner} alt="" />}</div>
        <div className="organization-setup__preview-body"><small>EVENT PREVIEW</small><h2>{details.firstProgram || 'Your event title'}</h2><p>{details.eventAddress || 'Event address'}</p><p>{description || 'Your event description will appear here.'}</p></div>
      </div>}
    </div>
    {pointer && <DemoPointer {...pointer} reduceMotion={reduceMotion} />}
  </main>
}
