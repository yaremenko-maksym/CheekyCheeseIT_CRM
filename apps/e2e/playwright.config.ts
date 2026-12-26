import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
  testDir: './tests',
  fullyParallel: true,
  forbidOnly: !!process.env['CI'],
  retries: process.env['CI'] ? 1 : 0,
  workers: process.env['CI'] ? 1 : '50%',
  // Under CI we want a *streaming* progress reporter so GHA logs show which
  // test is currently running — `html` alone is silent and makes a hung shard
  // look indistinguishable from a slow one. Locally we keep the HTML report
  // because developers like the GUI.
  reporter: process.env['CI']
    ? [
        // `list` streams "[N/M] [project] › file:line › title" per test to
        // stdout, so a hung test is immediately identifiable in the GHA log.
        ['list'],
        // Native GHA annotations: failures appear inline in the PR UI with
        // file:line links via ::error:: workflow commands.
        ['github'],
        // Preserve the HTML report so `upload-artifact` in ci.yml still has
        // something to attach when the suite fails.
        ['html', { open: 'never', outputFolder: 'playwright-report' }],
      ]
    : 'html',
  timeout: 30_000,
  expect: { timeout: 8_000 },
  // a missing screenshot image fails in CI and is never written there by the comparison itself
  updateSnapshots: process.env['CI'] ? 'none' : 'missing',
  use: {
    // Allow overriding via env so a developer can point the suite at a
    // throw-away dev server (e.g. when port 3000 is occupied by a User
    // Testing tunnel build that ships stale code). Falls back to the
    // standard local dev port.
    baseURL: process.env['PLAYWRIGHT_BASE_URL'] ?? 'http://localhost:3000',
    trace: 'on-first-retry',
    actionTimeout: 10_000,
    // Block Service Worker registration in all E2E contexts.
    // This PR (feat/api-media-caching) added a Workbox NetworkFirst rule for
    // GET /api/* in the SW. When E2E runs against the production build
    // (`vite preview`) the SW intercepts /api/* before page.route() mocks
    // can handle them → requests hang → test timeouts (10-12 s per test).
    // E2E specs do NOT test SW behaviour — they test application logic via
    // mocked API responses. A dedicated SW-integration project can be added
    // in a future task with serviceWorkers: 'allow'.
    serviceWorkers: 'block' as const,
  },
  projects: [
    {
      name: 'chromium',
      // Exclude cache + landing specs from the default project — cache needs
      // a production build (see below); landing needs the standalone
      // apps/landing dev server (:3002) + a vacancies-seeded scratch DB, which
      // ci.yml's default shard does not provision (task-landing-redesign.md
      // AC6 — run locally / dedicated shard only, same "opt-in project"
      // pattern as `cache` below).
      // role-flows-phone taps, and Desktop Chrome has no touch: `webkit-iphone` runs it.
      testIgnore: ['**/cache/**', '**/landing/**', '**/role-flows-phone.spec.ts'],
      use: { ...devices['Desktop Chrome'] },
    },
    {
      // ── SW / Cache integration project ────────────────────────────────────
      // Requires a production build (vite build + vite preview) because the
      // Service Worker is disabled in dev mode (devOptions: { enabled: false }
      // in vite.config.ts VitePWA). The webServer config below starts the
      // preview server automatically.
      //
      // Isolation: serviceWorkers: 'allow' is scoped to this project only.
      // The default 'chromium' project above keeps serviceWorkers: 'block' so
      // existing mock-based specs are not affected.
      //
      // CI: the `cache` leg of ci.yml's `e2e` matrix runs this project
      // (`playwright test --project=cache`) against the same production
      // build + API + `vite preview` the other shards use.
      // NOTE: requires externally-started servers (see the webServer note
      // below).
      name: 'cache',
      testMatch: '**/cache/**/*.spec.ts',
      use: {
        ...devices['Desktop Chrome'],
        // Enable SW registration — this is what we are testing.
        serviceWorkers: 'allow' as const,
        // Same override as the top-level `use.baseURL`, so a scratch-port run
        // (PLAYWRIGHT_BASE_URL=http://localhost:30xx) works for this project too.
        baseURL: process.env['PLAYWRIGHT_BASE_URL'] ?? 'http://localhost:3000',
        // Longer timeout for SW activation (activation requires ~1–3 network
        // round-trips for SW script fetch + install + activate lifecycle).
        actionTimeout: 20_000,
      },
      // NOTE: `webServer` is a TOP-LEVEL Playwright option — it cannot be
      // nested inside a project (that is a type error and is silently ignored
      // at runtime). The cache project needs BOTH a real backend (:3001) and a
      // production web preview (:3000, since the SW is disabled in `vite dev`).
      // Those are started externally by the runner — see the deferred ci.yml
      // `cache` shard in docs/superpowers/plans/2026-06-06-cache-e2e-plan.md.
      // A top-level webServer is intentionally NOT added: it would also
      // force-start servers for the mock `chromium` shards (which run in ci.yml
      // without a build) and break them.
    },
    {
      // ── Landing responsive project (task-landing-redesign.md AC6) ────────
      // Opt-in, same pattern as `cache` above — NOT run by the default
      // `chromium` project or ci.yml's default shard. Needs an externally
      // started apps/landing dev server (`vite --port 3002`, or override via
      // LANDING_BASE_URL) proxying to an API instance with vacancies seeded
      // (a scratch DB — see task-landing-redesign.md verification notes).
      // Run locally: `pnpm --filter @crm/e2e exec playwright test --project=landing`.
      name: 'landing',
      testMatch: '**/landing/**/*.spec.ts',
      use: {
        ...devices['Desktop Chrome'],
        baseURL: process.env['LANDING_BASE_URL'] ?? 'http://localhost:3002',
      },
    },
    {
      // ── Mobile Safari project (redesign v2, task 0.14) ───────────────────
      // Opt-in by file: `testMatch` lists only the specs written for it, so a
      // shard run (`playwright test $SHARD_FILES`) never drags every legacy
      // spec into WebKit. Redesign screen specs add their file here.
      // Run locally: `pnpm --filter @crm/e2e exec playwright test --project=webkit-iphone`
      // (once: `pnpm --filter @crm/e2e exec playwright install webkit`).
      name: 'webkit-iphone',
      testMatch: [
        '**/infra-network-log.spec.ts',
        '**/shell-v2.spec.ts',
        '**/legacy-in-shell.spec.ts',
        '**/interviews-v2.spec.ts',
        '**/interviews-v2-phone.spec.ts',
        '**/role-flows-phone.spec.ts',
      ],
      use: { ...devices['iPhone 15'] },
    },
  ],
})
