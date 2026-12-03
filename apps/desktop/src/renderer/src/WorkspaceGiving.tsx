import { useEffect, useState } from 'react'
import { Button, DatePicker, Field, LoadingBoundary, RecordDialog, RecordRow, Select } from '@ovelle/ui'
import { useWorkspaceCommand, WorkspaceCommandError } from './useWorkspaceCommand'
import { nextGivingDate } from './givingSchedule'
import stripe from './assets/giving/stripe.svg'
import square from './assets/giving/square.svg'

export type GivingRecord = {
  id: string; supporter: string; fund: string; amountCents: number; date: string
  status: 'received' | 'pledged' | 'scheduled'; intervalCount: number | null; intervalUnit: 'week' | 'month' | 'year' | null
  squareCheckedThrough?: string | null
  stripeCheckedThrough?: number | null
  scheduleEndedAt?: number | null
}
type ProviderGift = {
  id: string; supporter: string; fund: string; amount: number; refunded: number; disputed: 0 | 1; paidAt: number
}
type Request = (input: unknown) => Promise<unknown>
type Frequency = 'one-time' | 'monthly' | 'custom'
const money = new Intl.NumberFormat('en-US', { style:'currency', currency:'USD' })
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle:'medium', timeZone:'UTC' })
const displayDate = (value: string) => dateFormat.format(new Date(`${value}T00:00:00Z`))
const total = (records: GivingRecord[], status: GivingRecord['status']) => money.format(records.reduce((sum, item) => sum + (item.status === status ? item.amountCents : 0), 0) / 100)
const localDate = () => { const date = new Date(); return [date.getFullYear(),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')].join('-') }
function cents(value: string): number | null {
  if (!/^\d{1,9}(?:\.\d{1,2})?$/.test(value.trim())) return null
  const [whole, fraction = ''] = value.trim().split('.')
  const result = Number(whole) * 100 + Number(fraction.padEnd(2,'0'))
  return result > 0 && result <= 100_000_000_000 ? result : null
}
function cadence(item: GivingRecord) {
  if (item.status !== 'scheduled') return ''
  return item.intervalCount === 1 && item.intervalUnit === 'month' ? 'Monthly' : `Every ${item.intervalCount} ${item.intervalUnit}${item.intervalCount === 1 ? '' : 's'}`
}
function scheduleDetails(item:GivingRecord) {
  if(item.scheduleEndedAt!=null)return `Ended ${dateFormat.format(new Date(item.scheduleEndedAt))} · ${cadence(item)}`
  const next=item.intervalCount && item.intervalUnit ? nextGivingDate(item.date,item.intervalCount,item.intervalUnit,localDate()) : null
  return `${next ? `Next expected ${displayDate(next)}` : `Starts ${displayDate(item.date)}`} · ${cadence(item)}`
}

function EndScheduleDialog({organizationId,record,request,onClose,onSaved}:{organizationId:string;record:GivingRecord;request:Request;onClose:()=>void;onSaved:()=>void}) {
  const {send,busy,error,retry}=useWorkspaceCommand(request)
  const locked=busy || Boolean(retry)
  return <RecordDialog title="End schedule" description={`End the scheduled commitment for ${record.supporter}?`} busy={busy} onClose={onClose} footer={<>
    <Button variant="secondary" disabled={locked} onClick={onClose}>Keep schedule</Button>
    <Button disabled={locked} onClick={()=>void send({operation:'endGivingSchedule',organizationId,recordId:record.id},onSaved)}>End schedule</Button>
  </>}><div className="workspace-form"><p>The original record remains in Giving. This does not cancel a payment at an external provider.</p><WorkspaceCommandError error={error} retry={retry} /></div></RecordDialog>
}

function GivingDialog({ organizationId, request, onClose, onSaved }: { organizationId:string; request:Request; onClose:()=>void; onSaved:()=>void }) {
  const [supporter,setSupporter] = useState('')
  const [fund,setFund] = useState('')
  const [amount,setAmount] = useState('')
  const [date,setDate] = useState(localDate)
  const [frequency,setFrequency] = useState<Frequency>('one-time')
  const [status,setStatus] = useState<'received' | 'pledged'>('received')
  const [interval,setInterval] = useState('1')
  const [unit,setUnit] = useState<'week'|'month'|'year'>('month')
  const {send,busy,error,retry} = useWorkspaceCommand(request)
  const locked = busy || Boolean(retry), amountCents = cents(amount), intervalCount = Number(interval)
  const validInterval = frequency !== 'custom' || (/^[1-9]\d{0,2}$/.test(interval) && intervalCount <= 120)
  const save = () => {
    if (!amountCents || !supporter.trim() || !fund.trim() || !date || !validInterval) return
    void send({ operation:'createGiving', organizationId, supporter:supporter.trim(), fund:fund.trim(), amountCents, date,
      status:frequency === 'one-time' ? status : 'scheduled', intervalCount:frequency === 'one-time' ? null : frequency === 'monthly' ? 1 : intervalCount,
      intervalUnit:frequency === 'one-time' ? null : frequency === 'monthly' ? 'month' : unit }, onSaved)
  }
  return <RecordDialog title="Add donation" description="Record a gift or a future giving commitment manually." busy={busy} onClose={onClose} footer={<>
    <Button variant="secondary" disabled={locked} onClick={onClose}>Cancel</Button>
    <Button disabled={locked || !amountCents || !supporter.trim() || !fund.trim() || !date || !validInterval} onClick={save}>Save donation</Button>
  </>}>
    <div className="workspace-form">
      <Field label="Donor or organization" supportingText="hidden" value={supporter} maxLength={200} disabled={locked} onChange={e=>setSupporter(e.target.value)} />
      <Field label="Fund" supportingText="hidden" value={fund} maxLength={200} disabled={locked} onChange={e=>setFund(e.target.value)} />
      <div className="giving-form-pair"><Field label="Amount (USD)" supportingText="hidden" inputMode="decimal" value={amount} disabled={locked} onChange={e=>setAmount(e.target.value)} />
        <DatePicker label={frequency === 'one-time' ? 'Gift date' : 'First expected date'} value={date} disabled={locked} onValueChange={setDate} /></div>
      <Select label="Frequency" value={frequency} disabled={locked} onValueChange={value=>setFrequency(value as Frequency)} options={[{value:'one-time',label:'One time'},{value:'monthly',label:'Monthly'},{value:'custom',label:'Custom schedule'}]} />
      {frequency === 'one-time' ? <Select label="Status" value={status} disabled={locked} onValueChange={value=>setStatus(value as typeof status)} options={[{value:'received',label:'Received'},{value:'pledged',label:'Pledged'}]} /> : <>
        {frequency === 'custom' && <div className="giving-form-pair"><Field label="Repeat every" supportingText="hidden" type="number" min="1" max="120" step="1" value={interval} disabled={locked} onChange={e=>setInterval(e.target.value)} />
          <Select label="Interval" value={unit} disabled={locked} onValueChange={value=>setUnit(value as typeof unit)} options={[{value:'week',label:'Weeks'},{value:'month',label:'Months'},{value:'year',label:'Years'}]} /></div>}
        <p>Saved as a scheduled commitment. Ovelle will not charge a payment method or mark future gifts as received.</p>
      </>}
      <WorkspaceCommandError error={error} retry={retry} />
    </div>
  </RecordDialog>
}

export function WorkspaceGiving({ organizationId, request, onOpenOrganization, demoStripeGiftIds=[] }: { organizationId:string; request:Request; onOpenOrganization:()=>void; demoStripeGiftIds?:string[] }) {
  const [data,setData] = useState<{records:GivingRecord[];truncated:boolean;donorPayments?:ProviderGift[]}|null>(null)
  const [loading,setLoading] = useState(true), [error,setError] = useState(''), [revision,setRevision] = useState(0)
  const [dialog,setDialog] = useState(false)
  const [ending,setEnding] = useState<GivingRecord|null>(null)
  const [filter,setFilter] = useState<'all'|GivingRecord['status']>('all')
  useEffect(() => {
    let active = true
    setLoading(true); setError('')
    request({operation:'giving',organizationId}).then(value=>{if(active)setData(value as typeof data)}).catch(()=>{if(active)setError('Giving could not be loaded or you do not have access.')}).finally(()=>{if(active)setLoading(false)})
    return ()=>{active=false}
  },[organizationId,request,revision])
  const records = data?.records ?? [], visible = records.filter(item=>filter === 'all' || item.status === filter)
  const funds = [...new Set(records.map(item=>item.fund))]
  return <>
    <LoadingBoundary loading={loading} label="Loading giving">
    <div className="workspace-admin giving-page">
      {error ? <section className="workspace-panel workspace-section-empty"><p role="alert">{error}</p><Button variant="secondary" onClick={()=>setRevision(n=>n+1)}>Try again</Button></section> : <>
        <section className="giving-summary" aria-label="Giving overview">
          <div><span>Received</span><strong>{total(records,'received')}</strong></div>
          <div><span>Pledged</span><strong>{total(records,'pledged')}</strong></div>
          <div><span>Scheduled commitments</span><strong>{records.filter(item=>item.status === 'scheduled' && item.scheduleEndedAt==null).length}</strong></div>
          <Button aria-haspopup="dialog" onClick={()=>setDialog(true)}>Add donation</Button>
        </section>
        {data?.truncated && <p role="status">Showing the most recent 1,000 records. Totals reflect only these records.</p>}
        {records.some(item=>item.squareCheckedThrough || item.stripeCheckedThrough) && <p role="status">Recorded totals do not automatically change when a matched payment or refund changes. Review the connection for current provider information.</p>}
        <section className="workspace-panel">
          <div className="workspace-panel-head"><div><h2>Donations</h2><p>Manually recorded gifts, pledges, and scheduled commitments</p></div>
            <div className="live-actions" role="group" aria-label="Filter donations">{([['all','All'],['received','Received'],['pledged','Pledged'],['scheduled','Scheduled']] as const).map(([value,label])=><Button key={value} size="compact" variant={filter===value?'secondary':'quiet'} aria-pressed={filter===value} onClick={()=>setFilter(value)}>{label}</Button>)}</div>
          </div>
          {visible.length ? <ul className="workspace-record-list" aria-label="Donations">{visible.map(item=><li key={item.id}><RecordRow title={item.supporter} leading={item.squareCheckedThrough || item.stripeCheckedThrough || demoStripeGiftIds.includes(item.id) ? <span className="giving-record-actions">{item.squareCheckedThrough && <span className="giving-provider-image"><img src={square} alt="Matched Square payment" /></span>}{(item.stripeCheckedThrough || demoStripeGiftIds.includes(item.id)) && <span className="giving-provider-image"><img src={stripe} alt={demoStripeGiftIds.includes(item.id) ? 'Stripe test donation' : 'Matched Stripe payment'} /></span>}</span> : undefined} subtitle={`${item.fund} · ${item.status === 'scheduled' ? scheduleDetails(item) : displayDate(item.date)}${demoStripeGiftIds.includes(item.id) ? ' · Stripe test data' : ''}${item.squareCheckedThrough ? ` · Square match checked ${displayDate(item.squareCheckedThrough.slice(0,10))}` : ''}${item.stripeCheckedThrough ? ` · Stripe match checked ${dateFormat.format(new Date(item.stripeCheckedThrough*1000))}` : ''}`} details={money.format(item.amountCents/100)} actions={<div className="giving-record-actions"><span className="workspace-state" data-state={item.status === 'received'?'approved':'pending'}>{item.scheduleEndedAt!=null?'ended':item.status}</span>{item.status==='scheduled' && item.scheduleEndedAt==null && <Button size="compact" variant="quiet" aria-haspopup="dialog" onClick={()=>setEnding(item)}>End schedule</Button>}</div>} /></li>)}</ul> : <p className="workspace-section-empty">{records.length ? 'No donations match this filter.' : 'No donations recorded yet.'}</p>}
        </section>
        {!!data?.donorPayments?.length && <section className="workspace-panel">
          <div className="workspace-panel-head"><div><h2>Online donations</h2><p>Recent verified Stripe payments and refunds</p></div></div>
          <ul className="workspace-record-list" aria-label="Online donations">
            {data.donorPayments.map(gift => <li key={gift.id}><RecordRow title={gift.supporter}
              subtitle={`${gift.fund} · ${dateFormat.format(new Date(gift.paidAt * 1000))}${gift.disputed ? ' · Disputed' : ''}`}
              details={`${money.format(gift.amount / 100)}${gift.refunded ? ` · ${money.format(gift.refunded / 100)} refunded` : ''}`}/>
            </li>)}
          </ul>
        </section>}
        <section className="workspace-panel"><div className="workspace-panel-head"><div><h2>Funds</h2><p>Totals by designation</p></div><Button size="compact" variant="quiet" onClick={onOpenOrganization}>Open organization</Button></div>
          {funds.length ? <ul className="workspace-record-list" aria-label="Funds">{funds.map(fund=>{const items=records.filter(item=>item.fund===fund);return <li key={fund}><RecordRow title={fund} details={`${total(items,'received')} received · ${total(items,'pledged')} pledged`} /></li>})}</ul> : <p className="workspace-section-empty">Funds appear when you add a donation.</p>}
        </section>
      </>}
    </div>
    </LoadingBoundary>
    {dialog && <GivingDialog organizationId={organizationId} request={request} onClose={()=>setDialog(false)} onSaved={()=>{setDialog(false);setRevision(n=>n+1)}} />}
    {ending && <EndScheduleDialog organizationId={organizationId} record={ending} request={request} onClose={()=>setEnding(null)} onSaved={()=>{setEnding(null);setRevision(n=>n+1)}} />}
  </>
}
