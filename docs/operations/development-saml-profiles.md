# Development SAML profiles

The development Worker accepts the SAML start, callback and contact-enrollment
routes. A profile must be configured before an organization can use them; an
unconfigured or malformed profile fails closed. This does not configure an
identity provider or establish that any real organization can sign in.

`AUTH_SAML_PROFILES` is an operator-controlled JSON array of at most 16 objects.
Each object has exactly `connectionId`, `connectionVersion`, `organizationId`,
`issuer`, `audience`, `entryPoint`, `nameIdFormat`, and `signingKeys`; the optional
`spSigningKey` contains an RSA private key when signed requests are required.
Use the provider's reviewed issuer, HTTPS SSO entry point, and one to three
reviewed RSA signing certificates or public keys. The name ID format must be
persistent or unspecified, and the audience must match the service provider
configuration. The callback is the configured development origin followed by
`/api/v1/auth/saml/callback`. Use a protected Worker secret for the profile
binding, especially when it contains a private key; do not commit it or log it.

Each profile must match an enabled `identity_connections` row on ID, organization,
issuer, and version. The ID is the organization SSO code entered by the user;
it selects only this server-owned profile and cannot provide endpoints or keys.
On changes, review provider metadata out of band, update the profile and version
with the corresponding connection record, and test using an authorized identity.
Disabling the connection denies new use. Transactions bind the settings snapshot
and reject changes during an in-flight sign-in. Do not create or change an
organization, connection, identity provider or secret from this document alone.

The browser test matrix uses isolated signed fixtures, not a live provider. Before
claiming readiness, verify actual provider registration, certificate rotation,
email delivery and enrollment, tenant isolation, revocation, and desktop handoff
against the deployed development environment.
