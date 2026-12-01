# Local guest workspace

The packaged desktop app can enter a guest workspace without a hosted account.
Electron main owns a separate SQLite database in the application's user-data
folder (`guest-workspace.sqlite`) and dispatches workflow requests to the same
organization, schedule, volunteer and staff-access handlers used by the hosted
backend. The renderer still sends only named operations through the validated
workflow bridge. The local adapter supplies fixed application SQL, foreign-key
enforcement and atomic batches; it does not accept SQL or an endpoint from the
renderer. A local-only synthetic principal satisfies the shared policy machinery;
it is created inside this isolated database and is never a hosted identity or
credential. Guest records are not uploaded or synchronized to an account.

The `guest-mode` marker chooses the workspace on restart. Exiting guest mode
removes only that marker; it does not delete the database. Entering again reopens
it. The database is protected by operating-system file permissions, not by an
application password or automatic encryption. Users must protect and back up the
device's application data. Packaged migrations are verified by name and hash and
applied atomically; mismatch or failure stops access instead of resetting data.
If the guest-mode marker exists but its database is missing, startup stops rather
than creating an empty replacement; restoring the database allows the workspace
to reopen. The desktop single-instance lock prevents two windows from independently owning
the same guest workspace.

Address autocomplete uses the existing network geocoder when available. Entering
an address manually remains available offline. Hosted account creation, invitations,
third-party services and features which are not implemented in the online app do
not become online services in guest mode. Guest and hosted workspaces are separate;
a future import or synchronization workflow must explicitly reconcile data rather
than silently replace either workspace.

## Onboarding event

A completed event step creates a program and its separate event location,
and an unpublished onboarding-event draft in the same guarded transaction as the
organization. The home office is stored on the organization and does not become a service location. The event has no invented date or capacity. Its optional image is a
bounded PNG, JPEG or WebP data URL, stored with the draft. The desktop accepts
images up to 20 MB and prepares larger images locally as WebP within the 1 MiB
storage limit. Adding dates creates a
schedule draft and links it to the original event in one guarded transaction; the
usual role and publish steps remain separate. Skipping the event creates no program
or event; the workspace allows adding a program later.

Development hosts event-draft routes and requires migration
`0019_onboarding_event_drafts.sql` in its D1 database. Delivery checks both the
table and migration record before publishing. A missing schema or unavailable
database blocks development delivery. The production public Worker does not host
workspace routes, and the production desktop guest workspace applies the same
migration from the package to its own local SQLite database. An unreviewed
Worker entry point blocks delivery. The pipeline never applies D1 migrations
or activates hosted identity.

The guest onboarding check can exercise a packaged executable by setting
`OVELLE_PACKAGED_DESKTOP_BINARY` to its absolute path. It runs in disposable
application-data directories, disables network requests, and checks event
creation, renderer navigation and volunteer creation, restart, scheduling, guest
exit and re-entry, the skipped-event path, concurrent renewal after the session
expires, exit while renewal is underway, and recovery after a missing database is
restored. The local workflow integration test
also exercises scoped roster, waitlist, readiness, hours and service-history reads
and checks that an approved hours decision persists after reopening the database.
On Linux, the packaged executable has been exercised this way; Mac and Windows
cross-packages were inspected for their migration resources, not run on those OSes.
