import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import tsconfigPaths from 'vite-tsconfig-paths'
import { lingui } from '@lingui/vite-plugin'
import path from 'path'
import { existsSync, readFileSync, statSync } from 'fs'
import { findMonorepoRoot } from './vite.shared-root'

// Detect git worktree (vs. the primary checkout). `.git` is a FILE (not a
// dir) when inside a worktree; its content is:
//   "gitdir: <mainRepo>/.git/worktrees/<name>"
// We only use this to confirm we're really in a worktree (so the sibling
// primary checkout — needed for `existsSync` sanity below — actually
// exists); the alias itself resolves to THIS worktree's own source (see
// note below), not the primary checkout's.
function isGitWorktree(root: string): boolean {
  const gitEntry = path.join(root, '.git')
  if (!existsSync(gitEntry)) return false
  if (statSync(gitEntry).isDirectory()) return false // primary checkout, no indirection

  const firstLine = readFileSync(gitEntry, 'utf8').split('\n')[0] ?? ''
  const match = firstLine.match(/^gitdir:\s*(.+)$/)
  if (!match) return false
  // gitdirPath = <mainRepo>/.git/worktrees/<name> — 3× dirname → <mainRepo>.
  const mainRepo = path.dirname(path.dirname(path.dirname(match[1].trim())))
  return existsSync(path.join(mainRepo, 'node_modules'))
}

// `worktreeRoot` used to be `path.resolve(__dirname, '../..')` — a FIXED
// two-level walk-up that only holds while this config is loaded from its
// normal on-disk location, `<root>/apps/web/vitest.config.ts`. That
// assumption breaks the moment anything copies `apps/web` into a
// subdirectory of itself and reloads the config from there — StrykerJS does
// exactly this for mutation testing, into `apps/web/.stryker-tmp/sandbox-
// <id>/`, two levels deeper than normal. `__dirname` there gains the two
// extra segments and `../..` lands on `apps/web` itself instead of the real
// root, silently pointing the `@crm/shared` alias at a nonexistent
// `apps/web/packages/shared/src/index.ts`.
//
// This specific package currently gets away with it (Vite's alias resolver
// falls back to a real node_modules lookup when the aliased absolute path
// does not exist, unlike the plain Node ESM `import()` `apps/api`'s tests
// go through — verified live: a Stryker dry run against this diff's changed
// files, which DO import runtime values from `@crm/shared`, e.g.
// `cascade-preview.ts`, passed clean under the old, wrong computation). That
// is a resolver-fallback ACCIDENT, not a guarantee, and `apps/api`'s
// `vitest.config.mts` carried the identical bug invisibly until a spec
// added 2026-08-25 (`env-git-commit-boot.spec.ts`, a real Node dynamic
// `import()`) finally tripped it — see
// `scripts/devops/mutation-gate-runbook.md` "Known limits" for the full
// mechanism. Walking up for the shared `findMonorepoRoot` marker (see
// `vite.shared-root.ts` — anchored on `pnpm-workspace.yaml`, not `.git`;
// `.git` is excluded from the Docker build context this config never runs
// in, but the anchor logic used to live only here and duplicated nowhere
// `vite.config.ts` needed the same computation) is nesting-depth-agnostic:
// the same root is found from `apps/web/vitest.config.ts`, from a git
// worktree checkout, and from three levels deeper inside a Stryker sandbox
// alike, because `pnpm-workspace.yaml` only ever exists at the true
// checkout root.
const worktreeRoot = findMonorepoRoot(__dirname)
if (!worktreeRoot) {
  // Fail loud: a wrong root here does not error immediately, it silently
  // mis-resolves `@crm/shared` to a path that looks plausible until
  // something imports it — precisely how the bug this replaces went
  // unnoticed in `apps/api`'s sibling config for weeks.
  throw new Error(
    `apps/web/vitest.config.ts: could not find a "pnpm-workspace.yaml" entry walking up ` +
      `from ${__dirname}. Refusing to guess a repo root — '@crm/shared' would resolve to a ` +
      `made-up path from here.`,
  )
}
const worktree = isGitWorktree(worktreeRoot)

/**
 * Only the date/TZ-sensitive finance specs run under the extra TZ projects:
 * the `default` project still runs the whole suite once under the host TZ,
 * then these run again pinned to Europe/Kyiv and America/Los_Angeles. CI runs
 * in UTC, where a host-timezone bug is invisible - that is how the finance
 * date defects shipped (backlog #338). Specs that never touch dates/timezones
 * gain nothing from re-running 3x, so they are deliberately not listed. Add a
 * finance spec here when it asserts on dates, months or Intl formatting.
 * `env.TZ` is set on the forked worker, so it covers `Date` and `Intl` for the
 * whole file. Mirrors `packages/shared/vitest.config.mts`.
 */
const FINANCE_TZ_SPECS = [
  'app/__tests__/salary-form-defaults.test.ts',
  'app/components/finance/__tests__/ConfirmPayoutDialog.test.tsx',
  'app/routes/_authenticated/finance/__tests__/DropFinancePage.test.tsx',
  'app/routes/_authenticated/finance/__tests__/ValidateQueue.test.tsx',
  'app/routes/_authenticated/finance/__tests__/constants.i18n.test.ts',
  'app/routes/_authenticated/finance/__tests__/finance-api-salary-parts.test.ts',
  'app/routes/_authenticated/finance/__tests__/sort.test.ts',
  'app/routes/_authenticated/finance/components/__tests__/TransactionRow.from-to.test.tsx',
  'app/routes/_authenticated/finance/components/__tests__/TransactionsTable.test.tsx',
  'app/routes/_authenticated/finance/components/dialogs/__tests__/AdminEditTransactionDialog.tx-date.test.tsx',
  'app/routes/_authenticated/finance/components/dialogs/__tests__/CompanySharePayoutModal.test.tsx',
  'app/routes/_authenticated/finance/components/dialogs/__tests__/CreateTransactionDialog.funding-source.test.tsx',
  'app/routes/_authenticated/finance/components/dialogs/__tests__/CreateTransactionDialog.manager.test.tsx',
  'app/routes/_authenticated/finance/components/dialogs/__tests__/CreateTransactionDialog.salary-month-payload.test.tsx',
  'app/routes/_authenticated/finance/components/dialogs/__tests__/CreateTransactionDialog.usdt-income.test.tsx',
  'app/routes/_authenticated/finance/components/dialogs/__tests__/ExistingSalaryParts.test.tsx',
  'app/routes/_authenticated/finance/components/dialogs/__tests__/PaySalaryDialog.test.tsx',
  'app/routes/_authenticated/finance/components/dialogs/__tests__/PayoutDetailDialog.test.tsx',
  'app/routes/_authenticated/finance/components/dialogs/__tests__/SettleSeniorPayoutDialog.test.tsx',
  'app/routes/_authenticated/finance/components/dialogs/__tests__/TxDateField.motion.test.tsx',
  'app/routes/_authenticated/finance/components/dialogs/__tests__/TxDateField.test.tsx',
  'app/routes/_authenticated/finance/components/dialogs/__tests__/changed-salary-month.test.ts',
  'app/routes/_authenticated/finance/components/dialogs/__tests__/changed-tx-date.test.ts',
  'app/routes/_authenticated/finance/components/dialogs/__tests__/transaction-detail-settled.test.tsx',
  'app/routes/_authenticated/finance/hooks/__tests__/usePayoutPaymentForm.date.test.tsx',
  'app/routes/_authenticated/finance/utils/period.test.ts',
  'app/routes/_authenticated/finance/utils/tx-date.test.ts',
]

export default defineConfig({
  plugins: [
    // Lingui macro BEFORE the React Compiler: compiler-first rewrites <Trans> children, so the
    // macro hashes a different message id and the catalog lookup falls back to the source text.
    react({
      babel: {
        plugins: ['@lingui/babel-plugin-lingui-macro', ['babel-plugin-react-compiler', {}]],
      },
    }),
    lingui(),
    tsconfigPaths(),
  ],
  // '@crm/shared' is aliased straight to TypeScript SOURCE unconditionally —
  // in the main repo as well as in a worktree (previously this lived inside
  // the `worktree &&` block below and only applied there, which left the
  // main-repo checkout resolving the bare specifier through pnpm's
  // node_modules symlink to `dist/` — untracked, gitignored, and NOT
  // rebuilt by `git checkout`). `turbo.json`/`package.json`
  // (task-infra-shared-build-freshness, 2026-08-25) close that gap for
  // turbo-routed runs (`pnpm test`, `pnpm test --filter=@crm/web`); this
  // closes it for the OTHER, documented per-package form
  // (`pnpm --filter @crm/web test`, also what `.husky/pre-push` runs),
  // which bypasses turbo's task graph entirely and was still exposed — see
  // BACKLOG-followups.md #111 for the reproduction (a stale compiled
  // `@crm/shared` made a real fix look like it changed nothing, or a fresh
  // regression look pre-existing). Resolving THIS worktree's own
  // packages/shared (not the primary checkout's — a task branch editing
  // shared schemas must see its OWN changes) removes the dependency on a
  // build step for tests altogether: nothing is left that can go stale.
  resolve: {
    // One React copy for every importer, whatever pnpm's hoist layout holds.
    dedupe: ['react', 'react-dom'],
    alias: {
      '@crm/shared': path.resolve(worktreeRoot, 'packages/shared/src/index.ts'),
      // task-i18n-stage2 (Task 6) — a SEPARATE alias, not a subpath of
      // '@crm/shared' above: that alias resolves to a FILE
      // (`src/index.ts`), and Vite's alias prefix-match would append the
      // remainder onto the file path (`.../src/index.ts/i18n/locales/...`,
      // invalid) — this is the "alias breaks subpaths" problem Task 5 (PR
      // #694) hit. This alias points straight at the locales DIRECTORY, so
      // `app/lib/i18n.ts`'s dynamic `${locale}/messages.po` import resolves
      // correctly. Built from `worktreeRoot` (not `__dirname` — see the
      // comment on that constant above) so it survives being loaded from a
      // relocated copy of this config: StrykerJS instruments `@crm/web` by
      // copying the WHOLE package two levels deeper, into
      // `apps/web/.stryker-tmp/sandbox-<id>/` — a plain `path.resolve(
      // __dirname, '../../packages/shared/...')` from THAT location lands
      // on `apps/web/packages/shared/...`, which does not exist, and
      // silently rejects the dynamic import (verified: this is exactly what
      // broke `app/context/auth.spec.tsx`'s locale-activation test under
      // `mutation-gate.mjs --changed` before this alias was added).
      '@crm/shared-i18n-locales': path.resolve(worktreeRoot, 'packages/shared/src/i18n/locales'),
      // The real bundle is a nested Vite build (`vite-bookmarklet.ts`, tested on its own); unit
      // tests of the install dialog only need a stand-in URL.
      'virtual:bookmarklet': path.resolve(__dirname, 'app/test/bookmarklet-stub.ts'),
    },
  },
  test: {
    globals: true,
    environment: 'happy-dom',
    // happy-dom navigates a freshly-connected `<iframe src=…>` for real
    // (HTMLIFrameElement.#loadPage → BrowserFrame.goto). For the `blob:` URLs
    // our PDF-preview components feed an iframe, that navigation rejects
    // asynchronously with `DOMException [NotSupportedError]` ("URL scheme
    // \"blob\" is not supported") inside a microtask OUTSIDE the owning test's
    // stack. Under the parallel pre-push run (@crm/shared + @crm/api + @crm/web
    // competing for CPU in worktree fork pools) the timing shifts so vitest 4
    // attributes that stray unhandled rejection to whichever web test happens
    // to own the event-loop window — a load-dependent flake that surfaced on
    // ContractPdfPreview / pdf-preview specs.
    //
    // `disableIframePageLoading` is happy-dom's official switch for test
    // environments: it short-circuits #loadPage synchronously, so no `blob:`
    // fetch is ever issued and no async rejection can escape. Iframes still
    // mount with their real `src`, so assertions on iframe presence/src stay
    // valid. Test-environment only — real browsers render `blob:` iframes
    // fine, so production behaviour is unaffected.
    environmentOptions: {
      happyDOM: {
        settings: {
          disableIframePageLoading: true,
        },
      },
    },
    setupFiles: ['./app/test/setup.ts'],
    // `include` is set per project (below); `default` keeps the whole-suite glob.
    // In a worktree the happy-dom environment startup is slower and React
    // component tests compete for CPU with API tests running in parallel.
    // Raise testTimeout and limit forks so heavy tests don't hit the wall.
    testTimeout: worktree ? 30000 : 15000,
    ...(worktree && {
      pool: 'forks',
      poolOptions: { forks: { maxForks: 2 } },
    }),
    projects: [
      {
        extends: true,
        test: { name: 'default', include: ['app/**/*.{spec,test}.{ts,tsx}'] },
      },
      ...['Europe/Kyiv', 'America/Los_Angeles'].map((tz) => ({
        extends: true as const,
        test: { name: `tz:${tz}`, include: FINANCE_TZ_SPECS, env: { TZ: tz } },
      })),
    ],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      include: ['app/**/*.{ts,tsx}'],
      exclude: [
        'app/routeTree.gen.ts',
        'app/client.tsx',
        'app/**/*.spec.*',
        'app/**/*.test.*',
        'app/test/**',
      ],
    },
  },
})
