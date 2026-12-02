# Staff access design notes

The self-hosted Ovelle Penpot file **Ovelle Website — Manual Design Workspace**
(`3f4019e5-585c-8076-8009-081b5fb70ac4`), page **09 App experience**
(`d23105c8-961f-80fe-8008-f3bf1c552da5`), contains the original staff reference
and these 1920 × 1080 implementation boards:

- **03 · Staff access — desktop implementation**: owner email, empty invitations,
  and passkey guidance (`ff69af7f-1891-8023-8009-0824f08cafd5`).
- **03a · Invite staff — desktop implementation**: invitation dialog with linked
  Ovelle fields, selects, checkboxes and buttons (`ff69af7f-1891-8023-8009-0825202ece11`).
- **03b · Edit staff access — desktop implementation**: permission list and scoped
  selectors (`ff69af7f-1891-8023-8009-08256d5595ee`).

The original board uses a table and persistent detail panel. The current desktop
uses an Administration tab, stacked panels and dialogs composed from the existing
`RecordRow`, `RecordDialog`, `Button`, `Field`, `Select`, `Checkbox` and
`LoadingBoundary` components. The implementation boards document that composition;
navigation icon selection and button dimensions are illustrative rather than
pixel-identical. The invitation board groups person, scope and permissions and shows the coordinator
permission choices. Its previous hierarchy is preserved on the adjacent board
`ff69af7f-1891-8023-8009-086acb9b43d0`. The board is illustrative: the desktop
uses a scrollable shared dialog with a close control, a cancel action, additional
scopes, and conditional administrator permissions. The edit board does not illustrate
every interaction and error state.

The earlier cloud Penpot copy remains separate and is not automatically synced to
the self-hosted file. The rendered owner and invitation states were inspected
locally at 1440 × 900 and 320 × 800 with fixture data. These checks do not establish
live delivery or cover all material, transparency and theme variants.

The revised invitation layout was inspected in the local desktop renderer at
1920 × 1080 and 320 × 800 with fixture data. The revised self-hosted Penpot board was exported and visually inspected at
1920 × 1080.

The desktop now uses two independently expandable shared FAQRow controls for
permission groups, with selected counts. The self-hosted invitation board still
shows the earlier static groups; update its linked disclosure instances and inspect
both open and closed states when the dedicated editor session is available.
