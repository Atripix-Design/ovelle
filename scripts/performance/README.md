# Windows desktop diagnostic

Set `OVELLE_AUDIT_ROOT` to an existing absolute directory outside the workspace
and use a new child directory for each output. Select `OVELLE_BENCH_MODE` as
`diagnostic` or `prebaseline`; neither claims validated process accounting.
Set the matching `OVELLE_BENCH_FIXTURE_DATE` and optionally
`OVELLE_BENCH_FIXTURE` to a synthetic fixture. Run timed work serially.
The optional `OVELLE_AUDIT_FAILURE_DIR` controls sample-audit failure images.