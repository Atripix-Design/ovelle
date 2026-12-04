import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Button, Field, LoadingBoundary, SegmentedControl } from '@ovelle/ui'
import { browserAccountCsrf } from './browser-account-client'
import {
  cancelRecurring, createCheckout, DonorRequestError, getDonorHistory, getFund, manageRecurring,
  type Commitment, type DonationHistory, type Frequency,
} from './donor-client'
import './desktop-approval.css'

type SavedCheckout = { amount: string; frequency: Frequency; key: string }
const storedKey = (slug: string) => `ovelle-giving-checkout:${slug}`
const todayFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
const date = (seconds: number) => todayFormat.format(new Date(seconds * 1000))
const money = (amount: number, currency = 'usd') =>
  new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(amount / 100)
const options = [{ value: 'once', label: 'One time' }, { value: 'monthly', label: 'Monthly' }]
const emptyHistory: DonationHistory = { payments: [], commitments: [], checkout: [] }

function readCheckout(slug: string): SavedCheckout | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(storedKey(slug)) ?? 'null') as SavedCheckout | null
    if (value && typeof value.amount === 'string' && /^(?:\d{1,4})(?:\.\d{1,2})?$/.test(value.amount) &&
        options.some(option => option.value === value.frequency) && /^[a-f0-9-]{36}$/.test(value.key)) return value
  } catch { /* Checkout can continue without persistent browser storage. */ }
  return null
}

function providerNavigation(value: string, host: string) {
  const url = new URL(value)
  if (url.origin !== `https://${host}` || url.username || url.password) throw new Error('Unrecognized payment link')
  window.location.assign(url.href)
}

function GivingSignIn({ refresh }: { refresh: () => void }) {
  return <section aria-label="Access your giving account">
    <p><a href="/account/sign-in?return=account" target="_blank" rel="noopener noreferrer">Sign in</a> or{' '}
      <a href="/account/sign-in?intent=sign-up&return=account" target="_blank" rel="noopener noreferrer">create an account</a>, then return here.</p>
    <Button variant="secondary" onClick={refresh}>Check sign-in</Button>
  </section>
}

export default function DonorGivingPage({ slug }: { slug?: string }) {
  const returned = useRef(Boolean(slug && new URLSearchParams(window.location.search).get('payment') === 'returned'))
  const saved = useRef(slug && !returned.current ? readCheckout(slug) : null)
  const [amount, setAmount] = useState(saved.current?.amount ?? '')
  const [frequency, setFrequency] = useState<Frequency>(saved.current?.frequency ?? 'once')
  const [csrf, setCsrf] = useState<string | null>(null)
  const [history, setHistory] = useState<DonationHistory>(emptyHistory)
  const [fund, setFund] = useState<Awaited<ReturnType<typeof getFund>> | null>(null)
  const [fundUnavailable, setFundUnavailable] = useState(false)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [status, setStatus] = useState(returned.current ? 'Check your giving history for the confirmed payment.' : '')
  const [invalidAmount, setInvalidAmount] = useState(false)
  const [cancel, setCancel] = useState<Commitment | null>(null)
  const confirmation = useRef<HTMLHeadingElement>(null)

  const refresh = useCallback(async () => {
    setLoading(true); setError('')
    try {
      await Promise.all([
        slug ? getFund(slug).then(value => { setFund(value); setFundUnavailable(false) })
          .catch(() => { setFund(null); setFundUnavailable(true) }) : Promise.resolve(),
        browserAccountCsrf().then(async token => {
          setCsrf(token)
          setHistory(token ? await getDonorHistory() : emptyHistory)
        }),
      ])
    } catch { setCsrf(null); setHistory(emptyHistory); setError('Giving activity could not load. Try refreshing.') }
    finally { setLoading(false) }
  }, [slug])
  useEffect(() => {
    if (returned.current && slug) {
      try { sessionStorage.removeItem(storedKey(slug)) } catch { /* Storage is optional. */ }
    }
    void refresh()
  }, [refresh, slug])
  useEffect(() => { if (cancel) confirmation.current?.focus() }, [cancel])

  async function begin(event: FormEvent) {
    event.preventDefault()
    if (!slug || !csrf || busy) return
    const normalized = amount.trim()
    const cents = Math.round(Number(normalized) * 100)
    if (!/^\d{1,4}(?:\.\d{1,2})?$/.test(normalized) || cents < 100 || cents > 500000) {
      setInvalidAmount(true); return
    }
    const previous = saved.current
    const unresolved = previous && history.checkout.some(entry => entry.fundSlug === slug && entry.status === 'open')
    if (unresolved && (previous.amount !== normalized || previous.frequency !== frequency)) {
      setError('A checkout is open for the original amount and frequency. Resume it to finish, or wait for it to expire.')
      return
    }
    const draft = previous && previous.amount === normalized && previous.frequency === frequency
      ? previous : { amount: normalized, frequency, key: crypto.randomUUID() }
    saved.current = draft
    try { sessionStorage.setItem(storedKey(slug), JSON.stringify(draft)) } catch { /* Storage is optional. */ }
    setBusy(true); setError('')
    try {
      providerNavigation((await createCheckout(slug, csrf, cents, frequency, draft.key)).url, 'checkout.stripe.com')
    } catch (problem) {
      if (problem instanceof DonorRequestError && problem.status === 409) {
        const current = await getDonorHistory().catch(() => null)
        if (current) {
          setHistory(current)
          if (!current.checkout.some(entry => entry.fundSlug === slug && ['open', 'pending'].includes(entry.status))) {
            saved.current = null
            try { sessionStorage.removeItem(storedKey(slug)) } catch { /* Storage is optional. */ }
          }
        }
        setError('This checkout could not resume. Review your giving history before trying again.')
      } else setError('Checkout could not open. Try again to resume the same attempt.')
      setBusy(false)
    }
  }

  async function update(gift: Commitment, action: 'manage' | 'cancel') {
    if (!csrf || busy) return
    setBusy(true); setError(''); setStatus('')
    try {
      if (action === 'manage') {
        providerNavigation((await manageRecurring(gift.id, csrf)).url, 'billing.stripe.com')
        return
      }
      const result = await cancelRecurring(gift.id, csrf)
      setStatus(`Monthly gift canceled on ${date(result.canceledAt)}.`)
      setCancel(null)
      setHistory(await getDonorHistory())
    } catch { setError('The change could not be confirmed. Refresh your giving history before trying again.') }
    finally { setBusy(false) }
  }

  return <main className="desktop-approval signin-page">
    <div className="desktop-approval-brand">ovelle</div>
    <section className="desktop-approval-card" aria-labelledby="giving-title">
      <h1 id="giving-title">{slug ? (fund?.organization ?? 'Donate') : 'My giving'}</h1>
      {slug && <p><a href="/giving">My giving</a></p>}
      {error && <p role="alert">{error}</p>}
      {status && <p role="status">{status}</p>}
      <LoadingBoundary loading={loading} label="Loading giving">
        {fundUnavailable && <p>This donation page is currently unavailable.</p>}
        {!loading && !csrf && <GivingSignIn refresh={() => void refresh()}/>}
        {fund && <>
          <p>{fund.fund}</p>
          {fund.contactEmail && <p><a href={`mailto:${fund.contactEmail}`}>Contact {fund.organization}</a></p>}
          {csrf && !returned.current && <form className="signin-email" onSubmit={event => void begin(event)}>
            <SegmentedControl label="Donation frequency" options={options} value={frequency}
              disabled={busy} onValueChange={value => { if (value === 'once' || value === 'monthly') setFrequency(value) }}/>
            <Field wrapperClassName="signin-email-field" label="Amount in US dollars" inputMode="decimal" maxLength={7}
              value={amount} disabled={busy} aria-invalid={invalidAmount || undefined}
              error={invalidAmount ? 'Enter an amount from $1 to $5,000, with up to two decimal places.' : undefined}
              onChange={event => { setAmount(event.target.value); setInvalidAmount(false) }}/>
            <p>{frequency === 'monthly'
              ? 'Stripe collects the first payment at checkout and renews monthly. You can cancel future charges from My giving.'
              : 'Stripe collects one payment at checkout.'}</p>
            {saved.current && (saved.current.amount !== amount || saved.current.frequency !== frequency) &&
              history.checkout.some(entry => entry.fundSlug === slug && entry.status === 'open') &&
              <Button type="button" variant="secondary" disabled={busy} onClick={() => {
                if (saved.current) { setAmount(saved.current.amount); setFrequency(saved.current.frequency) }
              }}>Restore checkout amount and frequency</Button>}
            <Button type="submit" disabled={busy}>Continue to Stripe</Button>
          </form>}
        </>}
        {csrf && <section aria-label="Giving activity">
          <Button variant="secondary" disabled={loading || busy} onClick={() => void refresh()}>Refresh activity</Button>
          <h2>Payments</h2>
          {!history.payments.length && <p>No confirmed payments yet.</p>}
          {history.payments.map(gift => <section key={gift.id} className="desktop-approval-account">
            <h3>{gift.organization} · {gift.fund}</h3>
            <p>{date(gift.paidAt)} · {money(gift.amount, gift.currency)}
              {gift.refunded ? ` · ${gift.refunded === gift.amount ? 'Refunded' : 'Partially refunded'} (${money(gift.refunded, gift.currency)})` : ''}
              {gift.disputed ? ' · Disputed' : ''}</p>
            {gift.confirmationUrl && <a href={gift.confirmationUrl} rel="noreferrer">Payment confirmation</a>}
          </section>)}
          {history.checkout.length > 0 && <section aria-label="Checkout activity"><h2>Checkout activity</h2>
            {history.checkout.map(gift => <p key={gift.id}>{gift.fund} · {money(gift.amount)} · {
              gift.status === 'pending' ? 'Awaiting payment confirmation' : gift.status === 'failed' ? 'Payment failed'
                : gift.status === 'expired' ? 'Checkout expired' : 'Checkout started'}</p>)}
          </section>}
          <h2>Monthly gifts</h2>
          {!history.commitments.length && <p>No monthly gifts yet.</p>}
          {history.commitments.map(gift => <section key={gift.id} className="desktop-approval-account">
            <h3>{gift.organization} · {gift.fund}</h3>
            <p>{money(gift.amount)} monthly · {gift.status.replaceAll('_', ' ')}</p>
            {gift.canceledAt ? <p>Canceled {date(gift.canceledAt)}</p> : <>
              {gift.nextPaymentAt && <p>Next payment {date(gift.nextPaymentAt)}</p>}
              {['past_due', 'unpaid', 'incomplete'].includes(gift.status) && <p>Payment needs attention.</p>}
              <div className="desktop-approval-actions">
                <Button variant="secondary" disabled={busy} onClick={() => void update(gift, 'manage')}>Manage payment method</Button>
                <Button variant="quiet" disabled={busy} onClick={() => setCancel(gift)}>Cancel monthly gift</Button>
              </div>
            </>}
          </section>)}
          {cancel && <section className="desktop-approval-account" aria-labelledby="cancel-gift">
            <h2 ref={confirmation} tabIndex={-1} id="cancel-gift">Cancel your monthly gift to {cancel.organization}?</h2>
            <p>Future charges stop when Stripe confirms cancellation. A payment already in progress can still complete. Your past payments stay in your history.</p>
            <div className="desktop-approval-actions">
              <Button disabled={busy} onClick={() => void update(cancel, 'cancel')}>Confirm cancellation</Button>
              <Button variant="secondary" disabled={busy} onClick={() => setCancel(null)}>Keep monthly gift</Button>
            </div>
          </section>}
        </section>}
      </LoadingBoundary>
    </section>
  </main>
}
