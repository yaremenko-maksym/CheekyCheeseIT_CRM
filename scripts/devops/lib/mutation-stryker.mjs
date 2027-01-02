/** Runs Stryker for one package: its config, its process, the build lock and the isolated re-run. */
import { spawn } from 'node:child_process'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fail, REPO_ROOT, REPORT_DIR } from './mutation-common.mjs'
import { readReport } from './mutation-report.mjs'
import {
  retryMutatePatterns,
  retryNoReportMessage,
  retryOutcome,
  splitAddressable,
} from './mutation-retry.mjs'

export const STRYKER_BIN = path.join(REPO_ROOT, 'node_modules/@stryker-mutator/core/bin/stryker.js')
const VITEST_RUNNER_PLUGIN = path.join(
  REPO_ROOT,
  'node_modules/@stryker-mutator/vitest-runner/dist/src/index.js',
)
// The api build cache's cross-process lock (apps/api/src/test/__test-helpers__/compiled-api.ts,
// withBuildLock in ../build-lock.ts): the pre-push hook's `pnpm test` and a gate run share it.
export const API_BUILD_LOCK_DIR = path.join(REPO_ROOT, 'apps/api/.build-cache/.lock')

export function writeConfig(
  pkg,
  patterns,
  reportPath,
  concurrency,
  dryRunTimeoutMinutes,
  nameSuffix = '',
  extra = {},
) {
  const cfg = {
    testRunner: 'vitest',
    // No `files` / `ignorePatterns` on purpose (backlog #138): Stryker's sandbox copy is every
    // file under the package dir minus ALWAYS_IGNORE (node_modules, .git, *.tsbuildinfo,
    // /stryker.log, .next, .nuxt, .svelte-kit) and the tempDir/report files —
    // @stryker-mutator/core 9.6.1 dist/src/fs/project-reader.js. No extension filter, so `.sql`
    // migrations the api integration needs ARE copied; adding `files` would only risk dropping them.
    // Stryker's own default (5) times out the `@crm/web` leg's initial,
    // unmutated dry run before it can finish — task-mutation-gate-dryrun-
    // timeout, 2026-09-24 (PR #706). Configurable via
    // MUTATION_DRY_RUN_TIMEOUT_MINUTES; see the ENV section in
    // mutation-gate.mjs's header for the incident this default (20) is calibrated against.
    dryRunTimeoutMinutes,
    // Absolute path rather than the bare name: Stryker resolves bare plugin
    // names from the CWD, and the CWD here is the package being mutated, which
    // (pnpm workspace, no hoisting) has no @stryker-mutator/* of its own.
    plugins: [VITEST_RUNNER_PLUGIN],
    coverageAnalysis: 'perTest',
    // `ignoreStatic` (Stryker's flag to skip load-time-only mutants) was
    // proposed for `--changed`, prototyped, and REJECTED by the owner,
    // 2026-09-03 — see "PR GATE vs NIGHTLY" in mutation-gate.mjs's header for why.
    // Left OFF, unconditionally, in both modes.
    reporters: ['json', 'clear-text', 'progress-append-only'],
    // progress-append-only (packages/core/src/reporters/progress-append-only-reporter.ts
    // in @stryker-mutator/core, matches the pin in package.json) writes one
    // plain, ANSI-free line to stdout every 10s instead of redrawing a bar in
    // place — the bar (reporter 'progress') uses cursor control that either
    // does not render or prints garbage in a non-TTY CI log. runStryker()
    // below forwards the child's stdout to ours as each chunk arrives, so
    // these lines show up live in the Actions log instead of going silent
    // until the run ends. Reporters run independently of each other
    // (broadcast-reporter.ts calls each in its own try/catch), so this does
    // not touch the JSON report the gate's own verdict is read from.
    jsonReporter: { fileName: reportPath },
    concurrency,
    // Our own verdict is computed from the JSON report (Stryker's break
    // threshold cannot tell Survived from NoCoverage, and this gate must).
    thresholds: { high: 100, low: 100, break: null },
    // An empty match is a legitimate outcome here (a diff that touches only
    // comments); it is reported as such instead of crashing the run.
    allowEmpty: true,
    // Generous on purpose: Stryker counts a timeout as KILLED, so a tight
    // timeout silently converts survivors into false greens.
    timeoutMS: 20000,
    timeoutFactor: 2,
    mutate: patterns,
    // No ANSI in either the reporter or Stryker's own logger: this output is
    // pasted into PR bodies and read out of CI logs as evidence.
    allowConsoleColors: false,
    clearTextReporter: { allowColor: false, maxTestsToLog: 2 },
    // `extra` is for the retry config and nothing else (see
    // retryToolFailures()); last, so a caller cannot silently weaken a key
    // above by accident — it has to be stated.
    ...extra,
  }
  const file = path.join(
    REPORT_DIR,
    `stryker-${pkg.name.replace(/[^a-z0-9]+/gi, '-')}${nameSuffix}.json`,
  )
  writeFileSync(file, JSON.stringify(cfg, null, 2))
  return file
}

/**
 * Re-runs, ONCE and in isolation, every mutant the first pass could not verify
 * — backlog 465 (2026-11-19).
 *
 * WHY A RETRY AND NOT A HARD FAIL. The cause of a zero-test mutant is known and
 * sits in the dependency chain, not in this gate (full derivation in
 * mutation-gate-runbook.md, "the mechanism, read out of the installed
 * sources"): the vitest runner asks Vitest which specs are "related" to the
 * sandboxed copy of the mutated file; Vitest answers by walking each spec's
 * import graph through `moduleGraph.getModuleById(f)?.transformResult`, which
 * **returns early when that result is absent**, truncating the walk; with no
 * spec left, `ctx.start()` throws `FILES_NOT_FOUND`, which the runner catches
 * and continues from (`// No tests found, this isn't a problem`), reporting a
 * completed run with an empty test list — which Stryker reads as `Survived`,
 * `testsCompleted: 0`.
 *
 * That graph is per-process mutable state, so the trigger depends on run order
 * and concurrency, never on the changed code. Measured 2026-11-19 on
 * `content-gates.ts` (317 mutants, two runs): one zero-test mutant per run, at
 * different lines each time, and the first carried `coveredBy: 69` —
 * Stryker's own perTest analysis had measured 69 tests covering the mutant it
 * then ran none of. Re-mutating that same mutant alone KILLED it in 80s
 * (`361-365 ObjectLiteral`, `testsCompleted: 2`). So the first sighting says
 * nothing about the code, and failing on it is a red a re-run clears — exactly
 * the learned mistrust a mutation gate exists to avoid.
 *
 * The discriminator is the FRESH PROCESS whose module graph is built for these
 * lines alone: the truncation needs a graph that was already populated in some
 * other order. It is not a proof — the same dice are re-rolled once — and the
 * deterministic alternative (`vitest.related: false`) was measured and
 * rejected because it un-narrows Stryker's initial dry run; see the call to
 * writeConfig below for that measurement. A mutant that ran zero tests in both
 * a shared run and a run of its own is therefore reported as unverified and
 * fails the build: not certainty, but the strongest claim available without
 * patching the runner.
 *
 * Returns `{ confirmed, resolved, survivors, seconds }`: `confirmed` are the
 * mutants that ran zero tests TWICE, PLUS any the retry could not address at
 * all (no file or no line — see `unaddressable` below); the caller fails the
 * build on these, by file:line. `survivors` are mutants the retry actually
 * executed and did not kill (real survivors, blocking for the ordinary reason),
 * `resolved` is the rest — the mutants the retry KILLED or timed out, and the
 * only ones the "the re-run cleared it" notice may be printed for. A mutant is
 * never in both `resolved` and `survivors`.
 */
export async function retryToolFailures(
  pkg,
  toolFailures,
  concurrency,
  dryRunTimeoutMinutes,
  remainingMs,
  firstPassSurvivors = [],
) {
  const { addressable, unaddressable } = splitAddressable(toolFailures)
  if (addressable.length === 0) return null
  const patterns = retryMutatePatterns(addressable)
  const slug = pkg.name.replace(/[^a-z0-9]+/gi, '-')
  // NOT `*.report.json`: scripts/devops/check-mutation-tally.mjs counts every
  // file matching that suffix in the uploaded artifact, so a retry report
  // named like a leg report would double-count its mutants in the nightly
  // verdict.
  const reportPath = path.join(REPORT_DIR, `${slug}.retry.json`)
  console.log(
    `\n=== mutation-gate: ${pkg.name} — re-verifying ${addressable.length} unverified ` +
      `mutant(s) in isolation (${patterns.length} line range(s)) ===`,
  )
  for (const p of patterns) console.log(`    mutate ${p}`)
  const configFile = writeConfig(
    pkg,
    patterns,
    reportPath,
    concurrency,
    dryRunTimeoutMinutes,
    '-retry',
    // `vitest: { related: false }` BELONGS HERE AND IS DELIBERATELY ABSENT.
    // It would make the second zero deterministic — with `related` off the
    // runner leaves `ctx.config.related` undefined
    // (`@stryker-mutator/vitest-runner`'s `vitest-test-runner.js`:
    // `this.ctx.config.related = this.options.vitest.related && relatedFiles ?
    // ... : undefined`), so the truncated import-graph walk cannot occur at
    // all. Measured 2026-11-19 and REJECTED: the flag also un-narrows
    // Stryker's INITIAL DRY RUN, which then executes every spec in the
    // package. On `@crm/api` that run died with `ConfigError: There were
    // failed tests in the initial test run` (specs that need a database are
    // not in any mutated file's related set and are never meant to run here),
    // Stryker wrote no report, and the retry turned a flap into a red for an
    // unrelated reason. A fresh process is therefore the discriminator we
    // actually have: measured, the reproduced mutant was KILLED by its
    // isolated re-run in 80s (`testsCompleted: 2`).
  )
  const started = Date.now()
  const res = await runStryker(pkg, configFile, remainingMs)
  const seconds = ((Date.now() - started) / 1000).toFixed(1)
  const parsed = readReport(reportPath, pkg)
  if (!parsed) {
    // No report from the retry is NOT "the mutants are fine": it is the gate
    // failing to re-verify, and `verification-integrity.md` puts that on the
    // same footing as any other could-not-run — exit 2, not a quiet pass.
    fail(
      retryNoReportMessage({
        pkgName: pkg.name,
        addressable,
        code: res.code,
        timedOut: res.timedOut,
        remainingMs,
      }),
    )
  }
  return {
    ...retryOutcome({
      addressable,
      unaddressable,
      verifiedKeys: parsed.verifiedKeys,
      retrySurvivors: parsed.survivors,
      firstPassSurvivors,
    }),
    seconds,
  }
}

/**
 * Removes a killed run's `.stryker-tmp` sandbox WITHOUT ever throwing — backlog 493. On Windows
 * the SIGKILLed workers still hold files in it, so `rmSync` raises EBUSY; uncaught inside the
 * child `close` handler that ended the process with exit 1, which pre:bash:mutation-gate reads
 * as a real finding (BLOCK) instead of the timeout's exit 2 (SKIP). The leftover is logged and
 * the next run's Stryker clears it. `rm` / `log` are injected so a test can throw on demand.
 */
export function cleanupSandbox(dir, rm = rmSync, log = console.warn) {
  try {
    rm(dir, { recursive: true, force: true })
    return true
  } catch (err) {
    log(
      `::warning::mutation-gate: could not remove the sandbox ${dir} (${err?.code ?? err}); ` +
        `leftover files are cleared by the next run`,
    )
    return false
  }
}

/**
 * Backlog 486: a gate run during a `git push` (or any concurrent `pnpm test`) shares the api
 * build-cache lock with it and used to die with a confusing "failed tests in the initial test
 * run". Returns the live holder's pid when the lock directory exists and its `holder.json` pid
 * is alive (and not us), else null. A dead / unreadable holder is NOT reported: build-lock.ts
 * reclaims those itself. `isAlive` is injected for tests.
 */
export function liveBuildLockHolder(lockDir = API_BUILD_LOCK_DIR, isAlive = defaultIsAlive) {
  let pid
  try {
    pid = JSON.parse(readFileSync(path.join(lockDir, 'holder.json'), 'utf8')).pid
  } catch {
    return null
  }
  return Number.isInteger(pid) && pid !== process.pid && isAlive(pid) ? pid : null
}

function defaultIsAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return err?.code === 'EPERM' // exists, just not ours to signal
  }
}

/** True when Stryker's output shows it lost to a held build/cache lock (build-lock.ts timeout, EBUSY). */
export function isBuildLockFailure(out) {
  return /\[build-lock\] gave up waiting|EBUSY|resource busy or locked/i.test(out ?? '')
}

export function buildLockMessage(detail) {
  return (
    `another build is running (${detail}). The mutation gate shares the api build-cache lock ` +
    `with \`pnpm test\` / the pre-push hook; nothing was verified. Wait for that run to ` +
    `finish and re-run the gate.`
  )
}

export function runStryker(pkg, configFile, remainingMs) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [STRYKER_BIN, 'run', configFile], {
      cwd: path.join(REPO_ROOT, pkg.dir),
      // GITHUB_STEP_SUMMARY emptied for Stryker only: Vitest's `github-actions` reporter
      // (on by default under GITHUB_ACTIONS) appends a job summary on EVERY vitest run, and
      // Stryker runs vitest once per mutant, so a whole-package sweep wrote 1-2 MB and GitHub
      // dropped the step summary (limit 1024k). The gate's own summary() still writes it.
      env: { ...process.env, FORCE_COLOR: '0', GITHUB_STEP_SUMMARY: '' },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true, // own process group → we can kill Stryker's children too
    })

    let out = ''
    const capture = (chunk) => {
      const s = chunk.toString()
      out += s
      process.stdout.write(s)
    }
    child.stdout.on('data', capture)
    child.stderr.on('data', capture)

    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch {
        child.kill('SIGKILL')
      }
    }, remainingMs)

    child.on('close', (code) => {
      clearTimeout(timer)
      if (timedOut) {
        // Stryker cleans its own sandbox on a normal exit but never gets the
        // chance when we SIGKILL it. Left behind, `.stryker-tmp` is a full copy
        // of the package (gitignored, but it confuses the next `pnpm test` run
        // and can be gigabytes on a repeated timeout).
        cleanupSandbox(path.join(REPO_ROOT, pkg.dir, '.stryker-tmp'))
      }
      resolve({ code: code ?? 1, out, timedOut })
    })
    child.on('error', (err) => {
      clearTimeout(timer)
      resolve({ code: 1, out: out + String(err), timedOut })
    })
  })
}
