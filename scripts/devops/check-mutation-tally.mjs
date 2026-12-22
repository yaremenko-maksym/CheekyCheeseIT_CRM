#!/usr/bin/env node
/**
 * check-mutation-tally.mjs — turns a night's mutation reports into one verdict
 * (task-mutation-gate, 2026-08-11).
 *
 * Called by the `alert` job of .github/workflows/mutation-nightly.yml after the
 * sweep legs have uploaded their StrykerJS JSON reports (three at the time this
 * was written, four since backlog 461 added `@crm/inference` — the count lives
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
 *   sweep cancelled/skipped   → cancelled   (a run the next merge superseded is
 *                               not a finding; post-merge-alert.sh no-ops)
 *   sweep leg failed          → failure     (a package with no report: "nothing was
 *                               verified for <package>", loudest; every package
 *                               reported: the survivors decide the reason)
 *   sweep green, 0 reports    → failure     ← this one
 *   survivors > 0             → failure
 *   survivors == 0            → success     (any open alert issue is closed)
 *
 * A Survived mutant with `testsCompleted: 0` is a tool failure on the first
 * pass (backlog #122, shared rule in lib/mutation-classify.mjs). It is NOT
 * cleared by a green leg: the nightly sets MUTATION_SURVIVOR_BUDGET so high that
 * a leg whose retry found a real survivor still exits 0. So the tally reads the
 * gate's `*.retry.json` too and gives one verdict per mutant, like the gate: a
 * tool failure the retry KILLED (or timed out) is counted as a tool failure and
 * is not red; any other tool failure (the retry survived it, reported zero
 * tests again, or wrote no report) is counted as a survivor.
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
// retry then killed. A tool failure the retry did not kill is a `Survived`.
const counts = { Survived: 0, ToolFailure: 0, Killed: 0, Timeout: 0, NoCoverage: 0, Ignored: 0 }
let reportFiles = 0
let unreadable = 0

/**
 * The four packages mutation-nightly.yml's matrix runs, by the exact report
 * BASENAME `mutation-gate.mjs`'s `writeConfig()` writes for each
 * (`pkg.name.replace(/[^a-z0-9]+/gi, '-')` — kept as a literal list here
 * rather than imported from that module; the alert job runs this script from
 * a full checkout, but the reports it reads are DOWNLOADED artifacts). Used
 * ONLY to name which leg(s) produced no evidence at all when the sweep did
 * not complete — see `missingPackages` below. If a fifth package is ever
 * added to `PACKAGES` in mutation-gate.mjs, add it here too.
 */
const EXPECTED_REPORTS = new Map([
  ['-crm-shared.report.json', '@crm/shared'],
  ['-crm-inference.report.json', '@crm/inference'],
  ['-crm-api.report.json', '@crm/api'],
  ['-crm-web.report.json', '@crm/web'],
])
const seenReportBasenames = new Set()
// First-pass zero-test mutants, and the mutants a retry killed, by the gate's
// identity key (mutation-gate.mjs `mutantKey`: file, full span, mutator,
// replacement — Stryker's ids are per-run, so ids never match across runs).
const firstPassToolFailures = []
const retryKilled = new Set()
const mutantKey = (file, m) =>
  `${file}|${m.location?.start?.line}:${m.location?.start?.column}-${m.location?.end?.line}:${m.location?.end?.column}|${m.mutatorName}|${m.replacement ?? ''}`

function walk(dir) {
  if (!existsSync(dir)) return
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      walk(full)
      continue
    }
    if (entry.name.endsWith('.retry.json')) {
      // Evidence about first-pass tool failures only; not a report of its own.
      // An unreadable retry report clears nothing, so its tool failures stay red.
      try {
        const retry = JSON.parse(readFileSync(full, 'utf8'))
        for (const [file, f] of Object.entries(retry.files ?? {})) {
          for (const m of f.mutants ?? []) {
            if (classifyMutant(m) === 'killed') retryKilled.add(mutantKey(file, m))
          }
        }
      } catch {
        /* nothing cleared */
      }
      continue
    }
    if (!entry.name.endsWith('.report.json')) continue
    seenReportBasenames.add(entry.name)
    let report
    try {
      report = JSON.parse(readFileSync(full, 'utf8'))
    } catch {
      // A truncated report is not "no survivors" — it is a report we cannot
      // read, and it has to push the verdict towards red, not away from it.
      unreadable++
      continue
    }
    reportFiles++
    for (const [file, entry2] of Object.entries(report.files ?? {})) {
      for (const mutant of entry2.mutants ?? []) {
        if (classifyMutant(mutant) === 'tool-failure')
          firstPassToolFailures.push(mutantKey(file, mutant))
        else if (mutant.status in counts) counts[mutant.status]++
      }
    }
  }
}

walk(root)
// After the walk: a retry file may sort before or after its report.
for (const key of firstPassToolFailures) {
  if (retryKilled.has(key)) counts.ToolFailure++
  else counts.Survived++
}

// Display names of packages with NO report at all (the leg failed before
// `mutation-gate.mjs` ever wrote one — e.g. the initial dry run was red, or
// an earlier step like `Gate self-check` failed first) — task-mutation-gate
// nightly-alert-fidelity, 2026-09-03. Only meaningful, and only computed, for
// the messaging below: it does not change `result`/`detail`/`reason`, which
// were already correctly red for exactly this case before this existed.
const missingPackages = [...EXPECTED_REPORTS.entries()]
  .filter(([basename]) => !seenReportBasenames.has(basename))
  .map(([, name]) => name)

const sweep = (process.env.SWEEP_RESULT || 'success').trim()
// `<package>: <step name>` per failed leg, one per line (the workflow's jobs-API step).
const failedSteps = (process.env.FAILED_STEPS || '')
  .split('\n')
  .map((line) => line.trim())
  .filter(Boolean)
const killed = counts.Killed + counts.Timeout
// Appended to `detail` only when non-zero, so a night without them reads as before.
const toolFailureNote =
  counts.ToolFailure > 0
    ? `, ${counts.ToolFailure} tool failure(s) (zero tests on the first pass, killed on the retry)`
    : ''

let result
let detail
// `reason` — task-mutation-gate nightly-alert-fidelity, 2026-09-03. A SECOND,
// coarser signal alongside `result`/`detail`, added so post-merge-alert.sh
// can pick alert TEXT without parsing this script's prose `detail` string.
// Before this existed, every KIND=mutation alert used the SAME body
// ("выжившие мутанты — вот что делать"), regardless of WHICH of the four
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

if (sweep === 'cancelled' || sweep === 'skipped') {
  result = 'cancelled'
  detail = `sweep was ${sweep} — not a finding`
  reason = 'cancelled'
} else if (sweep !== 'success') {
  // A failed leg used to make the whole night read "nothing was verified", even when three of
  // four packages had reported and the alert hid their survivors. Now: a package with no report
  // is named as unverified (still `incomplete`, the loudest state); when every package reported,
  // the survivors decide, and the failed step rides along in `detail` either way.
  result = 'failure'
  const stepsNote = failedSteps.length > 0 ? ` (first failing step: ${failedSteps.join('; ')})` : ''
  const counted =
    `${counts.Survived} surviving mutant(s) across ${reportFiles} report(s); ` +
    `${killed} killed, ${counts.NoCoverage} never executed, ${counts.Ignored} suppressed${toolFailureNote}`
  if (missingPackages.length > 0 || unreadable > 0 || reportFiles === 0) {
    const unverified = missingPackages.length > 0 ? ` for ${missingPackages.join(', ')}` : ''
    detail =
      `sweep did not complete (result=${sweep}) — nothing was verified${unverified}${stepsNote}` +
      (reportFiles > 0 ? `; the packages that did report: ${counted}` : '') +
      (unreadable > 0 ? `; ${unreadable} report(s) could not be parsed` : '')
    reason = 'incomplete'
  } else if (counts.Survived > 0) {
    detail = `${counted}; a sweep leg still failed (result=${sweep})${stepsNote}`
    reason = 'survivors'
  } else {
    detail = `every package reported and nothing survived, but a sweep leg failed (result=${sweep})${stepsNote}`
    reason = 'incomplete'
  }
} else if (unreadable > 0) {
  result = 'failure'
  detail = `${unreadable} mutation report(s) could not be parsed — the sweep's own output is unreadable, so the night is unverified`
  reason = 'incomplete'
} else if (reportFiles === 0) {
  result = 'failure'
  detail = `every sweep leg reported success but produced NO report files in '${root}' — nothing was actually measured`
  reason = 'incomplete'
} else if (counts.Survived > 0) {
  result = 'failure'
  detail =
    `${counts.Survived} surviving mutant(s) across ${reportFiles} report(s); ` +
    `${killed} killed, ${counts.NoCoverage} never executed, ${counts.Ignored} suppressed${toolFailureNote}`
  reason = 'survivors'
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
console.log(`missing_packages=${missingPackages.join(', ')}`)
// stderr, not stdout: the workflow appends stdout to $GITHUB_OUTPUT, where a
// line that is not `key=value` fails the step. stderr still lands in the log.
console.error(`tool failures: ${counts.ToolFailure}`)
