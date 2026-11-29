import { useEffect } from 'react'
import { policies, policyLinks, type PolicyPath } from './policies'
import './policy-page.css'

export default function PolicyPage({ href }: { href: PolicyPath }) {
  const { label, updated, Content } = policies[href]
  const date = new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(updated))
  useEffect(() => { document.title = `${label} | Ovelle` }, [label])

  return <main className="policy-page" data-ovelle-theme="light">
    <a href="/">Back to Ovelle</a>
    <article aria-labelledby="policy-title">
      <header>
        <h1 id="policy-title">{label}</h1>
        <p>Last updated <time dateTime={updated}>{date}</time></p>
      </header>
      <Content/>
    </article>
    <nav aria-label="Other policies">
      {policyLinks.filter(link => link.href !== href).map(link => <a key={link.href} href={link.href}>{link.label}</a>)}
    </nav>
  </main>
}
