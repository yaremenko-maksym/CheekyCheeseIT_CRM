#!/usr/bin/env node
/**
 * check-pnpm-audit.mjs — pnpm audit gate with a reasoned exception list
 * (task-prod-runtime-vulns, 2026-08-16).
 *
 * WHY THIS EXISTS
 * ----------------
 * Before this guard there was NO automated dependency-vulnerability check at
 * all. `pnpm audit` on `main` had quietly accumulated 21 high-severity findings
 * — nobody was looking, because nothing ran it and nothing would have told
 * anyone if it went red. This guard runs `pnpm audit` on every CI run and
 * fails when a NEW finding at or above `audit_level` (see
 * scripts/devops/pnpm-audit-exceptions.json) is not covered by an explicit,
 * reasoned exception.
 *
 * WHAT "COVERED" MEANS
 * ---------------------
 * Exceptions are keyed by exact GHSA id (github_advisory_id), grouped by
 * package for readability, in scripts/devops/pnpm-audit-exceptions.json. A
 * group is a list of GHSA ids sharing one `reason`. This is deliberately NOT
 * "the package name is in the list" — a package having ONE previously-accepted
 * advisory does not blanket-cover a DIFFERENT, newly-published advisory for the
 * same package. Each GHSA id must be individually listed, so a new CVE in an
 * already-excepted package still gates CI red until someone consciously
 * triages it.
 *
 * "An exception without a written reason is not accepted" (task AC6) is enforced
 * mechanically, not just by convention: every exception group's `reason` must
 * contain at least MIN_REASON_LENGTH letters/digits (`_comment` and
 * empty/placeholder strings do not count). A group that fails this check is
 * NOT treated as an accepted exception at all — its advisories fall straight
 * through to the severity-threshold check below, exactly as if the group
 * did not exist. This mirrors check-mutation-suppressions.mjs's "a
 * suppression with no reason is not a suppression" rule, applied to security
 * exceptions instead of mutation exceptions.
 *
 * THRESHOLD
 * ---------
 * `audit_level` in the exceptions JSON (default "moderate" if absent) mirrors
 * `pnpm audit --audit-level`: any advisory whose severity rank is AT OR ABOVE
 * that level, and is not covered by a valid exception, fails the gate. Findings
 * below the threshold are printed for visibility but never gate CI — this
 * keeps the exception list from having to carry every low-severity, low-signal
 * finding just to stay green.
 *
 * STALE EXCEPTIONS
 * -----------------
 * A GHSA id listed in the exceptions file that no longer appears in the live
 * `pnpm audit` output (the underlying package was bumped past it) is reported
 * as a WARNING, not a failure — the same "ghost allowlist" treatment
 * check-prod-ddl-wiring.py gives KNOWN_NOT_WIRED entries that no longer exist
 * on disk. It keeps the file naturally prunable without turning "we fixed
 * something" into a required follow-up edit.
 *
 * USAGE
 * -----
 *   scripts/devops/check-pnpm-audit.mjs                    # runs the real
 *                                                           # `pnpm audit --json`
 *                                                           # against this repo
 *   scripts/devops/check-pnpm-audit.mjs <audit.json>        # reads a
 *                                                           # pre-computed audit
 *                                                           # report instead (this
 *                                                           # guard's own test
 *                                                           # fixtures use this —
 *                                                           # `pnpm audit` needs
 *                                                           # network + the real
 *                                                           # lockfile, neither of
 *                                                           # which a deterministic
 *                                                           # negative test can
 *                                                           # rely on)
 *   scripts/devops/check-pnpm-audit.mjs <audit.json> <exceptions.json>
 *                                                           # also override the
 *                                                           # exceptions file (test
 *                                                           # fixtures only)
 *
 * The optional arguments exist ONLY so this guard's own test can point it at
 * fabricated input. They change what is inspected, never how strictly.
 *
 * FAIL LOUD ON UNRECOGNIZED SHAPE (security-review PR #536 round 2, MED-2/
 * MED-3) — "could not check" is not "found nothing":
 *   - If the parsed JSON has no `advisories` object at all (pnpm changes its
 *     output schema, or the command produced something else entirely), the
 *     OLD code defaulted to `{}` via `??` and reported a silent, false "OK —
 *     0 advisories". That is indistinguishable from a genuinely clean audit.
 *     Now: a missing/malformed `advisories` key is a hard failure with its
 *     own distinct message, never a green run.
 *   - If an advisory's `severity` string is not one of the five known ranks
 *     (`info`/`low`/`moderate`/`high`/`critical`), the OLD code defaulted its
 *     rank to `0` via `?? 0` — the LOWEST rank, i.e. an unrecognized severity
 *     silently never gated, even if pnpm/GHSA introduce a NEW tier for
 *     something worse than "critical". Now: an unrecognized severity string
 *     is collected separately and fails the gate regardless of threshold —
 *     unknown is treated as "could be anything", not as "harmless".
 * Both were reproduced by the reviewer with fixtures before this fix; both
 * have their own negative case in the test file below (a fixture with a
 * missing `advisories` key, and one with a fabricated unknown severity
 * string), proving the OLD code went green on them and the NEW code goes red.
 *
 * REGISTRY UNREACHABLE vs. OUTPUT SHAPE UNRECOGNIZED (security-review PR #536
 * round 3, MED-B) — two DIFFERENT failure modes, now with two DIFFERENT
 * messages, not one generic "could not verify":
 *   - `pnpm audit` is a network call, and this guard sits on the required
 *     merge path — a single registry blip used to fail the WHOLE repo's CI on
 *     the first hiccup, with a message ("output shape unrecognized") that
 *     diagnoses the wrong problem for the far more likely cause. Now
 *     `runRealAudit()` retries up to AUDIT_MAX_ATTEMPTS times (with a
 *     backoff delay between them) before giving up, and ONLY treats an
 *     attempt as a genuine network/registry failure — not as "got JSON,
 *     shape is wrong" — when the command produced no parseable JSON at all
 *     (empty stdout, a timeout, a non-JSON error page, etc.). A `pnpm audit`
 *     invocation that legitimately exits non-zero BECAUSE it found
 *     vulnerabilities still returns immediately on the first attempt — that
 *     is real data, not a failure to retry away.
 *   - If every attempt is exhausted without ever getting parseable JSON, the
 *     message says "could not reach" — a transient/network problem — never
 *     the MED-2 "shape unrecognized" wording, which is reserved for the case
 *     where a `pnpm audit` invocation DID succeed and DID return JSON, but
 *     that JSON does not have the `advisories` shape this guard expects.
 *
 * WIDER RETRY BUDGET (task-audit-gate-tolerance, 2026-09-04) — the original
 * MED-B budget (3 attempts x 60s timeout, flat 5s delay between them, ~3.2min
 * worst case) proved too tight for a registry that is merely SLOW, not dead:
 * this required check went red on four PRs in a row (#650 x3, #653) on the
 * exact same "could not reach the package registry after 3 attempts"
 * message, each time cleared by nothing more than a manual
 * `gh run rerun --failed`. npm's status page read "operational" throughout,
 * and a local `pnpm audit` against the same lockfile also missed the old
 * budget that same afternoon — evidence of a slow endpoint, not an outage,
 * against a budget tuned for the latter. Deliberately NOT fail-open (a
 * separate question the owner has not answered — the policy is unchanged):
 *   - AUDIT_TIMEOUT_MS: 60_000 -> 180_000ms, so a slow-but-alive attempt has
 *     room to actually finish instead of being killed mid-response.
 *   - AUDIT_MAX_ATTEMPTS: 3 -> 5.
 *   - Retry delay: flat 5s -> a growing backoff (15s, 30s, 60s, 120s — see
 *     DEFAULT_AUDIT_RETRY_DELAYS_MS) so a genuinely dead registry is not
 *     hammered every 5s for the whole budget, while a merely-slow one still
 *     gets its next attempt soon.
 *   - Worst case is now ~18-19 minutes (5 x 180s + 15+30+60+120s of delay)
 *     against the previous ~3.2 minutes. At genuine, sustained
 *     unavailability the gate is still red — same distinct "could not reach"
 *     message, same non-zero exit — it just tries harder, longer, before
 *     saying so. See scripts/devops/pnpm-audit-runbook.md's "slow registry"
 *     section for what a red run like this should make you check first.
 *
 * The real command is configurable via `PNPM_AUDIT_CMD` (space-separated,
 * default `pnpm audit --json`) ONLY so this guard's own test can point the
 * retry loop at a fake, deterministic, offline script instead of a real
 * network call — see test-check-pnpm-audit.sh's "registry unreachable" cases.
 *
 * PR MODE — A PR IS RED ONLY FOR WHAT IT CHANGES (backlog 176, 2026-12-15)
 * -----------------------------------------------------------------------
 * A newly-published advisory used to turn this required check red on every
 * open PR at once, including PRs that never touched a dependency: the gate
 * went red from the calendar, not from the diff. `PNPM_AUDIT_PR_BASE` (a git
 * revision; ci.yml sets `HEAD^1` on pull_request, where HEAD is the merge
 * commit checked out with fetch-depth 2, so HEAD^1 is the base tip) switches
 * the guard into PR mode:
 *   - It lists the files that differ between that base and HEAD. When none of
 *     them is an audit input (pnpm-lock.yaml, any package.json,
 *     pnpm-workspace.yaml, .npmrc, the exceptions file, this guard), nothing
 *     the audit reads was changed by the PR, so an unaccepted advisory cannot
 *     be the PR's doing: it is printed as a `::warning` and in the step
 *     summary ("not caused by this PR; the nightly audit owns it") and the
 *     step passes. The exceptions file and this guard count as inputs because
 *     a PR that deletes an exception group would otherwise pass here and turn
 *     main red after merge.
 *   - When an audit input DID change, or the diff cannot be computed (missing
 *     base, shallow clone, not a git checkout), the full gate runs exactly as
 *     before. Unknown is treated as changed: strictness is the default.
 *   - Only unaccepted advisories (above) are relaxed. An expired group
 *     (below), a reasonless, tierless, undated or malformed-date group, a
 *     module mismatch, an unknown severity and a tier violation stay FAIL in
 *     every mode.
 *   - Unreachable registry (fix round 1 CR-M-3, backlog 153): in PR mode
 *     when the PR changed no audit input, it is a `::warning` that the audit
 *     did NOT run, and the step passes: a registry outage is not the PR's
 *     doing and used to turn every open PR red. A PR that changed an audit
 *     input (or whose diff is unknown) still fails, so it cannot merge
 *     unaudited. The exceptions file is not
 *     validated on that path either. With an empty base (push, dispatch,
 *     nightly) it stays FAIL: an instrument that did not look must not pass
 *     silently there. "Unreachable" = no parseable output after the retries
 *     (timeout, empty stdout, an HTML error page) or pnpm's own
 *     `{"error": ...}` JSON envelope with a network code: a syscall code such
 *     as ECONNREFUSED, or ERR_PNPM_AUDIT_BAD_RESPONSE (registry 5xx). Any
 *     other ERR_PNPM_* envelope is deterministic and FAILs in every mode.
 * Approach chosen over auditing the base tree: `pnpm audit` needs the
 * workspace manifests next to the lockfile, and "inputs unchanged" already
 * proves the base audit would print the same advisories, without a second
 * network call. Empty/unset `PNPM_AUDIT_PR_BASE` (push to main,
 * workflow_dispatch, .github/workflows/audit-nightly.yml) = full gate. The
 * nightly run owns new advisories and alerts on them (KIND=audit); ci.yml's
 * post-merge run on main keeps the step but marks it continue-on-error, so a
 * calendar red never raises ci-main-broken ("revert the last merge").
 *
 * EXPIRY (GH #1388, 2026-12-15; fix round 1 SR-M-1, SR-M-2 / CR-M-1)
 * ------------------------------------------------------------------
 * Every group must carry `"expires": "YYYY-MM-DD"` (a real calendar date,
 * compared in UTC). A missing, malformed or impossible date makes the whole
 * group invalid, the same treatment as a missing reason: an undated group
 * would live forever. After the date (today > expires) the gate FAILS naming
 * the group ("exception group <name> expired on <date>: re-triage") in EVERY
 * mode, pull requests included: the expiry is the exceptions file's own
 * validity, not a new advisory, and a PR must not carry a stale group onto
 * main. Its advisories stay accepted, so the message is about the stale
 * triage, not a phantom new finding. `PNPM_AUDIT_TODAY` (YYYY-MM-DD) overrides
 * the clock ONLY for this guard's own test, so the cases that run the real
 * exceptions file do not go red on the expiry date themselves.
 *
 * VERIFIED EVIDENCE AND GONE IDS (backlog 288, 2026-12-16)
 * ---------------------------------------------------------
 * A group once kept ten dead xmldom ids alive for weeks: its reason said a bump
 * would break a spec, the bump had happened, and the "no longer reported"
 * WARNING named them while nothing acted on it. So every group also carries
 * `"verified": "YYYY-MM-DD"` (the day its reachability claim was last re-run;
 * not in the future) and `"check"` (the command that re-runs it, typically
 * `pnpm why <pkg> -r`; recorded, never executed here). A missing or malformed
 * pair invalidates the group, like a missing `expires`. A `verified` older than
 * VERIFIED_MAX_AGE_DAYS FAILs in every mode, and so does an exception GHSA id
 * that the audit no longer reports FOR THAT GROUP'S MODULE (formerly a warning).
 *
 * Tests: scripts/devops/tests/test-check-pnpm-audit.sh (positive AND negative
 * cases, including a deliberately-vulnerable unlisted package and a
 * deliberately-reasonless exception entry — task AC7: "a known vulnerable
 * version is added -> the gate goes red; removed -> green").
 */
import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SELF_DIR = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(SELF_DIR, '../..')
const DEFAULT_EXCEPTIONS_PATH = path.join(SELF_DIR, 'pnpm-audit-exceptions.json')

const SEVERITY_RANK = { info: 0, low: 1, moderate: 2, high: 3, critical: 4 }
const DEFAULT_AUDIT_LEVEL = 'moderate'
const MIN_REASON_LENGTH = 20
// Backlog 288: a reachability claim is re-run at least once a quarter. 90 days is one
// dependency-bump cycle here; past it the claim is "true when written", which is not enough
// for a licence to ignore an advisory. `expires` caps the whole group; this caps the evidence.
const VERIFIED_MAX_AGE_DAYS = 90
const DAY_MS = 86_400_000

// Retry budget for the network call — see the module header's "WIDER RETRY
// BUDGET" section for why these numbers, not the ones this guard shipped
// with originally.
const AUDIT_MAX_ATTEMPTS = 5
const AUDIT_TIMEOUT_MS = 180_000

// Growing backoff between attempts: 15s, 30s, 60s, 120s — index 0 is the
// delay after attempt 1 (before attempt 2), and so on; AUDIT_MAX_ATTEMPTS - 1
// entries for AUDIT_MAX_ATTEMPTS attempts. PNPM_AUDIT_RETRY_DELAY_MS, when
// set, overrides EVERY entry uniformly — used ONLY by this guard's own test
// to shrink the whole sequence from seconds to milliseconds. The retry
// COUNT, the growth SHAPE (asserted separately, see the "default backoff
// grows" test case), and the failure classification are what the tests
// verify, never real wall-clock backoff timing.
const DEFAULT_AUDIT_RETRY_DELAYS_MS = [15_000, 30_000, 60_000, 120_000]

function retryDelayMs(attempt) {
  const override = process.env.PNPM_AUDIT_RETRY_DELAY_MS
  if (override !== undefined) return Number(override)
  // Clamp to the last configured delay if there were ever more attempts than
  // delays — keeps this safe against AUDIT_MAX_ATTEMPTS growing again later
  // without a matching entry added here.
  return DEFAULT_AUDIT_RETRY_DELAYS_MS[attempt - 1] ?? DEFAULT_AUDIT_RETRY_DELAYS_MS.at(-1)
}

const AUDIT_FIXTURE_ARG = process.argv[2]
const EXCEPTIONS_FIXTURE_ARG = process.argv[3]
const LOCKFILE_ARG = process.argv[4]

// PR mode — see the module header's "PR MODE" section.
const AUDIT_INPUT_PATHS = new Set([
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  '.npmrc',
  'scripts/devops/pnpm-audit-exceptions.json',
  'scripts/devops/check-pnpm-audit.mjs',
])
const isAuditInput = (p) => AUDIT_INPUT_PATHS.has(p) || path.posix.basename(p) === 'package.json'

/**
 * Returns { prMode, inputsChanged, detail }. Anything short of a clean
 * "no audit input differs from the base" answer counts as changed.
 */
function resolvePrMode() {
  const base = process.env.PNPM_AUDIT_PR_BASE ?? ''
  if (base === '') return { prMode: false, inputsChanged: true, detail: 'PNPM_AUDIT_PR_BASE unset' }
  let out
  try {
    out = execFileSync('git', ['diff', '--name-only', '--no-renames', base, 'HEAD'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (err) {
    const why = (err.stderr || err.message || String(err)).toString().trim().split('\n')[0]
    return {
      prMode: true,
      inputsChanged: true,
      detail: `could not diff against ${base} (${why}); running the full gate`,
    }
  }
  const changed = out.split('\n').filter(Boolean).filter(isAuditInput)
  return changed.length > 0
    ? { prMode: true, inputsChanged: true, detail: `audit inputs changed: ${changed.join(', ')}` }
    : { prMode: true, inputsChanged: false, detail: `no audit input differs from ${base}` }
}

// Expiry — see the module header's "EXPIRY" section.
function isIsoDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const d = new Date(`${s}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s
}

function todayUtc() {
  const override = process.env.PNPM_AUDIT_TODAY
  if (override === undefined) return new Date().toISOString().slice(0, 10)
  if (!isIsoDate(override))
    throw new Error(`PNPM_AUDIT_TODAY is not a YYYY-MM-DD date: ${override}`)
  return override
}

const groupName = (g) => `${g.module ?? '(unknown module)'} [${(g.ghsa_ids ?? []).join(', ')}]`

function appendStepSummary(lines) {
  const file = process.env.GITHUB_STEP_SUMMARY
  if (file) appendFileSync(file, `${lines.join('\n')}\n`)
}

// Marker so `loadAuditJson()` can tell "every retry attempt produced nothing
// parseable" apart from any other kind of thrown error.
const AUDIT_UNREACHABLE = Symbol('pnpm-audit-unreachable')

// Usable output: parseable JSON that is not pnpm's network-error envelope.
// Under --json pnpm 7.32.4 prints errors as `{"error": {"code", "message"}}`
// on stdout (exit 1). Observed 2026-12-15: a refused connection gives
// `ECONNREFUSED` (syscall code), a registry 503 gives
// `ERR_PNPM_AUDIT_BAD_RESPONSE`. Those mean the registry did not answer: retried,
// then "unreachable". Any other `ERR_PNPM_*` code (no audit endpoint, bad
// config, ...) is deterministic, so it is returned as-is and fails below in
// every mode with its own message.
const isNetworkErrorCode = (code) =>
  typeof code !== 'string' ||
  code === 'ERR_PNPM_AUDIT_BAD_RESPONSE' ||
  code.startsWith('ERR_PNPM_FETCH_') ||
  !code.startsWith('ERR_PNPM_')
function looksLikeAuditData(str) {
  if (typeof str !== 'string' || str.trim() === '') return false
  let parsed
  try {
    parsed = JSON.parse(str)
  } catch {
    return false
  }
  const isEnvelope =
    parsed && typeof parsed === 'object' && 'error' in parsed && !('advisories' in parsed)
  return !(isEnvelope && isNetworkErrorCode(parsed.error?.code))
}

// Synchronous sleep — execFileSync is already synchronous top-to-bottom, and
// this script has no event loop work to yield to in between retries. The
// SharedArrayBuffer + Atomics.wait idiom is the standard way to block
// synchronously in Node without a busy-wait loop.
//
// PNPM_AUDIT_SKIP_SLEEP, when set, skips the actual wait — used ONLY by this
// guard's own test to observe the real, un-overridden DEFAULT_AUDIT_RETRY_DELAYS_MS
// values in the "retrying in Xms" log line (proving the backoff GROWS: 15000
// -> 30000 -> 60000 -> 120000) without paying real wall-clock time for it.
// Distinct from PNPM_AUDIT_RETRY_DELAY_MS above, which changes the computed
// delay itself (for tests that only care about retry COUNT, not shape).
function sleepSync(ms) {
  if (process.env.PNPM_AUDIT_SKIP_SLEEP === '1') return
  const sab = new SharedArrayBuffer(4)
  Atomics.wait(new Int32Array(sab), 0, 0, ms)
}

function attemptRealAudit() {
  const [cmd, ...args] = (process.env.PNPM_AUDIT_CMD ?? 'pnpm audit --json').split(' ')
  return execFileSync(cmd, args, {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: AUDIT_TIMEOUT_MS,
  })
}

function runRealAudit() {
  for (let attempt = 1; attempt <= AUDIT_MAX_ATTEMPTS; attempt++) {
    let out
    let reason = 'exit 0'
    try {
      out = attemptRealAudit()
    } catch (err) {
      // `pnpm audit` exits non-zero whenever it finds ANY vulnerability at or
      // above ITS OWN default threshold — that is expected, not a failure,
      // and it still writes the full JSON report to stdout. That is real
      // data: returned below immediately, no retry needed.
      out = err.stdout
      reason = err.signal
        ? `killed by ${err.signal} (timeout after ${AUDIT_TIMEOUT_MS}ms)`
        : (err.message ?? String(err))
    }
    if (looksLikeAuditData(out)) return out

    // Anything else (empty stdout, a timeout, a non-JSON error page from a
    // registry proxy, pnpm's JSON error envelope, connection refused, ...) is
    // treated as a possibly-transient network/registry problem — retry before
    // giving up.
    if (typeof out === 'string' && out.trim() !== '')
      reason += `; stdout: ${out.trim().replace(/\s+/g, ' ').slice(0, 200)}`
    if (attempt < AUDIT_MAX_ATTEMPTS) {
      const delay = retryDelayMs(attempt)
      console.log(
        `   pnpm audit attempt ${attempt}/${AUDIT_MAX_ATTEMPTS} produced no usable output (${reason}) — retrying in ${delay}ms...`,
      )
      sleepSync(delay)
    }
  }
  const err = new Error('pnpm audit did not produce parseable output after all retries')
  err[AUDIT_UNREACHABLE] = true
  throw err
}

function loadAuditJson() {
  if (AUDIT_FIXTURE_ARG) {
    return JSON.parse(readFileSync(AUDIT_FIXTURE_ARG, 'utf8'))
  }
  let raw
  try {
    raw = runRealAudit()
  } catch (err) {
    if (err[AUDIT_UNREACHABLE]) {
      console.log('== check-pnpm-audit.mjs ==')
      console.log('')
      // CR-M-3 / backlog 153: a registry outage is not the PR's doing, so a PR
      // that changed no audit input passes with a warning. A PR that changed an
      // audit input (or whose diff is unknown) still fails: it must not merge
      // unaudited. The full gate (push, dispatch, nightly) always fails on it.
      const { prMode, inputsChanged } = resolvePrMode()
      if (prMode && !inputsChanged) {
        const msg = `pnpm audit did NOT run: the package registry was unreachable after ${AUDIT_MAX_ATTEMPTS} attempts. This pull request changed no audit input and was NOT audited (exceptions file not validated either); the nightly audit still fails on this (the main-branch audit step is continue-on-error)`
        console.log(`::warning::${msg}`)
        appendStepSummary(['### pnpm audit did NOT run', '', `⚠️ ${msg}.`])
        console.log('WARNING (pull request): audit not run; step passes. Re-run the job to audit.')
        process.exit(0)
      }
      console.log(
        `FAIL: could not reach the package registry after ${AUDIT_MAX_ATTEMPTS} attempts.`,
      )
      console.log(
        '`pnpm audit` never produced parseable output — this looks like a transient network or',
      )
      console.log(
        'registry problem, NOT an unrecognized output shape (that is a different, separate',
      )
      console.log(
        "failure — see this guard's other message for it). Re-run the job; if this persists,",
      )
      console.log('check registry status before assuming the dependency tree itself is at fault.')
      process.exit(1)
    }
    throw err
  }
  return JSON.parse(raw)
}

function meaningfulLength(str) {
  return typeof str === 'string' ? str.replace(/[^\p{L}\p{N}]/gu, '').length : 0
}

/**
 * Returns { auditLevel, byGhsa: Map<ghsaId, {reason, valid, module, tier}>,
 * invalidGroups: [{module, reason}] }.
 */
function loadExceptions() {
  const exceptionsPath = EXCEPTIONS_FIXTURE_ARG ?? DEFAULT_EXCEPTIONS_PATH
  const raw = readFileSync(exceptionsPath, 'utf8')
  const parsed = JSON.parse(raw)
  const auditLevel = parsed.audit_level ?? DEFAULT_AUDIT_LEVEL

  const byGhsa = new Map()
  const invalidGroups = []
  const badTierGroups = []
  const badDateGroups = [] // `expires` missing or not a real YYYY-MM-DD date
  const expiredGroups = [] // valid group whose `expires` is before today (UTC)
  const badVerifyGroups = [] // `verified` / `check` missing, malformed or in the future (288)
  const staleVerifyGroups = [] // valid group whose `verified` is older than VERIFIED_MAX_AGE_DAYS
  const today = todayUtc()

  for (const group of parsed.exceptions ?? []) {
    const reason = group.reason ?? ''
    // SR-M-1: an unknown/missing tier is not an exception (fail closed, exact-case match).
    const tierOk = ALLOWED_TIERS.has(group.tier)
    // Fix round 1 SR-M-1: a missing `expires` is invalid, exactly like a malformed one.
    const dateOk = isIsoDate(group.expires)
    // Backlog 288: the date the reachability claim was last verified, and the command that
    // verified it. A future date is refused: it would never go stale. `check` is recorded,
    // never executed here.
    const verifyOk =
      isIsoDate(group.verified) &&
      group.verified <= today &&
      typeof group.check === 'string' &&
      group.check.trim().length > 0
    const valid = meaningfulLength(reason) >= MIN_REASON_LENGTH && tierOk && dateOk && verifyOk
    if (!tierOk) {
      badTierGroups.push({ module: group.module ?? '(unknown module)', tier: group.tier })
    } else if (!dateOk) {
      badDateGroups.push({ name: groupName(group), expires: group.expires })
    } else if (!verifyOk) {
      badVerifyGroups.push({ name: groupName(group), verified: group.verified, check: group.check })
    } else if (!valid) {
      invalidGroups.push({ module: group.module ?? '(unknown module)', reason })
    } else if (today > group.expires) {
      expiredGroups.push({ name: groupName(group), expires: group.expires })
    } else if (
      (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${group.verified}T00:00:00Z`)) / DAY_MS >
      VERIFIED_MAX_AGE_DAYS
    ) {
      staleVerifyGroups.push({
        name: groupName(group),
        verified: group.verified,
        check: group.check,
      })
    }
    for (const ghsa of group.ghsa_ids ?? []) {
      byGhsa.set(ghsa, { reason, valid, module: group.module, tier: group.tier })
    }
  }

  return {
    auditLevel,
    byGhsa,
    invalidGroups,
    badTierGroups,
    badDateGroups,
    expiredGroups,
    badVerifyGroups,
    staleVerifyGroups,
    groups: parsed.exceptions ?? [],
  }
}

/**
 * Tier enforcement: a group whose `tier` says build/dev-only is only valid while every installed
 * version of its module is flagged `dev: true` in the pnpm lockfile (v5.x `/name/ver` and v6
 * `/name@ver` keys; peer suffixes ignored). Returns one finding per non-dev version.
 */
function parseLockfilePackages(text) {
  const pkgs = []
  let cur
  for (const line of text.split('\n')) {
    const key = line.match(/^ {2}'?\/((?:@[^/@]+\/)?[^/@]+)[/@](\d[^_:'()]*)/)
    if (key) {
      cur = { name: key[1], version: key[2], dev: false }
      pkgs.push(cur)
    } else if (/^ {2}\S/.test(line)) {
      cur = undefined
    } else if (cur && /^ {4}dev: true\s*$/.test(line)) {
      cur.dev = true
    }
  }
  return pkgs
}

// Exact tier string(s) that opt a group into the lockfile cross-check.
const DEV_ONLY_TIERS = new Set(['build/dev-only'])
// Every tier an exception group may declare (exact, case-sensitive). Only build/dev-only is
// cross-checked against the lockfile; the others are reachability claims verified by hand.
const ALLOWED_TIERS = new Set([...DEV_ONLY_TIERS, 'prod-runtime', 'test-only'])
// Lockfile majors whose `/name/ver` (v5) or `/name@ver` (v6) keys parseLockfilePackages understands.
const SUPPORTED_LOCKFILE_MAJORS = new Set(['5', '6'])

/**
 * Fail-closed: returns one message per problem. An unreadable, unsupported-format or empty-parse
 * lockfile, or a listed module with ZERO lockfile entries (an absent module cannot be proven
 * dev-only; prune the group instead), is a problem — never a silent pass.
 */
function findTierViolations(exceptionGroups) {
  const modules = new Set(
    exceptionGroups.filter((g) => DEV_ONLY_TIERS.has(g.tier) && g.module).map((g) => g.module),
  )
  if (modules.size === 0) return []
  const lockPath = LOCKFILE_ARG ?? path.join(REPO_ROOT, 'pnpm-lock.yaml')
  let text
  try {
    text = readFileSync(lockPath, 'utf8')
  } catch (err) {
    return [`cannot read lockfile ${lockPath}: ${err.code ?? err.message}`]
  }
  const major = text.match(/^lockfileVersion:\s*'?(\d+)\./m)?.[1]
  if (!SUPPORTED_LOCKFILE_MAJORS.has(major)) {
    return [
      `unsupported lockfileVersion (major ${major ?? 'missing'}); parser supports 5.x and 6.x`,
    ]
  }
  const pkgs = parseLockfilePackages(text)
  if (pkgs.length === 0) return ['no packages parsed from the lockfile; cross-check cannot run']
  const problems = []
  for (const mod of modules) {
    const found = pkgs.filter((p) => p.name === mod)
    if (found.length === 0)
      problems.push(`${mod}: no entry in the lockfile (stale group? prune it)`)
    for (const p of found)
      if (!p.dev) problems.push(`${p.name}@${p.version}: installed without dev: true`)
  }
  return problems
}

function main() {
  const audit = loadAuditJson()
  const {
    auditLevel,
    byGhsa,
    invalidGroups,
    badTierGroups,
    badDateGroups,
    expiredGroups,
    badVerifyGroups,
    staleVerifyGroups,
    groups,
  } = loadExceptions()
  const { prMode, inputsChanged, detail: modeDetail } = resolvePrMode()
  // Backlog 176: unaccepted advisories only warn when the PR changed no audit input.
  const advisoriesAreWarnings = prMode && !inputsChanged
  const thresholdRank = SEVERITY_RANK[auditLevel] ?? SEVERITY_RANK[DEFAULT_AUDIT_LEVEL]

  // MED-2 (security-review PR #536 round 2): the `advisories` key must
  // actually be present and be an object. A missing/malformed key means
  // `pnpm audit`'s output shape changed (or the command produced something
  // unexpected) — NOT "zero vulnerabilities". Failing loud here, with its
  // own message, is the whole point: the old `audit.advisories ?? {}`
  // silently produced an empty list indistinguishable from a clean run.
  if (
    typeof audit !== 'object' ||
    audit === null ||
    !('advisories' in audit) ||
    typeof audit.advisories !== 'object' ||
    audit.advisories === null ||
    Array.isArray(audit.advisories)
  ) {
    console.log('== check-pnpm-audit.mjs ==')
    console.log('')
    console.log('FAIL: could not verify — the audit report has no `advisories` object at all.')
    if (audit && typeof audit === 'object' && audit.error)
      console.log(`pnpm reported: ${audit.error.code ?? '?'}: ${audit.error.message ?? '?'}`)
    console.log(
      'This is NOT the same as "0 vulnerabilities found": either `pnpm audit`\'s JSON output',
    )
    console.log('shape changed, or the command produced something unexpected. Refusing to report a')
    console.log('silent green on unrecognized input — inspect the raw `pnpm audit --json` output')
    console.log("by hand and update this guard's parsing if the shape genuinely changed.")
    process.exit(1)
  }

  const advisories = Object.values(audit.advisories)

  const gated = [] // fails the build
  const accepted = [] // covered by a valid exception
  const belowThreshold = [] // not covered, but below the gate's severity floor
  const unknownSeverity = [] // MED-3: severity string we don't recognize — never silently below-threshold
  const seenGhsa = new Set()
  const moduleMismatches = [] // SR-M-2: valid exception for this GHSA id, but a different module

  for (const adv of advisories) {
    const ghsa = adv.github_advisory_id
    // Backlog 288: an exception is live only while ITS module still reports the id.
    if (ghsa) seenGhsa.add(`${adv.module_name}\0${ghsa}`)
    const exc = ghsa ? byGhsa.get(ghsa) : undefined

    if (exc && exc.valid) {
      // SR-M-2: the GHSA id alone is not enough — the advisory must be about the group's module.
      if (exc.module === adv.module_name) {
        accepted.push({ adv, exc })
        continue
      }
      moduleMismatches.push({ adv, exc })
    }

    // MED-3 (security-review PR #536 round 2): an unrecognized severity
    // string used to fall through `SEVERITY_RANK[adv.severity] ?? 0` — rank
    // 0, the LOWEST possible, meaning it silently never gated regardless of
    // how bad it might actually be. A severity string outside our five known
    // ranks means we cannot judge it at all; treat that as worse than
    // unknown-but-harmless, not as "assume it's fine".
    if (!(adv.severity in SEVERITY_RANK)) {
      unknownSeverity.push(adv)
      continue
    }

    const rank = SEVERITY_RANK[adv.severity]
    if (rank >= thresholdRank) {
      gated.push(adv)
    } else {
      belowThreshold.push(adv)
    }
  }

  const staleExceptions = [...byGhsa.entries()]
    .filter(([ghsa, exc]) => !seenGhsa.has(`${exc.module}\0${ghsa}`))
    .map(([ghsa]) => ghsa)

  console.log('== check-pnpm-audit.mjs ==')
  console.log(`   audit_level (gate threshold): ${auditLevel}`)
  console.log(`   advisories reported: ${advisories.length}`)
  console.log(`   accepted (valid exception): ${accepted.length}`)
  console.log(`   below threshold (informational): ${belowThreshold.length}`)
  console.log(`   GATED (unaccepted, >= ${auditLevel}): ${gated.length}`)
  console.log(`   mode: ${prMode ? 'pull request' : 'full gate'} (${modeDetail})`)
  console.log('')

  if (belowThreshold.length > 0) {
    console.log(`-- below threshold, not gated --`)
    for (const adv of belowThreshold) {
      console.log(`   ${adv.severity.padEnd(8)} ${adv.module_name} (${adv.github_advisory_id})`)
    }
    console.log('')
  }

  if (accepted.length > 0) {
    console.log(`-- accepted exceptions --`)
    for (const { adv } of accepted) {
      console.log(`   ${adv.severity.padEnd(8)} ${adv.module_name} (${adv.github_advisory_id})`)
    }
    console.log('')
  }

  let failed = false

  if (unknownSeverity.length > 0) {
    failed = true
    console.log(
      `FAIL: ${unknownSeverity.length} advisory(ies) have a severity string this guard does`,
    )
    console.log(
      'not recognize (expected one of info/low/moderate/high/critical). Treating an unknown',
    )
    console.log('severity as harmless would be a silent false-green — refusing to guess:')
    for (const adv of unknownSeverity) {
      console.log(
        `   severity="${adv.severity}"  ${adv.module_name} (${adv.github_advisory_id ?? 'no GHSA id'})`,
      )
    }
    console.log('')
    console.log(
      'Fix: update SEVERITY_RANK in scripts/devops/check-pnpm-audit.mjs to include the new',
    )
    console.log('severity string at the correct rank, then re-run.')
    console.log('')
  }

  if (invalidGroups.length > 0) {
    failed = true
    console.log('FAIL: the following exception group(s) in')
    console.log('scripts/devops/pnpm-audit-exceptions.json have no (or too short a) reason.')
    console.log(
      'A reasonless exception is not an exception — its advisories are treated as UNACCEPTED',
    )
    console.log('and gate on severity like any other unlisted finding:')
    for (const g of invalidGroups) {
      console.log(`   module: ${g.module}  reason: ${JSON.stringify(g.reason)}`)
    }
    console.log('')
    console.log(
      `Fix: write a real reason (>= ${MIN_REASON_LENGTH} meaningful characters) explaining WHY this`,
    )
    console.log('advisory is accepted — reachability tier (prod-runtime / build / tests),')
    console.log('what actually reaches it, and (if applicable) the fix path deferred.')
    console.log('')
  }

  if (badTierGroups.length > 0) {
    failed = true
    console.log(
      `FAIL: exception group(s) with an unknown or missing tier (allowed: ${[...ALLOWED_TIERS].join(', ')}):`,
    )
    for (const g of badTierGroups)
      console.log(`   module: ${g.module}  tier: ${JSON.stringify(g.tier)}`)
    console.log('')
  }

  if (badDateGroups.length > 0) {
    failed = true
    console.log('FAIL: exception group(s) with a missing or malformed `expires` (expected a real')
    console.log(
      'YYYY-MM-DD date). A group without a valid date is not an exception — its advisories are UNACCEPTED:',
    )
    for (const g of badDateGroups)
      console.log(`   group: ${g.name}  expires: ${JSON.stringify(g.expires ?? null)}`)
    console.log('')
  }

  if (expiredGroups.length > 0) {
    // Fix round 1 SR-M-2 / CR-M-1: an expiry is the exceptions file's own
    // validity, not a new advisory, so it fails in every mode, PRs included.
    failed = true
    for (const g of expiredGroups)
      console.log(`FAIL: exception group ${g.name} expired on ${g.expires}: re-triage`)
    console.log('')
  }

  if (badVerifyGroups.length > 0) {
    failed = true
    console.log(
      'FAIL: exception group(s) without a valid `verified` (a real YYYY-MM-DD date, not in',
    )
    console.log(
      'the future) and a non-empty `check` (the command that verified the claim). Such a group is not an exception — its advisories are UNACCEPTED:',
    )
    for (const g of badVerifyGroups)
      console.log(
        `   group: ${g.name}  verified: ${JSON.stringify(g.verified ?? null)}  check: ${JSON.stringify(g.check ?? null)}`,
      )
    console.log('')
  }

  if (staleVerifyGroups.length > 0) {
    // Backlog 288: like `expires`, the evidence's age is the exceptions file's own validity.
    failed = true
    for (const g of staleVerifyGroups)
      console.log(
        `FAIL: exception group ${g.name} was last verified on ${g.verified} (over ${VERIFIED_MAX_AGE_DAYS} days ago): re-run \`${g.check}\`, then update \`verified\``,
      )
    console.log('')
  }

  if (staleExceptions.length > 0) {
    // Backlog 288: a gone id used to be a WARNING nobody acted on; the justification
    // kept a dead exception alive. It fails in every mode, like `expires`.
    failed = true
    console.log('FAIL: these exception GHSA ids are no longer reported by pnpm audit for their')
    console.log('module — the package was likely bumped past them. Prune the group(s) from')
    console.log('scripts/devops/pnpm-audit-exceptions.json:')
    for (const ghsa of staleExceptions) {
      console.log(`   ${ghsa} (module: ${byGhsa.get(ghsa)?.module ?? '?'})`)
    }
    console.log('')
  }

  if (moduleMismatches.length > 0) {
    failed = true
    console.log('FAIL: an advisory matched an exception by GHSA id but for a DIFFERENT module:')
    for (const { adv, exc } of moduleMismatches) {
      console.log(
        `   ${adv.module_name} (${adv.github_advisory_id}) vs exception group module ${exc.module}`,
      )
    }
    console.log('')
  }

  const tierViolations = findTierViolations(groups)
  if (tierViolations.length > 0) {
    failed = true
    console.log('FAIL: build/dev-only tier cross-check against the lockfile failed (a module that')
    console.log('reaches a production path, or a lockfile the guard cannot verify):')
    for (const v of tierViolations) console.log(`   ${v}`)
    console.log('')
    console.log('Fix: remove the production path, or re-triage the advisory as prod-reachable')
    console.log('(fix/override it) instead of keeping the build/dev-only exception.')
    console.log('')
  }

  if (gated.length > 0 && advisoriesAreWarnings) {
    // Backlog 176: the PR changed no audit input, so these are not its doing.
    console.log(`WARNING: ${gated.length} unaccepted advisory(ies) at or above "${auditLevel}" —`)
    console.log('not caused by this PR (no audit input changed); the nightly audit owns them.')
    for (const adv of gated) {
      console.log(
        `::warning::${adv.module_name} ${adv.github_advisory_id} (${adv.severity}) is unaccepted — not caused by this PR; nightly audit owns it`,
      )
    }
    console.log('')
    appendStepSummary([
      '### pnpm audit: unaccepted advisories not caused by this PR',
      '',
      'No audit input changed in this PR; `audit-nightly.yml` owns these:',
      '',
      ...gated.map((a) => `- [${a.severity}] ${a.module_name} ${a.github_advisory_id}`),
    ])
  } else if (gated.length > 0) {
    failed = true
    console.log(`FAIL: ${gated.length} advisory(ies) at or above "${auditLevel}" are not covered`)
    console.log('by a valid exception in scripts/devops/pnpm-audit-exceptions.json:')
    console.log('')
    console.log('Not sure this is about YOUR diff? Start here:')
    console.log(
      '  scripts/devops/pnpm-audit-runbook.md — Step 0 (is the SAME check red on main right now?',
    )
    console.log('  a newly-published CVE gates every branch, not just yours).')
    for (const adv of gated) {
      console.log('')
      console.log(`   [${adv.severity}] ${adv.module_name} — ${adv.title}`)
      console.log(`   GHSA: ${adv.github_advisory_id}  (${adv.url ?? 'no url'})`)
      console.log(`   vulnerable: ${adv.vulnerable_versions}  patched: ${adv.patched_versions}`)
    }
    console.log('')
    console.log('Fix options:')
    console.log('  1. Bump the package (direct dep) or add/tighten a pnpm.overrides entry')
    console.log('     (root package.json) to a patched version — respecting')
    console.log('     .claude/rules/common/version-pins.md; never cross a hard pin silently.')
    console.log('  2. If it genuinely cannot reach production (build-tool-only or test-only')
    console.log('     dependency chain), add a reasoned group to')
    console.log('     scripts/devops/pnpm-audit-exceptions.json — reason must state the')
    console.log('     reachability tier and how you verified it (e.g. `pnpm why <pkg> -r`).')
    console.log('')
    console.log(
      'Rule: a vulnerability that reaches production is fixed or explained — never silent.',
    )
  }

  if (!failed) {
    console.log(
      gated.length > 0
        ? 'OK (pull request): no unaccepted advisory caused by this PR; see the warnings above.'
        : 'OK: no unaccepted advisory at or above the gate threshold.',
    )
  }

  process.exit(failed ? 1 : 0)
}

main()
