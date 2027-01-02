/** Reads what a Stryker run left behind: its log line, its JSON report and the groups in it. */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { classifyMutant } from './mutation-classify.mjs'
import { git, REPO_ROOT } from './mutation-common.mjs'
import { mutantKey } from './mutation-retry.mjs'

/**
 * Reads Stryker's OWN instrumenter count straight out of the captured log —
 * task-mutation-gate-zero-mutants (2026-09-01). See mutation-gate.mjs's header,
 * "NOTHING TO MUTATE vs A REPORT-LESS TOOL FAILURE", for why this is the only
 * fact that tells a legitimate zero-mutant run apart from the already-
 * documented report-less tool failure: both leave `readReport()` with nothing
 * to read, but only one of them means there was nothing to verify.
 * `@stryker-mutator/instrumenter` logs this line UNCONDITIONALLY, immediately
 * after instrumenting and before the dry run that decides whether a report
 * ever gets written, with `mutants.length` — the total across every file the
 * run touched, not per file. Returns `null` when the line is not present at
 * all (a different failure — Stryker never got that far), never `0` for
 * "could not tell": a caller that cannot distinguish "zero" from "unknown"
 * here would silently pass exactly the crash this function exists to keep
 * red.
 */
export function parseInstrumentedMutantCount(out) {
  const m = /Instrumented \d+ source file\(s\) with (\d+) mutant\(s\)/.exec(out)
  return m ? Number(m[1]) : null
}

/** The zero-valued shape of a per-package mutant tally — one definition, used
 * both for the running `totals` accumulator and for a package that turned out
 * to have nothing to mutate (see `parseInstrumentedMutantCount` above), so the
 * per-package summary table's columns always line up with `totals`'s. */
export function zeroCounts() {
  return {
    Killed: 0,
    Timeout: 0,
    Survived: 0,
    ToolFailure: 0,
    NoCoverage: 0,
    Ignored: 0,
    CompileError: 0,
    RuntimeError: 0,
  }
}

// ── report → verdict ──────────────────────────────────────────────────────────

const MIN_REASON_LENGTH = 12

/**
 * Stryker's own placeholder when a `// Stryker disable` comment carries NO
 * reason (@stryker-mutator/instrumenter, directive-bookkeeper.js:
 * `const DEFAULT_REASON = 'Ignored using a comment'`). It has to be rejected by
 * exact value, not by length: it is 22 alphanumerics long, so a plain
 * "the reason must be at least N characters" check passes it happily. That was
 * not a hypothetical — the first version of this file had exactly that check,
 * and a reasonless `Stryker disable next-line ArrowFunction` sailed through
 * it green. A suppression guard that accepts a reasonless suppression is the
 * very disease this gate exists to treat, reproduced inside the gate.
 */
const STRYKER_DEFAULT_IGNORE_REASON = 'Ignored using a comment'

export function readReport(reportPath, pkg) {
  if (!existsSync(reportPath)) return null
  const report = JSON.parse(readFileSync(reportPath, 'utf8'))
  const counts = {
    Killed: 0,
    Timeout: 0,
    Survived: 0,
    // A Stryker STATUS is never "ToolFailure" — this bucket is OURS, carved
    // out of Survived per-mutant (see mutation-gate.mjs's header, "TOOL FAILURE vs a
    // surviving mutant"), never out of Killed/Timeout/NoCoverage/etc. It
    // exists so the per-package table below can show a total that still adds
    // up: Killed+Timeout+Survived+ToolFailure+NoCoverage+Ignored+errors is
    // every mutant Stryker generated, same as before this bucket existed.
    ToolFailure: 0,
    NoCoverage: 0,
    Ignored: 0,
    CompileError: 0,
    RuntimeError: 0,
  }
  const survivors = []
  // Same shape as `survivors` ({ where, mutator, replacement }) — deliberately,
  // so every place that already knows how to print a survivor (the PR-body
  // list, the ::error/::warning annotation) can print one of these with the
  // same code, just a different label and a different verb ("NOT VERIFIED",
  // not "SURVIVED").
  const toolFailures = []
  // Same shape again, collected for the same reason: task-mutation-gate-
  // timeout-visibility. Stryker counts a Timeout as Killed for the exit code
  // (mutation-gate.mjs's header, "VERDICT RULES") — that does not change here — but until
  // this list existed, the number of timeouts was added into "killed" at BOTH
  // places that print it (the per-package table and the console summary) and
  // never printed on its own anywhere. A run with 16 of 34 mutants timing out
  // read as a plain, undifferentiated "killed 34" — indistinguishable from 34
  // mutants an assertion actually caught.
  const timeouts = []
  const uncovered = []
  const badSuppressions = []
  // EVERY Ignored mutant, not just the reasonless ones — this is what AC2 of
  // task-mutation-gate-mechanical needs: the actual per-directive COUNT, read
  // back out of Stryker's own report rather than reasoned about from the diff.
  // See groupSuppressions() below for why "line × mutator" is the right key.
  const suppressed = []
  // `mutantKey()` of every mutant this report POSITIVELY verified: a test
  // actually ran against it. Needed by partitionRetriedToolFailures(), which
  // must not read a mutant's ABSENCE from a report as good news — a mutant the
  // retry never re-ran at all is absent too (measured 2026-11-19: a narrowed
  // run whose range missed its mutant reported `0 mutant(s)` and exit 0).
  const verifiedKeys = new Set()

  for (const [file, entry] of Object.entries(report.files ?? {})) {
    for (const mutant of entry.mutants ?? []) {
      const where = `${pkg.dir}/${file}:${mutant.location?.start?.line ?? '?'}`
      // The identity fields every consumer of a mutant record needs: the retry
      // pattern builder wants the line span, and mutantKey() wants the whole
      // span plus the mutator and the replacement. Collected once, here, so a
      // record cannot be half-identified downstream.
      const identity = {
        rel: file,
        line: mutant.location?.start?.line ?? null,
        column: mutant.location?.start?.column ?? null,
        endLine: mutant.location?.end?.line ?? mutant.location?.start?.line ?? null,
        endColumn: mutant.location?.end?.column ?? null,
        mutator: mutant.mutatorName,
        replacement: mutant.replacement,
      }
      if (
        (mutant.testsCompleted ?? 0) > 0 ||
        mutant.status === 'Killed' ||
        mutant.status === 'Timeout'
      ) {
        verifiedKeys.add(mutantKey(identity))
      }

      // Reclassify BEFORE the generic tally below, and PER MUTANT — never by
      // file, package, or "this run looked suspicious": Stryker's own
      // `testsCompleted` (mutation-test-report-helper.js:
      // `testsCompleted: result.nrOfTests`, written for every Survived
      // mutant) is the one fact that tells "the runner executed zero tests"
      // apart from "tests ran and missed it". A mutant on the SAME line
      // that a test DID execute stays a real survivor two lines down.
      // The rule itself lives in lib/mutation-classify.mjs (backlog #122) so the
      // nightly tally applies the same one.
      if (classifyMutant(mutant) === 'tool-failure') {
        counts.ToolFailure++
        toolFailures.push({
          where,
          ...identity,
          // `rel`, `line` and `endLine` exist only so retryToolFailures() can
          // rebuild a `mutate` pattern for exactly this mutant
          // (`rel:line-endLine`) without re-parsing `where`, whose shape
          // (`pkg.dir/file:line`) is a display string the PR body and the
          // annotations already depend on.
          //
          // `endLine` is NOT redundant: Stryker's range filter includes only
          // mutants CONTAINED in the range, and a mutant can span several
          // lines. Measured 2026-11-19: the reproduced zero-test mutant spans
          // 361-365, and a narrowed run over `...content-gates.ts:361-361`
          // reported `0 mutant(s) in 119.7s` and wrote no report at all — i.e.
          // a start-line-only pattern would have turned every multi-line
          // mutant's re-verification into a false red.
          //
          // Stryker's OWN perTest coverage analysis for this mutant. A
          // non-zero count here beside `testsCompleted: 0` is the decisive
          // evidence that the runner, not the test suite, is at fault:
          // measured 2026-11-19 on content-gates.ts:361 (ObjectLiteral),
          // `coveredBy` 69 tests, `testsCompleted` 0. Reported, never used
          // for the verdict — the isolated re-run decides that.
          coveredBy: mutant.coveredBy?.length ?? 0,
        })
        continue
      }

      counts[mutant.status] = (counts[mutant.status] ?? 0) + 1
      if (mutant.status === 'Survived') {
        // Identity fields too: retrySurvivorsForFirstPass() matches a retry
        // survivor against the first pass BY MUTANT, and a survivor carrying
        // only `where` + mutator cannot be told from its neighbour.
        survivors.push({ where, ...identity })
      } else if (mutant.status === 'Timeout') {
        timeouts.push({ where, mutator: mutant.mutatorName, replacement: mutant.replacement })
      } else if (mutant.status === 'NoCoverage') {
        uncovered.push({ where, mutator: mutant.mutatorName })
      } else if (mutant.status === 'Ignored') {
        const reason = (mutant.statusReason ?? '').trim()
        const written =
          reason !== STRYKER_DEFAULT_IGNORE_REASON &&
          reason.replace(/[^\p{L}\p{N}]/gu, '').length >= MIN_REASON_LENGTH
        suppressed.push({ where, mutator: mutant.mutatorName, reason })
        if (!written) badSuppressions.push({ where, mutator: mutant.mutatorName, reason })
      }
    }
  }
  return {
    counts,
    survivors,
    toolFailures,
    timeouts,
    uncovered,
    badSuppressions,
    suppressed,
    verifiedKeys,
  }
}

/**
 * Formats the "killed" figure so a timeout is visible without being counted
 * separately — task-mutation-gate-timeout-visibility. `killedCount` already
 * includes `timeoutCount` (Stryker's own convention: Timeout counts as Killed
 * for the exit code, and that is NOT changed here — see mutation-gate.mjs's header,
 * "VERDICT RULES"). This only changes what is PRINTED: `killed N (M timeout)`
 * when there were any, plain `killed N` when there were none, so a run with
 * zero timeouts reads exactly as it did before this task and does not grow a
 * "(0 timeout)" nobody asked for.
 */
export function formatKilled(killedCount, timeoutCount) {
  return timeoutCount > 0 ? `${killedCount} (${timeoutCount} timeout)` : `${killedCount}`
}

/**
 * Groups Ignored mutants by (file:line, mutator) — task-mutation-gate-mechanical
 * AC2. That pair is the actual unit a `// Stryker disable next-line <mutator>`
 * directive silences, and it is NOT the same thing as "the one mutant the author
 * was looking at": the same mutator can rewrite several distinct AST nodes on one
 * line (e.g. two comparisons in one `if`), and every one of them goes quiet under
 * a single comment. Measured three times on this repo, always higher than the
 * author expected: #531 (eight silenced, two intended — six were already killed
 * by tests that existed), #554 (four silenced, one intended, author already knew
 * the rule and still miscounted). The fix is not a sharper memory of the rule —
 * it is printing the number Stryker itself recorded, so nobody has to reason
 * about it by reading the diff.
 */
export function groupSuppressions(suppressed) {
  const map = new Map()
  for (const s of suppressed) {
    const key = `${s.where}\0${s.mutator}`
    let g = map.get(key)
    if (!g) {
      g = { where: s.where, mutator: s.mutator, count: 0, reasons: new Set() }
      map.set(key, g)
    }
    g.count++
    if (s.reason) g.reasons.add(s.reason)
  }
  // Worst offenders (most silenced mutants under one directive) first — that is
  // the ordering a reviewer needs, not file order.
  return [...map.values()].sort((a, b) => b.count - a.count)
}

/**
 * Generic names that would make the integration-spec heuristic below noise
 * rather than signal: almost every package has an `index.ts`, and "utils" or
 * "types" says nothing about which ONE file's coverage is in question. Treated
 * as "no hint either way", not as "definitely not integration-only" — the
 * heuristic can only ever ADD confidence, never subtract it.
 */
const INTEGRATION_HINT_STOPLIST = new Set([
  'index',
  'types',
  'type',
  'utils',
  'util',
  'helpers',
  'helper',
  'constants',
  'common',
  'base',
  'main',
  'module',
  'config',
])

const _integrationCorpusCache = new Map()

/**
 * The combined text of every `*.integration.spec.ts` in the given root, read
 * once and cached per root — task-mutation-gate-mechanical AC3/AC4. Backing for
 * looksIntegrationOnly() below. `root` defaults to REPO_ROOT but is an explicit
 * parameter so the test for this function can point it at a throwaway fixture
 * tree instead of grep-ing the real repository (same discipline the guard tests
 * in scripts/devops/tests/ already hold themselves to: exercise the real code,
 * against a FAKE root, never the repo being verified).
 */
function integrationSpecCorpus(root = REPO_ROOT) {
  if (_integrationCorpusCache.has(root)) return _integrationCorpusCache.get(root)
  let text = ''
  const res = git(['-C', root, 'ls-files', '--', '*.integration.spec.ts'], { allowFail: true })
  if (res.code === 0) {
    for (const rel of res.output.split('\n').filter(Boolean)) {
      try {
        text += readFileSync(path.join(root, rel), 'utf8') + '\n'
      } catch {
        /* an unreadable spec file just contributes nothing to the corpus */
      }
    }
  }
  _integrationCorpusCache.set(root, text)
  return text
}

/**
 * HEURISTIC, not proof (task-mutation-gate-mechanical AC3): true when a source
 * file's basename shows up somewhere in the text of the integration-spec corpus,
 * as a whole word. That is a much weaker claim than "this file is imported ONLY
 * by an integration spec" — it does not parse imports, it cannot tell a real
 * reference from a coincidental name collision, and it says nothing about
 * whether a UNIT test also covers the same line. What it is good for: triage.
 * A `NoCoverage` entry the gate cannot execute (the whole reason this gate runs
 * only the unit suite — vitest.config.mts structurally excludes
 * `*.integration.spec.ts` from a non-integration run, see
 * .claude/rules/common/mutation-gate-integration-specs.md) is unsurprising when
 * its file is also mentioned in an integration spec; it is worth a first, closer
 * look when it is not.
 */
export function looksIntegrationOnly(repoRelPath, root = REPO_ROOT) {
  const base = path.basename(repoRelPath).replace(/\.(ts|tsx)$/, '')
  if (!base || INTEGRATION_HINT_STOPLIST.has(base.toLowerCase())) return false
  const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`\\b${escaped}\\b`).test(integrationSpecCorpus(root))
}

/** Splits a list of `{ where, mutator }` NoCoverage entries by the heuristic above. */
export function splitUncoveredByIntegrationHint(uncovered, root = REPO_ROOT) {
  const likely = []
  const real = []
  for (const u of uncovered) {
    const file = u.where.slice(0, u.where.lastIndexOf(':'))
    ;(looksIntegrationOnly(file, root) ? likely : real).push(u)
  }
  return { likely, real }
}
