import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { Button, DeviceAwareDownloadCTA, EmailDownloadLink, FAQRow, FeatureCard, IconAction, LoadingBoundary, OvelleProvider, PinnedWorkflow, SectionLabel, SiteFooter, SiteNavigationDesktop, SiteNavigationMobile, ovelleRepositoryUrl, programFeatures, websiteImages } from '@ovelle/ui';
import type { DesktopRelease, PinnedWalkthroughState, SiteFooterLink, SiteFooterLinkGroup } from '@ovelle/ui';
import './home.css';
import { useGitHubStars } from './useGitHubStars';
import { CompanionExcerpt } from './CompanionExcerpt';
import { WorkspaceExcerpt } from './WorkspaceExcerpt';
import { HomeWalkthrough } from './HomeWalkthrough';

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
function renderHomeWalkthrough(state: PinnedWalkthroughState) {
  return <HomeWalkthrough {...state} onExplore={() => scrollToSection('connected')}/>;
}

const footerProduct: SiteFooterLinkGroup = { label: 'Explore', links: [
  { label: 'How it works', href: '#workflow' },
  { label: 'Volunteer features', href: '#connected' },
  { label: 'Desktop download', href: '#download' },
] };
const footerResources = (desktop: boolean, additionalLinks: readonly SiteFooterLink[]): SiteFooterLinkGroup => ({ label: 'Resources', links: [
  { label: 'Questions', href: '#questions' },
  ...(!desktop ? [{ label: 'Image credits', href: '/image-credits' }] : []),
  { label: 'GitHub', href: ovelleRepositoryUrl },
  ...additionalLinks,
] });

const excerptTabs = ['Calendar', 'Opportunities', 'Group bookings', 'Day-of roster', 'Coverage'] as const;
const exampleRoster = [
  { name: 'Avery Chen', role: 'Trail lead', present: true },
  { name: 'Jordan Lee', role: 'Cleanup crew', present: true },
  { name: 'Morgan Reed', role: 'Supplies', present: false },
] as const;

export default function Home({ desktop = false, emailSender, loadReleases, additionalFooterLinks = [], initialSection, downloadExtra }: { downloadExtra?: ReactNode; desktop?: boolean; emailSender?: (email: string) => Promise<void>; loadReleases?: () => Promise<DesktopRelease[]>; additionalFooterLinks?: readonly SiteFooterLink[]; initialSection?: string }) {
  useEffect(() => {
    if (initialSection) return scrollToSection(initialSection);
  }, [initialSection]);
  const stars = useGitHubStars();
  const [releases, setReleases] = useState<DesktopRelease[]>([]), [loading, setLoading] = useState(!desktop || !!loadReleases), [releaseError, setReleaseError] = useState(false);
  useEffect(() => { if (desktop && !loadReleases) return; const controller = new AbortController(); const catalog = loadReleases ? loadReleases() : fetch('/api/v1/releases', { signal: controller.signal }).then(async response => { if (!response.ok) throw new Error('catalog'); const result = await response.json(); if (!Array.isArray(result.releases)) throw new Error('catalog'); return result.releases as DesktopRelease[]; }); catalog.then(result => { if (!controller.signal.aborted) setReleases(result); }).catch(error => { if (error.name !== 'AbortError' && !controller.signal.aborted) setReleaseError(true); }).finally(() => { if (!controller.signal.aborted) setLoading(false); }); return () => controller.abort(); }, [desktop, loadReleases]);
  const onSite = exampleRoster.filter(person => person.present).length;
  const links = [{ label: 'Home', href: '#home', current: true }, { label: 'Features', href: '#connected' }, ...(!desktop ? [{ label: 'README', href: '/?readme=1', description: 'Explore the project' }] : []), { label: 'Download', href: '#download' }];
  return <OvelleProvider theme="light" glassFrost={35}><div className="home" data-environment={environment} onClick={event => { const anchor = (event.target as HTMLElement).closest<HTMLAnchorElement>('a[href^="#"]'); if (anchor?.hash && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) { event.preventDefault(); scrollToSection(anchor.hash.slice(1)); } }}>
    <main id="home" tabIndex={-1}>
    <section className="home-hero" aria-label="Meet Ovelle">
      <img className="home-coast" src={websiteImages.coast} alt="" fetchPriority="high"/>
      <SiteNavigationDesktop className="home-desktop-navigation" material="liquid-glass" brand="ovelle" links={links} githubStarCount={stars.count} githubStarsLoading={stars.loading} action={<Button material="liquid-glass" onClick={() => scrollToSection("download")}>Get Ovelle</Button>}/>
      <SiteNavigationMobile className="home-mobile-navigation" material="liquid-glass" brand="ovelle" links={links} githubStarCount={stars.count} githubStarsLoading={stars.loading}/>
      <div className="home-hero-copy"><h1>Better relationships.<br/>Less busywork.</h1><p>Bring your contacts, conversations, and next steps together with Ovelle.</p><div className="home-hero-actions"><Button onClick={() => scrollToSection("download")}>Get Ovelle</Button><Button material="liquid-glass" variant="secondary" onClick={() => scrollToSection("workflow")}>Learn more</Button></div></div>
      <WorkspaceExcerpt className="home-app-excerpt" label="Ovelle’s day-of roster for Riverside cleanup, with two volunteers on site and one expected.">
        <h2>Schedule</h2>
        <div className="home-app-tabs">
          {excerptTabs.map(label => <span key={label} data-current={label === 'Day-of roster' || undefined}>{label}</span>)}
        </div>
        <header className="home-app-roster-heading">
          <h3>Riverside cleanup</h3>
          <p>{onSite} on site · {exampleRoster.length - onSite} expected</p>
        </header>
        <ul className="home-app-roster">
          {exampleRoster.map(({ name, role, present }) => <li className="home-app-row" key={name}>
            <div className="home-app-person"><strong>{name}</strong><span>{role} · ready</span></div>
            <span className="home-app-presence">{present ? 'on site' : 'expected'}</span>
            <Button className="home-app-row-action" material="solid" size="compact" variant="secondary">
              {present ? 'Check out' : 'Check in'}
            </Button>
          </li>)}
        </ul>
      </WorkspaceExcerpt>
      <div className="home-demo-action"><IconAction material="liquid-glass" label="See Ovelle in action" onClick={() => scrollToSection('workflow')}/><Button material="liquid-glass" variant="secondary" onClick={() => scrollToSection("workflow")}>See Ovelle in action</Button></div>
    </section>
    <div id="workflow" tabIndex={-1} className="home-workflow-anchor"><PinnedWorkflow minPinnedViewportHeight={600} renderWalkthrough={renderHomeWalkthrough}/></div>
    <section id="connected" tabIndex={-1} className="home-connected">
      <header className="home-story-heading">
        <h2>Your volunteer program, in one place.</h2>
        <p>Keep volunteer records, opportunities, schedules, and service hours together.</p>
      </header>
      <div className="home-program-photo">
        <img src={websiteImages.riverside} alt="Volunteers carrying a trash bag along a beach" loading="lazy"/>
      </div>
      <div className="home-feature-cards">{programFeatures.map(feature => <FeatureCard key={feature.title} title={feature.title} href="#download" linkLabel={feature.action}>{feature.body}</FeatureCard>)}</div>
      <div className="home-program-mobile">{programFeatures.map(feature => <FeatureCard key={feature.title} density="summary" title={feature.title}>{feature.body}</FeatureCard>)}<Button variant="quiet" tone="blue" onClick={() => scrollToSection('download')}>Get Ovelle</Button></div>
    </section>
    <section id="companion" tabIndex={-1} className="home-companion">
      <header className="home-story-heading">
        <h2>A helpful companion. A reason for every suggestion.</h2>
        <p>See what supports a volunteer match and what still needs confirmation.</p>
      </header>
      <div className="home-companion-story">
        <div className="home-companion-photo"><img src={websiteImages.companion} alt="A group of volunteers with cleanup supplies" loading="lazy"/></div>
        <div className="home-companion-stage"><CompanionExcerpt/></div>
      </div>
    </section>
    <section id="questions" tabIndex={-1} className="home-questions"><SectionLabel>Questions</SectionLabel><h2>A few things you might be wondering.</h2><FAQRow number="01" question="How do I install Ovelle?" answer="On Mac, open the download and move Ovelle.app to Applications. Older ZIP downloads need to be unzipped first. On Windows, open the downloaded EXE."/><FAQRow number="02" question="Can I try Ovelle without an account?" answer="Yes. Choose Continue as a guest during desktop setup to open a workspace on your device. Guest records stay on that device."/><FAQRow number="03" question="Why should I choose you?" answer="Ovelle brings volunteer coordination and follow-up together in one desktop workspace for Mac and Windows."/></section>
    <section id="download" tabIndex={-1} className="home-download"><div className="home-download-options"><LoadingBoundary loading={loading} label="Loading available desktop downloads"><DeviceAwareDownloadCTA releases={releases.filter(release => release.available)}/></LoadingBoundary>{!loading && !releases.some(release => release.available) && <p role="status" className="home-release-note">{releaseError ? "Downloads are temporarily unavailable. Please try again later." : "No desktop builds are available yet."}</p>}</div><EmailDownloadLink className="home-download-mobile" onSend={emailSender ?? (async email => { const response = await fetch("/api/v1/download-email", { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email }) }); if (!response.ok || !(await response.json()).sent) throw new Error('Email delivery unavailable'); })}/>{downloadExtra}</section>
    </main>
    <SiteFooter homeHref="#home" tideMotion="static" groups={[footerProduct, footerResources(desktop, additionalFooterLinks)]}/>
  </div></OvelleProvider>;
}
