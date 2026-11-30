import { useEffect, useRef, useState } from "react";
import { Button, EmptyState, Field, LaunchView, LoadingBoundary, glassVariables, useOvelleSettings } from "@ovelle/ui";
import ScheduleEditor from "./ScheduleEditor";
import ReadinessEvidence from "./ReadinessEvidence";
import ReadinessIntake from "./ReadinessIntake";
import ReadinessAssignment from "./ReadinessAssignment";
import HoursSubmission from "./HoursSubmission";
import OrganizationSetup from "./OrganizationSetup";
import VolunteerSetup from "./VolunteerSetup";
import { endOfWeek, ScheduleWeek, startOfWeek } from "./ScheduleWeek";
import { workspaceRoute, WorkspaceRail } from "./WorkspaceNavigation";
import type { WorkspaceView } from "./WorkspaceNavigation";
import { useDesktopLaunch } from "./desktop-launch";
import "./workspace.css";

declare const __OVELLE_ONBOARDING_PREVIEW__: boolean;

type Bridge = {
  status: () => Promise<{ signedIn: boolean; guest?: boolean; guestAvailable?: boolean }>;
  signIn: (intent?: 'create') => Promise<{ signedIn: boolean }>;
  enterGuest: () => Promise<{ signedIn: boolean; guest: boolean }>;
  signOut: () => Promise<{ revoked: boolean; localCleared: boolean }>;
  request: (input: unknown) => Promise<unknown>;
};
type Named = { id: string; name: string };
function storedScope(organizationId: string) {
  try {
    const value = JSON.parse(localStorage.getItem(`ovelle:scope:${organizationId}`) ?? 'null') as { programId?: unknown; locationId?: unknown } | null;
    return typeof value?.programId === 'string' && typeof value.locationId === 'string' ? { organizationId, programId: value.programId, locationId: value.locationId } : null;
  } catch { return null; }
}
function rememberScope(organizationId: string, programId: string, locationId: string) {
  try { localStorage.setItem(`ovelle:scope:${organizationId}`, JSON.stringify({ programId, locationId })); } catch { /* Scope can still be selected manually. */ }
}
type Shift = {
  id: string;
  title: string;
  startsAt: number;
  endsAt: number;
  assigned: number;
  capacity: number;
  held: number;
  status: string;
};
type Case = {
  occurrenceId: string;
  roleId: string;
  personId: string;
  name: string;
  role: string;
  title: string;
  state: string;
  latestDecisionId: string | null;
};
type RosterPerson = {
  assignmentId: string;
  name: string;
  role: string;
  readiness: string;
  presence: string;
};
type Criterion = {
  id: string;
  evidenceId: string | null;
  name: string;
  state: string | null;
  validUntil: number | null;
  note: string | null;
};
type Hours = {
  id: string;
  name: string;
  title: string;
  state: string;
  startAt: number;
  endAt: number;
  breakMinutes: number;
  checkedInAt: number | null;
  checkedOutAt: number | null;
};
type WaitlistEntry = {
  id: string;
  name: string;
  role: string;
  readiness: string | null;
  state: "waiting" | "offered" | "assigned" | "withdrawn";
  offerId: string | null;
  offerExpiresAt: number | null;
};
type Volunteer = { id: string; displayName: string };

declare global {
  interface Window {
    ovelleWorkflow?: Bridge;
  }
}
const message = (error: unknown) =>
  error instanceof Error
    ? error.message
    : "Could not reach the workflow service";
const displayTime = (value: number | null) =>
  value === null ? "Not recorded" : new Date(value).toLocaleString();

const emptyWorkspaceTitle: Partial<Record<WorkspaceView, string>> = {
  directory: "No volunteers yet",
  intake: "No application forms",
  duplicates: "No duplicates to review",
  schedule: "No shifts scheduled",
  opportunities: "No opportunities yet",
  groups: "No group bookings",
  roster: "No shift selected",
  coverage: "No shift selected",
  readiness: "No readiness cases",
  hours: "No submitted hours",
  "follow-up": "No hours need follow-up",
  recognition: "No recognition records",
  giving: "No gifts yet",
  "payment-issues": "No payment issues",
  "giving-page": "No giving page",
  "donor-portal": "No donor records",
  administration: "Organization settings",
  access: "No access changes to review",
  "data-operations": "No imports or exports",
  "form-templates": "No form templates",
  "role-requirements": "No role requirements",
  imports: "No import batches",
  reports: "No reports",
};

/** Live data is always fetched through the fixed, main-process native bridge. */
export default function LiveWorkspace({ demo }: {
  demo?: { request: Bridge['request']; scope: { organizationId: string; programId: string; locationId: string } }
} = {}) {
  const demoMode = !!demo;
  const api = demoMode ? null : window.ovelleWorkflow;
  const workflowRequest = demo?.request ?? api?.request;
  const demoHeading = useRef<HTMLHeadingElement>(null);
  const { glassFrost, reduceTransparency, reduceMotion } = useOvelleSettings();
  const [entryDraftOpen, setEntryDraftOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const previewButton = useRef<HTMLButtonElement>(null);
  const closePreview = () => {
    setPreviewOpen(false);
    requestAnimationFrame(() => previewButton.current?.focus());
  };
  const [bridgeAvailable, setBridgeAvailable] = useState<boolean | null>(demoMode || null);
  const [signedIn, setSignedIn] = useState(demoMode),
    [mutating, setMutating] = useState(false),
    [loading, setLoading] = useState(false),
    [error, setError] = useState("");
  const [guest, setGuest] = useState(false);
  const [guestAvailable, setGuestAvailable] = useState(false);
  const [newProgram, setNewProgram] = useState('');
  const pendingProgram = useRef<{ organizationId: string; name: string; key: string } | null>(null);
  const [scopeRevision, setScopeRevision] = useState(0);
  const busy = mutating || loading;
  const [organizationState, setOrganizationState] = useState<"loading" | "ready" | "error">("loading");
  const startupReady = !api || bridgeAvailable === false ||
    (bridgeAvailable === true && (!signedIn || organizationState !== "loading"));
  const { phase: launchPhase, holding: holdingLaunch, overlay: launchOverlay } = useDesktopLaunch(startupReady, reduceMotion, demoMode);
  const [organizationRevision, setOrganizationRevision] = useState(0);
  const [organizations, setOrganizations] = useState<Named[]>([]),
    [programs, setPrograms] = useState<Named[]>([]),
    [locations, setLocations] = useState<Named[]>([]);
  const [org, setOrg] = useState(""),
    [program, setProgram] = useState(""),
    [location, setLocation] = useState("");
  const initialScope = useRef<{ organizationId: string; programId: string; locationId: string } | null>(demo?.scope ?? null);
  const [onboardingEvent, setOnboardingEvent] = useState<{ id: string; title: string; address: string; description: string; banner: string | null } | null>(null);
  const [screen, setScreen] = useState<WorkspaceView>("today"),
    [shift, setShift] = useState(""),
    [selectedShift, setSelectedShift] = useState<Shift | null>(null),
    [draft, setDraft] = useState<Shift | null>(null);
  const [volunteers, setVolunteers] = useState<Volunteer[]>([]);
  const [addingVolunteer, setAddingVolunteer] = useState(false);
  const [addingShift, setAddingShift] = useState(false);
  const [scheduleView, setScheduleView] = useState<"week" | "agenda">("week");
  const [week, setWeek] = useState(() => startOfWeek());
  const [todayWork, setTodayWork] = useState<{ shifts: Shift[]; volunteers: Volunteer[]; pending: number; incomplete: boolean } | null>(null);
  const [shifts, setShifts] = useState<Shift[]>([]),
    [cases, setCases] = useState<Case[]>([]),
    [roster, setRoster] = useState<RosterPerson[]>([]),
    [hours, setHours] = useState<Hours[]>([]),
    [waitlist, setWaitlist] = useState<WaitlistEntry[]>([]);
  const [cursor, setCursor] = useState<string | null>(null),
    [selected, setSelected] = useState<Hours | null>(null),
    [reason, setReason] = useState("");
  const [revision, setRevision] = useState(0);
  const [locationName, setLocationName] = useState("");
  const [locationPending, setLocationPending] = useState(false);
  const locationInFlight = useRef(false);
  const locationCommand = useRef<{ organizationId: string; name: string; key: string } | null>(null);
  const [hoursPerson, setHoursPerson] = useState<RosterPerson | null>(null);
  const [offerEntry, setOfferEntry] = useState<WaitlistEntry | null>(null);
  const [offerDeadline, setOfferDeadline] = useState("");
  const [offerNote, setOfferNote] = useState("");
  const [offerConfirmation, setOfferConfirmation] = useState(false);
  const [selectedCase, setSelectedCase] = useState<Case | null>(null);
  const [criteria, setCriteria] = useState<Criterion[] | null>(null);
  const [evidenceCriterion, setEvidenceCriterion] = useState<Criterion | null>(null);
  const [criteriaComplete, setCriteriaComplete] = useState(false);
  const [readinessNote, setReadinessNote] = useState("");
  const [readinessDecision, setReadinessDecision] = useState<
    "ready" | "blocked" | null
  >(null);
  const [decisionId, setDecisionId] = useState<string | null | undefined>(
    undefined,
  );
  const [confirmation, setConfirmation] = useState<
    "approve" | "clarify" | null
  >(null);
  const request = <T,>(input: unknown) => workflowRequest!(input) as Promise<T>;
  useEffect(() => {
    let active = true;
    if (api)
      api
        .status()
        .then((status) => {
          if (active) { setSignedIn(status.signedIn); setGuest(Boolean(status.guest)); setGuestAvailable(Boolean(status.guestAvailable)); setBridgeAvailable(true); }
        })
        .catch(() => { if (active) setBridgeAvailable(false); });
    return () => {
      active = false;
    };
  }, [api]);
  useEffect(() => {
    let active = true;
    if (!workflowRequest || !signedIn) return;
    setError("");
    setOrganizationState("loading");
    setOrganizations([]);
    request<{ organizations: Named[]; nextCursor: string | null }>({
      operation: "organizations",
    })
      .then((data) => {
        if (active) {
          setOrganizations(data.organizations);
          if (data.organizations.length === 1) setOrg(data.organizations[0].id);
          setOrganizationState("ready");
          if (data.nextCursor)
            setError("Only the first page of organizations is shown.");
        }
      })
      .catch((e) => {
        if (active) { setOrganizationState("error"); setError(message(e)); }
      });
    return () => {
      active = false;
    };
  }, [workflowRequest, signedIn, organizationRevision]);
  useEffect(() => {
    let active = true;
    setDecisionId(undefined);
    setConfirmation(null);
    if (!workflowRequest || !selected || !org || !program || !location) return;
    request<{ decisions: { id: string }[]; nextCursor: string | null }>({
      operation: "hoursHistory",
      organizationId: org,
      programId: program,
      locationId: location,
      submissionId: selected.id,
    })
      .then((data) => {
        if (!active) return;
        if (data.nextCursor) {
          setError(
            "This submission has more history than this view can safely review.",
          );
          return;
        }
        setDecisionId(data.decisions.at(-1)?.id ?? null);
      })
      .catch((e) => {
        if (active) setError(message(e));
      });
    return () => {
      active = false;
    };
  }, [workflowRequest, selected, org, program, location]);
  useEffect(() => {
    let active = true;
    setCriteria(null);
    setEvidenceCriterion(null);
    setCriteriaComplete(false);
    setReadinessDecision(null);
    if (!workflowRequest || !selectedCase || !org || !program || !location) return;
    request<{ criteria: Criterion[]; truncated: boolean }>({
      operation: "criterionEvidence",
      organizationId: org,
      programId: program,
      locationId: location,
      occurrenceId: selectedCase.occurrenceId,
      roleId: selectedCase.roleId,
      personId: selectedCase.personId,
    })
      .then((data) => {
        if (active) {
          setCriteria(data.criteria);
          setCriteriaComplete(!data.truncated);
        }
      })
      .catch((e) => {
        if (active) setError(message(e));
      });
    return () => {
      active = false;
    };
  }, [workflowRequest, selectedCase, org, program, location]);
  useEffect(() => {
    let active = true;
    if (!demoMode && org && initialScope.current?.organizationId !== org) initialScope.current = storedScope(org);
    setPrograms([]);
    setLocations([]);
    setProgram("");
    setLocation("");
    if (!workflowRequest || !org) return;
    request<{ programs: Named[] }>({
      operation: "programs",
      organizationId: org,
    })
      .then((data) => {
        if (active) {
          setPrograms(data.programs);
          const preferred = initialScope.current?.organizationId === org ? initialScope.current.programId : '';
          if (data.programs.some(item => item.id === preferred)) setProgram(preferred);
          else if (data.programs.length === 1) setProgram(data.programs[0].id);
        }
      })
      .catch((e) => {
        if (active) setError(message(e));
      });
    return () => {
      active = false;
    };
  }, [workflowRequest, org, scopeRevision]);
  useEffect(() => {
    let active = true;
    setLocations([]);
    setLocation("");
    if (!workflowRequest || !org || !program) return;
    request<{ locations: Named[] }>({
      operation: "locations",
      organizationId: org,
      programId: program,
    })
      .then((data) => {
        if (active) {
          setLocations(data.locations);
          const preferred = initialScope.current?.organizationId === org && initialScope.current.programId === program ? initialScope.current.locationId : '';
          const chosen = data.locations.some(item => item.id === preferred) ? preferred : data.locations.length === 1 ? data.locations[0].id : '';
          if (chosen) { setLocation(chosen); if (!demoMode) rememberScope(org, program, chosen); }
          initialScope.current = null;
        }
      })
      .catch((e) => {
        if (active) setError(message(e));
      });
    return () => {
      active = false;
    };
  }, [workflowRequest, org, program]);
  useEffect(() => {
    let active = true;
    setOnboardingEvent(null);
    if (!workflowRequest || !org || !program || !location) return;
    request<{ events: { id: string; title: string; address: string; description: string; banner: string | null }[] }>({ operation: 'eventDrafts', organizationId: org, programId: program, locationId: location })
      .then(value => { if (active) setOnboardingEvent(value.events[0] ?? null); })
      .catch(error => { if (active) setError(message(error)); });
    return () => { active = false; };
  }, [workflowRequest, org, program, location, revision]);
  useEffect(() => {
    let active = true;
    setLoading(false);
    setCursor(null);
    setShifts([]);
    setVolunteers([]);
    setCases([]);
    setRoster([]);
    setHoursPerson(null);
    setHours([]);
    setWaitlist([]);
    setOfferEntry(null);
    setOfferConfirmation(false);
    setSelected(null);
    setSelectedCase(null);
    if (
      !["schedule", "opportunities", "directory", "readiness", "roster", "coverage", "hours"].includes(screen) ||
      !workflowRequest ||
      !org ||
      !program ||
      !location ||
      ((screen === "roster" || screen === "coverage") && !shift)
    )
      return;
    const scope = {
      organizationId: org,
      programId: program,
      locationId: location,
    };
    const now = Date.now();
    const input =
      (screen === "schedule" || screen === "opportunities")
        ? {
            operation: "schedule",
            ...scope,
            from: screen === "schedule" && scheduleView === "week" ? week.getTime() : now - 30 * 86400000,
            until: screen === "schedule" && scheduleView === "week" ? endOfWeek(week).getTime() : now + 90 * 86400000,
          }
        : screen === "roster" || screen === "coverage"
          ? {
              operation: screen === "coverage" ? "waitlist" : "roster",
              ...scope,
              occurrenceId: shift,
            }
          : { operation: screen === "directory" ? "volunteers" : screen, ...scope };
    setLoading(true);
    setError("");
    request<Record<string, unknown>>(input)
      .then((data) => {
        if (!active) return;
        setCursor(typeof data.nextCursor === "string" ? data.nextCursor : null);
        if (screen === "schedule" || screen === "opportunities") setShifts(data.occurrences as Shift[]);
        else if (screen === "directory") setVolunteers(data.volunteers as Volunteer[]);
        else if (screen === "readiness") setCases(data.cases as Case[]);
        else if (screen === "roster")
          setRoster(data.volunteers as RosterPerson[]);
        else if (screen === "coverage")
          setWaitlist(data.entries as WaitlistEntry[]);
        else setHours(data.submissions as Hours[]);
      })
      .catch((e) => {
        if (active) setError(message(e));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [workflowRequest, org, program, location, screen, shift, revision, scheduleView, week]);
  useEffect(() => {
    setTodayWork(null);
    if (!workflowRequest || screen !== "today" || !org || !program || !location) return;
    let active = true;
    const scope = { organizationId: org, programId: program, locationId: location };
    const now = Date.now();
    void Promise.allSettled([
      request<{ occurrences: Shift[] }>({ operation: "schedule", ...scope, from: now, until: now + 90 * 86400000 }),
      request<{ submissions: Hours[] }>({ operation: "hours", ...scope }),
      demoMode ? request<{ volunteers: Volunteer[] }>({ operation: "volunteers", ...scope }) : null,
    ]).then(([schedule, submissions, people]) => {
      if (!active) return;
      const upcoming = schedule.status === "fulfilled"
        ? schedule.value.occurrences.filter(item => item.status === "published" && item.endsAt >= now)
        : [];
      const pending = submissions.status === "fulfilled" ? submissions.value.submissions.filter(item => item.state === "pending").length : 0;
      setTodayWork({
        shifts: upcoming, pending, volunteers: people.status === "fulfilled" ? people.value?.volunteers ?? [] : [],
        incomplete: schedule.status === "rejected" || submissions.status === "rejected" || people.status === "rejected",
      });
    });
    return () => { active = false; };
  }, [workflowRequest, screen, org, program, location, revision, demoMode]);

  const createLocation = async () => {
    if (!workflowRequest || !org || !locationName.trim() || locationInFlight.current) return;
    locationInFlight.current = true;
    // A lost response may have committed. Keep the same command for retries.
    const command = locationCommand.current ?? { organizationId: org, name: locationName.trim(), key: crypto.randomUUID() };
    locationCommand.current = command;
    setLocationPending(true);
    setMutating(true);
    setError("");
    try {
      const created = await request<Named>({ operation: "createLocation", organizationId: command.organizationId, name: command.name, idempotencyKey: command.key });
      if (!created || typeof created.id !== "string" || typeof created.name !== "string") throw new Error("Location creation could not be confirmed.");
      setLocations(items => [...items, created]);
      setLocation(created.id);
      setLocationName("");
      locationCommand.current = null;
      setLocationPending(false);
    } catch {
      setError("Location creation could not be confirmed. Retry the same request to avoid a duplicate.");
    } finally { locationInFlight.current = false; setMutating(false); }
  };
  const signIn = async (intent?: 'create') => {
    if (!api) return;
    setMutating(true);
    setError("");
    try {
      setEntryDraftOpen(true);
      const result = await api.signIn(intent);
      if (result.signedIn) { setGuest(false); setSignedIn(true); }
      else setError("Account sign-in wasn’t completed. You can try again.");
    } catch (e) {
      setError(message(e));
    } finally {
      setMutating(false);
    }
  };
  const signOut = async () => {
    if (!api) return;
    setMutating(true);
    try {
      const result = await api.signOut();
      setSignedIn(false);
      setGuest(false);
      if (guest) setGuestAvailable(true);
      setEntryDraftOpen(false);
      setScreen("today");
      setOrganizations([]);
      setOrganizationState("loading");
      setOrg("");
      if (!result.revoked || !result.localCleared)
        setError(
          "Sign-out could not be fully confirmed. Check your connection and account sessions.",
        );
    } catch (e) {
      setError(message(e));
    } finally {
      setMutating(false);
    }
  };
  const action = async (operation: string, fields: Record<string, unknown>) => {
    if (!workflowRequest) return;
    setMutating(true);
    setError("");
    try {
      await workflowRequest({
        operation,
        organizationId: org,
        programId: program,
        locationId: location,
        ...fields,
        idempotencyKey: crypto.randomUUID(),
      });
      setRevision((v) => v + 1);
    } catch (e) {
      setError(message(e));
    } finally {
      setMutating(false);
    }
  };
  const settingUp = bridgeAvailable && (!signedIn ||
    (organizationState === "ready" ? organizations.length === 0 : entryDraftOpen));
  const hasWorkspace = signedIn && bridgeAvailable && organizationState === "ready" && organizations.length > 0 && !previewOpen;
  const { page, config: { label, views }, tab, record, destinations } = workspaceRoute(screen);
  const organization = organizations.find(item => item.id === org);
  const needsScope = ["schedule", "opportunities", "directory", "readiness", "roster", "coverage", "hours"].includes(screen);
  const scoped = Boolean(org && program && location);
  const navigate = (view: WorkspaceView) => {
    if (view === screen) return;
    setAddingVolunteer(false);
    setAddingShift(false);
    setDraft(null);
    setError("");
    setScreen(view);
  };

  const openShift = (item: Shift, destination: "roster" | "coverage" = "roster") => {
    setShift(item.id);
    setSelectedShift(item);
    navigate(destination);
  };

  useEffect(() => {
    if (demoMode && hasWorkspace) {
      window.scrollTo({ top: 0, behavior: 'instant' });
      demoHeading.current?.focus({ preventScroll: true });
    }
  }, [demoMode, hasWorkspace]);
  const nextShift = todayWork?.shifts[0];
  const handoffInProgress = launchPhase === "fading";
  const workspace = holdingLaunch ? null : (
    <div className="workflow-app" data-fbla-demo={demoMode || undefined} data-workspace={hasWorkspace || undefined} data-organization-setup={settingUp || previewOpen || undefined}
      inert={handoffInProgress || undefined} aria-hidden={handoffInProgress || undefined}
      data-dev-update-safe={!handoffInProgress && !busy && !error && !addingShift && !addingVolunteer && !locationPending && !pendingProgram.current && ((hasWorkspace && screen === "today") || settingUp || (previewOpen && screen === "today")) ? "true" : "false"}>
      <header className="workflow-topbar" data-ovelle-theme={settingUp || previewOpen ? "light" : undefined}
        style={settingUp || previewOpen ? glassVariables(glassFrost) : undefined}
        data-reduce-transparency={reduceTransparency || undefined}>
        {hasWorkspace && organization
          ? <strong className="workspace-organization" title={organization.name}>{organization.name}</strong>
          : <strong className="workflow-brand">ovelle</strong>}
        {!demoMode && __OVELLE_ONBOARDING_PREVIEW__ && !settingUp && (
          <button type="button" className="text-action" ref={previewButton} disabled={!previewOpen && busy}
            onClick={previewOpen ? closePreview : () => setPreviewOpen(true)}>
            {previewOpen ? "Exit preview" : "Preview onboarding"}
          </button>
        )}
        {settingUp && !signedIn && !previewOpen && <button type="button" className="text-action"
          disabled={busy} onClick={() => void signIn()}>Sign in to an existing account</button>}
        {demoMode && <span className="fbla-tag">FBLA demo · Sample data</span>}
        {!demoMode && signedIn && !previewOpen && (
          <button className="text-action" disabled={busy} onClick={signOut}>
            {guest ? 'Exit guest workspace' : 'Sign out'}
          </button>
        )}
      </header>
      {previewOpen ? (
        <OrganizationSetup key="preview" mode="preview" onFinish={closePreview} />
      ) : settingUp ? (
        <OrganizationSetup key="setup" mode="setup" focusEnabled={!handoffInProgress} request={workflowRequest!} guestAvailable={guestAvailable} startGuest={async () => { await api!.enterGuest() }} onBusyChange={setMutating}
          access={!signedIn ? { kind: "signed-out", busy, error, continueToAccount: () => void signIn("create") }
            : organizationState === "error" ? { kind: "unavailable", error, retry: () => setOrganizationRevision(v => v + 1) }
            : organizationState === "loading" ? { kind: "checking" }
            : { kind: "ready" }}
          onCreated={(created, isGuest) => {
          if (isGuest) { setGuest(true); setSignedIn(true); setOrganizationState('ready'); }
          if (created.initialScope) initialScope.current = { organizationId: created.id, ...created.initialScope };
          setEntryDraftOpen(false);
          setOrganizations([created]);
          setOrg(created.id);
          setScreen("today");
        }} />
      ) : <div className={hasWorkspace ? "workspace-layout" : undefined}>
        {hasWorkspace && <WorkspaceRail page={page} onNavigate={navigate} disabled={busy} />}
        <main className={hasWorkspace ? "workflow-main workspace-content" : "workflow-main"}>
          {!hasWorkspace && <div className="workflow-heading"><h1>Workspace</h1></div>}
        {!workflowRequest || bridgeAvailable === false ? (
          <section className="workflow-card">
            <h2>Native connection unavailable</h2>
            <p>
              Ovelle couldn’t open your workspace. Check your connection and
              application data, then reopen the app.
            </p>
          </section>
        ) : bridgeAvailable === null ? (
          <p>Checking native connection…</p>
        ) : organizationState !== "ready" ? (
          <LoadingBoundary loading={organizationState === "loading"} label="Loading organizations">
            <section className="workflow-card">
              <h2>Your organizations</h2>
              {organizationState === "loading" ? <p role="status">Loading organizations…</p> : (
                <>
                  <p>The workspace list couldn’t be loaded.</p>
                  <Button onClick={() => setOrganizationRevision(v => v + 1)}>Refresh organizations</Button>
                </>
              )}
            </section>
          </LoadingBoundary>
        ) : (
          <>
            <div className="workspace-page-heading">
              <h1 ref={demoMode ? demoHeading : undefined} tabIndex={demoMode ? -1 : undefined}>{label}</h1>
              {(screen === "schedule" || screen === "opportunities") && scoped && <Button className="workspace-action" size="compact" disabled={busy}
                aria-expanded={addingShift || Boolean(draft)} onClick={() => { setAddingShift(!(addingShift || draft)); setDraft(null); }}>
                {addingShift || draft ? "Close shift editor" : "New shift"}
              </Button>}
              {screen === "directory" && scoped && <Button className="workspace-action" size="compact" disabled={busy}
                aria-expanded={addingVolunteer} onClick={() => setAddingVolunteer(value => !value)}>
                {addingVolunteer ? "Close new volunteer" : "New volunteer"}
              </Button>}
            </div>
            {screen === 'today' && org && programs.length === 0 && <section className="workflow-card"><h2>Set up a program</h2><p>Add a program when you’re ready to organize an event.</p><Button variant="secondary" onClick={() => navigate('schedule')}>Add a program</Button></section>}
            {onboardingEvent && (screen === 'today' || screen === 'schedule' || screen === 'opportunities') && <section className="workflow-card onboarding-event-card">
              {onboardingEvent.banner && <img src={onboardingEvent.banner} alt="" />}
              <div><p>Event draft · Add a date and time to schedule</p><h2>{onboardingEvent.title}</h2><p>{onboardingEvent.address}</p>{onboardingEvent.description && <p>{onboardingEvent.description}</p>}<Button variant="secondary" onClick={() => { navigate('schedule'); setAddingShift(true); }}>Add date and time</Button></div>
            </section>}
            {views.length > 1 && <nav className="workflow-tabs workspace-tabs" aria-label={`${label} views`}>
              {views.map(([view, title]) => (
                <button type="button" key={view} aria-current={tab === view ? "page" : undefined}
                  disabled={busy} onClick={() => navigate(view)}>{title}</button>
              ))}
            </nav>}
            {(needsScope || organizations.length > 1) && <details className="workspace-scope" open={!scoped || undefined}>
              <summary>{organization ? "Workspace scope" : "Choose organization"}</summary>
            <section className="workflow-card live-selectors">
              <label>
                Organization
                <select
                  value={org}
                  disabled={busy || locationPending || !!pendingProgram.current}
                  onChange={(e) => {
                    setOrg(e.target.value);
                    setProgram("");
                    setLocation("");
                    setShift("");
                    setSelectedShift(null);
                    setDraft(null);
                  }}
                >
                  <option value="">Choose organization</option>
                  {organizations.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
              {programs.length === 0 && org && <div>
                <label>Program title <input value={newProgram} maxLength={120} disabled={busy || !!pendingProgram.current} onChange={event => setNewProgram(event.target.value)} /></label>
                <Button disabled={busy || !newProgram.trim()} onClick={async () => {
                  setMutating(true); setError('');
                  const command = pendingProgram.current ?? { organizationId: org, name: newProgram.trim(), key: crypto.randomUUID() };
                  pendingProgram.current = command;
                  try {
                    await request({ operation: 'createProgram', organizationId: command.organizationId, name: command.name, idempotencyKey: command.key });
                    pendingProgram.current = null;
                    setNewProgram(''); setScopeRevision(value => value + 1);
                  } catch (error) { setError(message(error)); } finally { setMutating(false); }
                }}>{pendingProgram.current ? 'Retry adding program' : 'Add program'}</Button>
              </div>}
              <label>
                Program
                <select
                  value={program}
                  disabled={!org || busy || locationPending}
                  onChange={(e) => {
                    setProgram(e.target.value);
                    setLocation("");
                    setShift("");
                    setSelectedShift(null);
                    setDraft(null);
                  }}
                >
                  <option value="">Choose program</option>
                  {programs.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Location
                <select
                  value={location}
                  disabled={!program || busy}
                  onChange={(e) => {
                    setLocation(e.target.value);
                    if (!demoMode && e.target.value) rememberScope(org, program, e.target.value);
                    setShift("");
                    setSelectedShift(null);
                    setDraft(null);
                  }}
                >
                  <option value="">Choose location</option>
                  {locations.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
              {org && program && locations.length === 0 && <div>
                <p>Add a service location to schedule volunteer work. This can be different from your home office.</p>
                <Field label="Service location name" value={locationName} maxLength={120} material="solid"
                  disabled={busy || locationPending} onChange={event => setLocationName(event.target.value)} />
                <Button size="compact" disabled={busy || !locationName.trim()} onClick={() => void createLocation()}>
                  {locationPending ? "Retry adding location" : "Add location"}
                </Button>
              </div>}
            </section>
            </details>}
            {screen === "today" && <LoadingBoundary loading={demoMode && scoped && !todayWork} label="Loading sample workspace">
              <div className="workspace-today">
              <EmptyState className="workspace-empty workspace-next-shift" material="solid" align="start" title={demoMode ? "Upcoming shifts" : "Next shift"}>
                {demoMode && todayWork?.shifts.length ? <ul className="fbla-shifts">
                  {todayWork.shifts.slice(0, 3).map(item => <li key={item.id}>
                    <button type="button" className="workspace-link" onClick={() => openShift(item)}>{item.title}</button>
                    <span>{item.assigned} / {item.capacity} filled</span>
                  </li>)}
                </ul> : nextShift ? <button type="button" className="workspace-link" onClick={() => openShift(nextShift)}>{nextShift.title}</button> : <>
                  {scoped && !todayWork ? "Checking for upcoming shifts…" : todayWork?.incomplete ? "Some workspace data is unavailable." : "No shifts to show."}
                  {" "}<button type="button" className="workspace-link" onClick={() => navigate("schedule")}>Open Schedule</button>
                </>}
              </EmptyState>
              <EmptyState className="workspace-empty" material="solid" align="start" title="Needs attention">
                {todayWork?.pending ? <button type="button" className="workspace-link" onClick={() => navigate("hours")}>{demoMode ? `${todayWork.pending} ${todayWork.pending === 1 ? "submission" : "submissions"} to review` : "Review submitted hours"}</button>
                  : scoped && !todayWork ? "Checking for submitted hours…" : todayWork?.incomplete ? "Some workspace data is unavailable." : "There’s nothing to review right now."}
              </EmptyState>
              <EmptyState className="workspace-empty workspace-giving" material="solid" align="start" title={demoMode ? "Volunteer directory" : "Giving"}>
                {demoMode ? <>
                  <ul className="fbla-shifts">{todayWork?.volunteers.slice(0, 3).map(person => <li key={person.id}>{person.displayName}</li>)}</ul>
                  <button type="button" className="workspace-link" onClick={() => navigate("directory")}>Open directory</button>
                </> : <>No gifts to show. <button type="button" className="workspace-link" onClick={() => navigate("giving")}>Open Giving</button></>}
              </EmptyState>
              <EmptyState className="workspace-empty" material="solid" align="start" title="Shift coverage">
                {nextShift
                  ? <>{nextShift.assigned} of {nextShift.capacity} places filled.{" "}
                    <button type="button" className="workspace-link" onClick={() => { openShift(nextShift, "coverage"); }}>Review coverage</button></>
                  : "No upcoming shifts to staff."}
              </EmptyState>
              </div>
            </LoadingBoundary>}
            {!needsScope && screen !== "today" && (
              <>
                {record && <div className="workspace-record-heading">
                  <button type="button" className="workspace-link" onClick={() => navigate(record[2])}>
                    Back to {views.find(([id]) => id === record[2])?.[1]}
                  </button>
                  <h2>{record[1]}</h2>
                </div>}
                <EmptyState className="workspace-empty" material="solid" align="start"
                  title={emptyWorkspaceTitle[screen] ?? label}
                  action={destinations.length ? <div className="workspace-destinations">
                    {destinations.map(([id, title]) => <Button key={id} className="workspace-action" size="compact"
                      variant="secondary" onClick={() => navigate(id)}>{title}</Button>)}
                  </div> : undefined} />
              </>
            )}
            {needsScope && (!scoped ? (
              <EmptyState className="workspace-empty" material="solid" align="start" title={emptyWorkspaceTitle[screen] ?? "No records to show"}>
                Choose a program and location in Workspace scope to continue.
              </EmptyState>
            ) : (
              <LoadingBoundary loading={busy} label="Loading workflow">
                <section className="workflow-card">
                  {screen === "directory" && (
                    <>
                      {addingVolunteer && <VolunteerSetup key={`${org}:${program}:${location}`} request={workflowRequest!}
                        scope={{ organizationId: org, programId: program, locationId: location }}
                        onCreated={() => { setAddingVolunteer(false); setRevision(value => value + 1); }} onBusyChange={setMutating} />}
                      {volunteers.length ? <ul className="workspace-directory" aria-label="Volunteer directory">
                        {volunteers.map(person => <li key={person.id}>{person.displayName}</li>)}
                      </ul> : <EmptyState material="solid" align="start" title="No volunteers yet" />}
                    </>
                  )}
                  {(screen === "schedule" || screen === "opportunities") && (
                    <>
                      {screen === "schedule" && <nav className="workspace-view-switch" aria-label="Calendar display">
                        <Button className="workspace-action" size="compact" variant={scheduleView === "week" ? "secondary" : "quiet"}
                          aria-pressed={scheduleView === "week"} onClick={() => setScheduleView("week")}>Week</Button>
                        <Button className="workspace-action" size="compact" variant={scheduleView === "agenda" ? "secondary" : "quiet"}
                          aria-pressed={scheduleView === "agenda"} onClick={() => setScheduleView("agenda")}>Agenda</Button>
                      </nav>}
                      {(addingShift || draft) && <ScheduleEditor key={`${org}:${program}:${location}`} request={workflowRequest!} scope={{ organizationId: org, programId: program, locationId: location }} draft={draft} onboardingEvent={addingShift ? onboardingEvent : null} refresh={() => setRevision(v => v + 1)} onPublished={() => { setDraft(null); setAddingShift(false); }} onBusyChange={setMutating} />}
                      {screen === "schedule" && scheduleView === "week" ? (
                        <ScheduleWeek week={week} entries={shifts} onWeekChange={setWeek}
                          onOpen={item => { if (item.status === "draft") setDraft(item); else openShift(item); }} />
                      ) : shifts.length === 0 ? (
                        <EmptyState material="solid" align="start" title={screen === "schedule" ? "No shifts scheduled" : "No opportunities yet"} />
                      ) : (
                        shifts.map((item) => (
                          <button
                            className="row-button"
                            key={item.id}
                            onClick={() => {
                              if (item.status === "draft") { setDraft(item); return; }
                              openShift(item, "roster");
                            }}
                          >
                            <strong>{item.title}</strong>
                            <span>{displayTime(item.startsAt)}</span>
                            <span>
                              {item.assigned}/{item.capacity} assigned ·{" "}
                              {item.held} held
                            </span>
                            <span>{item.status === "draft" ? "Set up draft" : "Open roster"}</span>
                          </button>
                        ))
                      )}
                    </>
                  )}
                  {screen === "readiness" && (
                    <>
                      {shift ? <ReadinessIntake key={`${org}:${program}:${location}:${shift}`} request={workflowRequest!} scope={{organizationId: org, programId: program, locationId: location}} occurrenceId={shift} onOpened={() => setRevision(v => v + 1)} onBusyChange={setMutating} /> : <p>Select an occurrence from Schedule to start a new review.</p>}
                      {cases.length === 0 ? (
                        <EmptyState material="solid" align="start" title="No readiness cases" />
                      ) : (
                        cases.map((item) => (
                          <button
                            className="row-button"
                            key={`${item.occurrenceId}:${item.roleId}:${item.personId}`}
                            aria-pressed={selectedCase === item}
                            onClick={() => {
                              setSelectedCase(item);
                              setReadinessNote("");
                            }}
                          >
                            <strong>{item.name}</strong>
                            <span>
                              {item.title} · {item.role}
                            </span>
                            <span>{item.state}</span>
                          </button>
                        ))
                      )}
                      {selectedCase && (
                        <div className="live-review">
                          <h2>Review {selectedCase.name}</h2>
                          <p>
                            {selectedCase.title} · {selectedCase.role}
                          </p>
                          {criteria === null ? (
                            <p>Loading requirements…</p>
                          ) : criteria.length === 0 ? (
                            <p>No role requirements are configured.</p>
                          ) : (
                            criteria.map((item) => (
                              <div key={item.id}>
                                <p><strong>{item.name}:</strong>{" "}
                                  {item.state ?? "No evidence"}
                                  {item.validUntil !== null ? ` · valid until ${displayTime(item.validUntil)}` : ""}
                                  {item.note ? ` · ${item.note}` : ""}
                                </p>
                                <Button variant="secondary" size="compact" onClick={() => setEvidenceCriterion(item)}>Record evidence for {item.name}</Button>
                              </div>
                            ))
                          )}
                          {evidenceCriterion && <ReadinessEvidence key={`${selectedCase.personId}:${evidenceCriterion.id}`} request={workflowRequest!} identity={{ organizationId: org, programId: program, locationId: location, occurrenceId: selectedCase.occurrenceId, roleId: selectedCase.roleId, personId: selectedCase.personId }} criterion={evidenceCriterion} onRecorded={() => { setEvidenceCriterion(null); setRevision(v => v + 1) }} onCancel={() => setEvidenceCriterion(null)} onBusyChange={setMutating} />}
                          {criteria !== null && !criteriaComplete && (
                            <p>
                              More requirements exist than this view can safely
                              show.
                            </p>
                          )}
                          {selectedCase.state === "ready" && <ReadinessAssignment key={`${selectedCase.occurrenceId}:${selectedCase.roleId}:${selectedCase.personId}`} request={workflowRequest!} identity={{organizationId: org, programId: program, locationId: location, occurrenceId: selectedCase.occurrenceId, roleId: selectedCase.roleId, personId: selectedCase.personId}} name={selectedCase.name} onAssigned={() => { setShift(selectedCase.occurrenceId); setSelectedShift(previous => previous?.id === selectedCase.occurrenceId ? previous : null); setScreen("roster"); setRevision(v => v + 1) }} onBusyChange={setMutating} />}
                          <p>
                            A ready decision does not override missing or
                            expired requirements.
                          </p>
                          <label>
                            Review note
                            <textarea
                              value={readinessNote}
                              onChange={(event) =>
                                setReadinessNote(event.target.value)
                              }
                            />
                          </label>
                          <div className="live-actions">
                            <Button
                              disabled={
                                busy ||
                                !criteriaComplete ||
                                !readinessNote.trim()
                              }
                              onClick={() => setReadinessDecision("ready")}
                            >
                              Review ready decision
                            </Button>
                            <Button
                              variant="secondary"
                              disabled={
                                busy ||
                                !criteriaComplete ||
                                !readinessNote.trim()
                              }
                              onClick={() => setReadinessDecision("blocked")}
                            >
                              Review blocked decision
                            </Button>
                          </div>
                          {readinessDecision && (
                            <div
                              className="workflow-card"
                              role="region"
                              aria-label="Confirm readiness decision"
                            >
                              <p>
                                Record {selectedCase.name} as{" "}
                                {readinessDecision} for {selectedCase.role}?
                              </p>
                              <div className="live-actions">
                                <Button
                                  disabled={busy}
                                  onClick={() => {
                                    const state = readinessDecision;
                                    setReadinessDecision(null);
                                    void action("decideReadiness", {
                                      occurrenceId: selectedCase.occurrenceId,
                                      roleId: selectedCase.roleId,
                                      personId: selectedCase.personId,
                                      state,
                                      evidenceNote: readinessNote.trim(),
                                      expectedDecisionId:
                                        selectedCase.latestDecisionId,
                                    });
                                  }}
                                >
                                  Confirm decision
                                </Button>
                                <Button
                                  variant="secondary"
                                  disabled={busy}
                                  onClick={() => setReadinessDecision(null)}
                                >
                                  Cancel
                                </Button>
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </>
                  )}
                  {screen === "roster" &&
                    (!shift ? (
                      <p>
                        Choose an occurrence from Schedule to open its roster.
                      </p>
                    ) : roster.length === 0 ? (
                      <p>No volunteers on this roster.</p>
                    ) : (
                      <>{roster.map((item) => (
                        <div className="table-row" key={item.assignmentId}>
                          <strong>{item.name}</strong>
                          <span>
                            {item.role} · {item.readiness}
                          </span>
                          <span>{item.presence.replace("_", " ")}</span>
                          {(item.presence === "expected" ||
                            item.presence === "on_site") && (
                            <Button
                              size="compact"
                              variant="secondary"
                              disabled={busy || (item.presence === "expected" && item.readiness !== "ready")}
                              onClick={() =>
                                action(
                                  item.presence === "expected"
                                    ? "checkIn"
                                    : "checkOut",
                                  { assignmentId: item.assignmentId },
                                )
                              }
                            >
                              {item.presence === "expected"
                                ? "Check in"
                                : "Check out"}
                            </Button>
                          )}
                          {item.presence === "departed" && <Button size="compact" variant="secondary" onClick={() => setHoursPerson(item)}>Submit hours</Button>}
                        </div>
                      ))}
                      {hoursPerson && <HoursSubmission key={hoursPerson.assignmentId} request={workflowRequest!} scope={{organizationId: org, programId: program, locationId: location}} assignmentId={hoursPerson.assignmentId} name={hoursPerson.name} onSubmitted={() => { setHoursPerson(null); setScreen("hours"); setRevision(v => v + 1) }} onCancel={() => setHoursPerson(null)} onBusyChange={setMutating} />}</>
                    ))}
                  {screen === "coverage" &&
                    (!shift ? (
                      <p>
                        Choose an occurrence from Schedule, then open Coverage.
                      </p>
                    ) : (
                      <>
                        {selectedShift && (
                          <p>
                            <strong>{selectedShift.title}</strong> · {selectedShift.assigned}/{selectedShift.capacity} assigned · {selectedShift.held} held when schedule was loaded. Refresh Schedule for current capacity.
                          </p>
                        )}
                        <p>
                          Waitlist offers hold a place until the deadline.
                          Contact volunteers separately; Ovelle does not send an
                          offer message.
                        </p>
                        {waitlist.length === 0 ? (
                          <p>No waitlist entries for this occurrence.</p>
                        ) : (
                          waitlist.map((item) => (
                            <div className="table-row" key={item.id}>
                              <strong>{item.name}</strong>
                              <span>
                                {item.role} · readiness:{" "}
                                {item.readiness ?? "not recorded"}
                              </span>
                              <span>
                                {item.state}
                                {item.offerExpiresAt
                                  ? ` until ${displayTime(item.offerExpiresAt)}`
                                  : ""}
                              </span>
                              {(item.state === "waiting" ||
                                (item.state === "offered" && item.offerId)) && (
                                <Button
                                  size="compact"
                                  variant="secondary"
                                  onClick={() => {
                                    setOfferEntry(item);
                                    setOfferDeadline("");
                                    setOfferNote("");
                                    setOfferConfirmation(false);
                                  }}
                                >
                                  {item.state === "waiting"
                                    ? "Prepare offer"
                                    : "Record acceptance"}
                                </Button>
                              )}
                            </div>
                          ))
                        )}
                        {offerEntry && (
                          <div className="workflow-card">
                            <h3>
                              {offerEntry.state === "waiting"
                                ? "Prepare offer"
                                : "Record acceptance"}
                              : {offerEntry.name}
                            </h3>
                            {offerEntry.state === "waiting" ? (
                              <>
                                <p>
                                  Contact the volunteer separately. Recording
                                  this offer holds capacity but does not send a
                                  message. The deadline must be within seven
                                  days and no later than the occurrence end.
                                </p>
                                <label>
                                  Offer deadline{" "}
                                  <input
                                    type="datetime-local"
                                    value={offerDeadline}
                                    onChange={(e) => {
                                      setOfferDeadline(e.target.value);
                                      setOfferConfirmation(false);
                                    }}
                                  />
                                </label>
                              </>
                            ) : (
                              <>
                                <p>
                                  Record acceptance only after the volunteer has
                                  agreed through another channel.
                                </p>
                                <label>
                                  Acceptance note{" "}
                                  <input
                                    value={offerNote}
                                    onChange={(e) => {
                                      setOfferNote(e.target.value);
                                      setOfferConfirmation(false);
                                    }}
                                  />
                                </label>
                              </>
                            )}
                            {!offerConfirmation ? (
                              <Button
                                disabled={
                                  busy ||
                                  (offerEntry.state === "waiting"
                                    ? !offerDeadline ||
                                      !Number.isFinite(
                                        new Date(offerDeadline).getTime(),
                                      ) ||
                                      new Date(offerDeadline).getTime() <=
                                        Date.now() ||
                                      new Date(offerDeadline).getTime() >
                                        Date.now() + 7 * 86400000
                                    : !offerNote.trim())
                                }
                                onClick={() => setOfferConfirmation(true)}
                              >
                                Review{" "}
                                {offerEntry.state === "waiting"
                                  ? "offer"
                                  : "acceptance"}
                              </Button>
                            ) : (
                              <>
                                <p>
                                  Confirm{" "}
                                  {offerEntry.state === "waiting"
                                    ? `an offer expiring ${displayTime(new Date(offerDeadline).getTime())}`
                                    : "the volunteer accepted this offer"}
                                  .
                                </p>
                                <Button
                                  disabled={busy}
                                  onClick={() =>
                                    void action(
                                      offerEntry.state === "waiting"
                                        ? "offerWaitlist"
                                        : "confirmOffer",
                                      offerEntry.state === "waiting"
                                        ? {
                                            waitlistId: offerEntry.id,
                                            expiresAt: new Date(
                                              offerDeadline,
                                            ).getTime(),
                                          }
                                        : {
                                            offerId: offerEntry.offerId,
                                            confirmationNote: offerNote.trim(),
                                          },
                                    )
                                  }
                                >
                                  Confirm{" "}
                                  {offerEntry.state === "waiting"
                                    ? "offer"
                                    : "acceptance"}
                                </Button>
                                <Button
                                  variant="secondary"
                                  disabled={busy}
                                  onClick={() => setOfferConfirmation(false)}
                                >
                                  Back
                                </Button>
                              </>
                            )}
                            <Button
                              variant="secondary"
                              disabled={busy}
                              onClick={() => setOfferEntry(null)}
                            >
                              Cancel
                            </Button>
                          </div>
                        )}
                      </>
                    ))}
                  {screen === "hours" && (
                    <>
                      {hours.length === 0 ? (
                        <EmptyState material="solid" align="start" title="No submitted hours" />
                      ) : (
                        hours.map((item) => (
                          <button
                            className="row-button"
                            key={item.id}
                            aria-pressed={selected?.id === item.id}
                            onClick={() => {
                              setSelected(item);
                              setReason("");
                            }}
                          >
                            <strong>{item.name}</strong>
                            <span>{item.title}</span>
                            <span>
                              {((item.endAt - item.startAt) / 60000 -
                                item.breakMinutes) /
                                60}{" "}
                              h
                            </span>
                            <span>{item.state}</span>
                          </button>
                        ))
                      )}
                      {selected && (
                        <div className="live-review">
                          <h2>Review {selected.name}</h2>
                          <p>
                            Attendance: {displayTime(selected.checkedInAt)} –{" "}
                            {displayTime(selected.checkedOutAt)}
                          </p>
                          <p>
                            Attendance is evidence and does not approve
                            submitted hours.
                          </p>
                          <label>
                            Reason or clarification
                            <textarea
                              value={reason}
                              onChange={(e) => setReason(e.target.value)}
                            />
                          </label>
                          <p>
                            Clarification is recorded for staff; this action
                            does not send a message.
                          </p>
                          <div className="live-actions">
                            <Button
                              disabled={
                                busy ||
                                selected.state !== "pending" ||
                                decisionId === undefined ||
                                !Number.isSafeInteger(
                                  (selected.endAt - selected.startAt) / 60000 -
                                    selected.breakMinutes,
                                ) ||
                                (selected.endAt - selected.startAt) / 60000 -
                                  selected.breakMinutes <
                                  1
                              }
                              onClick={() => setConfirmation("approve")}
                            >
                              Review approval
                            </Button>
                            <Button
                              variant="secondary"
                              disabled={
                                busy ||
                                selected.state !== "pending" ||
                                decisionId === undefined ||
                                !reason.trim()
                              }
                              onClick={() => setConfirmation("clarify")}
                            >
                              Review clarification
                            </Button>
                          </div>
                          {confirmation && (
                            <div
                              className="workflow-card"
                              role="region"
                              aria-label="Confirm hours decision"
                            >
                              <p>
                                {confirmation === "approve"
                                  ? `Approve ${(selected.endAt - selected.startAt) / 3600000 - selected.breakMinutes / 60} hours for ${selected.name}?`
                                  : `Record this clarification request for ${selected.name}? No message will be sent.`}
                              </p>
                              <div className="live-actions">
                                <Button
                                  disabled={busy}
                                  onClick={() => {
                                    const decision = confirmation;
                                    setConfirmation(null);
                                    void action("reviewHours", {
                                      submissionId: selected.id,
                                      decision,
                                      approvedMinutes:
                                        decision === "approve"
                                          ? (selected.endAt -
                                              selected.startAt) /
                                              60000 -
                                            selected.breakMinutes
                                          : null,
                                      reason:
                                        decision === "approve"
                                          ? null
                                          : reason.trim(),
                                      expectedDecisionId: decisionId,
                                    });
                                  }}
                                >
                                  Confirm{" "}
                                  {confirmation === "approve"
                                    ? "approval"
                                    : "request"}
                                </Button>
                                <Button
                                  variant="secondary"
                                  disabled={busy}
                                  onClick={() => setConfirmation(null)}
                                >
                                  Cancel
                                </Button>
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </>
                  )}
                  {cursor && (
                    <p>
                      More results are available; pagination is not yet
                      implemented in this view.
                    </p>
                  )}
                </section>
              </LoadingBoundary>
            ))}
          </>
        )}
        {error && (
          <p role="alert" className="live-error">
            {error}
          </p>
        )}
      </main></div>}
    </div>
  );

  return <>
    {workspace}
    {launchPhase !== "finished" && <div className="desktop-launch" ref={launchOverlay}>
      <LaunchView />
    </div>}
  </>;
}
