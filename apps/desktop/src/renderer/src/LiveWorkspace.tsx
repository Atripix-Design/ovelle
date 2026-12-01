import type { DemoWorkspace } from "../../contracts/workflow";
import { WorkspaceGiving } from "./WorkspaceGiving";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button, DateTimePicker, EmptyState, Field, LaunchView, LoadingBoundary, RecordRow, Select, workspaceIcons, glassVariables, useOvelleSettings } from "@ovelle/ui";
import ScheduleEditor from "./ScheduleEditor";
import ReadinessEvidence from "./ReadinessEvidence";
import ReadinessIntake from "./ReadinessIntake";
import ReadinessAssignment from "./ReadinessAssignment";
import HoursSubmission from "./HoursSubmission";
import OrganizationSetup from "./OrganizationSetup";
import VolunteerSetup from "./VolunteerSetup";
import { ScheduleMonth, ScheduleMonthToolbar } from "./ScheduleMonth";
import { ScheduleQuickEdit, type CalendarShiftSelection } from "./ScheduleQuickEdit";
import { localDateTimeMs, shiftMonth, startOfMonth } from "./schedule-dates";
import "./schedule.css";
import { workspaceRoute } from "./WorkspaceNavigation";
import { WorkspaceRail } from "./WorkspaceRail";
import type { WorkspaceView } from "./WorkspaceNavigation";
import { useDesktopLaunch } from "./desktop-launch";
import { EventDraftCard, ShiftRows, VolunteerDirectory, WorkspaceRecordIcon, WorkspaceToday } from "./WorkspaceRecords";
import type { EventDraft, Shift, TodayData, Volunteer } from "./WorkspaceRecords";
import { WorkspaceAdministration } from "./WorkspaceAdministration";
import type { Structure } from "./WorkspaceAdministration";
import { WorkspaceHours } from "./WorkspaceHours";
import { WorkspaceScopeField } from "./WorkspaceScopeField";
import type { Hours } from "./WorkspaceHours";
import { VolunteerProfile } from "./VolunteerProfile";
import { DesktopAccount } from "./DesktopAccount";
import "./workspace.css";

declare const __OVELLE_ONBOARDING_PREVIEW__: boolean;

type Bridge = {
  status: () => Promise<{ signedIn: boolean; guest?: boolean; guestAvailable?: boolean }>;
  signIn: (intent?: 'create') => Promise<{ signedIn: boolean }>;
  enterGuest: () => Promise<{ signedIn: boolean; guest: boolean }>;
  signOut: () => Promise<{ revoked: boolean; localCleared: boolean }>;
  request: (input: unknown) => Promise<unknown>;
};
type Named = Structure;
function storedScope(organizationId: string) {
  try {
    const value = JSON.parse(localStorage.getItem(`ovelle:scope:${organizationId}`) ?? 'null') as { programId?: unknown; locationId?: unknown } | null;
    return typeof value?.programId === 'string' && typeof value.locationId === 'string' ? { organizationId, programId: value.programId, locationId: value.locationId } : null;
  } catch { return null; }
}
function rememberScope(organizationId: string, programId: string, locationId: string) {
  try { localStorage.setItem(`ovelle:scope:${organizationId}`, JSON.stringify({ programId, locationId })); } catch { /* Scope can still be selected manually. */ }
}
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
  personId?: string;
  checkedInAt?: number | null;
  checkedOutAt?: number | null;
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
type WaitlistEntry = {
  id: string;
  name: string;
  role: string;
  readiness: string | null;
  state: "waiting" | "offered" | "assigned" | "withdrawn";
  offerId: string | null;
  offerExpiresAt: number | null;
};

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
  hours: "No submitted hours",
  "follow-up": "No hours need follow-up",
  recognition: "No recognition records",
  administration: "Organization settings",
  access: "No access changes to review",
  "data-operations": "No imports or exports",
  "form-templates": "No form templates",
  "role-requirements": "No role requirements",
  imports: "No import batches",
  reports: "No reports",
};

/** Live data is always fetched through the fixed, main-process native bridge. */
export default function LiveWorkspace({ demo, demoToggle }: {
  demo?: { request: Bridge['request']; scope: DemoWorkspace };
  demoToggle?: ReactNode;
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
  const [accountOpen, setAccountOpen] = useState(false);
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
  const [programsReady, setProgramsReady] = useState(false);
  const [locationsReady, setLocationsReady] = useState(false);
  const [org, setOrg] = useState(""),
    [program, setProgram] = useState(""),
    [location, setLocation] = useState("");
  const initialScope = useRef<{ organizationId: string; programId: string; locationId: string } | null>(demo?.scope ?? null);
  const [onboardingEvent, setOnboardingEvent] = useState<EventDraft | null>(null);
  const [screen, setScreen] = useState<WorkspaceView>("today"),
    [shift, setShift] = useState(""),
    [selectedShift, setSelectedShift] = useState<Shift | null>(null),
    [draft, setDraft] = useState<Shift | null>(null);
  const [volunteers, setVolunteers] = useState<Volunteer[]>([]);
  const [addingVolunteer, setAddingVolunteer] = useState(false);
  const [addingShift, setAddingShift] = useState(false);
  const [useEventDraft, setUseEventDraft] = useState(false);
  const [personId, setPersonId] = useState("");
  const [personReturn, setPersonReturn] = useState<WorkspaceView>("directory");
  const [submissionId, setSubmissionId] = useState("");
  const [todayBanner, setTodayBanner] = useState<string | null>(null);
  const [adminLocations, setAdminLocations] = useState<Named[]>([]);
  const [adminLocationError, setAdminLocationError] = useState("");
  const listQuery = useRef<Record<string, unknown> | null>(null);
  const [scheduleView, setScheduleView] = useState<"month" | "agenda">("month");
  const [month, setMonth] = useState(() => startOfMonth());
  const [quickEdit, setQuickEdit] = useState<CalendarShiftSelection | null>(null);
  const scheduleScopeKey = JSON.stringify([org, program, location]);
  const [writableScheduleScope, setWritableScheduleScope] = useState<string | null>(null);
  const canCreateShift = writableScheduleScope === scheduleScopeKey;
  const [scheduleNotice, setScheduleNotice] = useState("");
  const [todayWork, setTodayWork] = useState<TodayData | null>(null);
  const [shifts, setShifts] = useState<Shift[]>([]),
    [cases, setCases] = useState<Case[]>([]),
    [roster, setRoster] = useState<RosterPerson[]>([]),
    [hours, setHours] = useState<Hours[]>([]),
    [waitlist, setWaitlist] = useState<WaitlistEntry[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [rosterError, setRosterError] = useState("");
  const [coverageError, setCoverageError] = useState("");
  const [coverageLoading, setCoverageLoading] = useState(false);
  const [reviewsLoading, setReviewsLoading] = useState(false);
  const rosterResourceGeneration = useRef(0);
  const [coverageCursor, setCoverageCursor] = useState<string | null>(null);
  const [reviewsError, setReviewsError] = useState("");
  const [reviewsCursor, setReviewsCursor] = useState<string | null>(null);
  const [addingToRoster, setAddingToRoster] = useState(false);
  const [occurrenceDetails, setOccurrenceDetails] = useState<{ eventAddress?: string | null; eventDescription?: string | null } | null>(null);
  const [detailsError, setDetailsError] = useState(false);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [revision, setRevision] = useState(0);
  const [locationName, setLocationName] = useState("");
  const [locationPending, setLocationPending] = useState(false);
  const locationInFlight = useRef(false);
  const locationCommand = useRef<{ organizationId: string; name: string; key: string } | null>(null);
  const [hoursPerson, setHoursPerson] = useState<RosterPerson | null>(null);
  const [offerEntry, setOfferEntry] = useState<WaitlistEntry | null>(null);
  const [offerDeadline, setOfferDeadline] = useState("");
  const offerExpiry = localDateTimeMs(offerDeadline);
  const [offerNote, setOfferNote] = useState("");
  const [offerConfirmation, setOfferConfirmation] = useState(false);
  const [selectedCase, setSelectedCase] = useState<Case | null>(null);
  const selectedCaseIdentity = useRef<{ occurrenceId: string; roleId: string; personId: string } | null>(null);
  const [criteria, setCriteria] = useState<Criterion[] | null>(null);
  const [evidenceCriterion, setEvidenceCriterion] = useState<Criterion | null>(null);
  const [criteriaComplete, setCriteriaComplete] = useState(false);
  const [readinessNote, setReadinessNote] = useState("");
  const [readinessDecision, setReadinessDecision] = useState<
    "ready" | "blocked" | null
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
    setProgramsReady(false);
    setLocationsReady(false);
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
          setProgramsReady(true);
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
    setLocationsReady(false);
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
          setLocationsReady(true);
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
    request<{ events: EventDraft[] }>({ operation: 'eventDrafts', organizationId: org, programId: program, locationId: location })
      .then(value => { if (active) setOnboardingEvent(value.events[0] ?? null); })
      .catch(error => { if (active) setError(message(error)); });
    return () => { active = false; };
  }, [workflowRequest, org, program, location, revision]);
  const rosterShift = screen === "roster" ? shift : "";
  useEffect(() => {
    let active = true;
    setLoading(false);
    setCursor(null);
    setShifts([]);
    setQuickEdit(null);
    setVolunteers([]);
    setCases([]);
    setRoster([]);
    setRosterError("");
    setHoursPerson(null);
    setHours([]);
    setWaitlist([]);
    setOfferEntry(null);
    setOfferConfirmation(false);
    listQuery.current = null;
    setSelectedCase(null);
    if (
      !["schedule", "opportunities", "directory", "roster", "hours", "recognition", "follow-up"].includes(screen) ||
      !workflowRequest ||
      !org ||
      !program ||
      !location ||
      (screen === "roster" && !shift)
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
            from: screen === "schedule" ? month.getTime() : now,
            until: screen === "schedule" ? shiftMonth(month, 1).getTime() : now + 365 * 86400000,
          }
        : screen === "roster"
          ? {
              operation: "roster",
              ...scope,
              occurrenceId: shift,
            }
          : { operation: screen === "directory" ? "volunteers" : "hours", ...scope };
    listQuery.current = input;
    setLoading(true);
    setError("");
    request<Record<string, unknown>>(input)
      .then((data) => {
        if (!active) return;
        setCursor(typeof data.nextCursor === "string" ? data.nextCursor : null);
        if (screen === "schedule" || screen === "opportunities") {
          setShifts(data.occurrences as Shift[]);
          if (screen === "opportunities") {
            const first = (data.occurrences as Shift[])[0];
            setShift(first?.id ?? "");
            setSelectedShift(first ?? null);
          }
          setWritableScheduleScope(data.canCreate === true ? scheduleScopeKey : null);
        }
        else if (screen === "directory") setVolunteers(data.volunteers as Volunteer[]);
        else if (screen === "roster")
          setRoster(data.volunteers as RosterPerson[]);
        else setHours(data.submissions as Hours[]);
      })
      .catch((e) => {
        if (!active) return;
        if (screen === "schedule" || screen === "opportunities") setWritableScheduleScope(null);
        if (screen === "roster") setRosterError("The roster could not be loaded. Check access and try again.");
        else setError(message(e));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
      if (listQuery.current === input) listQuery.current = null;
    };
  }, [workflowRequest, org, program, location, screen, rosterShift, revision, month, scheduleScopeKey]);

  // Coverage and eligibility are separate permission-scoped resources. A failure
  // in one must not hide the attendance roster or imply an empty result.
  useEffect(() => {
    const generation = ++rosterResourceGeneration.current;
    setCoverageError(""); setCoverageCursor(null); setReviewsError(""); setReviewsCursor(null);
    setCoverageLoading(false); setReviewsLoading(false);
    if (!workflowRequest || screen !== "roster" || !org || !program || !location || !shift) return;
    let active = true;
    setCoverageLoading(true); setReviewsLoading(true);
    const scope = { organizationId: org, programId: program, locationId: location };
    void request<{ entries: WaitlistEntry[]; nextCursor: string | null }>({ operation: "waitlist", ...scope, occurrenceId: shift })
      .then(data => { if (active) { setWaitlist(data.entries); setCoverageCursor(data.nextCursor); } })
      .catch(() => { if (active) setCoverageError("Coverage could not be loaded. Check access and try again."); })
      .finally(() => { if (active && generation === rosterResourceGeneration.current) setCoverageLoading(false); });
    void request<{ cases: Case[]; nextCursor: string | null }>({ operation: "readiness", ...scope })
      .then(data => { if (active) { setCases(data.cases); setReviewsCursor(data.nextCursor); } })
      .catch(() => { if (active) setReviewsError("Volunteer requirements could not be loaded. Check access and try again."); })
      .finally(() => { if (active && generation === rosterResourceGeneration.current) setReviewsLoading(false); });
    return () => { active = false; };
  }, [workflowRequest, screen, org, program, location, shift, revision]);

  // Restore the selected assignment after a refresh using the authoritative
  // server record, rather than continuing with an old decision identity.
  useEffect(() => {
    const identity = selectedCaseIdentity.current;
    if (!identity || screen !== "roster" || identity.occurrenceId !== shift) return;
    const current = cases.find(item => item.occurrenceId === identity.occurrenceId && item.roleId === identity.roleId && item.personId === identity.personId);
    if (current) setSelectedCase(current);
  }, [cases, screen, shift]);

  const loadRosterResourcePage = async (resource: "waitlist" | "readiness") => {
    const next = resource === "waitlist" ? coverageCursor : reviewsCursor;
    if (!workflowRequest || !next) return;
    const generation = rosterResourceGeneration.current;
    const setPending = resource === "waitlist" ? setCoverageLoading : setReviewsLoading;
    setPending(true);
    try {
      const result = await request<{ entries?: WaitlistEntry[]; cases?: Case[]; nextCursor: string | null }>({
        operation: resource, organizationId: org, programId: program, locationId: location,
        ...(resource === "waitlist" ? { occurrenceId: shift } : {}), cursor: next,
      });
      if (generation !== rosterResourceGeneration.current) return;
      if (resource === "waitlist") { setWaitlist(previous => [...previous, ...(result.entries ?? [])]); setCoverageCursor(result.nextCursor); }
      else { setCases(previous => [...previous, ...(result.cases ?? [])]); setReviewsCursor(result.nextCursor); }
    } catch {
      if (generation === rosterResourceGeneration.current) (resource === "waitlist" ? setCoverageError : setReviewsError)("More results could not be loaded. Try again.");
    } finally { if (generation === rosterResourceGeneration.current) setPending(false); }
  };

  const loadMore = async () => {
    const query = listQuery.current;
    if (!query || !cursor || busy) return;
    setLoading(true);
    try {
      const data = await request<Record<string, unknown>>({ ...query, cursor });
      if (listQuery.current !== query) return;
      setCursor(typeof data.nextCursor === "string" ? data.nextCursor : null);
      if (screen === "directory") setVolunteers(previous => [...previous, ...data.volunteers as Volunteer[]]);
      else if (screen === "schedule" || screen === "opportunities") setShifts(previous => [...previous, ...data.occurrences as Shift[]]);
      else if (screen === "roster") setRoster(previous => [...previous, ...data.volunteers as RosterPerson[]]);
      else setHours(previous => [...previous, ...data.submissions as Hours[]]);
    } catch (error) {
      if (listQuery.current === query) setError(message(error));
    } finally { if (listQuery.current === query) setLoading(false); }
  };
  useEffect(() => {
    setTodayWork(null);
    setTodayBanner(null);
    if (!workflowRequest || screen !== "today" || !org || !program || !location) return;
    let active = true;
    const scope = { organizationId: org, programId: program, locationId: location };
    const now = Date.now();
    void Promise.allSettled([
      request<{ occurrences: Shift[] }>({ operation: "schedule", ...scope, from: now, until: now + 365 * 86400000 }),
      request<{ submissions: Hours[]; nextCursor: string | null }>({ operation: "hours", ...scope }),
    ]).then(([schedule, submissions]) => {
      if (!active) return;
      const shifts = schedule.status === "fulfilled" ? schedule.value.occurrences.filter(item => item.status === "published" && item.endsAt >= now) : null;
      setTodayWork({ shifts, pending: submissions.status === "fulfilled" ? submissions.value.submissions.filter(item => item.state === "pending").length : null,
        hoursPartial: submissions.status === "fulfilled" && Boolean(submissions.value.nextCursor) });
      if (shifts?.[0]) void request<{ occurrence?: { eventBanner?: string | null } }>({ operation: "occurrence", ...scope, occurrenceId: shifts[0].id })
        .then(data => { if (active) setTodayBanner(data.occurrence?.eventBanner ?? null); }).catch(() => {});
    });
    return () => { active = false; };
  }, [workflowRequest, screen, org, program, location, revision]);

  useEffect(() => {
    if (!workflowRequest || !org || screen !== "administration") return;
    let current = true;
    setAdminLocations([]);
    setAdminLocationError("");
    request<{ locations: Named[] }>({ operation: "locations", organizationId: org })
      .then(data => { if (current) setAdminLocations(data.locations); })
      .catch(error => { if (current) setAdminLocationError(message(error)); });
    return () => { current = false; };
  }, [workflowRequest, org, screen, revision]);

  useEffect(() => {
    if (!workflowRequest || !org || !program || !location || !shift || screen !== "roster") return;
    let active = true;
    request<{ occurrence?: Shift }>({ operation: "occurrence", organizationId: org, programId: program, locationId: location, occurrenceId: shift })
      .then(data => { if (active && data.occurrence) setSelectedShift(data.occurrence); })
      .catch(() => { if (active) setSelectedShift(current => current?.id === shift ? current : null); });
    return () => { active = false; };
  }, [workflowRequest, org, program, location, shift, screen, revision]);

  useEffect(() => {
    setOccurrenceDetails(null); setDetailsError(false); setDetailsLoading(false);
    if (!workflowRequest || !org || !program || !location || !shift || screen !== "opportunities") return;
    let active = true;
    setDetailsLoading(true);
    request<{ occurrence?: { eventAddress?: string | null; eventDescription?: string | null } }>({ operation: "occurrence", organizationId: org, programId: program, locationId: location, occurrenceId: shift })
      .then(data => { if (active) setOccurrenceDetails(data.occurrence ?? {}); })
      .catch(() => { if (active) setDetailsError(true); })
      .finally(() => { if (active) setDetailsLoading(false); });
    return () => { active = false; };
  }, [workflowRequest, org, program, location, shift, screen, revision]);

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
  const createProgram = async () => {
    if (!org || !newProgram.trim()) return;
    setMutating(true);
    setError('');
    // Keep the same command when the previous response could not be confirmed.
    const command = pendingProgram.current ?? { organizationId: org, name: newProgram.trim(), key: crypto.randomUUID() };
    pendingProgram.current = command;
    try {
      await request({ operation: 'createProgram', organizationId: command.organizationId, name: command.name, idempotencyKey: command.key });
      pendingProgram.current = null;
      setNewProgram('');
      setScopeRevision(value => value + 1);
    } catch (error) { setError(message(error)); } finally { setMutating(false); }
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
  const hoursScreen = screen === "hours" || screen === "recognition" || screen === "follow-up";
  const needsScope = hoursScreen || ["schedule", "opportunities", "directory", "person", "roster"].includes(screen);
  const scope = { organizationId: org, programId: program, locationId: location };
  const locationLabel = locations.find(item => item.id === location)?.name ?? "";
  const scoped = Boolean(org && program && location);
  const navigate = (view: WorkspaceView, linkedSubmission?: string) => {
    if (view !== screen || linkedSubmission !== undefined) setSubmissionId(linkedSubmission ?? "");
    if (view === screen) return;
    setAddingVolunteer(false);
    setAddingToRoster(false);
    setAddingShift(false);
    setUseEventDraft(false);
    setDraft(null);
    setError("");
    setScreen(view);
  };

  // Changing the dataset also invalidates any open record or draft in it.
  const clearScopedSelection = () => {
    selectedCaseIdentity.current = null;
    setShift("");
    setSelectedShift(null);
    setAddingShift(false);
    setUseEventDraft(false);
    setDraft(null);
    setAddingVolunteer(false);
    setPersonId("");
    setSubmissionId("");
    setError("");
  };
  const chooseOrganization = (id: string) => {
    if (id === org) return;
    clearScopedSelection();
    setOrg(id);
    setProgramsReady(false);
    setPrograms([]);
    setProgram("");
    setLocationsReady(false);
    setLocations([]);
    setLocation("");
    if (screen === "person") setScreen("directory");
  };
  const chooseProgram = (id: string) => {
    if (id === program) return;
    clearScopedSelection();
    setProgram(id);
    setLocationsReady(false);
    setLocations([]);
    setLocation("");
  };
  const chooseLocation = (id: string) => {
    if (id === location) return;
    clearScopedSelection();
    setLocation(id);
    if (!demoMode) rememberScope(org, program, id);
  };

  const openShiftById = (id: string) => {
    if (id !== shift) selectedCaseIdentity.current = null;
    setShift(id);
    setSelectedShift(previous => previous?.id === id ? previous : null);
    navigate("roster");
  };
  const openShift = (item: Shift) => {
    openShiftById(item.id);
    setSelectedShift(item);
  };
  const openPerson = (id: string) => {
    setPersonReturn(screen === "person" ? "directory" : screen);
    setPersonId(id);
    navigate("person");
  };
  const openConstructor = (fromEvent = false) => {
    navigate("schedule");
    setDraft(null);
    setUseEventDraft(fromEvent);
    setQuickEdit(null);
    setAddingShift(true);
  };
  const closeShiftEditor = () => { setAddingShift(false); setUseEventDraft(false); setDraft(null); };
  const openCalendarShift = (item: Shift, anchor: HTMLButtonElement) => {
    if (mutating || quickEdit?.anchor === anchor) return;
    setScheduleNotice("");
    setQuickEdit({ kind: "edit", item, anchor });
  };
  const openCalendarDay = (day: Date, anchor: HTMLButtonElement) => {
    if (mutating || loading || !canCreateShift || quickEdit?.anchor === anchor) return;
    setScheduleNotice("");
    setQuickEdit({ kind: "create", day, anchor });
  };
  const selectOccurrence = (item: Shift) => {
    if (item.status === "draft") setDraft(item);
    else if (shift === item.id) { setShift(""); setSelectedShift(null); setQuickEdit(null); }
    else { setShift(item.id); setSelectedShift(item); setQuickEdit(null); }
  };
  const onStructureSaved = (kind: "organization" | "program" | "location", item: Structure) => {
    const replace = (items: Named[]) => items.some(previous => previous.id === item.id)
      ? items.map(previous => previous.id === item.id ? item : previous) : [...items, item];
    if (kind === "organization") setOrganizations(replace);
    else if (kind === "program") { setPrograms(replace); if (!program) setProgram(item.id); }
    else {
      if (locations.some(previous => previous.id === item.id) || (program && item.version === 1)) setLocations(replace);
      if (program && !location) { setLocations(replace); setLocation(item.id); rememberScope(org, program, item.id); }
      setAdminLocations(replace);
    }
    setRevision(value => value + 1);
  };
  const openProgramDirectory = (id: string) => {
    if (program !== id) {
      initialScope.current = { organizationId: org, programId: id, locationId: location };
      setProgram(id); setLocation(""); setShift(""); setSelectedShift(null);
    }
    navigate("directory");
  };
  const openLocationCalendar = (id: string) => {
    if (!locations.some(item => item.id === id)) { setError("Choose a program that includes this location."); return; }
    setLocation(id); setShift(""); setSelectedShift(null);
    if (!demoMode) rememberScope(org, program, id);
    navigate("schedule");
  };
  const visibleCases = cases.filter(item => item.occurrenceId === shift);
  useEffect(() => {
    if (demoMode && hasWorkspace) {
      window.scrollTo({ top: 0, behavior: 'instant' });
      demoHeading.current?.focus({ preventScroll: true });
    }
  }, [demoMode, hasWorkspace]);
  const scopeLocked = mutating || locationPending || !!pendingProgram.current;
  const programAndLocation = org && programs.length > 0 ? (
    <div className="workspace-context-fields" role="group" aria-label="Program and service location">
      {programs.length > 0 && <WorkspaceScopeField label="Program" value={program} items={programs}
        disabled={scopeLocked} onChange={chooseProgram} />}
      {program && locations.length > 0 && <WorkspaceScopeField label="Service location" value={location} items={locations}
        disabled={scopeLocked} onChange={chooseLocation} />}
    </div>
  ) : null;
  const scopeSetup = org && (
    programsReady && programs.length === 0 ? (
      <section className="workspace-panel workspace-context-setup" aria-label="Set up a program">
        <Field label="Program title" value={newProgram} maxLength={120} material="solid"
          disabled={scopeLocked} onChange={event => setNewProgram(event.target.value)} />
        <Button size="compact" disabled={busy || !newProgram.trim()} onClick={() => void createProgram()}>
          {pendingProgram.current ? 'Retry adding program' : 'Add program'}
        </Button>
      </section>
    ) : program && locationsReady && locations.length === 0 ? (
      <section className="workspace-panel workspace-context-setup" aria-label="Set up a service location">
        <Field label="Service location name" value={locationName} maxLength={120} material="solid"
          hint="This can be different from your home office."
          disabled={scopeLocked} onChange={event => setLocationName(event.target.value)} />
        <Button size="compact" disabled={busy || !locationName.trim()} onClick={() => void createLocation()}>
          {locationPending ? "Retry adding location" : "Add location"}
        </Button>
      </section>
    ) : null
  );
  const tabs = page !== "volunteers" && views.length > 1 && screen !== "person" && (
    <nav className="workflow-tabs workspace-tabs" aria-label={`${label} views`}>
      {views.filter(([view]) => view !== "person" && !["intake", "duplicates", "groups", "access", "data-operations"].includes(view)).map(([view, title]) => (
        <button type="button" key={view} aria-current={tab === view ? "page" : undefined}
          disabled={busy} onClick={() => navigate(view)}>{title}</button>
      ))}
    </nav>
  );
  const shiftFocused = Boolean(shift) && screen === "roster";
  const scheduleContext = page === "schedule" && needsScope && (!scoped || !shiftFocused);
  const handoffInProgress = launchPhase === "fading";
  const showAccount = api && hasWorkspace && !holdingLaunch && !handoffInProgress;
  const restartBusy = accountOpen || handoffInProgress || busy || error || demoMode || addingShift || draft ||
    addingVolunteer || Boolean(quickEdit) || locationPending || pendingProgram.current;
  const passiveWorkspaceView = hasWorkspace && (
    screen === "directory" || screen === "schedule" || screen === "opportunities"
  );
  const restartSafety = restartBusy ? "false"
    : settingUp || ((previewOpen || hasWorkspace) && screen === "today") ? "true"
    : passiveWorkspaceView ? "background" : "false";
  const workspace = holdingLaunch ? null : (
    <div className="workflow-app" data-fbla-demo={demoMode || undefined} data-workspace={hasWorkspace || undefined} data-organization-setup={settingUp || previewOpen || undefined}
      inert={handoffInProgress || undefined} aria-hidden={handoffInProgress || undefined}
      data-dev-update-safe={restartSafety}>
      <header className="workflow-topbar" data-ovelle-theme={settingUp || previewOpen ? "light" : undefined}
        style={settingUp || previewOpen ? glassVariables(glassFrost) : undefined}
        data-reduce-transparency={reduceTransparency || undefined}>
        {hasWorkspace ? <>
          <strong className="workflow-brand workspace-wordmark">ovelle</strong>
          {organizations.length > 1 || !organization
            ? <div className="workspace-organization-switcher">
              <Select label="Organization" className="workspace-organization-control" material="solid"
                value={org} disabled={scopeLocked} onValueChange={chooseOrganization}
                options={[{ value: "", label: "Choose organization", disabled: true },
                  ...organizations.map(item => ({ value: item.id, label: item.name }))]} />
            </div>
            : <strong className="workspace-organization" title={organization.name}>{organization.name}</strong>}
        </> : <strong className="workflow-brand">ovelle</strong>}
        {!demoMode && __OVELLE_ONBOARDING_PREVIEW__ && !settingUp && (
          <button type="button" className="text-action" ref={previewButton} disabled={!previewOpen && busy}
            onClick={previewOpen ? closePreview : () => setPreviewOpen(true)}>
            {previewOpen ? "Exit preview" : "Preview onboarding"}
          </button>
        )}
        {settingUp && !signedIn && !previewOpen && <button type="button" className="text-action"
          disabled={busy} onClick={() => void signIn()}>Sign in to an existing account</button>}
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
        <main data-schedule={screen === "schedule" || undefined} className={hasWorkspace ? "workflow-main workspace-content" : "workflow-main"}>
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
              {scheduleContext && (programAndLocation || scoped && (screen === "schedule" || screen === "opportunities")) &&
                <div className="schedule-header-tools">
                  {programAndLocation}
                  {scoped && (screen === "schedule" || screen === "opportunities") && <Button className="workspace-action schedule-new-shift" size="compact"
                    disabled={busy} aria-haspopup="dialog" onClick={() => openConstructor()}>New shift</Button>}
                </div>}
              {screen === "directory" && scoped && <Button className="workspace-action" size="compact" disabled={busy}
                aria-haspopup="dialog" onClick={() => setAddingVolunteer(true)}>
                New volunteer
              </Button>}
            </div>
            {hoursScreen
              ? <div className="workspace-hours-context">{tabs}{programAndLocation}</div>
              : tabs}
            {screen === "schedule" && scoped && <ScheduleMonthToolbar month={month} view={scheduleView} disabled={mutating}
              onMonthChange={value => { setQuickEdit(null); setScheduleNotice(""); setMonth(value); }}
              onViewChange={value => { setQuickEdit(null); setScheduleView(value); }} />}
            {screen === "directory" && <VolunteerDirectory volunteers={volunteers}
              context={programAndLocation} scoped={scoped} loading={loading} truncated={Boolean(cursor)}
              onOpen={person => openPerson(person.id)}
              onMore={() => void loadMore()} />}
            {needsScope && scopeSetup}
            {onboardingEvent && screen === "schedule" && <EventDraftCard event={onboardingEvent} onSchedule={() => openConstructor(true)} />}
            {screen === "today" && <WorkspaceToday data={todayWork} scoped={scoped} event={onboardingEvent}
              navigate={navigate} openShift={openShift} createShift={() => openConstructor()} scheduleEvent={() => openConstructor(true)}
              locationName={locationLabel} banner={todayBanner} context={programAndLocation} scopeSetup={scopeSetup} />}
            {screen === "giving" && (demo
              ? <WorkspaceGiving giving={demo.scope.giving} onOpenOrganization={() => navigate("administration")} />
              : <section className="workspace-panel workspace-giving-unavailable">
              <WorkspaceRecordIcon icon={workspaceIcons.giving} />
              <h2>Giving isn’t set up in this workspace.</h2>
              <Button onClick={() => navigate("administration")}>Open organization</Button>
            </section>)}
            {screen === "administration" && (organization ? <>
              {adminLocationError && <p role="alert" className="live-error">{adminLocationError}</p>}
              <WorkspaceAdministration key={org} organization={organization} programs={programs} locations={adminLocations} programId={program}
                request={workflowRequest!} onDirectory={openProgramDirectory} onSchedule={openLocationCalendar} onSaved={onStructureSaved} />
            </> : <p>Choose an organization to manage its workspace.</p>)}
            {record && <Button variant="quiet" onClick={() => navigate(record[2])}>Back to {views.find(([id]) => id === record[2])?.[1]}</Button>}
            {!needsScope && destinations.map(([id, title]) => <Button key={id} variant="secondary" onClick={() => navigate(id)}>{title}</Button>)}
            {scoped && screen === "person" && personId && <VolunteerProfile key={`${org}:${program}:${location}:${personId}`} personId={personId}
              request={workflowRequest!} scope={scope} onBack={() => navigate(personReturn)} onSaved={() => setRevision(value => value + 1)}
              onShift={openShiftById} onHours={id => navigate("recognition", id)} />}
            {scoped && hoursScreen && <WorkspaceHours records={hours} loading={loading} cursor={cursor} onMore={() => void loadMore()}
              selectedId={submissionId} select={setSubmissionId} scope={scope} request={workflowRequest!} locationName={locationLabel}
              onChanged={(view, id) => { navigate(view, id); setRevision(value => value + 1); }} view={screen}
              openPerson={openPerson} openShift={openShiftById} />}
            {(addingShift || draft) && scoped && <ScheduleEditor request={workflowRequest!} scope={scope} draft={draft}
              onboardingEvent={useEventDraft ? onboardingEvent : null} refresh={() => setRevision(value => value + 1)}
              onSaved={item => { setDraft(item); setAddingShift(false); setMonth(startOfMonth(new Date(item.startsAt))); }}
              locationName={locationLabel} onClose={closeShiftEditor} onPublished={closeShiftEditor} />}
            {addingVolunteer && scoped && <VolunteerSetup request={workflowRequest!} scope={scope} onClose={() => setAddingVolunteer(false)}
              onSaved={person => { setAddingVolunteer(false); setRevision(value => value + 1); openPerson(person.id); }} />}
            {needsScope && (!scoped ? (
              <EmptyState className="workspace-empty" material="solid" align="start" title={emptyWorkspaceTitle[screen] ?? "No records to show"}>
                {!org ? "Choose an organization in the top bar to continue."
                  : !program ? "Choose or add a program to continue."
                  : "Choose or add a service location to continue."}
              </EmptyState>
            ) : !hoursScreen && screen !== "person" && screen !== "directory" && (
              <LoadingBoundary loading={loading} label="Loading workflow">
                <section className="workflow-card workspace-record-panel">
                  {(screen === "schedule" || screen === "opportunities") && <>
                    {screen === "schedule" && scheduleView === "month" ? <ScheduleMonth month={month} entries={shifts}
                      anchor={quickEdit?.anchor} onOpen={openCalendarShift} onAdd={canCreateShift ? openCalendarDay : undefined}>
                      {cursor && <Button size="compact" variant="quiet" className="workspace-action" onClick={() => void loadMore()}>Load more shifts</Button>}
                    </ScheduleMonth>
                      : shifts.length ? <ShiftRows entries={shifts} editInPlace={screen === "schedule"} activeId={screen === "opportunities" ? shift : quickEdit?.kind === "edit" ? quickEdit.item.id : undefined}
                        onOpen={screen === "schedule" ? openCalendarShift : selectOccurrence}
                        renderDetails={screen === "opportunities" ? item => <div className="opportunity-drawer">
                          <div className="opportunity-drawer-info">
                            <h3>Information and location</h3>
                            <p>{displayTime(item.startsAt)} – {displayTime(item.endsAt)}</p>
                            <p>{locationLabel}{occurrenceDetails?.eventAddress ? ` · ${occurrenceDetails.eventAddress}` : ""}</p>
                            {detailsLoading && <p role="status">Loading shift details…</p>}
                            {detailsError && <p role="status">Additional shift details are unavailable.</p>}
                            {occurrenceDetails?.eventDescription && <p>{occurrenceDetails.eventDescription}</p>}
                          </div>
                          <div className="opportunity-drawer-actions" aria-label="Shift actions">
                            <Button size="compact" onClick={() => { openShift(item); setAddingToRoster(true); }}>Add volunteers</Button>
                            <Button size="compact" variant="secondary" onClick={() => openShift(item)}>Open roster</Button>
                            <Button size="compact" variant="secondary" onClick={event => openCalendarShift(item, event.currentTarget)}>{item.canMove === 1 && item.canEdit === 1 ? "Reschedule" : "Shift details"}</Button>
                          </div>
                        </div> : undefined} /> : <EmptyState material="solid" align="start" title="No shifts scheduled" />}
                    {cursor && (screen !== "schedule" || scheduleView === "agenda") &&
                      <Button size="compact" variant="quiet" className="workspace-action" onClick={() => void loadMore()}>Load more shifts</Button>}
                  </>}
                  {["schedule", "opportunities"].includes(screen) && <p className="schedule-save-notice" role="status">{scheduleNotice}</p>}
                  {["schedule", "opportunities"].includes(screen) && quickEdit && <ScheduleQuickEdit
                    key={quickEdit.kind === "create" ? `new:${quickEdit.anchor.dataset.calendarDay}`
                      : quickEdit.anchor.dataset.calendarEntry ?? quickEdit.item.id}
                    selection={quickEdit} location={locationLabel} scope={scope} request={workflowRequest!}
                    onDismiss={() => setQuickEdit(null)} onBusyChange={setMutating} onSaved={item => {
                      setQuickEdit(null);
                      setScheduleNotice(quickEdit.kind === "create" ? "Shift draft created" : "Shift updated");
                      if (screen === "schedule" && (quickEdit.kind === "create" || item.startsAt !== quickEdit.item.startsAt || item.endsAt !== quickEdit.item.endsAt)) {
                        const savedMonth = startOfMonth(new Date(item.startsAt));
                        if (+savedMonth !== +month) setMonth(savedMonth);
                      }
                      setRevision(value => value + 1);
                    }}
                    onRoster={item => { setQuickEdit(null); openShift(item); }}
                    onDraft={item => { setQuickEdit(null); setDraft(item); }} />}
                  {selectedShift && screen === "roster" && (
                    <div className="workspace-occurrence">
                      <RecordRow title={selectedShift.title} subtitle={`${displayTime(selectedShift.startsAt)} · ${locationLabel}`}
                        leading={<WorkspaceRecordIcon icon={workspaceIcons.schedule} />}
                        actions={<>
                          {screen !== "roster" && <Button size="compact" variant="secondary" onClick={() => openShift(selectedShift)}>Roster</Button>}
                          <Button size="compact" variant="quiet" onClick={() => { setMonth(startOfMonth(new Date(selectedShift.startsAt))); navigate("schedule"); }}>Back to calendar</Button>
                        </>} />
                    </div>
                  )}
                  {screen === "roster" && shift && selectedShift && <section className="roster-coverage-summary" aria-label="Shift coverage">
                    <div><span>Coverage</span><strong>{selectedShift.assigned} <small>of {selectedShift.capacity} assigned</small></strong></div>
                    <div><span>Places held</span><strong>{selectedShift.held}</strong></div>
                    <p>Counts reflect the last loaded shift details.</p>
                  </section>}
                  {screen === "roster" && shift && <div className="roster-heading"><div><h2>Volunteers</h2><p>Manage assignments and attendance for this shift.</p></div><Button disabled={busy} onClick={() => setAddingToRoster(value => !value)}>{addingToRoster ? "Close volunteer setup" : "Add volunteer"}</Button></div>}
                  {screen === "roster" &&
                    (!shift ? (
                      <p>
                        Choose an occurrence from Schedule to open its roster.
                      </p>
                    ) : rosterError ? (
                      <div className="live-actions"><p role="alert">{rosterError}</p><Button variant="secondary" onClick={() => setRevision(value => value + 1)}>Retry roster</Button></div>
                    ) : roster.length === 0 ? (
                      <p>No volunteers on this roster.</p>
                    ) : (
                      <><div className="roster-table-scroll"><table className="roster-table">
                        <thead><tr><th scope="col">Volunteer</th><th scope="col">Role</th><th scope="col">Requirements</th><th scope="col">Attendance</th><th scope="col"><span className="roster-visually-hidden">Action</span></th></tr></thead>
                        <tbody>{roster.map(item => <tr key={item.assignmentId}>
                          <th scope="row">{item.personId ? <button className="workspace-link" onClick={() => openPerson(item.personId!)}>{item.name}</button> : item.name}</th>
                          <td data-label="Role">{item.role}</td><td data-label="Requirements"><span className="roster-status" data-state={item.readiness}>{item.readiness.replaceAll("_", " ")}</span></td>
                          <td data-label="Attendance"><span className="roster-status" data-state={item.presence}>{item.presence.replaceAll("_", " ")}</span></td>
                          <td className="roster-action">{(item.presence === "expected" || item.presence === "on_site") && <Button size="compact" variant="secondary"
                            disabled={busy || (item.presence === "expected" && item.readiness !== "ready")}
                            onClick={() => action(item.presence === "expected" ? "checkIn" : "checkOut", { assignmentId: item.assignmentId })}>
                            {item.presence === "expected" ? "Check in" : "Check out"}</Button>}
                            {item.presence === "departed" && <Button size="compact" variant="secondary" onClick={() => setHoursPerson(item)}>Submit hours</Button>}</td>
                        </tr>)}</tbody>
                      </table></div>
                      {hoursPerson && <HoursSubmission key={hoursPerson.assignmentId} request={workflowRequest!} scope={scope}
                        assignmentId={hoursPerson.assignmentId} name={hoursPerson.name} checkedInAt={hoursPerson.checkedInAt} checkedOutAt={hoursPerson.checkedOutAt}
                        onSubmitted={id => { setHoursPerson(null); navigate("hours", id); setRevision(value => value + 1); }}
                        onCancel={() => setHoursPerson(null)} onBusyChange={setMutating} />}</>
                    ))}
                  {screen === "roster" && shift && (
                    <>
                      {addingToRoster && <ReadinessIntake key={`${org}:${program}:${location}:${shift}`} request={workflowRequest!} scope={{organizationId: org, programId: program, locationId: location}} occurrenceId={shift} onOpened={(personId, roleId) => { selectedCaseIdentity.current = { occurrenceId: shift, personId, roleId }; setRevision(v => v + 1) }} onBusyChange={setMutating} />}
                      <h3>Assignment requirements</h3>
                      {reviewsError && screen === "roster" && <div className="live-actions"><p role="alert">{reviewsError}</p><Button variant="secondary" onClick={() => setRevision(value => value + 1)}>Retry requirements</Button></div>}
                      {reviewsLoading && <p role="status">Loading volunteers…</p>}
                      {!reviewsLoading && !reviewsError && visibleCases.length === 0 ? (
                        reviewsCursor ? <p>No matching assignment records are in the loaded results. Load more to continue.</p> : <EmptyState material="solid" align="start" title="No volunteers awaiting assignment" />
                      ) : (
                        visibleCases.map((item) => (
                          <button
                            className="row-button"
                            key={`${item.occurrenceId}:${item.roleId}:${item.personId}`}
                            aria-pressed={selectedCase === item}
                            onClick={() => {
                              selectedCaseIdentity.current = { occurrenceId: item.occurrenceId, roleId: item.roleId, personId: item.personId };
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
                      {screen === "roster" && reviewsCursor && <Button variant="secondary" disabled={reviewsLoading} onClick={() => void loadRosterResourcePage("readiness")}>Load more assignment records</Button>}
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
                          {selectedCase.state === "ready" && <ReadinessAssignment key={`${selectedCase.occurrenceId}:${selectedCase.roleId}:${selectedCase.personId}`} request={workflowRequest!} identity={{organizationId: org, programId: program, locationId: location, occurrenceId: selectedCase.occurrenceId, roleId: selectedCase.roleId, personId: selectedCase.personId}} name={selectedCase.name} onAssigned={() => { selectedCaseIdentity.current = null; setAddingToRoster(false); setShift(selectedCase.occurrenceId); setSelectedShift(previous => previous?.id === selectedCase.occurrenceId ? previous : null); setScreen("roster"); setRevision(v => v + 1) }} onBusyChange={setMutating} />}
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
                        Choose an occurrence from Schedule, then open Coverage.
                      </p>
                    ) : (
                      <>
                        <h2>Coverage and waitlist</h2>
                        <p>
                          Waitlist offers hold a place until the deadline.
                          Contact volunteers separately; Ovelle does not send an
                          offer message.
                        </p>
                        {coverageError && <div className="live-actions"><p role="alert">{coverageError}</p><Button variant="secondary" onClick={() => setRevision(value => value + 1)}>Retry coverage</Button></div>}
                        {coverageLoading && <p role="status">Loading coverage…</p>}
                        {!coverageLoading && !coverageError && waitlist.length === 0 ? (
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
                        {coverageCursor && <Button variant="secondary" disabled={coverageLoading} onClick={() => void loadRosterResourcePage("waitlist")}>Load more waitlist entries</Button>}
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
                                <DateTimePicker label="Offer deadline" value={offerDeadline}
                                  onValueChange={value => { setOfferDeadline(value); setOfferConfirmation(false); }} />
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
                                    ? !Number.isFinite(offerExpiry) ||
                                      offerExpiry <= Date.now() ||
                                      offerExpiry >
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
                                    ? `an offer expiring ${displayTime(offerExpiry)}`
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
                                            expiresAt: offerExpiry,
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
                  {cursor && screen === "roster" && <Button variant="secondary" onClick={() => void loadMore()}>Load more volunteers</Button>}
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
    {(showAccount || demoToggle) && <div className="desktop-corner-dock">
      {showAccount && <DesktopAccount guest={guest} organization={organization?.name} busy={busy}
        request={api.request} onSignOut={() => void signOut()} onOpenChange={setAccountOpen} />}
      {demoToggle}
    </div>}
    {launchPhase !== "finished" && <div className="desktop-launch" ref={launchOverlay}>
      <LaunchView />
    </div>}
  </>;
}
