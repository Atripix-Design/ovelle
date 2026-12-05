// Keep action-level distributions and show the pooled category distributions
// only for a constant action mix. Positive deltas mean less time or resource use.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { basename, dirname } from 'node:path'

const percentiles = [.50, .95, .99]
const summarize = samples => {
  const sorted = samples.slice().sort((a, b) => a - b)
  return { n: samples.length, values: percentiles.map(p => sorted[Math.ceil(sorted.length * p) - 1]) }
}

function add(groups, key, value) {
  if (!Number.isFinite(value)) return
  if (!groups.has(key)) groups.set(key, [])
  groups.get(key).push(value)
}

async function readRun(file) {
  const rows = (await readFile(file, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  const environment = rows[0]
  const end = rows.at(-1)
  assert.equal(environment.kind, 'environment')
  assert.equal(end.kind, 'complete', `Incomplete run: ${file}`)
  const powers = new Set([environment.power, end.power, ...rows.filter(r => r.kind === 'block').map(r => r.power)])
  assert.equal(powers.size, 1, `Power source changed during ${file}`)
  const categories = new Map(), actions = new Map(), resource = new Map()
  for (const row of rows) {
    if (row.kind === 'sample') {
      add(categories, row.category === 'startup' ? 'Workspace ready (ms)' : row.category + ' (ms)', row.ms)
      add(actions, row.action, row.ms)
      add(categories, 'First contentful paint (ms)', row.paint?.['first-contentful-paint'])
    }
    if (row.kind === 'resource' || row.kind === 'idle') {
      const before = new Map(row.before.map(p => [p.pid, p]))
      const prefix = row.kind === 'idle' ? 'Idle' : 'Workflow'
      assert(row.after.length > 0, 'No processes found')
      if (row.after.every(p => p.rssKiB !== null)) {
        add(resource, prefix + ' summed RSS (MiB)', row.after.reduce((a, p) => a + p.rssKiB, 0) / 1024)
      }
      const deltas = row.after.map(p => p.cpuSeconds === null || before.get(p.pid)?.cpuSeconds == null ? NaN
        : p.cpuSeconds - before.get(p.pid).cpuSeconds)
      if (deltas.every(Number.isFinite)) {
        add(resource, prefix + ' CPU work (ms)', deltas.reduce((a, b) => a + b, 0) * 1000)
      }
      assert(row.intervalMs > 0)
      add(resource, prefix + ' average CPU (% of one core)',
        deltas.reduce((a, b) => a + b, 0) * 100_000 / row.intervalMs)
    }
  }
  for (const [action, values] of actions) {
    const expected = action === 'process-to-workspace' ? Math.max(environment.blocks, environment.launches)
      : environment.blocks * environment.loops
    assert.equal(values.length, expected, `${file}: incomplete samples for ${action}`)
  }
  const summarizeMap = map => Object.fromEntries([...map].map(([key, values]) => [key, summarize(values)]))
  return { name: basename(dirname(file)), environment, categories: summarizeMap(categories),
    resources: summarizeMap(resource), actions: summarizeMap(actions) }
}

const files = process.argv.slice(2)
assert(files.length, 'Pass measurements.jsonl paths in stage order, starting with baseline')
const runs = await Promise.all(files.map(readRun))
const baseline = runs[0]
for (const run of runs.slice(1)) {
  for (const key of ['macOS', 'model', 'arch', 'memoryBytes', 'fixtureCount', 'shiftCount', 'power', 'packaged']) {
    assert.deepEqual(run.environment[key], baseline.environment[key], `Mismatch in ${key} for ${run.name}`)
  }
  assert.deepEqual(Object.keys(run.actions), Object.keys(baseline.actions), 'Action mix changed')
}

if (process.env.OVELLE_BENCH_RAW_SUMMARY === '1') console.log(JSON.stringify(runs, null, 2))
else {
  const gain = (from, to) => from > 0 ? ((from - to) * 100 / from).toFixed(1) + '%' : '—'
  console.log('| Stage | Category / resource | Samples | P50 | P95 | P99 | vs previous P50 / P95 / P99 | vs baseline P50 / P95 / P99 |')
  console.log('|---|---|---:|---:|---:|---:|---|---|')
  for (const [index, stage] of runs.entries()) {
    const previous = runs[index - 1]
    const compare = (ref, family, name, values) => ref?.[family][name]?.values
      .map((before, i) => gain(before, values[i])).join(' / ') ?? '—'
    for (const family of ['categories', 'resources']) {
      for (const [name, { n, values }] of Object.entries(stage[family])) {
        console.log(`| ${stage.name} | ${name} | ${n} | ${values.map(v => v.toFixed(2)).join(' | ')} | ${compare(previous, family, name, values)} | ${compare(index ? baseline : undefined, family, name, values)} |`)
      }
    }
  }
}
