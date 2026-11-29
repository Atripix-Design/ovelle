# OPAQUE password candidate: compatibility evidence

This is groundwork toward email-and-password sign-in, not an enabled login method.
The package `@serenity-kit/opaque` is pinned to 1.1.0; the web client imports it
on demand, while no application Worker imports it. Do not create live password
credentials, expose password routes, or infer production readiness from this test.

Migrations `0020_password_credential_records.sql` and `0021_password_registration_transactions.sql`
and the internal password service provide an append-only first-credential
storage boundary for an existing verified account. They are not connected to an
HTTP route; these migrations are not applied by this code change.
The service checks a live, recent browser session and requires passkey assurance
for owners and admins, then atomically checks account status, rejects overwrites,
and records a credential and audit event. A distinct random selector and browser
binding are hashed in a five-minute session-bound transaction, consumed atomically
with the first credential; cross-session, expired and replayed completion fail.
A versioned active pointer leaves room for a future reviewed reset without deleting
prior records. Storage now requires a process-local one-use proof after an OPAQUE
login using the proposed credential. An encrypted ticket binds server ephemeral
state to account, session, transaction, browser binding, credential digest, setup
ID and setup digest. Future HTTP composition must select trusted keys and server
implementation, enforce Origin, CSRF and rate limits, and verify and write in one
request.

Migration `0022_password_login_transactions.sql` and the internal login service
add a browser-bound, five-minute OPAQUE exchange with encrypted ephemeral state,
per-identity and per-IP attempt budgets, and an atomic check of the account
security epoch, enabled and verified status, active credential version, and
transaction consumption when issuing a password session. Unknown accounts use
the protocol's fake response path. There is no public adapter or deployed crypto
implementation, and equal response lengths do not establish equal timing.

Migration `0023_password_signup_transactions.sql` and internal signup services
add explicit email confirmation tied to the initiating browser, followed by a
proof of the proposed OPAQUE credential. They commit the new verified account,
credential, first session and audit in one guarded batch, without granting an
organization membership. Existing addresses suppress delivery, and an account
claimed during the ceremony prevents completion. These services are not exposed
by an HTTP route; verification mail for this flow is not yet a working public
journey. Public email recovery is not yet available.

Migration `0024_password_reset_transactions.sql` and internal reset services
add browser-bound email verification and proof of a replacement credential. A
single guarded write appends the new credential version, moves its active pointer,
increments the account security epoch, revokes sessions and appends a reset event.
The reset does not issue a session. Organization owners and active admins are
ineligible for email-only reset, including if their role changes before commit;
the existing stronger recovery remains separate. This has no public adapter or
deployed mail journey.

The internal password HTTP adapter provides exact Origin checks, prelogin and
flow-bound CSRF, flow-specific Turnstile actions, bounded input and per-IP
admission before external or cryptographic work. Its selectors and bindings use
host-only, HttpOnly, Strict cookies, and conflicts map to generic authentication
errors. The adapter is not routed by the public Worker. Tests exercise its HTTP
flow with synthetic OPAQUE in workerd; they do not establish real inbox delivery,
enumeration resistance, hosted CPU headroom or key-management readiness.

The web client uses the pinned OPAQUE library and the same Argon2id parameters as
the fixture. It sends protocol messages rather than the plaintext password. The
email/password controls appear only when trusted prelogin configuration advertises
`passwordEnabled`; no deployed backend currently advertises that capability.
An isolated Chromium run exercised a synthetic login and checked its request
bodies, and the web-client test covers signup, reset and login with synthetic
credentials. These do not establish live inbox delivery or hosted authentication.
Ticket encryption uses a random 96-bit AES-GCM nonce and a separate 32-byte key.
Before rollout, define key generation, protected storage, instance consistency,
rotation, and an operation bound to keep nonce collisions acceptably unlikely;
rotation invalidates in-flight tickets. Do not reuse the OPAQUE setup as this key.

`npm run test:stage0-opaque-fixture` checks the exact published ESM JavaScript and
embedded WebAssembly SHA-256 values. It replaces the package's dynamic compilation
with a static workerd module only in an in-memory fixture. The test connects the
unmodified Node client to the adapted Worker server using synthetic credentials,
and exercises registration, matching login keys, wrong password, malformed finish,
and equal unknown-account response lengths. It cannot establish response timing
indistinguishability, account authorization or resistance to application attacks.
The package's published [2023 security review](https://7asecurity.com/reports/pentest-report-opaque.pdf)
predates this fixture and does not audit this adaptation or Ovelle's integration.
`npm run test:stage0-opaque-boundary` also exercises the real synthetic OPAQUE
exchange through the email signup, reset, encrypted proof and login boundaries and ephemeral D1, with
tampered tickets, altered records, wrong finish, credential changes, disabled
accounts and replay checks. It uses a test-only
adapter and synthetic setup; it is not the deployed application.
Its initial browser session is trusted fixture setup, not a real password login.

An isolated, bearer-protected development-account Worker with no Ovelle data or
bindings completed 15 synthetic requests with a 10 ms limit, and was deleted with
absence confirmed. Cloudflare reported CPU p50 2,292 and p99 8,091 microseconds
over 17 mixed requests including health checks. This small sample is not per-operation
or sustained headroom evidence. The actual application also incurs request admission,
D1, rate limits, session issuance and authorization costs; it has not been measured.

Before an application integration can issue sessions publicly, it needs a reviewed credential
lifecycle including verified-email enrollment and reset, safe server setup storage,
backup and rotation, deliberate account recovery, bounded untrusted input, fake
unknown-account responses, rate limits and browser-bound single-use transactions.
The finish must atomically guard the credential version, account security epoch,
enabled status, verified email and transaction consumption together with session
issuance; `issueSession` alone does not verify a password credential. Password
sessions must continue to obey organization SSO policy and live D1 authorization.
Run race, replay, enumeration, recovery, tenant, session and real browser tests,
plus hosted end-to-end CPU/concurrency and cleanup verification before enabling it.
Neither the local fixture nor successful hosted protocol calls satisfy these gates.
