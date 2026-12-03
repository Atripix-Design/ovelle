# Ovelle

**A volunteer-management application for nonprofits**
2026–2027 FBLA Coding & Programming

Ovelle is being built to help nonprofit teams organize volunteers and the work they do. Its desktop application, website, shared interface, and cloud backend live together in this repository. The intended scope includes volunteer records, scheduling, attendance, communications, and reporting; the feature list describes the planned modules in detail.

> **Project status:** Ovelle is under active development. The website and desktop foundation are implemented, and a development-only backend exposes selected account and volunteer workflow routes. Planned features and locally tested security services should not be assumed to be available end to end in production. See the development workflow surface and backend status for evidence and limitations.

## Demonstration

This walkthrough shows the FBLA demo setup, a volunteer record, a draft service shift, and the review and approval of submitted service hours. It uses fictional data in an isolated offline workspace. It does not demonstrate a volunteer-facing recruitment flow or live cloud services.

https://github.com/user-attachments/assets/bf04afb6-e4ea-4a14-b7a3-1e1682d12828

## Technology stack

- **Desktop:** Electron, React, TypeScript, electron-vite and electron-builder.
- **Website:** React, TypeScript, Vite and Tailwind CSS, served by Cloudflare Workers and static assets.
- **Backend and data:** Cloudflare Workers, D1 and SQL migrations; the desktop also has a local workflow.
- **Distribution and automation:** GitHub Actions, self-hosted runners, GitHub Releases and Cloudflare delivery services.

## How the cloud supports Ovelle

| Service | Contribution to the project | Where to explore |
| --- | --- | --- |
| **Cloudflare Workers and static assets** | Serves the website and runs server-side routes without managing a continuously running application server. Development has a separate Worker entry for selected authentication and volunteer workflows. | `src/cloudflare/worker.ts`, `src/cloudflare/worker-development.ts`, `wrangler.jsonc` |
| **Cloudflare D1** | Provides SQLite-backed storage for application data and the identity and access services. Separate development and production databases help isolate changes; reviewed migrations define the schema. | `migrations/`, `src/cloudflare/stage0/` |
| **Cloudflare R2 and CDN** | Provides the legacy desktop download route and configured public download buckets; the current release catalog discovers packages through GitHub Releases. Public buckets are not a place for private volunteer data. | `docs/operations/desktop-downloads.md`, `infra/README.md` |
| **Cloudflare Email Sending** | Provides the email binding used by the download-email route; development also has a separate authentication sender binding for selected account flows. Availability and end-to-end delivery depend on environment setup. | `src/cloudflare/download-email.ts`, `wrangler.jsonc` |
| **Cloudflare DNS and TLS** | Connects the application and download domains to their respective services over HTTPS. Development and production use separate domains. | `infra/README.md` |
| **Cloudflare Turnstile** | Supports abuse protection in the development authentication design. Configuration and local tests alone do not establish that a real user completed a live challenge. | `docs/operations/volunteer-development-surface.md`, `docs/architecture/stage0-http-security.md` |
| **GitHub Actions and self-hosted runners** | Automates checks, packaging, and delivery for reviewed changes. This supports repeatable releases while separating build and publishing responsibilities. | `.github/workflows/ci.yml`, `docs/operations/self-hosted-ci.md` |

The backend also implements security boundaries such as sessions, authorization checks, and protected browser/native request paths. Their implementation and test evidence do not by themselves prove a complete deployed sign-in journey. See HTTP security and Stage 0 status.

## API and versioning

Requests reach the Cloudflare Worker over HTTPS. The development Worker at
`dev.ovelle.org` admits selected `/api/v1` account and volunteer workflow routes,
which use the development D1 database; the production Worker exposes the public
release and download-email services but does not expose the volunteer backend.
The desktop main process calls the native API using a bearer session; browser
sessions use cookies and CSRF protection. See the development surface
and HTTP security for access boundaries
and rollout limitations.

New HTTP API routes use a major version in the path, currently `/api/v1`.
`GET /api/v1/releases` returns the desktop release catalog and
`POST /api/v1/download-email` requests a download email. Existing unversioned
`/api/releases` and `/api/download-email` remain compatibility aliases for
older clients; remove them only after supported clients have migrated and a
retirement has been announced. `/health` and `/downloads/` are operational and
file-delivery routes, not versioned JSON API endpoints. Additive compatible changes
may remain in v1; breaking changes require a new major path and a migration plan.
Actual endpoint availability depends on the deployed environment and its bindings.

## Repository structure

```text
ovelle/
├── apps/
│   ├── desktop/          Electron main process, preload bridge, renderer, and local workflow
│   ├── web/              React website
│   └── shared/           Application-level UI shared by the website and desktop
├── packages/ui/          Shared React components, design tokens, and assets
├── src/cloudflare/       Workers, API routes, and backend services
├── migrations/           D1 schema migrations
├── tests/                Backend and Worker tests
├── docs/                 Feature scope, architecture, design, and operations
├── infra/                Infrastructure and operational documentation
├── architecture/         Code ownership and dependency rules
├── scripts/              Build, verification, and delivery tooling
├── .github/workflows/    GitHub Actions workflows
└── wrangler.jsonc        Cloudflare environments and bindings
```

### Desktop application

`apps/desktop/src/main` handles application windows, operating-system integration and native services. `apps/desktop/src/preload` exposes controlled interfaces between the main process and the React renderer in `apps/desktop/src/renderer`. Contracts define the interfaces shared across those boundaries, and `local-workflow` contains local data and workflow logic. Electron uses electron-vite for development and builds, and electron-builder for packaging.

### Website and shared interface

`apps/web` contains the React and Vite website, including its pages and legal content. `apps/shared` holds application-level interface code used by the web and desktop applications; `packages/ui` provides reusable components, styles, design tokens and assets. The website can request the release catalog and download email through the Worker.

### Serverless API and data

`src/cloudflare` contains the Worker entry points and server-side routes. Its `stage0` directory separates authentication, access, domain and volunteer services from HTTP handling. D1 bindings provide database access, and `migrations` records schema changes. Environment-specific bindings and domains are configured in `wrangler.jsonc`. See `docs/operations/volunteer-development-surface.md` and `docs/architecture/stage0-http-security.md` for the current access boundaries and limitations.

## Run locally

Install Node.js 22.12 or later and npm, then from the repository root:

```bash
npm ci
npm run dev:web
```

To run the Electron application in a graphical session:

```bash
npm run setup -w @ovelle/desktop
npm run dev:desktop
```

For source checks and builds:

```bash
npm run check
npm run lint
npm run build
```

Cloud-backed features require the corresponding environment and service configuration; starting the local interface alone does not establish a live cloud connection. See infrastructure operations for deployment and environment details.

## License

No license file is currently included in this repository.
