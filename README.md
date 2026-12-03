# Ovelle

**Volunteer management for nonprofits**

2026–2027 FBLA Coding & Programming · Serving the Community

Ovelle gives nonprofit coordinators one desktop workspace for volunteer records, service shifts, day-of rosters, and approved service hours. Coordinators can plan a shift, record who took part, and find the approved hours in each volunteer's service history. The Ovelle website distributes the desktop app.

## Try the desktop app

1. Open **Downloads** on the Ovelle website. Choose the Mac build for Apple silicon or Intel, or the Windows x64 build. Install or launch the downloaded app before going offline.
2. At **Create your organization**, choose **Sample workspace**. Follow the sample setup. If prompted for a sample username, use `fbla-sample`. This opens a fictional workspace without a real account.
3. Open **Volunteers** to find a record and view its approved service history. Open **Schedule** to see service shifts, opportunities, and the day-of roster.
4. Under **Service hours → Pending**, open a submission, review what was recorded, and approve it. Find it under **Approved** and in the volunteer’s service history.

The sample runs offline with fictional records. Reopen it to start from the same sample data.

## Walkthrough

The recording follows four steps in the coordinator's workspace: set up the sample, open a volunteer record, draft a shift, and approve service hours. The repository copy is `apps/web/public/media/ovelle-walkthrough.mp4`. The offline judging runbook is `docs/judging/fbla-demo.md`.

https://github.com/user-attachments/assets/084694bb-5ced-4bd9-ba7b-44d93e2df2c9

## How it works

- **Desktop** uses Electron, React, and TypeScript. Electron’s main process owns the on-device SQLite workspace and OS integration. The preload layer exposes a narrow command interface. React displays records and workflow state without direct access to the database or operating system.
- **Website** uses React, TypeScript, Vite, and Tailwind CSS. The desktop and website share React components and design tokens in `@ovelle/ui`, while keeping routing and platform-specific behavior in their respective apps.
- **Domain and data** use TypeScript commands and SQL constraints to keep related records consistent. For example, an approved-hours entry relates to a specific person and shift. The sample uses the local workflow without depending on a cloud login.
- **Why TypeScript?** It lets the team share typed request and response contracts between React, the desktop bridge, and the Worker. SQL keeps relationships and constraints with the data, while TypeScript checks workflow inputs and handles errors at application boundaries.

## What the cloud does

| Service | Contribution |
| --- | --- |
| **Cloudflare Workers, static assets, DNS, and TLS** | Serve the website and public release endpoints over HTTPS. Development uses a separate Worker for selected account and volunteer routes. |
| **Cloudflare D1 and SQLite** | D1 provides separate production and development databases with schemas managed by SQL migrations. The standalone desktop sample uses on-device SQLite. |
| **Cloudflare R2 and GitHub Releases** | R2 backs the legacy download route. The current public release catalog discovers packages on GitHub Releases. The public download store is not used for private volunteer records. |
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

Use `npm run check`, `npm run lint`, and `npm run build` for source verification. The demo-specific graphical test runs with `npm run check:fbla-demo` after building the desktop app.

## Libraries, assets, and credits

Direct and transitive package versions are recorded in the workspace manifests and `package-lock.json`. Major tools and libraries include Electron, React, Vite, TypeScript, Tailwind CSS, electron-builder, Playwright, Vitest, and the Inter font through Fontsource. The website’s **Image credits** page lists the Pexels photographers. The desktop pantry photograph is credited in `apps/desktop/src/renderer/src/assets/README.md`. Platform mark notices are in `packages/ui/assets/platform-marks-NOTICES.md`. The vendored OPAQUE client carries its own license under `src/cloudflare/stage0/auth/password/vendor/`. These notices do not grant a license to Ovelle itself. The repository does not include a project-wide license.
