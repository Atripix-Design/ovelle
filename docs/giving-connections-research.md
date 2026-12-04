# Giving: external connection research

These are candidates for organization-authorized, read-only data access. Square
has a fixture-tested authorization and review path deployed to development; it
is not registered, enabled, or verified with a live account. Stripe has fixture-tested
OAuth state, encrypted token escrow and serialized refresh, plus a fixture-tested
development HTTP and desktop review path for charges, refunds and disputes. It
has no app registration, provider-verified disconnect or live reconciliation.
JustGiving has fixture-tested confidential OAuth, encrypted token escrow, serialized
refresh and a development desktop consent path. A fixture-tested, bounded
30-day report preview uses Blackbaud's current documented operation and excludes
donor contact information. App registration, provider-verified disconnect and
live staging data access remain unverified. PayPal remains a research candidate.
Each requires provider registration and the correct consent and reconciliation
flow before its Connect button can be enabled. PayPal now has a fixture-tested
read-only transaction-page transport, but partner onboarding, delegated access,
reconciliation and live verification are not implemented.

| Source | Data available | Authorization and prerequisites |
| --- | --- | --- |
| Square | Payment and refund records; not every payment is a donation, so designation and donor matches require explicit confirmation. | A registered Square app and OAuth authorization are required. `PAYMENTS_READ` covers payment and refund reads, and `MERCHANT_PROFILE_READ` lists active and inactive locations so historical records are not silently missed; request customer permissions separately only if needed. Use Square IDs for deduplication and reconcile updates and refunds independently. List responses are eventually consistent. |
| Stripe | Payment and recurring subscription events. Payment outcomes, refunds and disputes require separate reconciliation. | Stripe directs new read-only integrations to Stripe Apps; Connect OAuth read-only is restricted to registered extensions. A Connect platform requesting read-write access requires broader permissions. Confirm the appropriate app and permissions before implementation. |
| PayPal | Transaction Search lists account transactions; classification and donor fields must be validated against real authorized account data. Transaction IDs alone are not unique, and reporting can lag by up to three hours. | Third-party access requires the PayPal partner network and the appropriate reporting permissions. Partner Referrals generates an account-specific onboarding URL; a generic login URL does not connect Ovelle. |
| JustGiving | Charity donation records, fundraising pages, payment summaries and custom codes are covered by read access. | A Blackbaud application, subscription key, registered redirect URI and `jgda.r` scope are required. An organization administrator or user with Marketplace permissions connects the application, then a user with JustGiving Data permission authorizes it with Blackbaud ID. The confidential client and refresh tokens belong on the server. |

Sources: [Square authorization](https://developer.squareup.com/docs/oauth-api/create-urls-for-square-authorization),
[Square payment listing](https://developer.squareup.com/reference/square/payments-api/list-payments),
[Square permissions](https://developer.squareup.com/docs/oauth-api/square-permissions),
and [Stripe Connect OAuth](https://docs.stripe.com/connect/oauth-reference),
[Stripe subscriptions](https://docs.stripe.com/api/subscriptions),
[PayPal Transaction Search](https://developer.paypal.com/api/transaction-search/v1),
[PayPal partner onboarding](https://developer.paypal.com/upgrade/wps/guide/Partner%20Integration/),
and [JustGiving Data developer guide](https://developer.blackbaud.com/skyapi/products/justgiving/data/developer-guide).
The JustGiving projection and route use [Blackbaud's operation metadata](https://developer.sky.blackbaud.com/mapi/apis/jg-data/operations/GetDonationsByDate?api-version=2023-03-01-preview),
which labels this operation preview, as well as its [donation report example](https://dataapi.justgiving.com/docs/resources/v1/Donations/GetDonationsByDate).

## Product and data boundaries

The connection drawer should explain the provider-specific data requested, the
organization and user granting access, and whether the integration is available.
Only offer Connect once a real authorization request can be created; a link to a
provider's general login is not a connection. Open authorization in the system
browser and complete it with a registered callback and verified state. Never put
client secrets or refresh tokens in the renderer.

Store source and external IDs for idempotent imports. Keep imported transactions,
manual records, pledges, scheduled future gifts, refunds and disputes distinct;
only confirmed received transactions contribute to received totals. An external
schedule does not authorize Ovelle to collect or modify future payments. Reconcile
provider updates and expose failures and freshness rather than presenting stale
or partial data as complete. Map funds and donors explicitly and preserve records
when a connection is revoked.

Provider marks used in the desktop list are from [Simple Icons](https://simpleicons.org/)
(CC0 icon artwork; provider names and marks remain their respective owners' trademarks).

## Square development configuration

The development Worker composes the Square sandbox adapter only when the trusted
`GIVING_SQUARE_ENABLED` binding is `true` and all of `GIVING_SQUARE_CLIENT_ID`,
`GIVING_SQUARE_CLIENT_SECRET`, `GIVING_SQUARE_VAULT_KEY` (a canonical base64url
32-byte key), and `GIVING_SQUARE_KEY_VERSION` are present. The callback is fixed
to `https://dev.ovelle.org/api/v1/giving/connections/square/callback`; it must be
registered exactly with Square. Store secrets in the provider's secret manager,
not in source control. The vault key must be independent of authentication keys.
Disabled or absent configuration leaves the adapter unavailable. Invalid Square
configuration affects only Square routes, not unrelated workflow requests.

The current implementation renews on use after seven days, but does not yet run
Square's recommended background renewal or alert on old credentials. Ambiguous
refresh and revocation outcomes deliberately block further automatic use. An
owner can revoke and reconnect after a confirmed unknown refresh; an in-flight
refresh claim or unknown revocation still needs an operator recovery path. Do not enable this registration until those gaps,
provider terms, database migration and recovery plan, and live sandbox behavior
have been verified. A saved authorization is not proof of a currently valid token;
the transaction review checks the provider before reading.

Square revocation targets the specific authorization reviewed by the owner;
callbacks started before a confirmed revocation in the same environment cannot
attach afterward. Matching records a request receipt, and unlinking targets the
specific link reviewed, so stale retries cannot recreate or remove a later match.

Stripe's documented user-facing app removal is through the Stripe Dashboard's
installed-apps page. Do not substitute Connect platform deauthorization for a
Stripe App without confirming that it applies to the registered app. Its access
tokens last one hour and refresh tokens rotate; a lost refresh response requires
recovery without reusing a potentially consumed token. The local adapter treats
charges as review candidates and withholds a net amount when refund or dispute
coverage is incomplete or inconsistent. An owner may explicitly match an eligible
USD charge to an existing received gift of the same net amount; this does not
import a gift or infer a donor. Active matches are unique across Square and Stripe.
Amounts and disputes can change later, so the checked time is shown and totals do
not silently update. Match and unlink retries are bound to their original request
and saved link respectively.
After an owner confirms removal at Stripe, Ovelle can retire the local saved
authorization and allow a fresh one; this does not itself revoke provider access.
Retirement is blocked while a refresh is in flight. After ten minutes, an
abandoned refresh is shown as needing attention; an owner who has removed the
provider app can retire the local authorization. The interrupted refresh is
recorded as unknown, its history is retained, and a late token cannot be saved.
Retirement does not verify or perform removal at the provider.

The development Stripe adapter remains off unless `GIVING_STRIPE_ENABLED` is
`true` and trusted `GIVING_STRIPE_CLIENT_ID`, `GIVING_STRIPE_DEVELOPER_KEY`,
`GIVING_STRIPE_INSTALL_LINK`, `GIVING_STRIPE_VAULT_KEY`, and
`GIVING_STRIPE_KEY_VERSION` bindings are present. The install link must come
from the registered app's Stripe test dashboard and the registered callback is
`https://dev.ovelle.org/api/v1/giving/connections/stripe/callback`. The vault
key must be independent of the authentication and Square keys. The registered
sandbox app supplies a channel-specific test link; an end-to-end authorization
and the required read permissions still need provider verification. App review,
provider-side removal, recovery, and live data also require verification.

The same adapter supports a separately configured production environment, but
remains disabled without explicit production bindings. Production must use a
live-mode developer key, an install link for the live Stripe App, its own vault
key and `https://ovelle.org/api/v1/giving/connections/stripe/callback` registered
with that app. A sandbox app or sandbox key cannot authorize live accounts. An
OAuth grant alone does not prove that payment, refund and dispute reads work;
verify these with the registered app before reporting a live connection ready.

JustGiving staging remains off unless `GIVING_JUSTGIVING_ENABLED` is `true` and
trusted `GIVING_JUSTGIVING_CLIENT_ID`, `GIVING_JUSTGIVING_CLIENT_SECRET`,
`GIVING_JUSTGIVING_SUBSCRIPTION_KEY`, `GIVING_JUSTGIVING_VAULT_KEY`, and
`GIVING_JUSTGIVING_KEY_VERSION` bindings are present. Register the exact callback
`https://dev.ovelle.org/api/v1/giving/connections/justgiving/callback` and use
an independent vault key. An organization administrator or user with Marketplace
permissions must connect the app in Blackbaud Marketplace and the consenting user
needs JustGiving Data permission; a Charity Admin role alone is not sufficient.
After the owner confirms disconnecting the app in Marketplace, the local saved
authorization can similarly be retired and replaced; provider removal is not
verified by Ovelle and the existing audit history is preserved.
Do not enable until registration, recovery and live staging behavior are verified.
Saved consent is not verified data access. The report is read-only, does not
import or total gifts, and fails closed if it exceeds the response limit.
