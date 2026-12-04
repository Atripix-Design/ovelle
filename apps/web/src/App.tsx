import { useEffect, useRef } from 'react'
import Home from "../../shared/Home"
import { ReadmeDrawer } from './ReadmeDrawer'
import ComponentPreview from "../../shared/ComponentPreview"
import DesktopApprovalPage from "./DesktopApprovalPage"
import AccountSignInPage from "./AccountSignInPage"
import AccountLanding from "./AccountLanding"
import CalendarOrganizerPage from "./CalendarOrganizerPage"
import { calendarOrganizerSettingsPath } from "./calendar-organizer-client"
import AccountEnrollmentPage from "./AccountEnrollmentPage"
import AccountVerifyContactPage from "./AccountVerifyContactPage"
import AccountPasswordPage from "./AccountPasswordPage"
import VolunteerOpportunitiesPage from './VolunteerOpportunitiesPage'
import VolunteerPortalPage from './VolunteerPortalPage'
import DonorGivingPage from './DonorGivingPage'
import StaffInvitationPage from "./StaffInvitationPage"
import { approvalWindowIntent } from '../../shared/desktop-approval'
import { readDesktopHandoff } from '../../shared/desktop-handoff-storage'
import ImageCreditsPage from './ImageCreditsPage'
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
  if (pathname === "/account/password") return <AccountPasswordPage/>;
  if (pathname === '/volunteer/opportunities') return <VolunteerOpportunitiesPage/>
  if (pathname === '/volunteer') return <VolunteerPortalPage/>
  if (pathname === '/giving') return <DonorGivingPage/>
  const donation = /^\/give\/([a-z0-9-]{1,64})\/?$/.exec(pathname)
  if (donation) return <DonorGivingPage slug={donation[1]}/>
  if (pathname === calendarOrganizerSettingsPath) return <CalendarOrganizerPage/>;
  if (pathname === "/account/staff-invitation") return <StaffInvitationPage/>;
  if (pathname === "/account") {
    let hasHandoff = false
    try { hasHandoff = Boolean(readDesktopHandoff(window.sessionStorage)) }
    catch { /* A normal account visit must still work if storage is unavailable. */ }
    return hasHandoff && !approvalWindowIntent(search) ? <ResumeDesktop/> : <AccountLanding/>
  }
  if (pathname === "/account/sign-in") return <AccountSignInPage/>;
  if (pathname === "/desktop/authorize") return <DesktopApprovalPage/>;
  if (pathname === "/components") return <ComponentPreview/>;
  return <Home downloadExtra={<ReadmeDrawer/>} additionalFooterLinks={[{ label: 'Volunteer opportunities', href: '/volunteer/opportunities' }, ...policyLinks]} initialSection={downloadEntry || (pathname === '/' && hash === '#download') ? 'download' : undefined}/>;
}
