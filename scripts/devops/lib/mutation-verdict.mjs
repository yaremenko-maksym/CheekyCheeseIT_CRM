/** Turns the collected mutants into the console output, the step summary and the exit code. */
import { summary } from './mutation-common.mjs'
import {
  formatKilled,
  groupSuppressions,
  splitUncoveredByIntegrationHint,
} from './mutation-report.mjs'
import { toolFailureAnnotation, toolFailureExitCode } from './mutation-retry.mjs'

export function reportVerdict({
  mode,
  baseInfo,
  budgetSeconds,
  dryRunTimeoutMinutes,
  survivorBudget,
  noCoverageIsRed,
  startedAt,
  totals,
  perPackage,
  zeroMutantPackages,
  allSurvivors,
  allToolFailures,
  confirmedToolFailures,
  allTimeouts,
  allUncovered,
  allBadSuppressions,
  allSuppressed,
}) {
  const totalSeconds = ((Date.now() - startedAt) / 1000).toFixed(1)
  const mutantTotal = Object.values(totals).reduce((a, b) => a + b, 0)

  const lines = []
  lines.push(`### Mutation gate — \`${mode}\``)
  lines.push('')
  if (baseInfo) lines.push(`Base: \`${baseInfo.sha.slice(0, 12)}\` (${baseInfo.how})`)
  lines.push(
    `Budget: ${budgetSeconds}s · used ${totalSeconds}s · ${mutantTotal} mutant(s) · ` +
      `dry-run timeout ${dryRunTimeoutMinutes}min`,
  )
  lines.push('')
  // "survived" here is the REAL count (testsCompleted > 0) — a mutant the
  // runner never actually executed is in "tool" instead, never both, so this
  // row and the ToolFailure section below always add up to what Stryker
  // generated (see readReport()'s reclassification, mutation-gate.mjs's header "TOOL
  // FAILURE vs a surviving mutant").
  lines.push('| package | scope | killed | survived | tool | no cov | ignored | errors | time |')
  lines.push('| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |')
  for (const p of perPackage) {
    lines.push(
      `| ${p.name} | ${p.scope} | ${formatKilled(
        (p.counts.Killed ?? 0) + (p.counts.Timeout ?? 0),
        p.counts.Timeout ?? 0,
      )} | ` +
        `${p.counts.Survived ?? 0} | ${p.counts.ToolFailure ?? 0} | ${p.counts.NoCoverage ?? 0} | ` +
        `${p.counts.Ignored ?? 0} | ${(p.counts.CompileError ?? 0) + (p.counts.RuntimeError ?? 0)} | ` +
        `${p.seconds}s |`,
    )
  }

  console.log(`\n${'='.repeat(72)}`)
  console.log(
    `mutation-gate: ${mutantTotal} mutant(s) in ${totalSeconds}s — ` +
      `killed ${formatKilled(totals.Killed + totals.Timeout, totals.Timeout)}, ` +
      `survived ${totals.Survived}, ` +
      `tool-failure ${totals.ToolFailure}, no-coverage ${totals.NoCoverage}, ignored ${totals.Ignored}`,
  )

  // ── nothing to mutate (task-mutation-gate-zero-mutants) ────────────────────
  //
  // Said OUT LOUD, its own section, never a silent zero row in the table
  // above — see mutation-gate.mjs's header, "NOTHING TO MUTATE vs A REPORT-LESS TOOL
  // FAILURE". Deliberately worded differently from the early `plan.length ===
  // 0` return above (`no mutable source lines changed vs the base`): THAT one
  // means there was no changed line at all in any mutation-eligible file;
  // THIS one means there was a changed line, Stryker instrumented it, and
  // found nothing mutable there (a class name, a comment, whitespace). Never
  // affects the exit code — a package here already contributed nothing to
  // `totals`.
  if (zeroMutantPackages.length > 0) {
    const names = zeroMutantPackages.map((p) => p.name).join(', ')
    lines.push('', `#### Nothing to mutate (${zeroMutantPackages.length} package(s))`)
    lines.push(
      '',
      `Stryker instrumented the changed line(s) in **${names}** and found ZERO mutants — ` +
        `the diff touches no mutable code there (class names, comments, whitespace, ...). ` +
        `Verified nothing, because there was nothing to verify; not a tool failure.`,
    )
    for (const p of zeroMutantPackages) lines.push(`- \`${p.name}\` — ${p.scope}`)
    console.log(`mutation-gate: nothing to mutate in ${names} — 0 mutants generated, 0 to verify.`)
  }

  let exitCode = 0

  // ── tool failures (Survived mutants the runner executed ZERO tests for) ────
  //
  // Printed FIRST, ahead of every other section, and never folded into the
  // Survived list below — see mutation-gate.mjs's header ("TOOL FAILURE vs a surviving
  // mutant") for the mechanism. Loud on purpose: this run verified NOTHING
  // for these mutants, which is worse than an ordinary NoCoverage entry (that
  // one at least means "expected — an integration-only path", see
  // mutation-gate-integration-specs.md); a ToolFailure entry means the gate
  // itself could not do its job on code that DOES have tests. Not red,
  // though — see the "does not block" reasoning in mutation-gate.mjs's header: the
  // defect is in the runner's per-mutant test-file resolution, not in the
  // changed code, and reds belong to the code.
  if (allToolFailures.length > 0) {
    lines.push(
      '',
      `#### ⚠️ ${allToolFailures.length} mutant(s) NOT VERIFIED — the test runner executed ZERO tests for them, TWICE`,
    )
    lines.push(
      '',
      `Stryker's own report says \`testsCompleted: 0\` for every one of these, meaning the run ` +
        `completed having tried no test at all. "Ran to completion with no failure" is exactly ` +
        `what Stryker calls Survived whether zero tests ran or a hundred did (see ` +
        `@stryker-mutator/api's \`toMutantRunResult()\`); without this split every entry here ` +
        `would read as a real survivor and block on code nobody actually tested. Every mutant ` +
        `listed here was then **re-verified in isolation** — re-mutated over its own lines ` +
        `alone, in a fresh Stryker run whose module graph is built for those lines only, which ` +
        `is where the known, run-order-dependent truncation of the runner's related-file ` +
        `resolution clears (\`vitest.related\` stays ON, as in the first pass: turning it off ` +
        `also un-narrows Stryker's initial dry run, measured and rejected — see ` +
        `\`retryToolFailures()\`) — and no test was recorded against it even then. ` +
        `**It fails the build** (backlog 465): ` +
        `nothing about this code was verified. ` +
        `See \`scripts/devops/mutation-gate-runbook.md\` "Tool failure vs a surviving mutant" ` +
        `for the mechanism and for what to do next.`,
    )
    const shownTF = allToolFailures.slice(0, 100)
    if (shownTF.length < allToolFailures.length) {
      console.log(
        `::notice::showing the first ${shownTF.length} of ${allToolFailures.length} tool-failure mutants; the full list is in reports/mutation/*.report.json`,
      )
    }
    console.log('')
    for (const t of shownTF) {
      console.log(toolFailureAnnotation(t))
      const replacement = (t.replacement ?? '').replace(/\s+/g, ' ').slice(0, 160)
      lines.push(
        `- \`${t.where}\` — **${t.mutator}** → \`${replacement}\` (coveredBy: ${t.coveredBy ?? 0})`,
      )
    }
    console.log(
      `::error::${allToolFailures.length} mutant(s) could not be verified — the test runner ` +
        `ran ZERO tests for each of them, twice (package run + isolated re-run). NOTHING was ` +
        `checked for this code, so the gate is red: see mutation-gate-runbook.md "Tool failure ` +
        `vs a surviving mutant".`,
    )
    if (toolFailureExitCode(confirmedToolFailures) === 1) exitCode = 1
  }

  // ── timeouts (task-mutation-gate-timeout-visibility) ───────────────────────
  //
  // Same treatment as the tool-failure section above, for a DIFFERENT reason:
  // these mutants WERE executed, and Stryker's own convention counts a Timeout
  // as Killed for the exit code (mutation-gate.mjs's header, "VERDICT RULES") — that verdict
  // is unchanged here, on purpose. What changed is visibility: before this
  // section (and before formatKilled() above), a Timeout was invisible inside
  // "killed" at both places that print it, so a run where roughly half the
  // "killed" total was actually a timeout read as an ordinary clean pass. See
  // `scripts/devops/mutation-gate-runbook.md` "Zero survivors with timeouts"
  // for why a HIGH timeout count on an otherwise-clean run is itself worth a
  // second look (observed live on this repo: the same code, same commit, gave
  // 7 survivors on a loaded host and 0 on an idle one).
  if (allTimeouts.length > 0) {
    lines.push(
      '',
      `#### ⏱ ${allTimeouts.length} mutant(s) TIMED OUT — counted as killed by Stryker's own convention`,
    )
    lines.push(
      '',
      `Stryker treats Timeout the same as Killed for the exit code (module header, "VERDICT ` +
        `RULES") — a mutant that made the suite hang, or simply run long enough to trip ` +
        `\`timeoutMS\`/\`timeoutFactor\`, is not told apart from one an assertion actually caught. ` +
        `\`timeoutMS\` is deliberately generous rather than tight for exactly this reason: a TIGHT ` +
        `timeout would turn real survivors into a false green. This section does **NOT** fail the ` +
        `build and does not change the verdict — it exists so a clean exit code is not mistaken for ` +
        `"every one of these mutants was actually caught by an assertion". A large count here on an ` +
        `otherwise-clean run is a reason to re-run on an idle machine before trusting it — see ` +
        `\`scripts/devops/mutation-gate-runbook.md\` "Zero survivors with timeouts".`,
    )
    const shownTO = allTimeouts.slice(0, 100)
    if (shownTO.length < allTimeouts.length) {
      console.log(
        `::notice::showing the first ${shownTO.length} of ${allTimeouts.length} timeout mutants; the full list is in reports/mutation/*.report.json`,
      )
    }
    console.log('')
    for (const t of shownTO) {
      const replacement = (t.replacement ?? '').replace(/\s+/g, ' ').slice(0, 160)
      const msg =
        `mutant TIMED OUT (${t.mutator}) — counted as killed by Stryker's own convention, not ` +
        `caught by a failing assertion. Replacement: ${replacement}`
      console.log(`::notice file=${t.where.split(':')[0]},line=${t.where.split(':')[1]}::${msg}`)
      lines.push(`- \`${t.where}\` — **${t.mutator}** → \`${replacement}\``)
    }
    console.log(
      `::notice::${allTimeouts.length} mutant(s) timed out and were counted as killed. Not failing ` +
        `the build — but a notable count here, especially alongside zero survivors, is a reason to ` +
        `re-run on an idle machine before trusting the pass (mutation-gate-runbook.md "Zero ` +
        `survivors with timeouts").`,
    )
  }

  if (allBadSuppressions.length > 0) {
    exitCode = 1
    lines.push('', '#### Suppressions without a reason')
    console.log('')
    for (const s of allBadSuppressions) {
      const msg =
        `suppressed mutant without a usable reason at ${s.where} (${s.mutator}): ` +
        `"${s.reason}". Write it as ` +
        `\`// Stryker disable next-line ${s.mutator}: <why this mutant cannot be killed>\`.`
      console.log(`::error file=${s.where.split(':')[0]},line=${s.where.split(':')[1]}::${msg}`)
      lines.push(`- \`${s.where}\` — ${s.mutator}: "${s.reason}"`)
    }
  }

  // ── suppression counts (task-mutation-gate-mechanical AC2) ─────────────────
  //
  // Printed for EVERY suppression, not only the reasonless ones above: a
  // directive with a written reason can still be silencing more mutants than
  // its author looked at. The count comes from groupSuppressions(), which reads
  // it back out of Stryker's own report — see that function's header for the
  // three times this went wrong when the number lived only in someone's head.
  if (allSuppressed.length > 0) {
    const groups = groupSuppressions(allSuppressed)
    const multi = groups.filter((g) => g.count > 1)
    lines.push(
      '',
      `#### Suppressed (${groups.length} directive(s), ${allSuppressed.length} mutant(s) total)`,
    )
    console.log('')
    for (const g of groups) {
      const flag = g.count > 1 ? ' — COVERS MORE THAN ONE MUTANT, verify each is intended' : ''
      const line = `suppression at ${g.where} (${g.mutator}) silences ${g.count} mutant(s)${flag}`
      console.log(g.count > 1 ? `::warning::${line}` : `mutation-gate: ${line}`)
      lines.push(
        `- \`${g.where}\` — **${g.mutator}**: ${g.count} mutant(s)${
          g.count > 1 ? ' **(more than one — check each)**' : ''
        }`,
      )
    }
    if (multi.length > 0) {
      console.log(
        `::warning::${multi.length} suppression directive(s) cover MORE THAN ONE mutant each. ` +
          `A single "// Stryker disable next-line <mutator>" silences EVERY mutant that mutator ` +
          `produces on that line, not just the one you were looking at. This has under-counted ` +
          `by a factor of 4-8x on this repo before (see groupSuppressions() in mutation-gate.mjs) ` +
          `— the number above is read from Stryker's report, not reasoned about.`,
      )
    }
  }

  // ── NoCoverage vs Survived (task-mutation-gate-mechanical AC3) ─────────────
  //
  // These are different diagnoses and conflating them is expensive (backlog
  // #104): Survived means a test DID run the mutated line and still passed —
  // the suite executed the code and noticed nothing. NoCoverage means no test
  // ran the line AT ALL, which is the more serious of the two in general: zero
  // verification happened, not "verification that missed something". It is not
  // automatically a gap here, though — this gate only ever runs the UNIT suite,
  // and vitest.config.mts structurally excludes every `*.integration.spec.ts`
  // from a non-integration run (see
  // .claude/rules/common/mutation-gate-integration-specs.md). A NoCoverage
  // entry in a file that is ALSO referenced by an integration spec is expected,
  // not a hole — PR #564 spent a full turn re-deriving exactly this by hand
  // for 8 entries that turned out to be exactly that case.
  if (allUncovered.length > 0) {
    const { likely, real } = splitUncoveredByIntegrationHint(allUncovered)
    lines.push('', `#### No coverage (${allUncovered.length})`)
    lines.push(
      '',
      `NoCoverage means the line was never EXECUTED by the unit suite this gate runs — ` +
        `by itself a MORE serious diagnosis than Survived (Survived = a test ran the line and ` +
        `still missed the change; NoCoverage = no test ran it at all). Not automatically a gap: ` +
        `${likely.length} of these also appear in a \`*.integration.spec.ts\` (heuristic — a ` +
        `filename match, not a proof) and are commonly EXPECTED, because this gate cannot execute ` +
        `the integration suite (see mutation-gate-integration-specs.md). The other ${real.length} ` +
        `do not match that heuristic and are the ones worth checking first.`,
    )
    if (real.length > 0) {
      lines.push('', `##### No integration-spec hint (${real.length}) — check these first`)
      for (const u of real.slice(0, 50)) lines.push(`- \`${u.where}\` — ${u.mutator}`)
    }
    if (likely.length > 0) {
      lines.push(
        '',
        `##### Filename also seen in an integration spec (${likely.length}) — likely expected, verify before treating as a gap`,
      )
      for (const u of likely.slice(0, 50)) lines.push(`- \`${u.where}\` — ${u.mutator}`)
    }
    const msg =
      `${allUncovered.length} mutant(s) in changed code are not executed by any test ` +
      `(${real.length} with no integration-spec hint, ${likely.length} likely covered only by ` +
      `an integration spec — see .claude/rules/common/mutation-gate-integration-specs.md). ` +
      `Not failing the build: a coverage threshold on changed lines is a separate task ` +
      `(task-mutation-gate "Границы"). Set MUTATION_NO_COVERAGE_IS_RED=1 to make it red.`
    console.log(noCoverageIsRed ? `::error::${msg}` : `::warning::${msg}`)
    if (noCoverageIsRed) exitCode = 1
  }

  if (allSurvivors.length > survivorBudget) {
    exitCode = 1
    lines.push('', `#### Survived (${allSurvivors.length})`)
    console.log('')
    // GitHub only renders the first handful of annotations anyway; the cap keeps
    // a nightly full run from writing thousands of ::error:: lines into the log.
    const shown = allSurvivors.slice(0, 100)
    if (shown.length < allSurvivors.length) {
      console.log(
        `::notice::showing the first ${shown.length} of ${allSurvivors.length} survivors; the full list is in reports/mutation/*.report.json`,
      )
    }
    for (const s of shown) {
      const [file, line] = [s.where.slice(0, s.where.lastIndexOf(':')), s.where.split(':').pop()]
      const replacement = (s.replacement ?? '').replace(/\s+/g, ' ').slice(0, 160)
      const msg =
        `mutant SURVIVED (${s.mutator}) — the tests pass with this change applied: ` +
        `${replacement}`
      console.log(`::error file=${file},line=${line}::${msg}`)
    }
    for (const s of allSurvivors) {
      const replacement = (s.replacement ?? '').replace(/\s+/g, ' ').slice(0, 160)
      lines.push(`- \`${s.where}\` — **${s.mutator}** → \`${replacement}\``)
    }
    console.log(
      `::error::${allSurvivors.length} surviving mutant(s) in changed code (budget ${survivorBudget}). ` +
        `Each one is a change to your code that every test still accepts. Either add an ` +
        `assertion that fails on it, or — if it genuinely cannot be observed — suppress it ` +
        `WITH a written reason: // Stryker disable next-line <mutator>: <why>`,
    )
  } else if (allSurvivors.length > 0) {
    lines.push('', `#### Survived (${allSurvivors.length}, within budget ${survivorBudget})`)
    for (const s of allSurvivors.slice(0, 200)) lines.push(`- \`${s.where}\` — ${s.mutator}`)
  }

  if (exitCode === 0) console.log('mutation-gate: PASS')
  summary(lines)
  return exitCode
}
