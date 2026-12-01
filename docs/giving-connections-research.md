# Giving: external connection research

These are candidates for a future organization-authorized, read-only import. They
are not currently connected or implemented. A provider account, app registration,
permissions, credentials, callback configuration and reconciliation service are
needed before a Connect button can start a real authorization flow.

| Source | Data available | Authorization and prerequisites |
| --- | --- | --- |
| Stripe | Payment and recurring subscription events. Payment outcomes, refunds and disputes require separate reconciliation. | Stripe directs new read-only integrations to Stripe Apps; Connect OAuth read-only is restricted to registered extensions. A Connect platform requesting read-write access requires broader permissions. Confirm the appropriate app and permissions before implementation. |
| PayPal | Transaction Search lists account transactions; classification and donor fields must be validated against real authorized account data. | Third-party access requires the appropriate PayPal partner integration and permissions. Partner Referrals generates an account-specific onboarding URL; a generic login URL does not connect Ovelle. |
| JustGiving | Charity donation records and payment summaries. | A Blackbaud application, subscription key, registered redirect URI and `jgda.r` scope are required. A charity administrator connects the application in Marketplace, then a permitted user authorizes it with Blackbaud ID. The confidential client and refresh tokens belong on the server. |

Sources: [Stripe Connect OAuth](https://docs.stripe.com/connect/oauth-reference),
[Stripe subscriptions](https://docs.stripe.com/api/subscriptions),
[PayPal Transaction Search](https://developer.paypal.com/api/transaction-search/v1),
[PayPal partner onboarding](https://developer.paypal.com/upgrade/wps/guide/Partner%20Integration/),
and [JustGiving Data developer guide](https://developer.blackbaud.com/skyapi/products/justgiving/data/developer-guide).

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
