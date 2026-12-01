# Ovelle

**A volunteer-management application for nonprofits**
2026–2027 FBLA Coding & Programming

Ovelle is being built to help nonprofit teams organize volunteers and the work they do. Its desktop application, website, shared interface, and cloud backend live together in this repository. The intended scope includes volunteer records, scheduling, attendance, communications, and reporting; the [feature list](docs/feature-list.md) describes the planned modules in detail.

[Visit the website](https://ovelle.org) · [Explore development](https://dev.ovelle.org) · [View the feature scope](docs/feature-list.md)

> **Project status:** Ovelle is under active development. The website and desktop foundation are implemented, and a development-only backend exposes selected account and volunteer workflow routes. Planned features and locally tested security services should not be assumed to be available end to end in production. See the [development workflow surface](docs/operations/volunteer-development-surface.md) and [backend status](docs/operations/stage0-status.md) for evidence and limitations.

## Demonstration

**Full application and cloud demonstration: video forthcoming.**

The demonstration will follow an end-to-end application journey and show where cloud services support functionality and security. It should distinguish live interactions from local demonstrations and unfinished capabilities. This section will link to the recording when it is available.

## How the cloud supports Ovelle

| Service | Contribution to the project | Where to explore |
| --- | --- | --- |
| **Cloudflare Workers and static assets** | Serves the website and runs server-side routes without managing a continuously running application server. Development has a separate Worker entry for selected authentication and volunteer workflows. | [Worker](src/cloudflare/worker.ts), [development entry](src/cloudflare/worker-development.ts), [configuration](wrangler.jsonc) |
| **Cloudflare D1** | Provides SQLite-backed storage for application data and the identity and access services. Separate development and production databases help isolate changes; reviewed migrations define the schema. | [Migrations](migrations/), [backend](src/cloudflare/stage0/), [development surface](docs/operations/volunteer-development-surface.md) |
| **Cloudflare R2 and CDN** | Provides the legacy desktop download route and configured public download buckets; the current release catalog discovers packages through GitHub Releases. Public buckets are not a place for private volunteer data. | [Desktop downloads](docs/operations/desktop-downloads.md), [infrastructure operations](infra/README.md) |
| **Cloudflare Email Sending** | Provides the email binding used by the download-email route; development also has a separate authentication sender binding for selected account flows. Availability and end-to-end delivery depend on environment setup. | [Download email](src/cloudflare/download-email.ts), [configuration](wrangler.jsonc) |
| **Cloudflare DNS and TLS** | Connects the application and download domains to their respective services over HTTPS. Development and production use separate domains. | [Infrastructure operations](infra/README.md) |
| **Cloudflare Turnstile** | Supports abuse protection in the development authentication design. Configuration and local tests alone do not establish that a real user completed a live challenge. | [Development workflow surface](docs/operations/volunteer-development-surface.md), [HTTP security](docs/architecture/stage0-http-security.md) |
| **GitHub Actions and self-hosted runners** | Automates checks, packaging, and delivery for reviewed changes. This supports repeatable releases while separating build and publishing responsibilities. | [CI workflow](.github/workflows/ci.yml), [runner operations](docs/operations/self-hosted-ci.md) |

The backend also implements security boundaries such as sessions, authorization checks, and protected browser/native request paths. Their implementation and test evidence do not by themselves prove a complete deployed sign-in journey. See [HTTP security](docs/architecture/stage0-http-security.md) and [Stage 0 status](docs/operations/stage0-status.md).

## API and versioning

Requests reach the Cloudflare Worker over HTTPS. The development Worker at
`dev.ovelle.org` admits selected `/api/v1` account and volunteer workflow routes,
which use the development D1 database; the production Worker exposes the public
release and download-email services but does not expose the volunteer backend.
The desktop main process calls the native API using a bearer session; browser
sessions use cookies and CSRF protection. See the [development surface](docs/operations/volunteer-development-surface.md)
and [HTTP security](docs/architecture/stage0-http-security.md) for access boundaries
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

The desktop main process handles native responsibilities, while the preload bridge exposes controlled interfaces to the renderer. Shared UI lives in `packages/ui`; cloud data and security logic live in `src/cloudflare`. This separation makes it easier to change the interface, native integration, and backend independently.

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

Cloud-backed features require the corresponding environment and service configuration; starting the local interface alone does not establish a live cloud connection. See [infrastructure operations](infra/README.md) for deployment and environment details.
