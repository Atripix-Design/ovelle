import Home from "../../shared/Home"
import ComponentPreview from "../../shared/ComponentPreview"
import DesktopApprovalPage from "./DesktopApprovalPage"
import AccountSignInPage from "./AccountSignInPage"
import AccountLanding from "./AccountLanding"
import AccountEnrollmentPage from "./AccountEnrollmentPage"
import AccountVerifyContactPage from "./AccountVerifyContactPage"
import PolicyPage from './legal/PolicyPage'
import { policyLinks } from './legal/policies'

export default function App() {
  const policy = policyLinks.find(({ href }) => href === window.location.pathname.replace(/\/$/, ''))
  if (policy) return <PolicyPage href={policy.href}/>
  if (window.location.pathname === "/account/enroll") return <AccountEnrollmentPage/>;
  if (window.location.pathname === "/account/verify-contact") return <AccountVerifyContactPage/>;
  if (window.location.pathname === "/account") return <AccountLanding/>;
  if (window.location.pathname === "/account/sign-in") return <AccountSignInPage/>;
  if (window.location.pathname === "/desktop/authorize") return <DesktopApprovalPage/>;
  if (window.location.pathname === "/components") return <ComponentPreview/>;
  return <Home additionalFooterLinks={policyLinks}/>;
}
