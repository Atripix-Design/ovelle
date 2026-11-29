import { useEffect, useRef } from 'react'
import Home from "../../shared/Home"
import ComponentPreview from "../../shared/ComponentPreview"
import DesktopApprovalPage from "./DesktopApprovalPage"
import AccountSignInPage from "./AccountSignInPage"
import AccountLanding from "./AccountLanding"
import AccountEnrollmentPage from "./AccountEnrollmentPage"
import AccountVerifyContactPage from "./AccountVerifyContactPage"
import AccountPasswordPage from "./AccountPasswordPage"
import { readDesktopHandoff } from '../../shared/desktop-handoff-storage'
import PolicyPage from './legal/PolicyPage'
import { policyLinks } from './legal/policies'

function ResumeDesktop() {
  const started = useRef(false)
  useEffect(() => {
    // React Strict Mode replays effects; only issue the navigation once.
    if (!started.current) {
      started.current = true
      window.location.replace('/desktop/authorize')
    }
  }, [])
  return <p role="status">Returning to device approval…</p>
}
export default function App() {
  const policy = policyLinks.find(({ href }) => href === window.location.pathname.replace(/\/$/, ''))
  if (policy) return <PolicyPage href={policy.href}/>
  if (window.location.pathname === "/account/enroll") return <AccountEnrollmentPage/>;
  if (window.location.pathname === "/account/verify-contact") return <AccountVerifyContactPage/>;
  if (window.location.pathname === "/account/password") return <AccountPasswordPage/>;
  if (window.location.pathname === "/account") {
    let hasHandoff = false
    try { hasHandoff = Boolean(readDesktopHandoff(window.sessionStorage)) }
    catch { /* A normal account visit must still work if storage is unavailable. */ }
    return hasHandoff ? <ResumeDesktop/> : <AccountLanding/>
  }
  if (window.location.pathname === "/account/sign-in") return <AccountSignInPage/>;
  if (window.location.pathname === "/desktop/authorize") return <DesktopApprovalPage/>;
  if (window.location.pathname === "/components") return <ComponentPreview/>;
  return <Home additionalFooterLinks={policyLinks}/>;
}
