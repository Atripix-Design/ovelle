import { useEffect, useState } from 'react';
import { Button, DeviceAwareDownloadCTA, EmailDownloadLink, FAQRow, FeatureCard, IconAction, LoadingBoundary, MobileWorkflow, OvelleProvider, PinnedWorkflow, SectionLabel, SiteFooter, SiteNavigationDesktop, SiteNavigationMobile, ovelleRepositoryUrl, programFeatures, websiteImages } from '@ovelle/ui';
import type { DesktopRelease, WorkflowStage, SiteFooterLink, SiteFooterLinkGroup } from '@ovelle/ui';
import './home.css';
import { useGitHubStars } from './useGitHubStars';

const environment = import.meta.env.VITE_APP_ENV === 'production' ? 'production' : 'development';
/** Source prototype SCROLL_ANIMATE: 350ms, cubic-bezier(0,0,.58,1). */
function scrollToSection(id: string) {
  const target = document.getElementById(id); if (!target) return;
  const from = scrollY;
  const targetOffset = () => target.getBoundingClientRect().top + scrollY;
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) { scrollTo(0, targetOffset()); target.focus({ preventScroll: true }); return; }
  const start = performance.now(); let frame = 0;
  const cancel = () => { cancelAnimationFrame(frame); removeEventListener('wheel', cancel); removeEventListener('touchstart', cancel); removeEventListener('keydown', cancel); };
  addEventListener('wheel', cancel, { passive: true, once: true }); addEventListener('touchstart', cancel, { passive: true, once: true }); addEventListener('keydown', cancel, { once: true });
  const step = (now: number) => {
    const t = Math.min(1, (now - start) / 350); let a = 0, b = 1;
    for (let i = 0; i < 14; i++) { const u = (a + b) / 2; const x = 3 * (1 - u) * u * u * .58 + u * u * u; if (x < t) a = u; else b = u; }
    const u = (a + b) / 2, eased = 3 * (1 - u) * u * u + u * u * u;
    // The workflow above can grow when its pinned layout mounts on a direct visit.
    scrollTo(0, from + (targetOffset() - from) * eased);
    if (t < 1) frame = requestAnimationFrame(step);
    else { cancel(); target.focus({ preventScroll: true }); }
  };
  frame = requestAnimationFrame(step);
  return cancel;
}
const footerProduct: SiteFooterLinkGroup = { label: 'Explore', links: [
  { label: 'How it works', href: '#workflow' },
  { label: 'Volunteer features', href: '#connected' },
  { label: 'Desktop download', href: '#download' },
] };
const footerResources = (desktop: boolean, additionalLinks: readonly SiteFooterLink[]): SiteFooterLinkGroup => ({ label: 'Resources', links: [
  { label: 'Questions', href: '#questions' },
  ...(!desktop ? [
    { label: 'Account sign-in', href: '/account/sign-in' },
    { label: 'Image credits', href: '/image-credits' },
  ] : []),
  { label: 'GitHub', href: ovelleRepositoryUrl },
  ...additionalLinks,
] });

type Attendance = 'expected' | 'on site' | 'departed';
const shiftVolunteers = [
  { name: 'Avery Chen', role: 'Trail lead', presence: 'on site' },
  { name: 'Jordan Lee', role: 'Cleanup crew', presence: 'expected' },
  { name: 'Morgan Reed', role: 'Supplies', presence: 'expected' },
] as const satisfies readonly { name: string; role: string; presence: Attendance }[];
const initialAttendance = shiftVolunteers.map(volunteer => volunteer.presence);
const attendanceLabel: Record<Attendance, string> = { expected: 'Expected', 'on site': 'On site', departed: 'Departed' };

export default function Home({ desktop = false, emailSender, loadReleases, additionalFooterLinks = [], initialSection }: { desktop?: boolean; emailSender?: (email: string) => Promise<void>; loadReleases?: () => Promise<DesktopRelease[]>; additionalFooterLinks?: readonly SiteFooterLink[]; initialSection?: string }) {
  useEffect(() => {
    if (initialSection) return scrollToSection(initialSection);
  }, [initialSection]);
  const stars = useGitHubStars();
  const [attendance, setAttendance] = useState<readonly Attendance[]>(initialAttendance);
  const onSite = attendance.filter(status => status === 'on site').length;
  const nextArrival = attendance.indexOf('expected');
  const [workflowStage, setWorkflowStage] = useState<WorkflowStage>('find');
  const [releases, setReleases] = useState<DesktopRelease[]>([]), [loading, setLoading] = useState(!desktop || !!loadReleases), [releaseError, setReleaseError] = useState(false);
  useEffect(() => { if (desktop && !loadReleases) return; const controller = new AbortController(); const catalog = loadReleases ? loadReleases() : fetch('/api/releases', { signal: controller.signal }).then(async response => { if (!response.ok) throw new Error('catalog'); const result = await response.json(); if (!Array.isArray(result.releases)) throw new Error('catalog'); return result.releases as DesktopRelease[]; }); catalog.then(result => { if (!controller.signal.aborted) setReleases(result); }).catch(error => { if (error.name !== 'AbortError' && !controller.signal.aborted) setReleaseError(true); }).finally(() => { if (!controller.signal.aborted) setLoading(false); }); return () => controller.abort(); }, [desktop, loadReleases]);
  const links = [{ label: 'Home', href: '#home', current: true }, { label: 'Features', href: '#connected' }, { label: 'Download', href: '#download' }];
  return <OvelleProvider theme="light" glassFrost={35}><div className="home" data-environment={environment} onClick={event => { const anchor = (event.target as HTMLElement).closest<HTMLAnchorElement>('a[href^="#"]'); if (anchor?.hash && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) { event.preventDefault(); scrollToSection(anchor.hash.slice(1)); } }}>
    <main id="home" tabIndex={-1}>
    <section className="home-hero" aria-label="Meet Ovelle">
      <img className="home-coast" src={websiteImages.coast} alt="" fetchPriority="high"/>
      <SiteNavigationDesktop className="home-desktop-navigation" material="liquid-glass" brand="ovelle" links={links} githubStarCount={stars.count} githubStarsLoading={stars.loading} action={<Button material="liquid-glass" onClick={() => scrollToSection("download")}>Get Ovelle</Button>}/>
      <SiteNavigationMobile className="home-mobile-navigation" material="liquid-glass" brand="ovelle" links={links} githubStarCount={stars.count} githubStarsLoading={stars.loading}/>
      <div className="home-hero-copy"><h1>Better relationships.<br/>Less busywork.</h1><p>Bring your contacts, conversations, and next steps together with Ovelle.</p><div className="home-hero-actions"><Button onClick={() => scrollToSection("download")}>Get Ovelle</Button><Button material="liquid-glass" variant="secondary" onClick={() => scrollToSection("workflow")}>Learn more</Button></div></div>
      <section className="home-event-preview" aria-labelledby="home-example-event" aria-describedby="home-example-purpose">
        <p id="home-example-purpose" className="home-event-sr">An interactive example. Changes only affect this preview.</p>
        <header className="home-event-header">
          <time className="home-event-date" dateTime="2026-12-05" aria-label="December 5"><span>Dec</span><strong>5</strong></time>
          <div className="home-event-heading"><h2 id="home-example-event">Riverside cleanup</h2><p>9–11 AM · Riverside Park</p></div>
          <div className="home-event-attendance" role="status" aria-live="polite" aria-atomic="true">
            <svg viewBox="0 0 64 64" aria-hidden="true">
              <circle cx="32" cy="32" r="28" className="home-event-ring-track"/>
              <circle cx="32" cy="32" r="28" pathLength="100" className="home-event-ring-fill"
                strokeDasharray="100" strokeDashoffset={100 * (1 - onSite / shiftVolunteers.length)}/>
            </svg>
            <strong aria-hidden="true">{onSite}/{shiftVolunteers.length}</strong><span aria-hidden="true">on site</span>
            <span className="home-event-sr">{onSite} of {shiftVolunteers.length} volunteers on site</span>
          </div>
        </header>
        <ul className="home-event-people" aria-label="Day-of roster">
          {shiftVolunteers.map(({ name, role }, index) => {
            const status = attendance[index];
            const action = status === 'on site' ? 'Check out' : 'Check in';
            return <li key={name} className="home-event-person" data-presence={status}>
              <div className="home-event-name"><strong>{name}</strong><span>{role}</span></div>
              <span className="home-event-state">{attendanceLabel[status]}</span>
              <Button className="home-event-control" material="solid" size="compact"
                variant={index === nextArrival ? 'primary' : 'secondary'}
                aria-label={status === 'departed' ? `${name} has checked out` : `${action} ${name}`}
                aria-disabled={status === 'departed' || undefined}
                onClick={() => setAttendance(current => current.map((value, person) => person !== index || value === 'departed'
                  ? value : value === 'expected' ? 'on site' : 'departed'))}>
                {status === 'departed' ? 'Done' : action}
              </Button>
            </li>;
          })}
        </ul>
        <footer className="home-event-footer">
          <Button className="home-event-reset" material="solid" size="compact" variant="quiet" onClick={() => setAttendance(initialAttendance)}>Reset preview</Button>
        </footer>
      </section>
      <div className="home-demo-action"><IconAction material="liquid-glass" label="See Ovelle in action" onClick={() => scrollToSection('workflow')}/><Button material="liquid-glass" variant="secondary" onClick={() => scrollToSection("workflow")}>See Ovelle in action</Button></div>
    </section>
    <div id="workflow" tabIndex={-1} className="home-workflow-anchor"><PinnedWorkflow className="home-desktop-workflow" onExplore={() => scrollToSection('connected')} stage={workflowStage} onStageChange={setWorkflowStage} material="liquid-glass"/><MobileWorkflow className="home-mobile-workflow" stage={workflowStage} onStageChange={setWorkflowStage} onExplore={() => scrollToSection('connected')}/></div>
    <section id="connected" tabIndex={-1} className="home-connected"><header className="home-connected-heading"><SectionLabel>Connected</SectionLabel><div><h2>Your volunteer program, in one place.</h2><p>Profiles, service opportunities, schedules, and participation records—connected.</p></div></header><div className="home-program-photo"><img src={websiteImages.riverside} alt="Volunteers carrying a trash bag along a beach" loading="lazy"/><FeatureCard className="home-opportunity-card" material="liquid-glass" title="Service opportunities" href="#companion" linkLabel="Explore coordination">Bring scheduling, capacity, and volunteer follow-up into one workflow.</FeatureCard></div><div className="home-feature-cards">{programFeatures.map(feature => <FeatureCard key={feature.title} title={feature.title} href="#download" linkLabel={feature.action}>{feature.body}</FeatureCard>)}</div><div className="home-program-mobile">{programFeatures.map(feature => <FeatureCard key={feature.title} density="summary" title={feature.title}>{feature.body}</FeatureCard>)}<Button variant="quiet" tone="blue" onClick={() => scrollToSection("download")}>Get Ovelle</Button></div></section>
    <section id="companion" tabIndex={-1} className="home-companion"><header><SectionLabel>Desktop companion</SectionLabel><h2>A helpful companion. A reason for every suggestion.</h2><p>Review the evidence before assigning. Every suggestion connects back to your records.</p></header><div className="home-companion-story"><div className="home-companion-photo"><img src={websiteImages.companion} alt="A group of volunteers with cleanup supplies" loading="lazy"/></div><div className="home-companion-evidence"><FeatureCard title="Review before assigning" href="#download" linkLabel="Get Ovelle">Consider volunteer interests, availability, and the places open for an opportunity.</FeatureCard><p>Confirm records are current before assigning.</p></div></div></section>
    <section id="questions" tabIndex={-1} className="home-questions"><SectionLabel>Questions</SectionLabel><h2>A few things you might be wondering.</h2><FAQRow number="01" question="How do I install Ovelle?" answer="On Mac, open the download and move Ovelle.app to Applications. Older ZIP downloads need to be unzipped first. On Windows, open the downloaded EXE."/><FAQRow number="02" question="Can I explore Ovelle on the web?" answer="Ovelle shares its component system across the website and desktop experience."/><FAQRow number="03" question="Why should I choose you?" answer="Ovelle brings volunteer coordination and follow-up together in one desktop workspace for Mac and Windows."/></section>
    <section id="download" tabIndex={-1} className="home-download"><div className="home-download-options"><LoadingBoundary loading={loading} label="Loading available desktop downloads"><DeviceAwareDownloadCTA releases={releases.filter(release => release.available)}/></LoadingBoundary>{!loading && !releases.some(release => release.available) && <p role="status" className="home-release-note">{releaseError ? "Downloads are temporarily unavailable. Please try again later." : "No desktop builds are available yet."}</p>}</div><EmailDownloadLink className="home-download-mobile" onSend={emailSender ?? (async email => { const response = await fetch("/api/download-email", { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email }) }); if (!response.ok || !(await response.json()).sent) throw new Error('Email delivery unavailable'); })}/></section>
    </main>
    <SiteFooter homeHref="#home" groups={[footerProduct, footerResources(desktop, additionalFooterLinks)]}/>
  </div></OvelleProvider>;
}
