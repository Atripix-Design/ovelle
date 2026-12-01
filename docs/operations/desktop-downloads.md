# Desktop download delivery

The Ovelle website serves its catalog through `/api/releases`. Development uses
the newest published `desktop-dev-<source SHA>` GitHub prerelease. Production
uses the stable release marked **Latest** on GitHub. The catalog returns the
release's real asset URLs for Mac Apple silicon DMG, Mac Intel DMG and Windows
x64 EXE. Missing files are unavailable. A GitHub error never turns into a
guessed download URL. The catalog can be cached for 60 seconds.

On a push to an application branch, the isolated publisher receives the builds
from that run. It checks the branch head and checkout, uploads the three
packages to a draft, compares GitHub's reported SHA-256 digests and sizes with
the local packages, and rechecks the source before publishing. Production
releases are marked Latest. Development releases are prereleases and cannot
become the production download. CI then checks the site's catalog and reads
the DMG trailer or EXE header bytes via each public download URL.

The packaging artifact in GitHub Actions is temporary and deleted by cleanup.
Published GitHub Release assets are durable and independent of Actions
retention. R2 uploads and old `/downloads/<filename>` routes are retained for
existing links. The website no longer needs R2 to resolve the buttons, and it
does not need a webhook when a new GitHub Release is published.
The legacy aliases send `Cache-Control: no-store` because their filenames are
reused. After publishing, CI gives the mutable aliases a bounded interval to
match the shipped package sizes before it accepts their metadata and downloads.

The macOS DMGs contain `Ovelle.app` and an Applications shortcut. They are not notarized. Older published ZIP assets remain available. Download validation
does not by itself prove that an installer was launched on its target OS.

## Production promotions

The non-secret runner group accepts trusted branch workflow refs, not synthetic
pull-request merge refs. Bring the current main base into development, ensure the
promotion PR has the exact development head, and wait for that SHA's push run to
pass the required build, typecheck, and lint checks plus browser acceptance.
Main branch protection is unchanged. A push to main after the protected merge
builds and publishes its separate stable release.

For a scoped promotion that excludes unrelated development changes, base a
`codex/*-production` branch on current main. The branch's unchanged or reviewed
CI workflow may be individually admitted to the non-secret builder group for
validation. An actual push on that ref submits the required checks for the PR's
head SHA. Those jobs neither package desktop releases nor deploy. Remove the
temporary builder admission after validation. Only the protected merge to main
can trigger production delivery.

## Database changes

Desktop release and website deployment do not write database schemas. If a new
environment needs download email, an authorized D1 operator applies
`migrations/0001_download_email_limits.sql` separately using database-scoped
credentials. Direct desktop downloads do not depend on email readiness.

### Apple silicon development updater

The per-user LaunchAgent checks development every 30 seconds. It waits for
successful delivery of the branch head, then verifies the signed manifest and
caches the package while Ovelle is busy. A cached package is verified again
before mounting. The app grants a restart only after rechecking workspace
state. An idle directory or schedule can restart while its window is in the
background. Setup drafts, editors, dialogs, and native workflow commands defer
replacement. A previously running app reopens in the background, and the
previous bundle is retained for recovery.

An owner can opt in on a specific Mac by setting
`OVELLE_DEVELOPMENT_AUTO_QUIT=1` in that LaunchAgent. After package verification,
the updater can request a normal macOS quit even when the app's restart gate
declines. A declined quit leaves the installed bundle in place. Enable this
only when app drafts can be discarded during an update.


### Returning from browser sign-in

After device approval and the loopback exchange, the browser displays **Open
Ovelle**. Clicking it opens the installed app through the OS-registered
`ovelle://open` handler. Chrome may prompt before launching the handler, subject
to its settings and prior choices. The link brings Ovelle forward and never
contains authentication data. If the browser does not launch the app, switch back
to the app manually. The Mac bundle declares the protocol. The Windows portable
build registers its launcher when first run.
