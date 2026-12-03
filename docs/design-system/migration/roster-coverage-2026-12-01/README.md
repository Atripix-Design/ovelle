# Combined roster and coverage

The editable desktop reference is `Schedule · Combined roster and coverage` on
`13 Desktop workspace — Connected records` in the Ovelle Penpot workspace.
Its board ID is `b17a1ec6-b98c-80b7-8009-0812d109b4b9`; it was derived from
`Schedule · Pantry sort roster` and `Schedule · Pantry sort coverage`. The add
button remains an instance of the existing Ovelle button component. The board
shows coverage, attendance, assignment requirements, and the waitlist on one
scrolling page; the prior separate coverage and readiness boards are retained
as historical references.

The desktop renderer uses its current compact workspace shell, while the source
board retains the earlier wide navigation rail and shift heading. The source
board is an illustrative populated state: live assignment and waitlist records,
loading, errors, pagination, and narrow layouts are implemented by the renderer
and are not represented as separate board variants. It also shows sample
attendance labels and role names rather than live data. The summary source
retains a status pill where the renderer presents held places as a text metric.
Do not infer exact visual parity from this board alone.

The renderer keeps attendance, requirement reviews, and waitlist data in their
existing permission-scoped services. Opening a case does not assign a volunteer;
assignment and capacity are still checked by the service. An uncertain case
creation can be retried with the original idempotency key. Lists report partial
results and provide pagination instead of claiming a complete empty state.
