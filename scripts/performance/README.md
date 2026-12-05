# Ovelle desktop macOS benchmark

This benchmark launches the production-built renderer, preload and main process
in native Electron with normal graphics, sandbox and motion settings. It can
also drive a separately built app bundle via `OVELLE_PACKAGED_DESKTOP_BINARY`.
Do not mix packaged and unpackaged results. An isolated guest profile is seeded
through the real IPC and SQLite workflow using synthetic records. It does not
require the existing application profile, installed app, updater, hosted data or
credentials. This is not a measurement of hosted network latency.

## Run

Use the same Mac, native Node, Electron version, power source, OS and display
configuration for baseline and all candidates. Prefer AC power with the lid
open. Run serially in a logged-in, unlocked desktop session. Avoid builds or other benchmarks on the test Mac
during a run. Use the same driver and fixture for all known Git revisions.
Save a fresh result directory for each attempt, including rejected candidates.

```sh
npm ci
npm run build -w @ovelle/ui
OVELLE_STAGE0_ORIGIN=https://dev.ovelle.org npm run build -w @ovelle/desktop
caffeinate -dis node scripts/performance/macos-desktop.mjs ../baseline 25 4 100
node scripts/performance/compare-desktop.mjs ../baseline/measurements.jsonl
```

Arguments are output directory, workflow cycles per block, blocks and total
process launches. Each block starts with a fresh copy of the same seeded guest
profile and two discarded warm-up cycles. Four blocks with 25 measured cycles
give 100 observations per workflow action. Additional process starts run after
those blocks. They are cold process starts, not cold OS caches or cold boots.
At 12 starts, nearest-rank p95 and p99 both use the maximum. Use 100 starts
for baseline and final startup comparisons. Treat first contentful paint
and workspace readiness separately. The current
launch animation intentionally holds for 4.2 seconds before fading.

The workflow cycle exercises Today, directory loading and filtering, a
volunteer profile, creation dialog, real duplicate lookup, populated monthly
schedule, pending service hours, the report page and a real participation
report. The seeded corpus has published shifts but no pending hours. Time the
input until its expected outcome is visible, interactive and had a chance to
paint. The measured action includes local automation overhead and a display
frame floor. Playwright runs on the same Mac as Electron.

The JSONL contains each action, block, startup milestones and process CPU/RSS
samples. The report uses nearest-rank p50, p95 and p99, pooled across the fixed
action mix within each category. Summed Electron RSS can count shared memory
more than once. Work and idle CPU come from cumulative process counters. The
idle sample is a separate one-second window. Use
`OVELLE_BENCH_RAW_SUMMARY=1` with the comparison tool for per-action results.
Repeat small or inconsistent differences before attributing a gain. Report
flat and negative results too, with comparisons against both the previous
retained build and the original baseline.
