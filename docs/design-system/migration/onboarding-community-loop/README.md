# First-use onboarding · The Community Loop

Design source is the Penpot page **10 Onboarding — Community Loop** in Ovelle Website — Manual Design Workspace. [Open the first board](https://design.penpot.app/?screen=viewer&file-id=51f2d744-23b9-8138-8008-f3bdd65662b2&page-id=cb37fa3a-905d-809a-8009-024a1ada5579&section=interactions&frame-id=cb37fa3a-905d-809a-8009-024a4a306892).

- The flow is available before sign-in and after a signed-in user has a successful empty-organization lookup. Returning users take their existing workspace path. Account authentication opens in the compact Ovelle Account window. Email verification can continue there using the link from the message. Federated sign-in opens the system browser when selected. Guest data stays on the device.
- Step 1 collects organization name, contact email and home office address. Step 2 optionally captures a program title, separate event address, description and cover, with a live preview. The device supplies the IANA time zone without displaying it on step 3. The final step offers account creation or a local guest workspace. An event is stored as an unscheduled draft until dates are supplied.
- Pressing Continue shows an inline, associated message and focuses the first invalid field. Back preserves entered data. The organization email can differ from the sign-in email. For address suggestions, Arrow keys select a result, Enter fills the entire address, and Escape dismisses the list. The form still accepts manual entry if no result appears or the service fails. Only the debounced address query goes to the public Photon service. The public endpoint is best-effort and may limit traffic. No device coordinates, email, organization name, or session token are sent.
- A lost create response locks the reviewed values and reuses the same command key. A confirmed create followed by a failed list read offers a list refresh, not another create. Backend passkey enforcement and the idempotency receipt remain authoritative.
- The first two steps keep the tide in the right half. On the account step the same three wave ribbons sweep left below a translucent workspace sheet. Its action dock uses the live guest and account controls. The account step follows the approved image reference; the existing Penpot account board depicts the previous composition. The art is decorative; the event preview moves below the form in the narrow layout. The renderer reuses the shared Field and Button implementations. Penpot holds linked field, button and icon instances with onboarding-specific layout and material overrides. No public component API or canonical source reference was replaced.

## FBLA demo

The fixed bottom-left FBLA Demo button starts a separate run through Organization, Event,
and Account. The pointer follows the visible controls and types sample values.
On the Event step it carries a bundled thumbnail with a green, white-outlined
copy badge like [macOS drag and drop](https://support.apple.com/guide/mac-help/drag-and-drop-items-mh35852/mac).
The existing upload control highlights as a drop target, receives the same file
shown in the thumbnail, and previews it before advancing. The new activity
retains that image in the offline demo workspace. The cover is
[Volunteers Packing Donations in the Room](https://www.pexels.com/photo/volunteers-packing-donations-in-the-room-6591154/)
by cottonbro studio under the [Pexels License](https://www.pexels.com/license/).
The photo is bundled without a network dependency.
Clicking during autoplay exits the demo and restores the previous workspace.
Keyboard input can stop autoplay for manual entry. The centered demo sign-in accepts `fbla-demo`.
Exit from the corner button or with Escape to return to the prior screen. Outside
the demo, active guest and account sessions have an avatar button directly above
the launcher. Its popover opens **Profile**, **Settings**, or **Sign Out**.
Profile shows the active identity and workspace. Appearance settings apply on
this device. Sign Out ends the current session without deleting the guest workspace. The separate no-write onboarding preview entry
is available only in development-origin builds explicitly opting in with
`OVELLE_ONBOARDING_PREVIEW=1`.

The demo uses a fresh in-memory SQLite workspace and the existing local workflow
commands. The dashboard reads its sample records through the same workspace
views as guest mode. The demo username is recognized only by the local demo
window. The real Ovelle Account window keeps the existing hosted approval and
PKCE exchange. The decorative demo pointer uses a compact arrow with a quiet violet halo, inspired by
the pointer in [OpenAI’s computer-use demo](https://player.vimeo.com/video/1183780832?h=f579830b18).
The renderer approaches each target on a short arc, slows into its hotspot, and
shows a small tap cue. Reduced motion snaps between targets and retains the
opacity cue without scaling. The static Penpot examples retain the previous
cursor artwork and do not yet show the thumbnail drag state.

The [launcher board](https://design.penpot.app/?screen=viewer&file-id=51f2d744-23b9-8138-8008-f3bdd65662b2&page-id=cb37fa3a-905d-809a-8009-024a1ada5579&frame-id=1fd7f453-7e21-80c5-8009-06d6795c47b5)
uses the linked glass Button on the existing onboarding composition. The
[account-window board](https://design.penpot.app/?screen=viewer&file-id=51f2d744-23b9-8138-8008-f3bdd65662b2&page-id=cb37fa3a-905d-809a-8009-024a1ada5579&frame-id=1fd7f453-7e21-80c5-8009-06d679a676a9)
uses linked Field, Button, and Pressed pointer instances. The boards show
static states. Typing, cancellation, native window placement, and the workspace
handoff are implemented in Electron. The launcher board predates the account
popover shown in the renderer.

## UX review

Persistent labels, visible focus, contrast and field errors take priority over the soft inset styling. The preview does not claim accessibility conformance. Follow-up usability testing should assess the program title, event preview, guest choice and the automatic time zone.

Criteria used: [WCAG 2.2 quick reference](https://www.w3.org/WAI/WCAG22/quickref/) and [Vercel Web Interface Guidelines](https://raw.githubusercontent.com/vercel-labs/web-interface-guidelines/main/command.md).

## Verification

Run browser checks against the running Electron renderer with a fixture bridge. This exercises real rendering and interactions without using real account data or sending organization creation commands to a live service.

```sh
OVELLE_DESKTOP_PREVIEW_URL=http://127.0.0.1:5175/ node scripts/check-organization-onboarding.mjs
OVELLE_DESKTOP_PREVIEW_URL=http://127.0.0.1:5175/ npm run check:live-workflow-ui
```

The focused check can capture 1920 × 1080 evidence with `OVELLE_ONBOARDING_CAPTURES`. The prior screen showed empty selectors beneath all five setup fields. The new layout closes that dead end and verifies widths from 320 to 1920 CSS pixels, keyboard continuation, field validation, safe replay and the transition to the workspace.

The event and cover changes are recorded in [event-onboarding-update.md](event-onboarding-update.md); that note distinguishes the current implementation from the still-unsynced Penpot source.

## Desktop email verification

In the hosted Account window, the email-code step uses the existing Field and
Button. Six visual positions share a single native input for keyboard editing,
paste and one-time-code autofill. Account switching and browser sign-in stay on
the preceding step. Going back refreshes the email challenge. Standard browser
password flows still send a link.

The desktop code is short-lived and bound to the original password transaction.
Google and Microsoft still sign in through the system browser and return through
explicit device approval and the one-time local PKCE exchange. The published
Penpot account board remains the earlier static state. The new code step has
runtime browser captures, but has not been synchronized to Penpot.
