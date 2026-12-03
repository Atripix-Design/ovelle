# FBLA judging runbook

Ovelle · 2026–2027 Coding & Programming · Serving the Community

**Story:** A pantry coordinator needs to know who is working a shift and whose service hours are confirmed. Follow one volunteer from the roster to their approved service history. This is a standalone coordinator demonstration. It does not prove public volunteer recruitment, customizable reports, or a live account-to-desktop journey.

## Preflight before the event

- Install the exact Mac or Windows build you will present. Record its release tag, OS, and device name. Start with a closed sample workspace so the path can be repeated.
- Save the 84-second walkthrough, the README, this runbook, and the relevant source files on the device. The committed clip is `apps/web/public/media/ovelle-walkthrough.mp4`. Test local playback and bring a charged device. Judges do not need to click a link or scan a QR code.
- Run the acceptance checks below on the presentation device with Wi-Fi disconnected. Record actual outcomes. A source test is useful evidence but does not replace the installed-device rehearsal.
- Confirm round instructions with your event organizer. The national event guide uses 3 minutes to set up, 7 minutes to present, and 3 minutes for questions. Source: FBLA 2026–2027 Coding & Programming Competitive Events Guidelines, topic on page 1, presentation requirements on pages 3–6, rating sheet on pages 8–9.

## 3 minutes · Set up

Open Ovelle and keep the local video and code ready. Prepare to start from the organization setup screen. Keep real volunteer and account information out of the presentation.

## 7 minutes · Present

| Time | What to show |
| --- | --- |
| 0:00–0:45 | Explain the nonprofit problem and who the working application serves. Start the sample workspace. |
| 0:45–2:00 | Use **Volunteers → Directory** to find an existing volunteer by name. Open the record and identify approved service history. |
| 2:00–3:15 | Open **Schedule**, show the calendar and a staffed shift, and explain why shifts, rosters, and attendance are separate records. |
| 3:15–4:40 | Open **Service hours → Pending**, select a submission, explain the duration, and approve it. Open **Approved** and the associated volunteer’s service history. Use the same person and shift throughout the hours example. |
| 4:40–5:40 | Tab to a named destination and open it from the keyboard. In a sample shift, clear its required title, show that the change cannot be saved, then cancel. |
| 5:40–7:00 | Show how the renderer asks for a workflow change, the desktop bridge limits that request, and the domain and database preserve the related records. Explain which steps run on the device and which services deliver the website and desktop packages. |

If the app cannot open, play the saved video locally and show the same story with the saved source. Clearly label recorded versus live evidence. The recording is not a replacement for a successful standalone rehearsal.

## 3 minutes · Questions

Be ready to explain why the desktop can work offline, how local records differ from a shared backend, where validation lives, and what would be needed for a volunteer to sign up and submit hours from the website. If asked about analytics, show the approved record and history as actual output. Do not call that a customizable report or an intelligent feature.

## Acceptance before calling the demo ready

| Test | Pass condition |
| --- | --- |
| Clean start | With networking off, one installed app launches and opens one sample workspace without using a real account. |
| Record chain | One scheduled shift and one volunteer are visible. Approve one pending submission and confirm its person, shift, and approved duration in the resulting record or history. |
| Keyboard and invalid input | Reach and activate one named destination without the mouse. A blank shift title cannot save. Cancel returns to the prior view without creating a record. |
| Repeatability | Exit and reopen the sample once. The in-memory sample resets and the prior approval does not persist. |
| Backup and pacing | The local video plays for the full 84 seconds. Finish presentation content within 7 minutes without a URL, QR code, or internet connection. |

Code to have open: `WorkspaceNavigation.tsx` for named destinations, `WorkspaceHours.tsx` for service-hours review, `apps/desktop/src/local-workflow/runtime.ts` for the local request boundary, and `src/cloudflare/stage0/` and `migrations/` for domain and data constraints. The repository README lists libraries and notices.
