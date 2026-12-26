import { configDefaults, defineConfig } from 'vitest/config'
import path from 'path'
import { existsSync, readdirSync, readFileSync, statSync } from 'fs'
import { config as loadDotenv } from 'dotenv'

import {
  INTEGRATION_SPEC_EXCLUDE_GLOB,
  integrationSpecsDroppedByFilter,
  isIntegrationRun as detectIntegrationRun,
} from './src/test/integration-run-mode'

// Detect whether we are running inside a git worktree and, if so, locate
// the main repo root so that vitest can resolve packages installed there.
//
// Strategy: walk up from __dirname looking for a ".git" entry.
//   - In the main repo:  .git is a directory  → we ARE the main repo root.
//   - In a git worktree: .git is a file whose first line is
//       "gitdir: <absolute-path-to-main-.git/worktrees/…>"
//     Parse that path to derive the main repo root (3 levels up from the
//     worktrees/<name> directory that gitdir points to).
//
// This approach is fully portable: no hard-coded machine paths, works on
// any developer machine and in CI.

function findGitRoot(startDir: string): string | null {
  let dir = startDir
  for (let i = 0; i < 10; i++) {
    const gitEntry = path.join(dir, '.git')
    if (existsSync(gitEntry)) return dir
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return null
}

// `worktreeRoot` (the repo/worktree checkout root, used below both as the
// `@crm/shared` alias base and as the search start for the main-repo-behind-
// a-worktree lookup) used to be `path.resolve(__dirname, '../..')` — a FIXED
// two-level walk-up that only holds while this config file is loaded from
// its normal on-disk location, `<root>/apps/api/vitest.config.mts`. StrykerJS
// copies the whole `apps/api` tree two levels deeper, into
// `apps/api/.stryker-tmp/sandbox-<id>/`, and re-loads this same config from
// there — so `__dirname` gains two extra path segments the fixed walk-up
// never accounted for, and `../..` landed on `apps/api` itself instead of the
// real root. The alias then pointed `@crm/shared` at a
// `apps/api/packages/shared/src/index.ts` that does not exist, which is what
// produced `Cannot find package '@crm/shared'` deep inside Node's own
// resolver once Vite gave up on the bogus alias target (reproduced locally:
// `node scripts/devops/mutation-gate.mjs --changed` with
// `MUTATION_ONLY_FILES` scoped to any `@crm/api` file; see
// `scripts/devops/mutation-gate-runbook.md` "Known limits" for the full
// mechanism, including why `apps/web/vitest.config.ts` carried the identical
// bug without ever crashing). `findGitRoot` above already existed to do this
// walk-up properly — it just was not, until now, the function actually
// computing `worktreeRoot`.
// Walking up for an actual `.git` entry is nesting-depth-agnostic: it finds
// the same root from `apps/api/vitest.config.mts`, from a git worktree
// checkout, and from three levels deeper inside a Stryker sandbox alike,
// because a `.git` file/directory only ever exists at the true checkout
// root, never inside a sandbox copy of one of its subdirectories.
const worktreeRoot = findGitRoot(__dirname)
if (!worktreeRoot) {
  // Fail loud, not bogus-and-quiet: a wrong `worktreeRoot` here does not
  // error immediately, it silently mis-resolves `@crm/shared` (or, in a
  // worktree, the main-repo node_modules lookup) to a path that looks
  // plausible until something imports it — which is exactly how the bug
  // this replaces went unnoticed. Same discipline as `mutation-gate.mjs`'s
  // own `fail()`: "could not determine X" must never look like "X is fine".
  throw new Error(
    `apps/api/vitest.config.mts: could not find a ".git" entry walking up from ` +
      `${__dirname}. Refusing to guess a repo root — '@crm/shared' would resolve to a ` +
      `made-up path from here.`,
  )
}

function resolveMainRepoRoot(root: string): string | null {
  const gitEntry = path.join(root, '.git')
  if (!existsSync(gitEntry)) return null

  const stat = statSync(gitEntry)
  if (stat.isDirectory()) {
    // We are already in the main repo — no worktree indirection needed.
    return null
  }

  // .git is a file: "gitdir: /abs/path/to/main/.git/worktrees/<name>"
  const firstLine = readFileSync(gitEntry, 'utf8').split('\n')[0] ?? ''
  const match = firstLine.match(/^gitdir:\s*(.+)$/)
  if (!match) return null
  const gitdirPath = match[1].trim()
  // gitdirPath = <mainRepo>/.git/worktrees/<name>
  // Strip 3 trailing segments to reach <mainRepo>:
  //   dirname(<name>)      → <mainRepo>/.git/worktrees
  //   dirname(worktrees)   → <mainRepo>/.git
  //   dirname(.git)        → <mainRepo>
  const mainRepo = path.dirname(path.dirname(path.dirname(gitdirPath)))
  return existsSync(path.join(mainRepo, 'node_modules')) ? mainRepo : null
}

const mainRepoRoot = resolveMainRepoRoot(worktreeRoot)
const isWorktree = mainRepoRoot !== null
const mainApiNodeModules = mainRepoRoot ? `${mainRepoRoot}/apps/api/node_modules` : ''
const mainRootNodeModules = mainRepoRoot ? `${mainRepoRoot}/node_modules` : ''

// ── Integration-run detection & DB safety ─────────────────────────────────
//
// Load .env.test early (in the vitest config process) so that `test.env`
// below can merge its variables into the test-worker environment.
// `override: false` means shell-exported DATABASE_URL always wins — the
// guard in globalSetup will still catch crm_db regardless.
const envTestPath = path.resolve(__dirname, '.env.test')
const envTestVars: Record<string, string> = {}
if (existsSync(envTestPath)) {
  // task-backlog-hygiene-batch (item 7/56): `quiet: true` suppresses dotenv's
  // own "tip" banner — upstream marketing/telemetry text printed to stdout on
  // every load, which our agents read as part of tool output (prompt-injection
  // surface, not a real vulnerability by itself — see BACKLOG-followups.md #56).
  const result = loadDotenv({ path: envTestPath, processEnv: envTestVars, quiet: true })
  void result // dotenv returns { parsed, error }; we only need the side-effect into envTestVars
}
// Build the effective DATABASE_URL for workers: shell env > .env.test > nothing.
// For timing specs, only shell DATABASE_URL is used (do not default to .env.test crm_qa).
// NOTE: this is NOT "unit runs have no DATABASE_URL" — a developer's shell may
// well export DATABASE_URL (e.g. from the repo-root `.env`, used for `pnpm dev`)
// and Node child processes always inherit it regardless of what we compute here.
// That is fine: for non-integration runs `workerEnv` below is never injected
// (see `isIntegrationRun` gate) AND every integration spec file is excluded
// from test discovery entirely (see INTEGRATION_SPEC_EXCLUDE_GLOB below), so no
// unit spec ever reads DATABASE_URL / opens a Pool — an ambient crm_db URL is
// inert on a non-integration run.
const isTimingRun = process.env['TIMING_SPECS'] === '1'
const workerDatabaseUrl =
  process.env['DATABASE_URL'] ??
  (isTimingRun ? undefined : envTestVars['DATABASE_URL']) ??
  undefined
const workerEnv: Record<string, string> = {}
if (workerDatabaseUrl) {
  workerEnv['DATABASE_URL'] = workerDatabaseUrl
}

// ── Integration-run detection ──────────────────────────────────────────────
//
// The `*.integration.spec.ts` specs hit ONE shared Postgres. Some of them read
// GLOBAL / cross-row aggregate state — e.g. accountant-summary asserts on the
// DELTA of a company-wide `count(*) / sum(amount) / count(distinct party)` over
// the WHOLE `transactions` table (`getAccountantSummary` has no per-caller WHERE
// scoping). When vitest runs those files in PARALLEL worker forks against the
// single DB, another spec's income inserts (receipt-replace, drop.rbac,
// documents-unified, transactions.junior-findall — all insert SENIOR_INCOME /
// DROP_INCOME) land inside accountant-summary's baseline→assert window and
// corrupt its deltas. This is a cross-file data race, reproduced locally on a
// seeded scratch DB on the first full integration run.
//
// CI invokes the integration suite as `vitest run … integration.spec` (a path
// substring filter — see the `integration` job in .github/workflows/ci.yml). We
// detect that filter from argv and, ONLY for an integration run, disable file
// parallelism so the specs no longer share the DB concurrently. `fileParallelism:
// false` forces serial file execution (vitest then pins maxWorkers to 1). This
// fixes the whole CLASS of integration races (current and future specs that read
// global state), not a single assertion — and the asserts stay untouched.
//
// It does NOT affect the unit-test `quality` job: that runs `vitest run` with no
// filter and no DATABASE_URL, so `isIntegrationRun` is false and unit specs keep
// running fully parallel.
//
// DB isolation guard (see src/test/integration-db-guard.ts):
// For integration runs we inject a globalSetup that:
//   1. Loads .env.test (DATABASE_URL defaults to crm_qa) if not already set.
//   2. Fails fast with an explicit error if DATABASE_URL points to crm_db AND
//      CI is not set — preventing local residue in the working database.
//   3. Passes through silently when CI=true (throwaway container DB).
// This globalSetup guard is a second-line safety net for the FILTERED
// integration run itself (crm_db vs crm_qa mixup) — it is NOT what protects a
// non-integration run (see below), because it is only ever registered when
// `isIntegrationRun` is true.
//
// Non-integration-run structural skip (fixes a real incident — found on PR
// #369 / hardened here): a plain, unfiltered `pnpm --filter @crm/api test`
// (exactly what `.husky/pre-push` runs) used to have NO protection at all
// beyond each spec's own DB-reachability probe. If a developer's shell
// exports an ambient `DATABASE_URL` pointing at the live `crm_db` (normal
// dev setup — the repo-root `.env` sets this for `pnpm dev`), that ambient
// value is inherited by the vitest worker pool same as any other env var.
// Every `*.integration.spec.ts` probes DB reachability, not WHICH database it
// is pointed at, so a reachable `crm_db` looked exactly like a valid target
// and the spec would write real residue into it — silently, on every
// developer's ordinary `pnpm test` run. `fileParallelism` also stayed at its
// parallel default in that case, so multiple integration specs could race
// against crm_db concurrently on top of that.
//
// Fix: for ANY non-integration run, every integration spec file is excluded
// from `test.include`/`test.exclude` discovery below (INTEGRATION_SPEC_EXCLUDE_GLOB)
// — vitest never even parses those files, so it is structurally impossible for
// them to open a DB connection, no matter what DATABASE_URL is ambient. This
// closes the crm_db-write bug AND the parallel-race class in one move, without
// requiring every developer to remember to clear DATABASE_URL first. The
// filtered integration run (`vitest run … integration.spec`, used by CI and
// local reproduction) is untouched: the positional `integration.spec` argv
// filter still narrows execution to integration specs only, applied on top of
// this (unaffected, since `isIntegrationRun` is true there) `include`/`exclude`.
const isIntegrationRun = detectIntegrationRun(process.argv)

// Vitest evaluates this file once per project in one process: warn on the first evaluation only.
const WARNED = Symbol.for('crm-api.vitest-config.warned')
const processFlags = globalThis as { [WARNED]?: boolean }

if (!isIntegrationRun && !processFlags[WARNED]) {
  processFlags[WARNED] = true
  // Loud, single-line warning — this fires on EVERY non-integration run
  // (including the unit-only CI `quality` job and `.husky/pre-push`), by
  // design: it makes the structural skip visible instead of a silent no-op.
  console.warn(
    '[vitest.config] non-integration run — skipping all *.integration.spec.ts files ' +
      '(they hit a real Postgres and are excluded from test discovery on this run). ' +
      'Run `pnpm --filter @crm/api exec vitest run integration.spec` against crm_qa ' +
      'to execute them.',
  )
  // Backlog 317: a path filter without `integration.spec` drops the integration specs it matches
  // and still reports green. Name them, so "N passed" is not read as covering them.
  const dropped = integrationSpecsDroppedByFilter(
    process.argv,
    (readdirSync(path.join(__dirname, 'src'), { recursive: true }) as string[])
      .filter((file) => file.endsWith('.integration.spec.ts'))
      .map((file) => `src/${file.split(path.sep).join('/')}`),
  )
  if (dropped.length > 0) {
    console.warn(
      `[vitest.config] your filter matches ${dropped.length} integration spec(s) this run EXCLUDES: ` +
        `${dropped.join(', ')}. Add \`integration.spec\` to the filter to run them (against crm_qa).`,
    )
  }
}

// ── Timing specs (`*.timing.spec.ts`) ──────────────────────────────────────
// Specs whose assertion is a RATIO or fit of measured wall-clock times. They are excluded from the
// default run (unit, mutation gate, pre-push) because a ratio cancels machine speed but not machine
// CONTENTION, so under load they fail on code they do not test (backlog 278; growth.spec R-5 at
// load ~100). `TIMING_SPECS=1` flips the selection: ONLY these files run, in the dedicated
// `Timing specs` CI job where nothing else shares the runner. Thresholds were not widened.
const TIMING_SPEC_GLOB = '**/*.timing.spec.ts'
const timingExclude = isTimingRun ? [] : [TIMING_SPEC_GLOB]

// ── ATS suite (`*.ats.spec.ts`) ────────────────────────────────────────────
// The template × fixture render matrix of the verified-base-resume spec §7: dozens of real Typst
// renders and PDF extractions, plus committed golden text. Kept out of the default run (unit,
// mutation gate, pre-push) and run by `test:ats` (`vitest run --dir src/resumes/ats/__ats__`),
// which is detected from that directory in argv. An ATS run sees ONLY these files.
const ATS_SPEC_GLOB = '**/*.ats.spec.ts'
const isAtsRun = process.argv.some((arg) => arg.includes('__ats__'))
const atsExclude = isAtsRun ? [] : [ATS_SPEC_GLOB]

/**
 * Unit specs re-run under each zone below (month-boundary finance windows, the Kyiv
 * business-day floor of NULL-txDate rows, backlog 338, and the DST-safe `nextSlot`).
 */
const TZ_UNIT_SPECS = [
  'src/finance/summary.service.spec.ts',
  'src/finance/transaction-date.util.spec.ts',
  'src/finance/salary-payment.service.spec.ts',
  'src/finance/salary-payment.onchain-claim.spec.ts',
  'src/finance/salary-payment.accrual.spec.ts',
  'src/job-sourcing/scheduling/next-slot.spec.ts',
]
const TZ_UNIT_SPECS_ZONES = ['Europe/Kyiv', 'America/Los_Angeles']

const discovery = {
  // `TIMING_SPECS=1` selects ONLY the stopwatch specs (`*.timing.spec.ts`); a normal run never
  // sees them.
  include: isAtsRun
    ? [ATS_SPEC_GLOB] // relative to `--dir`, so no `src/` prefix
    : isTimingRun
      ? ['src/**/*.timing.spec.ts']
      : ['src/**/*.{spec,test}.ts'],
  // Non-integration runs: exclude every DB-backed integration spec file from
  // discovery entirely (see the "Non-integration-run structural skip" comment
  // above) — this is what makes the guard unconditional, independent of
  // DATABASE_URL. Integration runs keep vitest's plain default exclude; the
  // CLI's positional `integration.spec` filter narrows execution from there.
  exclude: isIntegrationRun
    ? [...configDefaults.exclude, ...timingExclude, ...atsExclude]
    : isTimingRun
      ? [...configDefaults.exclude, ...timingExclude, ...atsExclude]
      : [...configDefaults.exclude, INTEGRATION_SPEC_EXCLUDE_GLOB, ...timingExclude, ...atsExclude],
}

// Projects exist only on a plain unit run. Discovery then lives on the `default`
// project, because `extends: true` MERGES array options such as `include` (a tz
// project inheriting the root `include` would re-run every spec under its zone).
const withTzProjects = !isIntegrationRun && !isTimingRun && !isAtsRun

export default defineConfig({
  // '@crm/shared' is aliased straight to TypeScript SOURCE unconditionally —
  // in the main repo as well as in a worktree (previously this lived inside
  // the `isWorktree &&` block below and only applied there). Without it, a
  // plain, unfiltered checkout resolves the bare specifier through pnpm's
  // node_modules symlink to `packages/shared`'s `package.json` `exports`,
  // which points at `dist/` — untracked, gitignored, and NOT rebuilt by
  // `git checkout`. `turbo.json`/`package.json` (task-infra-shared-build-
  // freshness, 2026-08-25) close that gap for turbo-routed runs (`pnpm test`,
  // `pnpm test --filter=@crm/api`); this closes it for the OTHER, documented
  // per-package form (`pnpm --filter @crm/api test`, also what
  // `.husky/pre-push` runs), which bypasses turbo's task graph entirely and
  // was still exposed — see BACKLOG-followups.md #111 for the reproduction
  // (a stale compiled `@crm/shared` made a real fix look like it changed
  // nothing, or a fresh regression look pre-existing). Resolving to source
  // removes the dependency on a build step for tests altogether: there is
  // nothing left that can go stale, and no build to wait on either.
  resolve: {
    alias: {
      '@crm/shared': path.resolve(worktreeRoot, 'packages/shared/src/index.ts'),
    },
  },
  test: {
    globals: true,
    environment: 'node',
    // Spec discovery (include / exclude) — see `discovery` above `defineConfig`.
    ...(withTzProjects ? {} : discovery),
    // Generous per-test budget for CPU-bound tests (contract-pdf ~5s, compression ~60s
    // under load). Pre-push hook now runs packages sequentially so each test worker
    // gets the full CPU, but we keep a 90 s ceiling to catch genuine hangs.
    testTimeout: 90000,
    pool: 'forks',
    // Serialize the integration run so specs never share the single Postgres
    // concurrently (see `isIntegrationRun` above). `fileParallelism: false`
    // disables parallel file execution and pins maxWorkers to 1 — the durable
    // fix for the cross-file DB data race. Applies to BOTH main-repo (CI) and
    // worktree integration runs. For non-integration runs we leave file
    // parallelism at its default (true) so the unit suite stays fast.
    ...(isIntegrationRun && { fileParallelism: false }),
    // DB isolation guard — active for integration and timing runs.
    // globalSetup runs in the main vitest process (before workers), so it can
    // load .env.test and check DATABASE_URL before any Pool connection opens.
    ...((isIntegrationRun || isTimingRun) && {
      globalSetup: ['src/test/integration-db-guard.ts'],
    }),
    // Inject the effective DATABASE_URL into test workers so specs pick up
    // crm_qa without developers having to export it manually in their shell.
    // `workerEnv` is computed above: shell env wins over .env.test default.
    ...(isIntegrationRun &&
      Object.keys(workerEnv).length > 0 && {
        env: workerEnv,
      }),
    // Timing runs: only inject shell DATABASE_URL (override .env.test default so it skips when shell DATABASE_URL is unset).
    ...(isTimingRun && {
      env: {
        DATABASE_URL: process.env['DATABASE_URL'] ?? '',
      },
    }),
    ...(isWorktree && {
      // Extend vitest's server module resolution to include main repo's packages.
      server: {
        fs: {
          allow: [worktreeRoot, mainRepoRoot!, mainApiNodeModules, mainRootNodeModules],
        },
      },
      // In a worktree the node_modules resolution chain is longer and heavy
      // tests (JPEG compression, PDF generation) compete for CPU with the
      // shared main-repo process pool. Cap workers so resource-intensive tests
      // get enough CPU time instead of hitting timeouts. (vitest 4 removed
      // `poolOptions.forks.maxForks` — the cap is now the top-level
      // `maxWorkers`. An integration run further narrows this to 1 via
      // `fileParallelism: false` above.)
      maxWorkers: 2,
    }),
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      include: ['src/**/*.ts'],
      exclude: [
        'src/**/*.module.ts',
        'src/main.ts',
        'src/**/*.spec.ts',
        'src/**/*.test.ts',
        'src/**/__test-helpers__/**',
      ],
    },
    // backlog 338 (A) / SPEC-M-1: the month-boundary UNIT spec must pass under a
    // non-UTC process zone too (CI itself runs in UTC, which hides host-timezone
    // bugs). Only on a plain unit run: an integration run (`integration.spec` in
    // argv, backlog 317) and a timing run keep exactly the single project they
    // had, so discovery is unchanged. `extends: true` inherits every other root
    // option; `default` carries the discovery globs, the tz projects re-run just
    // the named spec.
    ...(withTzProjects && {
      projects: [
        { extends: true as const, test: { name: 'default', ...discovery } },
        ...TZ_UNIT_SPECS_ZONES.map((tz) => ({
          extends: true as const,
          test: { name: `tz:${tz}`, include: TZ_UNIT_SPECS, env: { TZ: tz } },
        })),
      ],
    }),
  },
})
