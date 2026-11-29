import { useEffect } from 'react'
import Home from "../../shared/Home"
import ComponentPreview from "../../shared/ComponentPreview"
import DesktopApprovalPage from "./DesktopApprovalPage"
import AccountSignInPage from "./AccountSignInPage"
import AccountLanding from "./AccountLanding"
import AccountEnrollmentPage from "./AccountEnrollmentPage"
import AccountVerifyContactPage from "./AccountVerifyContactPage"

export default function App() {
  const { pathname, search, hash } = window.location
  const downloadEntry = pathname === '/download' || pathname === '/download/'
  useEffect(() => {
    // Replacing the URL avoids a second history entry and a native fragment jump.
    if (downloadEntry) window.history.replaceState(window.history.state, '', `/${search}#download`)
  }, [downloadEntry, search])
  if (pathname === "/account/enroll") return <AccountEnrollmentPage/>;
  if (pathname === "/account/verify-contact") return <AccountVerifyContactPage/>;
  if (pathname === "/account") return <AccountLanding/>;
  if (pathname === "/account/sign-in") return <AccountSignInPage/>;
  if (pathname === "/desktop/authorize") return <DesktopApprovalPage/>;
  if (pathname === "/components") return <ComponentPreview/>;
  return <Home initialSection={downloadEntry || (pathname === '/' && hash === '#download') ? 'download' : undefined}/>;
}
