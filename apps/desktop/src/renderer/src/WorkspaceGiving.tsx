import { useState } from 'react'
import { Button, RecordRow } from '@ovelle/ui'
import type { DemoGift, DemoWorkspace } from '../../contracts/workflow'

const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
const statuses = ['All gifts', 'Received', 'Pledged'] as const
const total = (gifts: DemoGift[], status: DemoGift['status']) =>
  dollars.format(gifts.reduce((cents, gift) => cents + (gift.status === status ? gift.cents : 0), 0) / 100)

export function WorkspaceGiving({ giving, onOpenOrganization }: {
  giving: DemoWorkspace['giving']; onOpenOrganization: () => void
}) {
  const [filter, setFilter] = useState<(typeof statuses)[number]>('All gifts')
  const gifts = giving.gifts.filter(gift => filter === 'All gifts' || gift.status === filter.toLowerCase())
  return <div className="workspace-admin">
    <section className="workspace-panel">
      <div className="workspace-panel-head"><h2>Funds</h2>
        <Button size="compact" variant="quiet" onClick={onOpenOrganization}>Open organization</Button>
      </div>
      <ul className="workspace-record-list" aria-label="Funds">
        {giving.funds.map(fund => {
          const records = giving.gifts.filter(gift => gift.fund === fund)
          return <li key={fund}><RecordRow title={fund} details={`${total(records, 'received')} received · ${total(records, 'pledged')} pledged`} /></li>
        })}
      </ul>
    </section>
    <section className="workspace-panel">
      <div className="workspace-panel-head"><div><h2>Recent gifts</h2>
        <p>{total(giving.gifts, 'received')} received · {total(giving.gifts, 'pledged')} pledged</p></div>
        <div className="live-actions" role="group" aria-label="Filter gifts">
          {statuses.map(status => <Button key={status} size="compact" variant={status === filter ? 'secondary' : 'quiet'}
            aria-pressed={status === filter} onClick={() => setFilter(status)}>{status}</Button>)}
        </div>
      </div>
      <ul className="workspace-record-list" aria-label="Gifts">
        {gifts.map(gift => <li key={gift.id}><RecordRow title={gift.supporter} subtitle={`${gift.fund} · ${date.format(gift.date)}`}
          details={dollars.format(gift.cents / 100)}
          actions={<span className="workspace-state" data-state={gift.status === 'received' ? 'approved' : 'pending'}>{gift.status}</span>} /></li>)}
      </ul>
    </section>
  </div>
}
