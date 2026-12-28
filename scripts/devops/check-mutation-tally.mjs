#!/usr/bin/env node
/**
 * check-mutation-tally.mjs — turns a night's mutation reports into one verdict
 * (task-mutation-gate, 2026-08-11).
 *
 * Called by the `alert` job of .github/workflows/mutation-nightly.yml after the
 * sweep legs have uploaded their StrykerJS JSON reports (the count lives
 * in `EXPECTED_REPORTS` below, not in this sentence). Writes
 * `result=` / `detail=` in GitHub-Actions output format on stdout; the workflow
 * appends that straight to $GITHUB_OUTPUT and hands it to
 * scripts/devops/post-merge-alert.sh (KIND=mutation).
 *
 * ITS RED IS A STDOUT CONTRACT, NOT AN EXIT CODE — deliberately, and the same
 * shape as scripts/devops/check-backup-freshness.sh: the caller needs the
 * verdict AND the human-readable detail as data, and a script that exits
 * non-zero cannot hand a workflow step anything useful. `result=failure` on exit
 * 0 is its failure signal, which is why its test uses `assert_red_signal`.
 *
 * THE RULE THAT MATTERS MOST is the last one:
 *
 *   sweep skipped             → cancelled   (the sweep never started; post-merge-alert.sh
 *                               no-ops)
 *   sweep leg failed/cancelled → failure    (a package not verified: "nothing was
 *                               verified for <package>", loudest; every package
 *                               verified: the survivors decide the reason). A
 *                               leg that hits `timeout-minutes` ends as
 *                               `cancelled`, and with `cancel-in-progress: false`
 *                               nothing else cancels a running sweep but a
 *                               hand, so `cancelled` alerts too (PR #1769).
 *   sweep green, a package unverified → failure (CR-L-3, PR #1769)
 *   sweep green, 0 reports    → failure     ← this one
 *   survivors > 0             → failure
 *   not verified > 0          → failure     (incomplete, never a survivor)
 *   survivors == 0            → success     (any open alert issue is closed)
 *
 * A package is UNVERIFIED when it has no report at all, or when its leg failed
 * at a step before the sweep: such a leg never measured the package, and a
 * report it uploaded is not the package's (the gate self-check's fixture report
 * was counted as @crm/web survivors, PR #1769 CR-H-1). Its reports are not
 * counted.
 *
 * A package swept in parts (`part` in its `rotation.json`, one job per part) is
 * verified only when every part has a readable report. The other parts' numbers
 * are left out too: they are not the package's.
 *
 * A Survived mutant with `testsCompleted: 0` is a tool failure on the first
 * pass (backlog #122, shared rule in lib/mutation-classify.mjs). It is NOT
 * cleared by a green leg: the nightly sets MUTATION_SURVIVOR_BUDGET so high that
 * a leg whose retry found a real survivor still exits 0. So the tally reads the
 * gate's `*.retry.json` too and gives one verdict per mutant, like the gate: a
 * tool failure the retry KILLED (or timed out) is counted as a tool failure and
 * is not red; one the retry ran tests against and that survived is a survivor;
 * one the retry did not test (zero tests again, or no retry report) is NOT
 * VERIFIED: red, counted on its own in `detail`, never a survivor (CR-M-1).
 *
 * Outputs: `result=`, `detail=`, `reason=` (incomplete | survivors | cancelled
 * | clean), `missing_packages=` (the unverified packages), `survivors=` and
 * `not_verified=` (numbers, so the workflow parses no prose).
 *
 * "All legs green and no evidence produced" must never read as a clean night.
 * That is the precise shape of every defect this whole task exists to fix: a
 * check that reports success because it did not actually run. If the upload
 * broke, the artifact expired, or the reports landed somewhere else, the honest
 * verdict is "I do not know", and around here "I do not know" is red.
 *
 * Usage:
 *   scripts/devops/check-mutation-tally.mjs <dir-with-*.report.json>
 *
 * Env:
 *   SWEEP_RESULT   the `needs.sweep.result` of the matrix job (success |
 *                  failure | cancelled | skipped). Absent → treated as success,
 *                  so the script is usable by hand on a directory of reports.
 *   FAILED_STEPS   optional, `<package>: <first failing step>` per failed leg,
 *                  one per line; named in `detail` when the sweep failed.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { classifyMutant } from './lib/mutation-classify.mjs'

const root = process.argv[2]
if (!root) {
  console.error('usage: check-mutation-tally.mjs <dir-with-report-json>')
  process.exit(2)
}

// `ToolFailure` — a Survived mutant no test ran against on the first pass
// (backlog #122, shared lib/mutation-classify.mjs) that the gate's isolated
// retry then killed. A tool failure the retry ran tests against and did not
// kill is a `Survived`. `NotVerified` — a tool failure the retry did not run a
// test against either (zero tests again, or no retry report): nothing was
// checked, so it is red but never counted as a survivor (PR #1769, CR-M-1).
const ZERO_COUNTS = {
  Survived: 0,
  ToolFailure: 0,
  NotVerified: 0,
  Killed: 0,
  Timeout: 0,
  NoCoverage: 0,
  Ignored: 0,
}

/**
 * The four packages mutation-nightly.yml's matrix runs, by the exact report
 * BASENAME `mutation-gate.mjs`'s `writeConfig()` writes for each
 * (`pkg.name.replace(/[^a-z0-9]+/gi, '-')` — kept as a literal list here
 * rather than imported from that module; the alert job runs this script from
 * a full checkout, but the reports it reads are DOWNLOADED artifacts). Used
 * ONLY to name which leg(s) produced no evidence at all when the sweep did
 * not complete — see `unverifiedPackages` below. If a fifth package is ever
 * added to `PACKAGES` in mutation-gate.mjs, add it here too.
 */
const EXPECTED_REPORTS = new Map([
  ['-crm-shared.report.json', '@crm/shared'],
  ['-crm-inference.report.json', '@crm/inference'],
  ['-crm-api.report.json', '@crm/api'],
  ['-crm-web.report.json', '@crm/web'],
])
// Every report and retry file, per package (its basename without `.report.json`
// / `.retry.json`), so a package whose leg never reached its sweep can be left
// out whole (see `unverifiedPackages`), and identity keys never meet across
// packages.
const perPackage = new Map()
function packageState(stem) {
  if (!perPackage.has(stem)) {
    perPackage.set(stem, {
      counts: { ...ZERO_COUNTS },
      firstPass: [],
      // Every other first-pass mutant's status by identity key: a retry survivor
      // that is not a first-pass tool failure leaves this status (SO3-1).
      firstPassStatus: new Map(),
      // Artifact folders with a readable report: one per part of a package swept in parts.
      reportDirs: new Set(),
      retryKilled: new Set(),
      retrySurvived: new Set(),
      reports: 0,
      unreadable: 0,
    })
  }
  return perPackage.get(stem)
}
// Package name → the parts of tonight's slice: `n`, and the artifact folder of each part seen.
const partsOf = new Map()
// First-pass zero-test mutants, and the retry's verdicts, by the gate's
// identity key (mutation-gate.mjs `mutantKey`: file, full span, mutator,
// replacement — Stryker's ids are per-run, so ids never match across runs).
const mutantKey = (file, m) =>
  `${file}|${m.location?.start?.line}:${m.location?.start?.column}-${m.location?.end?.line}:${m.location?.end?.column}|${m.mutatorName}|${m.replacement ?? ''}`
// A report's mutants as [file, mutant] pairs. A file entry or mutant that is not
// an object, or `mutants` that is not an array, holds nothing and never throws.
const isObject = (v) => v !== null && typeof v === 'object'
const mutantsOf = (report) =>
  Object.entries(isObject(report) && isObject(report.files) ? report.files : {}).flatMap(
    ([file, f]) =>
      isObject(f) && Array.isArray(f.mutants)
        ? f.mutants.filter(isObject).map((m) => [file, m])
        : [],
  )

function walk(dir) {
  if (!existsSync(dir)) return
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      walk(full)
      continue
    }
    if (entry.name === 'rotation.json') {
      try {
        const { part, packages } = JSON.parse(readFileSync(full, 'utf8'))
        if (!part) continue
        const [k, n] = part.split('/').map(Number)
        for (const { name } of packages) {
          if (!partsOf.has(name)) partsOf.set(name, { n, dirs: new Map() })
          partsOf.get(name).dirs.set(k, dir)
        }
      } catch {
        /* the part stays without a folder; the other parts say it is missing */
      }
      continue
    }
    if (entry.name.endsWith('.retry.json')) {
      // Evidence about first-pass tool failures only; not a report of its own.
      // An unreadable retry report clears nothing, so its tool failures stay red.
      const state = packageState(entry.name.slice(0, -'.retry.json'.length))
      try {
        const retry = JSON.parse(readFileSync(full, 'utf8'))
        for (const [file, m] of mutantsOf(retry)) {
          const kind = classifyMutant(m)
          if (kind === 'killed') state.retryKilled.add(mutantKey(file, m))
          else if (kind === 'survived') state.retrySurvived.add(mutantKey(file, m))
        }
      } catch {
        /* nothing cleared */
      }
      continue
    }
    if (!entry.name.endsWith('.report.json')) continue
    const state = packageState(entry.name.slice(0, -'.report.json'.length))
    let report
    try {
      report = JSON.parse(readFileSync(full, 'utf8'))
    } catch {
      // A truncated report is not "no survivors" — it is a report we cannot
      // read, and it has to push the verdict towards red, not away from it.
      state.unreadable++
      continue
    }
    const mutants = mutantsOf(report)
    if (mutants.length === 0) {
      // A report that parses but holds no mutant measured nothing (`{}`,
      // `{"files":{}}`): unreadable, not a verified package (PR #1769, SO3-2).
      state.unreadable++
      continue
    }
    state.reports++
    state.reportDirs.add(dir)
    for (const [file, mutant] of mutants) {
      if (classifyMutant(mutant) === 'tool-failure') state.firstPass.push(mutantKey(file, mutant))
      else {
        state.firstPassStatus.set(mutantKey(file, mutant), mutant.status)
        if (mutant.status in state.counts) state.counts[mutant.status]++
      }
    }
  }
}

walk(root)
// After the walk: a retry file may sort before or after its report.
for (const state of perPackage.values()) {
  const toolFailures = new Set(state.firstPass)
  for (const key of state.firstPass) {
    if (state.retryKilled.has(key)) state.counts.ToolFailure++
    else if (state.retrySurvived.has(key)) state.counts.Survived++
    else state.counts.NotVerified++
  }
  // The retry mutates whole LINES, so it re-generates the tool failure's
  // neighbours. One that survives the retry is a survivor, as the gate counts it
  // (`retrySurvivorsForFirstPass` in mutation-gate.mjs): it leaves its first-pass
  // status (a neighbour the first pass killed), and one that already survived
  // the first pass is not counted twice (PR #1769, SO3-1).
  for (const key of state.retrySurvived) {
    if (toolFailures.has(key)) continue
    const before = state.firstPassStatus.get(key)
    if (before === 'Survived') continue
    if (before in state.counts) state.counts[before]--
    state.counts.Survived++
  }
}

const sweep = (process.env.SWEEP_RESULT || 'success').trim()
// `<package>: <step name>` per failed leg, one per line (the workflow's jobs-API step).
const failedSteps = (process.env.FAILED_STEPS || '')
  .split('\n')
  .map((line) => line.trim())
  .filter(Boolean)
// The sweep step's name in mutation-nightly.yml; keep the two in step. A leg
// that failed at any OTHER step never ran its sweep, so a report it uploaded is
// not the package's: the self-check's fixture report was counted as @crm/web
// survivors (PR #1769, CR-H-1).
const SWEEP_STEP = 'Full mutation sweep'
// A part's job is named `<package> k/n`.
const failedBeforeSweep = new Set(
  failedSteps
    .map((line) => [line.slice(0, line.indexOf(': ')), line.slice(line.indexOf(': ') + 2)])
    .filter(([pkg, step]) => pkg && step !== SWEEP_STEP)
    .map(([pkg]) => pkg.replace(/ \d+\/\d+$/, '')),
)

const nameOf = (stem) => EXPECTED_REPORTS.get(`${stem}.report.json`) ?? stem
// Display names of the packages with nothing verified — task-mutation-gate
// nightly-alert-fidelity, 2026-09-03, widened by PR #1769: no report file at
// all (the leg failed before `mutation-gate.mjs` wrote one), or a leg that
// failed before its sweep step. Their reports, if any, are not counted below.
const unverifiedPackages = [...EXPECTED_REPORTS.entries()]
  .filter(([basename, name]) => {
    const state = perPackage.get(basename.slice(0, -'.report.json'.length))
    return (
      !state ||
      state.reports + state.unreadable === 0 ||
      failedBeforeSweep.has(name) ||
      missingParts(name, state).length > 0
    )
  })
  .map(([, name]) => name)
/** The parts of a package without a readable report, as `k/n`. */
function missingParts(name, state) {
  const { n, dirs } = partsOf.get(name) ?? { n: 0 }
  return Array.from({ length: n }, (_, i) => i + 1)
    .filter((k) => !state?.reportDirs.has(dirs.get(k)))
    .map((k) => `${k}/${n}`)
}
const unverifiedList = unverifiedPackages
  .map((name) => {
    const state = [...perPackage].find(([stem]) => nameOf(stem) === name)?.[1]
    const missing = missingParts(name, state)
    return missing.length > 0 ? `${name} (no readable report for part ${missing.join(', ')})` : name
  })
  .join(', ')

const counts = { ...ZERO_COUNTS }
let reportFiles = 0
let unreadable = 0
for (const [stem, state] of perPackage) {
  if (unverifiedPackages.includes(nameOf(stem))) continue
  reportFiles += state.reports
  unreadable += state.unreadable
  for (const status of Object.keys(counts)) counts[status] += state.counts[status]
}

const killed = counts.Killed + counts.Timeout
// Appended to `detail` only when non-zero, so a night without them reads as before.
const toolFailureNote =
  counts.ToolFailure > 0
    ? `, ${counts.ToolFailure} tool failure(s) (zero tests on the first pass, killed on the retry)`
    : ''
const notVerifiedNote =
  counts.NotVerified > 0 ? `, ${counts.NotVerified} not verified (zero tests on both passes)` : ''
const counted =
  `${counts.Survived} surviving mutant(s) across ${reportFiles} report(s); ` +
  `${killed} killed, ${counts.NoCoverage} never executed, ${counts.Ignored} suppressed${notVerifiedNote}${toolFailureNote}`

let result
let detail
// `reason` — task-mutation-gate nightly-alert-fidelity, 2026-09-03. A SECOND,
// coarser signal alongside `result`/`detail`, added so post-merge-alert.sh
// can pick alert TEXT without parsing this script's prose `detail` string.
// Before this existed, every KIND=mutation alert used the SAME body
// ("surviving mutants — here is what to do"), regardless of WHICH of the four
// `failure` branches below produced it — so a sweep that never ran at all
// (this branch, `sweep !== 'success'`) read, for 20+ consecutive nights, as
// ordinary accumulated mutant debt instead of "the check itself is down".
// Deliberately only TWO failure buckets, not four: `incomplete` covers the
// three branches where NOTHING was reliably verified (leg failed, a report
// could not be parsed, or no reports appeared at all) — the distinction
// between those three is real and stays in `detail`, but for "which alert
// TEXT to show", all three need the SAME text ("the run itself is broken"),
// and `survivors` is the one case where the sweep actually completed and
// found something. `cancelled`/`clean` never reach post-merge-alert.sh's
// failure path at all (see its RESULT dispatch), so they are not consumed
// there, but are still named here for anyone reading this script's output
// directly.
let reason

const unverifiedNote = unverifiedList && ` for ${unverifiedList}`

if (sweep === 'skipped') {
  result = 'cancelled'
  detail = `sweep was ${sweep} — not a finding`
  reason = 'cancelled'
} else if (sweep !== 'success') {
  // `failure`, or `cancelled`: a leg that hits its `timeout-minutes` ends as
  // cancelled, and with `cancel-in-progress: false` only a hand cancels a
  // running sweep, so a cancelled sweep alerts (PR #1769). An unverified
  // package is named (`incomplete`, the loudest state); when every package was
  // verified, the survivors decide, and the failed step rides along either way.
  result = 'failure'
  const stepsNote = failedSteps.length > 0 ? ` (first failing step: ${failedSteps.join('; ')})` : ''
  if (unverifiedPackages.length > 0 || unreadable > 0 || reportFiles === 0) {
    // Audit J7: name what is unknown. Every package has a report when only a report is unparsed,
    // so "nothing was verified" would be false there.
    const unknown =
      unverifiedPackages.length > 0 || reportFiles === 0
        ? `nothing was verified${unverifiedNote}`
        : 'the night is unverified: what the unparsed report(s) measured is unknown'
    detail =
      `sweep did not complete (result=${sweep}) — ${unknown}${stepsNote}` +
      (reportFiles > 0 ? `; the packages that did report: ${counted}` : '') +
      (unreadable > 0 ? `; ${unreadable} report(s) could not be parsed` : '')
    reason = 'incomplete'
  } else if (counts.Survived > 0) {
    detail = `${counted}; a sweep leg still failed (result=${sweep})${stepsNote}`
    reason = 'survivors'
  } else {
    // Audit J7: leads with the unknown, so the line never opens like a clean night.
    detail =
      `sweep did not complete (result=${sweep}) — the night is unverified: a failed leg's report can be partial, ` +
      `so mutants it did not reach are unknown${stepsNote}; reported so far: ${counted}`
    reason = 'incomplete'
  }
} else if (unreadable > 0) {
  result = 'failure'
  detail = `${unreadable} mutation report(s) could not be parsed or held no mutants — the sweep's own output is unreadable, so the night is unverified`
  reason = 'incomplete'
} else if (reportFiles === 0) {
  result = 'failure'
  detail = `every sweep leg reported success but produced NO report files in '${root}' — nothing was actually measured`
  reason = 'incomplete'
} else if (unverifiedPackages.length > 0) {
  // A green sweep with a package missing is not green (PR #1769, CR-L-3).
  result = 'failure'
  detail = `every sweep leg reported success, but nothing was verified${unverifiedNote}; the packages that did report: ${counted}`
  reason = 'incomplete'
} else if (counts.Survived > 0) {
  result = 'failure'
  detail = counted
  reason = 'survivors'
} else if (counts.NotVerified > 0) {
  result = 'failure'
  detail = `no surviving mutants, but ${counts.NotVerified} mutant(s) were never tested on either pass; ${counted}`
  reason = 'incomplete'
} else {
  result = 'success'
  detail =
    `no surviving mutants across ${reportFiles} report(s); ` +
    `${killed} killed, ${counts.NoCoverage} never executed, ${counts.Ignored} suppressed${toolFailureNote}`
  reason = 'clean'
}

console.log(`result=${result}`)
console.log(`detail=${detail}`)
console.log(`reason=${reason}`)
// Human-readable, comma-joined; empty string (never omitted — a missing
// GITHUB_OUTPUT key and an explicitly empty one are NOT the same to a
// workflow `env:` expression) when every expected package reported, which is
// the common case and must not print a stray "()" in the alert body.
console.log(`missing_packages=${unverifiedList}`)
// Numbers for the night summary, so no step parses `detail` prose (PR #1769, SO-1).
console.log(`survivors=${counts.Survived}`)
console.log(`not_verified=${counts.NotVerified}`)
// Reports that could not be parsed or held no mutant, so the digest can name that cause.
console.log(`unreadable=${unreadable}`)
// stderr, not stdout: the workflow appends stdout to $GITHUB_OUTPUT, where a
// line that is not `key=value` fails the step. stderr still lands in the log.
console.error(`tool failures: ${counts.ToolFailure}`)
