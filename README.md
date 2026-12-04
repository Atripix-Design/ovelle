# Ovelle

**Volunteer management for nonprofits**

2026–2027 FBLA Coding & Programming · Serving the Community

Ovelle gives nonprofit coordinators one desktop workspace to plan shifts, manage rosters, confirm attendance, and approve service hours. Coordinators can see approved time in a volunteer's history or summarize attendance, service hours, and pending reviews in a date-filtered participation report.

## Try the desktop app

1. Open **Downloads** on the Ovelle website. Choose the Mac build for Apple silicon or Intel, or the Windows x64 build. Install or launch the downloaded app before going offline.
2. At **Create your organization**, choose **Sample workspace** and follow the setup. If prompted for a sample username, enter `fbla-sample`.
3. Open **Schedule** to see when volunteers are needed. Open the **Day-of roster** to see who is assigned to a shift.
4. Under **Service hours → Pending**, review and approve a submitted time entry. Open the volunteer’s record under **Volunteers** to see the approved time in their service history.

5. In **Reports**, set a date range, filter for shifts needing attention, and select **Download CSV** to save the results.

The sample runs offline with fictional records. Reopen it to start from the same sample data.

## Walkthrough

The recording shows how to set up the sample, open a volunteer record, draft a shift, and approve service hours. The repository copy is `apps/web/public/media/ovelle-walkthrough.mp4`.

https://github.com/user-attachments/assets/084694bb-5ced-4bd9-ba7b-44d93e2df2c9

## How it works

- **Desktop.** Electron owns the on-device SQLite workspace and operating-system access. The React interface sends specific requests through a typed bridge instead of accessing those resources directly.
- **Website.** React, Vite, and Tailwind CSS power the public site. It shares controls and design tokens with the desktop app through `@ovelle/ui`. Each app keeps its own routing and platform behavior.
- **Workflow and data.** TypeScript gives the interface, desktop bridge, and cloud backend a shared vocabulary for requests and responses. SQL keeps the records linked. For example, approved hours come from a submission tied to a volunteer’s shift assignment.

## What the cloud does

| Service | Contribution |
| --- | --- |
| **Cloudflare Workers, static assets, DNS, and TLS** | Serve the website, account forms, volunteer opportunities, and desktop release endpoints over HTTPS. Production and development use separate Workers. |
| **Cloudflare D1 and SQLite** | D1 provides separate production and development databases with schemas managed by SQL migrations. The standalone desktop sample uses on-device SQLite. |
| **Cloudflare R2 and GitHub Releases** | GitHub Releases hosts the packages shown in the public download catalog. R2 supports the older download route. |
| **Cloudflare Email Sending and Turnstile** | Email Sending uses separate senders for account messages and desktop download links. Turnstile protects account forms from abuse. |
| **GitHub Actions on self-hosted runners** | Runs build and verification tasks, packages the desktop app, and deploys reviewed changes. |

The production website lists published volunteer opportunities. Access to personal shifts and service records requires sign-in. The Worker source is in `src/cloudflare/`, and its deployment configuration is in `wrangler.jsonc`.

## Where to find the code

| Path | Responsibility |
| --- | --- |
| `apps/desktop/src/{main,preload,contracts}` | Native windows, session and workflow wiring, and the typed bridge exposed to React. |
| `apps/desktop/src/{renderer,local-workflow}` | Coordinator workspace and the on-device workflow/database adapter. |
| `apps/web`, `apps/shared`, `packages/ui` | Website, shared app screens, and reusable interface components. |
| `src/cloudflare`, `migrations`, `tests` | Worker entry points, domain commands, storage schema, and backend verification. |
| `infra`, `architecture`, `scripts`, `.github/workflows` | Infrastructure, dependency rules, verification, and release automation. |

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

OpenAI Codex assisted with implementation, automated testing, and release preparation, including service-hours validation, its Electron tests, and deployment tooling. The coordinator workflow shown here runs offline without an AI service.

## Image credits

These photographs are from Pexels and are used under the Pexels License. The numbers identify the original photos.

- Zack Gilbert. *Community Gardening Project in Bloomington*. Pexels, photo 39778110.
- Edwardo Calles. *View of a Coastline*. Pexels, photo 12770564.
- Inna Rabotyagina. *People Carrying Black Trash Bag while Walking on the Shore of a Beach*. Pexels, photo 8018592.
- Anna Shvets. *Volunteers Standing on Green Grass Field while Smiling at the Camera*. Pexels, photo 5029855.
- Julia M Cameron. *People Preparing Food Packs*. Pexels, photo 6995247.

## Libraries and licenses

Package versions are recorded in the workspace manifests and `package-lock.json`. The project uses Electron, React, Vite, TypeScript, Tailwind CSS, electron-builder, Playwright, Vitest, and Inter via Fontsource. Platform mark notices are in `packages/ui/assets/platform-marks-NOTICES.md`. The vendored OPAQUE client’s license is under `src/cloudflare/stage0/auth/password/vendor/`. The third-party notices do not license Ovelle itself.
