# Ovelle

**Volunteer management for nonprofits**

2026–2027 FBLA Coding & Programming · Serving the Community

Planning a shift and confirming who served are two different jobs, but the records belong together. Ovelle gives nonprofit coordinators one desktop workspace to plan service shifts, manage rosters, record attendance, and approve service hours. A coordinator can open a volunteer's record and see the approved service history without reconciling a separate timesheet.

## Try the desktop app

1. Open **Downloads** on the Ovelle website. Choose the Mac build for Apple silicon or Intel, or the Windows x64 build. Install or launch the downloaded app before going offline.
2. At **Create your organization**, choose **Sample workspace** and follow the setup. If prompted for a sample username, enter `fbla-sample`.
3. Open **Schedule** to see when volunteers are needed. Open the **Day-of roster** to see who is assigned to a shift.
4. Under **Service hours → Pending**, review and approve a submitted time entry. Open the volunteer’s record under **Volunteers** to see the approved time in their service history.

The sample runs offline with fictional records. Reopen it to start from the same sample data.

## Walkthrough

The recording follows four steps in the coordinator's workspace: set up the sample, open a volunteer record, draft a shift, and approve service hours. The repository copy is `apps/web/public/media/ovelle-walkthrough.mp4`. The offline judging runbook is `docs/judging/fbla-demo.md`.

https://github.com/user-attachments/assets/084694bb-5ced-4bd9-ba7b-44d93e2df2c9

## How it works

- **Desktop.** Electron owns the on-device SQLite workspace and operating-system access. The React interface sends specific requests through a typed bridge instead of accessing those resources directly.
- **Website.** React, Vite, and Tailwind CSS power the public site. It shares controls and design tokens with the desktop app through `@ovelle/ui`. Each app keeps its own routing and platform behavior.
- **Workflow and data.** TypeScript gives the interface, desktop bridge, and cloud backend a shared vocabulary for requests and responses. SQL keeps the records linked. For example, approved hours come from a submission tied to a volunteer’s shift assignment.

## What the cloud does

| Service | Contribution |
| --- | --- |
| **Cloudflare Workers, static assets, DNS, and TLS** | Serve the website and public release endpoints over HTTPS. Development uses a separate Worker for selected account and volunteer routes. |
| **Cloudflare D1 and SQLite** | D1 provides separate production and development databases with schemas managed by SQL migrations. The standalone desktop sample uses on-device SQLite. |
| **Cloudflare R2 and GitHub Releases** | GitHub Releases hosts the packages shown in the public download catalog. R2 supports the older download route. |
| **Cloudflare Email Sending and Turnstile** | Email Sending handles requests to email desktop download links. Development uses a separate account email sender and Turnstile to protect account forms from abuse. |
| **GitHub Actions on self-hosted runners** | Runs build and verification tasks, packages the desktop app, and deploys reviewed changes. |

The production Worker exposes the versioned release catalog and download-email endpoints under `/api/v1`. Older download clients retain compatibility aliases. Source and rollout notes are in `src/cloudflare/`, `wrangler.jsonc`, and `docs/operations/`.

## Where to find the code

| Path | Responsibility |
| --- | --- |
| `apps/desktop/src/{main,preload,contracts}` | Native windows, session and workflow wiring, and the typed bridge exposed to React. |
| `apps/desktop/src/{renderer,local-workflow}` | Coordinator workspace and the on-device workflow/database adapter. |
| `apps/web`, `apps/shared`, `packages/ui` | Website, shared app screens, and reusable interface components. |
| `src/cloudflare`, `migrations`, `tests` | Worker entry points, domain commands, storage schema, and backend verification. |
| `docs`, `infra`, `architecture`, `scripts`, `.github/workflows` | Product and technical documentation, infrastructure, dependency rules, checks, and delivery. |

## Run from source

Use Node.js 22.12 or later, with a graphical session for Electron.

```bash
npm ci
npm run build -w @ovelle/ui
npm run dev:web
```

In another terminal, from the repository root:

```bash
npm run setup -w @ovelle/desktop
npm run dev:desktop
```

Use `npm run check`, `npm run lint`, and `npm run build` to verify source changes. After building the desktop app, `npm run check:fbla-demo` exercises the offline sample in Electron.

## AI use

OpenAI Codex assisted with implementation, automated testing, release preparation, and drafting and revising this README and its PDF edition. For this release, that includes service-hours validation, its Electron tests, and deployment tooling. AI assistance during development is separate from the coordinator workflow shown here, which runs offline without an AI service. See `docs/judging/sources.md` for the disclosure and source record.

## Image credits

These photographs are from Pexels and are used under the Pexels License. The numbers identify the original photos.

- Zack Gilbert. *Community Gardening Project in Bloomington*. Pexels, photo 39778110.
- Edwardo Calles. *View of a Coastline*. Pexels, photo 12770564.
- Inna Rabotyagina. *People Carrying Black Trash Bag while Walking on the Shore of a Beach*. Pexels, photo 8018592.
- Anna Shvets. *Volunteers Standing on Green Grass Field while Smiling at the Camera*. Pexels, photo 5029855.
- Julia M Cameron. *People Preparing Food Packs*. Pexels, photo 6995247.

## Libraries and licenses

Package versions are recorded in the workspace manifests and `package-lock.json`. The project uses Electron, React, Vite, TypeScript, Tailwind CSS, electron-builder, Playwright, Vitest, and Inter via Fontsource. Platform mark notices are in `packages/ui/assets/platform-marks-NOTICES.md`. The vendored OPAQUE client’s license is under `src/cloudflare/stage0/auth/password/vendor/`. The third-party notices do not license Ovelle itself.
