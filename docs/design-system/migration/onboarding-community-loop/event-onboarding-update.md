# Event onboarding update

The existing Penpot source is **10 Onboarding — Community Loop** in file
`51f2d744-23b9-8138-8008-f3bdd65662b2`. Its original 1920×1080 event board
`cb37fa3a-905d-809a-8009-024a86240997` was inspected as a reference. It predates
the event address, cover uploader, live preview and account/guest step.

The updated Penpot boards are `02 · Create an event — 2026 update`
(`8cd19e0b-3df0-8073-8009-043c460fa4df`) and `03 · Create your account — 2026 update`
(`8cd19e0b-3df0-8073-8009-043cf4d3ae36`), both 1920×1080. They preserve
the original source boards and use linked Field, Button and FileUpload instances.
The editable FileUpload variant container is `8cd19e0b-3df0-8073-8009-043bbf9c0705`
on **05 Components**, with default, drag-over, selected, error, disabled and
focus states in Light/Dark and Solid/Glass variants. Penpot's Glass variants use
an illustrative opacity and background blur; continuous frost and reduced
transparency are runtime settings and need visual comparison over actual backdrop
content. Hover and pressed have no distinct visual treatment; loading and success
belong to the caller, while selection is represented by the Selected state. The
Penpot description field is a single-line Field
instance while the renderer uses a two-row textarea; the fixture cover image is
a solid-color test image. These are documented design differences, not a parity claim.

`event-onboarding-1920.png` records the implemented renderer at 1920×1080 using
fixture data and a synthetic solid-color test image. It is implementation evidence, not a
Penpot source capture.

The FileUpload React component supports default, drag-over, selected, invalid,
focus and disabled states, plus the shared theme/material/frost and transparency
settings. Upload progress belongs to the caller. Its input is an accessible native
file picker; drag and drop is an additional interaction. The Electron fixture
covers both drop and picker, rejected multi-file drops, local image preparation,
separate office/event addresses, guest persistence, skip and scheduling. The
shared component gallery covers loaded/skeleton behavior in both consumers.

## Compact onboarding tide

The desktop renderer uses three fine dashed ribbons that climb from the bottom
toward the right edge over a pale blue wash. This adapts the supplied account-step
reference's artwork, not its proposed workspace card or layout. The existing art
slot and narrow-screen behavior are unchanged. The decorative vectors drift on
independent transform-only loops and freeze for system or app reduced motion.
They have no loading, material, or interaction states. The website footer keeps
its existing interactive character tide. The Penpot account board predates this
artwork adaptation and was not updated because no editor was connected.
