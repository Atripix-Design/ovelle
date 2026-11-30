import { useEffect } from 'react'
import Home from "../../shared/Home"
import ComponentPreview from "../../shared/ComponentPreview"
import DesktopApprovalPage from "./DesktopApprovalPage"
import AccountSignInPage from "./AccountSignInPage"
import AccountLanding from "./AccountLanding"
import AccountEnrollmentPage from "./AccountEnrollmentPage"
import AccountVerifyContactPage from "./AccountVerifyContactPage"
import ImageCreditsPage from './ImageCreditsPage'
import PolicyPage from './legal/PolicyPage'
import { policyLinks } from './legal/policies'

export default function App() {
  const { pathname, search, hash } = window.location
  const downloadEntry = pathname === '/download' || pathname === '/download/'
  useEffect(() => {
    // Replacing the URL avoids a second history entry and a native fragment jump.
    if (downloadEntry) window.history.replaceState(window.history.state, '', `/${search}#download`)
  }, [downloadEntry, search])
  const policy = policyLinks.find(({ href }) => href === pathname.replace(/\/$/, ''))
  if (pathname === '/image-credits' || pathname === '/image-credits/') return <ImageCreditsPage/>
  if (policy) return <PolicyPage href={policy.href}/>
  if (pathname === "/account/enroll") return <AccountEnrollmentPage/>;
  if (pathname === "/account/verify-contact") return <AccountVerifyContactPage/>;
  if (pathname === "/account") return <AccountLanding/>;
  if (pathname === "/account/sign-in") return <AccountSignInPage/>;
  if (pathname === "/desktop/authorize") return <DesktopApprovalPage/>;
  if (pathname === "/components") return <ComponentPreview/>;
  return <Home additionalFooterLinks={policyLinks} initialSection={downloadEntry || (pathname === '/' && hash === '#download') ? 'download' : undefined}/>;
}
