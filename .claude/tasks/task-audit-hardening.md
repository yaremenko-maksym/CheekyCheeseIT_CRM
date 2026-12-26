# Task: close the blind spots found by the 2026-12-22 process audit

Owner decision 2026-12-22 (chat): fix every finding, apply the recommendations, merge each PR when it
is green and reviewed. Not covered by that decision: `--admin`, `--no-verify`, repository visibility,
writes to production data, new money or RBAC rules. Those stay A3.

Each section below is one PR. A PR cites its section: `Task: .claude/tasks/task-audit-hardening.md §<id>`.
Out of scope for every section: files that another open PR changes (check `gh pr list` and each PR's
file list first; when an overlap cannot be avoided, report it).

`routing_decision: { track: "wave-fanout", reason: "independent sections with disjoint files; at most 4 agents at once" }`

## A. The nightly mutation sweep verifies code again

Goal: `.github/workflows/mutation-nightly.yml` reaches its sweep on all four packages.

- A1. `@crm/web`: the self-check `scripts/devops/mutation-gate-vacuum-proof.sh` fails with
  `arm 4 — every defence mutant survives it — expected 8, got 6`: 2 mutants timed out in the vacuum run.
  Find why they time out, then make the check tell "timed out" apart from "survived". A vacuum test that
  really kills a mutant must still turn the check red (keep a negative control for that).
- A2. `@crm/api`: the dry run is red because a wall-clock assertion in
  `apps/api/src/job-sourcing/xml/xml-limits.spec.ts` (block `R-2: per-byte-dominated shapes`) measured
  1007 ms against 1000 ms. Keep the property (bounded, not super-linear work) without a tight absolute
  wall-clock limit. Search the sibling xml specs for the same class and fix them the same way.
- A3. The step summaries of `@crm/shared` and `@crm/inference` exceed the 1024k GitHub limit. Write a
  bounded summary; the full report goes to an artifact.
- A4. The alert: one "nothing verified" night and one "survivors" night must read differently, and the
  message names the package and the first failing step.

Done when: a `workflow_dispatch` run on the branch passes the self-check for web and the dry run for api
(the artifact exists and names a non-zero mutant count per package). Existing survivors are not in scope.

## B. Open production errors of the web app

Goal: the root cause of telemetry issues #241 and #200 is found and fixed: `Cannot read properties of
undefined (reading 'component')` and `undefined is not an object (evaluating 'u[e]')`, both at the same
position of `vendor-tanstack` (`:1:79161`), on `/` and `/team`. The frame is the router's lazy component
loader reading an export of a dynamically imported route chunk. Hypothesis, unproven: the import resolved
to a module without that export after a deploy (stale chunk, or a preload-error handler that returns
instead of throwing). Prove or refute it with a red test before the fix.

- B1. Fix the root cause for every lazy route, not for the two routes in the reports.
  B1 accepted by Master on 2026-12-22 together with its consequence: the event is no longer cancelled, so the import rejects, and telemetry drops that chunk-load error for 10 s while the reload it started is in flight (otherwise every deploy would add telemetry noise).
- B2. `showPicker` failures (#140, #91, #67): find every caller, handle the documented rejections
  (`NotAllowedError`, `InvalidStateError`, `NotSupportedError`, missing method) in one shared helper.
  B2 closed on 2026-12-22 as already fixed by #1182: it removed the only `showPicker` caller (salary-month input) on 2026-10-27, no caller remains, so no helper was added.
- B3. #54 (wallet extension rejection): confirm from the code whether the app itself calls the wallet. If
  it does not, drop errors whose stack is only extension code from reporting, with a test that an
  application error is still reported.

Done when: a regression test is red on the old code and green on the new code for B1 and B2.

## C. A PR builds and boots the production image, and proves its DDL

Goal: two failure classes stop before merge instead of during deploy.

- C1. In PR CI, build the two images production deploys, `apps/api/Dockerfile` and `nginx/Dockerfile` (the
  CRM SPA and the landing), with no push and the layer cache, when the diff can affect them (apps,
  packages, lockfile, Dockerfiles, workflow). Precedent: `@crm/inference` missing from the API image failed
  16 deploys. (Corrected from `apps/web/Dockerfile`: see Assumptions.)
- C2. Start the built API image against a disposable Postgres with a `db:push` schema and non-secret dummy
  configuration. Wait with a deadline for the health endpoint, then request one public and one protected
  route (the protected one must answer 401).
- C3. Schema parity. Database 1: `db:push` from the PR base commit, then the roles file, then every file
  under `apps/api/drizzle/manual/` that `deploy.yml` applies, in deploy order (production re-applies them
  all on every deploy). A manual file the diff adds but `deploy.yml` does not apply is reported, and the
  wiring guard fails on it. Database 2: `db:push` from the PR head. `pg_dump --schema-only` of both,
  normalised. Every item database 2 holds must exist in database 1; a missing item fails the check and
  prints the statement. Manual files create objects Drizzle does not model (triggers, partial indexes):
  list those in one explicit allowlist with a reason each, or compare only what Drizzle models; decide
  from the real data and record it (decided: see Assumptions). The reverse direction: an item the base push
  declared, the head push no longer declares, and database 1 still holds after the manual DDL is a removal
  without a DROP. It fails only when it is a constraint (CHECK, UNIQUE, PRIMARY KEY, FOREIGN KEY) or a
  unique index on a table the head still declares, because production would keep rejecting rows the app
  now allows. A removed NOT NULL column with no default fails through the manual-only column rule. Every
  other removal (a nullable column, a column with a default, a plain index, a whole table, an enum label)
  only warns (decision by Master, fix round 2).
- C4. Negative controls: a schema column without a manual file fails C3; a package missing from the image
  fails C1 or C2.

Constraints: no new required check name; a skipped job must not read as a pass; pin actions by sha.

## D. Every API endpoint has a role or a written exception

Goal: `RolesGuard` allows a request when a handler has no `@Roles` metadata, and about 110 handlers have
none. A new handler without a decision must fail a test.

- D1. One spec enumerates the controllers of the real application module by reflection (precedent:
  `apps/api/src/config/throttle-decorators.spec.ts`). Each handler has `@Roles`, or `@Public`, or an entry
  in one typed exception map: `Controller.method` → the reason and the service check that enforces access.
- D2. The spec fails on an entry whose handler no longer exists or now has a decorator, and it asserts a
  non-zero handler count.
- D3. Read the service check behind every exception. A handler with no check at all is a security finding:
  do not change its access rule, list it in the report with the roles that reach it (A3).
- D4. A role matrix on the real application with a scratch database: for every handler with `@Roles`, a
  role outside the list gets 403. Generated from the metadata, not written by hand.

The guard's runtime behaviour does not change in this PR.

## E. E2E mocks are checked against the API contract

Goal: a mock that the real API could not return fails the test.

- E1. The mock helpers in `apps/e2e/tests/fixtures/` take the `@crm/shared` response schema and parse the
  body with it (precedent: `apps/e2e/fixtures/job-queue.ts`). Migrate the shared route files.
- E2. A ratchet counts the unvalidated JSON mocks that remain; the count can only go down.
- E3. A wrong mock found on the way is corrected to what the API returns. If the page then breaks, that is
  a product bug: report it.

## F. Signals after the merge

- F1. Remove the workflows that never run: `e2e.yml` (manual only, unused since 2026-06-21) and
  `e2e-watchdog.yml` (`if: false`), with every reference to them.
- F2. A daily canary calls each external provider the product depends on (USDT explorer, AI models, job
  sources) through the production client code with a read-only request, and validates the answer with the
  production schema. One provider down never hides another. Secrets only from GitHub Actions secrets that
  already exist; a missing one is reported as "not checked", never as a pass.
  F2 plan: (1) map each provider to its production client and env names; (2) one entry point under
  `apps/api/src/test/provider-canary/` that builds the smallest real unit per provider (no Nest, no
  database), runs each check alone under its own timeout, tries a transient failure once more, and
  prints only a fixed vocabulary;
  (3) `provider-canary.yml`, one step per provider with only its own secrets, a `!cancelled()` verdict
  step; (4) replace `verify-job-source-credentials.yml`; (5) unit tests for the
  three outcomes, isolation, zero-checked, redaction and the workflow wiring, each proven red by a
  mutation; (6) a runbook section.
- F3. Post-deploy smoke: public pages, the health endpoint, a protected route answering 401, and the served
  `index.html` whose every referenced asset loads. No production credentials.
- F4. Restore drill, monthly: restore the newest backup into a disposable Postgres, compare table count and
  non-empty core tables, destroy it. Dump content and row data never reach logs or artifacts.
- F5. Any scheduled workflow red for more than 2 days opens one issue in the telemetry repository, updated
  in place, naming the workflow and the first red run.
- F6. Follow-up: every job with its own `permissions:` block that runs `actions/checkout` lists
  `contents: read`, and `check-actions-pinned-sha.py` fails on the next job that does not.
- F7. Follow-up (CR-M-1 of PR #1765): `check-schema-ddl-parity.py` fails, not only warns, on a removed table
  whose FOREIGN KEY references a table the schema still declares.
- F8. Follow-up (job 158391600424 of #1766, 2026-12-23): the E2E job starts the API, web and landing servers
  in the background without letting pnpm read the runner's per-step event file, so a server no longer dies
  on a half-written copy of it.
- F9. Follow-up (round 4 reviews of #1806): the restore drill and its wiring guard harden. The guard matches
  the final step of `restore-drill.yml` whole by its name, the smoke job of `deploy.yml` allows no
  step-level `if:`, and the guard tests read their pin lists without `mapfile`. The drill script's
  interpreter needs one distinct verdict line, the env reader does not hold the lock, the backup credentials
  reach only the two `aws` calls (through their `budget` wrapper), and the exit path always cleans up and prints its one verdict line.

### F2 follow-up: the HTTP status behind a failed OpenRouter check

Goal: the canary log says why the OpenRouter check failed. Run 51703184130 on `main` printed only
`openrouter: provider_error`, which does not tell a 404 (the account's privacy settings hide the free
models), a 400, a 5xx and a network error apart. Code: `openRouterCheck` in
`apps/api/src/test/provider-canary/ai-checks.ts`, `canary-result.ts`, `run-checks.ts`, `main.ts`.

Acceptance criteria:

1. A failed OpenRouter check logs, after its unchanged result line, one line per failed step
   (`provider=openrouter step=<catalog | model id> status=<n>`): the step and the last HTTP status that
   call saw, `0` meaning no HTTP answer. A call that got no answer never shows the status of an earlier
   call. A check that succeeds prints nothing extra. All failed steps are shown, both attempts of a retried
   check included.
2. Nothing else reaches the line: no key, header, URL, response body or error text. A model id is printed
   only if it is letters, digits and `._:/-` (at most 80 characters, no `::`, no `://`), otherwise the
   fixed word `invalid`, which also keeps a workflow command out of the log.
3. No change to when the check passes or fails, nor to its result class, result line or result file.
   Superseded on 2026-12-26 by the section that asks every free vendor.
4. Unit specs next to the code: catalog 500, chat 404 on three models, chat 400, a network error (status 0),
   a successful check, a model id with a newline, `::` or `://`, the key, a 200 followed by a call with no
   answer, the retry merge and `main`; each assertion proven red by a named mutation.
5. `docs/runbooks/provider-canary.md` says how to read the line and what 404, 400, 0 and the other
   statuses usually mean (404 on every free model usually means the OpenRouter account's privacy settings
   do not allow free models). The header comment of `provider-canary.yml` matches the new output.

Assumptions:

- A1: the extra lines go to the log only, not into the result file, so the result-line vocabulary and its
  parser stay untouched.
- A1: a 200 on a step that still failed is printed (`status=200`): HTTP answered, and the class on the
  result line says why the reply was unusable.
- A1: a retried check repeats its lines (no attempt number); the runbook says so.

## G. Money writes: replay and concurrency

- G1. `POST /transactions/manager-payout` takes an idempotency key like its siblings (backlog 529): replay
  returns the first row, the same key with another body answers `FINANCE_CREATE_IDEMPOTENCY_CONFLICT`.
- G2. One table-driven integration spec covers every endpoint that creates a money row: the same request
  twice in sequence, and in parallel, gives one row. An endpoint missing from the table fails the spec.

### Concurrency design

To be written by Master before G starts.

## H. Finance invariants under generated input

Property tests (`fast-check`, dev dependency) on the split and payout calculation: the parts sum to the
whole to the cent, no part is negative, both payout paths give the same result for the same input, an edit
followed by its reversal restores the original state. A nightly read-only check of the same invariants on
production needs an owner decision on access and is not part of this PR.

The properties found three gaps; the owner decided all three on 2026-12-23 (see Assumptions, `(H)` lines):
rounding ties are accepted, a USDT income declaration refuses shares over 100, and an income edit that
leaves nothing to pay on a reopened paid share closes it again.

### Concurrency design

Applies to the new close step of the edit cascade (F3). It adds no lock and no new transaction: it runs
inside the cascade transaction that already reopens a paid share.

- **What is locked, in order.** `loadCascadeSnapshot(dbtx, id, { forUpdate: true })` runs
  `lockCascadeRows`: a plain id-discovery read of the derivative rows (no row locks), then
  `pending_obligations` of the source and every derivative `FOR UPDATE ORDER BY id`, then the company
  advisory lock (`lockCompanyAccount`), then `transactions` (source and derivatives) `FOR UPDATE ORDER BY
  id`. A payout settle (`settleByAdmin` → `settleObligationInTx`) takes no advisory lock (company-account
  removal S2: every settle is ADMIN_PERSONAL); it locks the obligation row with its conditional claim, then
  the transaction row with the in-place flip. Its two row locks come in the cascade's relative order
  (obligation before transaction) and it never waits on the advisory lock, so there is no order inversion
  and no deadlock cycle.
- **Re-read under the lock.** The whole snapshot is read after the locks, and `computeCascadeVersion` is
  compared with the version the preview showed; any difference answers `FINANCE_CASCADE_PREVIEW_STALE`
  (409) before a write. The plan (`closesObligation`) is computed from that locked snapshot. The close
  UPDATEs are scoped (`pending_obligations.status = 'PENDING'`, `transactions.status = 'PENDING_PAYMENT'`)
  and counted; zero rows answers `FINANCE_SHARE_LEFT_PENDING_DURING_SAVE` and rolls the transaction back.
- **Two edits at once.** Both lock the same obligation rows first; the second waits, then re-reads a
  snapshot whose version moved and gets 409 STALE. Nothing is closed twice.
- **An edit racing a payout settle.** Whichever takes the obligation row first wins. Settle first: the edit
  sees a changed snapshot and gets 409 STALE. Edit first: the settle's conditional claim (`status =
  'PENDING'`, after which it compares the claimed `amount` with the one it read before its transaction)
  finds the row PAID and answers `FINANCE_OBLIGATION_ALREADY_CLOSED` (400). Either way the share is paid once and `settled_amount` never moves. Proved by a real-lock
  integration test (both sides start while a rival holds the obligation lock; exactly one succeeds).
- **F2** adds no lock: the share check runs before any write, after the idempotency lookup, so a replay of a
  committed row is answered by the existing replay path.

### H2. Nightly read-only check of the invariants on production

Owner decision 2026-12-23: a nightly read-only check of the finance invariants on the production database
is allowed; its figures never appear in public logs.

1. `finance-invariants-nightly.yml` runs nightly and on `workflow_dispatch`, from `main` only, at a time
   clear of the restore drill, the backup and the other nightlies. It pins the host key to the restore
   drill's fingerprint and alerts through `resolve-alert-channel.sh` and `post-merge-alert.sh`.
2. All SQL is one versioned file, `scripts/devops/finance-invariants.sql`: one `BEGIN TRANSACTION READ
   ONLY` with `statement_timeout` and `lock_timeout`, under `ON_ERROR_STOP`, ending in `ROLLBACK`;
   SELECT only; the database name is confirmed in the same session and a wrong one is refused. The session
   runs as the built-in role `pg_read_all_data`, proves it, and proves the database holds finance rows
   (`HAS_ROWS=true`: `transactions` holds rows). An invariant over a table without rows judges nothing;
   an empty `payout_requests` table is a legitimate state, so it is not part of the proof. `row_security=off` makes a table under row-level security raise an error rather
   than return filtered rows. The statement timeout is 15 s; the remote timeout is shorter than the ssh
   timeout, and that is shorter than the job's.
3. Each invariant is a named query that returns a violation count, included only where the current code
   guarantees it for every row, or with a stated cut-off: the end of the deploy that made the guaranteeing
   code live on production. Each invariant is traced over every write path; a writer the code does not
   bound is excluded by a recorded fact (the journalled direct admin amount edit of a share). Money is
   compared as numeric with the code's tolerance. Candidates considered and dropped are listed with the
   reason in the PR.
4. The public log prints one verdict line: `ok`, `violations` or `not_run`. Which invariant failed, and
   its row count, go only to the private alert issue (one open issue, updated, closed on the next `ok`).
5. Missing output, fewer results than invariants, a malformed result line, an SSH failure, a timeout, a
   wrong database, a wrong session role, a table under row-level security and no finance rows are each
   `not_run`, and red.
6. Paired controls on a real Postgres in CI, on the schema CI builds: per invariant, a clean seed gives
   `ok` and one seeded violation gives `violations` naming only it; each exclusion predicate has a green
   seed that turns red when the predicate is neutralised; a write in the session is refused; the role holds
   no write privilege on the tables read and none of them has row-level security, and a table with it is
   `not_run`; neutralising each query is caught by its red control; every percent column the SQL judges
   and every branch of a sum or sign check has its own red seed counted once.
7. A guard test in the restore drill's style, wired into the guard-test job. The scheduled-workflow
   health check discovers the workflow by its `schedule:` key.
8. A runbook section next to the restore drill's: what each verdict means, who acts, and that a
   violation is never fixed by editing production data from the job.
9. This section.

## I. New kinds of UI tests

I1. `axe` on the CRM pages by role; new violations fail, existing ones go to a ratchet.

1. `@axe-core/playwright` is an exact-pinned dev dependency of `apps/e2e` only; no other dependency is added.
2. `apps/e2e/tests/a11y-pages.spec.ts` runs in the `chromium` project on a mocked API, with no database.
3. It checks every destination the shell offers each of the six roles. The list is shared with
   `shell-v2.spec.ts`, and a destination that the menu shows and the list lacks fails a test.
4. Every role and page at 1440; every page once at 375. One test per page, so a failure names it.
5. Rules: tags `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa`.
6. The route's own content is visible, nothing is still loading, motion is reduced, and axe reported
   passes; a page without its content fails.
7. `apps/e2e/a11y-baseline.json` holds page, width and rule -> node count (and role, where counts differ),
   with no HTML or page text. A new rule, a higher count, a lower count and a rule that is gone all fail;
   the message names the page, rule, help URL and first selectors.
8. `pnpm --filter @crm/e2e a11y:baseline` rewrites the baseline, is safe with parallel workers, and refuses
   to run in CI.
9. Negative controls: a button without a name injected into a real page is reported, and so is a count that
   went down.
10. Three runs in a row give the same counts.
11. The spec sits in the chromium leg with the least measured spec time and adds at most 3 minutes to it.

I2. Screenshot comparison for a small set of stable pages in the pinned CI browser, with the leftovers of
I1 and I3.

1. `apps/e2e/tests/visual-pages.spec.ts` uses Playwright's `toHaveScreenshot`, adds no dependency, and runs in
   the `chromium` project on a mocked API, with no database.
2. Six pages at 1440 and 375: login, the user list, the new-transaction dialog, a project page, the empty
   "waiting for you" page, and the shell (the sidebar at 1440, the "more" sheet at 375). The app is dark
   only; other roles and pages are out of scope.
3. Clock, time zone, locale, data, motion, font and caret are fixed. The page's own content is asserted, and
   nothing is loading, before a picture is taken.
4. The images are made by the CI browser on Linux. On another system the spec skips with a message. In CI a
   missing image fails and is never written into the repository folder; the leg uploads the failed pictures.
5. The tolerance is the smallest that three CI runs on one commit allow.
6. A negative control moves one button's label by 2px and the comparison fails, with no extra committed image.
7. The images hold mock names only.
8. `apps/e2e/COVERAGE.md` gives one command that puts the new images of a CI run into the repository.
9. The spec is in the `files` list of the chromium leg with the least spec time and adds at most 2 minutes.
10. A test fails for a page route that the axe spec neither walks nor lists in `NOT_WALKED` with a reason.
11. The shard guard fails, with a test each, for: a spec after `#` on a `files:` line, a `landing` leg spec
    outside `**/landing/**`, no `chromium` project, a `testIgnore` entry it cannot read.
12. `a11y:baseline` removes its temporary directory when it fails, and the `ShellRole` cast is gone.
13. The DROP tab-bar test of `shell-v2.spec.ts` that failed once in WebKit has a found cause and a fix, or a
    report to the owner of the product code, or a stated repeat count that did not reproduce it.

I3. The `webkit-iphone` project covers the main flows of each role, not three specs.

1. `apps/e2e/tests/role-flows-phone.spec.ts` runs in the `webkit-iphone` project on a mocked API, with the
   project's device settings and taps.
2. Every destination of each of the six roles opens, shows its content, has no sideways page scroll and
   throws no uncaught error.
3. Each role completes its main write from opening the page to the changed page, and the test asserts the
   method, path and fields of the request: ADMIN records an expense, MANAGER pays a salary, SENIOR pays the
   company its payout share, HR submits a vacancy for a senior, JUNIOR signs an invoice, DROP requests its
   payout.
4. A flow that a phone spec already covers in WebKit is not duplicated.
5. New mocks are parsed by the shared schemas; the mock-contract check passes with no new baseline entry.
6. The spec is in the `files` list of the `webkit-iphone` leg, the comments of that leg match what it runs,
   the shard-coverage check passes, and the leg grows by at most 4 minutes.

## J. Process rules

- J1. A red scheduled signal older than 2 days becomes a task with one owner.
- J2. A fix for an escaped bug names its class and says which check now catches the class.
- J3. Merge skew: `strict: false` allows a PR tested on an old base to break `main`, and a merge queue does
  not exist for a user-owned repository. Before the squash, compare the PR base with `main`; when both
  changed the same package since the last green run, update the branch and wait for the checks.
  One update per PR: `main` moves faster than the checks run, so repeating it would never end.
- J4. Backlog: verify every item without a closing mark against the code and close what is already done.
- J5. A red signal is true: the post-merge alert does not fire for a run that the next merge cancelled.
- J6. The `Verdict: APPROVE` line of a security review does not satisfy the Flow Gate `Review` step and does
  not lift a code-reviewer's `Verdict: BLOCK` (seen on PR #1820); its `Verdict: BLOCK` still counts.

### J7. Guard follow-ups

Follow-ups left by the merged audit PRs. Each item was first reproduced on `main`.

1. `test-check-runner-variable.sh` has the seven cases of issue #1842, each proven by removing the
   reader rule it pins.
2. `deploy-alert.yml` alerts on a `Deploy` run whose job hit its own `timeout-minutes` and names that
   job `(timed out)`; a run superseded on its concurrency group stays silent unless a job really
   failed; any other cancel alerts. The alert reacts only to this repository's own Deploy runs,
   started by one of the events `deploy.yml` has (a list the guard test compares with its `on:`).
   An unreadable job list or annotation, a non-object item, or a non-string name or message alerts.
   The decision is `scripts/devops/deploy-alert-decide.py` with red and green cases, and no step it
   touches discards stderr.
3. Flow Gate: stricter marker parsing. A body with a security-marker line, parsed or not (status-word prose excepted), is not
   the code review, and its `Verdict: APPROVE` does not count as one. The review bodies of the last
   15 or more merged PRs give the same result as before. A failing Review step quotes the line that
   made it drop an APPROVE. `code-reviewer.md` rule 3 states it in one sentence: "Start no line with
   `Security review` unless it states a status such as `not needed`, and put no verdict on that line".
4. The `security-reviewer` and `code-reviewer` prompts show the review posted as `COMMENT`.
5. `check-scheduled-workflows.py` outside GitHub Actions, without `ALERT_REPO`, or with `--dry-run`
   prints the verdicts and reads or writes no issue; the scheduled run is unchanged. Both have tests.
6. Every issue label of `check-scheduled-workflows.py` and every default label of
   `post-merge-alert.sh` is declared in `.github/labels.yml`, checked by the existing label test.
7. The restore-drill guard also covers workflow-level `defaults:` / `env:` (quoted or spaced keys
   too), steps writing `$GITHUB_ENV` / `$GITHUB_PATH`, quoted or spaced step keys, flow-style YAML
   (a flow value on its own line too), and the `set +e` that opens `finish()`; each has a red case.
   Both guards refuse a YAML complex key and `set +o errexit`. The post-deploy smoke guard refuses
   the word `secrets` in its job and at the top level, and `continue-on-error` / `shell` as a quoted,
   spaced or flow-style key; each has a red case.
8. A failed mutation sweep's text names what is unknown and never opens like a clean night.
9. The comments on the cancelled post-merge alert point to J5, not J1.
10. `version-pins.md` records the exact `fast-check` pin with its reason.
11. `docs/runbooks/human-only.md` has the `CI_RUNNER` / `CI_RUNNER_TRUSTED` entry.
12. The extraction rehearsal prints its own listening ports with their process and the state of its
    own compose projects' containers when it fails; no env, no logs.
13. The finance invariant check's `HAS_ROWS` proof requires rows in `transactions` only: an empty
    `payout_requests` table is a legitimate state. In the CI controls, `transactions` with rows and an
    empty `payout_requests` ends `ok`, and an empty `transactions` still ends `not_run`. The query
    prints `PAYOUT_ROWS=true|false`; a missing or malformed line is `not_run`, and `false` keeps `ok`
    with a note that payout_requests is empty and its invariants judged nothing.

### J8. Guard tests and output hygiene

Follow-ups of #1844 (issue #1850). Each item was first reproduced on `main`.

1. `flow-gate.test.mjs` fails when any of these parts of the security-marker rule breaks: the
   verdict-word veto, the reviewer suffix of the marker word, the dropped-APPROVE note on a stale
   Review step, and its choice of the newest dropped body in either list order. The marker rule
   itself is unchanged.
2. The `not_run` bullet of the finance check in `docs/runbooks/deployment.md` names its subject: "A
   `not_run` verdict is red".
3. Workflow-command data printed by `flow-gate.mjs` is escaped as the Actions toolkit escapes it
   (`%`, CR and LF in data; also `:` and `,` in properties), and a commit subject ends at CR, LF or
   CRLF. No PR text splits a line of the gate's log or summary. In review and PR bodies, line ends
   CR, LF and CRLF are treated alike (markers, quoted lines, fenced blocks, `Skip-` lines). The
   could-not-evaluate and could-not-plan lines are escaped the same way; the could-not-plan line
   goes to stderr, because the workflow sends stdout to the plan file.
4. The word `set` in the post-deploy smoke and restore-drill guards is an allow-list, whatever
   follows it, read on the job text with its comment lines kept. The smoke job holds no word `set`.
   The drill job holds it only in the line `set -euo pipefail`, alone on its line; any other `set` is
   refused, including more text after `pipefail` on that line. The rule keeps an accidental or
   careless edit from switching errexit off through the word `set`. It is not a defence against a
   writer who disguises the command on purpose; review of the workflow diff is for that. Other ways
   to change errexit (`shopt`, `bash +e`) are outside this rule. Red in both test scripts: `set +e`,
   `set +o errexit`, `set -u 2>&1 +e`, `set -e &>/dev/null +e`, `set>/dev/null +e`, a quoted
   `"set" +e`, `set -o errexit`, `set +x`, `set-output`, a whole-line comment holding the word, and a
   line starting with `#` inside a quoted string that runs `set +e`; in the drill also
   `set -euo pipefail 2>&1 +e` and `set -euo pipefail; set +e`. Green: the current workflows, a
   whole-line comment without the word, and `reset`, `offset`, `settings` and `setup`.
5. A changed-file name, current or previous, that holds a C0 control character, DEL, U+2028 or
   U+2029 is refused as malformed input (exit 2). The refusal quotes the name as JSON with every
   such character escaped, so no line of the log or the summary starts with text from the name.

Review set 1 on #1855 (head `8e6d29fb`), one result per finding:

- CR-H-1 / SR-M-1: criterion 5. CLI tests with a critical file name holding LF, CR, CRLF or U+2028,
  as `filename` and as `previous_filename`: exit 2, and no line of stdout, stderr or the summary
  starts with text from the name.
- CR-H-2 / SPEC-M-1 / SR-M-2: criterion 4; five new red forms in each script. The rule was
  replaced in review set 2 (CR-M-3).
- CR-M-1: criterion 3. A `%` in the commit subject is `%25` in the `::error` line; one
  malformed-input CLI case each for the could-not-evaluate and could-not-plan lines.
- CR-M-2: criterion 1. The newest-body test lists the newer review first (both orders since
  review set 2).
- SPEC-L-1: the `set` A1 line says the rule is not anchored; one case per script (an `echo` in the
  smoke job, a trailing comment in a drill step).
- SPEC-L-2: an A1 line on the patch split.

Review set 2 on #1855 (head `f2c5bb7c`), one result per finding:

- CR-M-3 / SO-1: criterion 4. One coarse rule replaces the flag-grammar rule in both scripts;
  four new red forms, the two `nounset` forms move from green to red, and `set -u` / `set +u` are
  green. Real bash in WSL ran 5,029,623 generated `set` lines after `set -e`: 2,211,851 switch
  errexit off, and the rule refuses all of them. The rule was replaced in fix round 3 (CR-M-4).
- SPEC-M-2 / SO-2: criterion 1. The newest-body case runs for both list orders.
- SO-3: criterion 3. The could-not-plan line goes to stderr; the test asserts stdout is empty.
- SO-4: the comment on the line-end rule names the three splits it covers.

Fix round 3 on #1855 (owner decision 2026-12-24, scope: the `set` rule only):

- CR-M-4: criterion 4. The allow-list replaces the coarse rule in both scripts; red cases that only
  told forms of the old rule apart are removed, `set -o errexit` and `set +x` move from green to
  red. With the old rule put back, the new red cases fail (5 in the smoke suite, 7 in the drill
  suite, measured at `da5e2f96`).
- Correction in the same round: the rules match the bare word `set` (`\bset\b`), so nothing after
  the word is read; red cases for `set>/dev/null +e` and a quoted `"set" +e`; the bare-`set` and tab
  cases are dropped, and `set-output` is no longer green. With the previous patterns put back, the
  two new cases fail in each suite (measured at `807c0e42`).

Fix round 4 on #1855 (review set 4 on `807c0e42`; same owner decision and scope):

- CR-M-5: criterion 4. `job-wiring.py` gains `--raw-forbid`, a `--forbid` on the same job with its
  comment lines kept; no other option sees different text. The two `set` rules use it. New cases
  per script: a line starting with `#` inside a quoted string that runs `set +e` (red), a
  whole-line comment holding the word (red), one without it (green). The real jobs have no extra
  raw hit. With the two rules back on `--forbid`, at `aa217b8f`: smoke 93 passed / 2 failed, drill
  274 / 2 (the two comment red cases).
- SPEC-L-1: the round 3 counts above name their commit. Re-measured at `aa217b8f`: the coarse rule
  put back gives smoke 88 / 7 and drill 268 / 8; the first allow-list patterns put back give smoke
  92 / 3 and drill 273 / 3.
- CR LOW notes: a red case for `set-output` and a green case for `settings setup` (pins the
  trailing `\b`) in each script; the `shopt` / `bash +e` note is answered by the boundary sentence
  in criterion 4.

## L. Who may rotate the senior of a team

Decision (owner, 2026-12-23): only ADMIN and MANAGER rotate the senior of a drop team. The role matrix
of `POST /api/teams/:id/rotate-senior` and of its UI action is aligned with it; an HR keeps every other
team action.

Acceptance criteria:

1. `TeamsController.rotateSenior` carries `@Roles('ADMIN', 'MANAGER')`, and
   `endpoint-roles.pin.json` pins `ADMIN,MANAGER`.
2. `TeamsService.rotateSenior` refuses every role except ADMIN and MANAGER on its own (the guard
   bypassed), before the senior is read and before any lock; MANAGER limits, the lock order and the
   repeated check on the locked rows are unchanged.
3. Over HTTP on a real database: an HR member of the team gets 403 and the roster and the team audit
   log stay unchanged; ADMIN and the team's MANAGER still rotate it.
4. Unit: an HR member of the team is refused by the service with no senior read and no lock.
5. Web: `canRotateSeniorOn` is true for ADMIN and MANAGER on a live drop team and false for an HR,
   member of the team or not; the header shows the button to ADMIN and MANAGER and not to an HR of the
   team, who keeps add member.
6. Every spec that used an HR as the rotating actor runs the same scenario as ADMIN or MANAGER; E2E
   checks the button for an HR member (absent) and a MANAGER (present).
7. `docs/business/modules/team.md` (action list, endpoint list) and `.claude/agents/project-state.md`
   §4.1 state the new matrix.

### Concurrency design

The change only removes a role branch from the existing check `assertMayRotate`; nothing is added to
the write path. The transaction, the lock order (the new senior's users row `FOR UPDATE`, then the team
row `FOR NO KEY UPDATE`) and the repeated `assertMayRotate` on the locked rows are unchanged. The race
specs that prove it, now with a MANAGER actor where an HR acted before:

- `teams.manager-rotate-senior.rbac.integration.spec.ts`: "MANAGER rotate vs an archive of that
  MANAGER: no deadlock, A commits and the rotate is 2xx", "a rotation naming another rotation’s actor
  as the new senior: 400 before any lock, the other completes", "a rotation naming the current senior
  vs a MANAGER add to that team: 400 before any lock, the add notifies", "two rotations of one team to
  two valid seniors serialise: both 201, one senior".
- `teams.drop.spec.ts` (the re-check on the locked rows): "his team handed to another manager while he
  waited → 403 after the locks", "a senior exclusively his before the locks but not after → 403, no
  writes".

Files:

- `apps/api/src/teams/teams.controller.ts`, `apps/api/src/teams/teams.service.ts`,
  `apps/api/src/test/__test-helpers__/endpoint-roles.pin.json`
- `apps/api/src/teams/teams.drop.spec.ts`,
  `apps/api/src/teams/teams.manager-rotate-senior.rbac.integration.spec.ts`,
  `apps/api/src/manager-share/manager-share-leak.rbac.integration.spec.ts`
- `apps/web/app/routes/_authenticated/team/team-detail/constants.ts`,
  `apps/web/app/routes/_authenticated/team/$teamId.tsx`, and the tests `constants.test.ts`,
  `TeamDetailHeader.test.tsx` in `team-detail/__tests__/`
- `apps/e2e/tests/drop-rotate-senior.spec.ts`
- `apps/api/src/teams/team-membership-read.util.ts` (comment only)
- `docs/business/modules/team.md`, `.claude/agents/project-state.md`,
  `docs/design/screens/teams/teams.md`, `docs/design/screens/teams/assets/src/teams.mjs`

Assumptions (§L only):

- No `/users` fetch served only the HR rotate case: the page loads the list through
  `needsUserList(canManage, canRotateSenior)`, which an HR still needs for add member and a MANAGER for
  the rotate picker. Nothing is removed there.
- The service refuses an HR at the same point where it refused an HR outside the team before: after
  the team-state checks (not found, not DROP, archived) and before the senior read, so the refusal
  reveals no more than it did.
- `manager-deny.roles-sweep.unit.spec.ts`, `TeamDetailHeader.tsx`, `RotateSeniorDialog.tsx`, the E2E
  mocks and the mock-contract baseline need no change: none of them names an HR as the rotating actor.
- The concurrency scenarios that used an HR actor (archive of the actor mid-rotate, a rotation naming
  another rotation's actor) now use a MANAGER who is a member of the team; the archive path treats both
  roles alike.
- `docs/design/screens/teams/teams.md` (redesign v2 screen spec) and its frame source
  `assets/src/teams.mjs` state the same matrix: the HR role row no longer lists rotate, the
  change-senior action and the header action name ADMIN and the team's MANAGER, `flow-rotate` has its
  own frame row for ADMIN / MANAGER, and the source draws the change-senior action for ADMIN only
  (`rotate` in its viewer matrix; `flow-rotate` with the ADMIN viewer). The drawn frames are not
  regenerated: the `flow-rotate` and `detail-hr-drop` rows say the drawn change-senior action is not
  for an HR. No test checks the frames against the source. MANAGER has no role row in that spec (it is
  listed under Open questions), so none is added.
- No visible string changed, so the Lingui catalogs are untouched.
- `canRotateSeniorOn` keeps `id` in its viewer type although it reads only `role`: without it the
  existing test literals fail `tsc` with excess-property errors (9), and the callers are not edited
  for a type-only cleanup.
- Adding a newly created senior to a drop team without an active senior (`JOIN_DROP_TEAM`) is a
  separate flow and is not changed here; it refuses when the team already has an active senior
  (`assertTeamHasNoActiveSenior`, 400 `TEAM_ALREADY_HAS_SENIOR`).

## M. Runner selection

### M1. Every job picks its runner through a repository variable

Changing the runner pool, and changing it back, is a change of repository variables, not a PR. With
the variables unset every job runs where it runs today.

1. Two repository variables, both unset: `CI_RUNNER` for jobs that use no secret except the read-only
   default token, `CI_RUNNER_TRUSTED` for jobs that use a repository secret or a write-scoped
   `GITHUB_TOKEN`.
2. Form: `runs-on: ${{ vars.CI_RUNNER || 'ubuntu-latest' }}` (or `vars.CI_RUNNER_TRUSTED`); a job that
   pins `ubuntu-24.04` keeps it as the default. No composite action, reusable workflow or setup job.
3. A job whose literal `runs-on:` an existing guard test pins on purpose stays literal, listed with its
   reason and its pin file in the guard's allow-list; `restore-drill.yml` and its guards are unchanged.
4. `scripts/devops/check-runner-variable.py` and its test fail on a `runs-on:` that is neither form nor
   allow-listed, on a secret-using or write-scoped job on `CI_RUNNER`, and on a stale allow-list entry;
   each rule has a red case, there is a green case, and the test proves the guard read a non-zero number
   of jobs. It runs in `quality_core` and its test in `guard_tests`.
5. No change to ports, Postgres, Docker names or browser installs.

Before either variable is set: runners of the trusted pool are single-use; a job whose cache or
artifact a trusted job consumes is trusted too, or the trusted job uses its own cache scope; the
trusted jobs that check out a pull request are reviewed one by one.

### M2. The merge automation holds the required-checks rule by itself; deploys use no GitHub Environment

Preparation for M1's runner change. Two behaviours on GitHub change today: the merge is pinned to the SHA
that was labelled (or approved), so a push after it is not merged; and a difference between
`.github/required-checks.json` and the branch protection list stops a merge until both are equal. Everything
else stays the same.

1. `.github/required-checks.json` lists the required check names, today exactly `Typecheck · Lint · Unit Tests`,
   `E2E Tests`, `Integration Tests (Postgres)`, `Mutation Gate`, `Flow Gate`. `auto-merge-on-label.yml` and
   `owner-verdict-merge.yml` read it from their checkout of `main`, never from the pull request, through one
   script, `scripts/devops/resolve-required-checks.sh`.
2. While the branch protection API answers, its required list must equal the file as sets; a difference stops
   the merge and names both lists. When the API answers that branch protection is not available on the plan
   (HTTP 403 with that exact message), the file alone is used and the log says so. Any other failure (a failed
   call, an unreadable answer, an empty list, a missing, empty or malformed file, a blank or duplicate name)
   stops the merge; so does a protection read that does not answer within `CALL_TIMEOUT_SECONDS` (60).
   `auto-merge-on-label.yml` has `timeout-minutes: 45`. Each rule has a red case with a fake `gh`.
3. Both workflows wait on the check runs of the exact head SHA they judge, with
   `scripts/devops/wait-required-checks.sh`: every listed check exists there, was produced by the GitHub
   Actions app (id 15368) in a workflow run started by `pull_request` or `pull_request_target` (the check
   suite ids of `actions/runs?head_sha=`), and its newest run is completed with `success`, `skipped` or
   `neutral`. A run without `started_at` counts as the newest. A failed read of either list is a failed poll,
   and a name with no run left is missing. Both reads are paginated, the check runs with `filter=latest`, and
   the check runs are read before the workflow runs. A failed read prints the first error line, never a data
   line of an earlier page. Both merge
   calls carry that SHA (`--match-head-commit`), so a push during the wait is not merged. No `--admin`. The
   PR-level waiter `check-required-checks-complete.sh`, which followed the PR's current head, is removed.
   The waiter's tests live in `scripts/devops/tests/test-wait-required-checks.sh`.
4. `scripts/devops/check-required-checks-file.py` and its test fail when a listed name matches no job `name:`
   of a workflow that runs on `pull_request` or `pull_request_target`, or more than one such job; when the
   pull-request trigger of such a workflow has `paths`, `paths-ignore`, `branches-ignore`, or `branches`
   without `main`; when either merge workflow does not run the shared scripts, does not pin its merge to the
   head SHA, or gives the job that runs the waiter (its own `permissions:`, else the workflow's) no `checks`
   or `actions` permission; when the squash step can run after a failed wait (its `if` uses `always()`,
   `failure()` or `cancelled()`, or the wait step has `continue-on-error` and the squash `if` does not
   require the wait step's outcome `success`); when either holds its own list; and when the owner-verdict
   sparse checkout leaves the file out. Each rule has a red case; the test runs on the real repository in
   `guard_tests`.
4a. A failed list read has its own comment in `owner-verdict-merge.yml` (`list-stopped`), never the `pending`
   text; the label workflow shows the wait report only when the wait failed. The file and branch protection
   must be equal sets; the order of changes is in `.claude/agents/contracts.md` §4.1. Docs that start CI
   again on a pull request name a way that produces `pull_request` runs (close and reopen, or a commit pushed
   by a person), not `gh workflow run`.
5. No job uses `environment:` (removed from `deploy.yml`, `deploy-signal-plus.yml`, `host-key-pin-canary.yml`,
   `salary-month-shift.yml`). `check-runner-variable.py` fails on a job `environment:` key, plain, quoted or
   spaced, with red cases.
6. Artifact retention: PR mutation reports 2 days, nightly mutation reports 7, Playwright reports 3. Every job
   that builds an image with `docker/build-push-action` sets `DOCKER_BUILD_RECORD_UPLOAD: false`, as `ci.yml`
   already does.

Not in this PR: runner labels, repository settings, `ci.yml` job structure, load cuts.

## K. Write endpoints answer the shared schema

The write endpoints of users and teams answer what the shared response schemas describe, per viewer
role, and the web opens the drop team it has just created.

Acceptance criteria:

1. Every user-returning write under `/api/users` (create a user as ADMIN, HR or MANAGER; create a drop;
   `me`; `me/requisites`; edit; role; salary; note; requisites; archive and unarchive as ADMIN; the
   senior-share approve, reject and cancel) answers the user exactly as the same caller's read does
   (`GET /api/users/:id`, or `GET /api/users/me` for the caller), cut to the `userProfileSchema` keys by
   one helper, `toProfileResponse`. The MANAGER archive keeps its `{ id, archivedAt }` answer. Since an
   ADMIN's edit now answers the open senior-share proposal, the web shows the proposal toast only when
   that save sent the senior share, and the usual "saved" toast otherwise.
2. Over HTTP on a real database, for every role allowed to call each user-returning write: the answer's keys
   are a subset of the `userProfileSchema` keys, contain every required key, and equal the caller's read.
   An inventory test fails when a write handler of `UsersController` is listed neither in
   `USER_WRITE_RESPONSES` nor in `NON_USER_WRITES`, and the real-database test fails when a role allowed
   to call a listed write is not exercised (the pinned `@Roles` list, or for the `me` and senior-share
   routes the roles their services admit).
3. `POST /api/users/drops` answers `createDropResponseSchema` (`{ user, teamId }`). The web opens
   `/team/$teamId` from `teamId`; a web unit test covers it; a mocked E2E creates a drop and sees the new
   team open, its mock served through `jsonValid(createDropResponseSchema)`; the mock-contract baseline
   is lowered.
4. `PATCH /api/teams/:id` and `POST /api/teams/:id/rotate-senior` are described by
   `teamWriteResponseSchema` (the team without `members`, with `managerId`). A unit test pins the
   service's response columns to its keys; the web types both calls with it and a web unit test drives
   both from the team page, asserting the URL and the body; the E2E team-write mocks
   are served through `jsonValid(teamWriteResponseSchema)`. `POST /api/teams` (no web caller) returns
   the same columns. Team archive and unarchive answer the team read; add and remove member send no
   body.
5. Unit doubles cover every changed controller branch (the mutation gate does not run real-database
   specs), and a shared-schema spec covers the two new schemas.
6. No change to who may call what; a write answers no field the caller's own read does not already
   carry; no visible string; no migration.

### Concurrency design

No check-then-write path changes: every write keeps its transaction, locks and checks, and the answer is
built after the write by the same read the caller would issue next.

## Assumptions

- A1 (J6): the gate knows a security review by its `Security Review:` line and ignores only the positive
  `Verdict:` in it. After a security BLOCK the code reviewer posts a verdict again; that is the safe side.
- A1 (C1): the images built are the two production deploys: `apps/api/Dockerfile` and `nginx/Dockerfile`
  (which builds the CRM SPA and the landing). `apps/web/Dockerfile` is not built: nothing in `deploy.yml`
  or `docker-compose.prod.yml` builds it. It is kept, not deleted; removing it is a separate decision.
- A1 (C3): "compare only what Drizzle models", chosen from the real data rather than an allowlist. With
  every wired manual file applied to the base push, 49 items exist only on the manual side (13 functions,
  11 triggers, 13 ALTER TABLE statements, 2 tables, 8 column or CHECK items, 2 comments). An allowlist
  would need one entry per object and would go stale with every new trigger. Every item the head push
  declares must exist after the manual DDL; removals with no DROP are judged as C3 states. Of the
  manual-only items, three kinds are judged across the whole schema: a NOT NULL column with no default
  (identity and generated columns count as having one) on a table Drizzle declares fails; a UNIQUE or
  PRIMARY KEY index or constraint on a declared table is a visible warning; everything else is a listed
  notice.
- A1 (F1): references to the two deleted workflows are fixed outside the DevOps zone only as comments and
  table rows (`.claude/agents/devops.md`, `.claude/agents/project-state.md`, `.claude/hooks/lib/cmdscan.py`,
  `scripts/devops/tests/test-pre-bash-live-db-guard.sh`, `.husky/pre-push`). Two are left: a comment and a test
  title in `apps/api/src/database/seed-db-guard*.ts` (Coder zone; an edit there starts the Mutation Gate), and
  the PM-era wake-up prompts in `scripts/pm/wakeup-prompts/` (Master zone; the whole template is obsolete).
  Backlog, lessons and dated docs keep the old names as history.
- A1 (F1): `owner-verdict-merge.yml` listened for a workflow named `E2E Tests`, which only `e2e.yml` had. The
  required `E2E Tests` check is a job in `ci.yml`, whose completion already starts that run, so the name is
  dropped from its list.
- A1 (F6): the check lives in `check-actions-pinned-sha.py`, which already reads every workflow file in the
  guard tests, and is line-based like the rest of it. A job without its own block inherits the workflow block
  and is checked against it. The `mutation-nightly.yml` `alert` job gets the line PR #1769 also adds, so the
  check is green on `main` whichever PR lands first.
- A1 (F7): every FOREIGN KEY into a declared table fails, `ON DELETE CASCADE` and `SET NULL` included: the
  leftover table still constrains the declared one (a cascade deletes its rows unseen), and the remedy is the
  same hand-written DROP in every case.
- A1 (F5): the host is `audit-nightly.yml` (daily; it already holds the alert channel and `issues: write`), so
  an alert lands up to a day after the 2-day mark. If `audit-nightly.yml` itself stops running, nothing
  reports it: that one blind spot is accepted.
- A1 (F5): only `schedule` runs count. Red is failure, timed_out or startup_failure; green is success;
  cancelled, skipped, neutral and unfinished runs are neither. A red streak younger than 2 days began after a
  green run, so it counts as green again and closes an open issue.
- A1 (F5): "not running" is a disabled workflow, or a newest scheduled run (with none, the workflow's creation)
  older than the cron interval plus 2 days. It is also a workflow whose newest conclusive scheduled run
  (success or red) is older than that limit, whatever cancelled, skipped or unfinished runs sit on top (SR-M-1);
  with no conclusive run among those read, the creation date decides the same way, and a younger workflow
  gets no verdict. Healthy needs a conclusive run inside the limit. The interval is an upper bound per cron (month field set: 366
  days, day of month: 31, day of week: 7, hour: 1 day, else 1 hour), the shortest across the workflow's crons.
- A1 (F5): the newest 200 scheduled runs are read; a red streak that fills all of them is reported from its
  oldest fetched run. The issues carry their own label `scheduled-workflow-health`, one per workflow by exact
  title, so the check never touches another alert's issue. The label is declared in `.github/labels.yml`,
  because `labels-sync.yml` deletes any undeclared label. An open issue for a workflow that is no longer
  discovered (and did not fail to parse) is closed with a comment that it is no longer scheduled.
- A1 (F5): an unhealthy workflow does not fail the step (the issue is the alert; a red host would report
  itself as well). Any failed GitHub call fails it, except `gh label create`, which is best effort (the label
  usually exists already); a workflow whose read failed keeps its issue as it is.
- A1 (F8): pnpm 7 reads `GITHUB_EVENT_PATH` as JSON at start when `GITHUB_ACTIONS` is set (bundled
  `@yarnpkg/core` Configuration, to decide whether the repository is public). The three background
  `nohup pnpm ... start` steps in `ci.yml` drop that one variable with `env -u`; the servers need nothing
  from the event. No other workflow starts pnpm in the background.
- A1 (D): JUNIOR is in no `@Roles` list, so the D4 check "every role is onboarded and passes the guards"
  proves JUNIOR on `NotificationsController.list`, a handler with no `@Roles` behind no OnboardingGuard
  bypass path.
- A1 (D): widening a role list together with its pin keeps both specs green, by design. The reviewed signal
  is the diff of `endpoint-roles.pin.json`, which every such change has to carry.
- A1 (D): the `@Public` handlers are pinned in the decisions spec (`PUBLIC_HANDLERS`, one reason each), not in
  `endpoint-roles.pin.json`: a public route has no role list, and its reason is a reviewer's sentence.
- A1 (D): `enforcedBy` is `Class.method` or `file.function`, `file` being the source basename without `.ts`;
  the check needs exactly one such file and a module-level `function` declaration in it.
- A1 (D): classes that a provider builds with `new` (outside the DI graph) are listed by name in the
  `enforcedBy` check rather than loosening it to any class found in a source file.
- A1 (D): the walker-vs-served comparison ignores the automatic HEAD twin of a served GET; any other served
  route the walker does not see needs a named `NON_HANDLER_ROUTES` entry with a reason.
- A1 (D): an exception is `openToAnySignedIn` only when it serves public data or only the caller's own rows
  keyed by the session id, with no role or identity branch; any role-scoped answer (an empty list included)
  keeps an `enforcedBy`. An `enforcedBy` equal to the handler itself requires a `provenBy` spec.
- A1 (A): concurrency 1 for the self-check, and timeouts counted apart from survivals. The timeout is not lengthened. A longer budget would hide a per-worker hang, and a hang now fails loudly by name.
- A1 (A): The checkout follows the triggering ref, so branch YAML runs branch scripts. Before this change it ran branch YAML against main's scripts. Hardening that does not depend on branch YAML (a GitHub Environment restricted to `main` for `TELEMETRY_ISSUES_PAT`) is an owner action and is not done here.
- A1 (A): Alerts are `DRY_RUN` off `main`, and the PAT reaches only `main`.
- A1 (A): `GITHUB_STEP_SUMMARY` is emptied for the Stryker child only.
- A1 (A): A `cancelled` sweep alerts. No run of this repo has timed out yet (60 nightly runs, 335 jobs: only success or failure), so "a timeout ends as cancelled" is GitHub's documented behaviour, not an observation here. A manual cancel of a running sweep alerts too.
- A1 (A): A `packages` dispatch input that runs fewer than four packages reads `incomplete`: it is a debug tool, not a night.
- A1 (F3): The smoke is its own `smoke` job in `deploy.yml`, after `deploy` succeeds, not a step inside it. A red smoke turns Deploy red, so `deploy-alert.yml` opens `deploy-broken` with the leg `Post-deploy smoke`; "re-run failed jobs" re-runs the smoke without redeploying, only on the newest Deploy run with no deploy in progress; the job has only `contents: read` and no secrets. No automatic rollback. The asset check covers same-origin assets of the served `index.html`; other origins (fonts) are counted, not fetched.
- A1 (F3): On a rollback dispatch the health endpoint may report `unknown` for an older image, so the smoke accepts `unknown` only when `image_tag` was given. A Cloudflare challenge is named `cloudflare_challenge`, not read as a product fault. curl keeps its default user agent.
- A1 (F4): Core tables are `users`, `user_emails`, `projects`, `transactions`, `transaction_audit_log`: sign-in, the work, the money and its append-only trail. The declared tables come from the Drizzle schema of the commit `/api/health` reports, never a hard-coded count.
- A1 (F4): `restore-drill.yml` copies its own script with `scp-action`; `deploy.yml`'s copy-compose and the rollback lists stay untouched; `ci.yml` gains only one step in `ddl_parity` that runs the verify query on its Postgres service. The job runs only from `main`.
- A1 (F4): Cron `13 5 2 * *` (05:13 UTC on the 2nd), clear of the 03:00 backup, the Sunday deploy and every nightly. Limits: 1 GB memory, 1 CPU, 512 pids, 2700 s for the drill, 3000 s outer timeout. Free disk must be at least 15 times the compressed dump plus 2048 MB, on both the temp dir and the Docker root.
- A1 (F4): `not_run` (nothing proven) and `bad` (the backup is broken) are separate verdicts; both alert under `restore-drill-red` and both turn the run red.
- A1 (F4): A declared table missing from a backup older than the deployed schema change is `not_run schema_newer_than_backup` (it still alerts; re-run after the next nightly backup). The schema's age is the first-parent commit time of the last change under `apps/api/src/database` at the deployed commit; a backup newer than that still gives `bad tables_missing`, and an empty core table is `bad` either way. Limit, no margin: the schema time is the merge, not the deploy, so a backup taken between the two reports a new table as `bad tables_missing`; a margin wide enough for a weekly deploy would turn every missing table into `not_run` for a week.
- A1 (F4): the drill needs 1536 MB of MemAvailable before it starts the container (`DRILL_MEM_MIN_MB`), and holds a lock on `/opt/crm/.crm-restore-drill.lock` (`DRILL_LOCK_FILE`).
- A1 (F4): `check-backup-freshness.sh` changed too: it reads `/etc/crm-backup.env` the same way as the drill, in a subshell with all of the file's output discarded, and only the five credential variables come back. Why: both scripts' stdout is a verdict that a workflow reads, so no text from that file may reach stdout, stderr or the verdict. A line that does not parse now gives `not_configured` instead of a script error.
- A1 (F4): the drill requires `setsid` (util-linux, part of every Ubuntu install, the VPS OS in `docs/runbooks/deployment.md`); without it the drill is `not_run tooling_missing`. There is no `nohup` fallback: it would stay in the drill's process group, where the outer timeout kills it with the drill.
- A1 (F2): The canary replaces `verify-job-source-credentials.yml` rather than running beside it, so one thing is not checked twice. `scripts/devops/check-job-source-credentials.sh` stays as the local fixture-capture tool (`CAPTURE_DIR`, read by `__fixtures__/trim-keyed-captures.mjs`). The old workflow's company-name probe is dropped: the production normalized count proves the schema instead.
- A1 (F2): The canary runs through `tsx` (already a devDependency), not from `dist`, because it is not production code: it reads the source manifest, which must stay out of the production build.
- A1 (F2, Master 2026-12-23): The canary lives in `apps/api/src/test/provider-canary/` (the folder `manifest.spec.ts` already exempts as non-production), and `apps/api/tsconfig.build.json` gets one exclude line, `"src/test/provider-canary/**"`: tsc `exclude` does not stop transitive imports, so without it the build pulled in the canary and, through it, all 7 manifest modules. The only edit outside new files under `apps/**`; `manifest.spec.ts` is untouched; rollback = delete one line.
- A1 (F2): Two workflows. A daily one, plus a Monday one for JSearch (RapidAPI, hard 200/month, 150 budgeted to production) and TheirStack (150 records/month budget): at most 10 requests a month each, retry included. A rarer cadence inside a daily workflow could never alert, while a weekly red stays red long enough for the 2-day scheduled-health rule to fire.
- A1 (F2): A rate limit counts as failed. For the daily workflow the 2-day red-streak rule in `check-scheduled-workflows.py` absorbs a one-off; a red weekly run always alerts, because it stays red until the next Monday. A persistent one means the quota is gone, which production feels too.
- A1 (F2): Only keyed job sources are checked: keyless feeds have no credential to rot and no Actions secret to gate on.
- A1 (F2): The canary's job-source requests are not metered (`meter: null`): 1 request a day, 2 when retried, against each 50/day own budget, invisible to the production quota meter.
- A1 (F2): Etherscan is checked by `EtherscanService.verifyDeposit` against one fixed public USDT transaction (block 18,000,000). Only its recipient and amount are compared; no company address is used. Up to 3 calls an attempt. Etherscan proves the Actions key and the answer shape of the API, which the payout check uses when a key is set. `deploy.yml` writes the same secret into the production env when it is not empty; the canary does not read what the running server holds.
- A1 (F2): OpenRouter goes through the API's extraction client path (production `selectModel` over the listed catalog), restricted to ids ending `:free` with a zero prompt price: one catalogue read, then up to 2 chat calls a model. Any failure of a model except a refused key (401, 402, 403) gives way to the next one, one model per vendor over the whole catalogue (owner decision 2026-12-26); a refused key is final. All of them failing is red, with the last class. The worker's free router needs VPS-only config and is not exercised. OpenRouter proves the key, the catalogue and the free path only: that one of the free models answers (one per vendor, every vendor in the catalogue), not the model production resolves. Whether production runs its extraction on OpenRouter (`INFERENCE_EXTRACTION_PROVIDER=openrouter`) is not known from the repo.
- A1 (F2), 2026-12-26: supersedes any earlier criterion that the canary sends `data_collection: deny` or asks the models of OpenRouter's zero-retention list first: the canary reads no such list and sends `data_collection: allow` on every chat call (the text is invented); production keeps `deny`. Whether `deny` caused the 404s on `main` is a guess, not shown.
- A1 (F2): Cloudflare Workers AI is checked through `ResumeAiService`, up to 3 calls an attempt. Whether they are free depends on the account's plan, and they bypass production's daily Cloudflare counter.
- A1 (F2): `banScope` is left unset, so a 401/403 always surfaces as a host ban, and the canary reports it as `rejected`. A 429 ban is reported as `rate_limited`.
- A1 (F2): Each seeded config is parsed as `manifest.ts` parses it (`configVersion ?? 1`), with only the page and result counts reduced to 1.
- A1 (F2): Not checked: Gemini and Groq, providers of the extraction worker's router. No Actions secret exists for them; adding `GEMINI_API_KEY` / `GROQ_API_KEY` and one step each would cover them.
- A1 (F2, Master 2026-12-23): A missing secret fails the verdict. It is still printed as `NOT CHECKED` and not counted as a failure of the provider. All 15 secrets exist today, so this is not red by default.
- A1 (F2, Master 2026-12-23): A check that ends `unreachable`, `timeout` or `provider_error` is tried once more after 20 s, and the second result is final. No other class is retried: it would only repeat, or spend quota.
- A1 (F2, Master 2026-12-23): A model check counts its one schema-valid answer, not the items extracted, so an empty extraction is `ok`. For a job source an empty result stays a failure.
- A1 (F2): One attempt may take 200 s on Cloudflare (up to three 60 s calls of its production client) and 440 s on OpenRouter (the whole attempt: the catalogue read and as many 60 s chat calls as fit; before each model the loop stops as `timeout`, with its step lines, once two calls no longer fit). The step and job limits hold two attempts and the wait, computed by a spec.
- A1 (F9): the env reader closes the lock fd in its subshell rather than reading the file before the lock, so the lock order stays as it is and a busy drill still reports `busy` first.
- A1 (F9): a value that spans more than one line is `not_configured` with its own message, in both the drill and `check-backup-freshness.sh`; the freshness script keeps exporting the key pair, because its only child processes are `aws` and `python3`.
- A1 (F9): the drill's interpreter answers `not_run` with "STATUS lines differ" when the SSH output holds STATUS lines that are not equal; equal repeats count as one, because the pinned SSH action returns the output twice (seen in the first real run after #1833). Zero keeps the "no STATUS line" message. `interpret-backup-freshness.sh` is unchanged (not in this item).
- A1 (F9): `timeout -k 5 30` wraps all six docker cleanup calls: the two in the exit trap, the two in the sweep of stale names and the two in the watchdog body. The exit trap's two end within 70 s, 30 s inside the 120 s the workflow's outer `timeout -k` allows before its SIGKILL.
- A1 (F9): the exit trap stops the watchdog only when every removal it ran succeeded, the work dir included; otherwise the watchdog stays and repeats the removals after its delay.
- A1 (F9): the key pair reaches the two `aws` calls as a prefix on `budget`, so the `date` and `timeout` inside it see the pair too; the comment says so, and the prefix does not move.
- A1 (B): B1 stops cancelling `vite:preloadError` rather than keeping `preventDefault()` and hiding the TypeError, because every other lazy import (`React.lazy`, `FinanceChart`, `ContractEditor`) would still crash on `undefined`.
- A1 (B): the telemetry suppression window after a reload is 10 s (the existing throttle) and limited to chunk-load messages.
- A1 (B): the extension-only filter never judges an error whose message contains a newline: it is always reported. A V8 stack puts `Name: message` at its head and Firefox and Safari have none, so every attempt to locate that header failed on some shape (review CR-M-1..6). Accepted cost: an extension error with a multi-line message is reported as noise.
- Master decision 2026-12-22 (B): B2 closes as "already fixed by #1182"; no helper.
- A3 decided by the owner 2026-12-23 (H): Rounding: when the shares tie, the parts may exceed the whole by 0.000001. Accepted. No production change. The property says: |sum of parts - whole| <= 1 micro-unit, exact otherwise, and the spec names the tie as the only reason. More than 1 micro-unit fails.
- A3 decided by the owner 2026-12-23 (H): `declareUsdtProjectIncome` (admin-income.service.ts) refuses a declaration whose senior + drop shares add up to more than 100, with the existing error FINANCE_SHARES_SUM_EXCEEDS_100 and status 400, the same rule as `computeDropDistribution` (drop-distribution.util.ts). One shared rule, not a second copy: extract the check only if both callers can use it as is. Exactly 100 is allowed. Look for every OTHER path that turns two share percents into obligations and list each as guarded, fixed here, or not applicable (with the reason). An idempotent replay of an already committed row still returns that row; the refusal happens before any write.
- A3 decided by the owner 2026-12-23 (H): A paid share reopened by an income edit becomes PAID again when, after a later edit, nothing is left to pay (recomputed share <= settled amount, same currency). Rules: the plan (`resolveDerivative`, packages/shared/src/schemas/edit-cascade/compute.ts) and the apply step (edit-cascade-apply.util.ts) must agree, so the preview shows what the save does; a currency mismatch (`settledCurrencyMismatch`) or a missing share snapshot never closes anything: the row stays as today; something still owed: stays PENDING as today; a row never paid (settled 0) is never closed by an edit; `settled_amount` stays monotonic, no payment row is created or changed, and every field that a normal settle writes and a reopen clears is put back consistently (status, settledSharePercent vs live sharePercent, settled dates and actor). Say in the PR where each value comes from; do not invent a payer or a date: if the original is gone, keep what is stored and write it down as an A1 line; audit log: the close is recorded like the reopen is today, with the acting user; the close happens in the same transaction and under the same row lock as the reopen. If the current data model cannot restore a field truthfully, STOP on that point and report it; do not add a migration on your own.
- A1 (H): property runs use a fixed seed (`20_261_223`) and a fixed run count, so CI is reproducible; fast-check prints the seed and the shrunk counterexample on failure.
- A1 (H): the F2 check is extracted as `assertShareSumWithin100` in drop-distribution.util.ts; `computeDropDistribution` and `declareUsdtProjectIncome` both call it as is. It runs after the idempotency lookup, so a replay of a committed key returns the committed row even when its shares would now be refused.
- A1 (H): the close is planned only for a `SENIOR_PENDING_PAYOUT` / `DROP_PENDING_PAYOUT` derivative whose obligation is PENDING, whose settled amount is above 0, in the same currency, with nothing left to pay. Every other row keeps today's behaviour.
- A1 (H): the reopen never clears the payer, the transaction date, the receipt, the validating user and time, the funding source, the payout request link or `settled_amount` / `settled_currency`, so the close keeps them as stored: they still are the original settle's values. No payer or date is invented.
- A1 (H): the close writes the closed type the settle writes (`SENIOR_INCOME` / `PAYOUT_DROP`), status PAID, clears the live share percent and its sources as the settle does, and sets `settledSharePercent` to the plan's live share percent, which the reopen restored from the previous `settledSharePercent`.
- A1 (H): for a drop share the original-amount / currency / rate triplet is written as a nothing-owed settle writes it: `finalizeDropPayout` with the recomputed share, nothing owed and the stored settled amount. Amount and obligation amount are the recomputed share floored at the settled amount, as today.
- A1 (H): the audit entry is `CASCADE_CLOSE` with the acting user, plus the existing `CASCADE_OVERPAYMENT` entry when the recomputed share fell below what was paid. `transaction_audit_log.action` is text, so no migration.
- A1 (H): a close that finds the row no longer PENDING under the lock reuses `FINANCE_SHARE_LEFT_PENDING_DURING_SAVE` (400) rather than adding an error code.
- A1 (H): a direct edit of the reopened derivative row itself (not through the income cascade) is out of scope and unchanged; a manual settle with nothing owed still closes it.
- A1 (H): no new web text. The preview's amounts and remainder match the save; the existing overpayment text in the cascade preview stays true (the overpaid part is not paid back); no "will close" marker is added to the preview in this PR; confirmed by Master 2026-12-23; the marker is a J4 backlog candidate.
- A1 (H): the currency-mismatch integration test sets the mismatched pair directly in the scratch DB, because no API path produces it on a PENDING reopened row.
- A1 (M1): a job with no `permissions:` block at job or workflow level counts as write-scoped in the guard, because the repository default token scope is a setting outside the repository; on `CI_RUNNER` the guard names the fix, `permissions: contents: read`. The five jobs that had no block (`ci.yml` `integration`, `e2e`, `e2e_summary`, `mutation_summary`; `check-skill-registry.yml` `check`) now have job-level `permissions: contents: read` and use `CI_RUNNER`. The repository default is `read`, so their token scope does not grow; no step in them calls the API with the token beyond reading the repository (checkout, the paths filter that `quality_core` runs with the same scope; the cache and artifact actions do not use `GITHUB_TOKEN`), and the three summary jobs only read `needs` results.
- A1 (M1): the Flow Gate jobs (`flow-gate.yml` `gate` and `owner_verdict`, `flow-gate-relay.yml` `relay`) use `CI_RUNNER_TRUSTED` although they hold no secret and no write scope, because they decide whether a PR can merge. The guard allows `CI_RUNNER_TRUSTED` for any job and does not enforce this choice.
- A1 (M1): a guard-test pin counts for the allow-list when the pin file has the job's literal `runs-on:` line; the guard checks the line, not which test case reads it.
- A1 (M1): the guard reads workflows line by line (no YAML parser, like the neighbouring guards). A `permissions:` value it cannot read counts as write, a line under `jobs:` that is not a job fails, any reusable-workflow call fails, and so do a YAML anchor or alias and a quoted or spaced `runs-on`, `permissions`, `uses` or `secrets` key; block scalar text (`run: |`) is not checked for those.
- A1 (J7): a cancelled `Deploy` run alerts unless a job annotation shows it was superseded on its own concurrency group (`deploy-production`); a manual or unknown cancel alerts too. A job counts as timed out on a `timed_out` conclusion or the annotation "has exceeded the maximum execution time", the shape of run 51371263528 and of public runs. Of the last 200 `Deploy` runs, 58 were cancelled and all 58 classify as superseded, so the rule adds no alert to them. `deploy-alert.yml` gains `checks: read` to read the annotations.
- A1 (J7): when the job list or an annotation cannot be read, or an item in it is not a JSON object, or a job name or annotation message is not a string, the deploy alert fires with the generic leg `deploy` and the error in the log. A job that really failed alerts even when the run was superseded; a cancelled run with no jobs alerts. CR and LF in `failed_legs` become spaces.
- A1 (J7): a line that starts as the security marker (any case, leading markup or a list number, a short gap such as `(round 2)`, with or without a separator) makes its body a security review for the Flow Gate, and that body's `Verdict: APPROVE` is not the code review. The one exception is prose: the text after the line's first separator anywhere on the line (the text after the marker when there is no separator) starts with a status word (`not needed`, `not required`, `not applicable`, `not requested`, `needed`, `required`, `n/a`, `pending`, `covered`, `skipped`, `dispatched`, `delegated`), or the text right after the marker starts with a plain negative (`not needed`, `not required`, `not applicable`, `not requested`, `n/a`, `skipped`); and the line holds no verdict word (approve, block, pass, fail, reject, lgtm). `Security review: no findings`, `Security review covered: auth`, `Security review: not approved` and `| Security review | pass |` still count; `Security review - not needed` and `Security review of the X change: not required` do not. A failing Review step quotes the line (cut to 100 characters) when it did not count an APPROVE because of it. On the reviews of 30 merged PRs (#1810-#1845, 159 bodies) the rule marks the same 45 bodies as main and counts the same 41 code APPROVEs.
- A1 (J7): the reviewer-prompt examples also change the posted body's first line from `Code Review: APPROVE` to `Verdict: APPROVE`, the line the Flow Gate reads; `autotest.md` has the same example and is outside this item.
- A1 (J7): inside GitHub Actions with no `ALERT_REPO`, `check-scheduled-workflows.py` prints the verdicts, reads and writes no issue, and exits 2, so the misconfigured scheduled run is red.
- A1 (J7): the existing label test also reads `post-merge-alert.sh`'s default labels; four were undeclared (`backup-stale`, `resume-perf-broken`, `mutants-surviving`, `signal-plus-deploy-broken`) and are declared, because all four kinds alert through the fallback channel.
- A1 (J7): `scripts/devops/tests/lib/job-wiring.py` gains `--top-forbid`, and a top-level key after the `jobs:` block now counts as top level (it was read as part of the last job). The post-deploy smoke guard therefore forbids the word `secrets` in its job and at the top level (dot or bracket access, `toJSON(secrets)`), and refuses `continue-on-error` or `shell` as a quoted, spaced or flow-style key. The drill guard reads a quoted or spaced key (`"defaults":`, `env :`, `if :`) as the key itself and refuses a flow value that starts on its own line. Both guards refuse a YAML complex key (`? key`) and `set +o errexit`.
- A1 (J7): the `set +e` in `finish()` is checked by the order of the function's first lines, because every cleanup command carries its own `||` and no run fails without it.
- A1 (J7): the rehearsal diagnostics are a separate step that runs only on failure; a green run does not execute them. They print only the rehearsal's own nginx ports (80, 443) and the containers of its compose projects `crm` and `crm-extraction`.
- A1 (J7): the `fast-check` reason comes from PR #1829 (a fixed seed and run count make a CI failure replay locally); no size or registry test reads `version-pins.md`.
- A1 (J8): the gate splits text on one line-end rule (CR, LF or CRLF) in `firstLine`, `stripNonProse` and `proseLines`; the Task, Plan and Skip texts it quotes come from line regexes that also stop at a CR; one CLI test feeds a CR into each of these texts and into the commit subject and asserts that none reaches the log or the summary.
- A1 (J8): the guards match the bare word `set` and read nothing after it, on the job text with its comment lines kept (`--raw-forbid`; the other rules still read the job without them): the smoke job may hold no such word, the drill job only the line `set -euo pipefail`. The rule keeps an accidental or careless edit from switching errexit off through the word `set`. It is not a defence against a writer who disguises the command on purpose; review of the workflow diff is for that. Other ways to change errexit (`shopt`, `bash +e`) are outside this rule. `reset`, `offset`, `settings` and `setup` stay green; `set-output` (deprecated) is red. The rule is not anchored to a command: any comment or `echo` holding the word is red too, and that is accepted.
- A1 (J8): the file-name check also covers the paths of the drift measurement (`compares` `paths` and `ownedAt`), because those names reach the same log and summary lines.
- A1 (J8): the patch of a changed file is still split on LF only, because a diff's line prefix (`+`, `-` or a space) follows LF only.
- A1 (J8): issue #1850 names three mutations; the stale-step note and the choice of the newest dropped body are proven by two separate mutations, so four are shown.
- A1 (H2): the check runs over plain `ssh` with the restore drill's pinned host key rather than the drill's ssh action, so the remote output stays in a runner temp file and the job log holds only the verdict line. The interpreter accepts an exact repeat of the output and refuses a differing one.
- A1 (H2): an invariant the code guarantees only from a given change judges rows created after that change was live on production (the end of the deploy that carried it is the cut-off in the SQL file); older rows are not judged. An income with a share whose amount was set by a direct admin edit (journalled on the share row) is not judged either, because that edit is not bounded by the income.
- A1 (H2): the SQL lint is an allow-list (allowed statement lines, a fixed list of function names, computed proof lines), not a keyword deny-list.
- A1 (H2): the `finance-invariants-red` label is added to `.github/labels.yml` (outside `.github/workflows/**`), because the label sync deletes any label the file does not list.
- A1 (H2): the session is read-only twice: the file's own `BEGIN TRANSACTION READ ONLY` and `default_transaction_read_only=on` passed to psql. It also runs as the built-in role `pg_read_all_data` (set through `PGOPTIONS`, proven by a `ROLE=` line); no new database role is created on production. `row_security=off` is passed with the role, so a table under row-level security ends the run as `not_run`.
- A1 (M2): the plan answer is recognised by three facts together: `gh api` fails, its body has `"status":"403"`
  and the message `Upgrade to GitHub Pro or make this repository public to enable this feature.`, and its
  stderr ends with `(HTTP 403)`. GitHub's REST reference does not print that message; the plan rule is in
  "About protected branches" (protected branches need GitHub Pro, Team or Enterprise on a private
  repository), and the message is the one GitHub returns on that plan, as quoted in
  github.com/GitHubSecurityLab/gh-secure/issues/22. The body and stderr shape were checked with this `gh`
  (2.103.3) on a 404 answer. A 401, another 403, or a 404 stops the merge as before.
- A1 (M2): `skipped` and `neutral` satisfy a listed check, as branch protection treats them: GitHub's "About
  protected branches" says required status checks must have a successful, skipped or neutral status.
  `owner-verdict-merge.yml` already used this rule; `auto-merge-on-label.yml` used it through `gh pr checks`
  buckets (`pass` or `skipping`), so its behaviour does not change.
- A1 (M2): `auto-merge-on-label.yml` judges the head SHA of the `labeled` event. A push after the label is
  waited on no longer: its merge is refused by `--match-head-commit`, and the label is re-applied, as for any
  other refused merge. Before, the wait followed the PR's current head.
- A1 (M2): `owner-verdict-wait-checks.sh` becomes `wait-required-checks.sh` (both workflows run it); its tests
  move from `test-check-owner-approval.sh` to their own suite, `test-wait-required-checks.sh`, whose fake `gh`
  runs the script's real `--jq` expressions over raw API answers.
- A1 (M2): only check runs of workflow runs started by `pull_request` or `pull_request_target` count toward a
  required name; runs from other events on the same commit are left out, as is a name produced by more than
  one pull-request job.
- A1 (M2): the file and branch protection change in this order: the job exists on `main`, the file PR merges,
  then the owner updates branch protection. Whichever side changes first, a merge in the window between the
  two changes needs the owner (`.claude/agents/contracts.md` §4.1).
- A1 (M2): the squash gate is pinned in the shape each merge workflow has today: the label workflow's wait step
  has no `continue-on-error` and its squash `if` uses no status function; the owner-verdict wait step has
  `continue-on-error: true` (its comment step reads the outcome) and its squash `if` requires
  `steps.wait_checks.outcome == 'success'`.
- A1 (M2): the resolver keeps gh's stderr in its own file under `run_with_timeout`, so the plan answer is still
  told apart by the body and stderr separately; a call that does not answer in time stops the merge.
- A1 (M2): the guard reads the `checks` and `actions` scopes from the merge job's own `permissions:` block,
  else from the workflow-level block; a scope granted only to another job does not count.
- A1 (M2): a workflow that produces a required name keeps its `pull_request` trigger free of `paths`,
  `paths-ignore` and `branches-ignore`, and lists `main` when it has `branches`; `push` filters are not
  checked.
- A1 (M2): the list is read from the file in the checkout of `main`, so a PR that changes the file is judged by
  the list already on `main`, and its own change applies from the next merge on.
- A1 (M2): only `DOCKER_BUILD_RECORD_UPLOAD` is turned off. `DOCKER_BUILD_SUMMARY` stays on in the deploy
  workflows: it writes the step summary, not an artifact, and `ci.yml` turns it off for a reason of its own
  (it builds pull request code).
- A1 (M2): `retention-days` of the ATS failure upload (14), the night summary (14) and Lighthouse (7) are not
  changed: they are small, and `telemetry-digest.yml` reads the night summaries of the last 7 nightly runs.
- A1 (M2): no runbook promises the old artifact periods (English and Russian searched); the nightly tally
  downloads its reports in the same run.
- A1 (M2): `.github/required-checks.json` joins the Owner Verdict `pipeline` zone in
  `scripts/devops/owner-verdict-zones.json`, like `CODEOWNERS`, so a change to the list needs the owner's
  verdict. It is not added to the flow-gate critical paths, which leave workflow files out as well.
- A1 (M2): the job `environment:` rule lives in `check-runner-variable.py`, the existing per-job workflow
  guard that already parses job keys, rather than in a new script.
- A1 (M2): the fake `gh` keeps its `pr checks` branch after `check-required-checks-complete.sh` is removed;
  no test calls it now, and removing it is a separate cleanup.
- A1 (K): the two team writes take the smaller change: their current answer is described by
  `teamWriteResponseSchema` rather than replaced by the full team. It carries no member data.
- A1 (K): the user answer picks the `userProfileSchema` keys instead of calling `.parse()`: a read
  masked for the caller carries nulls that the schema does not accept, and the write must answer exactly
  what the read does.
- A1 (K): `changeRequisites` now takes the caller (`@CurrentUser`) to build the caller's read; its route,
  roles and body are unchanged.
- A1 (K): the senior-share approve, reject and cancel keep their `{ user, permissions, data }` answer;
  its `user` is cut to the same `userProfileSchema` keys as the other writes.
- A1 (K): every user write reads the user once more after it commits, to answer the caller's read.
- A1 (K): two existing real-database specs that build `UsersService` by hand now pass the real
  `UsersAccessService` and `TosService`, because a user write now builds the caller's read.
- A1 (I1): the baseline keeps the counts of one page together for all roles and adds a role key only where
  the roles differ, so one fix does not touch six entries.
- A1 (I1): the axe spec fixes the clock, the font and the scrollbar. Dates change the text; the web font and
  the Linux scrollbar change its width, and `target-size` then counts differently on macOS and in CI.
- A1 (I1): a page counts as loaded when an element that only the mocked data can render is visible and no
  loading placeholder is left. The mocks of all roles live in `apps/e2e/tests/fixtures/role-pages.ts`, and
  the phone spec uses the same ones.
- A1 (I3): SENIOR and DROP do not confirm a payout; only ADMIN and MANAGER can. SENIOR pays a payout request
  with a transaction hash, and DROP requests its payout from the home page, so those are the writes tested.
- A1 (I3): `role-flows-phone.spec.ts` is excluded from the `chromium` project, whose desktop device has no touch.
- A1 (I2): a call that no mock answers is aborted, so no picture depends on the seeded API of the CI leg.
- A1 (I2): with updates off Playwright writes nothing for a missing image, so the spec writes each failed
  picture into `test-results/visual-new/` under the name of the committed one, and the leg uploads it.
- A1 (I2): the pages that no shell menu entry points at are walked by the axe spec as ADMIN.

## Follow-up #1862

The required-checks guard (`scripts/devops/check-required-checks-file.py`, §M2 criterion 4) reads every form
its description names. No workflow on `main` has any of these wrong shapes; `auto-merge-on-label.yml` gets one
more term in its squash `if`. Each shape has one case in
`scripts/devops/tests/test-check-required-checks-file.sh`, and the guard is green on the repository.

1. CR-M-7: in both merge workflows the `if` of every squash step contains
   `steps.<wait id>.outcome == 'success'` and holds only `<value> == '<text>'` terms joined by `&&`. So `||`,
   `!`, `!=`, any function and `${{ }}` are refused, and the implicit `success()` stays. The value is read with
   its continuation lines. A comment line at any indent stays in its step. When the resolve, wait or squash
   step cannot be found, the guard fails.
2. F1: a `branches` list at the indent of its key is read. A glob that covers `main` (`'**'`, `'m*'`) is
   accepted; the last matching pattern decides, so a later `'!main'` is refused.
3. F2: a `types` list must have `opened`, `synchronize` and `reopened`. A flow mapping under `on:` or under
   the trigger, a quoted key in the trigger, or another indent is refused with a message that names the form
   to write.
4. F3: `--admin` is searched outside comments; a trailing comment is dropped only on a line without quotes or
   backslashes. A trailing comment after a job `name:` is not part of the name.
5. F4: the wait step sets `REQUIRED_CONTEXTS` once, from the `list` output of the resolve step.

Review set 1 of PR #1867 added to these criteria:

- To 1 (SR-M-1, CR-L-2): the wait step's `run` is exactly the call of `wait-required-checks.sh`, so its exit
  status is the outcome of the step.
- To 1 (SR-M-2, CR-L-2): a line that holds the adjacent words `gh pr merge`, or names
  `gh-merge-pr-with-retry.sh` in another form than `bash scripts/devops/gh-merge-pr-with-retry.sh` as a whole
  line, is refused in every job. Any other way to merge (`gh api`, an option between the words) is not
  recognised (#1873).
- To 2 and 3 (CR-M-1): a comma after the last item of a flow list is read, because prettier writes it. An
  empty item elsewhere is refused.

Boundary: the guard catches an accidental or careless edit of the two merge workflows and the list. It is a
text check, not a defence against a writer who disguises a command on purpose. What covers that: a pull
request that touches `.github/workflows/**` is never auto-merged.

Assumptions:

- A1 (#1862): a `branches` pattern with `?`, `+`, `[]` or a backslash is not evaluated: it does not cover
  `main`, and with `!` it excludes it. No workflow uses one.
- A1 (#1862): the squash `if` rule lists the allowed terms, not the refused ones, so an unknown form is
  refused too. The old `continue-on-error` rule is gone: the outcome term is now always required.
- A1 (#1862): the guard is a text check for accidental or careless edits, not for a command disguised on
  purpose; for that, a pull request that touches `.github/workflows/**` is never auto-merged.
- A1 (#1862): no YAML library: CI runs the guard with the runner's plain `python3`.
