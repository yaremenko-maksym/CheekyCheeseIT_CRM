# BACKLOG — accumulated follow-ups from the 2026-07-27 reviews

> **Owner decision 2026-12-27:** agents add no new deferred findings here; a finding is fixed, refuted or put to the
> owner in the session that meets it (`contracts.md` §4). The 2026-12-01 stop rule is repealed: an item below marked
> "accepted under the stop rule" is ordinary open work, not an accepted risk.

Not blockers. Collected from verdicts so they don't get lost between PRs. Dispatch as a batch once
the main security batch ships.

---

## AUDIT 2026-08-16 — all 59 items checked against `origin/main` (6fa735f1)

Three read-only agents, non-overlapping slices, a verdict on each item with evidence
(`file:line` or command output). A verdict without evidence was not accepted.

**Result: 17 already closed · 39 alive · 3 unclear (need prod, agents have no access).**

**Closed by our own PRs, but nobody marked them** — 1, 5, 9, 10, 11, 17, 18, 21, 26, 28, 31, 33,
34, 35, 42, 48 (seam), 57-b. No need to re-check them.

**The audit corrected three entries, including mine:**

- item 5 exists (I claimed it did not);
- item 41 is **alive** (I assumed it was closed) — and it duplicates item 49;
- items 7 and 56 are **the same defect**, recorded twice two weeks apart.

**Diagnoses changed by the audit:**

- **20** — the cause is not "floating harness behavior" but a deterministic allowlist in
  frontmatter: `Skill` was missing for **eleven** agents (not nine). Closed by PR #530.
- **59** — established by measurement: a race **in the check**, not in the cleanup. The cleanup is airtight
  (`mkdtemp` → `try` → `finally rm`, the child process is dead by the time of removal). The test counted
  directories across the whole system `/tmp` and saw other processes' renders: presence in 1996 of 1996 measurements,
  counter change within 2 s in 18% of cases. **The concern "prod leaves garbage behind" is withdrawn.**
- **38** — the remedy falls short: bodies with the name loophole number **24 in `apps/e2e` versus 3 in `apps/api`**,
  and `apps/e2e` is excluded from the mutation gate deliberately and permanently. About 3 of 27 closed.

**Owner decisions 2026-08-16:**

- **43 (no light theme)** → explicitly deferred; the ECC requirement "check both" is overridden
  by the project rule, see `rules/common/design-gate.md`.
- **52, 53, 55** (listed as "conscious trade-offs") → **fix**, do not close.
- **57-a** (`mcp__postgres__query` pointed at the live `crm_db`) → switched to `crm_qa`
  in `~/.claude.json`, a copy of the config alongside. Picked up on the next MCP start.

## RECONCILIATION 2026-08-16/17 — audit re-checked against `main` via the GitHub API

20 items re-checked, one by one. The morning audit turned out more accurate than the first
reconciliation suggested: of seventeen "closed", **sixteen** were confirmed. One entry is wrong — item 42.
The second discrepancy (item 28) turned out to be **my** misreading, see the correction below.

### The audit marked these closed, but they are ALIVE — of two, ONE was confirmed

> **CORRECTION 2026-08-17 (my mistake, not the audit's).** Two items stood here, 28 and 42.
> **28 is closed, the audit was right.** I declared it alive because I grepped out the line
> `wired = {f for f in all_files if f in deploy_yml_content}` in `check-prod-ddl-wiring.py`
> and took it for the implementation. It sits **inside the module docstring** describing how the guard
> worked BEFORE and why that was bad. The real implementation parses steps
> (`parse_steps`, `source_values`) and a comment beside them explicitly calls
> "name mentioned, therefore wired" the naive approach it avoids.
> Verified by execution: a devops agent built a fake `deploy.yml` in which the file name
> appears three times in prose and never in the real steps — the guard returned FAIL.
>
> **I did exactly what I criticized the audit for:** I judged a mechanism by a superficial
> match instead of by what it does. The audit read the file by name, I read it by a line
> from its documentation. The rule stays the same and is now reinforced twice over:
> **a guard is verified by running it, not by reading it.**

- **42 — alive, confirmed on `origin/main`.** `apps/api/src/app.module.spec.ts` (from #532)
  looks by name like it closes the item, but its own docstring says it
  **deliberately does not call** `Test.createTestingModule(...).compile()`: it reads the `@Module` metadata
  via `Reflect.getMetadata`. It checks the registration order of the three `APP_GUARD`s —
  useful, but the item asked for something else: build the DI container so that the class
  "everything is green, the app doesn't start" gets caught.

### The audit marked these alive, but they are CLOSED

- **15 — closed.** `@Get(':id/audit-log')` `@Roles('ADMIN')` in `transactions.controller.ts`
  plus `transaction-audit-log-read.integration.spec.ts`. Shipped with PR #456 on 03.08.
  **Remainder** (a small delta, not a feature): read access for ADMIN only, no accountant; no screen.
  `task-soft-delete-and-money-audit.md` should be trimmed to this, not launched in full.

### Confirmed alive — with evidence

- **14** — `apps/api/tsconfig.json`: `"exclude": [… "**/*.spec.ts", "**/*.test.ts"]`.
- **16** — `project_members`: the primary key is `id` only, there is no unique index on the (project, member) pair;
  two parallel inserts will both go through.
- **19** — the ban on raw access to `transactions` covers exactly three paths:
  `src/documents/**`, `src/admin/**`, `src/projects/**`. A fourth module is not banned by default.
  The configuration itself is well written (it also closes the relational bypass `with: { transactions }`) —
  the problem is that it is an allowlist where a denylist is needed.
- **39** — measured live: the vacancy page declares `hreflang` for `en`, `uk`, `x-default`;
  `sitemap.xml` additionally has `ru`, `es`, `pt`. Six addresses outside the language clusters.
- **40** — auto-merge is still `gh pr checks --watch --required`, with no check that both
  required contexts appeared at all.
- **41 + 49** — the pair of steps in `deploy.yml` around
  `2026-08-10_senior_resume_template.sql` (the SCP copy in the build job and the matching apply in
  the deploy job). Both now notice-skip when the file is absent, so they are inert rather than dead;
  the item is whether they should exist at all now that the template has merged.
- **60** — `mutation-gate.mjs` still excludes `src/**/*.module.ts`.

### Confirmed closed (no need to re-check)

**5** (RBAC is deliberately delegated to callers and this is recorded in the docstring; the remainder is a test that
every caller checks permissions, also in `task-authz-followups.md`) · **10**
(`deploy-alert.yml`) · **11** (`ci.yml` seeds vacancies builds the landing —
the build runs against a non-empty set) · **17** (`vitest.config.mts` prints an explicit banner
about skipping integration specs with the command to run them) · **21** · **26** · **31** · **33**
(`not.toBeNull()` + a written explanation of why the previous form could not fail) ·
**34** · **35** · **47** (`describeLimits` was deleted outright by #544 — `grep describeLimits` over
`apps/` and `packages/` returns nothing; the same closes the prose entry 33 below).

### Rule derived from this reconciliation

**Before dispatching on a backlog item — check against `main`, don't trust the entry.**
An entry goes stale silently, and today this twice nearly cost an agent launched to fix
the already fixed. The existence of a file with a suitable name is not proof — read what the
file does.

---

**A note on the file itself:** `.claude/tasks/*.md` is in `.gitignore` — this list is not versioned
anywhere and lives only on the owner's machine. 59 findings rest on a single disk.

---

## Money / finance

1. ~~**The DROP payment form shows an empty list.**~~ — **CLOSED, verified 2026-08-31.**
   The filter was long ago replaced by a shared predicate that, via a type guard, narrows to senior income
   **and drop income**; there are tests for drop income. The entry is stale, there is no defect.
   Previous text: `PayoutPaymentForm.tsx` filters only
   senior income, so in a drop's payout the transaction list is always empty. Pre-existing,
   found while reviewing PR #445. Fix together with the income type (`resolveSharePercent` can already
   branch — use the same approach).
2. ~~**Self-referencing drop share records**~~ — **CLOSED, verified 2026-08-31.**
   The owner's decision was made ("bad/legacy data"), parity with the drop aggregate is established:
   a self-referencing row nets to zero in both views, there is a "red before the fix,
   green after" test. Previous text: (`sender_id = receiver_id`) count as `+amount` in the
   profile balance but net to zero in the drop summary — the two views diverge. Deliberately
   moved out of PR #443. A separate defect, needs a decision: which view is correct.
3. ~~**Dead `verifyTransaction`**~~ — **CLOSED, verified 2026-08-31.**
   The symbol is not in the repository at all — zero matches across all packages. Already removed.
   Previous text: (MED-5 from review #438) — no prod callers, delete.
4. ~~**Check on prod the company-share amounts for drops.**~~ **CLOSED 2026-12-25, checked on production
   (read-only, aggregates).** The question was whether the old dialog, which used the SENIOR's percent for drop
   income too, left wrong amounts behind. It did not: the drop incomes there are old records without a share and
   without a payout made from them, and every payout to a drop that names its income is 5% of it at the rate of the
   day, not 26%. No data fix is needed.

## Access rights

5. ~~`rejoinTeam` — a second entry without a scope check~~ — **CLOSED, verified 2026-08-31.**
   The check exists, is called from `rejoinTeam` and is covered by two integration specs.
   It went through four review rounds: the first version relied on negative evidence
   (absence of a disqualifying record), which was refuted and redone to positive evidence.
   Previous text: `rejoinTeam` — a second entry into `addSeniorToDropTeam` without a scope check; `actorRole`/`actorId`
   are optional (fail-open by shape); LOW tails. **The task is already written:**
   `.claude/tasks/task-authz-followups.md`.

## Hygiene

6. **Docs drift** (BA zone): `docs/business/modules/auth.md` and `docs/business/user-flows.md`
   describe the removed `GET /api/auth/logout`.

   **Closed (2026-12-24).** docs/business/modules/auth.md and docs/business/user-flows.md now describe POST /api/auth/logout; no GET form was found there.

7. **`dotenv@17.4.2` prints advertising lines to stdout**, including a link to a third-party service.
   Baked into the package itself, not a compromise. Take into account when updating dependencies; check as
   part of the second audit wave (supply chain).

   **Closed (2026-12-24).** load-env-quietly.ts, integration-db-guard.ts and apps/api/vitest.config.mts call dotenv with quiet: true, and load-env-quietly.spec.ts checks that the banner is suppressed.

8. **Stale comments** in money code — cleaned up point by point in each round, worth a sweep
   across the whole code after the batch merges.

## Systemic — found 2026-08-05

25. **The `* { border-color }` reset in `globals.css` eats ALL colored borders on the landing.**
    The rule is not wrapped in a layer, and unlayered rules always beat `@layer utilities`
    regardless of order in the file. Consequence: the colored borders of the domain labels
    (`ai`/`edtech`/`ecommerce`) **were never rendered** — the design was conceived, written
    and does not work. Found while working on #492, confirmed twice: by reading the computed
    styles and by temporarily removing the rule in the live DOM.
    Probably affects not only labels: card hover highlighting and the focus outline color
    go through the same rule. Blast radius is the whole landing, so in #492 it was
    deliberately not fixed — it was worked around there via `border-dashed` (a border style that the reset
    does not affect).
    Fix as a separate task: wrap the reset in a layer or narrow it. **Be sure to
    look with your own eyes at what changes** — part of the current look may implicitly depend on
    colored borders not being visible, and the "fix" could change the page more
    than expected.

    **Closed (2026-12-24).** The landing globals.css keeps the border-color reset inside @layer base, with the reason in a comment.

26. **Running the landing shard right after `build:prerender` gives 429 and looks like a layout defect.**
    The prerender exhausts the global request limiter, and the next run gets
    rejections: `responsive.spec.ts` fails on `vacancies[0].slug` against an empty list, which
    reads as broken markup and is not. CI works around this via `THROTTLER_LIMIT=2000`,
    locally it does not, and time goes into diagnosis (confirmed twice: the prod-rollout incident
    27–31.07 and a local run on 2026-08-05 while working on #489).
    Either set the same limit in the local run recipe, or make the 429 in this
    place distinguishable from an empty response by a message. DevOps zone.

    **Closed (2026-12-24).** run-landing-e2e-local.sh defaults THROTTLER_LIMIT to 2000, provision-worktree.sh writes the same value, and prerender.mjs limits its own rate and detects 429.

27. **About 10 schemas have no lower bound on the amount, except the fixed one.** PR #485 introduced
    `transactionAmountError` (floor `0.000001` = one unit at scale 6 + a ban on extra digits)
    and applied it to `paidAmount`. The neighboring fields — `createSalarySchema.amount` and about
    ten more schemas in `packages/shared/src/schemas/finance.ts` — remained on
    `.positive().max(MAX_TRANSACTION_AMOUNT)` without a floor: `createSalary(amount: 1e-7)` will still
    land in the column as `0.000000`, i.e. an obligation of zero. Pre-existing,
    ADMIN only, not a regression of #485. The helper already exists, the fix is a one-liner.
    **But it can't be applied blindly** (note from the author of #485): where the amount comes from
    floating-point computations (`income * 0.5` gives `333.33333333333337`), a ban on

    > 6 digits would break a legitimate path. Need to separate: a minimum where the amount is entered
    > by hand, rounding on input where it is computed.

    **Closed (2026-12-24).** withMoneyFloor / moneyFloorAndPrecisionError in the shared money.ts cover the hand-entered amounts in schemas/finance/income.ts; a grep for a bare positive() amount found none in api or shared.

28. **A test comment promises more than the test does.** `salary-paid-amount.integration.spec.ts`
    — the premise test `SELECT (0.0000001::numeric(18,6))` casts a **literal**, not the column,
    so it does NOT catch a column type change, although the comment claims "so a future
    column-type change is caught". Verified empirically by the reviewer: when the column is narrowed
    the premise stays green, the regression is caught by the round-trip test. Fix the text on the next
    touch of the file (the test itself is useful — it honestly pins the Postgres rounding semantics).

    **Closed (2026-12-24).** The premise-test comment in salary-paid-amount.integration.spec.ts now says that the test does not catch a future column-type change.

29. **Inherited environment variables send the agent's API to the owner's LIVE database.**
    Incident 2026-08-05 (PR #485): an agent's `API_PORT=3000` and `DATABASE_URL=…/crm_db`
    from the environment overrode its own `.env`, and the API listened on :3000 for about two minutes
    against the live `crm_db`. It turned out fine (the agent noticed, checked and reported: no writes,
    no new columns, only 404s were served), but it turned out fine **by accident**.
    The warning "set `API_PORT`/`DATABASE_URL` EXPLICITLY inline" is in **every**
    dispatch — and still did not work. So discipline is not enough, a mechanism is needed:
    a hook that refuses to start the API/migrations from `.claude/worktrees/agent-*`
    if `DATABASE_URL` points at `crm_db` or the port is in the live pair 3000/3001.
    A nearby precedent: `pre-bash-devserver-ttl-gate.sh` already blocks bare dev servers
    in a worktree — extend it or add a neighboring one. DevOps zone.
    **Clarification on scale (verified by the reviewer 2026-08-05):** `crm_db` is the owner's LOCAL
    database, not prod (it has 0 transactions, seed state; prod lives on the VPS and is unreachable
    to agents). The cost of an error is damage to the owner's working environment, not real finances.
    The first wording of this item overstated the severity — corrected so that priority
    is not set by an exaggerated cost.

    **Closed (2026-12-24).** pre-bash-live-db-guard.sh, registered in settings.json, refuses a dev-server start against crm_db; live-db-boot-guard.ts with its spec adds a check in the api.

## Systemic — found 2026-08-04

20. **The skill-invocation tool is NOT always available to subagents — and what it depends on
    is unknown.** Within one session four agents in a row (the landing coder, both copy reviewers,
    the security-reviewer on its first pass) reported that the `Skill` tool is absent from their environment
    entirely, and read `SKILL.md` directly. Yet **the same security-reviewer on its second
    pass did invoke skills** and listed them by name. So this is not "subagents can't", but
    floating behavior — which is worse: the rule is sometimes followed and sometimes not, and this can be noticed
    only by the agent's voluntary admission in its report.
    This is exactly the drift described below in `skills-invocation.md` ("a skill may
    exist but not be invoked"), only in a broader form: there individual links broke, here
    the whole channel does not work. The rule "trigger applies → the agent MUST invoke
    the skill" is currently unexecutable for any subagent, which means it is formally violated by all.
    Find out why `Skill` is not passed through into the subagent environment; if this is
    a harness limitation and not our configuration — rewrite the rule to fit reality
    (for example "read `SKILL.md` if the tool is unavailable"), rather than leaving
    a prescription that cannot be executed.

    **Closed (2026-12-24).** All 11 role files in .claude/agents list Skill in their tools.

## Systemic — found 2026-08-03

17. **A test run without a filter structurally excludes integration tests.** `vitest run` without
    `integration.spec` does not run `*.integration.spec.ts` — so a report "2019 tests green"
    speaks only of unit tests checked against stubs. Discovered by a reviewer firsthand: a mutation
    of a view definition "passed green" on the full unit suite. Rule: **the number of tests
    means nothing until it is said which suites were run.** Evaluate whether to make
    running both suites the default or to print an explicit warning about the skipped ones.

    **Closed (2026-12-24).** apps/api/vitest.config.mts prints a console.warn about skipped integration specs.

18. ~~**The `non_deleted_transactions` view filter is defined in two places** with no consistency
    test.~~ **CLOSED in #456**: the predicate was moved to one place, a check was added
    that compares the schema description with the migration text; proven by mutation.
19. **The ban on raw access to the table covers three modules**, a new module will be unbanned
    by default. Plus the database-level view permits writes — the protection is purely type-level.

    **Partly done (2026-12-24).** The raw transactions ban in apps/api/eslint.config.mjs covers src except named owner files, and 2026-10-18_db_grants.sql gives crm_app SELECT on non_deleted_transactions. **Left:** the grant binds nothing until the API logs in as `crm_app`: that is step 4 of `docs/architecture/2026-10-17-db-least-privilege-roles.md`, not done yet (looked at on 2026-12-25). It is a change of the production configuration, so the owner decides when; item 245 (a refused access must reach somebody) comes first.

## Systemic — found 2026-08-01

14. **Test files are excluded from type checking** (`apps/api/tsconfig.json`). Consequence: a spec
    constructing a service without a required dependency is NOT caught by the compiler — discovered
    in review of #455, where `teams.archive.spec.ts` creates a service without the audit dependency.
    The test is "green" but checks not the configuration that runs in prod. Evaluate
    including specs in type checking: how many places would need fixing and whether it's worth doing once.

    **Partly done (2026-12-24).** PR #1743: tsconfig.spec.json and check-spec-typecheck-ratchet.mjs run in CI and stop new type errors in specs. **Left:** The baseline still tolerates old errors (1763 in 475 files at 2026-12-22, including teams.archive.spec.ts).

15. **The money-operations log is write-only.** Across the whole API there is not a single read
    of `transaction_audit_log` — we write what cannot be viewed from the interface. The data accumulates
    and is pulled by a database query during an investigation, but a protection that can't be accessed does not
    work in practice: nobody will go write SQL for a routine reconciliation. A view is needed at least for ADMIN.

    **Partly done (2026-12-24).** transactions.controller.ts has the ADMIN endpoint GET :id/audit-log. **Left:** No use of audit-log was found in apps/web/app, so there is no screen for it.

16. **A theoretical race on rejoining a team**: no unique index on the (team, member)
    pair, and the checks run outside a transaction — two ex-seniors of the SAME team
    can both insert in parallel. Grants no privileges beyond those already held, pre-existing.

    **Closed (2026-12-24).** PR #1691: The partial unique index team_members_team_user_active_uidx is in schema/users.ts and 2026-12-15_membership_indexes.sql, which deploy.yml and deploy-stack-on-vps.sh apply.

## BEFORE switching the source filter to blocking mode (mandatory)

The filter is merged (#451) in observation mode — right now it blocks nothing. Three review findings
4831276136 relate precisely to the moment of the switch; close them BEFORE the mode changes.

- **A. False-success log entry.** A default route of the on-link type (gateway `0.0.0.0`)
  passes both checks and writes «доверяю шлюзу 0.0.0.0». It is not exploitable (nginx treats it
  as a single address), but it is exactly the log line the runbook tells the operator to read
  when deciding on the switch. Filter out the degenerate case.
- **B. The gate may silently become a dummy.** If the published port goes through Docker's userland
  proxy rather than kernel redirection (including IPv6 without the corresponding rules),
  all external traffic arrives from the bridge gateway address — and the filter stops telling anyone apart.
  Not a regression of this PR, but there is no such check among the switch preconditions. Add it.
- **C. The range freshness check is mandatory procedurally, but not mechanically.** Introduce a guard
  that fires only on a change that moves the mode to blocking.

## From the final review rounds (not blockers, but real gaps)

12. **The fix for the duplicated hash parameter is not covered by a test** (#438, round 8 MED-1). There are no controller
    specs in the module at all — all view specs call the service directly and never reach request
    parameter parsing. One HTTP case is needed: `?txHash=a&txHash=b` → 400.

    **Closed (2026-12-24).** finance-controller-guards.rbac.integration.spec.ts sends a repeated txHash over HTTP and expects 400 for ADMIN and 403 for SENIOR.

13. **The assertion in the MED-R test is negative** (`not.toMatch`): it proves that the message is not about the hash,
    but not that execution reached the right block. A future early exit will leave the test green
    while coverage is lost. Stronger: assert the specific name of the violated constraint.

    **Closed (2026-12-24).** Obsolete. The negative assertion about the hash message is no longer in the finance specs, and income-receipt.service.spec.ts now asserts the exact error. The commit that removed it was not identified (shallow history).

## Infrastructure — found 2026-07-31 during the merge session

9. **The merge automation cannot merge PRs that touch `.github/workflows/**`.** The token has no
   permission to modify pipeline files: `GraphQL: refusing to allow a GitHub App to create or
update workflow .github/workflows/ci.yml without workflows permission`. Two PRs (#437, #449)
   hung silently — the label is set, the merge step fails, and it looks like "CI is red".
   They had to be merged manually. Fix: either grant the permission or explicitly separate such PRs with a clear
   message so it does not look like a check failure.
   **CLOSED.** The second path was chosen. Verified on PR #498 (2026-08-07): the automation detects
   such PRs, leaves a comment in the PR with an explanation («это НЕ сбой проверок, нужен ручной
   мерж») and finishes successfully rather than silently. The `workflow`permission is intentionally not granted to auto-merge:
   it is GitHub's built-in protection against uncontrolled pipeline changes by automation, and a bypass
   for convenience would be a security downgrade. Manually merging such PRs is an ordinary `gh pr merge --squash`, without `--admin`.
10. **A deploy failure does not raise an alert.** The deploy failed 2026-07-27 21:22 and stayed red for
    **four days** — nobody found out, prod quietly ran on old code. We set up a notification about a red
    main branch (#441/#446), but not on `Deploy → failure`. Set it up.

    **Closed (2026-12-24).** deploy-alert.yml reacts to completion of the Deploy workflow and opens or comments on an issue through post-merge-alert.sh.

11. **The structured-data check is enabled only when vacancies exist.** While there were
    zero, the build passed and pages went to prod without markup for search engines. This is already
    the second case of this class in the same file (see the comment `prerender.mjs`).
    A CI build run against a non-empty set of vacancies is needed, otherwise the class will reproduce a third time.

    **Closed (2026-12-24).** The landing shard in ci.yml runs seed:landing, then build:prerender, then check-landing-seo-coverage.mjs.

12. **ESLint does not run in `packages/shared` and `apps/e2e` — neither locally nor in CI.**
    Verified 2026-08-07: both packages have neither `eslint.config.*` nor a `lint` script in
    `package.json`, so the shared run simply skips them. `apps/api`, `apps/web`,
    `apps/landing` are configured (`eslint src` / `eslint app`).
    Cost: `packages/shared` is the single source of Zod schemas and shared utilities, i.e. the contract
    between front and back is **not linted at all**; `apps/e2e` holds all the Playwright specs, where our
    recurring defects live (selector strict mode, a forgotten `await`). Found in passing
    by the code-reviewer on PR #493. DevOps zone: add configs and include them in the shared run, then
    clear the accumulated backlog in a separate PR, so as not to mix enabling the gate with a mass fix.

    **Closed (2026-12-24).** packages/shared and apps/e2e both have eslint.config.mjs and a lint script, and the root lint is turbo lint.

13. **Parallel reviewers write to a shared working directory and corrupt each other's measurements.**
    2026-08-07, PR #493: the security reviewer discovered that foreign changes appeared in its directory
    mid-check (an injected minimum width in a component + a stray
    test file) — the trace of a code-reviewer working in parallel that mutated the same code.
    At start the directory was clean. The reviewer noticed and re-ran the measurements on a byte-for-byte verified
    tree, but might not have noticed: then one agent's mutation would have ended up in another's conclusions
    as a property of the code. In the same PR something similar already cost two extra cycles — the number «858 px» went
    into the report as a measurement of a live component, being the result of the author's own injection.
    Fix with mechanics, not discipline: each reviewer gets its own directory, the name derived from
    its identifier. Check where the shared path `scratchpad/rev<PR>` comes from —
    probably from a template in the prompt or from a skill.

    **Closed (2026-12-24).** agent-isolation.md rules 3 and 4 and the code-review-discipline skill require a reviewer's own checkout and forbid a shared /tmp/rev<PR> path; pre-agent-dispatch-isolation.sh is registered.

14. **The prod-migration wiring guard is satisfied by a comment.** `check-prod-ddl-wiring.py`:
    `wired = {f for f in all_files if f in deploy_yml_content}` — a substring search over the whole
    content of `deploy.yml`. It proves that the file name is mentioned somewhere, not that the migration
    is copied to the server and applied. A comment or a step name containing that name is enough.
    Found 2026-08-07 by the DevOps agent in passing on PR #498: it noted that the guard turns green
    "because my comments and step names themselves contain the needed string".
    Cost: the guard was introduced after a real incident (the code asked for columns that did not exist
    on prod) — i.e. protection against a repeat of that incident is currently formal.
    Fix: check that the name occurs both in the copy step and in the apply step,
    not just somewhere in the file. Write the guard's own check so that it goes red on a
    comment forgery — otherwise we reproduce the same class one level up.

    **Closed (2026-12-24).** check-prod-ddl-wiring.py parses workflow steps (parse_steps, source_values, build_zones), and test-check-prod-ddl-wiring.sh has a comment-only forgery case.

15. **The shared profile-card shell: three responsive defects unrelated to any specific feature.**
    Found by the designer 2026-08-07 while auditing PR #497, reproduced on other tabs too, i.e.
    this is the behavior of `UserProfileShell.tsx`, not a resume regression: (a) the profile header collides
    at 768; (b) there is no content width limit at 1440/1920 — lines stretch across the whole
    ultra-wide width; (c) the tab strip scrolls without a visual hint that there are more tabs to the right.
    A separate task for the designer: fixed in one place and immediately for all tabs.

    **Closed (2026-12-24).** UserProfileHeader.tsx stacks below lg, and UserProfileShell.tsx has max-w-6xl and scroll-fade-x on the tab strip. Read in code only, not viewed in a browser.

16. **The turbo cache returns a green check that did not run — and someone else's.** 2026-08-08, PR #493:
    the code-reviewer ran `pnpm typecheck`, got `FULL TURBO` and saw in the output a log **from another
    working directory** (`agent-a88aab8f5…`). It did not count the result and ran `tsc --noEmit`
    directly. This is the same class as the other findings of the session, but more dangerous: the check is not merely
    toothless, it **reports success without having run**, and substitutes the result of another tree.
    With parallel agents on the same commit the cache key matches, while the tree contents do not.
    Find out why the key does not distinguish trees (probably the path/branch is not part of it),
    and either separate the keys or disable the cache for agent runs. Until fixed: do not treat a
    `FULL TURBO` result in an agent report as proof — require a direct run.

    **Closed (2026-12-24).** turbo.json sets an explicit cacheDir, which turns off cache sharing between worktrees; its comment gives the reason.

17. **`@crm/e2e` has no type-check script, and the spec contains two real errors.**
    2026-08-08: `pnpm --filter @crm/e2e exec tsc --noEmit` gives 2 errors in
    `tests/senior-payout-no-dup.spec.ts`; no gate runs this. The same package as in
    item 26 (no ESLint) — close in one task together with it.

    **Closed (2026-12-24).** apps/e2e/package.json has a typecheck script (tsc-rs --noEmit), which turbo typecheck runs.

18. **TRIAGED 2026-08-08: there is NO hole in permissions, but the hiding rule is not enforced by anything.**
    The initial suspicion — "5 red access tests in `rbac-senior-junior.spec.ts` on `main`" —
    **was not confirmed**: the run went without `VITE_API_URL`, which CI sets, so the app
    went through a relative path, while the stubs in the specs listened on an absolute one and did not intercept.
    With correct setup: 1 failed, 1 skipped, 10 passed.
    What turned out to be real:
    - dies on a **positive** assertion (strict mode, 2 matches — the viewer
      is itself "Senior Dev"), so its "junior is hidden" checks are never executed;
    - **was never executed**: both preconditions are under `if (isVisible)`, and the needed
      card is not rendered in this flow. It now honestly reports a skip.
    - **MAIN POINT, needs a task:** the hiding lives on the server (`ProjectsService.mapProject`:
      `viewerRole === 'SENIOR' && isJuniorMember` → empty `displayName`, `userId: '[redacted]'`)
      and is **not covered by any test in `apps/api`**. The only nominal guard is an E2E with
      stubbed responses, which physically cannot check this: the fixture hard-codes the junior's name
      in `members`, i.e. exactly the response the server refuses to give.
      A server unit test for `mapProject` is needed.
      The fourth recurrence of the same pattern: an E2E with mocked responses does not prove a backend guard.
      Related: 20 other E2E failures, each confirmed by running the same spec from `origin/main`.

    **Closed (2026-12-24).** project-map.util.spec.ts checks that a SENIOR sees JUNIOR members redacted and an ADMIN sees them unredacted.

19. **`projects.spec.ts`: the selectors never matched anything — a test defect, not a product one.**
    Triaged 2026-08-08. The create dialog **renders** all six metadata fields
    (`index.tsx` — a loop over the key list), there is no product defect. But the fields render without
    a `name` attribute, while the spec looks them up via `getByPlaceholder(/стек технологий/i)` and
    `input[name*="tech"]` — these selectors never matched. This was hidden by two conditions:
    `if (isVisible)` on the fill and `if (body.techStack)` on the check. The fix requires tying the label to the field
    or adding `data-testid` — that is a product edit, which is why it is raised here.

    **Closed (2026-12-24).** projects.spec.ts finds the field with getByLabel and asserts its value and the sent body unconditionally.

20. **A check that cannot fail in the payouts spec.**
    `apps/e2e/tests/drop-confirm-payout-rbac.spec.ts` —
    `expect(confirmed?.recipientId ?? MAKSYM_ID).toBe(MAKSYM_ID)`. When `confirmed` is `null`
    (the comment one line above itself allows this), the expression reduces to comparing a value with
    itself. Found by the code-reviewer on #500. The degradation versus `main` is not in behavior but in
    **detectability**: before, there was an `if` there that a new lint rule would have seen, now the skip
    is invisible. The honest form is `expect(confirmed).not.toBeNull()` followed by an unconditional check.
    In the same PR the correct form was applied in four other places, i.e. this is
    an inconsistency, not a position.

    **Closed (2026-12-24).** drop-confirm-payout-rbac.spec.ts asserts that the confirmed row is present and then that its recipientId equals MAKSYM_ID.

21. **`scripts/check-package-gates.mjs` is not run anywhere** (#500, MED-5). Until it is wired
    into CI in a separate PR in the DevOps zone, the claim "a new package cannot drift away from the gates" is false.
    Related (MED-1, same place): the detector's self-check does not cover its own parsing of
    `pnpm-workspace.yaml` — globs are passed explicitly, so a partially rotted parser yields
    "all good" and exit code 0. The fix is one line (drop the second argument in the self-check).

    **Closed (2026-12-24).** ci.yml runs check-package-gates.mjs, and its self-check goes through the fixture's own pnpm-workspace.yaml.

22. **The shape of an empty test: the expected value is derived from the actual one.** Three cases on 2026-08-07/08,
    and an ordinary lint rule does NOT catch it — the syntax is flawless:
    - `expect(observedPeak).toBeLessThanOrEqual(MAX_CONCURRENT_EXTRACTIONS)` (#497) — the assert
      references the very constant it is supposed to pin, so replacing two with
      a million does not fail it. Candidate for a rule: **compare against a literal, not against the constant
      under test**;
    - `expect([...ids]).toEqual(ids.size === 0 ? [] : [id])` (#500 MED-3) — the expected value is derived
      from the actual one, the empty branch is self-fulfilling;
    - `expect(confirmed?.recipientId ?? MAKSYM_ID).toBe(MAKSYM_ID)` (#500 MED-2) — with `null`
      it reduces to comparing a value with itself; worse, this form is **invisible** to
      `no-conditional-expect`, whereas the original `if` was visible.
      The mutation gate kills all three instantly; lint kills none. An argument in favor of the fact that the
      gate from `task-mutation-gate.md` does not duplicate #500, but closes what that one cannot.

    **Closed (2026-12-24).** coder.md states the tautological-test anti-pattern (the expected value comes from an independent source), and the three cases named in the entry are gone from the specs.

23. **An agent launched without isolation works in the orchestrator's directory.** 2026-08-08: rounds 2–3
    on #497 were dispatched without `isolation=worktree`, so the coder wrote into the session's working directory
    (`strange-cerf-c5eb99`) and ended up switching it to `feature/resume-base`. The write-zone hook
    noticed and warned; the agent behaved correctly — it moved the branch rather than bypassing the hook.
    No damage (the main checkout stayed clean), but this is the third case in the session of agents crossing
    over directories. A dispatcher error, not an agent one: **launch any writing agent only with
    `isolation=worktree`**. Worth raising to the level of mechanics — a refusal at the start of a writing agent
    without isolation is better than discipline.

    **Closed (2026-12-24).** pre-agent-dispatch-isolation.sh refuses a writer role without isolation or cwd, and agent-isolation.md rule 1 states it.

24. **The "test without assertions" rule is bypassed by a function name — measured, 24 places rely on it.**
    2026-08-08, #500: `assertFunctionPatterns` (`^assert`, `^verify`, `^expect`) matches
    **only the name** of the called helper, the body is not analyzed. The reviewer proved it with two mutations:
    rename `assertNavigatedTo` → `navigateTo` without touching the body — 4 errors; keep the name
    and **gut the body** — 0 errors, exit code 0. The scale was measured by removing the option: the loophole
    is relied on by **20 test bodies in `apps/e2e` + 4 in `apps/api`** (in web/landing/shared — 0).
    This is not a defect of #500 — both plugins work this way. But it means: "assertions inside a helper" is a
    property checked by a human, not by the linter. **Closed by the mutation gate**
    (`task-mutation-gate.md`): an empty `assert*` helper will not kill a single mutant.
    Another argument that wave 2 does not duplicate wave 1b.

    **Partly done (2026-12-24).** mutation-gate.mjs covers apps/api. **Left:** assertFunctionPatterns in eslint.test-rules.mjs still matches helpers by name only and apps/e2e is outside mutation-gate.mjs, so an empty e2e helper is not caught.

25. **Six sitemap addresses are not part of any language cluster.** Found by the code-reviewer
    on #502 (outside the diff). Vacancy pages advertise `hreflang` only for `en` and `uk`, whereas
    `sitemap.xml` has the same vacancies in `ru`, `es`, `pt`. Google gets the addresses from the sitemap,
    but does not see their relation to the other language versions — probably part of the second line of the
    Search Console report of 2026-08-08 ("discovered, not indexed", 15 addresses).
    The `INDEX-4` sweep from #502 **by design will not catch** this: it checks the reachability
    of what is advertised, not the completeness of the advertising. So a separate check is needed: "every sitemap
    address belongs to at least one cluster and the cluster is symmetric". Lives in `apps/landing`.

    **Closed (2026-12-24).** assertSitemapHreflangClusters in apps/landing/scripts/prerender.mjs checks that every sitemap address belongs to a reciprocal hreflang cluster.

26. **Auto-merge declares "CI green" after waiting for ONE required check out of two.**
    2026-08-08, PR #503: the workflow waited for `Typecheck · Lint · Unit Tests`, called
    `gh pr merge --squash` and got `the base branch policy prohibits the merge` — because
    `E2E Tests` (the second one required in the branch protection) was still running at that moment. A PR with the label
    `merge-approved` **sat unmerged for two days**: a failed auto-merge step looks like
    yet another red check, there is no separate signal.
    The same class as the #437/#449 incident (item 9): the gate checks **more narrowly** than its name promises.
    Fix: wait for ALL contexts required by branch protection (take the list from the API, do not
    hardcode it — otherwise it drifts apart when a third one is added), or use `--auto`, so that the
    merge happens by itself when all conditions are met. And a separate loud signal on a merge refusal
    with the label in place — a silent "hanging" is more dangerous here than a red one.

    **Closed (2026-12-24).** PR #1854: auto-merge-on-label.yml reads the required checks through resolve-required-checks.sh, waits with wait-required-checks.sh (a missing check is never green) and comments when the merge did not complete.

27. **`deploy.yml` still has a step for a migration that will never exist.** Step `2t` from PR #498
    refers to `apps/api/drizzle/manual/2026-08-07_senior_resume.sql` from the closed #497 —
    the file will not appear, the work was rebuilt for a different model (#504, the migration is named differently).
    The step is protected by an existence check, so it just prints a notice and is skipped.
    No harm, but this is a **notice on every rollout about something that does not exist** — and a habit of
    letting notices slide past the eyes costs more than three lines of config. Remove together with the
    next edit of `deploy.yml`. Noticed by the DevOps agent on #505, outside its task — it
    rightly did not silently widen the scope.

    **Closed (2026-12-24).** No reference to 2026-08-07_senior_resume remains in .github or scripts.

28. **Tests do not bring up the whole application, so they do not see an injection container failure.**
    2026-08-10, #504: DevOps reported that the API crashes at startup
    (`UnknownDependenciesException` on `ResumeTypstService` — an interface used as a type in the constructor
    degenerates in the metadata into `Function`), while all of the author's unit tests and local E2E
    are green. Unit tests create services by hand and do not engage the injection container at all.
    A contradiction in the triage; **but regardless of the outcome** a gate is needed: a test that brings up
    the whole application in built form. The class "everything is green, the application does not start" is not caught
    by ordinary tests in principle.

    **Closed (2026-12-24).** app.module.container.spec.ts compiles the real AppModule container, and the unit_api job in ci.yml prepares what it needs.

29. **There is no light theme in the application at all — yet the rules require checking both.**
    Found by the designer 2026-08-10 on #504: `apps/web/index.html:2` hard-codes the dark theme,
    there is no theme provider in the code. That is, the requirement "run in both themes", which is in
    our design rules and which I repeated myself in every brief to the designer, **is impossible to meet
    and was met only formally all this time**. Decide: either introduce a light theme for real,
    or remove the requirement from the rules. Right now it is exactly what we have been cleaning out all day —
    a check that cannot show anything.

    **Closed (2026-12-24).** design-gate.md records the owner decision of 2026-08-16: one dark theme, light is not checked.

30. **A storage upload failure after a successful render leaves the status "in progress".**
    Found by the designer 2026-08-10 (outside the #504 diff): if `this.s3.upload()` fails after
    Typst has already built the document, the record hangs in `RUNNING` until the sweeper fires
    five minutes later, and the user is shown nothing. Five minutes of "spinning" instead of a clear
    refusal. Related to item 42: a class of failures visible only on a live stack.

    **Closed (2026-12-24).** resume-render-run.ts catches a failed s3.upload and calls failRender with RENDER_STORAGE_FAILED.

31. **Transferring findings from review into the task is a channel without a gate, and it has already lost one.**
    2026-08-11, #504: when composing the "what to finish" list I (the orchestrator) **lost one
    security finding** — the glyph check bypass. I did not judge it insignificant, I just did not
    transfer it. The coder naturally did not do it; it was caught only by checking the report against the original review.
    We have gates on code, tests, guards, measurements — and none on "all review findings
    made it into the task". It rests on attentiveness, which failed in the ninth round.
    Mechanics instead of discipline: list findings with identifiers and require
    from the executor a report on each, including "did not do it because…". Then an omission is visible.

    **Closed (2026-12-24).** review-findings-transfer.md requires stable finding identifiers and a report on each one.

32. **Limits that nobody compared with each other.** 2026-08-11, #504: the densest
    document that our own limiters **allow** takes 8.3–14.7 s to process — against a
    10 s deadline. Two boundaries, each reasonable on its own, are contradictory together; the result is
    the user is told that their legitimate file is unreadable. Found only when the measurer was fixed.
    Similarly: the address space limit of 1 GiB against **399 GB of reservations** by an
    idle Node process — the same class, and it caused a crash on 23 KB files.
    Introduce as a separate check: every pair "what is allowed" / "in what time or what
    volume it must fit" should have a test comparing them **with each other**, not with a constant.

    **Closed (2026-12-24).** PR #1764: resume-render-responsiveness.timing.spec.ts measures the densest admitted input against its deadline for DOCX, PDF and render, in the timing_specs CI job; the address-space cap on extraction became a heap limit.

33. **`describeLimits()` is a dead export whose docstring promises a nonexistent test.**
    Found on #511 (2026-08-11). The function has **zero callers in the whole repository**, yet
    its docstring promises "so that a test can check the limits without the platform check" —
    there is no such test. The limit itself is live: `RENDER_ADDRESS_SPACE_KB` goes into the arguments directly
    (`resume-typst.service.ts`).
    **The task is not "write a test", but first to decide whether the accessor is needed.** Writing a test just to call
    a function nobody calls means pinning dead code as live — the same class as
    the rest of this list.
    **Closed by #544** — the accessor was deleted rather than tested; the symbol no longer exists in the repo.

34. **A limiter that receives a corrupted value must become stricter, not weaker.**
    Surfaced on #511. The `cpuSeconds` seam with `NaN`, `Infinity`, `-1` and **`1e21`** left the process
    **with no limit at all**: the install command failed on a non-numeric string (`String(1e21)` gives
    `"1e+21"`), the error was swallowed by a redirect. All these values are a valid `number`, i.e.
    **type checking does not protect against the class**: the value is correct at the language boundary and incorrect
    at the process boundary.
    The asymmetry is telling: the neighboring `timeoutMs` with the same garbage **closes** (the timer
    reduces it to 1 ms), the new seam **opened**. One class of input, opposite consequences.
    Fixed with a clamp on #511. **Rule for the future:** at every place where our value goes
    into an external limiter, check the behavior on corrupted input — and require that it
    goes toward strictness. Candidate for a separate cross-cutting audit: where else we pass numbers
    into a shell or into system limits.

    **Partly done (2026-12-24).** extract clamps cpuSeconds to the production ceiling, with spec cases for NaN, Infinity, -1 and 1e21. **Left:** The audit of other numbers passed to shells or system limits, and the written rule; neither was found.

35. **Deploy forever announces a file that will never exist.** `deploy.yml` carries two sentinel steps
    for `apps/api/drizzle/manual/2026-08-07_senior_resume.sql` — «PR #497 ещё не смержен».
    **#497 is closed, not merged**, the file will never exist: the `senior_resumes` table is created by
    `2026-08-10_senior_resume_template.sql` from #504, and it is already in prod (verified from the output of
    deploy 31537077708 — all the layout columns are in place).
    No harm right now, the harm is deferred: every deploy prints two `::notice` about a skip,
    and this is exactly the noise that trains people not to read notices. And the next real DDL
    skip will look exactly the same.
    Remove both steps (copy and apply). DevOps zone, a ten-line edit.

    **Closed (2026-12-24).** No reference to 2026-08-07_senior_resume remains in .github or scripts, so both steps for the nonexistent file are gone.

36. **`db:push` synchronizes the database with the files, not with what is merged.** Incident 2026-08-12.
    Local `main` lagged origin by 40 commits — i.e. it was a snapshot from before #493 and #504.
    Running `pnpm --filter @crm/api db:push` against `crm_db` faithfully brought the database to that schema:
    it created csp/telemetry, **dropped `senior_resumes`** and created not a single job sourcing table.
    It also offered to wipe the backup `_settle_phantom_backup_20260715` (28 money rows) —
    it was saved only by the fact that a dump had been taken a minute earlier.
    **Two separate lessons, not one.**
    (a) There was **no warning** about `senior_resumes`: drizzle shows "data-loss" only for
    tables with rows. An empty table vanishes silently. That is, the loudness of the warning depends
    on the contents, not on whether we lose structure — on a developer's empty database this
    sentinel never fires.
    (b) The danger is created by the **distance between the checkout and origin**, and at launch time nobody
    sees it. Next to it sits a second mine of the same kind: a worktree has its own `.env`, and the same command
    goes to someone else's temporary database.
    **What to do:** a wrapper over `db:push` that, before running, (1) counts
    `git rev-list --count HEAD..origin/main` and refuses to work at a nonzero value without
    explicit confirmation, (2) prints the database name from the resolved `DATABASE_URL` and requires
    confirming exactly that, (3) lists the tables that will disappear, **including empty ones**.
    Not with a reminder in the rules — a reminder was already there and did not help: the command was issued by the one who
    had himself discovered the checkout's lag an hour earlier.

    **Partly done (2026-12-24).** db:push and db:migrate run seed-db-guard.ts first, which refuses a non-disposable database without its exact name, and check-db-push-guard-wiring.py protects the wiring. **Left:** No check of the distance to origin/main and no list of the tables that would disappear were found.

37. **The budget unit counts a provider call, not a request to a third-party service.** From the security review of
    #515 (LOW, deliberately moved here). Today DOU has one `fetch` per `collect()`, so
    "budget unit == one `collectSource` call" and "== one outbound request" coincide. A provider
    from slice 2 with paginated results will spend N requests per one charged unit — and JSearch's monthly
    200 will run out N times faster than the counter shows. Pin it down with a contract on
    `JobSourceProvider`: either the provider itself reports how many requests it used, or pagination
    within a single unit is forbidden for it. Decide **before** connecting paid sources.

    **Closed (2026-12-24).** Source manifests declare requestsPerRun and the REQUEST quota unit, createMeteredFetch reserves before each request and stops at maxRequests, and request_count is stored per run.

38. **The `/collect` throttler counts per address, not per user** (`app.module.ts`).
    From the same review (LOW). Acceptable, because the real protection is the counter in the DB and the throttler
    is a second line. Recorded so that when expensive sources appear this is reconsidered deliberately,
    not discovered.

    **Closed (2026-12-24).** The /collect endpoint has @Throttle at 10 per minute and the global guard is the per-user UserAwareThrottlerGuard, pinned by app.module.spec.ts.

39. **A race at the budget window boundary.** The loser gets "budget exhausted" although the window has just
    reset. The direction is conservative (skip a run, rather than spend extra), it
    heals itself with the next run. Recorded as known behavior, not as a defect.

    **Closed (2026-12-24).** chargeBudget in job-sourcing.collector.ts re-reads and retries after a lost compare-and-set at the window reset.

40. **`loadSuggestionRows` is the only service query without its own `seniorId`/`status`.**
    From the security review of #515 (LOW). It trusts the caller's visibility scope: today the ids come from
    an already filtered set, and that is correct, but the protection rests on call discipline, not on
    the query itself. Also there, a minor race: a suggestion answered between two passes will flash
    once in the queue. Both are about fragility, not about a current hole.

    **Closed (2026-12-24).** loadSuggestionRows takes seniorId and scopes itself, covered by job-sourcing.service.suggestion-scope.spec.ts.

41. **Truncating an overlong skill collapses different keys into one canonical one.** A consequence of the
    HIGH-1 fix on #515. The direction is strict (no extra match is created, what is created is an extra
    match between two garbage strings), it concerns only skills longer than 100 characters
    in canonical form — i.e. knowingly corrupted data. Recorded so that it is
    known behavior, not a discovery.

    **Closed (2026-12-24).** stack-keywords.spec.ts has the case 'truncation no longer collapses two different overlong skills (#55)'.

42. **A dependency prints a line addressed to agents into the build output.** Noticed by the code-reviewer
    on #517: in the `pnpm test` output there appears "tip: auth for agents [www.vestauth.com]". The source is
    upstream `dotenv@17.4.x`, unrelated to our code. The reviewer acted correctly:
    **did not execute, checked the source, flagged it for visibility.**
    In itself this is probably an advertisement, not an attack. But the form is dangerous: text in tool output
    phrased as an instruction to an agent is exactly the channel through which prompt injection
    gets in, and our agents read this output constantly. The value of the entry is not in the specific line,
    but in the fact that the channel exists and we do not control it.
    **What to do:** check which exact `dotenv` version prints this and for what purpose;
    decide whether to silence it (`DOTENV_CONFIG_QUIET` or similar) and whether it is time to pin the version. Plus
    a reminder in the instruction-source rule: build and test output is data, not commands.

    **Partly done (2026-12-24).** The dotenv banner is silenced with quiet: true and dotenv is pinned. **Left:** No rule was found stating that build or test output is data, not commands.

43. **`mcp__postgres__query` is hard-coded to the live `crm_db`.** Noticed by manual-qa 2026-08-12:
    the agent was about to work on its own scratch database, discovered that the MCP tool goes to the owner's live
    database regardless of the passed environment, and **itself** stopped using it,
    switching to direct `psql`. The behavior is correct — but it rests on the agent's attentiveness,
    not on mechanics.
    This is the same class as the whole list: a tool that looks neutral silently
    points at the most dangerous place. The hook `pre:bash:live-db-guard` covers `Bash`, but MCP
    bypasses it.
    **What to do:** either reconfigure the MCP to a safe database by default, or remove it
    from agent profiles, leaving `psql` with an explicit `DATABASE_URL`. The decision is DevOps's.

44. **A test that passes only until a certain date.** Incident 2026-08-13: `main` went red on its own
    at midnight UTC. `admin-income-drop-backfill.integration.spec.ts` seeded rows with
    `created_at = now()` and checked them against the **deliberate** cutoff `'2026-08-13 00:00:00+00'`
    in the prod SQL. Before midnight `now()` was less than the cutoff, after — greater; the candidates became zero,
    ten assertions collapsed. The prod logic was correct, only the instrument was broken.
    **Class:** the test depended on **when** it is run, not on what it checks.
    A mirror image of everything else in this file: usually we catch a check that cannot
    fail — and here is a check that cannot pass from a certain date on.
    Fixed with an explicit time in the seeding. **Worth searching for this class with a cross-cutting pass:** any
    hard-coded future date, any `now()` against a fixed boundary, any snapshot with
    a date inside. Candidate for a separate audit; on #517 such a cutoff was added deliberately and
    correctly, but the test was not adapted to it.

    **Partly done (2026-12-24).** admin-income-drop-backfill.integration.spec.ts now uses explicit times. **Left:** No record of the repo-wide pass for date-dependent tests was found.

45. **A fixture that coincides with the fallback value disarms the test.** Found by the security review
    on #521 (round 4). Three tests proved that the historical rate request does not poison the shared
    cache. Two of them seeded the cache with `41.5` — exactly what lies in the `HARDCODED_FALLBACK`
    of the NBU service. With cache writes **fully disabled** the fallback would have returned the same 41.50,
    and both tests would have stayed green. The write's work is proven only by the third, contrasting one,
    which takes `43.0`.
    **Class:** the fixture value coincided with the default / fallback value, and the check
    stopped distinguishing "worked" from "did not work". The test is written correctly in intent and
    useless in execution — and it was written **to prove the fix**.
    **Rule:** a fixture must never coincide with the default, the stub constant or
    the fallback value of what you are checking. If it coincided — the test passes by coincidence.
    Candidate for a cross-cutting pass: search tests for values equal to `HARDCODED_FALLBACK`,
    `DEFAULT_*` constants and zeros that are simultaneously "empty" and "did not work".

    **Partly done (2026-12-24).** The fixtures in nbu-currency.resilience.spec.ts now differ from HARDCODED_FALLBACK. **Left:** No record of the repo-wide pass and no written rule were found.

46. **A flaky sandbox cleanup test — possibly the cleanup itself is flaky.** 2026-08-13,
    PR #527 (changed only `nginx/**` and one shell script) went red on the unit test
    `leaves no scratch directory behind, on success or on failure` in `apps/api`.
    Evidence of irrelevance: the last three runs on `main` are green, and the PR diff physically
    cannot affect the resume render sandbox. A restart unblocked it.
    **Why this is not "just a flake".** The test asserts that after the work **no temporary
    directory remains**. It fails every other time — so the race is either in the check (it looks earlier than
    the cleanup finished), or **in the cleanup itself**. The latter means that prod periodically
    leaves garbage in the file system, and this can only be noticed by the disk filling up.
    The difference between these two explanations is the difference between cosmetics and a leak on prod,
    and it has not been established.
    **What to do:** run the test in a loop (50-100 times) and catch the state; if the race is in
    the cleanup — fix the cleanup, not the wait in the test. The ban on "pre-existing flake without
    proof" is observed here: there is proof of irrelevance, there is no explanation.

    **Closed (2026-12-24).** The shared temp directory in the check was the cause; RESUME_SCRATCH_ROOT in resume-typst.service.ts now gives the spec a private root.

47. **The mutation gate does not reach code covered only by integration tests.** Found
    while fixing items 52/53/55 (PR #532), 2026-08-16. The Stryker runner does not set the flag
    by which `apps/api/vitest.config.mts` includes `*.integration.spec.ts` in discovery
    (`isIntegrationRun(argv)` is false). So mutants on lines whose behavior is checked
    **only** by an integration spec cannot be killed — they either survive or are listed
    as "no coverage".
    **Why this matters specifically for us:** money paths (budgets, obligations, repayment,
    accrual top-ups) are covered mostly by integration specs on a real Postgres — i.e.
    precisely the most expensive class of code lies outside the gate we consider the main proof.
    The author of #532 worked around this manually: applied and rolled back two mutations against a real DB, both gave
    red. A manual workaround does not scale and leaves no trace in CI.
    Zone `scripts/devops/**`. Evaluate whether a separate gate run with the integration
    flag and its own database is possible, and what it costs in time.
    **A second blind spot of the same gate, found in the same place:** a global exclusion of `*.module.ts`
    for all packages. So wiring — the order of global guards, the provider set,
    interceptor hookup — is not covered by mutations at all. And that is exactly the layer where
    swapping two lines silently changes the behavior of the whole system (see MED-2 on #532: the order
    `JwtAuthGuard → OnboardingGuard → UserAwareThrottlerGuard` was correct and pinned by nothing).
    Worked around by a manual mutation, which does not scale and leaves no trace in CI.

    **Partly done (2026-12-24).** mutation-gate-integration-specs.md records that the gate cannot see integration specs and requires unit doubles, and app.module.spec.ts pins the guard order. **Left:** src/**/*.module.ts is still excluded in mutation-gate.mjs, and no separate mutation run for integration specs was found.

48. **`chargeBudget` names the wrong cause: budget exhaustion instead of contention.** Found by
    code-review on #532 (2026-08-16), `apps/api/src/job-sourcing/job-sourcing.service.ts`.
    When the CAS is lost `CHARGE_BUDGET_MAX_ATTEMPTS` times in a row, the tail branch unconditionally throws
    `JobSourceBudgetExhaustedError` — without re-reading whether the budget is really exhausted. The outcome is
    conservative (we will not spend extra), so it costs no money; but the operator is told
    **the wrong cause**: they see "budget ran out" where in fact there was contention for the
    row, and the limit may be far from exhausted.
    The cost of the error is not money but diagnostics: the investigation will go the wrong way. The fix is cheap
    (re-read the state before throwing and name the cause honestly), but it requires its own test,
    otherwise it is exactly the check that cannot go red. The trade-off is documented in the code,
    but not covered by a test.

    **Closed (2026-12-24).** JobSourceBudgetContentionError is thrown when the attempts run out while room remains, covered by job-sourcing-budget-contention.spec.ts.

49. **A nonexistent address answers `200 OK` and statically serves the home page.**
    Google Search Console email 2026-08-16 22:14: a new reason for non-indexing —
    "blocked by noindex tag". The mechanism was established and verified in a browser with JS execution:
    statically the address serves the home page (its title, its canonical, `index, follow`), after
    hydration it becomes "Page not found" with `noindex, nofollow` and canonical to `/404/`.
    One address tells the search engine three different things in a row; Googlebot executes scripts
    and sees the last one.
    **The error is not in the tag** — `noindex` is set correctly. The error is that before it
    the page manages to present itself as the home page with code 200: it is both a soft 404 and a duplicate of the home page.
    The task is written: `.claude/tasks/task-soft-404-and-noindex.md`. Adjacent to item 39 —
    the same surface.
    **A lesson about the tool:** the first pass of the investigation found not a single `noindex`
    and almost closed the question as nonexistent, because `curl` does not execute scripts.

    **Closed (2026-12-24).** nginx/conf.d/landing.conf ends with try_files and =404, and assertSitemapMatchesDist checks the advertised addresses.

50. **`pre-bash-live-db-guard` fires on READING, not on launching.** Found 2026-08-17:
    the command `git show <ref>:pnpm-lock.yaml | grep -oE '/vite/[0-9.]+'` — a pure read from a
    git object, not a single process — was blocked by the hook with text about launching a dev server
    against the live database. Cause: matching is done on the substring `vite` in the command text,
    without parsing whether anything is launched.
    **Why this matters, not cosmetics.** The hook protects against a real incident (PR #485, the API listened to
    the owner's live database for two minutes) and is written correctly in intent. But a guard that
    refuses a harmless `grep` trains people to bypass it: its bypass is cheap and
    documented right in the refusal text (`DATABASE_URL=` empty), so the reflex
    "append the prefix and repeat" develops in a couple of firings — and then fires
    on a real launch too. A false positive costs not a lost minute but trust
    in the guard.
    Narrow the matching to an actual launch (`pnpm dev`, `nest start`, `vite` as
    a command, `node dist/main`), not to the appearance of the word in any position. DevOps zone.

    **Closed (2026-12-24).** pre-bash-live-db-guard.sh judges command position through cmdscan, so reading text that names vite passes.

51. **The runbook describes a verification loop that does not start as written.** Found
    by the devops reviewer on #539 (2026-08-17). `scripts/devops/locale-routing-runbook.md`
    describes a "quick config-only verification loop" via an nginx container — per the instructions
    it does not start: the brotli module and the `Host` header in the verification requests are missing.
    The reviewer finished the environment themselves and did the job, but the next one will have to figure it out again.
    **The same class as everything in this file:** an instruction that does not work as written
    is a check that cannot pass. Until it was executed, it looked workable.
    Related, in the same place: `scripts/devops/check-locale-routing.sh` contains a stale line
    expecting `200` where after #539 the honest answer is `404`. The script is wired neither into CI nor into
    the rollout — decide at the same time whether it is alive or dead weight. DevOps zone, a separate small PR.

    **Closed (2026-12-24).** The locale-routing-runbook.md recipe was rewritten, and check-locale-routing.sh expects 404 for a nonexistent slug and has its own test.

52. **An old crutch for the same frame bug, and its comment has become wrong.** Found by
    code-review on #540 (2026-08-17). `apps/web/app/styles/globals.css` —
    `.nav-active-accent[data-status='active'] { border-left-color: var(--primary) !important; }`
    from PR #287: a point workaround for exactly the defect that #540 closed at the root.
    No regression (the semantics of `!important` in layers were verified by the reviewer), but the accompanying
    comment claims that "unlayered CSS beats any `@layer`" — after #540 this is
    no longer true for this file.
    **Why it is worth removing rather than leaving as is:** a crutch with `!important` and an explanation
    that no longer matches the code is a trap for the next person. They will read the
    explanation, believe it and build the next decision on it. The author's self-check
    understandably does not catch this: there is nothing to compare visually, the behavior has not changed.
    Check whether the crutch is needed at all after #540, and either remove it together with the comment,
    or rewrite the comment to match the facts.

    **Closed (2026-12-24).** globals.css: the `.nav-active-accent` rule no longer has `!important`, and its comment now explains the layer order after #540.

53. **The invoice fixture in `crm_qa` references a file that is not in storage.** Noticed
    by the designer on #540 in passing: the invoice PDF preview returns a `NoSuchKey` error from MinIO —
    the document object exists in the test database, the file behind it does not. Unrelated to the change,
    they did not touch it (rightly so).
    Meaning: any test or manual pass going this way runs into a storage error,
    not into the behavior under test. Such a fixture masks real breakages — a failure
    looks the same both when the code is broken and when the file is simply absent.

54. **A new form of bypassing the prod-DDL guard: a dead assignment is counted as an application.**
    Found by code-review on #542 (2026-08-17). `check-prod-ddl-wiring.py` parses steps
    and looks for a real `psql` call — but an assignment of a variable with the file name **in the same step**
    where `psql` is called for ANOTHER file is counted as "this one is applied".
    That is, the guard fixed against a comment bypass is bypassed by dead code.
    The docstring mentions this as a known limitation — **but there is no test for it**, and a
    limitation without a test lives exactly until the first person who does not read it.
    A separate task: narrow the parsing to the line where the file name actually goes into `psql`,
    and write a check that goes red on this form of forgery. DevOps zone.
    Related to item 28 (the same file, the previous form of bypass — closed in #499/#520).

    **Closed (2026-12-24).** check-prod-ddl-wiring.py requires the filename or its variable on the same logical `psql` command (DEAD-ASSIGNMENT FIX); test-check-prod-ddl-wiring.sh has the dead-assignment case.

55. **Two junior masking surfaces are built oppositely — and this is deliberate.**
    Recorded by security-review on #541 (2026-08-17), so that nobody later "brings them to
    uniformity" by reverting one of the sides.
    - **The project surface** (`projects.service.ts`): member rows are
      KEPT, fields are blanked. The code states directly that the cardinality of the set
      is preserved deliberately — the senior sees that a member exists but does not see who.
    - **The «Команда» tab** (`getTeamMembersForUser`): rows are REMOVED entirely, the count is lost.
      Both forms correspond to the owner's decision of 2026-08-17 "hide everywhere". But they are different,
      and the difference is meaningful: on a project what matters is that the roster is not empty; on the tab — that the person
      is not in the list at all. Touching one "for consistency" means breaking the design of the other.

    **Closed (2026-12-24).** Owner decision, nothing to do. No contradiction seen: project-map.util.ts redacts JUNIOR members for a SENIOR and keeps the rows; the removal of rows in team-members-preview.service.ts was not read in full.

56. **A senior with a roster of only juniors sees «Не состоит в команде».** A consequence
    of the strict form of masking (#541). Factually wrong: the team exists, the senior simply
    does not see it. Not security — the reviewer checked that there are no counters or aggregates on this endpoint,
    the only consumer is `TeamTab.tsx`, only sorting and rendering.
    But the empty state **lies to the user about a fact**, rather than just hiding data.
    Text is needed that is honest for both cases: "no team" and "roster hidden". Designer's zone,
    tier 3.

    **Closed (2026-12-24).** TeamTab.tsx shows a neutral empty-state text that is true in both cases; TeamTab.empty-state.test.tsx covers it.

## Audit — second wave (not started)

R2 file storage and temporary links · XSS surface of `apps/web` (contracts, markdown) ·
infrastructure and dependency chain. Run via the `codebase-audit` skill (read-only fan-out).

## Separate tasks already written

- `.claude/tasks/task-soft-delete-and-money-audit.md` — soft delete + money operations journal
  (owner's requirements: visible only to admin and accountant, hidden by default in the general list).
- `.claude/tasks/task-authz-followups.md` — see item 5.

## Review lessons — paid-transaction edit cascade (2026-08-21/22)

70. **Backfilling a column is dangerous not because it writes a wrong value, but because it
    erases the "value unknown" marker.** #600, round 3 (HIGH-2). An empty amount snapshot was
    the only way to tell "filled by migration" from "actually signed"; the backfill wiped out
    both the log warning and the distinguishability itself — closing the window for correction
    with the very mechanism whose urgency it justified itself by. Emptiness is information.
    **Second-order consequence:** if you narrow the backfill source with a condition but do not
    narrow its check in the same patch, `RAISE EXCEPTION` will crash the migration step **in prod**.
    Narrowing the source and narrowing the check must be one patch.

71. **"0 surviving mutants" says nothing about the uncovered ones.** `check-mutation-tally.mjs`
    goes red only on `Survived > 0`; `NoCoverage` passes silently. Claimed coverage must be
    checked against the facts, not against the gate's verdict. Separately: Stryker has **no
    mutator for operators inside template strings**, so SQL fragments are structurally unprovable
    by this gate — only integration tests catch them, and `Integration Tests (Postgres)` is **not
    a required check** on `main` (see item 72).

    **Closed (2026-12-24).** mutation-gate-integration-specs.md states that `NoCoverage` is more serious than `Survived` and must be looked at; the integration check is now required.

72. **The only class of tests able to catch a regression in a SQL fragment lives in a
    non-required check.** `Integration Tests (Postgres)` is not among the required checks —
    a red integration run does not block merge. The owner's decision on making it
    required is open.

    **Closed (2026-12-24).** `Integration Tests (Postgres)` is in .github/required-checks.json and in the live branch protection of `main` (owner decision D-1).

73. **`resolveBase()` in the mutation gate picks the wrong base after `origin/main` is merged
    into a branch.** The merge-commit heuristic picks the developer's own pre-merge tip,
    and the entire task diff silently drops out of the check. The gate stays green.

74. **Successful delivery of a message to an agent does not mean the agent was working.**
    Recurrence: two agents resumed via `SendMessage` were dead yet reported "in progress";
    the owner caught it. The third time — the agent on #600 ended with the phrase "I'll wait for the notification",
    but the work had been done and pushed. Takeaway in both directions: **verify by fact** —
    new commits in the branch, a published review, `ListAgents`. Write context into the task file,
    don't keep it in a live agent: the file survives death.

75. **A mock that computes the expected result the same way the code does confirms
    any implementation.** What to check is not a match but a challenge: the test must go red on
    the previous version of the code. Demand proof (`git stash` + run), not assertions.

    **Closed (2026-12-24).** coder.md names the tautological test as an anti-pattern; the diagnosing-bugs skill also covers it.

76. **Choosing "to the start or to the end" for a whole group of rows is a sign the group should not exist.**
    #601: "undated first" reproduced the same regression at the opposite edge
    once the undated rows outnumbered the page size. The right solution is not an edge but a fallback
    sort key (`txDate ?? createdAt`) that puts the row on equal footing with the rest.

    **Closed (2026-12-24).** finance/sort.ts `compareTxByDate` uses `txDate ?? createdAt` as the sort key.

77. **A date-without-time is rendered in the operator's local time zone but sorted in UTC.** Found
    by the reviewer on #601 (MED, not a blocker). `dayOf()` in `finance/sort.ts` truncates to **UTC** days,
    while the "Date" column goes through `fmtDate()` (`finance/constants.ts`) — `toLocaleDateString`
    **without** `timeZone: 'UTC'`, i.e. in the browser's zone. The rationale for the round 2 fix
    was "truncate to the day the column shows" — when the zones diverge, this rationale
    stops being true.
    **No practical harm to the owner right now:** Kyiv is east of UTC, and UTC midnight for
    a date-without-time renders as the same day. **The real hidden defect is wider than sorting** —
    for any operator west of UTC, `fmtDate` will show a date-without-time as the **previous day**.
    The fix belongs in `fmtDate`, not `dayOf`: dates-without-time need an explicit `timeZone: 'UTC'`.
    **Not provable by tests:** the project environment is pinned to `TZ=UTC` (see the comment in
    `SettleSeniorPayoutDialog.tsx`), so the divergence physically cannot be reproduced
    in unit, E2E, or the mutation gate.

    **Closed (2026-12-24).** PR #1159: `fmtDate` was replaced by the shared `formatDate`, which uses `timeZone: 'UTC'` for date-only styles; the finance column uses `formatTxOrCreated`.

78. **A signed payout act and its own QR verification name different amounts in different currencies.**
    Found by security review on #600 (HIGH-3). The act has the aggregate over linked incomes (1000 USD),
    the public verification response has the payable in USDT (740 USDT). Not a hypothesis: reproducible by a test
    from the PR itself on one fixture. The defect is **pre-existing**, aggregated invoices in prod
    since 2026-06-02 (#80). Fixed in round 4 of the same PR: a single amount-resolution helper shared by
    signing and verification.

    **Closed (2026-12-24).** PR #600: Signing and verification share `resolvePayoutAggregateAmount`, and an amount snapshot is stored with the signature.

79. **The payout invoice amount is assembled blindly from rows in different currencies.** Surfaced
    while analysing item 78. `signInvoice` sums linked incomes via `parseFloat` **without regard
    to currency** and takes the currency of the first row — while the `SELECT` has **no `ORDER BY`**, so
    "first" is nondeterministic. As long as all incomes of one payout share a currency, it does not fire;
    as soon as they do not — the signed document contains a meaningless number, and which one depends on
    the planner.

    **Partly done (2026-12-24).** The linked incomes are now ordered by `createdAt, id`, so the currency is deterministic. **Left:** The sum in invoice-verify.service.ts is still a plain `parseFloat` sum across currencies (same work as item 83).

80. **`GET /api/invoices/verify/:id` is public and has no throttle of its own.** Noted while analysing
    MED-D on #600. While the load on the request is small, it is not a problem; any logic that adds
    DB queries to it must be tightly bounded by the row set.

81. **A flake in the unit run triggers on a FAST machine, not a slow one.**
    `resume-render-responsiveness.spec.ts` — `Math.max(...samples)`. `samples` is filled by
    a probe loop for the whole duration of the render: the faster the runner, the more probes get through, the
    likelier it is to hit the call-argument limit and get a stack overflow. That is,
    the usual intuition "flake = slow runner" points the opposite way here.
    **CLOSED** (#604, merged). A fold instead of a spread + a regression with 200,000 elements.
    The remaining five spread sites were checked by name and deliberately left: none
    shares the shape of the defect (accumulating samples for the whole duration of an operation) —
    monthly charts, incomes of a single group in a modal, a fixed array of length 8.

82. **The mutation gate does not see `*.integration.spec.ts` — and that makes whole endpoints invisible
    to it.** Confirmed twice in one day. On #603 an entire new endpoint showed "0 killed" in
    the log for exactly this reason: there was coverage, but integration coverage, and Stryker does not count it.
    Cured by a unit duplicate (rule `mutation-gate-integration-specs.md`), but the problem can be noticed only by
    reading the log — **the gate's verdict stays green**, because it goes red only on `Survived`.
    Combined with item 71 and item 72 it gives one conclusion: on SQL paths a green mutation gate means nothing,
    and the only check that means anything there is non-required.

    **Closed (2026-12-24).** mutation-gate-integration-specs.md states the lesson, and the integration check is now required.

83. **A payout act with mixed currencies prints a meaningless amount — even though the correct one
    is already computed.** Found while analysing HIGH-4 on #600. A batch with rows in different
    currencies is converted to USDT at NBU rates, and the result sits in `transactions.amount`.
    But the PDF gets a **blind sum of raw numbers** (`autoCreateForPayout`, a `parseFloat` reduce
    ignoring currency) with the currency of an arbitrary row. So a person ends up holding a legal document
    with a number that means nothing, although the system already knows a meaningful one.
    **Do not fix in #600:** what the act should show — the blind sum (as now), the converted
    total, or a breakdown by currency — is a product and legal decision, not a coder's. It needs the owner's
    verdict, possibly with a lawyer. Until then #600 must only **not make it worse**: the snapshot stores exactly
    what was printed, however defective it is.
    **Also (2026-12-25):** `autoCreateForPayout` reads the linked incomes without an `orderBy`, so the row whose
    currency goes on the act can differ between two runs.

84. **Mixed currencies in a batch are an intentional configuration, not an edge case.** Important to remember on any
    change to this path: the previous hard guard was removed **as a bug** —
    `transactions.service.ts`, "the previous hard guard blocked legitimate mixed-currency
    batches". Any decision to "just forbid mixed currencies" would be a reintroduction of the same
    bug.

    **Closed (2026-12-24).** Owner decision, nothing to do: mixed currencies stay allowed, and the helper does not refuse them (D-2).

85. **A rule duplicated in three places, with a comment "keep the copies in sync".**
    The payout invoice amount was computed independently in `autoCreateForPayout`, `signInvoice` and
    `verifyInvoice`; the third copy's comment directly asks the reader to sync it by hand
    ("signInvoice PAYOUT branch mirrors this exactly"). A request to the reader is not a mechanism.
    Eliminated in round 5 of #600 by collapsing to a single helper. Worth looking for the same wording
    elsewhere: "mirrors X exactly" in a comment is almost always a marker of a third copy.

    **Partly done (2026-12-24).** The three copies were collapsed into `resolvePayoutAggregateAmount`, and the cascade preview and write share `isCascadeAmountEdit`. **Left:** Search for other copies marked 'mirrors ... exactly', for example the comment in company-account-balance.ts.

86. **The same structural defect was found twice today in unrelated places: a number
    computed from two incomparable quantities.** In invoices — an act for 1000 USD versus a verification
    of 740 USDT (#600 HIGH-3). In the cascade — the share in USDT minus an accumulator stored **in the
    payment currency** (#603 HIGH-2): an obligation closed in hryvnia puts ≈2000 into the accumulator, and
    almost any edit declares the drop overpaid. The common form: **the currency is stored next to the
    value but does not enter the arithmetic**, and the currency warning is hung on top of the already computed number.
    Worth reviewing the remaining money paths for this same form:
    wherever there is an `amount` + `currency` pair, subtraction/comparison must either check
    currency equality or not produce a number at all.

    **Partly done (2026-12-24).** The cascade now compares currencies (`settledCurrencyMismatch`, `OBLIGATION_CURRENCY_MISMATCH`), and the company account has an off-currency spec. **Left:** The payout invoice sum (item 83) and a review of the remaining money paths.

87. **A property test can be blind by construction.** #603 HIGH-1: the generator derived
    `settledAmount` **from** the "obligation closed" flag, so the disputed combination
    "obligation `PENDING` + accumulator > 0" was never produced even once — and the "monotonicity
    invariant" under test was asserted only where it could not be violated. The same class as a mock
    confirming any implementation, only a level up: **the defect is not in the assertion but in the
    generator**. When reviewing property tests, look not at the asserts but at which combinations
    the input can produce at all.

88. **The `security-noted` label does not exist in the repository.** Reviewers try to apply it and cannot
    (`gh label list` — absent). Either create it or remove the mention from the agent instructions.

    **Closed (2026-12-24).** The `security-noted` label exists in the repository (`gh label list`), and security-reviewer.md uses it.

89. **A flag raised on only one branch asserts a falsehood on all the others.**
    #600 MED-G: `mixedCurrency` was set only on the legacy recalculation path, so for a normal
    signed invoice of a mixed batch the public response said `mixedCurrency: false` — denying
    mixedness in exactly the case the field was introduced for. The PR's own test
    pinned this (`false` for a 1000 USD + 500 EUR batch). The common form: **a boolean field does not distinguish
    "no" from "not determined"**, and the consumer reads it as "no". Cured by a nullable third
    state. Item 70 belongs here too: emptiness is information, and it must not be replaced by a confident "no".

    **Closed (2026-12-24).** PR #600: invoice-verify.service.ts types `mixedCurrency` as `boolean | null` and returns null on the snapshot path; invoice-signature-integrity.integration.spec.ts asserts it.

90. **Manual cleanup of `payout_requests` will break act signing.** Noted on #600 round 6.
    Currently unreachable (neither code nor manual migrations delete `payout_requests`), but the schema **itself**
    calls "future cleanup of payout_requests" realistic — `dropCascadeOrigin` was introduced in #443
    for that. With such a cleanup, the FK `ON DELETE SET NULL` (`schema.ts`) will null out
    `payoutRequestId`, and `signInvoice` will start failing with 409. If the cleanup is ever done —
    look here first.

91. **A guard may rest on an invariant that the next task of the same cascade removes.**
    #603 HIGH-2-residual, and this is the subtlest finding of the day. Comparing the currency to the literal `'USDT'`
    is correct today only because the row's currency is held unchanged by BIZ-18 — **the very guard
    that task 3 removes**. No test will catch this: a unit test will only prove that the literal
    is what it is, not that another package depends on it.
    **General rule:** when reviewing an assumption, ask not "is it true now" but "what exactly holds it
    up and is that part of the plan for the upcoming work". In a multi-task cascade, an invariant
    propping up someone else's code is an obligation both sides must know about.
    **An asymmetry worth remembering:** on the write side in this same codebase
    (`pending-settlement.service.ts`) they refuse **loudly** on an invariant that is unreachable today.
    The write side chose a loud refusal, the read side a silent assumption. Align to the write side.

92. **A "will go red when the literal changes" test is almost always self-deception.** A continuation of item 91: such
    a test proves the existence of the literal, not the dependence of a remote consumer on it.
    If module A's correctness depends on a value in module B, the thing to fix is the link (read B's
    value), not to add a watchdog test in B.

93. **An agent without `isolation=worktree` inherits the parent's worktree, not the one named in the task.**
    Caught on #603: the prompt specified a working directory, but the harness gave the agent the worktree of
    the calling session, and `git rev-parse --show-toplevel` returned the main checkout. The hook
    `pre:bash:cross-agent-blast` caught this and blocked edits to the "foreign" tree — so the
    protection worked as designed, but the task was worded so that the agent physically could not
    execute it as written.
    **Takeaway for dispatch:** if an agent must work in a specific existing worktree,
    stating it in the prompt text is **not enough** — either it does `git worktree add --detach`
    into its own scratch, or the task is built around a branch, not a directory. Side note: giving
    the absolute path of someone else's worktree in the prompt is an invitation to contamination, which the hook then
    catches.

    **Closed (2026-12-24).** agent-isolation.md rules 1, 3, 4 and 8 state it: dispatch with isolation, no shared directory in the prompt, own checkout through `git worktree add --detach`, toplevel check.

94. **`signInvoice` had not a single happy-path unit test — discovered in round seven of #600.**
    The function signs legal documents and moves money; all unit tests around it were
    on `SENIOR_INCOME` and threw an exception **before** the PAYOUT branch. The mutation gate was silent because
    it does not redden on uncovered branches (item 71), and the integration spec exercised PAYOUT only along
    the happy path and never reached the `throw` branches.
    **A lesson wider than one function:** "covered by tests" and "has at least one test that actually
    executes it" are different claims, and the second is worth checking separately on money paths.
    It is worth running an inventory: which other money-moving functions have no unit test
    that executes them.

    **Partly done (2026-12-24).** invoices.service.spec.ts now has PAYOUT happy-path and refusal unit tests. **Left:** The inventory of other money-moving functions without a unit test that executes them.

95. **The same "currency does not enter the arithmetic" defect moved into the display path — and its trigger
    is also task 3.** Found by security review on #603 round 3 (SR-M-1, not a blocker). `oldAmount`
    is taken from rows to which `bookCompanyObligations` stamps `currency: 'USDT'` as a literal,
    but the plan labels it `sourceCurrency`. `CascadeDerivativeSnapshot.currency` is loaded and never
    read; `pendingObligations.currency` does not reach the snapshot at all. Unreachable today —
    BIZ-18 forbids changing the currency of a paid row. **But BIZ-18 is one condition
    on `amount || currency || salaryMonth`**: if task 3 relaxes it wholesale rather than surgically
    for `amount`, the admin will see a USDT number labelled EUR. The second case of item 91 in a row, and both wait for
    the same wrong move in task 3.

    **Closed (2026-12-24).** edit-cascade.service.ts carries `obligation.currency` in the snapshot, and a mismatch refuses the edit (`OBLIGATION_CURRENCY_MISMATCH`, tested in cascade-apply.unit.spec.ts).

96. **A test can buy the gate's number instead of protection.** #603, LOW: the test on the
    `settledAmount > 0` boundary kills its mutant **only** with a negative source amount — an input
    that `.positive()` on the wire schema does not let through. In the real input domain `>= 0`
    is equivalent to `> 0`, i.e. the mutant is equivalent, and the test raises the gate's count while protecting
    nothing. An honest approach would have been a suppression with an equivalence argument. The form to recognise:
    **the test is green only on an input that is impossible in prod.**

## Owner's decisions 2026-08-23

**D-1 (closes item 72). `Integration Tests (Postgres)` made a required check on `main`.**
Applied via the branch protection API on 2026-08-23; the required checks are now
`Typecheck · Lint · Unit Tests` · `E2E Tests` · `Integration Tests (Postgres)`.

What was verified before applying, so as not to repeat the "renaming a job breaks merge" class:

- The check-run name was taken from a **real commit** (`ffb04fc0`), not derived from YAML:
  `Integration Tests (Postgres)`, without the workflow prefix. A required check is matched by name —
  renaming the job in `ci.yml` now blocks merging for the whole repository.
- The job **always runs**; the docs filter hangs on its _steps_ (`steps.scope.outputs.code`),
  not on the job itself. So the verdict always arrives, and a docs-only PR does not get stuck on
  "required check skipped". That was the main mechanical risk — it is not there.
- `enforce_admins` = `true` (was so before this change, not modified): the check cannot be bypassed, even by the owner.

A consequence to keep in mind: **a flake in an integration spec now blocks all merges**,
not just its own PR. The zero-tolerance for flakes from `feedback_zero_flaky_e2e` extends to
the integration run in full.

**D-2 (closes item 83/84). A payout act with mixed currencies prints ONE final currency.**
The owner's decision: not a breakdown by currency and not a blind sum — **one converted total**.
The system already knows the meaningful number: the batch is converted at NBU rates and the result sits in
`transactions.amount`; today the PDF instead gets a blind `parseFloat` reduce of raw numbers
with the currency of an arbitrary row (and a `SELECT` without `ORDER BY`, i.e. "arbitrary" literally).

Boundaries of the decision, so that it is not widened during implementation:

- **Forbidding mixed currencies in a batch is still NOT an option** (item 84): the previous hard guard
  was removed as a bug, it blocked legitimate batches. The decision is about what to **print**, not
  about what to **allow**.
- A lawyer was not involved: the owner decided directly. If the form of the act is ever
  challenged by a counterparty — this is the point to start from.
- It does not block task 3 of the cascade and is not part of it (AC5 item 10 — do not fix neighbouring things in passing).
  A separate task.

**D-3. Resume auto-submission — on pause, a change of approach is expected.**
The owner's decision 2026-08-23. A pause, **not** a cancellation: the code `apps/api/src/job-sourcing/**`
(DOU provider, filtering, html→markdown, source budgets, matching) stays in `main` and
works. What changes is the approach to how auto-submission is done going forward; which one is not stated.

How to apply this so that the pause does not dissolve on its own:

- Draft tasks on the topic in `.claude/tasks/` (`task-resume-per-vacancy`, `task-vacancy-matching`,
  `task-job-sourcing-slice1`, `task-resume-*`) **are not to be picked up** without a new explicit word
  from the owner — they were written for the previous approach, and cannot be reused blindly.
- Review findings on `job-sourcing` **are recorded as usual**: the pause is about new development, not
  about fixing defects. Security and prod outages do not fall under the pause.
- Before proposing anything on the topic — ask what the approach has become.

The priority at the time of the pause is the paid-transaction edit cascade (tasks 3, 5, then 3b).

## Found during review of #607 (2026-08-23)

**97. The session scratchpad is shared between agents, and a checkout under a generic name vanishes from under you.**

**Closed (2026-12-24).** agent-isolation.md rule 3 gives each agent its own scratch directory, and rule 4 asks for an own checkout name instead of `checkout`.
Noticed by the security-reviewer on #607. His first checkout `…/scratchpad/checkout` disappeared from disk
between two calls, and the same directory held other people's files (`pr-body.md`, `addendum.md`,
`tx-diff.patch`), created before his session started. So the scratchpad the agent considers
its own is not.

This is the same family as `agent-isolation.md` §3 (a shared working directory under a predictable name),
just one level down: the rule closed `/tmp/rev<PR>`, but not generic names **inside** the scratchpad.
`checkout` is exactly such a name: any reviewer who needs their own checkout will pick it, and §6 of the
`code-review-discipline` skill effectively suggests precisely that.

The reviewer worked around it by recreating it under the unique name `sr607-checkout`, and this did not affect his conclusions.
But the workaround rests on attentiveness, not mechanics — exactly what we try not to
leave in place. Fix in the rule: the checkout name is derived from the agent's identifier, just like the worktree path.

**98. A ledger term verified by arithmetic on positional sums does not verify set membership.**
Formulated by the security-reviewer on #607 and confirmed by finding SR-H-2. The unit test of the ninth
term feeds nine fixed numbers and asserts the exact total — it catches a sign, a missing
term, and summing the wrong column, but **cannot catch a wrong predicate**: which rows
end up in the SUM is decided by Postgres, and the mock never poses that question. The test nevertheless looks
exhaustive and is green.

The shape to recognize: **a test on an aggregate checks the aggregate's arithmetic, not the selection into it.**
Selection is provable only by an executable query against a real DB — that is, by an integration spec,
which the mutation gate does not see (item 82). So money terms need both halves, and the absence of the
second betrays itself in no way.

**R-4. The cascade order changes: task 3b goes BEFORE task 5.**
Owner's decision 2026-08-23, made after the cost of deferral changed.

What changed. In the first edition of the task, a top-up on a drop obligation was refused **at the moment of
the top-up** — i.e. the row simply waited for 3b, and everything else worked. Closing SR-M-3/SR-M-4
with the single law AC15 ("the cascade does not roll back what it will not be able to close") moved the refusal **to the moment
of the edit**: the cascade has no right to reopen an obligation that then cannot be closed, because
a reopened row claims a nonexistent debt to a person, and the only way out of that state
is editing data.

Consequence: **income whose drop share is already paid out is not editable until 3b.** This is an ordinary
scenario, not an edge case. So 3b stopped being a nice-to-have addition and became a condition of the feature's completeness.

New order: **3 → 3b → 5**. The UI ships when both branches (senior and drop) close through the
system, rather than with a screen that says "not allowed" in a normal scenario.

**99. E2E fixtures and `db:seed` diverge: a full local run is not reproducible.**

**Closed (2026-12-24).** E2E `SEED_EMAILS` / `SEED_ADMIN_EMAIL` in api-helpers/common.ts match the seed data; `admin@cheekycheese.dev` remains only in mock data.
Found by the coder on #607 round 2. All local E2E failures die at `dev-login` with
`HTTP 404 — User admin@cheekycheese.dev not found in DB`: these users exist nowhere in
`apps/api` (grepping the repository finds only the fixtures file itself), and `db:seed` creates different ones.

Shown, not asserted: swapping `apps/api/src` + `packages/shared/src` for `origin/main` gives
**exactly the same** number of failures as on the branch; `git diff origin/main -- apps/web apps/e2e apps/landing`
is empty. So it is a pre-existing gap, not a regression of the task.

Why this is not cosmetic: **E2E is green on CI**, because it has its own DB preparation steps.
So a developer running E2E locally before push (which is the requirement `feedback_e2e_before_push`)
gets redness unrelated to their change — and gets used to explaining it with the word
"pre-existing", exactly the phrase the zero-tolerance rule forbids without proof.
This has already led to a wrong report once: the coder declared the run green after reading a truncated
`tail -6` of the `line` reporter's output, where the total is visible but the list of failures is not.

AutoTest zone. Fix either via the seed (create the fixture users), or via the fixtures (use the ones
the seed actually creates). Incidentally: `tail` on the `line` reporter's output is a trap — the total is printed
after the list of failures.

**R-5. A top-up must come from the same payer, not just from the same pocket.**
Owner's decision 2026-08-23 on finding SR-M-5 (#607 round 2).

AC14 in the first edition compared the **funding source** — `COMPANY_ACCOUNT` versus `null`. Within
`ADMIN_PERSONAL` the source is the same for all admins (`null`), yet the flip
overwrites `senderId`, and personal balances (`adminBalances.sent`) sum the row's `amount` by
`senderId`. Result: admin A pays 260 → rollback → admin B tops up the remainder → **the whole row amount
is credited to B, and A looks like they did not pay**. The company account is not affected — hence MED — but
this is money between two partners with 50/50 shares, and the discrepancy is silent: it will surface nowhere until
the shares are reconciled by hand.

Rejected alternative: a "who contributed and how much" column modeled on `settled_currency`. More precise and
blocks nothing, but it is a separate task with a migration and a change to personal balances, and #607 should not
wait for it.

Accepted cost: if the first payment was made by one admin, that same admin must close the remainder — the other
gets an explicit refusal naming who paid. Reversible: drop the condition and add the column.

**100. Worktree provisioning is incomplete: without `apps/api/.env` and the throttle variables E2E does not start.**

**Closed (2026-12-24).** scripts/devops/provision-worktree.sh creates apps/api/.env with the relaxed throttle values, installs and builds web; the worktree-bootstrap.md runbook describes it.
Found by the coder on #607 round 3, cost them noticeable time — and will cost every next person.

The known provisioning fix consists of two steps (`pnpm install --frozen-lockfile` +
`pnpm --filter @crm/web build`), but they are not enough:

- a fresh worktree has no `apps/api/.env`, and the API **silently** fails on environment
  variable validation — the symptom looks like "the server did not come up", not "no config";
- CI sets `THROTTLE_RELAXED` / `THROTTLER_LIMIT`, they are absent locally — without them 68 specs fail
  with `HTTP 429` at `dev-login`, i.e. **redness unrelated to the change**.

Combines with item 99 (fixtures diverge from the seed) into one and the same effect: a developer
performing the mandatory "E2E locally before push" gets environment redness and gets used to
explaining it with the word "pre-existing" — exactly the phrase the zero-tolerance rule
forbids without proof.

Fix in provisioning, not in the instructions to agents: an instruction is a request to the reader, while
a missing file is mechanics. Minimum: copy `.env.example` → `apps/api/.env` and set the same throttle variables
that CI sets.

**101. BIZ-18 held up the correctness of four independent places, and none of them knew it.**
A generalization over the four HIGHs found on #607 across three review rounds. This is the most valuable takeaway about the
cascade, and it is bigger than the cascade itself.

The BIZ-18 guard ("the amount of a paid row is immutable") looked like a single business rule. In fact it was
**load-bearing** for four places, each of which would have been wrong without it, and none
of which referred to it:

| What lifting it woke up                                                          | Why it went unnoticed                                            |
| -------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Editing a row that **itself** is a settlement fact (`SENIOR_INCOME`)             | the flip zeroes `payoutRequestId`, guard 2 does not hold         |
| Overwriting `funding_source` by the next settle erases the term's compensation   | before top-ups a row was paid exactly once                       |
| The key `source_transaction_id = self` is wrong for the pre-July era             | the other predicates are empty for that population               |
| A race: a write without a status predicate (**pre-existing**, present on `main`) | without editing the amount of a `PAID` row the race has no price |

The fourth row is the most instructive: the defect **was already** in `main` and was harmless **only**
because BIZ-18 did not let anyone reach it. "Do not make it worse" is not enough for such a case:
the PR that lifts the guard is the activator, so it is the one that must fix it.

**A practical takeaway to apply to any guard removal.** The question "what breaks
if we remove it" is not about the guard itself, but about **everyone who silently stands on it**. They cannot be found by reading
the diff: they do not reference the guard, because they did not know they depended on it. They are found
only by the question "which statement stops being true" — and then by searching for the consumers
of that statement. Here: "the amount of a `PAID` row does not change" → who reads the amount of a `PAID` row →
the ledger terms, the accumulator, the origin predicates, the write races.

Related to item 91 (an invariant propping up someone else's code) — it is its mirror: there code depended on a guard
that was about to be removed; here the guard held four at once.

**102. Preview and apply read the row with DIFFERENT queries — the third "one state, two descriptions" pair in one file.**

**Partly done (2026-12-24).** Preview and write both feed the resolver from `loadCascadeSnapshot` and ask `isCascadeAmountEdit`. **Left:** The preview still makes a separate `fetchWritableTransactionOrThrow` read for visibility and payout refusals; the code documents this as accepted.
The coder's observation from #607 rounds 3-4, confirmed by two findings in a row.

`getEditCascadePreview` reads through `fetchWritableTransactionOrThrow`, `adminUpdateTransaction` —
through `loadCascadeSnapshot`. Discrepancies were caught **twice in two rounds** exactly at the junction of these
two reads: CR-M-1 (the preview returned `editable: true` where apply refused) and
SR-M-2 (the preview showed 100, the write saved 260).

The irony is that the whole AC4 construction — "one resolver, two wrappers" — was built precisely so that the preview
and the fact would not diverge. There really is one resolver. **But the inputs to it
are formed by two different queries**, and the guarantee "a pure function on the same input gives
the same output" holds exactly as long as the inputs coincide — and that is no longer a property
of the construction, but a coincidence that has to be maintained by hand.

Right now they give the same thing. This is the third pair of its kind in this file (see item 85 — a rule in
three copies with a request to sync them by hand).

**Fix as a separate task: reduce to a single read.** It is important not to fix "one discrepancy per
round" — each such fix looks like a closed finding and leaves the cause in place.

**103. No gate reads prose — and three findings in a row were precisely in prose.**

**Closed (2026-12-24).** report-prose-identifiers.mjs was built and measured in report mode; the recorded verdict is 55-60% false positives, too noisy for a gate.
The outcome of five review rounds of #607. A candidate for a mechanical layer, NOT a decision.

In rounds 3-5 three findings in a row turned out to have one shape — **a record asserts something that is not there**:

- references to a variable `priorSettled` not declared anywhere (six places, plus a seventh, found by the
  coder beyond the list: a name that exists in a different scope and means something else);
- a comment describing a **cancelled** implementation variant — the very one that bypassed the AC13
  boundary, and which in addition referred to an "explicit test" that did not exist;
- an escape hatch naming the wrong file — **twice in a row**, both times because the
  argument was carried over rather than re-checked.

All three survived both review and the mutation gate: **the gate mutates code, not prose**, and the reviewer
reads prose as an explanation, not as an assertion subject to verification. More dangerous than ordinary staleness —
the comment about the cancelled variant directly invited the next person to "restore consistency" and
bring the defect back.

**The coder's proposal:** check that every `` `identifier` `` in backticks inside a comment
resolves to an existing symbol. It would have caught the `priorSettled` finding entirely and the wrong
file one half-way, without touching judgments.

**Why this is a candidate, not a finished solution.** Before adding it, the noise has to be measured: backticks
hold snake_case column names, symbols from other packages, DB fields, library types, SQL fragments, and
just plain English words. A gate that makes noise on the harmless and stays silent on the dangerous is the very class
we have been cleaning out all month (see the argument in `review-findings-transfer.md` §"Mechanical check").
Order of action: first run the proposed rule over the repository **in report mode** and
look at the share of false positives; introduce it as a gate only if it is small.

**R-6. Cascade task 3 is merged (#607, 2026-08-23) on the owner's explicit "merge".**
Five review rounds, ~28 findings, **four HIGH** — all closed before merge, none reached the money.
Final verdicts on `cfa9529b`: `code-review: APPROVE (0)`, `spec-review: PASS (0)`,
`security-review: APPROVE (1 LOW, carried over)`. CI: 13 of 13, including `Integration Tests (Postgres)`,
which became required today.

The rationale for merging before manual acceptance — **the function is unreachable from the interface**: the PR does not touch
`apps/web` with a single file, the current client does not send `cascadeVersion` and does not call the preview
(verified by grep). For the user only the refusal text changed: editing the amount of a paid
row was rejected before and is rejected now. Full manual acceptance — on task 5, before
the screen makes the mechanics reachable. Owner's decision.

**Left over from the review, deliberately set aside (not forgotten):**

- preview and write read the row with different queries — item 102, a separate task;
- the classification of an edit is smeared across five `const`s — readability, belongs to the tasks of the series;
- the label `SR-L-2` in the task file was used for two different findings — an identifier must be
  a unique address; separated during transfer (the order of 3b and "two reads" are different items).

**Next by the owner's decision: 3 → 3b → 5.** 3b (top-up on a drop obligation) is a condition
of completeness, not an add-on: until it exists, income with an already paid-out drop share is not editable.

**104. Two worktrees on one branch: another checkout shows a "staged rollback" that nobody made.**

**Closed (2026-12-24).** cross_agent_blast_analyzer.py refuses this with `SHARED-BRANCH-REF`; cross-agent-hooks-smoke.sh tests it and hook-gates.md lists it.
Found and **first diagnosed wrongly** on 2026-08-23. The corrected version is this one.

What was observed: in the owner's main checkout `git status --porcelain apps/ packages/` showed 18
files in the index — deletions of the cascade specs, of the addendum, a return of `transactions.service.ts` to its
pre-merge form, **−8718 lines**. It looked like classic MAIN contamination (FM-2), and that is how I
recorded it in the first edition of this item. **That was wrong.**

The actual mechanism, reconstructed from the facts:

1. The main checkout was on branch `main`, but its index and files remained at the **pre-merge**
   `0e43ce41` — nobody updated it after the merge of #607 (it is the owner's checkout, it simply sat there).
2. The orchestrator synced with `main` **in its own worktree** with the command
   `git checkout -B main origin/main`. **Git allows two worktrees to hold one branch with the
   forcing `-B`** — a plain `checkout main` it would have rejected, `-B` went through.
3. The branch pointer moved forward. The main checkout's HEAD moved with it, because the ref is shared,
   while the index and files are not: git does not touch the working trees of other worktrees.
4. `git status` honestly showed the difference between the new HEAD and the old index. Nobody wrote anything.

Evidence distinguishing this from real contamination: the index is **byte for byte** equal to the pre-merge state
(`git diff --cached <pre-merge-sha>` is empty), there are no unstaged edits at all, own work is zero.
Real contamination looks different — there are someone's edits, not an even rollback to a commit.

**Practical takeaways:**

- **`git checkout -B <branch>` in a worktree is a silent hijacking of the branch from another checkout.**
  A plain `checkout` protects ("already checked out at …"), `-B` removes that protection. To sync with
  the remote state in your own worktree you need a detached head (`git checkout --detach origin/main`) or
  your own branch, not a shared one.
- **A diagnosis of "looks like a known failure" is not a diagnosis.** The first edition of this item
  named the FM-2 mechanism as the culprit and proposed adding a hook for it. The hook would have caught what
  did not happen, and would not have touched the real cause at all — i.e. it would have cost the trust in the whole hook infrastructure for
  a false target.
- The owner should know: **the main checkout can lag behind `origin/main` for months**, and this is
  fine exactly until someone moves the branch under it.

**105. Fixing one review axis can reproduce a defect of another axis in a new place.**
Found on #611 (cascade task 5), round 2. The most instructive case of the whole cascade.

Round 1 produced two independent findings: `SR-H-1` — preview and submit diverge in the debounce
window; `COPY-H-1` — the note «Сохранить нельзя, пока не устранены проблемы» demands eliminating
something the operator cannot eliminate.

Both were fixed correctly. But the `SR-H-1` fix **widened the blocking condition** (`cascadeSaveBlocked`
now includes `previewIsRecomputing`), and the text from `COPY-H-1` was shown precisely by that
condition — and moved along with it into two ordinary happy-path states: while the first
request is in flight and in the debounce window after each keystroke. The operator started seeing both
«Пересчитываем…» and «сумму не пересчитать, нужно ручное решение» at once.

That is, the defect that the text was written to eliminate came back — in a new place and more often than it was.

**Why neither the coder nor the four other axes caught it.** Each axis looks at its own slice: code —
correctness of expressions, security — money, spec — conformance to the task, fidelity — pixels. The text
and **the condition of its display** belong to different axes, and the link between them is not visible from any one
of them alone. It was caught by the `copy-reviewer` on the repeat pass, because it read the already changed code, not
only its own earlier findings.

**Practical takeaways:**

- **A repeat review must look not only at "are my findings closed" but also at "has what they relied on
  shifted".** An axis that checks only its own list will miss exactly this class.
- **The formulation "the text is correct" is incomplete.** The correctness of a message is a function of the text AND of the
  set of states in which it is shown. The second is changed by other people's edits.
- Instead of arguing, the reviewer provided a **falsifiable check** — one line in an existing test,
  red on the current code. It is cheaper than a debate and does not require the parties' agreement.

**106. A finding addressed to a file outside the executor's zone is lost if left in the PR body.**

**Closed (2026-12-24).** CONTEXT.md, article Settlement, allows 'paid out' for an amount that reached the recipient; review-findings-transfer.md requires a deferred item to name an owning backlog item.
Same PR, `COPY-L-2`. The fix is addressed to `CONTEXT.md` (architect's zone), the coder refused to fix
one rule by violating zone-of-write — the right move. But the PR body collapses into the commit message,
and nobody looks for a glossary there.

The content of the finding, formulated as behavior (per `doc-durability`, without coordinates): **in the article
«Расчёт» the dictionary must allow the word "paid out" in the sense of an amount actually gone to the
recipient; the ban concerns calling the settle process itself a payout.** Without this the next
reviewer will raise the same thing again — which has already happened twice on this cascade with different
wording.

**Mechanics, not discipline:** a finding outside the executor's zone must go to the backlog, carried by whoever
assembles the aggregate, at the moment the refusal is accepted — and not stay in the PR body "for memory".

**107. A click before the debounce fires goes out without a token — the benign half of the same window.**
**CLOSED 2026-08-25 (#613): the rule was extracted into a pure function and is also computed from the live
value of the field — the button is inactive while there is no preview, instead of active with a subsequent refusal.**
Found by security-review on #611 round 2 (SR-L-4, LOW), measured by probe P6, not inferred.

After the SR-H-1 fix, submitting an unseen plan is impossible. But if the operator manages to press
«Сохранить» **before** the first debounce fires, the request goes out without `cascadeVersion` at all, and the
server bounces it with 400 and the text «откройте предпросмотр» — although there is no preview panel
on screen yet and nothing to open.

Fail-closed, lives ~400 ms, gives no wrong application — hence LOW and outside #611. But the refusal
text at that moment again instructs an action the operator cannot perform: the same
class as #610 and COPY-H-1, the third time in one module.

Fixed by the same device as the rest of the window: while there is no preview, the button is inactive, not
active with a subsequent refusal.

**108. A bookkeeping error during finding transfer: one axis's finding was attributed to another.**

**Closed (2026-12-24).** review-findings-transfer.md requires stable identifiers `<ROLE>-<SEV>-<N>` with one prefix per review axis.
The orchestrator (me) passed to the coder the finding "`CascadeDerivativePlan` does not carry the recipient for
`DROP_PENDING_PAYOUT`" as having come from the security axis. In fact it is from §14 of the designer's spec.
The security-reviewer noticed this on the repeat pass and checked his list: his six were different.

Why this is dangerous: the `review-findings-transfer` rule rests on **arithmetic** — the number of
identifiers in the `Findings:` of each axis must match the number of lines in the executor's report.
Attributing a finding to another axis breaks exactly that check: one axis gets an extra line, another
a shortfall, and both look like an executor error.

Takeaway: when transferring, specify the **source** of the finding (axis + identifier), rather than retelling it
in your own words with a reference "seems to be from there". If the source is not obvious — ask the axis, do not
guess. It was caught only because the reviewer on the repeat pass checked his own list
instead of accepting my wording.

**109. `db:seed` truncates 24 tables but not `company_account` — the balance accumulates between runs.**

**Partly done (2026-12-24).** seed/users.ts names `company_account` explicitly in the TRUNCATE list. **Left:** The real cause of the local E2E redness was never established, as the entry itself says.
Found by the coder on #611 round 4, explains the systematic redness of local E2E.

The observation it came out of: shard 1 at the start of the session was fully green, by the end it gave
46 failures — **and it is not the branch** (on `main` at the same moment 47). The cause is not in the code but in the rig:
the seed does not zero the company account, so the balance grows from run to run, and the DROP specs start
failing on their own.

Combines with items 99 (fixtures diverge from the seed) and 100 (provisioning is incomplete) into one thing:
**local E2E is currently not an observation instrument but a ritual.** To tell a regression from background,
you have to run both sides every time and compare the sets of `file:line` — which the coders on this
cascade did, but that is protection by discipline, not by mechanics.

**FIXED 2026-08-25 — the claimed mechanism is wrong, the cause of the redness remains unknown.**
The coder checked the claim before fixing and refuted it: `company_account` **is already
zeroed** by the seed — as a side effect of `TRUNCATE ... CASCADE` on `users`, because there is
a foreign key to it (`updated_by`). Shown by two seed cycles with an operation that debits the account:
the balance returns to zero both before and after the change. The same implicit protection covers several more
tables not named in the list.

So the explanation "the balance accumulates between runs" **is not the cause** of the observed
E2E redness (46 failures versus 47 on clean `main`). **The real cause has not been found** — it
is still open, and it must be looked for anew, not considered closed by this item.

How this entry came about: the diagnosis came from the coder's report on #611 and was carried into the backlog
**without verification**. Exactly the class we have been catching all month — a confident assertion where there
was no check. It should have been recorded as "there is redness, the cause is not established".

The seed change was made nonetheless and is justified differently: today's protection is **accidental** — it rests
on an unrelated foreign key and will quietly disappear when `company_account` is refactored, resurrecting exactly the
risk the original item feared. An explicit line in the truncation list makes the protection intentional.

Incidentally, from the same report: unit runs on the owner's machine give ~1 sporadic failure per
run under load (three different tests in three runs, including a run on clean `main`) — i.e.
this is CPU starvation from parallel agents, not a code flake. Worth remembering when reading reports.

**110. The new error banner prints the server message as is — English appeared on a money screen.**
**CLOSED 2026-08-25 (#613): fixed in the shared resolver, not in the panel. It turned out to be deeper than the
wording — the resolver trusted any response message as an explanation, while the server puts
boilerplate phrases there for unhandled exceptions. Such phrases are now treated as "did not explain".**
Found by security-review on #611 round 4 (SR-L-5, LOW), measured.

After UX-6 the preview panel shows a banner on a status error — a new surface that
did not exist before. The banner renders the server response's `message` without translation, so on a 500
`Internal server error` is visible, on a 403 — `Forbidden`.

There is no leak of internals (verified: the raw message goes only to telemetry), but `russian-language.md` is violated:
the entire project UI is Russian, and this screen shows money. Fix in the shared
message resolver, not in the panel — otherwise the next surface will repeat it.

**111. The compiled `@crm/shared` survives a branch switch — and forges the "proof by red".**
**CLOSED 2026-08-25 (#613) from two sides: `tsconfig.base.json` entered the build system's hash;
the alias to sources in tests became unconditional (landing did not have it at all); the package
build precedes the type check. The variant via `pre*` scripts was checked and rejected — in our version of
pnpm they are silently not run by default.**
Found while reconciling the agents' measurements on the cascade (2026-08-23/24); the mechanism was verified, and an incident
with a wrong conclusion did not happen only because the agents compared sets of failing tests.

`@crm/shared` is resolved by consumers **through `dist/`** (the package's `main`/`exports` field), `dist/`
is in `.gitignore`, and the build is a separate step. `git checkout` of another branch **does not rebuild
the package**: what stays on disk is the compiled code of the branch where `build` was last run.

Why this is more dangerous than ordinary staleness. Our main verification device is "show that the test goes red
on the version of the code without the fix": the agent switches to `main`, runs the test, sees red, and concludes
"the defect is pre-existing". If `dist` meanwhile holds the feature-branch build, the red was produced by **its
own code**, and the conclusion comes out exactly opposite to the truth. That is, the mechanism hits not convenience
but the instrument by which we tell a regression from background.

The symptom by which it is recognized: the run result does not change when switching branches although the diff
between them touches `packages/shared`. Or the opposite — it changes where by the diff it should not.

Condition for checking that the finding is still alive: `packages/shared/package.json` still points
consumers at `dist`, and `dist` stays outside git. While both hold, the trap is in place.

Fix not by discipline ("do not forget to rebuild") but by mechanics: rebuilding `@crm/shared` as a
precondition of a run that may import it. Discipline has already been tested here and does not hold:
the instruction about rebuilding exists, and we caught this by comparing sets of `file:line`, not by memory.

**112. A number in a long-lived record without a handle for re-checking (§15 of the preview spec).** — CLOSED
Found by copy-review on #611 round 7 (COPY-L-8, LOW). Closed 2026-08-25: the text of the failing
assertion was added to §15, so the claim about four tests is now re-checkable without repeating the experiment.

`docs/design/cascade-preview.md` §15 asserts that the naive edit "breaks four
pre-existing tests — one in `@crm/shared`, three in `@crm/api`". The number is there, **the handle is not**:
a reader three months from now cannot re-check the claim without repeating the entire experiment.

In the code comment next to it the handle **already exists** — the text of the failing assertion is quoted there. The long-
lived record is §15, not the comment, so the verifiable detail must live in it (or §15
must explicitly point to that place).

This is a special case of the general rule: `doc-durability` requires a long-lived record to carry the **verification
condition**, not only the conclusion. A number without a way to re-check it is a conclusion without a condition.

**113. From the outside it is impossible to tell which commit is running in prod.**
**CLOSED 2026-08-25 (#613): a build fingerprint in the liveness-check response + passing it during
image build from the same version source that already goes into the frontend. The check on prod
to be done in fact after deploy.**
Found during acceptance of the cascade on 2026-08-25: it was necessary to prove that prod had been updated — and it turned out
that this can be proven only for the frontend.

`/api/health` returns `{status, timestamp}` and **not a word about the version**. There is no public introspection
(swagger / openapi). Logging in is impossible: prod is SSO only.

**FIXED 2026-08-25 (finding of security-review SR-M-2).** The first edition claimed that
finance routes answer `404` to an unauthorized caller — the same code as for a nonexistent path — and
that therefore the probe "is the endpoint there" distinguishes nothing. **This is wrong, and wrong through my
mistake:** I tried the path `/api/finance/transactions`, which **does not exist**, and got `404`
precisely because of that. The real path returns `401`.

The probe distinguishes perfectly well: an existing protected route → `401`, a nonexistent one → `404`.
Re-checked on both cascade endpoints — the edit preview and the edit apply both answer `401`
(apply — with method `PATCH`; on `GET` it naturally gives `404`, and that is also easy to mistake for
a missing route). That is, **the presence of the server half on prod is verifiable from outside**, and on this
cascade it was verified.

The item nevertheless **remains open**, but for a narrower reason: the presence of a route proves
"a version in which this route exists is deployed", not "this very commit is deployed". For the second
a build fingerprint is still needed.

Outcome: the frontend is verified in fact (the bundle hashes changed, the served code contains strings of the new
feature), **while the server half is verified only by trusting the green deploy step.** That is exactly the support
that has already failed once: the build was green while prod was not updated for four days, and it was noticed
not by a gate.

Cheap to fix: `/api/health` returns a short build fingerprint (commit and time). Then checking
prod becomes one command instead of reasoning, and works the same for both halves.

Careful with the form: the fingerprint must not turn into a hint for an attacker beyond what is already
visible in the public repository — the commit is enough, the stack and paths are not needed.

**114. An empty string is not absence: two defects of one shape, both caught only by running the image.**
Found by the coder while closing item 113 (2026-08-25). Both fixed there; the value is in the shape, not in
the lines themselves.

The build fingerprint is read from environment variables set during the image build. Going along this
path, the coder hit two independent places where an **empty string passed itself off as a value**:

1. **Declaring a build argument with an empty default value** bakes into the image a
   **present** variable with the value `''`. A validation schema marking the field as
   optional does not catch this — **the key is there**. Result: the container went into a restart loop
   at startup. Fixed by the same device already applied in the project to another optional numeric
   parameter: preprocessing "empty/whitespace string → absent".
2. **The configuration reader, on `undefined` in the validated config, falls back to the raw
   environment** (verified by reading the library sources, not the documentation). The same empty string
   reached the controller a second time, and the safety net via nullish coalescing **did not catch it**:
   `''` is not nullish. Fixed with a plain "or".

The common shape: **two different layers agreed that an empty string is a value**, and both standard
protections (optionality in the schema, nullish coalescing) by construction let it through. This is the same
class as item 70 (filling a column erases the "unknown" marker): the marker of absence
is destroyed, and then the system confidently works with emptiness as with data.

**Why it was caught.** Unit tests passed. Both defects showed up only when the coder **built
a real image and brought up the container**. The mutation gate was passed too — and said nothing as well.
Checking the build fingerprint without building the image means checking everything except what you are fixing.

**115. Two client conditions keep two text branches dead, and nothing links them.**
Found by manual QA during cascade acceptance (QA-LOW-1, 2026-08-25), clarified on a direct question.

The cascade preview panel can show six refusal reasons. Two of them — about the row belonging to the
payout family and about the link with a payout request — are **unreachable from the interface**: no live
scenario leads to them.

The unreachability rests on **two independent conditions in the client**: one hides the edit button itself,
the other, inside the dialog, replaces the whole editable block with static text, so that the amount
field is not rendered and the preview request cannot go out in principle. Verified that there is
exactly one entry into the dialog.

**Why this is recorded although there is no defect.** The server today already **unconditionally and correctly** returns
both reasons — verified by direct calls bypassing the client. That is, the branches are not dead code but a
**sleeping contract**: break either of the two client conditions — and they come alive instantly, without
a single change on the server.

At the same time **no assert, no test, no shared symbol links** the two conditions either to each other or to the
server list of refusals. The match today is manual, not structural — the same family as BIZ-18 (five review rounds went on
four independent places silently standing on one guard,
and none of them referred to it).

What is worth doing: a regression test binding the client conditions to the server list of
reasons — so that a divergence shows up as red, rather than being discovered by a live pass. AutoTest
zone.

**116. The cascade preview network error was not announced by a screen reader.** — CLOSED
Found by manual QA during cascade acceptance (QA-MED-1, MED, WCAG 4.1.3), 2026-08-25, fixed in #613.

A sighted user saw the red banner and the «Повторить» button; the live-region area meanwhile
stayed empty, so the screen reader announced **nothing** — the screen silently stopped doing
what it promised.

Recorded retroactively on a remark from spec-review (SPEC-M-2): the fix arrived in the PR from a live
QA pass, not from the backlog, and therefore was not tied to any item. A finding that got into the
diff bypassing the record is no different from a finding that was forgotten — the same channel that
`review-findings-transfer.md` fixes, only from the acceptance side, not the review side.

**117. The `apps/api` tests and the `apps/api` build now read different slices — this is intentional.**

**Closed (2026-12-24).** Recorded decision, nothing to do.
Found by code-review on #613 (CR-M-4, MED). Recorded **not as a defect but as a decision**, so that
the next person does not reopen it as a bug.

When closing item 111, we made the alias to sources in tests unconditional. As a side effect this means that `apps/api`
units read the **sources** of the shared package, while the build of the same application reads its **built**
output. Formally a discrepancy.

**Why the trade is right** (verified by the reviewer, not assumed): CI brings up the API for end-to-end
tests only **after** the build and runs them against the real built code. So there are three layers:
units on sources — honest logic; the build — catches compilation breakage; end-to-end on the built output —
integration. **Before the change both test layers read the same, possibly stale, built
code and could lie in the same way** — that was the essence of item 111. After the change they read two different
slices, each honest.

The residual risk is named honestly: the compiler and the test bundler may diverge in semantics on the same
sources. Possible by construction; in the shared package there are validation schemas and pure functions,
without constructs where such a divergence is known. The reviewer looked and did not find any.

**118. A finding slipped past the control line — and this refines the rule, not refutes it.**

**Closed (2026-12-24).** docs/architecture/rules-rationale/review-findings-transfer.md states 'number as you write' for this case.
Observation on #613 (2026-08-25).

`review-findings-transfer.md` requires numbering findings and ending a review with the line
`Findings: … (N)`. On #613 the line was there — and still **did not match the body**: the reviewer numbered
the findings inside the "non-critical remarks" section, while one more lay separately, in a prose
section the numbering step did not reach. The cause is mechanical, not carelessness.

**It was caught by arithmetic** — the check "how many identifiers in the line versus how many findings in
the body", which the rule prescribes. That is, the case **confirms** the value of the check, and
does not call for its replacement by a machine gate: the rule itself names as the condition for a gate "a repeated loss
**in the presence of** a control line, i.e. proof that the arithmetic is not being done". Here
the arithmetic was done, and it worked.

A refinement worth making in the rule at its next edit: **number findings as they are
written, not by section** — the loss occurred exactly at the section boundary, where "numbered the section"
imperceptibly replaced "numbered every finding".

**119. The documented rollback does not roll back — it rebuilds `main` and overwrites what is being rolled back to.**

**Closed (2026-12-24).** deploy.yml with `image_tag` skips build and publish and verifies that the rollback image exists in GHCR; the deployment.md runbook describes it.
Found by security-review on #613 round 2 (SR-H-2). The mechanics were verified, **the defect itself is not fixed by this
PR** — it is older and bigger.

The runbook describes rollback as a manual run of the deploy with the tag of an old revision. In fact:

- the build job has no run condition, and the checkout goes **without specifying a revision** → the
  fresh tip of the main branch is taken;
- the image built from it is published **under the requested old tag**, i.e. it **overwrites
  the real image of that revision**.

Outcome: the rollback (a) does not return the old code and (b) **destroys the target of the rollback**. And it does so
silently, at the moment of an outage, when prod is already being watched by four eyes.

**Why this is recorded separately and not fixed along the way.** The fix changes the semantics of the
**only** path to prod to which the owner has no SSH access: a broken deploy
is fixed only by a new deploy run. This is not done inside a fix round for other people's findings.

**What was done instead of a fix: the defect was made visible.** The build fingerprint now takes the hash of the
**actual checkout**, not of the requested tag — so after a rollback it will honestly show
the tip of the main branch and **itself reveal** that the rollback did not happen. The difference between "fix" and
"make visible" here is deliberate.

**How to fix it for real** (as a separate task, with a trial run): a rollback by its meaning is **not a build**.
A run with an explicit tag must deploy an **already existing** image, not build a new one. Or,
if a build is still needed, the checkout must take the requested revision, and the publish must not overwrite
someone else's tag.

Related: the wording "redeploy a previously built image" appeared in a comment and was
**false from the moment it was written** — the same class as the finding about the wrong comment on
response codes. A prose assertion diverged from behavior, and it was noticed only by the one who went to
check the behavior.

**120. An allow-list for the appearance of a new secret substitution in build arguments.**

**Closed (2026-12-24).** ci.yml runs check-build-arg-secrets.py with build-arg-secrets.allowlist.
Proposed by security-review on #613 round 2 (SR-M-3, after the accepted rejection of the text guard).

The rejection of a mechanical check was justified by the fact that a **value** classifier will not distinguish
a public value kept in secrets for convenience from a real secret, and will make noise on
legitimate lines. The argument is valid — but it refutes only the value classifier.

It **does not refute** a check of a different kind: a list of known substitutions in the block of build arguments
that goes red exactly when a **new** one appears. Such a form has no false positives
by construction: it fires once, on the addition of a line, and demands not "prove it is not a secret"
but "add it to the list deliberately". The form is already applied in the repository for checking the wiring
of prod migrations.

Not done in #613: it is a new check, not a fix for a finding, and introducing it inside somebody else's
fix round would be an expansion of scope.

**121. The mutation gate blames code where it itself ran not a single test (web).**

**Closed (2026-12-24).** The web vitest.config.ts uses `findMonorepoRoot`, and lib/mutation-classify.mjs marks a survivor with zero tests run as `tool-failure`.
**CAUSE REVISED 2026-08-25, THE SAME DAY. The plugin is not to blame, our arithmetic is.**
The first edition below attributed the defect to a known plugin bug and referred to its documentation.
The diagnosis was plausible and **wrong**.

The real cause: the test configs computed the repository root **by a fixed climb of two
levels** from their own location. The tool copies the package two levels deeper and reloads
the same config from there — the fixed climb lands on the package itself, and the alias to the shared package
points to a nonexistent path. Next to it, meanwhile, lay an already written but **not wired in**
helper that finds the root by walking upward and does not depend on depth.

**And we activated this ourselves** — with item 111: by making the alias unconditional, we woke a defect
that had until then slept behind the condition "only in the working tree".

Proof that the diagnosis was replaced, by the numbers: after fixing the root computation the web package went from
33 "unevaluated mutants" (zero tests run) to **17 honest survivors**. If the cause
had been a plugin bug, fixing the paths would have changed nothing.

What from the first edition **remains true**: the failure mode was false redness, not false
green; and the gate's ability to tell a tool failure from a surviving mutant is a value in its own right,
and it is still needed. Only the attribution of the cause was wrong.

_Below is the first edition, preserved as a trace of the reasoning._

Diagnosed by DevOps on 2026-08-25 while analyzing the block on #613. The cause is a **plugin bug**, not our
code and not this branch.

**Mechanism.** The "run only related tests" setting is on by default and is applied
**twice**: correctly on the exploratory run and **again on each mutant** — but there already with a
single file. For web the second, narrow pass finds **no** tests at all. And the result
"zero tests run" turns into the verdict **"survived"**, because among zero tests there are no
failed ones, — while the non-empty coverage map from the exploration prevents marking the mutant as uncovered.

The sign in the Stryker report is verbatim: **"0.00 tests run per mutant"**. Precisely this phrase
describes the symptom in the tool's own documentation, where the only solution offered is to
disable the mentioned setting.

**The failure mode is false REDNESS, not false green.** The gate blames code that the tests
in fact cover and kill; it cannot let bad code pass this way. This is important: the first reaction
("so its past green verdicts meant nothing") is **wrong**.

**Not introduced by the cascade.** The gate code on the main branch is identical; the defect has lived since the gate was created
and until now had not shown itself so clearly. On a control diff in another package the gate worked
normally — i.e. the defect is specific to web's complex module graph, not general.

**The official fix was checked and is unsuitable as is.** Disabling the setting mechanically removes
the cause, but: the exploratory run grows almost threefold; a **separate** structural defect surfaces — the tool's
sandbox sees only the package directory and does not see the monorepo root, because of which
the meta-test importing the root config fails; and after working around that **not a single
mutant completes** within the allotted time, presumably because mutants under markup conditions require
a full environment reload for each.

**Related, same class:** the same sandbox blindness reproduces for the server package and is
heavier there — the shared package does not resolve inside the sandbox at all, and any diff that reaches
the load of the root module fails.

**What to do — the owner's decision.** Options: (a) teach the gate to tell "the run executed no
tests" from "the mutant survived" and report it as a tool failure — honest, cheap, but web
temporarily remains without a mutation gate; (b) raise the budget and deal with the cost; (c)
leave as is and work around by hand — the worst, because it breeds workarounds.

**122. The nightly mutation run does not separate a tool failure from a surviving mutant.**

**Closed (2026-12-24).** mutation-nightly.yml runs check-mutation-tally.mjs, which imports the shared `classifyMutant` and counts tool failures apart.
Found by DevOps while fixing the gate's reporting (2026-08-25). **Deliberately not fixed** — the shape of the task is
different, fixing it silently would have been worse.

Item 121 taught the gate on push to tell "the run executed no tests" (a tool failure) from
"the mutant survived" (the code's fault). The nightly run, which opens an issue about surviving mutants, reads the
verdict **directly from the raw report** and does not share this reclassification.

So at night the same unevaluated mutants will still be counted as survivors. **The coverage there is wider**
(the night sweeps the whole package, not the changed files), so the discrepancy will be larger, not
smaller.

Why it was not done right away: the nightly path aggregates uploaded artifacts of several runs, i.e.
this is not the same fix in another place but a different task. Merging them into one code path is the right goal,
but it requires a decision on where the shared report-reading logic lives.

Until then: **an issue about surviving mutants opened at night for the web package should be re-checked** —
some lines there may be not the code's fault but a tool failure. The sign is the same: zero
executed tests for the mutant.

**123. A mutant suppression above a chained call is silently applied to the wrong node.**

**Partly done (2026-12-24).** check-mutation-suppressions.mjs now warns about chained-call suppressions (report only), and coder/lessons.md states the lesson. **Left:** 7 flagged suppressions remain, for example in LanguageSection.tsx and meeting-recorder.ts (script run on the working tree, not on origin/main).
Found by the coder while closing survivors on #613 (2026-08-25). Worked around in one place, **the class was not
checked across the repository**.

A suppression directive is bound to a node by the **start of the owner node**. For a chained call the start
is the first link of the chain, not the line above which the directive was written. So a suppression
placed above a specific link is applied **to a different one** — silently, with no error and no
warning.

Practical outcome: the author thinks they suppressed the mutant in link X with an explanation why; in fact
the mutant at the start of the chain is suppressed, while X stays alive (or the other way round — too much is suppressed, and we
stopped checking what we thought we were checking).

Worked around by extracting the value into a separate constant, the mechanism is documented nearby.

**What is not done:** the repository has **128 suppressions**, and the existing check of their correctness
(`check-mutation-suppressions.mjs`) looks only at whether the suppression is line-level and has a reason — it
**does not check whether it bound to the right node**. How many of the 128 stand above chained calls
and therefore mean something other than what is written — unknown.

The same class as the other findings of this day: the mechanism accepts a record and does something other than what
it says, without reporting it. Check by running, not by reading: remove the suppression, make sure
the mutant appears exactly where expected.

**124. A guard that compares a mirror with a mirror is green when diverging from the truth.**
Found by security-review on #615 round 4 (SR-M-5). Fixed there; the value is in the shape.

We introduced a check that two manual lists of the same files agree **with each other**. It
showed "no discrepancies" — while **both lists missed the same two files**,
which have existed in the pipeline since the start of August.

The reviewer's wording is more precise than any retelling: **of the two duties recorded in the comment,
the second was mechanized; the first had already not held by the time of mechanization.**

A generalization applicable to any guard: **comparing a copy with a copy is not a check.** It becomes a check
only when one of the sides is derived from a source rather than maintained by hand. Here
the source turned out to be a syntactic marker in the pipeline itself (whether a step has a condition),
and it was enough — semantics did not have to be derived.

How to tell that a guard is of this class: ask **what it compares**. If a human writes both sides, the guard proves only
that the human wrote the same thing twice.

**125. In the deploy pipeline an edit breaks not where it is written but in the neighborhood and the order.**
An observation from #615: five review rounds, three HIGH, six MED — and **not one finding could
be obtained by reading the diff**.

Where they lived: in the schedule of another trigger (the rollback cancels itself on the next scheduled
run); in a neighboring job that the edit did not touch (it pulled files from the fresh tip, because of
which a code rollback would have produced old code on a new schema); in the order of steps inside one job (the failure
happened after half of the files had already gone to the server); in the shape of a command's output (an empty
response with a successful exit code went into the "nothing to check" branch).

The cause is in the nature of the subject: **a deploy is not a function but a graph of jobs with shared side effects
on a live machine.** The question "is this edit correct" systematically does not work on it: the harm comes not
from the branch but from the neighborhood.

A working replacement for the question that has proven itself: **"what has now become possible".** Twice in a row
the answer to it produced the best part of the executor's report — including a finding named **against
itself** (that the new check had become a third manual list).

Incidentally, for guard discipline: the obvious move "guard the steps that fail" was **strictly
worse** — it moved the failure closer to the server. The right place for a failure is one: **the single
job that runs before all the others**.

**126. The resume render integration test is unstable under CI load.**

**Closed (2026-12-24).** PR #1339: resumes-rbac.integration.spec.ts: `settle()` waits for a terminal render status with `vi.waitFor` instead of a fixed sleep.
Observation 2026-09-01, isolated proof obtained.

A test in the resume RBAC suite checks that saving **does not render in place** but puts it into
the queue, and that the background task then ran. The assertion is "the render function was called one
time"; the run got zero.

**Proof of a flake, not a breakage:** the very same commit on a rerun gave
green. Between the last known green run of the integration tests and this failure only a **documentation-only PR** reached
the main branch, and the PR under test changed exclusively the
client date-picker component — unrelated to queues.

Time in the test is **relative** (`Date.now() - timeout`), not calendar — i.e. this is not
the same class as the date picker that broke the same day.

This blocks other people's merges: the failure looks like a red required check, and the next
person will spend time analyzing it exactly as I did.

**Fix as a flake:** the test waits for the background task to finish and, apparently, relies on
time, not on a completion marker. The right form is to wait for an observable fact (record state, a counter),
and not hope that the task made it in time. AutoTest zone.

The project rule requires isolated proof before calling a failure a flake.
It is here and recorded above — which is exactly why the item was opened and not silently passed over.

**127. The frozen fixture of a verification script no longer reproduces.**

**Closed (2026-12-24).** PR #1431: mutation-gate-vacuum-proof.sh now uses the fixture PostingMarkdown.vacuum.tsx.txt, and the nightly self-check runs it (repaired in #1769). The script was read, not run.
Found by DevOps while fixing the gate (2026-09-01), set aside deliberately, not fixed.

In `scripts/devops/mutation-gate-vacuum-proof.sh` one of the checks reproduces a frozen
state from 2026-08-07. On the current component it fails in the tool's own trial run —
an access to an undefined value.

This is **fixture drift**, not a gate defect: the code it checks has changed since then.
The other checks of the same script work.

**Why recorded and not fixed on the spot:** the fix concerned a different place in the gate, and
mixing someone else's breakage into it would have meant combining two unrelated changes in one diff.

**Why this is dangerous if left unfixed.** The script claims to prove that the gate works.
One of its checks now always fails — so either they will stop running it altogether, or
they will get used to the redness and stop reading. Both outcomes make the proof decorative.

**128. Ordinary word wrapping does not fix overflow inside a flex container.**
Found while fixing the notifications popup (2026-09-01), would have cost half a day of debugging next time.

The obvious device — allowing long words to wrap — **does not work** if the container is flex.
By specification this mode is **excluded** from the min-content width calculation, so the box
manages to stretch to the unbreakable string before wrapping even kicks in.

Verified by the numbers: after applying it the overflow stayed **exactly the same** — 1535 versus 318,
not a pixel of difference. A different mode helps, the one that allows a break at an arbitrary place.

**The sign by which this is recognized:** if after the "fix" the overflow has not changed by a single
pixel — the wrong mode was chosen. Not "almost helped" and not "a bit more is needed" — simply the wrong
property.

## 130. The cross-agent blast guard does not let a reviewer clean up after itself

**Closed (2026-12-24).** PR #1658: The post-bash-worktree-ledger hook and lib/worktree_ledger.py record each tree an agent's `git worktree add` created, and cross-agent-blast lets that agent remove its recorded scratch checkout (agent-isolation rule 6).

**Noticed:** 2026-09-02, twice in one session (security-reviewer round 3, code-reviewer on the same
PR).

A reviewer who, per the rule, is supposed to make **its own** checkout to verify redness
(`code-review-discipline` §6) cannot delete it afterwards: `pre:bash:cross-agent-blast`
blocks `git worktree remove`, because a read-only agent is dispatched **without**
`isolation="worktree"` — and the harness does not tie it to any working directory. The hook
honestly reports "yours: <not in a worktree>" and treats as foreign even a checkout the agent created itself
a minute earlier in its own session-scratchpad.

**Why this is not a trifle.** The `agent-isolation.md` rule requires the reviewer to have its own checkout — and the
same family of hooks punishes it for fulfilling that requirement. The agent is forced to leave garbage and
write "please clean up manually", which is what happened both times. The orchestrator had to clean up.

A worse consequence: **this is exactly how the habit of bypassing a gate is formed.**
A false positive costs trust in the whole hook infrastructure, not a minute — this is written in
`agent-isolation.md` itself, §"The cost of a false positive", and here it is violated by that very file.

**A direction, not a solution:** the hook needs a signal "this directory was created by this agent", not
"the agent was dispatched with isolation". The agent's session-scratchpad is issued by the harness personally — a path
inside one's own scratchpad is recognised as one's own with no connection to a worktree. Check that this
does not open the hole the hook was created to close (mutation of a foreign tree, PR #551).

**How we'll know it's fixed:** a reviewer that made a checkout in its scratchpad deletes it itself, and
the report has no "please clean up manually" line.

**Recurred 2026-09-03, three times in a day:** three reviewers (#644 x2, #646, #647) created a checkout per §6 of `code-review-discipline` in their session-scratchpad and could not remove it — the hook considers "its own" only a worktree issued at dispatch. The directories remained on disk (`scratchpad/checkout`, `cr-pr646-checkout`, `pr647-review-checkout`); cleanup — by the owner only. Until this is fixed, rule §6 prescribes what the hook forbids.

## 131. Playwright MCP writes to a foreign working directory by default

**Partly done (2026-12-24).** PR #1644: agent-isolation rule 9 records the behaviour: prefix the filename, cite only the path the tool reports, use an own Playwright script for evidence sets. **Left:** The MCP screenshot tool can still write into another agent's worktree; only the workaround is documented.

**Noticed:** 2026-09-02, designer on the project status filter spec.

Screenshots taken via Playwright MCP from an agent worktree landed in **someone else's** worktree
(`paid-transaction-edit-cascade-d0b6d1`), not in its own. The agent noticed this and moved the files
in a read-only way (`base64`), without touching the foreign tree — but noticed it by chance.

**Why it is dangerous:** writing to a foreign working directory is exactly what the isolation rule exists to prevent.
Here it happens **bypassing** the agent, via the tool's default path,
so neither of the two hooks sees it: no `git`/`kill` command is executed, the file appears
on its own.

**What to check:** where Playwright MCP takes the output directory from and whether it can be bound to the
calling agent's session-scratchpad. If not — make an explicit path specification a mandatory
part of the dispatch prompt of any agent that takes screenshots, and record this in
`agent-isolation.md`.

**How we'll know it's fixed:** a screenshot taken by agent A does not appear in agent B's directory.

## 132. The isolation rule gives a false stop on paths inherited from the parent session

**Closed (2026-12-24).** PR #1644: agent-isolation rule 8 says the CLAUDE.md path, scratchpad and memory dir belong to the parent, a `locked` worktree is normal, and only the `git rev-parse --show-toplevel` match counts.

**Noticed:** 2026-09-02. A coder dispatched to fix PR #623 stopped without starting work,
having decided it had been given a foreign working directory. The cost was about 120 thousand tokens and one
lost turn.

**Its own check passed:** `git rev-parse --show-toplevel` matched the issued path,
i.e. the rule's requirement (`agent-isolation.md` §8) was met. It was stopped by three other
signals it took for proof of a mismatch:

- the path to `CLAUDE.md` in the system reminder;
- the session-scratchpad path;
- the session memory contents.

**All three belong to the parent session and are inherited by every subagent.** They have no
relation to the agent's own directory. It also found the `locked` flag on its worktree suspicious — but
the harness marks all agent directories that way; it means "in use by you", not "foreign".

**Why this is not the agent's fault.** The rule explicitly says not to trust the environment's self-description
("The environment's self-description cannot be trusted", §8) and cites a case where the harness reported the
path of a nonexistent worktree. The agent applied the rule literally and in good faith. The rule
does not say **which** signals relate to its directory and which are inherited.

**What to write into the rule:** list what is inherited (the `CLAUDE.md` path in reminders, scratchpad,
memory) as parent-owned by definition and not subject to verification, and call `locked` the normal
state of one's own directory. The one remaining signal is a single one — the match of
`--show-toplevel` with the issued path.

**How we'll know it's fixed:** an agent whose toplevel matches does not stop and does not write to the
report about a mismatch.

## 133. Agents lose hours of work at the session limit because they do not commit along the way

**Closed (2027-01-02).** Verified already fixed on `main`: 1883e9028a (#1929, 2026-12-26) removed the branch-with-no-commit condition: .claude/hooks/post-edit-write-undurable-work.sh:34-41 now lists three predicate items only (agent worktree, no merge, >=120 added lines), with the comment "Until backlog 133 it also required a branch with no commit"; test scripts/devops/tests/test-post-edit-write-undurable-work.sh extended in the same PR.

**Partly done (2026-12-24).** The hook post-edit-write-undurable-work.sh warns about work with no commit, but only when the branch has no commit of its own and at least 120 lines were added. **Left:** After the first commit the hook is silent, so uncommitted work above the promised limit is still not caught.

**Noticed:** 2026-09-02, twice in a session. Five agents were cut off by `rate_limit`; three of them had 6 to 23 kilobytes
of uncommitted edits left in the working tree — several hours of work each.
Nothing was lost only because the orchestrator extracted the patches manually.

**How this came about.** `git-policy.md` §"WIP commits & chunking" **already requires** a `wip:` commit
every two files or five minutes, and `wip:` is specifically exempted from `ac_verified:` precisely for
this. The rule exists, it is not followed, and nothing reports it: uncommitted work
looks exactly like committed work while the agent is alive.

**How this differs from an ordinary discipline violation.** A cutoff at the limit is neither rare nor an
accident: it is a routine event, the more likely the longer an agent works. That is, the
rule is broken precisely in the tasks where the cost of breaking it is highest.

**Direction:** make the reminder mechanical rather than disciplinary. A candidate — a hook on
`Edit`/`Write` that counts files changed since the last commit and prints a warning
after a threshold. A warning, not a block: a blocking gate in the middle of an edit is a way to
breed a habit of bypassing it (`agent-isolation.md` §"The cost of a false positive").

**How we'll know it's fixed:** an agent cut off by the limit has no more than two
modified files in its working tree.

## 134. The session-scratchpad is shared by all subagents, and the prescribed checkout name in it is fixed

**Closed (2027-01-02).** PR #2070: replaced raw `TMPDIR` / `git worktree add` patterns with `mktemp -d` and literal `git worktree add` across rules, skills, reviewer prompts, and `pre-bash-cross-agent-blast.sh`.

**Partly done (2026-12-24).** PR #1644: agent-isolation rules 3 and 4 prescribe a path derived from the agent's own identifier and an own checkout name; the ownership ledger covers cleanup. **Left:** code-review-discipline section 6 still shows the shared fixed path `CHECKOUT="$SCRATCH/checkout"`.

**Noticed:** 2026-09-02. Two reviewers of the same session independently named their checkouts identically
(`checkout`) and ended up in the same directory.

**This is not a coincidence but a construction.** The scratchpad is issued **per session**, not per agent: all
subagents of one session get the same path. Verified by listing — "its own"
scratchpad holds artifacts of dozens of different agents over a day: reviewers' checkouts, spec-reviewer
reports, mutation gate logs, designer screenshots. On top of that, the prescribed cleanup snippet
(`pm-snippets.md`, the reviewer checkout section, and `code-review-discipline` §6) names the
directory with a **fixed** name under `$SCRATCH`. Two agents that both followed the instruction literally
are bound to collide. Those that did not collide added a prefix themselves (`cr-pr611-r7-checkout`,
`sr-pr623-r5b-checkout`) — that is, improvisation saved them, not mechanics.

**How this is wider than the opaque-path hole** (closed by the `WORKTREE-OPAQUE` refusal): that one was about a
command the guard could not verify. Here there is nothing to verify — the path **really is** shared.
`agent-isolation.md` §3 requires that the working directory be derived from the identifier of the **agent
itself**; the scratchpad path is derived from the **session** identifier. This is exactly the defect the
rule forbids, and it is written into the prescribed snippet.

**Why the hook will not close this.** It has no signal separating "my subtree of the scratchpad" from
someone else's: it knows only about worktrees. So it can neither refuse a mutation of a foreign checkout in the
scratchpad nor recognise its own — the second half of the same gap is recorded as item 130 (a reviewer
cannot clean up after itself).

**Direction:** the directory name must be derived from the agent's identifier rather than be a constant in
the snippet — then a collision is impossible by construction, and the hook gets the very ownership signal
it lacks for item 130.

**How we'll know it's fixed:** two agents of one session, both following the snippet literally, get
**different** paths; there are no two directories with the same name from different agents in the scratchpad; a reviewer
deletes its own checkout itself, without a "please clean up manually" line.

## 135. CI: deferred optimizations with measurements (after splitting out the mutation gate)

**Closed (2027-01-02).** Verified already fixed on `main`: Left said mutation-gate.mjs and the runbook still described api sharding as open; on HEAD both record it as decided against: scripts/devops/mutation-gate.mjs:75-78 ("Sharding the api leg by file (backlog 135.1) is decided against") and scripts/devops/mutation-gate-runbook.md:813-815 (same wording).

**Partly done (2026-12-24).** ci.yml has rebalanced e2e shards and separate unit_web, unit_api and guard_tests legs under the `quality` aggregator. **Left:** 135.1: sharding of the api files in the mutation gate; mutation-gate.mjs and the runbook still describe it as open.

**Opened:** 2026-09-03 by the owner's decision — focus on notifications; for CI we do only
the safe minimum (mutation gate as a separate job, docs-only filter, per-package matrix).
The rest goes here, with numbers, so we do not measure again.

**Measurements (8 successful CI runs, median/max, seconds):** `Typecheck · Lint · Unit Tests`
567/750 (of which unit tests 235–257, the rest is the mutation gate); `E2E (misc)` 332/384 —
the critical path among E2E; `E2E (landing)` 253/278; integration 232/246; the shortest
shard `drop-lifecycle` 109/143. Mutation gate per package: `shared` ~10 s, `web` ~230 s, `api`
typically 250 s, **maximum 2489 s** — the source of 25–47 minute runs on heavy diffs.

**Checked and refuted:** the concurrency ceiling is **not hit** (in runs with a queue
at most 13 slots were busy; the 302 s of waiting was not due to the limit). The ceiling of 20 itself is not confirmed
(`gh api /user` → `plan: null`). The design must be such that correctness does not depend on it.

### What is deferred

**[PRIORITY, 2026-09-03 — owner's decision]** Sub-item 1 below is the only remaining
lever for mutation gate speed after the rollback of `ignoreStatic` (the self-check showed that the setting
hides module constants — the 2026-08-07 incident class; see `mutation-gate.mjs` "PR GATE vs
NIGHTLY"). Until this fix, heavy diffs on `--changed` take 25–47 minutes (the same figure from
the eight CI runs above in this same item, not re-measured after the rollback — `ignoreStatic`
never made it to production), deliberately.

1. **File sharding of the `api` leg of the mutation gate.** The only thing that cures heavy diffs:
   a per-package matrix gives `max` instead of the sum, but when all the weight is in `api`, `max` = `api`.
   The `mutation-gate.mjs` script **cannot** split by file — environment variables: only
   `MUTATION_PACKAGES`, `MUTATION_ONLY_FILES`, budget, concurrency. The script needs a change:
   distributing the changed files across N legs while keeping **one** report per package
   (the gate reads the report by package name — N legs would give N reports, and the aggregation must be explicit).
   Estimate from measurements: heavy PRs 25–47 min → ~16–23 min.
2. **Rebalancing E2E shards.** `misc` is 18 files and the critical path; per-file durations
   were taken from **one** run (±20%), the decision needs 3+. Candidate: move `tests/crm/`
   (9 specs) into a separate shard. Along the way: `crm-tab-title.spec.ts` is claimed to run twice —
   confirm and remove the duplicate.
3. **Splitting `Typecheck · Lint · Unit Tests` into legs under an aggregator with the same name.**
   The largest potential gain (~567 → ~330 s), but the aggregator is a new point of failure: a bug in
   it means either a forever-red required check or green with a red leg. Do it only with
   a test for both sides and **without** renaming the required context.

### A trap, recorded deliberately

The per-package mutation gate matrix **must not** introduce per-package budgets (3600/1800/600 etc.):
the script knows **one** budget per run, and separate numbers without a measurement for `web` mean a silent
tightening with false reds. One budget per leg, the same as now.

**How we'll know it's done:** the median of `Typecheck · Lint · Unit Tests` on PRs with code is below 300 s,
and no PR in a month exceeded 15 minutes on the mutation gate.

## 136. Audit of landing and CRM text — before the next multilingual work

**Partly done (2026-12-24).** PR #1727, #1733: The landing and CRM texts named by the item were corrected in two PRs. **Left:** The copy-reviewer PASS per language (the item's check) is not recorded in the repo; confirm it, then close.

**Opened:** 2026-09-03 at the owner's request. **When to do it:** as the first step of the next task
on multilingual support, before translating or extending the dictionaries.

**The fact behind this entry.** Text review (`copy-reviewer`) had not been run before PR #623
even once. The agent was created 2026-08-04; the landing was translated into five languages (en/uk/ru/es/pt) in July, PRs
#421–#425 — that is, **none of the five dictionaries went through text review**. The CRM (`apps/web`)
is Russian-language, with no real dictionaries; all its strings were written by coders as they went
and were likewise not reviewed as text.

On #623 the very first run of this axis produced fourteen findings, three of them HIGH, and two of them were not
about style but about behavior: the login page crashed on error codes, and the advice "choose another
account" was impossible to follow. That is, unchecked text is not only "reads like a translation",
it is also a place where defects hide that neither code review nor tests see.

**What to audit.**

- **Landing, all five dictionaries** — per the `copywriting` skill: the logo-swap test for each
  heading, signs of machine text, and above all — **five originals, not a translation**: write out
  each heading's claim in one line and check that all five languages carry the same
  set of promises. Measure length in characters for the longest language at 320px.
- **CRM, all visible text** — headings, empty states, errors, toasts, button labels.
  Pay special attention to error messages: each must say **what to do next**, not
  only what happened (findings COPY-H-3 and COPY-M-8 on #623 are a sample of how this breaks).
- **English strings in the Russian-language CRM** — on #623 two English toasts were found on new
  paths (`COPY-H-5`, `COPY-H-6`), and both came from old literals in services. Go through all
  `throw new *Exception('...')` in `apps/api` and find those that reach the screen.

**Why precisely before multilingual work, and not sometime later.** Translating unchecked text
means multiplying every defect by the number of languages. It is cheaper to fix the source once than to
fix five dictionaries in sync later.

**How we'll know it's done:** every landing dictionary and the CRM carry a `Copy Review:
PASS` verdict from `copy-reviewer`, and the list of found behavior defects (not style) has been filed as separate
backlog items.

## 137. The nightly mutation alert channel delivers, but nobody reads it

**Partly done (2026-12-24).** PR #1656: telemetry-digest.yml has a weekly mutation job that writes a digest issue; its commit says neither closing condition of the item is met. **Left:** A signal outside GitHub (email or Telegram) or a named owner who reads the alert.

**Filed:** 2026-09-03, while fixing `task-mutation-gate nightly-alert-fidelity` (see alongside —
the fix to the alert TEXT of `post-merge-alert.sh` for `KIND=mutation`). Verified by execution
(`gh issue view 26 --repo yaremenko-maksym/cheekycheese-telemetry`): the issue was opened 2026-08-12,
**22 comments**, the last one today, 2026-09-03, still `OPEN`. For many weeks the channel
technically worked (the issue was opened, commented on every night) — but for more than three weeks
in a row nobody read it, and the nightly gate silently stayed red precisely because of that, not only
because of the imprecise alert text.

**How this differs from what is being fixed alongside.** The neighbouring fix (`post-merge-alert.sh`,
`check-mutation-tally.mjs`) makes the alert TEXT precise: previously "the run did not complete" and "survivors were found"
read the same ("surviving mutants — here is what to do"), although they are different diagnoses.
But precise text in an unread issue does not solve the original problem — 22 silent comments
prove that the wording is not the only cause: a delivery channel by itself does not create attention.

**Direction (not decided, requires an owner choice — irreversible at the price of "weeks of silence again",
see `autonomy-levels.md` A2/A3):** a digest/notification ON TOP of the issue (email/Telegram when it is
opened and on every continuation, not just the fact that the issue was created) — by analogy with how
`telemetry-digest.yml` already aggregates other private issues into a readable summary; or an explicit
periodic item in someone's regular checklist ("every N days open
`cheekycheese-telemetry` by hand"). Not DevOps's decision alone.

**How we will know it is fixed:** no `mutants-surviving` issue in `cheekycheese-telemetry`
accumulates more than 2-3 consecutive comments without an external signal (email/message) BEFORE
someone reacted to it; or an explicit person responsible for periodically reviewing the channel is named and
confirmed.

## 138. The Stryker sandbox does not copy `.sql` — a local full `@crm/api` run is unreliable

**Closed (2026-12-24).** Obsolete. The premise is refuted: the comment in `writeConfig` of mutation-gate.mjs cites the @stryker-mutator/core project reader, which copies every file into the sandbox, `.sql` included.

**Filed:** 2026-09-03, coder's finding on #623 (verified by `git log`) — unrelated to #623 itself,
a structural hole in the mutation gate. The `.sql` file from PR #587 does not make it into the sandbox that Stryker
builds for `@crm/api` before a run: the gate mutates and tests TS/JS sources, but copying the
project into the sandbox is a separate, more general Stryker mechanism (`files`/autodetect in
`@stryker-mutator/core`), and it does not guarantee that every file the code depends on at runtime
(a migration, raw SQL, anything non-TS) ends up next to it in the sandbox. Practical effect: a local
`--changed`/`--full` on `@crm/api` may pass (or fail differently) compared to the same run in CI, where
the checkout is complete — i.e. a local green is NOT proof that CI will also be green, specifically for
diffs touching such files.

**Direction (not decided):** check which list of paths Stryker actually copies into the sandbox for
`@crm/api` (`mutation-gate.mjs`'s `writeConfig()` — no explicit `files:` allow-list, so Stryker's
default autodetect applies; compare its behaviour against `.sql` paths using the primary source
`@stryker-mutator/core`, not a guess). If the default really skips non-TS dependencies —
either an explicit `files:` allow-list with the needed paths, or a documented limitation "a local
run of @crm/api is unreliable for diffs outside TS/JS, trust only CI".

**How we will know it is fixed:** a full local `--changed` on `@crm/api` (a diff touching `.sql`
or another non-TS runtime-dependency file) gives THE SAME result (the same surviving/killed on the same
mutants) as the CI run of the same commit.

## 139. Killing another agent's process by the right PID, but with a misidentification

**Closed (2026-12-24).** PR #1644: agent-isolation rule 5 gives the procedure: find the PID by own port, match command, start time and worktree, kill by PID, and report instead of killing when unsure.

**Filed:** 2026-09-03, an honest admission by the coder on #623 — sent SIGKILL to another
agent's process. Formally the rule was followed (`agent-isolation.md` §5: kill by PID, not by the
`pkill`/`killall` pattern) — but the PID was obtained from a wrong identification: a process mistaken for a
zombie of its own session turned out to be a live process of ANOTHER agent.

**How this differs from what is already closed.** `agent-isolation.md` §5 and the `pre:bash:cross-agent-blast` hook close the
specific mechanism — a broadcast `pkill -f`/`killall` by pattern. Here the mechanism is different:
the kill is targeted, by PID, syntactically correct — the error is in WHOSE PID it is, and the hook cannot
check that (it does not know which PID belongs to whom; that is a fact from the outside world, not from
the command text).

**Direction:** before `kill <PID>` — first `ps -o etime,cmd -p <PID>` and compare the result with
**one's own** ports (`lsof -ti tcp:<own port>`) and the agent's working directory, not with the
assumption "it has been hanging for a long time — so it's a zombie". If what `ps` shows does not match what is expected (own
process, own port, own directory) — do not touch it, report to the orchestrator, do not kill "just in case".
A candidate for `agent-isolation.md`: an explicit verification step before §5, not only a ban on the pattern form.

**How we will know it is fixed:** no agent report contains a line like "killed a process,
it turned out to be someone else's" — i.e. either the verification prevents the mistake, or (when in doubt)
the agent reports BEFORE, not after, the kill.

## 140. The pre-push hook runs the full unit suite regardless of the diff

**Closed (2026-12-24).** PR #653: .husky/pre-push scopes by diff: it exits early when no app or package file changed and tests only the changed packages.

**Filed:** 2026-09-03, orchestrator's observation on #646. One line in `.github/workflows/ci.yml`
(wiring an E2E spec into a shard) → `git push` = husky pre-push: typecheck plus the `api`/`web`/`landing` suites
(about 6,600 tests). Under machine load that is 5–10 minutes per attempt; the same agent's two previous attempts
failed on flakes of **other people's** tests after the full run. Result — more than half an hour for one line,
and the owner asked "what is the problem with these agents".

**How this differs from what is already done.** An empty `DATABASE_URL=` exempts only integration specs;
the `ac_verified:` gate is about the commit message; neither scopes the run by the diff.

**Direction:** a run over affected packages (`turbo run test --filter=...[origin/main]` or equivalent)
and a full exemption for diffs confined to `.github/**`, `docs/**`, `.claude/**`. The full suite remains
in CI — those are required checks, the hook does not replace them. Cost: a cross-package regression is no longer caught locally
(CI catches it); accept this knowingly.

**How we will know it is fixed:** a push of a diff of a single workflow file takes seconds, not minutes; a push with
an edit only in `apps/api` does not launch the `web`/`landing` suites.

## 141. The persist allowlist promises "non-PII reference data", yet the `projects` key persists e-mail, rates, shares, notes — and the rejection reason

**Closed (2026-12-24).** PR #1728: `projects`, `user-projects`, `interviews` and team keys were removed from PERSISTED_KEY_PREFIXES in __root.tsx; a test checks the bytes written to IndexedDB for e-mail, rate, share and notes.

**Filed:** 2026-09-03, security review of #646 (SR-M-1 is closed in the PR, SR-M-2 — here). Behaviour:
`PERSISTED_KEY_PREFIXES` includes the `projects` key; `members[].email`, `rate`,
shares and `notesGeneral` are stored in IndexedDB for 24 hours, and since #646 also `rejectionReason` (text about why a person
declined a money scheme), and the approvals panel on the SENIOR/DROP dashboards fills the cache where previously there was no request.
The persist rule (memory `project_persist_query_allowlist`): auth / payment / finance / PII — never.
The comment above the list claims something that is not true — the same class as the 15 false comments on #645.

**Direction:** either a persist-time transformer that strips sensitive fields for the `projects` key, or
move the financial fields and approvals data into a separate key outside the allowlist. One decision for both
points, not two different ones.

**How we will know it is fixed:** after loading `/projects` as SENIOR, the IndexedDB contents contain no e-mail,
no rates, and no rejection-reason text — a check of the **store contents**, not of the code.

## 142. A reviewer who reuses a checkout between rounds diffs not from the merge-base

**Closed (2027-01-02).** Verified already fixed on `main`: .claude/skills/code-review-discipline/SKILL.md:142-145 now mandates the three-dot diff from the merge-base (git diff origin/main...HEAD) and that the file count equal gh pr view <N> --json changedFiles; source of truth is gh pr diff (line 104).

**Filed:** 2026-09-03, second review round of #644. `git diff origin/main..HEAD` after `fetch` showed
75 files and −11,741 lines: `origin/main` had moved ahead by three commits between rounds, the real PR diff is
10 files. Caught only because the number did not match the first round.

**Direction:** in `code-review-discipline` §6 — before the diff, `base=$(git merge-base HEAD origin/main)` and
`git diff "$base"..HEAD`, and the source of truth for the diff's composition is `gh pr diff <N>` / `gh pr view --json files`;
the local checkout is needed only for running, not for reading the diff.

**How we will know it is fixed:** the file count in the second-round report equals the PR's file count per
`gh pr view --json files`; a mismatch is a finding about the procedure, not about the code.

## 143. Two worktrees on one branch ref: `checkout -B` did not stop git, one agent's commit landed on top of another's

**Closed (2026-12-24).** PR #1660: cross-agent-blast has the SHARED-BRANCH-REF predicate, with tests.

**Filed:** 2026-09-03, DevOps report on #646 (a shard in `ci.yml`) — the second time that day by the same mechanism
(the first — `infra/mutation-gate-progress` and another agent's `agent-a8ed9dc9ba1e79209`). The task file told it to run
`git checkout -B feat/project-status-filter-ui origin/…` in its own worktree while the coder was working on the same branch in
theirs. Git did not refuse (the expected "already checked out at …"), and both worktrees ended up with HEAD on one
mutable ref: the coder's commit landed on top of DevOps's commit through the shared ref, not through a pull. No work was lost —
DevOps noticed, detached HEAD (`--detach`), cherry-picked only its own work onto a clean branch from the origin tip and pushed.

**Mechanism that must be established as a fact, not a guess:** why `checkout -B` went through (the `-B` flag resets an
existing branch; the "checked out elsewhere" check may not apply to `-B`; or the coder's branch
was named differently — `worktree-agent-…` with the same upstream). Reproduce on two temporary worktrees.

**Direction:** the orchestrator does not give two agents the same branch at the same time — the second gets **its own** branch from
the first's tip and a PR into it, or waits; in prompts — `git switch -c <own-branch> origin/<branch>` instead of `checkout -B`.
A candidate for the `pre:bash:cross-agent-blast` hook: refuse `checkout -B <branch>` if `git worktree list` shows
that branch at another worktree.

**How we will know it is fixed:** reproduction on two worktrees gives a refusal (git or the hook) before the second
HEAD lands on the shared ref.

## 144. A docs-only PR still brings up E2E service containers and triggers a deploy

**Partly done (2026-12-24).** PR #1652: A docs-only merge no longer deploys: paths-ignore in deploy.yml and DOCS_ONLY_RE in the auto-merge and owner-verdict workflows. **Left:** The e2e job in ci.yml still starts its Postgres service on docs-only PRs (no job-level condition).

**Filed:** 2026-09-03, #649 (only `BACKLOG-followups.md`): the `E2E (drop-lifecycle)` shard failed on
`Initialize containers` — three `docker pull postgres:16-alpine` timeouts in a row. The docs-only filter skips
**steps**, but a job's `services:` start before the steps, and docker-pull becomes a flake surface for a diff of
a single markdown file. After the merge `deploy.yml` rebuilt and redeployed prod with the same code.

**Direction:** for E2E — a job-level `if:` on the filter result (verify that a "skipped" required check does not
block the merge — GitHub treats skipped jobs as passed for required status checks; confirm by fact on a
test PR, not from memory) or move service containers into steps (`docker compose up` inside the job after the
filter). For deploy — `paths-ignore` on `**/*.md`, `.claude/**`, `docs/**` with the same `predicate-quantifier`.

**How we will know it is fixed:** on a docs-only PR no E2E shard shows the `Initialize containers` step, and
after the merge of a docs-only PR no deploy run is created.

## 145. GitHub Actions are pinned by tags, not SHA — including the step that receives the VPS SSH key

**Closed (2026-12-24).** PR #1650: Every action in .github/workflows is pinned to a commit SHA; check-actions-pinned-sha.py guards it and Dependabot updates it.

**Filed:** 2026-09-03, security review of #650 (SR-L-1, outside the PR — a convention of the whole repository).
`appleboy/ssh-action@v1.2.0` receives `VPS_SSH_KEY`; a tag is a movable pointer, a compromise of the tag on the
maintainer's side = someone else's code with the key to prod. The same class as pinning the signal-cli version by key
fingerprint: here there is no pin.

**Direction:** `uses: owner/action@<sha40> # vX.Y.Z` for all actions, starting with those that see secrets
(`ssh-action`, `docker/login-action`, `scp`); Dependabot/Renovate to update SHAs. A separate DevOps PR,
verified by `actionlint` + a grep for `@v`.

**How we will know it is fixed:** `grep -rnE 'uses: [^ ]+@v[0-9]' .github/workflows` is empty, except for explicit exceptions with a
justification in a comment.

## 146. Playwright MCP — one browser for all of a session's parallel agents

**Closed (2026-12-24).** PR #1644: agent-isolation rule 10 allows one agent at a time on the shared Playwright MCP browser and tells parallel visual agents to use their own `npx playwright`.

Filed 2026-09-03: ui-ux-designer (Mode B r2, #646) and manual-qa worked at the same time, each on its own stack
(3030/3031 and 3040/3041), but through ONE Playwright MCP browser instance of the parent session: the URL and user
were periodically swapped by another agent, the dev-login cookie on `localhost` (RFC 6265 — cookies do not distinguish ports)
was erased by another's login and vice versa. The known item 131 ("writes into another's directory") is merely a symptom of the same thing:
the browser does not belong to the agent. Consequences: the visual QA of two agents in parallel is invalid; screenshots into
another's allow-list directory; measurements may be of another's screen.
Direction: a rule in `agent-isolation.md` — no more than one agent with Playwright MCP at a time (the orchestrator
serialises the visual axes), or a per-agent browser (Playwright directly via `npx playwright` in its own worktree
with `--user-data-dir`/`storageState` in its own directory, instead of the shared MCP). Check: two agents with different
dev-logins at the same time → each has its own user until the end of the session.

## 147. `responsive-design.md`: touch target ≥44 px only "on mobile" (<640) — a 768 tablet counts as a touch device, but the rule does not cover it

**Closed (2026-12-24).** PR #1649: responsive-design states the 44 px target for the tablet class 640-1023, and design-fidelity-review uses the same classes.

Fidelity r2 #646 (UX-L-1): `sm:h-7` gives 28 px at 768; the designer considered it acceptable by the letter. Clarify the rule: 44 px up to `md` (1024)?

## 148. manual-qa/ui-ux infrastructure: three limitations found on #646 (2026-09-03)

**Closed (2027-01-02).** PR #2078: hook refusal now instructs writing the file in its own call, with guard tests pinning both sides.

**Partly done (2026-12-24).** PR #1644: Part 2 is done: `browser_resize` is in the manual-qa tool list. For part 1 agent-isolation rule 9 records only the own-script workaround and says the refusal was not re-verified. **Left:** Part 1 (the tool may refuse an absolute path) and part 3 (narrowing of the hook predicate).

1. Playwright MCP `browser_take_screenshot`/`browser_snapshot` accept only paths from an allow-list bound to the
   PARENT session's worktree — the agent cannot save a screenshot into its own worktree by either an absolute or a relative path
   (a relative one falls into the root of another's worktree). Related to 131/146: the browser and its directories do not belong to the agent.
2. `browser_resize` was missing from manual-qa's toolset at dispatch, although the agent's system prompt mentions it —
   reconcile the `tools:` frontmatter of `manual-qa.md` with the actual list (the same class as the `security-noted` label: an instruction
   refers to something that does not exist).
3. The `pre:bash:*` hook "too complex to verify that it stays inside the worktree" blocks multi-line heredocs with `while`,
   `page.evaluate`+`fetch`, path concatenation via `+` — even when everything is inside its own worktree; the agent wrote scripts
   in pieces via `cat >>`. A candidate for narrowing the predicate (a false positive teaches circumvention — see `agent-isolation.md`
   "The cost of a false positive").
   The workaround that worked for manual-qa: its own Node script on the monorepo's `@playwright/test` from Bash in its own worktree —
   all responsive screenshots and measurements were obtained by it, not through the shared MCP browser. Perhaps that is the direction for 146.

## 149. A reviewer's stress load ("load hogs") outlived the reviewer by 22 hours and kept the machine at LA 200

**Partly done (2026-12-24).** PR #1645: code-review-discipline section 6 gives load generators a time limit and trap plus a process check after the run. **Left:** Part b: automatic cleanup of leftover shells; the reaper is a dry run by default and does not touch them.

Filed 2026-09-03 23:41: the security-reviewer of round 6 of #623 (2026-09-03 ~01:30) launched `NPROC*2` = 16 busy-loops
in the background to check resilience to load and finished without stopping them. 16 `zsh -c` at ~35 % CPU each kept the load average at
150–320 all day; this was blamed on rendering in a neighbouring project and on parallel agents. Consequences: pre-push
flaked (3–6 attempts per push), test timeouts, "what is the problem with these agents". It was found only via `ps -r` with
the full command line (it contained the path to the reviewer's scratchpad).
Direction: (1) any synthetic load generator — with a TTL (`timeout <sec>` around the loop) and `trap` cleanup in the same
script; (2) in `code-review-discipline` §6 — "after the redness check make sure `ps` for your own scratchpad path is empty";
(3) the zombie reaper (`reap-zombie-devservers.sh`) catches only node/worktree — extend it to processes whose command contains
the scratchpad path of a finished session/agent older than N hours. Check: `ps -Ao etime,command | grep scratchpad` is empty
an hour after any reviewer finishes.

## 150. A full nightly mutation sweep is infeasible as a single job: 25,665 (`api`) and 29,099 (`web`) mutants against a 5 h budget

**Closed (2026-12-24).** PR #1656: The nightly runs MUTATION_ROTATION over 7 nights, so each night covers a part of the files, and the alert carries a coverage line.

Filed 2026-09-04, run 33776905012 (the first run after #644/#647): `shared` green in 20 min; `api` and `web` exhausted
18,000 s at ~23,000 mutants each, the estimate to completion ~33 h and ~16 h; the gate → "NOTHING was verified"; the 2.8 MB step summary
did not fit the 1 MB limit. The intermediate survivors (5,117 / 4,326) are real, but the current alert does not show them.
Direction (owner's decision): (a) a rotating subset — each night 1/N of the files from a deterministic list
(`MUTATION_ONLY_FILES` already exists), the whole repository in a week; (b) a matrix of shards by files within a single night (N × 5 h
in parallel — CI is free); (c) reducing the set of mutants (exclude `__tests__`, fixtures, `*.gen.ts`, mutator
levels) — measure how much that gives; (d) an alert with a partial result: "checked X of Y, Z survived" instead of
"nothing"; (e) a summary — truncated to the limit with a link to the artifact. Check: the nightly run ends green/red on
the merits, not on the budget; every file is covered within 7 nights.

## 151. A fix instruction from a review itself became a regression: "truncate to the first line" was applied to all output

**Closed (2026-12-24).** PR #1649: review-findings-transfer states the channel and the invariant (every finding accounted for) instead of a fixed mechanism.

2026-09-04, #650 SR-M-6: the first security round prescribed masking/truncating signal-cli output for error channels; the coder
applied truncation to any stdout — `--groups` prints one group of three, the "version is too old" detection goes blind with a
stderr line before the message. The reviewer acknowledged authorship of the wording. A lesson for `review-findings-transfer.md`: a finding
names the **channel and the invariant** ("the e-mail/alert must not contain the number"), not the mechanics ("truncate to the first line");
the executor chooses the mechanics, and the second-round reviewer checks the invariant, not the execution of their own hint.
Check: fix tasks contain no lines like "do it this way: <mechanics>" without the invariant it enforces.

## 152. A new test script that nobody runs — the third case in a month

**Closed (2026-12-24).** PR #1672: check-test-scripts-wired.sh fails when a tracked shell test is run by nothing; run-guard-tests.sh runs it and it has its own test.

#650 SR-M-7: `tests/test_verify_release_signature.sh` (a guard on a HIGH) was not executed by pytest, nor by the image stage, nor by
`run-guard-tests.sh`, nor by CI. Precedents: the 42 cases of `cross-agent-hooks-smoke.sh` (#625), the nightly `mutation-nightly` red for
20 days. Direction: a meta-guard "every `test-*.sh`/`test_*.sh` file in the repo is mentioned in some runner/workflow"
(extend `check-guard-tests-exist.sh` beyond `scripts/devops/tests`). Check: a new `.sh` test without a runner → CI red.

## 153. Runner network failures knock down a required check unrelated to the diff

**Closed (2026-12-24).** PR #1654: check-pnpm-audit warns instead of failing when the registry is unreachable on a PR that changed no audit input, and the CI Postgres services pull through mirror.gcr.io.

2026-09-04 night: `E2E (drop-lifecycle)` on #649 — three `docker pull postgres:16-alpine` timeouts; `pnpm audit gate` on #650 —
three 60 s attempts with no registry response → `Typecheck · Lint · Unit Tests` red (required). Both cases were "restart the
job", both cost a full round of waiting and a manual restart. Direction: (a) move `pnpm audit` into a separate
non-required job with an alert (an advisory is essentially not a property of the diff); or a retry with a larger budget and `neutral` when
the registry is unavailable + an alert in telemetry; (b) service containers: `docker pull` with retry is already built into GitHub (3 attempts) —
cache the postgres image in the repository's GHCR mirror (`ghcr.io/<owner>/postgres:16-alpine`) so as not to depend on Docker Hub.
Check: a week without manual `gh run rerun --failed` for network reasons.

## 154. A smoke test that cannot fail: `--version` under the hardening profile

**Closed (2026-12-24).** PR #650: The deploy-signal-plus.yml smoke runs `signal-plus --groups` through the real entrypoint under the compose hardening profile, and fails on `Can't load library` or a missing `is not registered`.

2026-09-04, #650 SR-M-9: the CI smoke ran `signal-cli --version` via `--entrypoint` (bypassing the entrypoint script) —
the only subcommand without native libraries; meanwhile the real daemon under the same profile crashed on `Can't load library`
from a `noexec /tmp`. The smoke was green by construction. A lesson for the collection "a mechanism confidently reports what it did not check":
a smoke must go the same way as prod (entrypoint + the same command/subcommand as in prod), and have a known
red case (proof that it can fail at all). Check: in the smoke's PR body — the output of the red run before the fix.
Related: the premise "environment variable X is read as system property Y" (TMPDIR ≠ java.io.tmpdir) — verify the fact by
a run, not from memory; this is already the third case in a day where a fix relied on an unverified premise.

## 155. The "quiet window" before push via a `pgrep -f` substring — two waiting agents block each other

**Closed (2026-12-24).** PR #653: The item names item 140 as the real solution, and that landed (.husky/pre-push scoped by diff); no quiet-window or pgrep push rule remains in .claude.

2026-09-04: the push discipline (wait until `pgrep -f 'husky/pre-push'` is empty) does not converge with two agents: the command line of
another's wait-loop contains the same substring. Found by the #648 coder on the 12th attempt. The fix — anchored patterns
(`\.husky/pre-push`, `vitest\.mjs run|vitest/dist/workers|@stryker-mutator`). The real solution is item 140 (scoping
pre-push by diff): the queue behind the window disappears together with the full run. Until 140 is done — patterns in task files.

## 156. Outside the diff of #648 — two manual-qa findings (OOS-1, OOS-2)

**Closed (2026-12-24).** PR #1726, #1732: OOS-1: ProjectShareInfo shows the share resolved by the API with its source, with a test. OOS-2: the Telegram field was removed from teams and the edit dialog.

Source: issuecomment-5540201417 on PR #648. Excerpt:

> - **OOS-1:** `ProjectShareInfo` (the project "Overview" card, `$projectId.tsx`) computes the displayed percentage only from `seniorSharePercentOverr
> - **OOS-2:** The team edit dialog (`/team/:teamId`) — the Telegram field (`type="url"`, expects `https://t.me/...`) for \*\*all 4 seeded teams with

## 157. `core.hooksPath` is an absolute path into the main checkout: all worktree pushes run the MAIN checkout's hook, and it lags behind main

**Closed (2027-01-02).** PR #2078: `light-track.md` now includes the `core.hooksPath` step, verified with a real-git guard test.

2026-09-04: after the merge of #653 (scoped pre-push) a push from a worktree still ran the full suite — `git config core.hooksPath`
= `/…/CheekyCheeseIT_CRM/.husky/_` (absolute), and `h` runs `$(dirname $(dirname $0))/pre-push` — the main checkout's file,
which sat on `main` at 83b27a1c (dozens of commits behind). "The hook in main" enabled nothing until the main `main` was
pulled up (`git merge --ff-only origin/main`). Related: `pnpm install` in any worktree rewrites `hooksPath` to that
worktree's path (husky), and after its removal hooks break for everyone (memory `project_worktree_provisioning_gotcha`).
Direction: (a) the `h` wrapper hook must take `.husky/pre-push` from the **current** worktree (`git rev-parse --show-toplevel`),
not from the `hooksPath` directory; or make `hooksPath` relative (`.husky/_`) — check how git resolves a relative
hooksPath in a worktree; (b) in `light-track.md`/`agent-isolation.md` — a step "update the main checkout after merging changes to
hooks". Check: change a hook in a branch, push from a worktree — the log shows the new hook's line without updating the main checkout.

## 158. Subagents of one session share the orchestrator's scratchpad — reviewers' checkouts collide, and the hook won't let them clean up

**Closed (2027-01-02).** PR #2070: standardised own-identifier scratch checkout creation (`mktemp -d`) and literal `git worktree add` across rules and reviewer prompts.

**Partly done (2026-12-24).** PR #1658, #1644: The hook half is done: the worktree ledger lets an agent remove its own scratch checkout. Unique naming is in agent-isolation rules 3 and 4 and overlaps item 134. **Left:** code-review-discipline section 6 still uses one fixed checkout name, and no rule tells an agent to refuse a checkout it did not create.

2026-09-05, PR #646 round 4: spec-reviewer and security-reviewer, launched from the same session, both made a checkout at
`…/<session>/scratchpad/checkout-r4` — the path matched because the harness hands subagents the **parent** session's
scratchpad, not a personal one. The second saw "already exists, clean" and carried on in it; there were no mutations, so it got away with it —
but this is the collision from `agent-isolation.md` §3 (path not derived from the agent's identifier), only the source is not an absolute
path in the prompt but a shared scratchpad. The second half of the same trouble: `cross-agent-blast` only recognises as "own" the worktree
issued at dispatch, and denies a reviewer `git worktree remove` on their own scratch checkout — more than twenty of them
piled up over the session (`git worktree list | grep scratchpad`), and the cleanup falls on the owner.
Required behavior: the checkout name includes a unique token that the agent obtains itself
(`mktemp -d "$SCRATCH/checkout.XXXXXX"`), and the agent refuses to work in a checkout it did not create; the hook treats as
"own" a checkout whose path lies in the current session's scratchpad and whose `.git` file points to the shared repository.
How to verify: two read-only reviewers of the same PR from the same session → `ls $SCRATCH` for each shows different directories;
`git worktree remove` of one's own scratch checkout passes without denial.

## 162. The project row grid at 320 px collapses the name, senior and junior (QA-H-4 on #646, exists on main)

**Closed (2026-12-24).** PR #1726: Below `lg` ProjectRow is a two-column card with wrapping names instead of the five-track grid; project-status-filter-ui.spec.ts covers it.

2026-09-06, manual-qa r4 on #646: at exactly 320 px the five-track `ProjectRow` grid (no breakpoints on main) squeezes
the name/senior/junior columns almost to zero — company "A…", senior "C", the junior shows a bare dot. Reproduces on the "Active" tab
on an untouched seed project, i.e. before the #646 feature; the `project-status-filter` spec §11 forbade touching the
grid in that PR, so five rounds only fixed the status column. The copy reviewer and the designer flagged the same since round 3.
Required behavior: below `lg` the row is a card in a column (foundation.md §10, "table → card-stack"), without a grid of
five tracks; at `lg+` the grid stays as is. How to verify: `/projects` under any role at 320/375 — the company name and the names
read in full, touch targets ≥44×44. A separate task with the design gate Tier 2, not light-track.

**Addendum 2026-09-07 (UX-L-4(r7) on #646).** The label «Нет джуна» is truncated at 768/834 too, not only at 320 —
the same class of defect, a wider range. The designer showed by grid arithmetic that the junior column after #646 became wider
than on main (unconditional 8fr → conditional 7fr/8fr), so this is not a regression of the PR. Frames: branch
`screenshots/pr646-r7-designer`, `pr646-r7-copy-l13-junior-col-834.png`, `pr646-r7-admin-active-junior-col-{768,834}.png`.
Check on closing the item: at 768 and 834 under ADMIN the junior column label reads in full.

## 163. The full `ProjectDto` goes to DROP through the approvals widget (SR-L-6 on #646)

**Closed (2026-12-24).** PR #1693: project-map.util.ts blanks `rate`, `notesGeneral` and `members[].email` for DROP (`hidesJuniorRestrictedFields`), with tests; approvals are read from `/pending`.

`mapProject` masks `rate`/`notesGeneral`/`members[].email` only for JUNIOR, so DROP receives everything SENIOR sees for their
project, and the `PendingProjectApprovalsPanel` widget on the DROP dashboard pulls the full `GET /projects` for the sake of the
approvals list (it does not reach the persist — the key is outside the allow-list). Closed by item 7c (`task-pending-screen.md`):
the widget is moved to the narrow `GET /pending`. If 7c is postponed — narrow `mapProject` for DROP separately.
How to verify: under DROP the `/projects` response contains no `rate`, `notesGeneral`, `members[].email`.

## 164. `drop-distribution-edge.spec.ts` is not idempotent on a reused database

**Closed (2027-01-02).** Verified already fixed on `main`: `apps/e2e/tests/fixtures/api-helpers/contract.ts:160-161` guards on `requiresContract` with the comment "An earlier run on the same database has already signed: signing again answers 409", so the 60/50 scenario no longer throws on a reused database; the spec also restores the default senior share in `finally`.

**Partly done (2026-12-24).** drop-distribution-edge.spec.ts restores the default senior share (propose and approve) in `finally` of every scenario. **Left:** The 60/50 scenario calls signContractAndAcceptTosViaAPI for seed seniorB; on a reused database that contract is already signed, the API answers 409 CONTRACT_NOT_READY and the helper throws (read from the code, not run).

2026-09-06, observation by the #648 coder (fix round 2): a second run of the spec against the same scratch database gives 409 —
the share proposal is already open or confirmed by the first run; on a fresh seed it is green. A property of the scenario from
fix round 1 of #648: the step confirming the proposal by the senior was added without state cleanup. In CI the database is always fresh,
so it is not caught; locally it breaks repeated runs and masks real regressions by retry.
Required behavior: the scenario itself returns the project to its initial state (cancel or reset via the API in
`beforeEach`/`afterEach`) or takes its own project from a fixture. How to verify: two runs in a row on the same database are
green.

## 165. English-language pill `Override` on the project page (COPY-L-14 on #648, outside the diff)

**Partly done (2026-12-24).** The visible text is localized: the catalogs translate the pill to «Індивідуальна» and «Individual». **Left:** The source message is still `<Trans>Override</Trans>` in ProjectInfoRows.tsx (two places), so the item's grep is not empty.

Copy reviewer r3 of #648 (2026-09-06): on the project page next to the senior's share there is a pill with the English word
`Override` — exists on main, PR #648 did not touch it. The `russian-language.md` rule: all visible text is in Russian;
the product term is «личный процент по проекту» / «индивидуальная доля по проекту» (`CONTEXT.md`).
Required behavior: the pill in Russian with the same term as the share form's hints. How to verify:
`git grep -n '>Override<' apps/web/app` is empty; on the project page under ADMIN there is no word `Override`.

## 166. The pre-push hook runs tests against the working tree, not the pushed commit

**Closed (2026-12-24).** PR #1741: .husky/pre-push calls `require_committed_tree` before and after the checks and refuses uncommitted edits.

2026-09-07, observation by the #648 coder (fix round 3): he edited files twice while `pre-push` was running, and the hook tested what
was in the working tree, not the contents of the commit going to origin. The result can be falsely red (an edit
broke a test that is not in the commit) and falsely green (an edit fixed what is broken in the commit).
Required behavior: the hook checks the pushed commit — either it refuses on a dirty tree (`git status --porcelain`
not empty → "commit or stash your edits"), or it runs the checks in a temporary checkout of the pushed sha
(`git worktree add --detach` in `$TMPDIR`). The first is cheaper. How to verify: make a commit, break a test in the working
tree without committing, `git push` — the hook either refuses because of the dirty tree, or passes on the commit's contents.

## 167. E2E specs from `KNOWN_UNSHARDED` are silently broken by branches

**Closed (2026-12-24).** PR #1121: KNOWN_UNSHARDED in check-e2e-shard-coverage.py is empty, and team-share-override and senior-create-default run in a ci.yml shard.

2026-09-07, observation by the #648 coder (fix round 4): a branch changed the behavior of the project override `PATCH` (it now
opens a proposal), and `team-share-override.spec.ts` went red — but CI does not run it: the spec is in the `KNOWN_UNSHARDED`
list of the shard guard `check-e2e-shard-coverage.py`. The breakage was found only by a local run. The same
list holds `senior-create-default.spec.ts`, which has been stale since PR #119: the spec waits for the `user-dialog-submit` button in
create mode, but the button has since rendered only when editing. The "known debt" list has turned into a
list of specs nobody runs.
Required behavior: either return these specs to the shards one at a time, fixing what got in the way, or run
`KNOWN_UNSHARDED` as a separate non-blocking job with an alert so the red is visible. How to verify:
`KNOWN_UNSHARDED` in `check-e2e-shard-coverage.py` is empty, or every spec in it has a job that runs it.

Addendum 2026-09-11 (coder of #664): `accountant-dashboard.spec.ts` cannot pass since 2026-06-21 (#268) — the spec waits for an `<h1>` inside `accountant-dashboard-hub`, but `AccountantDashboard.tsx` has no `<h1>` heading; the spec is in the shard guard's debt list, CI has been silent for three months. Check: the spec is outside `KNOWN_UNSHARDED` and green in its shard.

## 168. Tab label «На подтверждении» and badge «Ждёт решения» on the same page (COPY-L-11 on #646)

**Closed (2026-12-24).** The pending filter label is «Очікують рішення», the same family as the badge «Очікує рішення»; a grep for «На подтверждении» in apps/web/app is empty.

Copy r6 #646 (2026-09-07): the full filter label `STATUS_FILTER_LABELS.PENDING` = «На подтверждении» diverges from the
«Ждёт решения» / «ЖДЁТ ВАШЕГО РЕШЕНИЯ» family on the badges and in the widget of the same page; the short label «Ждут» is already
closer to the product than the full one. Required behavior: one name for one fact — the full label «Ждут решения».
How to verify: `git grep -n 'На подтверждении' apps/web/app` is empty.

Addendum 2026-09-12 (copy r1 on #670, COPY-M-2): (filter label «На подтверждении» ↔ «Ждёт решения»): copy r1 on #670 (COPY-M-2) counted five names for one state — nav «Ждут решения», list row and page badge «Ждёт решения», filter «На подтверждении»; the #646 metric (113.5 px) allows «Ждут решения» without overflow. The decision "not to do it in #670" — so as not to touch the filter spec in someone else's PR; close with a single edit of `STATUS_FILTER_LABELS.PENDING` + the spec.

## 169. Different breakpoint for full labels of the segmented filter: vacancies from 640, projects from 1024 (COPY-L-12 on #646)

**Partly done (2026-12-24).** PR #1686: The vacancies list filter now switches to full labels at `lg`, like the projects tabs. **Left:** The applications filter on `$vacancyId.tsx` and the status toggle in CandidateCard still switch at `sm`; the item asks for one breakpoint for all segmented filters.

The same `SegmentedToggle`: on `/vacancies` full labels from `sm` (640), on `/projects` after COPY-M-13 — from `lg`
(1024; chosen by the Linux font metrics in CI, where 768 and 800 gave a wrap). On one tablet two screens with different
policy. Required behavior: a single breakpoint for all segmented filters (probably `lg`, with
vacancies checked at 768–1023 under Linux metrics in CI). How to verify: both screens at 834 show labels
of the same length.

## 170. The guard-test gate fails on a PR body over 128 KiB

**Closed (2026-12-24).** PR #1652: guard-test-gate.yml has no PR_BODY env; the gate step reads the body from the event file with jq into a temp file.

2026-09-07, PR #646: `guard-test-gate.yml` passes the PR body through an environment variable on the `actions/checkout` step, and
the runner dies with "Argument list too long" (`MAX_ARG_STRLEN` 131072). A body of 134,657 bytes took the gate down; re-running
the same run does not help — the event stores the old body, a new push is needed. Workaround for the moment: the round history
was moved into two archive PR comments. Required behavior: the PR body reaches the script as a file (write
`github.event.pull_request.body` to a file in a step after checkout or read `gh pr view --json body` there), not as
env on the checkout step. How to verify: a PR with a body over 130 KiB and a green `guard-test`.

## 171. Isolation incident: manual-qa started a run in the designer's worktree (#648, final round)

**Closed (2027-01-02).** PR #2078: added `FOREIGN-CWD` guard in `pre-bash-cross-agent-blast.sh` and `cross_agent_blast_analyzer.py` with tests.

**Partly done (2026-12-24).** PR #1660: cross-agent-blast now refuses commands that move into another agent's worktree (FOREIGN-WORKTREE). **Left:** The restart question: the toplevel check runs once at start, and nothing re-checks it after the harness resumes an agent.

2026-09-07: the QA agent of the final round of #648 reported that it ran the first part of the run in the worktree and on the ports of the
designer of the same PR, then "after the harness cut off the response" continued in its own; it rechecked the report in its own worktree,
but read the foreign artifacts (`scratchpad/shots`, `scratchpad/pw`) as a lead. The `agent-isolation.md` mechanics (item 4,
item 7) worked only partially: the `cross-agent-blast` hook does not catch a `cd` into a foreign `agent-*` followed by running
scripts, and the `git rev-parse --show-toplevel` check is done once at start, not after a restart.
To find out: does this reproduce when the harness restarts the agent (resume in a foreign cwd), and is a `pre:bash`
predicate on `cd` into a foreign `agent-*` needed. How to check that it is alive: an agent report in which `Worktree:` does not match the
artifact paths.

## 172. Pre-push typecheck on a docs-only branch requires full worktree provisioning

**Closed (2026-12-24).** PR #653: .husky/pre-push exits before any node or typecheck step when the diff has no app, package, dependency or build-config file.

2026-09-07: an attempt to push a single markdown file to the screenshots branch from a checkout with a `node_modules` symlink from a neighboring
worktree failed in `pre-push`: when root files change (even `docs/**`) turbo considers all packages affected and
runs typecheck, which needs per-package `node_modules`. For docs-only branches that is minutes of `pnpm install` for
zero code. Required behavior: pre-push scopes typecheck by the actually changed files the same way it already
scopes tests (#653): a diff without `.ts`/`.tsx`/`package.json`/lock — no typecheck needed. How to verify: a docs-only
commit is pushed from a checkout without `node_modules` in seconds and without bypassing hooks.

## 173. The docblock of `UsersService.archive` claims the opposite of what the code does (SR-L-6 on #662)

**Closed (2026-12-24).** The docblock of `UserArchiveService.archive` (moved out of UsersService) says a SENIOR archive closes no membership and points to the notArchived predicates; `sets leftAt` is gone from apps/api/src/users.

Security reviewer on #662 (rounds 1 and 3, 2026-09-07): the summary docblock of the `archive` method in `users.service.ts` says that
the cascade for SENIOR "sets leftAt for HR/Acc team_members", while the implementation and the inline comment AC7/AC9 fifteen lines
below say the opposite and call the former behavior "a deliberate removal, not a regression". It is exactly this (archiving a
senior does not close memberships) that gave rise to SR-M-1 on #662 — an archived senior made it to the HR selector. Risk: a maintainer
who trusts the summary will decide that `getAccessibleSeniorIds` already cuts off the teams of archived seniors, and remove the
`notArchived` predicate in `getBoardSeniors`, reopening the leak.
Required behavior: the docblock describes what the code does, or the code does what the docblock promises — decide explicitly.
How to verify: `git grep -n "sets leftAt" apps/api/src/users` is empty, or there is a test next to it that confirms it.

## 174. Impersonation does not clear the query persist, unlike logout (SR-L-5 on #662)

**Closed (2026-12-24).** PR #1334: login-as.tsx, ImpersonationBanner, use-logout.ts and the 401 path all call the shared `purgePersistedBeforeReload`, which deletes the persisted cache before the reload.

Security r2 on #662 (outside the diff): `login-as.tsx` does `queryClient.clear()` and a reload, while `useLogout` additionally
deletes the IndexedDB key `crm-query-cache`. The persist is throttled, and a dump of the ADMIN cache (`projects`,
`interviews`, …) that survived navigation may rehydrate already in the impersonated session. There is no leak today (ADMIN → non-ADMIN in the
ADMIN's own browser), but the two session-change paths are inconsistent, and the cost grows with every new prefix in the persist allow-list.
Required behavior: one shared "reset the session" step for logout and impersonation. How to verify: after "log in as"
there is no `crm-query-cache` key in IndexedDB until the first request of the new session.

---

## Added 2026-09-12 — rounds of #664 (item 6) and #667 (item 7c), items 175–200

## 175. MCP tools inside subagents hang and the agent is killed by the watchdog

**Closed (2027-01-02).** PR #2078: closed in the hooks and guards hygiene pass with regression tests.

2026-09-07: six agents in a row taken down with "Agent stalled: no progress for 600s"; the coder of the 7c API half managed to record the cause: `mcp__codegraph__codegraph_explore` hung for 30 minutes. Earlier, by the same picture, `mcp__eslint__*` and `mcp__playwright__*` were ruled out. Until the cause is found (does the codegraph MCP server index worktree duplicates? an SQLite lock? — see `project_codegraph_adoption`), dispatch prompts and `pm-snippets.md` must forbid all MCP in subagents, and the `mcp-first.md` rule must stipulate an exception for subagents. Required behavior: an MCP call with a timeout (≤60 s) and an error instead of infinite waiting; or a codegraph server that does not block on parallel worktrees. Check: `codegraph_explore` from a subagent in a worktree returns an answer or an error within a minute.

## 176. The `pnpm audit` gate turns the required check red on all PRs when new advisories appear

**Closed (2026-12-24).** PR #1654: check-pnpm-audit has a PR mode: an advisory is a warning when the PR changed no audit input; audit-nightly.yml owns new advisories and alerts.

(2026-09-11: `vitest`/`@vitest/mocker` GHSA-82fw-gwwq-j7x9 fixed in 4.1.11 with the pin at 4.1.8; `@xmldom/xmldom` fixed in 0.8.15). The lockfile did not change, the step was green four days ago — i.e. the gate goes red from the calendar, not from the diff, and blocks other people's PRs. Required behavior: new advisories unrelated to the PR's diff must not turn the PR's required check red — either the gate compares against the main baseline (reddens only what is new relative to main), or the audit lives as a separate job/nightly run with an alert, and on the PR — only a regression relative to main. Check: a PR with no changes in `package.json`/the lockfile is green with a fresh advisory.

## 177. Three inherited discrepancies in identity masking (security r1 on #664, SR-L-3, not in the review body):

**Closed (2026-12-24).** PR #1690: `teamMemberNameFor` is the one contour for the team screen and TEAM_NEW_MEMBER (a senior seeing the drop is an owner decision of 2026-12-18); draft creation writes `impersonatorId ?? id` as author; all with tests.

(1) `TEAM_NEW_MEMBER` gives the senior the drop's `displayName` — `mapTeam` already reveals it, `mapProject` does not; (2) a drop in a drop team can learn the name of a junior that `mapDropTeam` hides; (3) `ProjectsService.createDraft` writes `proposedByUserId: currentUser.id`, whereas the author filter uses `impersonatorId ?? id`. All three predate #664; one explicit "who sees whom" contour is needed for teams, like `mapProject` for projects. Check: tests "a senior does not see the drop's displayName in the notification and in `GET /teams`", "a drop does not see the junior's name", "impersonated ADMIN — author = impersonator".

## 178. `docker-compose.prod.yml` (dormant profile `selfhosted-s3`) pulls `minio/minio:latest` and `minio/mc:latest`, which no longer exist — CLOSED 2026-09-24 (#709)

**Closed:** the MinIO images became unavailable on quay.io too (2026-09-24); by the owner's decision MinIO was removed from the project entirely, the dormant `selfhosted-s3` profile was removed from `docker-compose.prod.yml`, the CI/dev S3 stand is RustFS (#709). The text below is historical.

The images are no longer on Docker Hub (MinIO stopped publishing community images 2025-10; #668 pinned `quay.io/minio/minio:RELEASE.2025-09-07T16-13-09Z` and `quay.io/minio/mc:RELEASE.2025-08-13T08-35-41Z` in CI and dev-compose). Prod is on R2, the deploy pulls only `api nginx`, so it is not an incident now; but enabling the profile will fail on pull. Behavior: the same pin in prod-compose; check — `git grep -n 'minio.*latest' docker-compose.prod.yml` is empty.

## 179. `@xmldom/xmldom` 0.8.15 breaks two resume-extraction specs — the bump is postponed by audit exceptions

**Closed (2026-12-24).** package.json overrides @xmldom/xmldom to >=0.8.15 and the lockfile resolves 0.8.15; pnpm-audit-exceptions.json has no xmldom group left.

Version 0.8.15 breaks two resume-extraction specs (`resume-text-extraction.service.spec.ts`, `resume-render-responsiveness.spec.ts` — the test relies on quadratic behavior that GHSA-8344-3jmq-59r6 is precisely fixing); #668 recorded nine GHSAs in the audit exceptions with a justification. Behavior: bump to ≥0.8.15 together with an edit of the two specs (AutoTest zone) and removal of the exceptions. Check: `pnpm audit` with no xmldom entries in `pnpm-audit-exceptions.json`.

## 180. `apps/api/tsconfig.spec.json` is part of no gate and carries 2227 errors

**Closed (2027-01-02).** Verified already fixed on `main`: scripts/devops/spec-typecheck-baseline.json now reads total=0, files={} (generated 2026-12-27) after e5df285f91 "fix(api): the API spec files have no type errors (#2033)", and the CI ratchet runs at .github/workflows/ci.yml:329 (check-spec-typecheck-ratchet.mjs). The item closes at 0.

**Partly done (2026-12-24).** PR #1743: CI runs check-spec-typecheck-ratchet.mjs against spec-typecheck-baseline.json, so the number cannot grow. **Left:** The baseline still holds 1763 errors; the item closes at 0.

(fix round 2 of #664): that is exactly why a duplicate import (TS2300) in two integration specs survived until review — esbuild/Vitest collapses it, `pnpm typecheck` does not see the specs. The count was about 448 then and 2227 on 2026-12-19 (`pnpm --filter @crm/api typecheck:specs`). A ratchet in CI that refuses a higher number allows the cleanup zone by zone. Required behavior: either the specs are typed cleanly and the config is wired into the CI typecheck, or the config is deleted so as not to create an illusion of checking. Check: `pnpm --filter @crm/api exec tsc -p tsconfig.spec.json --noEmit` → 0 and there is a step in `ci.yml`.

## 181. `resume-render-responsiveness.spec.ts` measures the machine, not the code

**Closed (2026-12-24).** PR #1480: The spec is now resume-render-responsiveness.timing.spec.ts: normal and pre-push runs exclude it, the Timing specs CI job runs it, the gates are ratios within one run, and absolute budgets are skipped unless RESUME_PERF=1.

(same round; caught by DevOps on #668 and by the API coder of #667): absolute thresholds in milliseconds turn pre-push red under parallel agent work (LA 30–130), green on a free machine. Behavior: comparison with a baseline measurement in the same run (a relative threshold) or a skip when `load average` is above a threshold with explicit `skipped` output. Check: three pushes in a row with parallel agents without false redness.

## 182. 23 `NoCoverage` of the mutation gate on #664

**Closed (2026-12-24).** PR #1726: Unit specs exist for the extracted notification-subject-resolver and notification-subject-state.service, and notifications-bell.render.test.tsx clicks the delete button. The mutation gate itself was not run.

22 — the resolver of notification-object existence, covered only by a realdb spec (the gate by construction does not execute it), 1 — the `onClick` of the delete button in `notifications-bell.tsx` (E2E). Per `mutation-gate-integration-specs.md`, thin unit doubles around the same branches are needed. Check: `no-coverage` for these files → 0 without suppressions.

## 183. `scripts/devops/mutation-gate.mjs` contains a literal `\0` byte — `grep` treats the file as binary

**Closed (2027-01-02).** Verified already fixed on `main`: git grep -I -P '\x00' and grep -rlP '\x00' over scripts apps packages both return nothing on HEAD, including apps/api/src/csp-reports/sanitize-url-field.spec.ts (the named residual).

**Partly done (2026-12-24).** mutation-gate.mjs no longer has a raw NUL byte. **Left:** One raw NUL (with another control byte) remains in apps/api/src/csp-reports/sanitize-url-field.spec.ts; replace it with an escape.

(integrator of #667, 2026-09-12; the same defect was in `pending.service.ts` and replaced by an escape sequence): for `grep` the file is "binary", a search over it stays silent. Behavior: no raw NULs in the sources — only `\0` as an escape. Check: `git grep -I --name-only -P '\x00'` is empty (or `grep -rlP '\x00' scripts apps packages` is empty).

## 184. The default `MUTATION_BUDGET_SECONDS=900` silently cuts off the web stage of `pnpm mutation:changed` on a large diff

**Closed (2027-01-02).** Verified already fixed on `main`: `scripts/devops/lib/mutation-options.mjs:44` sets `defaultBudgetSeconds = mode === 'full' ? 14400 : 7200`, so changed mode no longer defaults to 900, and `budgetExceeded` prints `BUDGET EXCEEDED` and fails the gate (`scripts/devops/mutation-gate.mjs:690`).

**Partly done (2026-12-24).** Running out of budget is loud: `budgetExceeded` prints BUDGET EXCEEDED and fails the gate. **Left:** The local default for changed mode is still 900 s; it is neither raised nor computed from the number of mutants.

On a large diff (integrator of #667: the first run died on the budget, a full one requires `MUTATION_BUDGET_SECONDS=7200`). The cutoff must be loud and distinguishable from `PASS`; the local default budget should be raised or computed by the number of mutants. Check: a run with an insufficient budget ends with an explicit `BUDGET EXCEEDED`, not "PASS" and not silence.

## 185. `notifications-popup-overflow.spec.ts` (mocked-auth) does not pass against the dev proxy on non-standard ports

**Closed (2027-01-02).** Verified already fixed on `main`: apps/e2e/tests/notifications-popup-overflow.spec.ts:24 imports test/expect/API_RE from ./fixtures and routes on ${API_RE} (line 52); no localhost/3001 literal remains in the file, so addresses come from the env-driven fixtures like its neighbours.

On the integrator's stand `notifications-bell-trigger` was not found even on `origin/main` (isolation by file substitution). The spec is tied to the default `localhost/3001`; agents bring stands up on 30xx. Behavior: the spec reads addresses from `baseURL`/env, like its neighbors. Check: the spec is green with `API_PORT=3084`/web 3085.

## 186. The legacy producer of `INVOICE_SIGNED` can give a 500 on an already-signed invoice (security r3 on #664, outside the diff)

**Closed (2027-01-02).** Verified already fixed on `main`: apps/api/src/invoices/invoices.service.ts:594-611 writes the notification through notificationsService.emitInTx(savepoint) with the comment "a notification that cannot be written is logged and skipped ... (backlog 186)", inside the same transaction as the signature - the named Left (direct create after the signature) is gone.

**Partly done (2026-12-25).** The INVOICE_SIGNED title is now the constant NOTIFICATION_TITLES.INVOICE_SIGNED and the
name moved to `data`, so a long name cannot overflow the title. **Left:** `signInvoice` still calls
`notificationsService.create` after the signature is stored, not through the `emitInTx` seam. When that call fails the
request answers 500 although the invoice is signed, and a retry answers `INVOICE_ALREADY_SIGNED` (LOW-5 of the gate on
#1869).

(security r3 on #664, outside the diff): the title is assembled as `<displayName> подписал инвойс`; `display_name` is `varchar(255)`, the `notifications.title` column is also `varchar(255)`, a long name overflows the title, `create()` throws after the signature has been recorded and the document redirected — the client gets a 500 on a successful operation. Behavior: the producer through the `emitInTx` seam (savepoint, like the ten new types) and truncation of the title by code points. Check: signing an invoice by a counterparty with a 255-character name → 200, the notification is either truncated or skipped with an ERROR in the log.

## 187. A load error of the team overrides is swallowed under the share figure

**Partly done (2026-12-24).** PR #1693: Both loaders now log the failure and return null, and PendingService and the project DTO then report no percent. **Left:** loadPendingSeniorShare in project-read.service.ts still resolves `effectivePercentAfterApproval` without the team step on a failed load (marked as a shortcut there).

(security r1 on #667, SR-L-2): `loadTeamOverridesForSeniors` in `PendingService` does `.catch(() => [])` — a mirror of the existing pattern `ProjectsService.loadTeamOverridesBySenior`; when the query fails the share resolves without the team override, and the person sees a wrong percentage under the «Подтвердить» button. The form was chosen under the Stryker constraint. Behavior: a failure to load overrides is a response error (or an explicit "share unavailable"), not a silent default; fix both places in one PR. Check: a test "the override query fails → response 5xx/field `viewerSharePercent: null` with a reason", not a number.

## 188. The project page shows the badge «Активный» for `DRAFT` and `REJECTED` (manual-qa r1 on #664, confirmed from main's code)

**Closed (2026-12-24).** ProjectStatusBadge maps DRAFT, REJECTED, ACTIVE and archived to separate labels, and ProjectHero renders it.

(observation of manual-qa r1 on #664; the badge in `$projectId.tsx` is derived only from `archivedAt` — «Активный»/«В архиве», the approval status does not participate; #646 added a banner and decision buttons to the page but did not touch the badge). A light-track candidate right after the merge of #667 (the file overlaps). Behavior: the project page badge repeats the list status (`DRAFT` → «Ждёт решения», `REJECTED` → «Отклонён», `ACTIVE` → «Активный»). Check: under ADMIN open a draft — the badge is not «Активный»; a unit test of the status mapping on the page.

## 189. "Open project" on an already-rejected draft

**Closed (2026-12-24).** PR #1551: `assertAccess` lets the invited senior or drop open a REJECTED project, where the badge says «Відхилений»; a decided approval disables the notification button, and a refused project shows ProjectNotFound instead of a redirect.

(QA-L-1 on #664): the confirmer is redirected to the dashboard without explanation — the `REJECTED` project is not in `visible_projects` for them. Behavior: the route guard shows «Черновик отклонён» (or the notification degrades per §7.4 to «Проект отклонён» without a button), not a silent redirect. Check: SENIOR opens the notification for a rejected draft → sees the explanation.

## 190. Notification registry: branching by `subjectType` and by `type` — two maps of one fact

**Closed (2026-12-24).** PR #1704: NOTIFICATION_EXISTENCE_RULES in the shared registry is a Record over every new notification type, read by the server query and the label, so a type without a rule does not compile.

(security r4 on #664, outside the review body): `loadExistingIds` degrades the contract by `subjectType === 'EMPLOYEE_CONTRACT'` and the status `READY_TO_SIGN`, while `notificationActions` — by `type === 'DOCUMENT_SIGN_REQUIRED'`; the next type with the same kind of object will silently inherit "degrades until READY_TO_SIGN" and the label «Контракт удалён». Behavior: in the registry an explicit map `type → subjectType → existence rule`, the single branching point; the compiler catches a new type (`never`). Check: adding a type with `subjectType: 'EMPLOYEE_CONTRACT'` without an entry in the map does not compile.

## 191. `whitespace-pre-wrap` on notification details makes line breaks in untrusted text (the rejection-reason preview) significant

**Closed (2027-01-02).** Verified already fixed on `main`: `packages/shared/src/schemas/notification-registry/data.ts:70` (`notificationTextPreview`) runs `text.trim().replace(/\s+/g, ' ')` before code-point truncation, so the preview collapses spaces/line breaks server-side as required; `render.ts:68` does the same for the bracketed form.

Safe today (React text, `line-clamp-2`), will become significant if `detail` is rendered without a clamp or substituted into an email (item 7a). Behavior: the preview collapses spaces/line breaks into a single space on the server when truncating. Check: a reason with ten line breaks → one line in the popup and in the email.

## 192. Three copies of amount formatting

**Closed (2027-01-02).** Verified already fixed on `main`: apps/web/app/lib/format-usd.ts and formatAmountForNotification no longer exist anywhere in the repo; apps/web/app/routes/_authenticated/finance/constants.ts:17 imports the shared formatAmount, and format-amount.ts:42-44 routes to the shared formatMoney - one formula. Remaining toFixed(2) hits are currency conversions/rates, not amount-format definitions.

**Partly done (2026-12-24).** `formatMoney` in the shared i18n/format.ts is the one formula: web `formatAmount` and the notification registry call it, and formatAmountForNotification is gone. **Left:** Own two-decimal formatting remains in format-usd.ts, finance/constants.ts, DropFinancePage and CreateTransactionDialog, so the item's grep gives more than one definition.

(code r4 on #664, CR-M-3): `apps/web/app/lib/format-amount.ts#formatAmount`, `apps/api/src/invoices/invoices.service.ts#formatAmountForNotification` and `money()` in the notification registry of `@crm/shared` — one formula (ru-RU, two decimals, thousands space). Behavior: one function in `@crm/shared`, web and api import it. Check: `git grep -n "minimumFractionDigits: 2"` gives one definition.

## 193. The "remove share override" notification does not show the effective percentage

**Closed (2026-12-24).** PR #1693: The producer puts `effectivePercentAfterApproval` and `effectiveIsDefault` into the data, and the registry renders that percent with the default suffix.

(copy r2 on #664, COPY-L-4): «30% → не задана», whereas the screen shows `effectivePercentAfterApproval`. Behavior: the producer puts the effective percentage after confirmation into `data`, the text — «30% → 25% (по умолчанию)». Check: the notification and the screen name the same number.

## 194. Race of the client-side onboarding redirect in `_authenticated/route.tsx` (manual-qa r2 on #664, outside the diff)

**Closed (2026-12-24).** PR #1730: _authenticated/route.tsx holds the page tree behind the onboarding gate until the status is known; route.onboarding-redirect.test.tsx covers it.

(manual-qa r2 on #664, outside the diff): the redirect to the wizard lives in a `useEffect` after the status response, so child routes and widgets manage to mount and hit the API before the redirect (403 `ONBOARDING_REQUIRED` in the console/network). Behavior: the onboarding status is resolved in the route's `beforeLoad`/loader before the tree renders. Check: a user in onboarding opens `/` — not a single request to `/api/pending`/`/api/notifications` before the redirect.

## 195. `cascade-impact-panel.test.tsx` is nondeterministic under a full parallel run

**Closed (2026-12-24).** PR #1350, #1786: cascade-impact-panel.test.tsx is `describe.sequential`, cleans up the overlay and scroll-lock before and after each test, and uses fake timers instead of real waits; the recurrence item 439 is closed. The three loaded runs were not repeated.

(coders of #667 r3 and #664 r2/r5, DevOps #668 — four independent observations on pushes under load): fails on different cases (CP-7; CP-28+CP-29), in isolation 41/41, the full web suite separately — green; in the DOM snapshot `data-scroll-locked` on `<body>` — a leaked Radix overlay of a neighboring test. Behavior: the test is isolated from its neighbors (cleanup of the overlay/`scroll-lock` in `afterEach`, or `test.sequential`/a separate file), green with `--threads` under load. Check: three full `@crm/web` runs in a row at LA > 30 without failures of this file.

## 196. `pnpm test` from the root pulls the full E2E on `localhost/3001`

**Closed (2026-12-24).** PR #1724: Root package.json `test` is `turbo test --filter=!@crm/e2e`, so the e2e package is out of the unit run.

(coder of #664 r5 ran it accidentally: hundreds of `ECONNREFUSED`, and with a live stack on the default ports it would have hit it): the root script must not include `@crm/e2e` by default — E2E is run explicitly (`pnpm --filter @crm/e2e test`). Check: `pnpm test` in the root does not bring up Playwright.

## 197. A new unconditional request in the layout breaks all mocked-auth specs with a redirect to `/login` (#667, fix round 5)

**Closed (2027-01-02).** Verified already fixed on `main`: apps/e2e/tests/navigation.spec.ts:407-431 carries the section "Backlog 197": for six roles it aborts anything no mock answered and asserts the unmocked set is empty, so a request bypassing mockAuthAs now fails a test. Added by a23a4d2fb9 (#1968).

**Partly done (2026-12-24).** The `e2e` matrix in ci.yml has `fail-fast: false`, so one red shard no longer hides the others. **Left:** No guard test fails on requests that bypass the `mockAuthAs` mocks.

The nav badge «Ждут решения» sends `GET /api/pending` on every authenticated page; `mockAuthAs` did not mock it → the request went to the real API without a cookie → 401 → the axios interceptor sends the user to `/login` in the middle of a click. The shard `E2E (drop-finance)` was red on every PR head, the other shards were cancelled by fail-fast and never checked, and the redness was considered "a flake outside the diff" for three rounds. Closed with a mock in fix round 5, but the class of defect repeats (the same scenario for `/notifications` is described in the fixture itself). Behavior: a guard — a test that brings up a page under `mockAuthAs` and fails on any request that went past the mocks (`page.on('request')` to `API_RE` without a handler), or fail-fast in CI is turned off for E2E shards so a red shard does not hide the rest. Check: a new `api.get` in `nav-sidebar`/`notifications-bell` without a mock → red guard before CI. Diagnostic lesson: verify "a flake outside the diff" by correlating mock/real login over the list of failed specs, not by a rerun.

## 198. `pending.spec.ts` (#667) is flaky with `--workers>1`

**Closed (2026-12-24).** PR #1724: pending.spec.ts has a per-test `senior` fixture that creates and deletes its own SENIOR. Code read only; the --workers=4 run was not repeated.

The tests share one seed SENIOR, neighboring cases create/delete his projects between reads of the nav badge — the badge assertion fails both ways (`Expected 2/Received 1`, `Expected 0/Received 1`); with `workers=1` (parity with CI) 8/8. Proven by isolation on the pre-round head (coder r4). Behavior: each test — its own SENIOR/projects from a fixture (as in the `drop-*` specs), no shared state. Check: `--workers=4 --repeat-each=3` is green.

## 199. The degraded "Ждут решения" row for an unknown `kind` does not say what to do

**Closed (2026-12-24).** PR #1726: `metaLinesFor` in PendingItemRow.tsx returns a 'refresh the page to see details' line for an unknown kind; covered in PendingItemRow.test.tsx.

(copy r3 on #667, COPY-L-7, LOW — the reviewer did not insist; postponed so as not to run the gates again in the merge window): on a client/server version mismatch the person sees «Запрос на действие · N минут назад» without buttons and without advice. Behavior: a second line in the same style as «Доля неизвестна. Обновите страницу.», — «Обновите страницу, чтобы увидеть подробности.» (a reload pulls a bundle that knows this kind). Check: a response with `kind: 'FUTURE'` → a row with the hint, the other rows intact.

## 200. `resumes-rbac.integration.spec.ts` («finished PDF is served from storage») fails in CI on a docs-only commit

**Closed (2026-12-24).** PR #1339: `settle()` in resumes-rbac.integration.spec.ts waits for `pdfRenderStatus` READY or FAILED with `vi.waitFor` before the read.

(#667, head `0a789508`, job `Integration Tests (Postgres)`; on the previous head with the same code — green): `getRenderedPdf` returned `ready: false` — the render queued by the save had not finished by the time of the read; the test waits for completion by time, not by event/state polling. The resume autosubmit code is paused — do not fix the product, fix the test. Behavior: the test waits for `ready: true` by polling with a timeout (or explicitly drains the render queue), not by a single read. Check: five runs of the file in a row on a loaded runner without failures.

---

## Added 2026-09-12 (evening) — #670 (project status badge) and the merge of #664/#667, items 201–204

## 201. The project page shows «Отклонён» without a reason and «Ждёт решения» without "whose" (COPY-M-3 on #670)

**Closed (2026-12-24).** `ProjectHeaderApprovalNote` (ProjectApprovalBanners.tsx, mounted in ProjectHero.tsx) shows the rejection reason or whose decision is awaited, via `resolveProjectApprovalCaption`.

(copy r1 on #670, COPY-M-3): the list row under ADMIN shows both the rejection reason and "from {senior}", while the project card after #670 — only the status word. The data is already in `ProjectDetailDto` (`rejectionReason`, `seniorApprovalPending`, `dropApprovalPending`). Behavior: next to the status badge — the rejection reason (for those to whom it is visible in the list) and who has not yet decided. Check: ADMIN opens a rejected project → sees the reason; a draft → sees whose decision is awaited.

## 202. "Drop-проект" next to "Rejected" — role in Latin letters vs. the glossary's «Дроп» (COPY-L-1 on #670)

**Closed (2026-12-24).** The badge in ProjectHero.tsx reads «Проєкт з дропом»; a grep for the old `Drop-проект` in apps/web is empty.

(copy r1 on #670, COPY-L-1, outside the diff): the project header badge writes the role in Latin letters, while the `CONTEXT.md` glossary says «Дроп»; the English word drop ("to discard") next to the red neighbour reads as a second rejection. Behaviour: «Дроп-проект». Check: `git grep -n 'Drop-проект' apps/web` is empty.

## 203. Project status visuals are duplicated between `ProjectStatusBadge.tsx` and `ProjectRow.tsx` (CR-L-1 on #670)

**Closed (2026-12-24).** PR #1726: ProjectRow.tsx takes `projectStatusBadge` from ProjectStatusBadge.tsx; the amber class has one definition outside tests.

(code r2 on #670, CR-L-1, LOW): the Tailwind colour classes and icon choice (`Clock`/`XCircle`) for `DRAFT`/`REJECTED`/archive are repeated literally in two files, the only shared source is a comment. Behaviour: a single function `projectStatusVisuals(status)` (colour + icon + label) imported by both the list row and the page header. Check: `git grep -n 'lucide-clock\|amber-500/10' apps/web/app/components/projects` yields one definition.

## 204. Integration specs assemble services by hand and break when a constructor changes in a neighbouring PR

**Closed (2027-01-02).** Verified already fixed on `main`: Repo-wide grep for `new ApprovalsService(` now only hits `apps/api/src/approvals/__test-helpers__/build-approvals-service.ts:20`; `project-write-race.realdb.integration.spec.ts` uses the shared builder.

**Partly done (2026-12-25).** PR #1704: Shared builders `buildApprovalsService` and build-projects-service.ts exist in
`__test-helpers__`. **Left:** only `project-write-race.realdb.integration.spec.ts` still calls `new ApprovalsService(`
directly; no written rule says that the merge coder runs the full integration suite.

(2026-09-12: `pending.integration.spec.ts` from #667 failed on the merged branch of #664 with `Cannot read properties of undefined (reading 'emitInTx')` — #664 added `NotificationsService` to the `ApprovalsService` constructor; seven other specs already carry `makeNotificationsStub()` — i.e. the same fix is repeated file by file). Neither pre-push (scoped by diff) nor the merge coder (ran only the `notifications` specs) saw this — CI caught it. Behaviour: one test-service factory (`buildApprovalsService(db)` / `buildProjectsService(db)` in `__test-helpers__`) imported by all integration specs, so that a new dependency is added in one place; plus a rule for the merge coder — run the full `integration.spec` on a scratch database, not just the module of their own PR. Check: `git grep -n 'new ApprovalsService(' apps/api/src --include='*.spec.ts'` yields one place — the factory.

---

## Added 2026-09-13 — deferred from #673 (position 7a), items 205–208

## 205. An impersonated ADMIN changes an employee's channel settings with no trace (SR-L-3 on #673)

**Closed (2026-12-24).** PR #1693: The PUT preferences handler in notifications.controller.ts calls `denyUnderImpersonation` (403 plus an audit row).

(security r1 on #673, SR-L-3, LOW): `PUT /notifications/preferences` takes `userId` from the session, and under "log in as" the session is the employee's; `locked` types are protected, the rest are changed on behalf of the employee with no "who" record. Behaviour: impersonation audit — either forbid changing settings under impersonation, or record `impersonatorId` in the log; decide together with the general impersonation trail. Check: under "log in as", toggling a channel is either 403 or an audit row with two ids.

## 206. Third-party actions in `deploy.yml` are pinned by tag, not SHA (SR-L-5 on #673)

**Closed (2026-12-24).** PR #1650: Every non-local `uses:` in .github/workflows is a 40-hex commit SHA; a grep for `@v` refs is empty.

(security r1 on #673, SR-L-5, LOW; the convention of the whole file): a moved tag is a supply-chain risk. Behaviour: all third-party actions in workflows pinned by full SHA with a version comment, in one PR. Check: `grep -nE 'uses: .*@v[0-9]' .github/workflows/*.yml` is empty.

## 207. Four Russian `logger.*` strings in `notifications.service.ts` (COPY-L-7 on #673, from #664)

**Closed (2026-12-24).** A grep for Cyrillic in `logger.*` calls across apps/api/src is empty, and notifications.service.ts has no Cyrillic. The closing PR was not identified.

(copy r2 on #673, COPY-L-7, from #664): per the `russian-language.md` rule, log strings are in English (173 precedents). Behaviour: translate the four strings in one commit. Check: `git grep -nP '(logger|this\.logger)\.(warn|error|log)\(.*[А-Яа-я]' apps/api/src` is empty.

## 208. The "action-required" email goes out without checking that the approval is still current (assumption A1 on #673)

**Closed (2026-12-24).** `decideDelivery` in notification-email-outbox.ts returns `STALE` when the subject no longer needs the action; the integration spec asserts `STALE`.

(position 7a, orchestrator's assumption A1 on #673): the cron sends the "action-required" email as is, even if by the time of the tick the proposal has already been withdrawn/decided (`notification-subject-resolver.ts` can tell these apart for the popup). Behaviour: before `send`, resolve the object's state with the same resolver; withdrawn/decided → `SKIPPED/STALE` (a new reason code). Check: propose a share → cancel before the tick → row `SKIPPED/STALE`, no email.

## Added 2026-09-19 — tails of the notifications epic (#677, #678) and the 2026-09-13 session, items 209–214

Closed in these same PRs: 168 and 201 — #677 (the "Ждут решения" label, approval caption in the project header);
205 and 208 — #678 (notification settings under "log in as" are view-only; `SKIPPED/STALE` before sending).

## 209. Background wait loops of subagents outlive the agent and pile up in the orchestrator's session

**Partly done (2026-12-24).** The `pre:bash:unbounded-wait` hook and light-track.md refuse unbounded loops, and reap-zombie-devservers.sh sweeps dev servers and scratch-root processes. **Left:** No cleanup of a finished agent's leftover waiting processes tied to its removed worktree, and no PID-based wait instruction in the coder prompt.

(observation 2026-09-12/13 and 2026-09-19: in a day, up to seven dead `until … sleep` loops from fix-round coders — "Wait for mutation gate", "Collect unit suite numbers" for 5–13 hours; the owner asked twice to clean them up). Mechanics: the coder starts the mutation gate or a suite in the background and waits with a loop `until ! pgrep -f mutation-gate.mjs` (catches its own command by substring — never terminates) or `until grep … <log in the worktree>` (the worktree was removed by the harness after the agent finished — the file is no longer appended to). The harness removes the worktree but not the agent's processes. Behaviour: (1) in `pm-snippets.md` and coder prompts — wait by PID (`wait <pid>` / `kill -0 <pid>`), not by `pgrep -f` substring, and kill your own background commands before the final report; (2) a cleanup script after the agent finishes — kill processes whose `cwd` or command points at its worktree or whose log lies in a removed directory (model — `reap-zombie-devservers.sh`; Architect zone). Check: an hour after a coder finishes, among the descendants of the claude process there is no `until … sleep` older than ten minutes.

## 210. Query persistence stores `GET /projects/:id` whole — with `effectiveTeam` and participants' e-mails (SR-M-1 on #677)

**Closed (2026-12-24).** PR #1728: `PERSISTED_KEY_PREFIXES` no longer contains `projects`; `shouldDehydrateQuery` is exported and exercised by the test.

(security r1 on #677, SR-M-1, pre-existing): the `projects` prefix in `PERSISTED_KEY_PREFIXES` (`__root.tsx`) also covers the page key `['projects', projectId]`, so the `findOne` response goes into the IndexedDB `crm-query-cache`, although the allow-list comment explicitly forbids persisting team member data (that is why `teams`/`team`/`user-team` were removed from it). Behaviour: the project list is persisted, the detail page is not (a separate prefix for `findOne` outside the allow-list, or `shouldDehydrateQuery` by key length); a pin test in `persisted-key-prefixes.test.ts` via the real `shouldDehydrateQuery`. Check: after opening a project page there is no `effectiveTeam` in IndexedDB.

## 212. Decisions on approvals under "log in as" are not restricted in any way (SR-L-2 on #678) — owner's decision

**Closed (2026-12-24).** PR #1693: project-share-change.service.ts, senior-share-change.service.ts and project-draft.service.ts call `denyUnderImpersonation` on approve and reject.

(security r1–r3 on #678, SR-L-2, LOW; A3 — money and shares): after #678 notification settings under impersonation are view-only, while `approve|reject` for a share (`senior-share-routes.ts`) and for a project do not check `impersonatorId` — an admin under "log in as" can confirm or reject on behalf of an employee with no trace. Behaviour — per the owner's decision (question in the decision brief): either forbid (403 as for settings), or allow with `impersonatorId` recorded in the approval row or in an audit. Do not create a task until answered. Check: under "log in as" `POST …/approve` → 403 or an audit row with two ids.

## 213. Project header at 320: a long rejection reason reads as a column (COPY-L-4 on #677)

**Closed (2026-12-24).** PR #1726: ProjectHero.tsx uses `flex-wrap` with full-width text under the logo on phones, and the reason has `basis-full` (comment names backlog 213).

(copy r3 on #677, COPY-L-4, LOW, pre-existing): a text column of ~150 px next to a 56 px avatar; a 200-character rejection reason makes 11 lines. The "avatar + column" layout existed before the PR; #677 fixed 640–1023 (header stack up to `lg`), left the mobile width untouched. Behaviour: on mobile the avatar above the text, or smaller, so that the reason takes the screen width. Check: `/projects/:id` of a REJECTED project with a reason of 200+ characters at 320 px — the reason is not narrower than 80% of the header width.

## 214. `TelemetryErrorsService.recordError` does not sanitize `meta` (SR-L-5 on #678)

**Closed (2026-12-24).** PR #1704: `recordError` passes its meta through `sanitizeMeta`.

(security r3 on #678, SR-L-5, LOW, a telemetry property): `recordError` trims and cleans `message`/`stack`, but puts `meta` in raw and `mapErrorRow` hands it out to the digest; the safety of `meta.reason` rests on callers' discipline (`safeErrorReason` on the Resend path, a fixed string on the `decideDelivery` path), not on mechanics. Behaviour: string fields of `meta` go through the same `sanitizeAndTruncate` inside `recordError`. Check: `meta.reason` with an e-mail and 10 KB of text → the telemetry row has no address, the length is bounded.

## Added 2026-09-19 (evening) — #680 (decisions under "log in as") and the i18n audit, items 215–221

Context: on 2026-09-19 the owner decided that under "log in as" an admin does not make decisions on behalf of an employee; #680 closed the contract,
terms of use and invoice (share and project were closed earlier). Below is what review found nearby and what did not make it into the PR.

## 215. Denials under "log in as" on consent paths leave no trace (SR-L on #680)

**Closed (2026-12-24).** PR #1693: common/impersonation-denial.ts writes one `user_audit_log` row (actor, target, code, path) for contract, invoice, terms, project, share and preference refusals.

(security r1/r2 on #680, LOW): the 403s for share, project, contract, terms and invoice are not written to the audit — an admin who tried to decide for an employee is invisible. Behaviour: one audit record "denial: actor, target, path" for all five paths, from one helper. Check: an attempt under "log in as" → an audit row with two ids and the path name.

## 216. `POST /payout-requests` under "log in as" is not blocked (SR-L on #680)

(security r2 on #680, LOW): the fifth surface of the same class — a payout request is created on behalf of an employee; the artifact is reversible and attributes the real operator, hence LOW. The owner's general decision → 403 with the same pattern (a shared literal in `packages/shared`, check as the first line of the service, a disabled button with an explanation on the client, a test for propagation of `impersonatorId` from the controller). Check: `POST /payout-requests` with a JWT that has `impersonatorId` → 403, no row.

## 217. Contract language is determined by the heuristic "is there a pipe table in the body" (i18n audit, `api` slice)

**Partly done (2026-12-24).** The fallback text is now «не вказано». **Left:** contract-pdf.service.ts still decides by the `isBilingualBody` heuristic; the template has no language field.

(audit `docs/architecture/2026-09-19-crm-i18n-audit.md`): `contract-pdf.service.ts` chooses the document language by the shape of the template body; Russian `'не указано'` is substituted inside a Ukrainian contract. Behaviour: an explicit language field on the contract template; substitutions go by it. Outside the i18n milestone (contracts are separate, see spec §1 item 5). Check: a template without a table, marked `uk`, renders in Ukrainian.

## 218. Four 403s under "log in as" do not name the way out (COPY-L-2 on #680, owner's decision)

**Closed (2026-12-24).** PR #1693: The uk catalog texts for the terms, contract, invoice, project, share and preference impersonation refusals all end with the same way-out phrase about returning to one's own profile.

(copy r2 on #680, LOW): the share/contract/terms/invoice texts explain "why not", but not «выйдите из режима «войти как» — и сделайте от себя». The fix pulls in all four literals at once and the shape of the family; owner's decision. Check: each of the four texts ends with an action.

## 219. The "not allowed" banner at 320 leaves «сам.» as a single word; take 320 screenshots as a full page (COPY-L-3 on #680)

**Closed (2026-12-25).** PR #1693 changed the banner text, and `responsive-design.md` now asks for a full-page
screenshot at 320.

(copy r3 on #680, LOW): at 320 the last line of the invoice banner is a single word; in viewport screenshots the banner is out of frame, and the review checked against the previous round's screenshot. Behaviour: (a) when editing the literal family (218), check the line wraps at 320; (b) in the coder's task — "320 screenshot as a full page (`fullPage: true`)". Check: the 320 screenshot contains the whole banner, the last line is not a single word.

## 220. Invoice type twice in the invoice dialog header (COPY-L-6 on #680, pre-existing)

**Closed (2026-12-24).** invoice-detail-dialog.tsx has the title «Рахунок» with the amount in the description; the type appears only in the Badge.

(copy r3 on #680, LOW): the dialog title and the badge next to it print the same type; at 320 the duplication is more noticeable. Behaviour: the type once (the badge), the title — «Счёт» + number/amount. Check: in the dialog header the type word appears once.

## 221. The leftover «инвойс» against the glossary's «Счёт» (copy r3 on #680)

**Partly done (2026-12-24).** User-facing text in apps/web and invoices.service.ts is clean. **Left:** The word remains in code comments and in the seed templates contract-hr, contract-junior and contract-manager, so the item's grep is not empty.

(copy r3 on #680; `CONTEXT.md` keeps «Счёт», with «инвойс» under `_Avoid_`): after #680 «инвойс» remained in `document-card.tsx`, `document-detail-dialog.tsx` and `upload-document-dialog.tsx` (`INVOICE: 'Инвойс'`), `documents.tsx` (filter and empty state), the public invoice verification page, `ArchiveConfirmDialog.tsx`, and in the API — in the notification title and the exception texts of `invoices.service.ts`. It will be closed by the i18n wave `web-docs-notify`/`api` or by a separate earlier PR. Check: `git grep -n "нвойс" -- apps/web/app apps/api/src` is empty.

## 222. `AC2 — «Просмотр» открывает диалог с PDF-превью` is red on `origin/main` independently of the i18n migration (task-i18n-3c-pr2, fix-round A CI-E2E)

**Closed (2026-12-24).** The AC2 test in vacancies.spec.ts is no longer skipped and runs in the E2E projects shard, which was green in the last successful main CI run.

(fix-round A on PR #725, isolation on `origin/main` with the same scratch stack): the test expects `candidate-resume-preview-error` not to appear after opening the resume preview dialog — it fails in isolation on `origin/main` (detached checkout, prod-build, same scratch stack), i.e. before the vacancies i18n edits. The cause is not the text but the preview pipeline: the presigned resume URL via S3/RustFS does not resolve in the test environment. `VacancySheet.tsx`/`use-vacancies.ts`/`ResumePreviewDialog.tsx` (this PR) touch neither the blob pipeline nor `PdfPreview`. Behaviour: `PdfPreview`/the presigned resume URL resolves in the scratch/CI environment the same way as in prod. Check: the same test on `origin/main` is green after the preview pipeline fix.

## 223. `CandidateCard` — the button row in the card footer is clipped at 320px (uk) (task-i18n-3c-pr2, fix-round A WIDTHS)

**Closed in fix-round B of the same PR #725 — fixed in the text, not as a separate task.**
`CandidateCard`'s status toggle and resume button got a breakpoint swap (short forms
«Перегляд»/«Відмова»/«Завантажити» at <640px, the same catalog entries already present in `$vacancyId.tsx`
and in `CandidateCard`'s own preview button — not new ids) — the same technique by which
the `$vacancyId.tsx` applications filter had already solved an identical defect (PR #396). Re-verified with a live
Playwright pass at 320/375 (uk): `document.documentElement.scrollWidth === clientWidth` on every
screen, the action row fully in frame.

(fix-round A on PR #725, live Playwright pass 320/375/1440 × uk/en on `/vacancies/:id?tab=applications`): the Ukrainian text of the candidate card footer buttons is longer than the original Russian — at 320px the row is visually truncated (not a horizontal page scroll, but local clipping inside the card). The other vacancy screens (list, form, details, SEO, translations) are clean at all tested widths × locales. Behaviour: the `CandidateCard` action row is not clipped at 320px in any of the uk/en locales. Check: a screenshot of `/vacancies/:id?tab=applications` at 320px (uk) — the candidate card button row fully in frame.

## 224. `@xmldom/xmldom` 0.8.x high CVE transitively from `mammoth` — a simple override breaks DOCX parsing (gardener #8, 2026-10-05)

**Closed (2026-12-24).** The `@xmldom/xmldom` override and lockfile give 0.8.15, and pnpm-audit-exceptions.json has no xmldom group left; backlog 288 records the rebuilt DOCX spec passing.

(codebase-gardener, category #8 Security; verified by fact): `pnpm audit --prod` gives a series of HIGH/MODERATE on `@xmldom/xmldom` (injection + ReDoS/quadratic-parsing, DoS class). The source is the direct dep `mammoth` (DOCX→text for resumes, `resume-text-extraction.service`): mammoth requires `@xmldom/xmldom@^0.8.6`, there is no patched 0.8.x (the fix is only in 0.9.x), bumping mammoth to latest does not help. **Verified:** `pnpm.overrides` on `@xmldom/xmldom@^0.9.12` closes the CVE in the audit but breaks extraction (10 specs of `resume-text-extraction.service.spec.ts` go red: AC1/zip-bomb-guard/AC5/concurrency limit; the `sandboxed-process` worker fails with exit 1); on a clean main the same file is green. So mammoth 1.12 is incompatible with the xmldom 0.9 API. **Exposure (why not a blocker):** server-side DOCX parsing only from authenticated users; input is bounded by the zip-bomb guard and an isolated worker with memory/time limits; there is no unauthenticated surface. **Owner's decision (put into the decision brief 2026-10-05):** (1) accept the bounded risk until mammoth upstream moves to xmldom 0.9; (2) a Coder task — root-cause the exit 1 under xmldom 0.9, `pnpm patch` mammoth if needed; (3) replace mammoth. Closing check: `pnpm audit --prod` without @xmldom/xmldom HIGH AND `resume-text-extraction.service.spec` green.

## 225. `resume-glyphs.ts` — O(n) `includes()`+`push()` instead of a Set in three helpers (gardener #9, bounded — a note, 2026-10-05)

**Closed (2027-01-02, obsolete).** Superseded by the recorded runbook decision: bounded resume text (<5 KB) gets zero real gain from a `Set` in the security-sensitive glyph sanitizer (PR #504).

(codebase-gardener, category #9 Performance; severity LOW — bounded data): in `findUnrenderable`/`toRenderableText`/`toRenderableDeep` unique characters are accumulated through `string[]` + `if (!arr.includes(ch)) arr.push(ch)` — O(n²) in the number of unique glyphs. The data is bounded (resume text, usually <5 KB), so by the runbook rubric (`code-reviewer.md` Step 3: bounded collections = a note, not a blocker) — **deliberately NOT fixed**: a Set replacement gives zero real gain at 5 KB, and the file is a glyph sanitizer (a past security finding of a glyph-check bypass, PR #504), where preserving behaviour matters more than micro-optimisation. Behaviour on closing (if the function is extended to large texts): `out`/`dropped` → `Set<string>`, `.includes`/`.push` → `.has`/`.add`, result identical. Check: `resume-glyphs` tests green, function output byte-for-byte the same.

## 226. Remainder of the gardener sweep of 2026-10-05 — tail (non-giant) + giants human-planned

**Partly done (2026-12-24).** The giant services, $projectId.tsx, UserDialog.tsx and the DB schema are split, and skills-invocation.md is trimmed. **Left:** coder.md and code-reviewer.md are still long, there is no composite action under .github/actions, and .claude/tasks still holds about 100 files.

(codebase-gardener; detailed list from the previous session, verified by fact — the audit systematically overstated volumes, check with grep/du before dispatch). Merged: #1 scope of rules/common (#776), #2 CONTEXT.md (#773), #3 dead root docs (#772), #5/#6 CI (#780), #8 dead-code e2e (#778), #10 dedup (#779), #11 dead exports (#778), #18 prod-any (#781); + efficiency axis in code-reviewer (#777), PM removal (#775), runbook (#782); #7/#9 deps = PR #783. **Remainder (non-giant):** #16 de-flake E2E misc — **the premise "flakes steadily" is NOT confirmed by the 2026-10-05 records** (recent misc failures = a real regression of #783 resume-paste/CodeMirror, not a flake); evidence is needed before de-flaking (intermittent pass/fail on one commit). #17 compressing agent docs (`coder.md` 418 / `code-reviewer.md` 358 / `skills-invocation.md` 169 lines) via writing-for-agents — Architect zone, token ROI; **deferred: reforming live agent docs mid-loop of vacancies is risky** (these agents are actively running Phase 2). #12 composite CI action (6 workflows duplicate node-setup) — low ROI + workflows-scope merge risk. #19 cleanup of `.claude/worktrees` (git list ~50) + `.claude/tasks` (**592K, not 2.4MB**) — removing a worktree from main is blocked by the agent-isolation hook → owner's prerogative with literal paths. #20 stale references/comments — mostly done by #778/#779, the remainder is pointwise. **Giants — HUMAN-PLANNED, NOT auto:** #13 split `schema.ts` (~3.6k), #14 split `transactions.service.ts` (~9.4k), #15 split `users.service`/`projects.service`/`$projectId.tsx`/`UserDialog.tsx`. The weekly `codebase-gardener-weekly` (Mon 06:01) reopens the audit by itself — it will pick up the tail #12/#16/#17/#19/#20. New findings of this session: [[224]] xmldom CVE, [[225]] resume-glyphs O(n).

## 227. The worktree-ownership ledger records before the command runs — a PostToolUse companion would close the residual (from PR #1025, 2026-10-18)

**Closed (2026-12-24).** PR #1658: post-bash-worktree-ledger.sh with lib/worktree_ledger.py records a tree after git created it, including variable paths; covered by test-post-bash-worktree-ledger.sh.

(orchestrator + code-reviewer delta on PR #1025; severity LOW, disclosed by the author rather than found). `pre:bash:cross-agent-blast` now decides whether an agent may remove a scratchpad checkout from a ledger it writes itself: it appends the calling `agent_id` against the literal path when it watches `git worktree add`, and `remove` permits only what is recorded against that same id. Because the hook runs **before** the command, a `git worktree add` that then fails for an unrelated reason (a bad commit-ish) still leaves a line for a path that was never created; a sibling agent later choosing the **same literal absolute path** could have that tree removed. The recording rule already narrows this hard — the target must be literal, absolute, strictly below the scratchpad root by at least one component, and must not already exist — so a live sibling checkout is never recordable, and the damage is bounded to one scratchpad directory. **Why it is a note and not a blocker:** it needs two agents to independently choose one name, and the isolation rule now asks each agent for a name of its own instead of the shared `$SCRATCH/checkout`. **The closing shape:** a PostToolUse companion that records only after git reports success, which removes the "recorded but never created" state entirely. **Check on closing:** a hook copy whose `add` is made to fail must leave no ledger line, proven by a case that goes red without the companion.

## 228. Agents cannot remove their own scratchpad checkouts until #1025 merges — three in one day, and they accumulate (2026-10-18)

**Closed (2026-12-24).** PR #1658: The worktree ledger keys the main thread by session_id and records trees really created; covered by test-post-bash-worktree-ledger.sh.

(orchestrator, observed by fact; severity LOW, self-closing). Three review agents in one session reported that `git worktree remove` on their **own** checkout was refused by `pre:bash:cross-agent-blast`, so each left a registered worktree behind. This is the defect PR #1025 fixes, observed in the wild rather than in a test: before that PR the hook recognised only an agent's primary worktree, so a reviewer's legitimate cleanup of a checkout it created itself was indistinguishable from an attempt on a sibling's tree. Agents correctly declined to force it. **Consequence while it lasts:** registered-but-unused worktrees pile up in the session scratchpad, which is the same accumulation already recorded in [[226]] item #19, and the sweep is the owner's prerogative because removing a worktree from the main checkout is itself refused by the isolation hook. **Partly closed by #1025, and the remainder is measured, not assumed.** After that merge an agent's own recorded checkout is removable, because the ledger keys ownership on the `agent_id` the harness supplies. The **orchestrator's** own checkouts are not: the main thread has no `agent_id`, so nothing is ever recorded for it, and removing a checkout it created itself is refused with `WORKTREE-REMOVE` — "not your worktree" — rather than with the unrecorded-path refusal. Verified by running it on the merged hook. So the sweep stays owner-only for orchestrator checkouts. **The closing shape** is whatever makes a main-thread checkout attributable; the PostToolUse companion in [[227]] is the natural place, since it would record after git reports success and could key on the session rather than the agent. **Check on closing:** the orchestrator creates a checkout in its own scratchpad and removes it in the same session without a refusal.

## 229. The "Label PR on CI failure" step fails on PRs that touch `.github/workflows/**` (2026-10-18)

**Closed (2026-12-24).** PR #1652: One `ci_failed_label` job owns the label, and each of its `gh` calls fails soft.

(orchestrator, observed by fact; severity LOW). On a PR whose diff includes workflow files, the aggregating `Typecheck · Lint · Unit Tests` job showed two failed steps: `Aggregate leg results`, which is the honest reflection of another red leg, and `Label PR on CI failure`, which is the labelling step itself erroring. On a sibling PR with no workflow files in the diff the `ci-failed` label was applied normally. The likely cause is the same `GITHUB_TOKEN` restriction that already prevents auto-merge on workflow-touching PRs, surfacing here as a failed label write rather than as a skipped one. **Why it matters beyond noise:** a failing labelling step adds a second red entry that does not correspond to a defect, which trains readers to discount red checks — and the `ci-failed` label is what the orchestrator uses to tell a real failure from a stale one. **The closing shape:** let the step fail soft, or skip it when the token cannot label, so the only red is the leg that actually failed. **Check on closing:** a PR touching a workflow file reaches exactly one red check for one real failure, and the aggregator reports no step error of its own.

## 230. Input and button outlines fail the non-text contrast criterion across the CRM (from the Task 0.1 design, 2026-10-18)

**Closed (2027-01-02).** PR #2081: documented the `border-border` ban in `docs/design/foundation.md` and fixed the checkbox border in `invoice-detail-dialog.tsx`.

**Partly done (2026-12-24).** The `--input-border` token exists in styles/globals.css and form-field.tsx uses it. **Left:** input.tsx, textarea.tsx and the outline variant in button.tsx still use `border-border`; the low-contrast pair is noted only in SourceSwitchCard.tsx, not banned in the design system.

(ui-ux-designer, found while specifying the vacancy-queue screen; severity MED — accessibility, CRM-wide, inherited).
The outline of form inputs and outlined buttons measures **1.17:1** against the card background in the dark theme.
WCAG 2.2 success criterion 1.4.11 (non-text contrast) asks for **3:1** for the boundary of a component a user must
identify in order to operate it — an input whose edge cannot be seen is an input a low-vision user cannot find.
**Why it is a backlog item and not a fix inside that PR:** it is not introduced by the queue screen; it comes from the
shared shadcn/ui components and the border token in `globals.css`, so a local override on one screen would make the
CRM inconsistent rather than accessible. The fix belongs at the token level, where it reaches every form at once.
A related pairing the same design forbade locally: `muted-foreground` text on a `secondary` surface measures
**4.23:1**, below the 4.5:1 for body text. **Check on closing:** the border token used by inputs and outlined buttons
reaches 3:1 against every surface it sits on, measured from the token values, and `muted-foreground` on `secondary`
either reaches 4.5:1 or the pairing is banned in the design-system notes.

## 231. The deploy-freshness guard has never fired in the wild, and the one outage that should have tested it closed first (2026-10-19)

(orchestrator, observed by fact; severity MED — an alerting guard whose working state is unverified). The guard exists
because a deploy was once red for sixteen consecutive runs and nobody noticed. It is scheduled `23 */3 * * *` and
fails when the newest deploy run is a failure streak older than two hours. On the night of 2026-10-18/19 the deploy
failed twice in a row and `main` was undeployable for **three hours and sixteen minutes** — exactly the condition it
is built for. **It never fired.** Its 23:23Z run saw a failure only 1h08m old and correctly passed; the next
scheduled run was 02:23Z, and the fix merged at 01:30Z, so the streak was green again before the guard looked. The
guard is therefore still **unproven against a real outage**, and a three-hour production-blocking window produced no
alert — it was noticed only because the orchestrator was reading deploy runs by hand.

**The closing shape.** Two parts, the second mattering more:

1. **Prove it deliberately** instead of waiting for the next outage: drive it by `workflow_dispatch` against a history
   whose newest deploy run is an old failure, and confirm it reports. A guard whose alerting path has never executed
   is a guard in name only — the standard this repo already applies to hooks, each of which must have a negative case.
2. **Reconsider the two-hour threshold against the three-hour window it just missed.** Either shorten it, or treat
   "the newest run is a failure" as reportable immediately at a lower severity and keep two hours for escalation. As
   set, it cannot see an outage repaired inside its own sampling gap, which is most of them.

**Check on closing:** a deliberately synthesised old-failure history makes the guard report, demonstrated by a run;
and a failure repaired within three hours still produces one notification.

## 232. `db:seed` is refused on any development database that has run the append-only spec (2026-10-19)

**Closed (2026-12-24).** PR #1692: seed.ts uses `withAppendOnlyTriggersDisabled`, which re-enables the triggers in `finally`; a spec covers a throw midway.

(orchestrator, from the 1.3b fix round; severity MED — it blocks a routine developer action, and the
obvious fix would weaken an audit guard). The seed truncates `users … CASCADE`; the cascade reaches
`job_queue_actions`; the append-only trigger refuses it with SQLSTATE `23001` and the message
"job_queue_actions is append-only: TRUNCATE refused". Measured both ways: with the triggers installed the
seed fails, with them dropped it completes. **The guard is doing exactly its job.** CI is unaffected
because it seeds before any spec installs the triggers, and production is unaffected because production
never seeds. What it hits is every developer and QA database that has run the 1.3b integration spec and
is then re-seeded.

**The reason this is a backlog entry rather than a commit in that fix round:** giving the seed path the
ability to disarm an append-only audit guard is a security-relevant change to a tool that runs with owner
privileges. It wants its own PR and a security review, not a tail-end commit. The sanctioned shape
already exists in the 1.3b spec's own teardown — disable the two action triggers as the owner, truncate,
re-enable in a `finally` — so the work is to lift that into the seed deliberately, with the review that
deserves.

**Check on closing:** `db:seed` completes on a database that has the triggers installed, and a test
proves the triggers are re-enabled afterwards even when the seed fails midway.

## 233. The integration suite's verdict depends on Cloudflare being reachable (2026-10-19)

**Closed (2026-12-24).** PR #1680: contact.integration.spec.ts stubs Turnstile unless `TURNSTILE_LIVE_SPECS=1`, and vacancies.integration.spec.ts stubs `verify`.

(orchestrator, from a CI failure on an unrelated PR; severity MED — a third party can turn the suite red).
`TurnstileService.verify()` makes a live HTTPS call to Cloudflare's siteverify endpoint on every
application submit, and converts **any** failure — network error, timeout, non-2xx, `success: false` —
into `false`, which the caller turns into a 400. The integration specs have no stub and no bypass: even
the "always passes" test secret needs the round trip to succeed.

Observed: one apply out of ten in a single CI run failed with `APPLICATION_TURNSTILE_FAILED` while the
other nine passed, including `contact.integration.spec.ts`'s deliberately-live siteverify test two
minutes later. That distribution is what rules out an environment or configuration cause — those would
have failed all ten.

**Closing shape:** stop calling Cloudflare from the integration suite — stub `TurnstileService`, or gate
the live call behind an explicit opt-in flag and keep **one** deliberately-live test if that path is
worth covering. Do not instead pin a sequencer order or resize a spec file: that restores the
concealment rather than removing the dependency.

**Check on closing:** the suite passes with outbound network to Cloudflare blocked.

## 234. The isolation hook cannot record a checkout created through an unexpanded variable, and four briefs have not fixed it (2026-10-19)

**Closed (2026-12-24).** PR #1658: post-bash-worktree-ledger.sh records the tree after git created it, so the removal permission follows the real path; covered by test-post-bash-worktree-ledger.sh.

(orchestrator, observed four times in one day; severity MED — it leaks worktrees and the mitigation is
discipline, which measurably does not hold). The hook records `<agent_id> <path>` only when it sees a
`git worktree add` whose path is a literal absolute path below the scratchpad root. An agent that writes
`git worktree add "$S/co-pr1026-sec"` creates a tree the hook has no record of, and the later
`git worktree remove` is refused (`WORKTREE-REMOVE` / `WORKTREE-UNRECORDED`). **The refusals are correct** —
an unrecorded path in a shared scratchpad is one the hook cannot prove is free — and every agent
respected them rather than working around it.

What does not work is the instruction. Four reviewer and coder agents left orphans this way, including
one whose brief spelled the correct pattern out verbatim ("expand the variable once with `echo`, then use
the literal for both `add` and `remove`"). Four for four. **An instruction ignored four times is not an
instruction problem.**

**Candidates, in order of preference:** have the hook record the _resolved_ path — it sees the expanded
argv, so the variable is already gone by the time it runs, which makes this look feasible and removes the
failure mode entirely; or give agents a wrapper to call instead of raw `git worktree add`. Do not add a
fifth paragraph to the briefs.

**Check on closing:** an agent that creates a checkout through a variable can still remove its own, and a
sibling's tree is still refused.

## 235. The health endpoint reports healthy throughout a database outage (2026-10-19)

**Closed (2026-12-24).** PR #1713: The `ready` endpoint runs `SELECT 1` with a timeout and answers 503 on failure; the liveness check stays independent of the database.

(from the pool-error-listener task; severity LOW-MED — it misreports during exactly the incident it would
be consulted in). `HealthController.check()` does not touch the database and always returns
`status: 'ok'`. So while Postgres is down or refusing the API's credentials, the endpoint says the service
is healthy.

This did not matter much while the API crashed on a database restart, because the crash was itself the
signal. Now that the pool logs idle-client errors and survives (entry: the listener landed 2026-10-19),
the process stays up through an outage and the endpoint is the only thing a human or a monitor would ask —
and it answers wrongly.

Deliberately **not** widened into the listener's PR: changing what readiness means can change deploy
behaviour, and the ADR's deploy ordering relies on `docker compose up -d` rather than a health gate, so
this needs its own reasoning about who consumes the endpoint before its semantics move.

**Check on closing:** with the database stopped, the endpoint reports unhealthy; and the deploy's own
ordering is shown to still behave as the ADR describes.

## 236. The telemetry exception filter stores bound query parameter values (2026-10-19)

**Closed (2027-01-02).** PR #2078: closed in the hooks and guards hygiene pass with regression tests.

**Partly done (2026-12-24).** `withoutDatabaseParameters` in telemetry-exception.filter.ts strips query parameters (spec included), and sanitize.ts redacts emails and tokens. **Left:** No rule for other values in non-database messages, and no explicit test of digest grouping after the change.

(raised by code review on PR #1042, confirmed by security review; severity MED — data minimisation, not
disclosure). `TelemetryExceptionFilter` stores `exception.message` and `exception.stack` of every 5xx.
For a Drizzle query error **both carry the bound parameter values**, and `sanitizeAndTruncate` redacts
only Bearer tokens, cookie headers and passwords. So values a request supplied are written to
`telemetry_errors` and forwarded into the issues the digest files.

**Calibrate the severity correctly, because the first report of this got it wrong.** The digest files
issues in a **private** repository — every `gh` call in `telemetry-digest.yml` targets `PRIVATE_REPO`, and
the header carries an explicit "NEVER point this workflow at the public". The first report claimed a
public issue because a **comment in the filter said "public GitHub issue pipeline"**, which was untrue;
PR #1042 corrects that wording in three places. So this is "more stored than needed, in a channel
designed for it", and the cost is what a later leak, a stale retention window or an over-broad token
would expose.

**The reusable pieces already exist** (with PR #1042): `findPgError`, `describeDbError` and
`safeErrorStack`. The filter receives the thrown `DrizzleQueryError`, so `safeErrorStack(exception)` gives
a frames-only stack and `describeDbError(exception) ?? exception.message` a value-free message.

**Two decisions the task must make, both named by the author:** grouping shifts once, because
`fingerprint.ts` hashes the normalised message plus top frames and the replacement uses statement
placeholders; and a non-database error whose own message embeds a value is **not** covered by these
helpers, so that needs its own rule.

**Check on closing:** a 5xx caused by a Drizzle error stores no parameter value, proven with a
recognisable marker; and the digest still groups errors usefully after the fingerprint input changes.

## 237. `integration-db-guard.ts` shares the socket-URL bypass (2026-10-19)

**Closed (2026-12-24).** PR #1692: integration-db-guard.ts calls `assertNotLiveDb`, which checks both the URL path and the name pg itself parses, and refuses an unparsable URL.

(found by code review on PR #1043; severity MED — the primary guard, not a second lock). For a socket-form
URL that carries the database in a `db` query parameter, `pg` takes the database from the parameter and
**ignores the path**. The guard reads only the path, so it allows the URL while `pg` connects to the live
database.

This is the **primary** guard — it runs on every integration invocation — so the reassuring sentence
written during PR #1043 ("the live database was never reachable through this, because the primary guard
decodes") is **not true**. The primary guard closes the percent-encoding route and shares this one.

**The fix is known and already proven in the sibling:** PR #1043's `assertNotLiveDb` refuses if either
`extractDbName` **or** `new Client({ connectionString }).database` says live — `pg`'s own parse, so the
guard follows what would actually connect instead of reimplementing its rules. It also refuses a URL `pg`
cannot parse at all, which was a separate design gap found by hand mutation.

**Do not delete the path check as redundant.** Measured during #1043: a fuzz of 71,400 URL shapes found
**1,974** where the path says live and `pg`'s parse does not, and `pg` parsed 1,414 of those fine — for
instance a socket URL with three slashes, where `pg` resolves the OS user. Both signals are load-bearing.

**Check on closing:** all four socket forms are refused by the primary guard, and a URL `pg` cannot parse
is refused rather than allowed.

## 238. The mutation gate cannot see `apps/api/src/test/**`, and one file there now deserves it (2026-10-19)

**Closed (2026-12-24).** PR #1648: mutation-gate.mjs re-includes src/test/assert-not-live-db.ts, pinned by test-mutation-gate-schema-exclude.sh.

(raised by the author of PR #1043 against its own evidence, endorsed by its reviewer; severity MED — a
guard whose green is not evidence). `src/test/**` is in the `@crm/api` exclude list in
`scripts/devops/mutation-gate.mjs`, so the gate exits 0 on a diff confined to that directory **because it
found nothing to mutate**. On PR #1043 that produced a green gate on a change to a live-database guard,
and the author said so in its own PR body rather than letting the green stand as proof.

**Do not drop the exclusion wholesale.** The reviewer's reasoning: that directory also holds the
integration `globalSetup` guard, which a unit-suite gate cannot kill, plus fixtures and mocks — all of
which would report as survivors or no-coverage noise.

**The shape to implement:** a **narrow, named re-include** for `assert-not-live-db.ts`, pinned by a test
so the re-include cannot be dropped silently — the schema-exclude test is the model. It is **two places**,
not one: the pattern list and the changed-file filter.

**Why it earns the work:** both PRs that touched that file had to substitute hand mutation for the gate,
and in both cases the hand pass left survivors the tool would have caught — three on #1043's second pass,
one of which was a design gap rather than a test gap.

**Check on closing:** a deliberate mutation of `assert-not-live-db.ts` makes the gate red, and a change
confined to fixtures still does not.

## 239. Twelve agents were cut by the stream watchdog in one evening (2026-10-19)

**Partly done (2026-12-24).** scripts/devops/with-heartbeat.sh exists. **Left:** stream-watchdog.md calls it unverified and keeps 239 open: nobody measured whether its output prevents the cut, and the agent must still choose to use it.

(orchestrator, counted; severity MED — process, and the instruction demonstrably is not the fix). On the
1.3 chain, twelve agent runs ended with "no progress for 600s". The common factor every time was a long
**quiet** stretch, never a long step: a mechanical sweep across many fixtures, a full suite run, a
large-output command, and — twice — an agent that had correctly backgrounded a command and then waited
with nothing printed between probes.

`.claude/rules/common/stream-watchdog.md` already prescribes the four moves, and the orchestrator
restated them in **every** resume message. That is the point of this entry: **the instruction was given
twelve times and the outcome did not change.** An instruction repeated and ignored is a mechanism problem.

**What the cuts cost** was small each time, and only because of the `wip:` cadence — the work survived on
`origin` in most cases. Where nothing had been pushed, a whole stretch was lost, three times.

**Candidates, roughly cheapest first:** a wrapper that prints a heartbeat while a long command runs, so
waiting is never silent; a sentence in the rule saying that **backgrounding is not enough** — the wait
itself is the silence, which the current wording does not say; and a dispatch-time default that puts the
first `wip:` push before any long step rather than after the first cluster.

**Check on closing:** a run that spends ten minutes on one command is not cut, and the mechanism that
prevents it does not depend on the agent remembering to print.

## 240. The live-db hook cannot see a `PGDATABASE` inherited from the session (2026-10-19)

**Closed (2026-12-24).** PR #1673: dev-live-db-preflight.ts checks `current_database()` when an agent starts the API; the heredoc false positive is an allowed row in test-pre-bash-live-db-guard.sh.

(stated by the author of PR #1044 at the code, deliberately rather than as an oversight; severity LOW-MED
— a known blind spot in a guard's coverage). `pre:bash:live-db-guard` now checks an **inline**
`PGDATABASE` assignment through the same name rules as the URL, because an inline assignment in front of
a dev-server command is an idiom it would otherwise wave through. But a `PGDATABASE` exported earlier in
the session is invisible to it: the hook sees only the command line.

So the guard watches two of the three doors into the same room — the URL path and an inline environment
assignment — and the third, an inherited environment, is open by construction. An AutoTest agent measured
the equivalent on the application side: a path-less database URL with that variable exported really does
land in the live database.

**What a fix would need:** the hook would have to read the invoking shell's environment, which a
`PreToolUse` hook does not receive. So this may be closed not in the hook but by the thing it guards —
for example a dev-server preflight that prints `current_database()` and refuses on the live name, which
is the same device `live-db-access.md` already requires of agents by hand.

**A false positive of the same hook, found while writing this entry.** Appending this text with a shell
heredoc was **refused**: the hook read an example command inside the document as a launch in command
position. Its own refusal message claims that reading about a launch no longer trips it, so that
boundary does not hold for heredoc content. Harmless here — the entry was written with a different tool
and nothing was bypassed — but it is evidence for the same conclusion as the blind spot above: this hook
decides from the command text alone, which is both why it misses an inherited variable and why it
mistakes documentation for an action.

**Check on closing:** exporting the variable and then starting a dev server is refused or fails loudly
before it connects; and writing a document that quotes such a command is not refused.

## 241. `cmdscan` decides whether a heredoc body is code, and gets it wrong in both directions (2026-10-19)

**Closed (2026-12-24).** PR #1659: cmdscan.py reads a heredoc or here-string fed to a shell as code and other heredocs as data; test-pre-bash-live-db-guard.sh has red and allowed rows for both.

(two findings of one cause, from security reviews on PR #1044; severity MED, raised to near-term by how
often it fires). `lib/cmdscan.py` is shared by the command-inspecting hooks. It answers one question —
when does the text inside a heredoc or a here-string count as a command — and it answers it wrongly in
both directions.

**The bypass.** A shell fed from a heredoc or a here-string is **not re-read**, so the whole guard is
skipped with no encoding trick at all. The live-db guard, including every check added on PR #1044, does
not see a launch written that way. Confirmed identical at the merge-base, so it predates that PR.

**The false positive.** A heredoc body with a **quoted** delimiter containing a backticked or `$( )`
launch **is** refused, although the shell expands nothing there. Bare launch lines, apostrophes,
single-quoted `echo` and `git commit -m` all pass, so the trigger is narrow and specific.

**Why near-term rather than someday: it fired four times in one evening**, on four different actors —
the orchestrator writing a backlog entry that quoted an example command, an architect's `sed` script
text, and a security reviewer's own heredoc **twice while writing the review that reported it**. Each
time the refusal was respected rather than bypassed, which is the system working; but the refusal text
then recommends prefixing a database URL, which trains exactly the reflex the hook's own header warns
against. A guard that obstructs correct work teaches people to disable it, and that costs more than the
bypass it is guarding.

**They are one task, not two.** Fixing the bypass alone makes the false positive worse, because both
follow from the same decision about heredoc bodies. A regression test for either half, written before
that decision is made, would pin the wrong behaviour — so do not add one first.

**What the fix has to decide, stated as behaviour:** a heredoc body is code when the shell will expand
or execute it, and data when it will not. An unquoted delimiter expands; a quoted delimiter does not. A
shell reading its script from a heredoc executes it. Those three facts are the whole rule.

**Check on closing:** a launch written through `bash <<'EOF'` or a here-string is refused; a document
quoting a launch inside a quoted-delimiter heredoc is not; and both directions have a test.

**Update 2026-10-21 — the deferral is now backed by five measured divergences, not by principle.**
PR #1067 narrowed the launcher gates over six rounds, and in each round closing a divergence in one
place opened one somewhere else: a comment-hidden opener, a quote-state difference between the two
readings, a substitution-depth counter that miscounted nested and case-pattern parens and ignored
`$(` inside double quotes, a physical-line check walked past by a backslash-newline continuation, and
a hand-rolled word boundary wider than bash's (`isspace()` accepting `\r`/`\v`/`\f`). Each was a
fail-open found by an automated review of the fix before it.

That is what two independent readings of one text do under local patching, and it is the argument for
unification: the final form only converged once the opener-line test was **inverted from a denylist to
an allowlist**, which fails closed on constructs nobody enumerated. The adjacent `PKG_QUERY_SPEC`
grant, an allowlist from the start, converged in a single round. Whoever picks this up should read the
six-round history in #1067's body first — it is the cheapest available argument for doing the rewrite
rather than a seventh patch. Note also that the interpreter-consumed-heredoc hole is **not** this
entry: see [[266]], different cause.

## 242. The alert pattern crosses a language boundary as ERE and is consumed as a JavaScript regex (2026-10-19)

**Closed (2026-12-24).** PR #1673: fixtures/permission-denied-golden.txt holds MATCH and NOMATCH samples read by both the shell test (grep -Ei) and alert-patterns.spec.ts (RegExp).

(named by the author of PR #1042 as a latent risk, not a defect today; severity LOW-MED — a silent
divergence mode in a contract that two PRs now depend on). `check-api-permission-denied.sh` publishes its
patterns through `--print-contract-pattern` and `--print-pattern`, and #1042's test helper consumes them
with `new RegExp(output, 'i')`. The published text is **ERE**, written for `grep -E`.

For the current patterns the two dialects agree exactly — `\[`, `.*`, a group and an alternation mean the
same thing in both — and a syntax error would be caught by the constructor, which a test exercises. What
neither catches is **ERE-only syntax that JavaScript reads differently**: a POSIX class such as
`[[:alpha:]]`, or `\<`. Those would parse on both sides and mean different things, so the test would stay
green while the two sides stopped agreeing.

**Why it is worth recording rather than fixing now.** The published interface is otherwise sound and was
measured: each flag prints exactly one non-empty newline-terminated line, byte-identical across
invocations, and both outputs are accepted by the constructor. The risk only materialises if the shell
side's patterns grow beyond the shared subset — which is plausible, since they have changed in every one
of four fix rounds.

**The closing shape, from the same author:** pin with **golden sample lines** checked by both the shell
tests and the TypeScript tests, rather than by sharing the pattern text. Then the two sides agree about
inputs and outputs instead of about syntax, and a dialect divergence fails a test.

**Check on closing:** a pattern using a POSIX class is either rejected at publication or proven to mean
the same thing on both sides.

## 243. `zone-of-write.md` does not anticipate a corpus data file that expresses a hook's semantics (2026-10-19)

**Closed (2026-12-24).** PR #1067: zone-of-write.md names tests/lib/command-corpus.txt as the architect's, with the reasoning in the rules rationale.

(orchestrator, from a judgement call on PR #1044; severity LOW — a rule gap, not a violation). The rule
grants the architect, inside `scripts/devops/`, only `check-guard-tests-exist.sh` and
`tests/test-pre-*.sh`. `tests/lib/command-corpus.txt` is neither, yet it **encodes the expected behaviour
of the hooks the architect owns**: a deliberate change to a hook's refusal necessarily changes a row in
that corpus.

On PR #1044 the architect hit exactly this, raised it rather than quietly editing, put the one changed row
in its own commit and flagged it in the PR body. I accepted it, because refusing to touch the corpus
would mean shipping a hook whose own corpus contradicts it — worse than the boundary the rule protects.

**What to decide:** whether the corpus counts as part of the hook (architect's, which is what the
behaviour implies) or as DevOps test data (which is what the paths imply). Either answer is fine; the
present state, where the honest action requires stepping outside the stated zone, is not.

**Check on closing:** the rule names the corpus explicitly, one way or the other, and the reasoning says
why.

## 244. The local prettier push gate fails open when it cannot resolve the diff base (2026-10-19)

**Closed (2026-12-24).** PR #1651: The prettier gate resolves origin/main, then local main, then one bounded fetch, and otherwise blocks with `NO-DIFF-BASE`.

(orchestrator, from reading the hook after a CI failure it had passed; severity MED — a guard whose green
is not evidence). `pre:bash:prettier-gate` exists to mirror the CI formatting gate before a push. Its own
comments state the behaviour plainly: when `origin/main` is unresolvable it **allows** the push, "rather
than block on infrastructure we lack".

In a fresh agent worktree that base is often unresolvable, so the gate passes without checking anything —
which is how an unformatted file reached CI on PR #1041 after a local push the gate had allowed. Note the
asymmetry: if **prettier itself** is unreachable the gate fails loud and blocks, which is the right
direction. Only the diff-base resolution fails open.

**Why it matters beyond the one file:** a local gate that passes what CI then fails teaches people to stop
running it, and this one is advertised as a mirror. Either it is a mirror, in which case an unresolvable
base must block or fetch, or it is best-effort, in which case it should say so where the reader sees it —
and the agent brief should stop treating its green as evidence.

**This is the fourth guard this evening whose silence meant "could not check" rather than "clean"** — the
others being the isolation ledger inversion (entry 234's cousin), the deploy-freshness guard (231), and
the mutation gate on an excluded directory (238). The shared remedy is the same in each: refuse, or
report loudly, when the check could not run.

**Check on closing:** with `origin/main` unresolvable, a push carrying an unformatted file is refused or
the base is fetched first; and the hook's header states which of the two it is.

## 245. The privilege-denied signal needs to leave the log stream — the journal channel (2026-10-20)

**Closed (2027-01-02).** Verified already fixed on `main`: dd2bee2377 (#2015) implemented the decided shape end to end: apps/api/src/database/privilege-denied-reporter.ts:77 appends to /var/lib/crm-privilege-journal/journal.jsonl, scan-api-permission-denied.sh reads it through restrict,command="cat .../journal.jsonl" (line 9) and no longer reads the log stream (grep "logs" empty), and deploy-stack-on-vps.sh:4173,4207 counts journal records and fails the gate on them.

(decided by the orchestrator on the DevOps agent's recommendation, after four security rounds on the log
channel; severity MED as work, HIGH as a design conclusion). The `42501` watch and the chokepoint that
feeds it are both on production and working: detection is in place and the line it matches is now
deployed. What is **not** in place is a channel a stranger cannot forge.

**Why the log stream cannot be the channel.** Four rounds established it by measurement, each time a new
spelling of one fact — **the log mixes attacker-influenced text with trusted text**. An anonymous request
forged the contract line through a decoded path parameter; Docker's 16 KiB chunking plus `--timestamps`
made a record unparseable so the filter kept it verbatim; and the anchor added to stop the first route
needed only `%20` and `%5B` to satisfy. Each fix was right and none converged.

**Why a nonce was rejected.** `deploy-stack-on-vps.sh` prints `docker compose logs --tail=50 api` into a
**public** Actions log on a health-check failure, GitHub masks only registered secrets, and one published
bearer line makes the scheme forgeable by replay. A MAC over the fields survives that, but still ties the
guarantee to a secret.

**The decided shape: unforgeable by construction, not by secret.** The chokepoint appends one validated
JSON line to a journal file inside the container; the scanner reads it with a fixed
`docker compose exec -T api cat`. A request cannot write files, the table name is already restricted to a
safe character class, there is no secret to leak or rotate, and it survives the 10 MB × 5 log rotation
that the grep never did.

**Two costs accepted, both to be written down in the runbook rather than discovered:** the journal is lost
when the container is recreated, which the deploy's own scan covers; and the scanner key gains `exec`
where it had only `logs`. That second one is a real widening — `exec` runs arbitrary commands — so the
planned dedicated key must pin the **exact** `cat` invocation through `restrict,command=`. That is a
precondition of the journal, not a later nicety.

**Brief it as one task across both sides.** The write side is the chokepoint, the read side is the
scanner. Every cross-side detail negotiated between two PRs this round went wrong at least once — the
`table=-` versus `table=unknown` spelling, a copied regex that was already stale against the pattern it
copied, and a contract that neither side's comments described the same way. One task, one author, both
sides.

**Check on closing:** a forged contract line in the log stream produces no hit; a genuine one in the
journal does; and the deploy gate can fail on a genuine privilege error again, which it currently cannot.

## 246. Three agent prompts each carry their own copy of the scratch-stack launch (2026-10-20)

**Closed (2027-01-02).** PR #2078: added `scripts/devops/tests/test-hook-prompt-commands.sh` covering prompt-command hook regressions.

**Partly done (2026-12-24).** PR #1644: start-scratch-stack.sh is the single launcher, and coder.md, manual-qa.md and ui-ux-designer.md each call it in one line. **Left:** No test or record found that every executable line of the three prompts passes the pre:bash gates.

(from the architect's own refusal to refactor during PR #1044, which was the right call in that PR;
severity LOW-MED — a maintenance multiplier with a measured history). `coder.md`, `manual-qa.md` and
`ui-ux-designer.md` each spell out how to start a scratch dev stack. That one command needed **five**
corrections in a single evening:

- the bare form, which both the live-db guard and the TTL gate refuse;
- the `dev-ttl.sh` argument order — an assignment after `--` becomes a command word and exits 127, and
  that broken form was in the live-db hook's own refusal message, where no gate could ever catch it;
- an unbounded `until … sleep` wait, which the unbounded-wait hook refuses;
- `lsof -ti:<port> | xargs kill -9`, which killed the owner's live servers;
- a shared example port pair, which would have had two concurrent agents killing each other's stack —
  and whose first fix re-introduced the kill problem at a different scope.

Each correction had to be made in up to three files, and the sixth will too.

**The shape the architect proposed and I accepted as the right one:** a script, for example
`scripts/devops/start-scratch-stack.sh`, that picks a free port pair, applies the scratch-database and
wrapper rules in one place, and prints the ports it chose. Each prompt then shrinks to one line, and the
port collision stops being a matter of instruction.

**The verification method that found all five, and should be the standard:** extract every executable
line from a prompt **as written** and run each through the `pre:bash` gates. A prompt that carries a
command is code, and it had never been tested as code.

**Check on closing:** the launch exists in exactly one place, and every executable line in the three
prompts passes the gates.

## 247. P1 — the live-database check moves into the API's own boot; the hook becomes advisory (2026-10-20)

**Closed (2026-12-24).** PR #1692: live-db-boot-guard.ts refuses the live database name at boot outside production, and the hook header states it is advisory.

(the orchestrator's stated stopping rule, fired by the fifth security round on PR #1044; severity HIGH as
a design conclusion, P1 as work). Five rounds hardened `pre:bash:live-db-guard` and each one closed real
routes to the live database — percent-encoding, a `#` fragment, the `dbname` query key, libpq's user-name
fallback, shell expansion before the hook reads the value, and an argument decoy that disabled a check.
Every fix was correct. None converged.

**The fifth round named why, and it is structural.** Inside a launch the hook recognises, the fail-closed
model now holds: no spelling of `env`, no computed command word and no unmodelled wrapper gets a
recognised launch past it. But **the answer to "is this a launch" still defaults to allow.** The hook is
fail-closed about _how_ a launch is written and fail-open about _whether_ a command is one. All five
remaining HIGHs live in that gap:

- only the **first** launch in a command is judged, so a second one after `&`, `;` or `&&` is unexamined;
- package scripts that boot the API are not launches — and the repository's **own CI** boots it that way,
  so an agent mirroring CI locally gets no pin and no port check;
- the repository's own TTL wrapper, run through an interpreter, passes with no pin at all — which is the
  shape of the 2026-08-05 incident;
- **the literal command word is not necessarily the program that runs**: a function or alias named like
  the launcher, a `PATH` shim, `NODE_OPTIONS=--require` and `BASH_ENV` all pass with a safe-looking pin;
- an interpreter with an unlisted value-taking flag is not recognised.

The fourth of those is the divergence the stopping rule was written for: **a hook can never be bash.** It
reads text; bash resolves functions, aliases, `PATH`, and startup files. No amount of text analysis closes
that, and five rounds of evidence is enough.

**The decision.** The authoritative check moves to where the connection is actually made — the API's own
boot, and the dev server's. At startup it reads the database it has genuinely connected to
(`SELECT current_database()`), refuses to continue on the live name unless an explicit, inline escape
hatch is present, and says so loudly. That check cannot be fooled by how the command was written, because
it runs after every layer of shell, wrapper, script and flag has had its say. The hook stays as a fast,
early, **advisory** refusal — valuable because it fails before anything starts, not because it is
complete.

**What this does not mean.** PR #1044 is still a strict improvement on what preceded it and should land:
it closes six real routes. Holding it for a problem it cannot solve would leave the more permissive
version in place. Its remaining HIGHs are recorded as superseded by this entry rather than fixed, and the
two that **are** closable in its layer — judging every launch rather than the first, and the recognition
list for package scripts and interpreted wrappers — belong to it.

**Check on closing:** with the API started by any route — a package script, an interpreted wrapper, a
shell function named like the launcher, a `PATH` shim — a connection to the live database refuses at boot
with a message naming the database; and the hook's header says it is advisory.

## 248. P1 — a change to a shared parser needs a blocked-to-allowed differential, not a green suite (2026-10-20)

**Closed (2026-12-24).** PR #1671: test-hook-cmdscan-differential.sh replays the corpus through every cmdscan consumer at base and head and fails on blocked-to-allowed; run-guard-tests.sh in the CI `guard_tests` job picks it up by name.

**The measurement that makes this P1.** On `lib/cmdscan.py`, **three of the last four defects were
introduced by a fix**, not found in the original code. Each arrived with the suites green, because each
fix was verified against the finding it closed rather than against the invariant it touched.

- A fix to the comment stripper, built for the two launcher hooks, removed a refusal from the third
  consumer. The fail-closed second reading it added lived inside the launch-question entry point, so the
  hook that asks a different question inherited nothing.
- The first repair of that took a payload-carrying interpreter flag and its payload out of the scan
  entirely: the string the shell would actually execute stopped being read at all.
- The second repair guarded one token position, and the same payload moved one position over.

**Why a green suite cannot see this.** A hook's suite asserts the verdicts it knows to ask about. A
refusal that disappears from a _different_ consumer, or a payload that stops being scanned, is not a
failing assertion — it is an assertion nobody wrote. The verdict moved; no test moved with it.

**The check.** A change to a parser shared by several guards arrives with a differential: replay a fixed
adversarial command corpus through **every** consumer at the base commit and at the new one, and fail on
any `(command, consumer)` pair whose verdict moves **blocked → allowed** unless that pair is explicitly
listed as intended. The reverse direction is reported as a false-positive risk, not a failure. This is
mechanical, so it belongs in the guard runner rather than in a reviewer's attention.

**And the instrument needs two payload families.** A sweep run with a database-client payload found zero
holes and was wrong: a text reading of a mis-parsed segment matches the client's name anyway, so that
payload cannot distinguish a parsed refusal from a textual one. The same sweep with a filesystem-
destructive payload found holes at seven placements per interpreter. A differential whose payload is
caught by the fallback text layer measures the fallback, not the parse.

**Check on closing:** a shared-parser change cannot reach main without the differential having run over
every consumer of that parser, and a `blocked → allowed` pair fails the run rather than appearing in a
report nobody reads.

## 249. Three narrow gaps left open in the live-db guard, deliberately (2026-10-20)

**Closed (2027-01-02).** Verified already fixed on `main`: 1883e9028a (#1929) closed the remaining comment case: scripts/devops/tests/test-pre-bash-live-db-guard.sh:572 asserts "echo hi # note && launch" is not a launch and :575 loops the ${x:- #} / a#b forms that must stay refused; the PR names backlog 249.

**Partly done (2026-12-24).** PR #1671: The degraded mode names the package-script spellings, each pinned by a test case. **Left:** The comment case: a command that only mentions a launch in a comment is refused too (a false refusal).

All three were measured and placed below the bar during the round-5 review, and are recorded so they are
not rediscovered as new. The guard is **advisory** by the decision in entry 247, which is why none of
them blocks.

- **Degraded mode recognises fewer launch spellings than the analyzer. Closed** (leaf H3b, PR #1671):
  the degraded pattern names the runners pnpm/npm/yarn/turbo/bun, the value-taking directory and filter
  flags, and `run` / `run-script`, each pinned by a case. The header lists what degraded mode still does not
  name (a script word that is not a flag, a launch word built at run time, `pnpm exec`/`dlx` of anything but
  vite).
- **A comment that contains an operator and a launch is refused. Still open.** The fail-closed comment-free
  reading splits such a line, so a line whose launch exists only inside a comment is treated as a launch.
  This is a false positive by construction and the cheap price of failing closed. A comment-aware split was
  rejected: `echo ${x:- #}; <cmd>` and `cat <(true)# ; <cmd>` run `<cmd>` in bash and zsh, so cutting at
  `#` would hide a real launch.
- **The owner-session case is the one launch-shaped assertion still pinned only as allowed**, rather than
  also asserting it is recognised as a launch. It sits outside the gated context by design.

**Check on closing (comment case):** the guard allows `echo hi # note && pnpm dev` (no launch outside the
comment), and still refuses `echo ${x:- #}; pnpm dev` and `cat <(true)# ; pnpm dev`. The last two must stay
refused; a fix that allows them is a loosening, not a closing.

## 250. Residuals the pre-merge differential surfaced on the live-db guard (2026-10-20)

**Closed (2027-01-02).** Verified already fixed on `main`: scripts/devops/tests/test-hook-cmdscan-differential.sh header lists the three backlog-250 coverage gaps as CLOSED (outside-a-worktree gating via repository-root cwd; quoting/escaping varied per shell in the corpus; real dash/ksh semantics via test-hook-cmdscan-real-shells.sh), and the guard test header holds the judged sample of launches; PR #1671 recorded the operand-flag reasoning.

**Partly done (2026-12-24).** PR #1671: The header of pre-bash-live-db-guard.sh explains why the operand flags differ and holds a judged sample of twelve launches; the outside-a-worktree gap is closed. **Left:** The differential test's own header lists quoting variants as partly closed and the real dash/ksh semantics as open.

The differential described in entry 248 was run by hand before merging the guard's sixth round: 561
command shapes across five interpreters and three payload families, times three consumer hooks — 1683
pairs, compared at the merge base, at the then-current main and at the head, with no pair dropped. It
answered its question (nothing structurally refused became allowed; the only loosening was textual
false positives, proven so by the payload-family split). It also left three residuals, all of which
refuse **more** than before rather than less, which is why none blocked the merge.

- **An inconsistency between option operands.** A payload in the operand of the two single-letter
  option flags and of the init-file flag is now allowed when the TTL wrapper follows it, while the same
  payload in the run-commands-file flag's operand stays refused for both payload families. Both
  verdicts are defensible — none of those positions is code — but they disagree with each other, and a
  guard whose answer depends on which operand-taking flag was used is a guard whose rule nobody can
  state.
- **Roughly seventy newly refused package-script launches**, including wrapped forms. This is the
  recognition list widening, which is the intended direction, but some of those forms may be refusals
  of commands that were always safe. Nobody has looked at them one by one.
- **Three coverage gaps in the differential itself**, recorded so the next run does not believe it
  covered them: the launcher hooks were exercised with a fabricated agent-worktree working directory,
  so the outside-a-worktree gating was never entered; payload text was placed only in operand and code
  positions, with no quoting or escaping variants inside the payload; and the two less common
  interpreter names are textual to the hooks, so their real shell semantics were never compared.

**Check on closing:** the operand-flag families give the same verdict as each other or the header states
why they differ; a sample of the newly refused launch spellings has been judged safe-or-not by a human
reading; and a differential run records which of the three gaps it closed.

## 251. The local prettier gate runs whatever prettier is installed, so its green says nothing about CI (2026-10-20)

**Closed (2026-12-24).** PR #1651: The prettier gate blocks when the installed prettier differs from the version pinned in pnpm-lock.yaml.

The local pre-push gate exists to be a mirror of the CI format check — catch it before the push so the
PR never goes red. It resolves the formatter from the local install, and the local install is whatever
a past `install` happened to put there. The declared range and the version CI resolves from the
lockfile can therefore both differ from it, silently.

**Observed.** A backlog-only PR went red on the format check with the local gate green. The local
install was two minors behind the declared range; the newer formatter indents the continuation lines of
an ordered list item differently. The affected lines were in an entry written months earlier — latent
all along, surfaced because the check reads every changed **file**, not only the changed lines.

**And the two gates can be mutually unsatisfiable.** Formatting the file with the version CI runs made
the local gate refuse the push; satisfying the local gate would have made CI refuse the merge. There is
no file content that passes both while the installs disagree, so the only repair is to the environment,
and nothing told the author that — the gate reported a formatting problem, which is not what it had.

**Why this is the same defect as the rest of this section.** A gate whose silence or approval means
"the thing I happened to load is satisfied" is not a gate on the property anyone cares about. The fix
is for the gate to assert the version it is mirroring — compare the resolved formatter against the
version the lockfile pins and fail loudly on a mismatch, naming both — rather than to report a
formatting verdict computed with the wrong tool.

**Check on closing:** with a deliberately stale local install, the pre-push gate refuses with a message
naming the installed and the expected version, and does not report a formatting verdict at all.
set, it cannot see an outage repaired inside its own sampling gap, which is most of them.

**Check on closing:** a deliberately synthesised old-failure history makes the guard report, demonstrated by a run;
and a failure repaired within three hours still produces one notification.

## 252. Two stale `api-errors.ts` coordinates the gardener could not fix in its own zone (2026-10-20)

**Closed (2026-12-24).** PR #1646: The item's grep for `schemas/api-errors.ts` over .claude and the vacancy plan hits only the backlog entry itself; russian-language.md names the api-errors/ directory.

(codebase-gardener; severity LOW — a dead coordinate an agent follows). The i18n stage-4 wave replaced
`packages/shared/src/schemas/api-errors.ts` with the directory `api-errors/` and deleted the file. Six live
code comments still pointed at the dead path; they are fixed by this run's PR. Two references remain, each
outside the Coder zone:

- `.claude/rules/common/russian-language.md` — the always-on language rule tells every agent that the error
  codes "live in `packages/shared/src/schemas/api-errors.ts`". Architect zone (`.claude/rules/**`), and it is
  the worst of the two: it is loaded into every session, so every agent reads a coordinate that resolves to
  nothing. The live coordinate is the directory `packages/shared/src/schemas/api-errors/` (barrel `index.ts`).
- `docs/superpowers/plans/2026-10-04-vacancy-sourcing-plan.md` — instructs the vacancy epic to "check before
  writing" whether an error code already exists, at the dead path. Left alone deliberately: the plan file is
  appended to by the running epic (#1030, #1032), and a one-line path fix inside it is a merge conflict for no
  functional gain. Fix it when the epic next touches that file.

The historical plans under `docs/superpowers/plans/2026-09-20-*` that _describe_ the deletion are correct as
history and must not be "fixed" (`doc-durability.md`). **Check on closing:**
`git grep -n 'schemas/api-errors\.ts' -- .claude docs/superpowers/plans/2026-10-04-vacancy-sourcing-plan.md`
is empty.

## 253. The Phase 4-B comment block in `payout.ts` documents a service deleted in #262 (2026-10-20)

**Closed (2027-01-02).** Verified already fixed on `main`: 56cecbd2a0 "docs: comments name what exists now (#1983)" rewrote the block: packages/shared/src/schemas/finance/payout.ts:248-255 now heads "Phase 4-B - Payment Channels (REMOVED, schemas unused)", states the service and /api/payments/* routes no longer exist and names the live settlement path, satisfying the check (dead paragraph gone, surviving schemas annotated).

(codebase-gardener; severity LOW-MED — a comment that misdescribes the live design, not a coordinate typo).
`packages/shared/src/schemas/finance/payout.ts` carries a block headed "Phase 4-B — Payment Channels
(crypto / bank / cash)" whose first sentence names `PaymentChannelService`
(`apps/api/src/finance/payment-channel.service.ts`) as "the entry point for drop-projects that need to settle
a validated `DROP_INCOME` with the company". That file was **removed** by #262 ("drop payout settles to
company account + senior PENDING obligation; remove legacy payment-channel"), so the paragraph describes an
entry point that no longer exists, while the schemas underneath it (the crypto-channel recipient shape and the
spec-aligned $3500 arithmetic) may well still be live.

**Why the gardener did not touch it.** Deciding what the block should now say requires knowing which of the
three channels survived #262 and which of the schemas below are still consumed — a finance-domain judgment,
on the surface where this repo requires a security-reviewer. Rewriting it blind would replace a comment that
is wrong about one coordinate with a comment that is wrong about the design. Needs a reader who can answer
"does the crypto channel still exist, and who consumes `pendingObligationSchema`'s neighbours".
**Check on closing:** the block either names the live settlement entry point, or the dead paragraph is gone
and the surviving schemas keep only the invariants that are still true.

## 254. The 225 unreferenced exports in `packages/shared` are forward contracts, not dead code (2026-10-20)

**Closed (2026-12-24).** PR #1665: docs/architecture/2026-12-15-shared-unreferenced-exports-triage.md re-runs the scan after the epic and triages the 132 residual exports module by module (none removed).

(codebase-gardener; severity INFO — recorded so the next run does not re-discover it as a sweep). A
whole-repo scan finds 225 exported symbols in `packages/shared/src/**` with **zero** references outside their
defining file. The number invites a dead-code PR. It should not get one: the distribution says what it is —
**79 of them are in `schemas/job-sourcing.ts`**, 17 in `resume.ts`, 7 in `vacancies.ts`, i.e. roughly half sit
in the contract surface of the vacancy-sourcing epic that is still being built (open PR #1026, r5 Task 1.3b).
Those exports are contracts written ahead of their consumers on purpose.

The remainder spreads thinly over mature modules (`teams` 13, `projects` 12, `telemetry` 11, `contracts` 9,
`users` 8, `pending` 8) and is mostly `z.infer` type aliases for endpoints whose API side uses the schema and
not the alias — individually harmless, collectively a contract-documentation style this repo has chosen.
**Re-measure after the vacancy epic ships**; a sweep before then would delete the epic's own interface.
**Check on closing:** the scan is re-run post-epic and the residual (non-epic) count is triaged module by
module, not in bulk.

## 255. Gardener run of 2026-10-20 — what was found, what was deliberately left (2026-10-20)

**Closed (2026-12-24).** A run record that asks for nothing further: the bounded `undici` override is in package.json and no `schemas/api-errors.ts` reference is left in apps or packages. Its deferred points are carried by 224 and 226.

(codebase-gardener, weekly). The base is converging as the runbook predicted: the two large wins of the
2026-10-05 trawl and the always-on rules trim (#1014, 143 KB → 95 KB) hold, and this run found little to do.

**Opened this run (merge gated on green CI + clean reviewers):** the `undici` CVE chain closed by a bounded `pnpm.overrides` entry (22 of the 23
advisories, all through `apps/web > jsdom > undici`); and six stale `api-errors.ts` coordinates re-pointed.

**Measured and found clean:** `TODO`/`FIXME` across `apps/**` + `packages/**` = **2**, both dated deferrals
with a reason; `.find()` inside a `map()` in `apps/api/src` = **0**; CI wall-clock on `main` = **7–10 min**;
prod `any` = 42, flat; giants > 800 lines = **6**, and every one of them is either the resume/autosubmit
cluster the owner deferred until after rollout or the brand-new privilege generator from #1027 — nothing
newly grown.

**Deliberately not done, with the reason** (so the next run does not re-litigate it): a second trimming pass
over `.claude/rules/common/**` — #1014 stopped at 95 KB on the stated ground that the residual is mechanism
whose removal would drop a gate, and a week is not evidence that it was wrong; compressing the live agent
docs (`coder.md`, `code-reviewer.md`) — same deferral as item [[226]], these agents are running the vacancy
epic right now; the two unfixable advisories `braces` (via `@lingui/cli`) and `sprintf-js` (via `mammoth`,
see [[224]]) — both report `patched: <0.0.0`, no release exists to move to; `.claude/tasks` has grown to
**2.3 MB** but is not loaded into any session, so the ROI is in archiving it, not in a PR.

## 256. A control that cannot fail proves nothing — pair every pin with a negative control (2026-10-20)

**CLOSED the same day it was written, by doing it.** Recorded because the method generalises, not because the item is open.

Host-key pinning was added to every deploy step that reaches the VPS, and the deploy went green. That
green was close to worthless for most of those steps: **a successful step cannot distinguish "the
pinned value matched" from "the action silently ignored an input it does not declare."** Fifty of the
fifty-five steps ran on two action versions whose support for the input had been established by reading
their source — twice, independently — and never by running anything.

**The method that settled it.** A manually triggered workflow runs a **pair** of controls per version
against the real host: a deliberately wrong value, which must FAIL, and the correct value on the same
target, which must SUCCEED. A separate step then checks that the positive control's file **landed** and
the negative control's file is **absent**, which proves not merely that the step failed but that no data
crossed on a mismatch. An assertion step turns the outcomes into one readable verdict and names any
control that misbehaved.

**The positive half is the one people skip, and it carries the argument.** A step that fails because of
a typo'd path, a missing secret or a wrong user looks exactly like a step that fails because the pin
caught a mismatch. Without the positive control, a negative control proves only that something is
broken.

**Two traps worth carrying forward.** A negative-control step needs `continue-on-error`, so its
_conclusion_ reads `success` while its _outcome_ is `failure` — judge such a run by the assertion step,
never by eye over the step list. And a canary carrying a deliberately wrong literal trips any guard that
requires every step to agree on the value, so the exemption must be enumerated and tested, never silent.

**Check on closing:** any security control added to CI or deploy whose success path looks identical to
its absent path ships with a negative control, or the PR says why one is impossible.

## 257. Reviews that run find things; reviews that read confirm what the author already believed (2026-10-20)

**Closed (2026-12-24).** PR #1645: contracts.md, security-reviewer.md and the code-review-discipline skill require an expected measurement in the brief, and Master returns a read-only security report as a partial pass.

Across one feature in one day, every finding of consequence came from executing something, and reading
produced confident wrong answers at the same rate — including the orchestrator's own.

- A handshake against the real host found that the pinned key was the wrong algorithm: the client
  negotiates one type while the pinned value named another. The value was genuine, the YAML valid, the
  guards green, and the pin would have failed every deploy.
- Mutating a guard eight ways found three weakenings its own tests did not kill; the tests had looked
  comprehensive.
- Replaying a command corpus through three consumers at two commits found that a batch of apparent
  regressions were false positives being removed — a distinction no amount of reading the diff would
  have produced.
- Forcing a process id across a digit boundary turned a latent random failure into a reproducible test.
- Read-only claims that proved wrong the same day: a call-site count given from memory, a variable
  declared unused when a second workflow read it, and the expected format of a value.

**What follows for dispatch.** A review brief should say what the reviewer is expected to **run**, and a
review that reports only what it read should be treated as a partial pass, not a clean one. Where
running is genuinely impossible, the report says so, and that sentence is the finding.

**Check on closing:** review briefs on security-surface changes name an expected measurement, and a
report without one is returned rather than accepted.

## 258. Third-party deploy actions are pinned by mutable tag, which also undermines the host-key guard (2026-10-20)

**Partly done (2026-12-24).** PR #1650: All third-party actions are pinned by SHA, and check-ssh-action-host-key-pinned.py keys its tables by SHA and fails on an unknown one. **Left:** The host-key-pin canary was not re-run after the pinning: its only listed run is from 2026-10-20.

Every `appleboy` ssh/scp step in the repository — roughly sixty across the deploy, the canary and two
smaller workflows — references its action by **tag**, not by commit SHA. A tag is mutable: whoever
controls the repository can move it, and the next run of our deploy would execute different code with
the production SSH key in its environment.

Raised twice on 2026-10-20: by the security review of the rollout as a low-confidence item, and by the
automated commit review against the canary file. **The automated report named only the canary**, which
is the misleading part — the canary is six steps and the deploy is fifty-one. Pinning the flagged file
alone would leave the real exposure untouched while making the warning disappear.

**The part neither report mentioned, and the reason this is more than hygiene.** The host-key guard
(`check-ssh-action-host-key-pinned.py`) classifies each action **by tag name** to decide whether that
version supports fingerprint pinning, and the canary proved enforcement **for those tags**. If a tag
moves, both the classification and the proof silently describe code that is no longer what runs. The
guard would keep passing. So SHA pinning is not an independent improvement — it is what keeps the
host-key work true over time.

**What closing it involves**, so nobody underestimates it: resolve each tag to its SHA, keep the tag in
a trailing comment for readability, and teach the guard to key its version table by SHA with the
comment as the human label. A plain find-and-replace would leave the guard unable to classify anything
and, with discovery now failing closed, would turn the whole deploy red.

**Check on closing:** no workflow references a third-party action by a mutable ref; the host-key
guard's table is keyed by SHA and fails loudly on an unknown one; and the canary is re-run so the
enforcement proof is attached to the SHAs that actually run.

## 259. The `pre:bash:*` refusal texts are Russian, and no gate covers the hooks at all (2026-10-21)

**Closed (2026-12-24).** PR #1678: No file under .claude/hooks contains Cyrillic, the corpus test asserts `DEGRADED MODE`, and check-no-russian-letters.mjs scans .claude/hooks with its own test.

The refusal paragraphs of `pre-bash-devserver-ttl-gate.sh`, `pre-bash-live-db-guard.sh` and
`pre-bash-safety.sh` are written in Russian, against the repository's English policy
(`.claude/rules/common/russian-language.md`). PR #1067 added more of it, consistent with the
surrounding block, and declared the deviation in its body rather than shipping it silently.

**Why it cannot be converted a hook at a time.** `ДЕГРАДИРОВАННЫЙ РЕЖИМ` is a cross-hook contract
token: `test-hook-command-corpus.sh` asserts it generically for every `narrowed` row across all three
hooks. Convert two hooks and that assertion breaks for them. `cmdscan.py` is not a usable
language-neutral substitute, because it appears in ordinary refusal text too, not only in the degraded
path. So the conversion is one atomic change over all three hooks, their coupled `--contains`
assertions and the `why` strings that `cmdscan.py` embeds in every hook's labels.

**The finding underneath the finding, and the more important half.** `check-no-russian-letters.mjs`
scans only `apps/api/src`. It exists to keep Russian out of the **product**, so `.claude/hooks/**` is
outside its scan entirely — nothing would have reported this, and nothing will report the next line
added. The conversion therefore holds only until somebody edits a refusal message, unless that scan is
widened to the hooks in the same change.

Test-case **labels** in the hook test files are deliberately out of scope: nothing asserts against
them, so there is no coupling argument, and translating them would bury a guard change under
translation noise.

**Check on closing:** no Russian remains in any `pre:bash:*` refusal text or in the `why` strings;
the corpus assertion keyed on the degraded-mode token still passes for all three hooks; and
`check-no-russian-letters.mjs` covers `.claude/hooks/**`, proven by a case that goes red when a Russian
line is added to a hook.

**Update 2026-10-21 — the count rose again and the branch is named.** The follow-up is
`architect/pre-bash-refusal-text-english`, and its scope table lives in PR #1067's body —
**re-derive the figures from there rather than from this entry**, because round six of that PR added
two more Russian refusal lines after the first measurement. The structure of the work is unchanged:
one atomic change across all three hooks, their coupled `--contains` assertions and the `why` strings,
plus widening `check-no-russian-letters.mjs` to `.claude/hooks/**` — without that last part the
conversion holds only until somebody edits a refusal message, since nothing scans the hooks today.

## 260. The senior-share override spec is flaky at 320px, proven rather than suspected (2026-10-21)

**Closed (2026-12-24).** projects-senior-share-override.spec.ts measures through `readStable` (two identical complete reads after the uk catalog and fonts), and its comments name the cause: reads taken mid-render during a locale switch or late font.

`projects-senior-share-override.spec.ts` asserts that the share row does not overflow its own box at
320px. On PR #1063 that assertion **failed and then passed on the identical head**, which is what makes
this a flake rather than a regression: two CI runs, one commit, different verdicts.

Worth recording how it was _not_ diagnosed, because the wrong method was tempting. A local run on a
scratch stack reproduced neither the failure nor a clean pass — 48 passed and 6 failed, different
tests, one of them on a Ukrainian catalog string — so that stack was not CI-equivalent and the agent
holding it correctly declined to call the CI failure a flake from it. The evidence is the CI-versus-CI
comparison on one SHA, not a local re-run.

The project's rule is zero tolerance for flaky E2E, so the answer is a diagnosis, not a re-run badge.

**Check on closing:** the overflow assertion either becomes deterministic or is replaced by one that
is, and the reason for the original non-determinism is written down rather than inferred.

## 261. The three external-URL guards are kept in step by hand (2026-10-21)

**Closed (2026-12-24).** PR #1729: external-url-corpus.ts in packages/shared/src/**fixtures** holds per-guard verdicts and is imported by the shared spec, the web test and the DDL integration spec; it is excluded from mutation.

`externalHttpsUrlSchema` (shared), `isSafeExternalUrl` (web, the last barrier before `window.open`)
and `HTTPS_URL_PATTERN` (the CHECK on every stored navigation URL) must agree on one property: https
scheme, non-empty authority, no embedded credentials. Nothing tests that they agree. Each names the
others in its comment and asks the next editor to change all three together.

That this is a real risk rather than a theoretical one is already on the record: the guards diverged
once — the shared schema accepted `https://user:pw@evil.test/a` while the column refused it — and a
comment describing the schema by its old pattern outlived the fix by a whole review round.

The mechanism that would close it was built and deliberately removed: one corpus of inputs with an
absolute expected verdict **per guard**, consumed by the shared spec, the web test and the DDL
integration spec. Absolute per-guard verdicts rather than an agreement assertion, because an agreement
assertion stays green when a change makes both guards wrong in the same direction. It came out of
PR #1063 because keeping the corpus out of mutated source needed build configuration — a rename plus a
`tsconfig.build.json` — which is not a coder-zone edit and did not belong inside a fix round. The work
is preserved as an ancestor of that branch and the follow-up starts from it.

Closing it needs the architect, because the honest form of the change is "test data must not be
mutated source", which is a statement about the mutation gate's exclusion predicate rather than about
code.

**Check on closing:** one corpus, imported by all three test surfaces, carrying a per-guard expected
verdict for each input; a new input is added in one place; and the corpus is not a public export of
`@crm/shared`.

## 262. The auto-merge workflow dispatches post-merge CI without a retry (2026-10-21)

**Closed (2026-12-24).** PR #1652: The post-merge dispatch step in auto-merge-on-label.yml retries, polls for the ci.yml run on the merge SHA and reports 'Merged, dispatch failed' separately.

`auto-merge-on-label.yml` squash-merges and then dispatches CI on `main`, because a `GITHUB_TOKEN`
squash raises no push event and would otherwise leave `main` untested. On the #1063 merge that dispatch
returned **HTTP 500** from GitHub and the job went red after the merge had already succeeded.

Nothing was lost that time — CI and Deploy both ran on the merged SHA anyway — but the shape of the
failure is what matters: a transient server error on an unretried call turns a successful merge into a
red workflow, and with slightly worse timing into a `main` whose post-merge CI never ran. That is the
safety net that catches a semantic conflict between two PRs each of which was green alone, so losing it
silently is the expensive outcome.

A red run that nonetheless merged is also the hardest signal to read correctly: the natural reading is
"the merge failed", which is wrong, and the second-natural reading is "ignore it", which is worse.

**Check on closing:** the dispatch retries a transient failure and fails loudly only when the
post-merge run genuinely did not start; and the job's conclusion distinguishes "merge failed" from
"merge succeeded, dispatch did not".

## 263. `job_queue_actions.created_at` is writer-settable, and the purge now makes that load-bearing (2026-10-21)

**Closed (2026-12-24).** Migration 2026-10-18_job_queue_append_only_triggers.sql adds the BEFORE INSERT trigger trg_job_queue_actions_created_at_now that forces created_at to now(); job-queue-append-only.integration.spec.ts asserts a backdated created_at is overridden.

The column is `defaultNow()` with no CHECK, and the only `BEFORE INSERT` guard in the queue DDL is on
`job_queue_generation_entries`. PR #1062 turned the end-of-retention purge on, which converts a
backdated audit row into evidence that **deletes itself within twenty-four hours**.

The append-only trigger cannot compensate, and this is the part worth reading twice: its two-year shape
bound reads that same untrusted column. So the assurance in the DDL header that misuse "cannot delete a
row that is not yet due" holds exactly as far as `created_at` is trustworthy, and no further.

It is deferrable only because no code path writes that table yet. The remedy is a `BEFORE INSERT`
trigger forcing `now()`, needing no schema change; it belongs with r5 Task 1.4b, and it **must land
before the first writer to `job_queue_actions` ships** rather than before any particular merge. The day
a writer ships without it, this stops being MED.

**Check on closing:** a supplied `created_at` cannot survive an insert into that table, proven by a
test that inserts a backdated row and finds `now()`; and the DDL header's claim is restated to rest on
the trigger rather than on the writer's good behaviour.

## 264. Two standing root overrides exist that `version-pins.md` does not record (2026-10-21)

**Closed (2026-12-24).** PR #1649: version-pins.md section 'Standing advisory overrides' records the follow-redirects and vite overrides with GHSA ids, reason and drop condition.

PR #1066 added `pnpm.overrides` for `follow-redirects` and `vite` to close a gating advisory pair.
`.claude/rules/common/version-pins.md` is the single source of truth for versions and overrides — it
documents the Fastify override by name and reason and carries a forbidden-overrides section — so two
live overrides that exist only in `package.json` make that file quietly incomplete.

Each entry needs its advisory ids, the reason it exists, and a **checkable** drop condition. The
original wording offered was "when the dependency tree no longer resolves below the patched version",
which is true by definition and gives a reader nothing to verify; the concrete conditions are that
`follow-redirects` goes when the lockfile's own `axios` requires the patched range, and the other goes
when the two app specifiers are bumped.

Which is the second half: `vite` is a **direct** dependency of `apps/web` and `apps/landing`, so
bumping those two specifiers would have closed the advisory without a standing root override at all.
That was declined deliberately — the PR was unblocking the advisory gate for every open PR in the
repository, and swapping an override for specifier bumps changes what two apps resolve — but the
override is the less honest shape, because a root override hides from whoever reads an app manifest.

**Check on closing:** `version-pins.md` records both overrides with ids, reason and a condition
somebody can check; and either the direct specifiers are bumped and the `vite` override dropped, or the
reason for keeping it is written where the pins live.

## 265. The retention cron is missing from the repo-wide swallow-and-log registry (2026-10-21)

**Closed (2026-12-24).** swallowing-handlers-db-error-log.spec.ts lists JobQueueActionRetentionCronService.handleRetention in its registry; the local assertion is marked deliberately redundant with it.

`swallowing-handlers-db-error-log.spec.ts` lists every cron that catches a database error, logs it and
does not rethrow, and asserts the shared contract on each: the SQLSTATE reaches the log through the
driver error on `.cause`, and no parameter values go with it.
`JobQueueActionRetentionCronService`, added by PR #1062, honours that contract and has an equivalent
assertion in its own spec, but is absent from the registry — the implementing agent made the local
assertion rather than reaching across zones, which was right.

The registry is the thing that catches the _next_ cron written without the contract, so a member that
is compliant but unlisted weakens it as a census even while the behaviour is correct.

**Check on closing:** the registry's case list includes the retention cron, and the duplicated local
assertion is either removed or marked as deliberately redundant.

## 266. A heredoc body handed to an interpreter bypasses both launcher gates (2026-10-21)

**Closed (2026-12-24).** PR #1659: cmdscan.py has stdin_program() and command-corpus.txt blocks the bash/sh/zsh and 'cat | sh' heredoc shapes.

Measured with a marker script on `PATH`, so execution is a fact rather than a reading. Four shapes
**execute** while **both** launcher gates allow them — the TTL gate and the live-db guard, on the
pre-PR revision and on the post-PR one alike:

```
sh <<'EOF' … EOF          executes · allowed by both gates
bash <<'EOF' … EOF        executes · allowed by both gates
zsh <<'EOF' … EOF         executes · allowed by both gates
cat <<'EOF' | sh          executes · allowed by both gates
the same launch, plainly  refused by both gates   (control)
```

**Root cause, and it is not a parser disagreement.** A heredoc body becomes the segment's `payload`,
while `CODE_CAPABLE` re-reads a segment's **arguments** — so the body never reaches the code path and
**no consuming command is ever consulted**. An unquoted delimiter leaks identically, which is how we
know the literal-span exemption is not what carries it. This is explicitly a different hole from the
two-tokenizer differential in [[241]], with a different cause; neither entry should absorb the other.

**Why it went unseen for so long is the part worth keeping.** The module docstring asserted that _"the
consuming command is what decides, not the text"_ — false for `sh`, `bash` and `zsh`. The file said the
case was handled, so nobody looked. That sentence is now corrected in two places and the gap is listed
in the module's canonical **STATED GAPS**, marked **not accepted**, unlike the three gaps beside it —
so a reader looking for "what this scanner does not do" finds it where they look rather than where it
bites them. The same shape as every other defect found on PR #1067: the claim was true of an intention
and false of the code, and only a check that ran the code could tell.

**Not a regression, and that is why PR #1067 was merged over it:** the hole is equally open before that
PR, which also closed two real leaks that the previous revision allowed. Holding a false-positive fix
hostage to a pre-existing hole would have cost the measured false positives — including one that
refused a reviewer's own harness-authoring heredoc with 37 bogus "launches" — and closed nothing.

**Check on closing:** the four shapes above are refused by both gates while the plain-launch control
stays refused; a body consumed by an interpreter reaches the same code path as an argument would; and
the entry moves out of the STATED GAPS list rather than being re-described as accepted.

## 267. The hook refusal texts are a third converted, and the honest measure is the guard, not a number (2026-10-21)

**Closed (2026-12-24).** PR #1678: check-no-russian-letters.mjs no longer has AGENT_EXCEPTIONS and reports 0 hooks excepted; no Cyrillic text is left in .claude/hooks.

PR #1073 converted the three launcher hooks' refusal text and `cmdscan.py`'s `why` strings to English,
with their coupled `--contains` assertions. **Four of twelve files are done — 85 of 257 refusal-text
lines** — and the rest sit behind `AGENT_EXCEPTIONS` in `check-no-russian-letters.mjs`.

**Do not trust the counts in this entry.** They were accurate when written and will drift with every
conversion, which is the defect this backlog keeps recording. The stable check is to run the guard:
`node scripts/devops/check-no-russian-letters.mjs` prints the live tally in its success line (files
scanned, hooks still excepted). A command that recomputes beats a number that decays — the same device
as the `Findings: … (N)` control line, and the reason this entry names the command rather than
restating the figure. Note also that "a third" describes **files**, not volume: the remaining eight are
smaller on average.

**Why the exception list is a ratchet rather than a carve-out**, and worth understanding before editing
it: a new hook is not on the list, so it is covered from its first line; and an excepted file that has
become clean **fails** the guard, so an entry cannot outlive its reason. Its review round found the
ratchet weaker than its own description in two ways — an excepted file could still _grow_, and a
removed entry was not detected though the message claimed it was — both closed in that PR. If you
extend the list, preserve both directions.

**Check on closing:** the guard's success line reports zero hooks excepted, `AGENT_EXCEPTIONS` is
empty or gone, and no `.claude/hooks` file contains Cyrillic.

## 268. Who owns a guard whose subject is another zone (2026-10-21)

**Closed (2026-12-24).** PR #1649: zone-of-write.md and architect.md both state that ownership follows file location.

`scripts/devops/check-no-russian-letters.mjs` is **DevOps-owned by location** and was extended by the
Architect in PR #1073 to scan `.claude/hooks/**` — which is **Architect territory by subject**. The
edit stands on an explicit Master instruction, the documented exception, and the architect flagged the
boundary rather than crossing it quietly.

The question is left deliberately open rather than answered by adding a glob: does ownership follow the
**file** or its **subject**? Both readings are defensible, and the comparable case decided differently
for a good reason — `scripts/devops/tests/lib/command-corpus.txt` _was_ added to the Architect zone in
#1067, because it is test data for tests the Architect already owns, so listing it described a boundary
that was already true. This is not that: it is a DevOps-owned guard being extended. Settling it inside
a translation PR is how two zone descriptions drift apart, which is the failure `zone-of-write.md`
already warns about in its own text.

**Check on closing:** `zone-of-write.md` and `.claude/agents/architect.md` say the same thing about
guards whose subject is `.claude/**`, and the rule states which of the two readings was chosen and why.

## 269. The Cyrillic scan is enforced in CI by wiring, not by a structural pin (2026-10-21)

**Closed (2026-12-24).** test-ci-wiring-russian-scan.sh pins the scan step, and the ci.yml step also runs when claude_docs is 'true'.

`check-no-russian-letters.mjs` runs in CI only because it happens to sit in the `guard-test` runner.
Nothing ties it there the way `check-guard-tests-exist.sh` ties each hook to a negative test case: that
meta-guard reads the hook list from `.claude/settings.json` and **fails** when a hook has no test, so a
missing test cannot pass silently. The Cyrillic scan has no equivalent — change the runner's wiring and
the scan goes quiet **without failing**, leaving a guard that reports nothing and looks healthy.

Raised by the architect against their own work, which is the reason it is here rather than discovered
later. It is the same shape as the defect PR #1073 exists to prevent: a check whose absence is
indistinguishable from a pass. One more instance of the pattern that ran through this whole epic — a
guarantee that holds because of a fact nobody re-reads.

Adjacent and worth deciding together: a PR changing only `.md` files under `.claude/hooks` currently
gets `code=false` and skips the step entirely, caught only by the post-merge push run.

**Check on closing:** removing the scan from the runner makes a test go red, and a documentation-only
change under `.claude/hooks` is still scanned in the PR run rather than only after merge.

## 270. A claim contradicted by the author's own evidence, because the false sentence was the better sentence (2026-10-20)

**Closed (2026-12-24).** PR #1649: doc-durability.md requires an absolute claim to carry its falsification and a rejection to cite the measured figure where one was obtainable.

A dependency review measured a parser's full option surface, identified two options as
entity-bearing, wrote a section naming them "load-bearing" and requiring they be pinned — and then
opened the same document with the headline claim that the parser had **no option** that could
resolve an entity. Both statements were in one file, by one author, in one sitting. The
contradiction was free to notice and went unnoticed for the length of the review.

The mechanism is not haste and not missing evidence. The false sentence was **stronger**: an
absolute reads as more authoritative than a qualified one, and the qualified version ("two options
bear on entities, but neither grants the library a capability it lacks") takes three clauses to
say. The author had already paid for the evidence, then discarded it at the summarising step
because the summary sounded better without it. That is the opposite of the failure in 256 and 257:
there, the gap was between what was measured and what was assumed; here the measurement was
correct and the **prose** contradicted it.

**Why review does not reliably catch it.** A reviewer who reads an absolute headline and its
supporting section together tends to **harmonise** them — reading the strong claim as a shorthand
for the careful one — rather than noticing they disagree. The two statements are far apart in the
document and each is locally plausible. It took a reviewer deliberately trying to **falsify** the
headline, treating it as a claim rather than a summary, to surface it.

Two further consequences showed up in the same document once the habit was looked for: a
competitor rejected as "slowest, lax" turned out to hold the worst advisory record on the
shortlist, and another rejected by characterising a third party's CVE history when the package's
own record was both measurable and sharper. In each case a measured fact was available and a
characterisation was shipped instead.

**What follows.** A claim stated as an absolute ("no option can", "it is impossible to", "nothing
in X does Y") is a **falsifiable assertion, not a summary**, and the cheapest guard is to attempt
the falsification before writing it — the attempt is usually one command against an already-
installed package. Where the honest claim is narrower, prefer the argument that survives an option
flip (a capability the dependency does not have) over one that rests on a current default. And
where a number or a measured fact exists, it belongs in the sentence instead of an adjective: a
characterisation cannot be re-derived by the next reader, and a count with a stated basis can.

**Check on closing:** in a long-lived decision document, every absolute claim either carries the
command that failed to falsify it, or is rewritten as the narrower claim that is true; and
rejections cite measured figures rather than adjectives where a figure was obtainable.

## 271. `apps/api` never typechecks its spec files, so a spec can assert against values that do not exist (2026-10-21)

**Closed (2026-12-24).** tsconfig.spec.json, the typecheck:specs script and the CI step running check-spec-typecheck-ratchet.mjs type-check the specs against a ratchet baseline.

Established by command, not by reading: `tsc -p apps/api/tsconfig.json --showConfig` resolves
`exclude` to `['node_modules', 'dist', '**/*.spec.ts', '**/*.test.ts']`, and **zero** of the 384
files in the program are specs.

**What it already cost.** Two specs in the `ApiJsonProvider` work used the literal `'DOU'`, which is
not a member of `JobSourceType` — the member is `'DOU_RSS'`. Nothing caught it but a runtime test,
because the compiler never looked at the file. This holds for every spec in the package.

**Why it belongs in this family of entries.** `pnpm typecheck` reads as covering the package, and its
green is indistinguishable from a green that checked the specs too. A spec asserting conformance to a
domain value that does not exist is the strongest form of a check that cannot fail: it is not merely
weak, it is about nothing.

**Closing it is not free, which is why it is an entry and not a fix.** Putting specs in the program
surfaces an unknown number of pre-existing errors across the package at once. Options, cheapest
first: a second tsconfig that includes specs, run as its own CI step, leaving the build config alone;
or include them in the main program and fix the fallout; or decide to leave it, recorded, so nobody
relies on spec-side types.

**Check on closing:** introduce a deliberate type error in any `*.spec.ts` under `apps/api` and
confirm the typecheck step fails. If it passes, the gap is still open — and that probe is its own
negative control, because a green from the current configuration proves only that it looked nowhere.

## 272. A guard test that asserts a timing property will be retried rather than fixed (2026-10-21)

**Closed (2027-01-02).** PR #2078: closed in the hooks and guards hygiene pass with regression tests.

**Partly done (2026-12-24).** PR #1344: mutation-gate.mjs installs its signal handlers before the spawn and case 11 waits for the child's TERM trap with a bounded wait. **Left:** The 50 runs under load are not recorded, and the PR itself says case 11 does not catch the old order at natural timing.

The CI job `Guard Tests` failed one file of 46 — `[script] SIGTERM to the parent is forwarded to the
child` — on a branch that touches **only** `apps/api/src/job-sourcing/providers/`, with `Guard Tests`
green on main's four preceding runs and the separate guard-over-guards workflow green at the same
commit. A provider-only diff cannot affect signal forwarding in a devops script, so this is the test.

**Why it needs a fix rather than a retry.** The assertion is about **timing**: the parent must still
be alive, have installed its handler, and forward before the harness looks. Under CI load those
orderings drift. "The forwarding is broken" and "the test looked too early" are indistinguishable
from outside, and that ambiguity is what guarantees a retry next time somebody meets it.

The repair is to wait on an **observable fact** — the child recording receipt, with a bounded wait —
rather than on elapsed time. Whoever takes it should check whether the sibling cases in that file
share the shape.

**Check on closing:** run the file 50 consecutive times under artificial load. A single green run
proves nothing here, because a flake's green and a fix's green are the same green.

## 273. The meta-guard over hooks cannot require a test for a `post:` hook (2026-10-21)

**Closed (2027-01-02).** Verified already fixed on `main`: `1883e9028a` (#1929) added `test-post-*.sh` to the architect zone grant — `.claude/rules/common/zone-of-write.md:55` and `.claude/agents/architect.md:85` now name `test-pre-*`, `test-post-*` and `test-hook-*` — and `check-guard-tests-exist.sh` derives the required path phase-agnostically as `scripts/devops/tests/test-<basename>.sh` (lines 44, 235), so a `post:` hook with no test fails the meta-guard.

**Partly done (2026-12-24).** check-guard-tests-exist.sh covers every hook phase, including post-_. **Left:** The zone grant in zone-of-write.md and architect.md names only test-pre-_.sh and test-hook-_.sh, not test-post-_.sh.

`check-guard-tests-exist.sh` reads the registered hook list and requires, from every hook that can
refuse, a negative case in a test file. It locates that file by a **naming convention that encodes
the `pre:` family only** — so a `post:`-phase hook satisfies the meta-guard by having no required
test path at all, rather than by having a test. The zone-of-write rule has the same shape: the paths
it grants the architect for hook tests are named for the `pre:` family, so a test for a `post:` hook
would have no owner path either.

**Why it is a gap and not a style point.** The meta-guard exists because a hook without a negative
test is indistinguishable from a hook that never refuses. For the `pre:` family that reasoning is
enforced; for the `post:` family the same reasoning is stated and not enforced, and the difference is
invisible from a green run. Two `post:`-phase hooks are registered today, so this is not hypothetical.

**Closing it** means deciding whether the convention should be widened (one glob covering both
phases, plus the matching zone-of-write grant) or whether `post:` hooks are deliberately exempt
because they cannot block — and if the latter, saying so in the meta-guard itself, where the next
reader will be standing.

**Check on closing:** register a `post:`-phase hook that can refuse and give it no test. The
meta-guard must fail. If it passes, the gap is still open.

## 274. The swallowed-failure hook reads a command's position, and an option that takes a value shifts it (2026-10-21)

**Closed (2026-12-24).** pre-bash-swallowed-failure.sh handles git options with values through GIT_VALUE_OPTS, and its test covers 'git -C <dir> show' as not missed.

The advisory hook added for the swallowed-failure class decides by **argument position** — which
token is the command, which is its subcommand — and it recognises a fixed set of commands whose exit
code is worth warning about. An option that takes a separate value (the directory form of a version
control invocation is the common one) inserts a token before the subcommand, so position-based
reading can identify the wrong token and the hook stays silent.

**Why this is the predictable failure of the design rather than a bug in one line.** A reader keyed on
position is correct exactly while the shapes it meets match the shapes it was written against. The
only durable fix is to consume options-with-values explicitly, the way the shared command analyser
already does for the patterns it knows, instead of assuming the subcommand sits at a fixed offset.

**Scope note.** This is the hook, not the rule: the always-on rule covers the class, and the hook is
advisory, so a miss costs a missing warning rather than a wrong refusal. That is why it is an entry
and not a fix.

**Check on closing:** issue the same swallowing command twice, once plain and once with an
option-that-takes-a-value before the subcommand, and confirm both produce the warning. A silent
second form is the open gap.

## 275. The swallowed-failure class has a second half that no command-phase hook can see (2026-10-21)

**Closed (2026-12-24).** PR #1655: check-script-swallowed-failure.py with a baseline and a test runs as the CI step 'Swallowed-failure scan (script interiors)'.

A command-phase hook sees what is launched. It does **not** see the interior of a committed shell or
Node script, so the same swallowed-failure shape written inside a repository script is invisible to
it — and scripts are where the shape does the most damage, because a script's exit code is what a CI
step reports as a pass.

**Why it belongs with the rule rather than with the hook.** The rule names the class: an instrument
that reports a negative or a success when it did not look. The hook catches the half that passes
through the command line. The other half needs a **static scan over script interiors**, run in CI,
and that is a different instrument with a different false-positive profile — a deliberate suppression
of a known-harmless swallow is legitimate and must have a way to be written down, or the scan will be
switched off within a week.

**The sequencing matters.** The scan should be built only after the advisory hook has run long enough
to show what it warns about in practice, because its warning log is the cheapest available estimate
of the scan's false-positive rate.

**Check on closing:** commit a script whose interior swallows a failing exit code, with no
suppression note. CI must fail. A green CI means the second half is still unguarded.

## 276. A read-only reviewer is exempted from isolation, and therefore inherits the orchestrator's live workspace (2026-10-21)

**Closed (2026-12-24).** PR #1645: The reviewer prompts, code-review-discipline and contracts.md require the line 'Reviewed: <PR>@<head sha> via gh pr diff'.

The isolation rule deliberately does not force a worktree on a read-only agent: a reviewer reads the
diff through the forge, not through a local tree, so paying for a worktree would buy nothing. That
reasoning is sound and the exemption should stay. What the rule does not say is **where a reviewer
without a worktree actually stands** — and the answer is the dispatcher's own directory, which for
an orchestrator is a live write workspace with a branch checked out and, often, uncommitted work.

**Observed, not theorised.** A security reviewer dispatched during this cycle reported its worktree
as the orchestrator's own path, sitting on a branch the orchestrator had just created for unrelated
work. It did no harm — it read every reviewed file at the PR head through the object store rather
than trusting the tree it was standing in, and said so — but nothing in the rule required that. A
less careful reviewer reads the local tree, believes it is reading the PR, and reports on the wrong
content with no way for anyone to tell from the report.

**The sharper version of the same hazard.** The rule already forbids issuing a reviewer a path built
from the PR number, because that path is shared by construction between all reviewers of one PR. The
exemption reintroduces sharing by a different route: not between siblings, but between the reviewer
and its dispatcher. The second is worse, because the dispatcher is the one party that is certainly
writing.

**What closing it does not mean.** Not "give reviewers worktrees" — that spends the cost the
exemption exists to avoid. The candidates are to have the reviewer read at an explicit commit rather
than from whatever tree it inherits (which the careful one here did unprompted), or to make the
inherited directory's identity part of the report so a mismatch is visible, the way the existing
`Worktree:` line makes a lost worktree visible.

**Check on closing:** dispatch a read-only reviewer for a PR whose head differs from the dispatcher's
checked-out branch, and have it state which content it reviewed. If its report cannot distinguish
the PR head from the tree it was standing in, the gap is still open.

## 277. A reviewer's checkout can be removed by nobody, and the documented escape route does not exist (2026-10-22)

**Closed (2026-12-24).** PR #1658: worktree_ledger.py and post-bash-worktree-ledger.sh record the tree that was really created, including variable and 'cd X &&' forms; test-post-bash-worktree-ledger.sh covers them.

A reviewer that needs to run something makes its own checkout in the shared session scratchpad. The
cross-agent guard permits removing only a worktree it recorded as yours, and it records one only when
the path given to `git worktree add` was a **literal**. A reviewer that creates its tree through a
shell variable — the natural thing to do, and what the skill's own example suggests — is then refused
when it tries to remove it, correctly, because the guard cannot expand the variable and so cannot
establish whose tree it is.

The rule answers that case by saying: a tree you cannot remove is reported to the orchestrator, who
sees all agents while the reviewer sees none. **That route does not exist.** The orchestrator is
refused too, by the predicate that a tree outside its own worktree is not its to remove — and that
refusal is right as a rule and total in effect. Measured today: two reviewers asked the orchestrator
to remove their checkouts, the orchestrator was refused on the first, and the scratchpad now holds
**18** such trees, most of them marked prunable, from reviews closed days ago.

**Why this is worth fixing rather than sweeping.** The accumulation itself is cheap — disk, and a
noisy `worktree list`. What is not cheap is that the rule tells agents to do something that silently
does not work, so every reviewer that follows it believes the tree will be cleaned and it never is.
A rule whose remedy is unavailable trains the reader to stop reporting.

**What closing it does not mean.** Not loosening the guard: refusing to remove a path whose owner
cannot be established is exactly right, and the incidents behind it were three worktrees of live
agents destroyed by a sweep that looked safe from inside. The candidates are to make the recorded
form the easy one (so a reviewer's natural invocation is the one that gets recorded), or to give the
owner a documented sweep that the guard recognises as theirs, or to have the trees carry their own
expiry the way the dev-server launcher already does.

**Check on closing:** have a reviewer create a checkout the way the skill's example shows, finish,
and attempt removal. If neither the reviewer nor the orchestrator can remove it, the gap is still
open — and count the scratchpad's trees afterwards, because the symptom is accumulation rather than
any single refusal.

## 278. CLOSED (2026-10-23) — wall-clock ratio specs, superseded by the timing-job split

**Closed by the `test/wall-clock-ratio-tests` work.** Both wall-clock ratio assertions (this one and
`growth.spec.ts`'s R-5 exponent) moved into a dedicated `timing_specs` CI job that runs alone, and each
guarantee kept a DETERMINISTIC check in the unit suite — for this spec, a count of event-loop turns
(an `execFileSync` runner reads 0) plus a module-mock assertion that extraction never runs in-process,
neither of which depends on machine load. No threshold was changed and no `.skip` was added. Two
residuals are recorded as entry 306 rather than left inside a closed entry.

### Original entry, kept for provenance

## 278-orig. The resume-render responsiveness spec asserts a wall-clock ratio and fails on a slow runner (2026-10-22)

The API unit spec for resume rendering (`AC3 — API responsiveness during a resume render`, in the
resumes module's `resume-render-responsiveness` spec) measures the worst event-loop stall with PDF
extraction in-process and again in the sandbox, and asserts that the in-process figure exceeds the
sandboxed one by a factor of five. On a shared CI runner the ratio is a property of the runner's load,
not of the code: measured once, in-process `197 ms` against a threshold of `211 ms` (sandboxed
`42 ms` × 5), on a PR that touched no file under `apps/`. A re-run of the same commit passed.

**Why this matters.** The project's position is zero tolerance for flaky tests, and the newer Flow
Gate makes "all checks fire at 100 %" an explicit goal — a check that fails on unrelated PRs teaches
people to re-run red until it is green, which is the habit every other gate depends on people not
having.

**What closing it does not mean.** Not deleting the guarantee: off-thread parsing being kinder to the
event loop is the point of the sandbox. Candidates: assert an absolute ceiling on the sandboxed stall
alone, compare medians over several samples instead of single worst cases, or move the ratio check to
a nightly job where a single miss is a signal rather than a blocked PR.

**Check on closing:** run the spec repeatedly under synthetic CPU load (e.g. several parallel
`yes > /dev/null` processes) and confirm it does not fail; then confirm it still fails if the
extraction is forced back onto the main thread.

## 279. Retroactive review of the five unreviewed collaborator PRs — finding map (2026-10-22)

PRs #795, #809, #865, #866 and #867 reached `main` with zero reviews (the gap Flow Gate now closes).
A retroactive code-reviewer + security-reviewer pass produced **75** numbered findings, each checked
against `main` of 2026-10-22. Every identifier is accounted for here; the per-task files carry the
full text. Open PRs #868/#869 were deliberately not counted as fixes.

| Destination                                   | Identifiers                                                                                                                        | n   |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | --- |
| task `retro-mr-matcher-access`                | SR-865-H-1, CR-865-H-1, SR-865-M-2, CR-865-H-3                                                                                     | 4   |
| task `retro-mr-webhook-ingest`                | SR-865-M-1, CR-865-H-4, SR-865-L-1, SR-865-L-2, CR-865-M-5, SR-865-L-5, CR-865-M-7, CR-865-L-12                                    | 8   |
| task `retro-mr-en-catalog`                    | CR-865-H-2                                                                                                                         | 1   |
| task `retro-salary-ledger-integrity`          | SR-795-M-1, SR-795-M-2, SR-795-M-3, SR-795-M-4, SR-795-L-2, SR-795-L-3, CR-795-M-7, CR-795-L-2                                     | 8   |
| task `retro-salary-form-defaults`             | CR-795-M-2, CR-867-M-2, CR-795-M-4, CR-795-L-3, CR-795-M-3                                                                         | 5   |
| task `retro-manual-ddl-coverage`              | CR-795-H-1, CR-795-M-6, SR-866-M-1, CR-866-M-1, CR-866-L-1, SR-866-L-1                                                             | 6   |
| task `retro-txdate-policy`                    | SR-809-H-1, CR-809-M-3, SR-809-M-1, CR-809-M-1, SR-809-M-2, CR-809-H-1, SR-809-M-3, CR-809-L-3, SR-809-L-2, SR-809-L-3, CR-809-M-5 | 11  |
| task `retro-txdate-reporting`                 | CR-809-H-2, CR-809-M-6                                                                                                             | 2   |
| task `retro-business-day-clock`               | SR-809-L-1, CR-809-M-2, CR-867-L-3, CR-867-M-1, CR-867-L-1, CR-867-M-3, CR-867-M-4                                                 | 7   |
| backlog 280                                   | SR-865-L-3, CR-865-M-6                                                                                                             | 2   |
| backlog 281                                   | SR-865-L-4, CR-865-M-8, CR-865-M-9, CR-865-M-11                                                                                    | 4   |
| backlog 282                                   | CR-795-M-1, CR-795-M-5, CR-795-M-8, CR-795-M-9, CR-795-L-1, CR-795-L-4, CR-795-L-5, SR-795-L-1                                     | 8   |
| backlog 283                                   | CR-809-M-4, CR-809-M-7, CR-809-L-2, CR-809-L-4                                                                                     | 4   |
| closed — fixed on main (#866 / service split) | SR-795-H-1, CR-809-L-1                                                                                                             | 2   |
| closed — process, now enforced by Flow Gate   | CR-865-M-10, CR-866-L-2, CR-867-L-2                                                                                                | 3   |

Sum: 4+8+1+8+5+6+11+2+7+2+4+8+4+2+3 = **75**.

**Check on closing:** every task and backlog entry above is closed or carries a recorded decision.

### Progress, 2026-10-24 — all 52 task-bound identifiers closed on `main`

The map above assigns every identifier a destination; this says which destinations have landed. The
arithmetic is the point, so it is reconciled rather than asserted, and it is derived from merged PRs
rather than from anyone's recollection:

| Destination                        | PR    | ids | state                       |
| ---------------------------------- | ----- | --- | --------------------------- |
| `retro-mr-matcher-access`          | #1094 | 4   | merged                      |
| `retro-mr-webhook-ingest`          | #1097 | 8   | merged                      |
| `retro-mr-en-catalog`              | #1091 | 1   | merged                      |
| `retro-salary-form-defaults`       | #1093 | 5   | merged                      |
| `retro-txdate-reporting`           | #1108 | 2   | merged                      |
| carried by the collaborator's #868 | #868  | 3   | merged — see the note below |
| `retro-salary-ledger-integrity`    | #1102 | 8   | merged                      |
| `retro-txdate-policy`              | #1113 | 9   | merged                      |
| `retro-business-day-clock`         | #1133 | 6   | merged                      |
| `retro-manual-ddl-coverage`        | #1137 | 6   | merged                      |

Closed: 4 + 8 + 1 + 5 + 2 + 3 + 8 + 9 + 6 + 6 = **52**. In flight or pending: **0**. Sum **52**, which
matches the task-bound total in the map above (the remaining 23 of the 75 are the 18 deferred to
backlog 280-283 and the 5 already closed).

**The three ids carried by #868** are `SR-809-M-1` = `CR-809-M-1` (the "payment cannot predate its
source" check applying only when `txDate` is supplied) and `CR-867-M-1` (`periodToDates` building
local-midnight keys). The map's header says open PRs #868/#869 were deliberately not counted as
fixes, which was correct when written — **#868 merged 2026-10-23T20:17:53Z**, so they count now. The
two task files record the scope change; this row is what keeps the sum reconcilable across it.

**Not a closure:** `retro-txdate-policy`'s and `retro-business-day-clock`'s counts here are 9 and 6,
not the map's 11 and 7, for exactly that reason. If you reconcile against the map without reading this
paragraph the sum will look wrong by 3.

**Closed by a decision, not by a code change.** `CR-795-M-6` (the multipart-salary ACTIVATE SQL re-runs on every deploy) counts as closed because the owner decided on 2026-10-24 to keep it re-runnable instead of making it a one-shot: a re-run is cheap and self-heals if a restore or a bad replay ever re-creates the retired unique index, whereas a one-shot marker would stop that for good. The reasoning is backed by two executed assertions in `manual-ddl-replay-salary.integration.spec.ts` (a second ACTIVATE is a no-op; ACTIVATE removes a re-created retired index) — see PR #1137.

**What this cycle left open, all tracked.** The 18 identifiers deferred to backlog 280-283 stay open as recorded decisions; they are not counted as closed. The follow-ups found while closing these tasks are in the backlog entry titled "The accountant and senior-stats month windows are still UTC while the graph buckets by Kyiv month; three non-UTC test failures are invisible to CI" (cited by title — the numbering in this file has moved repeatedly) and in the entry that carries the transaction-date policy's unwired writers.

## 280. Meeting-recorder transcripts are kept forever and outlive their interview (2026-10-22)

**Partly done (2026-12-24).** PR #1698: The retention cron calls purgeExpiredRecordings (12 months), purgeInterviewRecordingsInTx exists, and recording-purged / media-purged events are emitted. **Left:** listUnmatchedRecordings has no pagination; Legal must confirm the 12-month period.

`MeetingRecorderRetentionCronService` purges only webhook receipts. `interview_recordings.snapshot`
(transcript, notes, analysis — candidate personal data) is never deleted; deleting an interview sets
`interview_id` to NULL, which moves the transcript to the ADMIN unmatched queue instead of removing it.
The audit actions `recording-purged` / `media-purged` exist but nothing emits them; the unmatched list
has no pagination. (SR-865-L-3, CR-865-M-6.)

**Needs a decision before code:** a retention period (Legal) and whether deleting an interview deletes
its recordings. Candidates: an ADMIN purge endpoint that emits `recording-purged`, a snapshot retention
cron, cursor pagination on the unmatched list.

**Check on closing:** create and delete an interview with a linked recording on a scratch DB; the
transcript must be gone (or scheduled for deletion) by the agreed policy.

## 281. Meeting-recorder minor hardening (2026-10-22)

**Closed (2026-12-24).** PR #1698, #1731: authTagLength is set and the tag length checked, throttle-decorators.spec.ts pins the throttles, LinkRecordingDialog and the admin integration forms use useForm, and InterviewsService takes an injected policy.

- SR-865-L-4 — `Aes256GcmHkdf.decrypt` does not pin `authTagLength: 16` (now shared by the credentials
  crypto v2 as well).
- CR-865-M-8 — admin connection dialogs and `LinkRecordingDialog` hold form state in `useState`
  instead of TanStack Form.
- CR-865-M-9 — `RelaxableThrottle` semantics changed for all callers (`Math.max(globalLimit, prodLimit)`
  with the relaxed TTL) with no test.
- CR-865-M-11 — `InterviewsService` defaults `new InterviewAccessPolicyService(db)` in its constructor,
  bypassing DI.

**Check on closing:** a short-tag ciphertext is rejected; `RelaxableThrottle` has a spec for both modes.

## 282. Multipart salary follow-ups (2026-10-22)

- CR-795-M-1 — `mySalaryState` / `mySalaryAggregateState` are computed per senior-summary request and
  read by no web code. Decide: wire a dashboard reader or delete the fields.
- CR-795-M-5 — salary unit specs pin Drizzle call shapes; behavioural coverage lives only in
  DB-skipping integration specs.
- CR-795-M-8 — `createAutomaticSalary` does three round trips and one transaction per employee; two
  set-based statements suffice.
- CR-795-M-9 — no E2E for "Add salary part"; the mocked funding-source E2E does not assert that
  `idempotencyKey` is sent.
- CR-795-L-1 — unreachable `BadRequestException` guard in `createSalary`; orphaned
  `FINANCE_SALARY_ALREADY_CREATED_FOR_MONTH` error code.
- CR-795-L-4 — the multipart invariant (marker table, prepare/activate deploy) is not in
  project-state or the finance module doc.
- CR-795-L-5 — mandatory `idempotencyKey` breaks tabs open during a deploy with a plain Zod 400; a
  stable error code would let the client say "reload".
- SR-795-L-1 — between PREPARE and ACTIVATE a second manual part hits the legacy unique index → raw 500.

**Check on closing:** each bullet closed or explicitly declined in this entry.

## 283. Custom transaction date follow-ups (2026-10-22)

**Partly done (2026-12-24).** The shared transactionBusinessDay helper exists. **Left:** PaySalaryDialog still prefills from today's rate, the minimum-date hint still has two different msgids across the dialogs, and no Playwright spec covers the picker min/max.

- CR-809-M-4 — `PaySalaryDialog` prefills the expected amount from today's rate even when the payment
  is backdated.
- CR-809-M-7 — no E2E for the eight dialogs that gained a date picker; no TZ matrix for date tests.
- CR-809-L-2 — the business-day idiom and the dialog clamp are copy-pasted (about eight and four
  places); one shared helper and one hook.
- CR-809-L-4 — the same "minimum date" hint has two msgids; unify.

**Check on closing:** one Playwright spec covers a date picker's min/max; the hint has one msgid.

## 284. A test derived from a defect inherits the defect's one-sidedness (2026-10-22)

**CLOSED as a lesson, not an open item** — recorded because it explains five separate defects in one
phase and the fix is a habit, not a change.

A finding says "X leaked" or "X was unbounded". The test written from it therefore asserts the
**refusal**: the secret is absent, the over-long input is dropped, the cap fires. The **acceptance**
side has no finding to prompt it, so nobody writes it — and a bound is exactly the place where only
the pair distinguishes `>` from `>=`.

Vacancy-sourcing phase 2 produced this five times: at the identity-key length cap, at the bounded
JSON depth bound, twice at the redaction caps, and at the redaction input budget. Each time the fix
was correct and its test was single-sided, so the next mutation round found it again in a new place.

The sibling variant: asserting that a value **changed** rather than **what it changed to**. A
redaction test passed on `changed === true` while the first 44 characters of a username sat in the
output.

**The rule:** the expected value comes from the **specification**, not from the bug report. Write the
acceptance-side assertion first, then the refusal side.

**Check on closing:** in a fix round's diff, every new bound has a case at the limit **and** one past
it. A diff with only refusal cases is the defect, whatever the finding said.

## 285. A true-but-incomplete claim survives the careful reader who would catch a false one (2026-10-22)

**Closed (2026-12-24).** PR #1649: doc-durability.md requires a complete list to be generated or to carry the command that re-derives it; its rationale names this item.

A false claim is caught by the first person who checks it against the code. A claim that is accurate
as far as it goes is **confirmed** by that person, and the part nobody thought to check stays wrong.

The clean example: a PR body stated that the response cache key included "source type, board, config
version, page and cursor". Every one of those five was true. It omitted `query` — so two sources on
one board, one searching `python` and one `java`, shared a cache entry; a `304` on the second
returned the first's body, and the batch reported `SUCCEEDED` with the wrong posting stored.

Same family, same phase: an exception file asserting that a dependency bump "would break" a spec,
true when written and false after the bump happened; a comment quoting a predicate that a later
commit had already replaced; and a decision record whose headline claim ("no option can resolve an
entity") contradicted its own supporting section two screens below.

**The repair is construction, not care.** Derive the claim from the thing it describes — build the
cache key **from the request** rather than from a list of fields someone must keep in sync, the way
the coverage floors are derived from `git ls-files` instead of a typed number. A claim that cannot
drift out of step needs no reader to re-check it.

### The same shape in this file's own numbering (2026-10-24)

**Measured.** Three unmerged branches each appended after the then-highest entry, 306, and **two
different findings were both numbered 307** — one on `docs/backlog-301-instances`, one on
`feature/r5-3.6-rss-adapters` — because two sessions read "the highest is 306" at the same moment. A
third branch's 308 avoided it only by accident: that agent had been told 307 was taken by information
the other session could not have had.

**The hazard is the resolution, not the collision.** Both appends land at the end of the same file, so
git conflicts — and the tempting resolution, keeping both sides, yields a file with two entries
numbered 307 and **no conflict markers left to notice**. One of the two branches carries seven
in-code `[[307]]`-style pointers, so a silent concatenation would leave some of them citing the other
session's entry. Whoever hits that conflict renumbers; they do not concatenate.

**Why it belongs in this entry rather than its own.** A hand-assigned sequential number in an
append-only file shared by concurrent writers is an enumeration maintained by care, which cannot be
re-derived and drifts the moment two people hold it — this entry's case exactly.

**What actually closed it, and what only looked like a cure.** The obvious candidate is a
collision-proof identifier: a date-plus-slug heading (`2026-10-24-scratchpad-flat-directory`) turns a
simultaneous append into a textual conflict in two places rather than a number race. That is a
**trade, not a cure**, and this entry is the wrong place to overstate it: it moves the collision to
two sessions choosing the same slug on the same day — less likely, not impossible — and it costs the
ability to order entries by eye. What genuinely closed the hazard in the measured case was something
else: **both sides removed their pointers' dependency on the identifier**, citing each entry by its
title instead of its number. After that a renumber costs one heading per side and the merge order
stops mattering for correctness, whatever the identifier scheme is. That is `doc-durability.md`'s own
rule — a symbol rather than a coordinate — applied one layer up, to the address of a record rather
than to a line in a file. Changing the file's heading convention remains a larger decision than any
one PR and is not taken here.

**Check on closing:** a sentence in a long-lived document that enumerates fields, versions or
behaviours is either generated from the source, or carries the command that re-derives it. An
enumeration maintained by hand is a future true-but-incomplete claim.

## 286. A fresh worktree cannot commit, and only the expensive fix is written down (2026-10-22)

**Closed (2026-12-24).** light-track.md section 'Fresh worktree without node_modules' documents the cheap commit route through the main checkout's node_modules/.bin and rules out --no-verify.

A fresh agent worktree has no `node_modules`, so husky's `pre-commit` fails `ENOENT: lint-staged` and
**nothing can be committed** — including a branch whose whole diff is two markdown files.

The obstacle is documented, and so is the heavy fix (a full `pnpm install`, plus a web build for the
generated route tree). The **cheap** fix is not: put the main checkout's `node_modules/.bin` on
`PATH` for the commit, so the real `lint-staged` and `prettier --write` run against the worktree's
staged files.

That gap has already cost a policy violation. One coder, blocked by it, reflexively ran
`git commit --no-verify` — forbidden with zero tolerance — then caught itself, reset, and recommitted
through the hooks, disclosing the lapse. A second agent hit the same wall the same day and found the
`PATH` route on its own. The undocumented cheap path is where an agent under time pressure reaches
for the forbidden one.

**Check on closing:** cut a worktree with no `node_modules`, stage a markdown change, commit. If it
succeeds with hooks running and without an install, the cheap path is available. If the only
documented routes remain a full install or `--no-verify`, the gap is open.

## 287. `xml/growth.spec.ts` gates on a timing exponent and fails under load (2026-10-22)

**Partly done (2026-12-24).** PR #1104: The exponent assertions moved to growth.timing.spec.ts (best-of-N) in the non-required timing_specs job, and prescan.opcount.spec.ts is the deterministic guard. **Left:** The item's closing check, 50 consecutive green runs under artificial load, is not recorded in the repository.

The ReDoS/quadratic-growth gate for the XML port asserts a growth **exponent**. Measured during
phase 2: at one PR's base commit, with the change absent, the full `job-sourcing` suite failed **4 of
4** runs, a different exponent assertion each time; on the branch, 2 of 3; in another agent's run it
failed once at 2.02 against a 2.0 bound and then passed twice.

The gate is worth having — it is the only standing check on the class that dominates real XML parser
advisories — which is why the fix is **not** to raise the threshold. Raising it quietly removes the
protection R-5 exists to provide. The likely repair is warm-up plus best-of-N, or expressing the
assertion as a ratio against a same-run baseline rather than an absolute exponent, which is what the
port's own R-5 assertions already do after absolute ceilings proved unusable under the gate's own
4-way concurrency.

**Update 2026-10-23 — it is not a local-load artefact.** The same single assertion failed on a **CI
runner**, on a diff of two docstrings whose import closure is byte-identical to `main`: 1 failed of
9827, exponent 2.026 against the 2.0 bound. It also blocked one agent's pre-push gate six times in a
row before passing on the seventh with unchanged code. So the gate now costs merges as well as agent
time, and "under load from sibling agents" is no longer a sufficient description of when it fires.

**Check on closing:** 50 consecutive runs under artificial load, green. One green run proves nothing:
a flake's green and a fix's green are the same green.

## 288. A stale justification keeps a dead audit exception alive (2026-10-22)

**Closed (2026-12-24).** PR #1672: Every group in pnpm-audit-exceptions.json carries 'verified' and 'check', and check-pnpm-audit.mjs fails on a stale verification and on advisory ids that are no longer reported.

`scripts/devops/pnpm-audit-exceptions.json` held an `@xmldom/xmldom` group covering ten GHSA ids.
Its text justified the exception by asserting that bumping to the patched version **would break**
`resume-text-extraction.service.spec.ts`. That bump had since happened, the spec had been rebuilt for
it, and it passes — so the justification had been false for some time, and `pnpm audit` no longer
reported any of the ten ids. The gate's own stale-exception warning named them; nothing acted on it.

This is worse than a stale comment. A comment misleads a reader; a stale **justification** is a
standing licence to ignore a real advisory, because the next person who finds the group reads a
reason and moves on. An exception file is the one place where "true when written" is not good enough.

**Check on closing:** every group in that file carries the date its reachability claim was verified
and the command that verified it (`pnpm why <pkg> -r`), and the gate's stale-exception warning is
treated as a failure to triage rather than noise.

## 289. Auto-merge cannot merge a draft, and says so only in the job log (2026-10-22)

**Closed (2026-12-24).** PR #1652: auto-merge-on-label.yml has the step 'Refuse a draft PR', which writes to the check summary and a PR comment.

A PR was labelled `merge-approved` with every required check green and did not merge. The
auto-merge workflow failed with `GraphQL: Pull Request is still a draft (mergePullRequest)`. The PR
then carried a red `Squash merge if CI green` check and a `ci-failed` label, so its `mergeStateStatus`
read `UNSTABLE` — which looks like a code problem and is not one.

Cost: one cycle, and a misleading signal while it lasted. The fix is trivial once known
(`gh pr ready <n>`, then re-apply the label to re-trigger), and the workflow did behave correctly —
it refused and named the cause.

**Check on closing:** either the auto-merge job states "draft" in its own check summary rather than
only in the log, or agents open PRs ready-for-review by default. The second is cheaper and is now in
the dispatch briefs.

## 290. A requirement deferred to a task that does not own it belongs to nobody (2026-10-22)

**Closed (2026-12-24).** PR #1649: review-findings-transfer.md requires a deferred requirement to name a target that explicitly owns it and whose own description contains it.

Task 2.4b found that the fetch port hands the collection loop an already-decoded **string**, so the
XML port's byte-level decoding never runs on a fetched feed: a mis-decoded feed arrives full of
U+FFFD and was parsed as a **successful** feed with corrupted titles. The PR deferred byte-faithful
decoding to Task 2.5.

But the plan puts charset in **Task 2.2**, and Task 2.5 has no bytes or charset item at all. So the
deferral pointed at a task that would never pick it up, nothing in the repository tracked it, and
2.2's extension was outside the phase's approved scope — the requirement would have fallen between
the two and stopped being anyone's.

A deferral names a **destination**, and an unchecked destination is indistinguishable from a decision
not to do the work. This is the planning-level form of entry 285: "deferred to 2.5" was a claim that
read as complete.

**Check on closing:** a PR that defers a requirement names the task that owns it **and** that task's
own description contains a matching item. If it does not, the deferral is a drop.

## 291. The meeting-recorder auto-match decides a safety question by comparing two different clocks (2026-10-23)

**Closed (2026-12-24).** PR #1698: matchKeyChangedAt is written with the database now(), and meetingRecorderCallStartOnOurClock compares on the server clock; unit and integration tests cover it.

`matchMeetingRecording` admits an interview as an auto-match only when its match key changed **before**
the call started — the guard that stops a transcript being attached across candidates after somebody
edited a call URL. The two sides of that comparison come from **different clocks**:
`interviews.matchKeyChangedAt` is written from the application clock (`new Date()` at the two places in
`InterviewsService` that change the key), while the call's start time is the **provider's** reported
value, taken from the recording payload.

**Why that is a defect rather than a nicety.** The predicate asserts an ordering of events, and an
ordering is only meaningful inside one clock domain. If the provider's reported start runs ahead of our
server clock — ordinary skew, no adversary needed — a key changed _after_ the call still compares as
earlier, and the auto-match proceeds on exactly the state the guard exists to refuse. The failure is
silent: an auto-match that should have been declined looks like a successful one.

**Not trivially exploitable, and that is why it is an entry rather than an incident.** The payload
arrives over a signed webhook, so the start time is not freely attacker-chosen. The reachable case is
clock skew between our host and the provider.

**What a fix has to decide** (the shape, not the line): which clock is trusted, and how the other is
brought into it — comparing against the server's receipt time of the first event minus the reported
duration, or keeping the provider's value but requiring a margin, or writing `matchKeyChangedAt` from
the database's `now()` so at least our half has one source. A margin alone moves the boundary without
removing the differential, so whichever is chosen should say what it does about the other half.

**Found by** the automated security review on a merge commit, attributed to the already-merged work that
introduced the column, not to the PR that merged it.

**Check on closing:** set the host clock behind the provider's reported start by more than the intended
margin, edit a call URL after the call began, and confirm the auto-match is refused. A test that only
exercises the ordering within one clock cannot see this.

## 292. The grant tuple bounds how many exceptions exist, not which columns they name (2026-10-23)

**Closed (2026-12-24).** PR #1691: privilege-classes.ts declares EvidenceGrantColumns and RedactionGrantColumns as fixed tuples, and privilege-classes.type-probe.ts asserts that an appended column does not compile.

The privileges manifest's column-write exceptions are typed as a fixed-length pair, so adding a **third**
exception requires a type change a reviewer will see. That property holds and is what the prose claims.
What it does **not** bound is the column list inside each exception: appending a seventh column to the
evidence-row INSERT grant is the likelier widening, and it is gated only by exact-value tests rather
than by the type.

**Why it is worth an entry.** The type was chosen precisely so a widening cannot arrive as an appended
line. That reasoning applies with equal force one level down, where it is not enforced. Three tests
currently catch it, which is why this is a follow-up and not a finding — tests are a weaker gate than a
compile error, not an absent one.

**Check on closing:** append a column to the evidence grant's column list and confirm the build fails,
not merely a test.

## 293. `[:print:]` admits invisible and direction-overriding characters (2026-10-23)

**Closed (2026-12-24).** PR #1691: The redaction function refuses the zero-width, bidi and BOM code points, and an integration spec labelled 'backlog 293' drives every one of them.

The redaction function refuses a request id containing a non-printable character, because that id is
written into the server log that serves as the evidence channel for redactions. Measured during review:
the class rejects the line separators and the C0 controls — so a forged **line** is impossible, which is
the threat the guard was sized for — but admits zero-width space and the right-to-left override.

**The residual is a reader problem, not a log-integrity one.** Those characters cannot break a log line;
they can mislead a human reading one in a terminal. Narrowing the id to a strict character set would
close it.

**Locale note, because it changes the direction of any drift:** `[:print:]` semantics for non-ASCII
depend on the database's ctype. The databases measured are UTF-8; on a `C`-locale cluster the guard
becomes **stricter**, never looser.

**Check on closing:** pass an id containing a zero-width space and confirm it is refused.

## 294. `apps/api`'s typecheck builds only one of the two workspace packages it depends on (2026-10-23)

**Closed (2026-12-24).** The typecheck script in apps/api/package.json builds both @crm/shared and @crm/inference first.

In a fresh worktree `pnpm --filter @crm/api typecheck` fails on unresolved types from `@crm/inference`,
because the script builds `@crm/shared` and not `@crm/inference`. The failure is unrelated to whatever
is being changed, which is the expensive part: every agent that provisions a new worktree meets a red
typecheck that points at files it did not touch, and has to discover the missing build step.

**The same shape with a different package** is already documented for the web route tree, so the gap is
the script's dependency list rather than one package.

**Check on closing:** provision a worktree, run that typecheck with no manual builds, and confirm it
passes or names the exact build it needs.

## 295. Byte-faithful decoding has an owner and no tracked item (2026-10-23)

**Closed (2026-12-24).** PR #1679: boundedFetchBytes hands bytes and Content-Type to the XML decoder; xml-source.charset-quarantine.spec.ts collects a UTF-16 feed.

Phase 2's feed ingestion receives **text** from the fetch seam, not bytes. So the XML port's decoder
never runs on a fetched feed, and a feed the fetch already decoded wrongly is caught only by a
heuristic: a body holding U+FFFD whose declaration is not UTF-8 is refused as drift. The deferral is
deliberate and now points at the task that owns content type and charset — but owning it in a plan
section is not the same as being tracked, and the carryover note states this extension sits outside
the owner-approved phase-2 scope. A requirement whose owner is a task nobody has started is a
requirement with no date.

Two consequences are already written into the code and the merged PR body, and they are what makes
this more than tidiness: a board declaring a legacy single-byte encoding refuses its **whole feed**
when one employer pastes one replacement character, and a feed declaring `utf-16` can **never**
collect, because the injected BOM and the declaration disagree by construction.

**Check on closing:** the fetch seam hands bytes plus a declared charset to the XML port, no BOM is
injected, and a `utf-16`-declaring feed collects.

## 296. The response cache stores a third party's validators unbounded and replays them as headers (2026-10-23)

**Closed (2026-12-24).** PR #1679: isSendableValidator in stored-validators.ts is applied on both store and send; api-json.provider.spec.ts covers both sides.

The conditional-request cache keeps the `ETag` and `Last-Modified` a source returned and sends them
back as `If-None-Match` / `If-Modified-Since` on the next request. Neither is bounded or validated on
the way in, and both are attacker-controlled: a source can return a megabyte of header, or bytes that
are illegal in a request header, and the next request carries them.

This is the shape already documented for cursors — a value a third party chose, persisted and then
replayed into our own request — so the answer should be the same one: a length bound and a character
whitelist at the point of storage, in the store binding rather than at each call site.

**Check on closing:** an oversized or illegal validator is refused at storage, the next request omits
it rather than sending it, and a test asserts the refusal on both the store and the send side.

## 297. A readable cache slot is free-form, so an adapter can put a credential in it (2026-10-23)

**Closed (2026-12-24).** PR #1679: api-json.credential-cache-key.ts enforces the slot label charset, with a test that a slot outside it is an adapter bug.

Each cache entry is addressed by a one-way digest plus a human-readable **slot**, which exists so a
person reading the cache can tell what an entry is. The slot is supplied by the adapter as free text
and is stored as given. Nothing stops an adapter author from interpolating a query string, a token or
a signed URL into it, and unlike the digest the slot is not one-way.

No adapter does this today; the exposure is the next one written, which is why it belongs with the
other "the next author" items rather than as a defect.

**Check on closing:** the slot's type or its construction prevents free interpolation — a closed set
of labels, or a constructor that rejects anything but a short literal — and a test pins the refusal.

## 298. One hostile entry discards a whole page, and a feed is one document (2026-10-23)

**Closed (2026-12-24).** PR #1679: xml-source.provider.ts records the owner decision of 2026-12-15 (quarantine the entry, refuse a page above MAX_QUARANTINED_ENTRY_RATIO) with tests for both shapes.

Two independent refusals in feed ingestion are page-wide rather than entry-wide: a body holding
U+FFFD under a non-UTF-8 declaration, and a genuine identity collapse where two entries carry distinct
provider ids on one link. Both refusals are **correct as refusals** — this is not a false positive —
but a feed arrives as a single document, so the cost of either is the entire source for that run, and
it repeats every run until the offending posting rolls off.

The open question is availability, and it has two defensible answers: quarantine the offending entry
and collect the rest, or keep refusing the page because a document that cannot be trusted in part
cannot be trusted in whole. That is a product decision about whether partial coverage beats none, so
it was deliberately not settled inside a fix round.

**Check on closing:** the chosen answer is written down with its reason, and a test asserts the
behaviour for both shapes — not only for the one that was easier to reproduce.

## 299. The collapse gate is blind in one direction, and only the blind direction is undocumented behaviour (2026-10-23)

**Closed (2026-12-24).** PR #1680: The nativeIdOf docstring in api-json.types.ts records the decision (the adapter's responsibility), and a characterisation test in api-json.provider.spec.ts pins it.

The loop's identity-collapse check runs **only** when identity fell back to the canonical URL. It
therefore catches an adapter whose URL is coarser than the provider's ids, and misses the reverse: an
adapter that pins a coarser native id than it reports makes identity key on that id, the check is
skipped, and two distinct postings collapse onto one key stored as a success, silently.

The justification "the adapter declared it" holds for the adapter's choice of **field**, never for the
feed's **values** in that field. The contract is now stated in the hook's own docstring, which is the
minimum; what is not decided is whether the loop should detect the second direction at all, since
doing so means comparing values the adapter told us to trust.

Latent today, verified against the tree rather than inferred: the only feed binding reads one field on
both sides and its mapper cannot set the id, and no adapter exists on the JSON binding. It becomes
live with the first phase-3 adapter that derives the two from different fields.

**Check on closing:** either the second direction is detected with a test that fails without the
check, or a written decision says it is the adapter's responsibility and the docstring is the whole
answer.

## 300. The cross-agent hook records worktree ownership only for an unchained `add`, so no reviewer can clean up after itself (2026-10-23)

**Closed (2026-12-24).** PR #1658: The worktree ledger v2 (worktree_ledger.py, post-bash-worktree-ledger.sh) normalises temp paths and records the actual tree, with tests in test-post-bash-worktree-ledger.sh.

The isolation hook permits removing a worktree only when a record ties that path to the agent, and it
writes that record when it sees the `add`. It does not write one when the `add` arrives as a chained
segment after a `cd`, or when the harness has since changed the agent's working directory — and in
both cases the later `remove` is refused as unverifiable, **even for a literal absolute path the agent
created itself**.

The refusal is the correct default: ownership that cannot be verified must not be assumed, and three
incidents are why. But the effect is that honest cleanup is impossible for a whole class of correct
usage, so scratch checkouts accumulate until the owner removes them by hand. Four were orphaned in one
day by four different reviewers, and the orchestrator is refused as well, so there is no in-session
escalation path.

**Check on closing:** an agent that creates a worktree at a literal path can remove that same path in a
later call regardless of how the `add` was composed or whether its working directory changed, while a
sibling's path stays refused — both arms asserted by the hook's own tests.

### A second, measured cause: the macOS `/tmp` symlink (2026-10-24)

Ownership also fails to record when the path is **correct, literal and the agent's own**. Measured:
`/tmp` on macOS is a symlink to `private/tmp` (`ls -ld /tmp` → `/tmp -> private/tmp`). The harness
issues the scratchpad to an agent as a `/private/tmp/...` path, so `git worktree add` is called with
`/private/tmp/...`, while the hook's recorded scratchpad root is the `/tmp/...` spelling. The two name
the same directory and do not match as strings, so nothing is recorded and the later
`git worktree remove` is refused with `WORKTREE-REMOVE` — on a tree the agent demonstrably created.

An agent that did everything the rule asks (literal path, own identifier in the name, inside its own
scratchpad) still cannot clean up after itself. The affected agent declined to force past the guard,
which is correct — "this looks abandoned" is not an observation it can make — so the refusal is working
as designed on the removal side while the recording side is the defect.

**The escape route is closed from both ends, measured 2026-10-24.** The rule's answer to a tree you
cannot remove is "report it to the orchestrator, who sees all agents". The orchestrator is refused
too, by `WORKTREE-REMOVE`: the path is not _its_ worktree either, and the refusal is correct as a rule.
Tried from the orchestrator with the literal path, after the creating agent had already been refused —
so neither the agent that made it nor the only party the rule names as the fallback can clear it, and
it genuinely falls to the owner. **Measured scale at the time of writing: 16 such checkouts across two
sessions' scratchpads**, most from reviews closed hours earlier.

**The app's own cleanup cannot reach these (measured 2026-10-24).** The obvious alternative to an
owner-run command is the desktop app's "Clean up inactive sessions" facility. It qualifies sessions by
**no activity for at least 30, 60 or 90 days** — those are the only accepted values — so a tree
stranded today is outside its reach by design, and will stay so for a month. It also cleans
_session_ worktrees, not the scratchpad checkouts reviewers create. So the escape route is closed from
a third end as well, and "just use the app's cleanup" is not an answer to this entry.

A related sharp edge found in the same attempt: passing the path through a shell variable gets
`WORKTREE-OPAQUE` instead, because the hook cannot expand it and refuses rather than guess. That is
right, and it means any batch cleanup must expand each path to a literal first — which is also why a
loop over `git worktree list` cannot be the fix.

**It is a leak with a rate, not a backlog of 16 (re-measured 2026-10-24, ~50 minutes later).** The
count went 16 -> 19 in that window, and the three new ones are exactly the three reviewer checkouts
dispatched in it: one per review that needed to run something. So the number in the paragraph above is
not a quantity to clear once; it is a reading of a meter. Whatever the figure says when you read this,
it is wrong and it is larger.

That changes the priority rather than the diagnosis. A fixed backlog of stranded trees is housekeeping
the owner can do when convenient; a leak of one tree per review is a cost on every review this repo
runs, and the registered-worktree total is already 81. Re-measure before acting, reading the producer
into a variable first so that an unread list cannot pass for an empty one:

```
wt=$(git -C <main repo> worktree list --porcelain)
printf '%s' "$wt" | grep -c '^worktree '                    # total registered
printf '%s' "$wt" | grep '^worktree ' | grep -c 'claude-501' # in session scratchpads
```

**Check on closing:** an agent creates a worktree at the `/private/tmp/...` path the harness issued it
and then removes it, with no intervening step. Both commands succeed. And a tree whose creator is gone
can be cleared by _someone_ without forcing past the guard.

## 301. A verification can be real but less precise than the claim it supports (2026-10-23)

**Closed (2026-12-24).** verification-integrity.md has the rows 'a published sha' and 'a count as evidence'.

`verification-integrity.md` distinguishes "did not look" from "looked and found nothing". The retro-PR
wave produced a third shape it does not cover: **looked at less than was then asserted.**

Measured. An agent reported `Pushed: <branch> @ cd23a486173f3b42c3d3e2a3e0c0ec2a4a1dbd3d`, with the
evidence "`git ls-remote` returns `cd23a486173f`, identical to local HEAD". The comparison was
genuine — and true, for the twelve characters it covered. The full forty-character sha printed beside
it does not exist in the repository; the real parent is `cd23a486173fb5957d3968c5b6a2e17b54f299a0`,
which shares exactly that twelve-character prefix. The orchestrator then passed the published sha into
a reviewer's dispatch, where the compare API answered 404 and the reviewer had to find the real parent
itself.

Nothing was lost, because the branch was genuinely pushed — but the artifact the project treats as the
checkable assertion (`stream-watchdog.md`'s `Pushed:` line, whose whole purpose is that a reader can
re-run it in one command) was not re-runnable. A reader who pastes it gets "object does not exist" and
cannot tell a mistyped sha from a lost push.

**Why this is worth a rule rather than a reminder.** Short-prefix comparison is the normal, correct way
to eyeball git output; the defect is only in stating the long form afterwards. So the cure is not "be
careful" but a form: compare and state the SAME object. Either print what the command printed, or
compare full shas (`git rev-parse HEAD` against `git ls-remote origin <branch> | cut -f1`).

**Check on closing:** take a report carrying a `Pushed:` line and run `git cat-file -t <sha>` on the
exact string it published. It resolves, or the line was never checkable.

### Two further instances, both within hours of the entry being written (2026-10-24)

The entry above was written from an agent's report. Both people who then read it committed the same
class — which is the argument for the mechanical cure rather than the attentive one.

**Instance 2 — the orchestrator, against another session's branch.** Printed a head sha truncated to
nine characters for a status line, then typed a full forty-character sha into
`gh pr merge --match-head-commit`. GitHub refused: _"Head branch was modified."_ Measured afterwards —
real head `a0a1d3410216dcd6d6044b12a2ed4f7047239dd1`, asserted
`a0a1d3410b65ba54eb4cd59f26ad7e0ee1ea2b1b`; nine characters shared, the rest invented. Nothing about
the branch had moved. The branch's own session first explained the refusal as a race with a PR-body
edit (a body edit does re-trigger Flow Gate), and then **withdrew that explanation**: it had a true
fact that fitted the symptom and offered the fit as the finding, without asking the one question that
settles it — _what sha did you pass?_

**Instance 3 — a sample asserted as a census.** A session briefed a devops agent that `zod` was
declared in **three** manifests (`apps/api`, `apps/web`, `packages/shared`), stated as a measured fact.
It is **five**: `apps/landing` and `packages/inference` also resolved the vulnerable entry. Three
places had been looked at; the look was reported as the count. The agent exceeded its brief and found
the other two, which is the only reason the advisory fix was not a _failed_ fix — a bump touching only
the obvious three leaves the gate red and looks like a bad patch rather than an incomplete search.

**What the three have in common, and the precision the cure needs.** Not carelessness: in each case a
real observation was made and then restated at a width it did not cover — twelve characters published
as forty, nine as forty, three manifests as "three manifests". Procedural rules in this repo are
observable only through an assertion a reader can re-run, and in instance 2 the published claim had no
re-runnable assertion beside it: the forty characters came from fingers, the nine from a command. So
the repair is a **substitution, not a discipline** — pass the thing the command printed
(`--match-head-commit "$(git ls-remote origin <branch> | cut -f1)"`), and for a count, publish the
command that produced it (`git grep -l '"zod"' -- '**/package.json'`) rather than the number alone.
"Be more careful" does not close any of the three; printing the instrument's own output closes all of
them.

**Instance 5 — a restoration verified against memory (2026-10-24).** After the scratchpad-filename collision recorded
in this file (the entry headed "The session scratchpad is one flat shared directory"), the agent that had overwritten another PR's body rebuilt it and declared it restored — having
verified by grepping for two strings it remembered writing, finding them, and stopping there. Two
lines added earlier by someone else were still missing and would have failed the Flow Gate again. The
shape is this entry's exactly, applied to a recovery rather than a measurement: a sample (what I
remember putting in) asserted as a census (the document is whole). The cure is the same substitution —
verify a restoration against the artifact's required contents, not against recall; for a PR body, the
Flow Gate's own step list is that contract and it is machine-readable.

## 302. Truncating a command's output hides what the command was run to find (2026-10-23)

**Closed (2026-12-24).** PR #1642: verification-integrity.md lists a window onto the output as a form of the defect and requires evidence to be captured whole and counted first.

`pre:bash:swallowed-failure` catches a discarded stderr piped into a counter. It does not catch the
adjacent move: reading a command's output through `tail -N` / `head -N` and acting on what survived.

Measured, same wave: an agent ran a merge, read the result with `tail -6`, and so did not see that
`deploy.yml` had ALSO conflicted — it noticed only because a wiring guard failed afterwards and
`git status` showed `UU`. Its own write-up names the lesson: truncating a command's output is
precisely how a second conflict hides. A merge reports one conflict per file; a window onto the end of
that report is a window onto some of the files.

Same family as form 1 in `verification-integrity.md` — the information that would have corrected the
reader went somewhere the reader did not look — but the channel here is truncation rather than
redirection, so neither the rule's text nor its hook mentions it.

**Candidates:** state in the rule that a command whose output is EVIDENCE is read whole (or filtered
by a predicate that cannot drop a case, e.g. `grep -c '^CONFLICT'` for the count and then the list);
extend the advisory hook to flag `tail`/`head` applied to `git merge` / `git rebase` / `git cherry-pick`
output. The hook half is optional; the rule half is the point.

**Check on closing:** a merge with conflicts in two files, read the way the rule prescribes, reports
both.

### Instance 2 — truncation plus an anchor that could never match (2026-10-24)

A PR body carried "E2E 866 passed, 0 failed". It was false, and the author diagnosed its own
instrument rather than its memory. **Two faults compounded:** the run was captured through
`| tail -40`, so only forty lines ever existed to search; and the search was
`grep '^\s+[0-9]+ failed'`, which cannot match Playwright's summary line because ANSI escapes
(`ESC[1A ESC[2K`) precede the whitespace. The absent match was read as zero failures — a count offered
as proof of an absence with no proof the input was read, which is `verification-integrity.md`'s form 1
reached by a different route.

Re-measured properly (full stdout to a file, ANSI stripped, pattern unanchored, reconciled against
`--list`): **866 passed · 238 failed · 26 skipped · 13 did not run = 1143**, matching the chromium
total exactly. The reconciliation against a known total is what turned a plausible number into a
checkable one, and it is the cheap habit worth copying: a count that does not have to add up to
anything is a count nobody can falsify.

### Instance 3 — a red step retried until green, with its reason truncated away (2026-10-24)

Reported verbatim by the agent on PR #1110, and it is worth preserving in its own words because the
honesty is what makes it usable: _"The first `git push` failed in the husky pre-push script (code 1),
and I did not capture why. A second attempt piped through `head` and its result was unclear, so I
discarded it. The third, redirected to a file, passed and pushed."_

Three separate failures of instrumentation in one sequence, and only the third attempt was
instrumented well enough to be believed:

1. **A red step whose reason was never captured.** A pre-push failure is the gate doing its job; a
   pre-push failure nobody read is indistinguishable from flake, and the only available response to
   it is to try again. That is the habit every other gate in this repo depends on people not having.
2. **`| head` on the diagnostic output**, which is this entry's own defect: the reason was probably in
   the lines that truncation discarded.
3. **An "unclear" result discarded rather than resolved.** Discarding an inconclusive measurement and
   re-running is the same move as re-running red until green; it differs only in that nobody can
   later tell it happened.

The agent reports no hook was bypassed, and the final push is independently checkable
(`git ls-remote origin` matched local HEAD), so the work itself is sound. **The defect is that
red -> red -> green across three attempts is on the record with no explanation, and that is exactly the
shape an intermittent gate failure and a real one share.** Nothing here distinguishes them.

**What would have cost one command:** `git push > /tmp/push.log 2>&1 || tail -50 /tmp/push.log` on the
FIRST attempt — redirect before you need it, not after two attempts have already failed. The agent
arrived at this form by the third try; the point of writing it down is that it is available on the
first.

**Check on closing:** a pre-push failure in any agent's report is accompanied by the reason, or by a
statement that the reason could not be obtained and why. A report that says a push failed and later
succeeded, with nothing in between, is incomplete on its face.

## 303. User-facing error text left over from the retro-PR wave (2026-10-23)

**Closed (2026-12-24).** PR #1731: getUserFacingErrorMessage / extractBackendMessage never return raw server text, salaryMonthSchema uses the code zod.SALARY_MONTH_FORMAT, and the uk catalog has no ASCII apostrophe between Cyrillic letters.

Five findings from reviews and QA that were deliberately not fixed in their PRs, because each touches a
shared string or a path outside the diff that produced it. Grouped because they are one sweep.

- `INTERVIEW_NOT_FOUND` («Співбесіду не знайдено») states the failure and no next step.
- The uk catalog mixes the ASCII apostrophe with the typographic one (78 msgids typographic against
  21 ASCII at the time of measurement). A catalog-wide sweep, not a per-PR fix.
- A 4xx with no canned status line falls back to «Не вдалося виконати запит…», which repeats «Не
  вдалося» directly under a title that already begins with it ("Couldn't" twice in en).
- An uncoded Nest 403 (`Forbidden resource`) is absent from the generic reason phrases, so it renders
  raw and in English beneath a localised title. Not reachable on the link endpoint today, whose guards
  return a coded 403 — reachable the moment an endpoint does not.
- Uncoded errors with a non-generic server message pass through verbatim (`connect ECONNREFUSED …`,
  `interviewId: Invalid UUID`). Not observed on a real path.
- The admin edit dialog surfaces a raw English `salaryMonth: Format YYYY-MM` for an invalid month; it
  needs a coded API error, not a cosmetic patch.

**Check on closing:** no user-facing surface renders an uncoded server message verbatim, and the uk
catalog uses one apostrophe.

## 304. Small UI and data defects observed during retro-PR QA (2026-10-23)

**Partly done (2026-12-24).** MonthPickerField renders months by locale, seed domains are valid (seed/domains.spec.ts), and drop-routing-hub.spec.ts expects the localized amount. **Left:** The senior salary aggregate month still differs from the create form's default month with no recorded decision; the shared Alert title and description still differ only by weight and a small margin.

Each was seen on a real stack, none belongs to the PR that surfaced it.

- The salary Month input renders its value in English («September 2026») under a uk locale and clips
  slightly at 375px.
- A senior's own salary aggregate is computed for the CURRENT month while the create form defaults to
  the PREVIOUS one, so a part created with the default does not appear in the aggregate until the next
  month. Predates the multipart-salary work.
- The shared `Alert` separates title from reason only by font weight and a 4px gap, so a two-part
  message reads as one block.
- DROP balance figures render as `1 250,50 USD` where a spec expects `$1,250.50` — a locale-formatting
  change that an E2E spec still asserts the old way (surfaced as an unexplained E2E failure during an
  A/B run, in a component absent from the diff under test).
- Seeded `interviews.notes_domain` values fail `interviewSchema`, so the link-recording dialog shows
  its error state against a freshly seeded scratch database until the column is nulled. Either the seed
  or the schema is wrong; QA runs currently work around it.

**Check on closing:** each bullet fixed or explicitly declined in this entry.

## 305. `non_deleted_transactions` now has a third production definition site; the drift guard reads one (2026-10-23)

**Closed (2027-01-02).** Verified already fixed on `main`: non-deleted-transactions-view-consistency.spec.ts now reads the whole drizzle/manual folder (readdirSync added in 533b58c589, PR #1938), so a new manual file can no longer escape the consistency check.

The view is re-created by more than one manual DDL file, and the consistency spec that exists to catch
drift between the schema and production reads only the 2026-08-03 file. The multipart-salary prepare
DDL already had this shape before the salary-creation-intent DDL added a third. So a change applied
through either of the newer files is invisible to the guard that exists for exactly that risk.

Not a defect today — the definitions agree — which is precisely why it will not announce itself when
they stop agreeing.

**Check on closing:** alter the view in ONE of the newer DDL files only, and the guard fails.

## 306. Two residuals from the timing-job split (2026-10-23)

**Closed (2026-12-24).** PR #1679: prescan.opcount.spec.ts counts operations deterministically, and timing_specs is a leg of post_merge_alert in ci.yml.

Both were disclosed by the author of the split rather than found afterwards, which is why they are an
entry instead of a finding.

- **The quadratic-scan guarantee is no longer a merge gate.** The `timing_specs` job sits outside the
  `quality` aggregator by design — that is what makes a single miss a signal rather than a blocked PR —
  and it runs only when `apps/api`, `packages/shared`, the lockfile or `ci.yml` change. So nothing
  blocks a merge on it. **This repo has already been burned by the adjacent arrangement:** a nightly
  mutation run stayed red for twenty days because "the nightly checks it" is not the same as anyone
  reading it. So the open question is not "required or not" — making it required reinstates exactly the
  load-sensitivity the split removed — but **who notices a failure**. Candidates: fold its conclusion
  into the telemetry digest that already reaches a human, or alert on it the way `deploy-alert.yml`
  alerts, or accept it as advisory and say so in the job's own header.
- **The 2.0 exponent threshold has a false-negative range.** Measured during the split: a quadratic
  PI scan with a 64-character step fits BELOW 2.0 and the assertion stays green. So the original spec
  did not only fail under load — it also passed on a real regression. The split did not create this and
  did not fix it. A deterministic operation count would, but none was reachable without instrumenting
  the parser (product code, outside the test author's zone), so the seam has to be added deliberately.

**Check on closing:** a quadratic scan with a 64-character step is caught by something, and a failing
`timing_specs` job reaches a human within a day without anybody thinking to look.

## 307. The session scratchpad is one flat shared directory, so a plain filename is everybody's (2026-10-24)

**Closed (2026-12-24).** agent-isolation.md rule 3 puts every scratch file under the agent's own directory and names the review body file per PR.

**Measured, in another session, 2026-10-24.** Two agents of the same session each wrote their PR
description to `pr-body.md` in the shared session scratchpad. The second `gh pr edit --body-file` then
published **one PR's description onto the other PR**. It was noticed and rebuilt, but the rebuild was
itself incomplete (recorded as instance 5 of entry 301).

**Why no existing rule covers it.** `agent-isolation.md` learned this exact lesson for _worktrees_ —
the session scratchpad is shared by every agent of a session, so a scratch path proves nothing about
whose it is, and the cure there was a path derived from the agent's own identifier plus a record of
ownership. Nothing says the same for _files_. The hook enforces the worktree half; the file half is
unwritten, and the orchestrator-written briefs in this repo routinely tell agents to "write the body
to the scratchpad first" (the write-then-post pattern from `dev-flow-resilience`) without saying where.

**Why it is worse than a lost file.** A clobbered scratch file is cheap; a clobbered _published_
artifact is not. The failure surfaces as a PR whose description belongs to a different change — which
a reviewer may read as the author's claim about the diff in front of them, and which the Flow Gate
will judge on step lines that were never written for that PR.

**Candidates.** Brief agents to derive scratch filenames from their own identifier (the convention
`agent-isolation.md` already uses for trees), or have the write-then-post guidance in
`dev-flow-resilience` name the file rather than the directory, or — cheapest and mechanical — have
each agent write under a per-agent subdirectory so a plain basename is safe again.

**Check on closing:** two agents of one session, each told to write a PR body "to the scratchpad",
produce two files that cannot collide — verified by running it, not by reading the brief.

## 308. The account meter's spend record depends on six things no code does yet (2026-10-24)

**Closed (2026-12-24).** PR #1681: The metering code fences a second executor, carries markSent in CollectionContext.meter, records incurred cost in reconcile and settles dead reservations (settleDeadAttemptReservations), with specs.

Findings from the three review axes on the shared account-meter reservation store. None could be
closed inside the store: each needs either the port the collection loop sees, or a worker that claims a
run under a lease — and neither exists. They are one entry because they share that cause, and because
closing any one of them alone still leaves the meter's `used` unable to mean what a reader assumes.

**THE OPEN OWNER IS PLAN TASK 2.5, AND IT IS STILL OPEN.** Several bullets below name a role —
"whoever claims a run under a lease" — and that role is Task 2.5 of the vacancy-sourcing plan, which
owns the run registry, the collection cadence and durable work ownership, and which is not
implemented: no registry or run-worker file exists under the job-sourcing directory, and the service's
registry is still the in-process map holding the legacy provider contract. Registration was
deliberately cut from the manifest task on the same grounds — nothing in production builds a
`CollectionContext`, so there is nothing for a registered adapter to be handed. Written out here
because the task files that say so are gitignored, and an address a reader cannot open is not a
destination.

- **A reservation can be handed to two live executors of one attempt, and the second charge is
  silently dropped.** The store reuses a reservation that is still in the RESERVED state, reading that
  state as "the request never left". RESERVED is equally the state of a live worker about to send, and
  the store holds no evidence of which. Measured: six concurrent executors of one attempt received one
  reservation between them; two of them each sent a real request of cost 2 and the meter recorded 2.
  The second settlement was a no-op, so the second worker believed it had been charged. N overlapping
  executors cost N times the amount and are charged once — the overspend direction. The store now
  carries this as a stated CALLER precondition (at most one live executor per attempt identity), with
  a characterisation test named "TWO live executors of one attempt SHARE a reservation — the
  precondition, measured" in the store's integration spec: whoever fixes this will see THAT test fail,
  which is the signal to delete it and assert the fix. It cannot be enforced from inside: the distinguishing fact would have
  to arrive through the collection context, which carries no owner token, and whose fencing epoch is
  written by no code in the repository — the column defaults to 1 and the lease recovery that would
  advance it is unimplemented. So folding the epoch into the reservation key would separate nothing
  while making the file look fenced. **Whoever claims a run under a lease owns establishing the
  exclusivity and asserting it there.**

- **Nothing can record that a request left, so "release only provably unsent cost" has no caller that
  can honour it.** The store exposes a way to mark a reservation sent; the port the collection loop
  actually sees exposes only reserve and reconcile, and nothing in the repository builds that context
  yet. So in production the sent state is never recorded. Measured: a reservation whose request
  physically left, released because the send was never recorded, took the meter from a hold of 4 to all
  zeroes with 4 units really spent. What protects the loop today is that the JSON page collector marks
  the outcome uncertain _before_ it fetches — not the store's guard. Either the transport calls the
  mark at the moment the request leaves, with its transaction committed first, or the sent state is
  formally retired with a reason. Deciding it by silence is the one option not available.
  OWNER: the quota-adapter task, plan Task 3.5b — it is the first task with a transport that
  actually sends, and its own text carries the item. Named here because the task file that
  says so is gitignored.

- **Settlement charges the full reserved worst case, with no path to correct the row.** Reconciliation
  carries no actual cost, so a source billed per returned record is charged its whole page every time:
  a call returning 3 records against a worst case of 50 burns 50 credits in the ledger. Safe for
  overspend and wrong for accounting — on a money-denominated monthly meter the drift is permanent and
  compounding, because a second settlement is a no-op and the used amount is already written. Until the
  port can carry the incurred cost, `used` is an upper bound on spend rather than spend, and nothing
  downstream may report it to the owner as money actually billed. The store's docblock says so now.
  OWNER: the quota-adapter task, plan Task 3.5b — it is the first task with a source whose real
  cost differs from its reservation, and its own text carries the port change. Named here
  because the task file that says so is gitignored.

- **A crashed worker strands a reservation that nobody can classify or settle.** The plan's lease
  recovery is the named owner, but its text speaks only of uncertain reservations, and a crash mostly
  strands a RESERVED one: the settlement runs in a `finally` that a crash never reaches. With no record
  of the send, a stranded RESERVED row whose request was already in flight cannot be told from one that
  never left — so the safe reading (hold as uncertain unless provably unsent) is the only sound one,
  and it is not what "reschedule uncertain reservations" describes. The store also exposes no way to
  enumerate or settle a dead attempt's rows, so the recovery has no entry point to call.

- **The port's own comment describes a refusal shape that is no longer the only one.** The
  collection-loop-facing meter port documents its reservation call as returning `null` when the
  budget refuses — "a COST_STOP, not an error". Since the per-unit sanity ceiling was added, the
  store has a second refusal shape: an amount above the ceiling THROWS rather than returning
  `null`, because a cost estimate that large is a defect and not a budget condition. A loop author
  reading the port's comment would handle only the `null` and meet an uncatchable throw. The store's
  own class docblock now states both shapes; the port's comment is in a provider base, outside the
  zone of the task that introduced the ceiling, so the correction travels with the port change in
  the first item above rather than on its own.

- **Nothing proves a quota key reaches the redaction list.** The credential reader returns the key
  together with the list to append to the collection context's `secrets`, and that return value is
  where every assertion stops — because no code builds a collection context, there is no end-to-end
  path from the reader to a redacted report. The consequence is concrete: a caller that takes the key
  and ignores the `secrets` list passes every test in the credential spec and leaks the key into
  whatever it logs or reports. This belongs to the step that CONSTRUCTS the context, which is Task 2.5
  above and not the adapter task — the adapter task's own text names `secrets` only as a port, so
  pointing the deferral there, as an earlier edition of the credential spec's comment did, named an
  owner that did not hold the item.

**Check on closing:** two concurrent executors of one attempt each sending a real request are charged
twice, not once; a worker killed between sending and settling leaves cost held rather than released;
a per-record source that returns 3 records against a worst case of 50 is charged 3; a recovery
process can name and settle the reservations of an attempt whose worker died; the port's comment
names both refusal shapes, so a loop built from it handles the throw as well as the `null`; and a
configured quota key is provably absent from a report the collection loop produced, asserted on the
report rather than on the reader's return value.

## 309. A posting whose employer is withheld at the source has nowhere to live (2026-10-24)

**Closed 2026-11-19 by PR #1433** (a Djinni posting whose employer the feed withholds is stored; prod
Djinni runs create postings since the deploy). Original text below.

**Open.** Found while reviewing the RSS adapters of r5 Task 3.6; it is the reason two of the three
sources yield nothing.

An observation with no employer is quarantined `MISSING_COMPANY`, a rule introduced with the shared
observation identity seam. That rule reads every empty employer as a defect. **Djinni's feed carries
no employer field at all** — the site withholds it until a candidate applies — so a correct adapter
over a healthy feed produces zero stored rows, and the source is worthless rather than partial.

"Withheld at the source" is a third value, distinct from "present" and from "we failed to parse it",
and the ingestion contract cannot express it. Settle, before writing code: what deduplication does
when one of two sources naming the same posting discloses the employer; what a per-senior company
exclusion means against an unknown employer, since an excluded company can arrive anonymously; and
whether an anonymous posting is worth a SENIOR's attention at all. The last is the owner's call.

**Second, separate requirement, same area:** the shared feed reader exposes only the common
RSS/Atom fields, so a feed's namespaced extension elements are parsed but unreachable by an adapter.
EU Remote Jobs' employer IS in its feed, as `job_listing:company`, and is lost to this; We Work
Remotely's region, country, type, skills and expiry are lost to the same gap, which is why the
enrichment item of that task shipped undone. An extension slot stays untrusted input: the port's
existing bounds on element count, depth and value length apply to it unchanged.

**Check on closing:** a Djinni-shaped item that is quarantined today produces a stored posting whose
employer is explicitly unknown; an EU Remote Jobs item produces an employer read from its namespaced
element; and no new bound ships with only a refusal-side test.

## 311. Flow Gate: three matcher and classifier gaps found by using it (2026-10-24)

**Closed (2026-12-24).** PR #1661: flow-gate.mjs tolerates Markdown decoration on verdict lines, counts test/setup.* as a test file, and shows Spec-Review as skipped with 'no Task declared (Skip-Task)' when the Task step is skipped.

All three surfaced while putting real PRs through the gate on the day it became required. None is a
false pass — each is a false FAIL, which is the cheaper direction, but each costs a review round and
teaches the author to distrust the gate.

- **A bolded step line is invisible.** `**Task:**` / `**Plan:**` do not match; the line must be plain
  at line start. Markdown bolding is the obvious way to write a labelled line in a PR body, so this
  will recur. The matcher tolerates a `- ` / `* ` bullet but not emphasis.
- **A vitest setup file is not a test file.** A PR whose only code hunk was `apps/web/app/test/setup.ts`
  reported `Tests: MISSING`. The file is listed in `setupFiles` of `apps/web/vitest.config.ts`, so it
  is test infrastructure by definition, and the author had to add a `Skip-Tests:` line for a change
  that is nothing but tests.
- **`Skip-Task:` silently waives `Spec-Review` too.** Spec-Review is required only when a `Task:` line
  is declared, so skipping Task removes the spec axis with no second reason and no visible trace — the
  gate's own table then reads `n/a` rather than `SKIPPED`, which is the one place a reader would look.
  One recorded skip quietly buys two.

**Candidates:** tolerate `**` and other emphasis around a step key; treat files under a package's
`test/` directory (or any file named in a vitest `setupFiles`) as test files; and make `Spec-Review`
read `SKIPPED (no Task declared)` rather than `n/a`, or require its own skip line when Task is skipped.

**Check on closing:** a PR body with `**Task:**` passes the Task row; a PR whose only code change is a
vitest setup file does not report `Tests: MISSING`; and a `Skip-Task:` PR shows Spec-Review as skipped
with a reason rather than as not applicable.

### A fourth gap, and it is not a matcher gap: a verdict is not pinned to the commit it was given on (2026-10-24)

Separated from the three above because they are cosmetic and this one defeats the gate's purpose.
Measured by reading the gate, not inferred:

```
git show origin/main:scripts/architect/flow-gate.mjs | grep -nE 'commit_id|head_sha|latest'
```

`latest` is selected by `ts(it.at)` among trusted-association markers. **`commit_id` and `head_sha`
do not appear in the file at all.** So a positive verdict stays positive across any number of
subsequent commits, and the gate reports the step `done`.

**The reviewed code and the merged code can therefore be different code, with nothing in the gate's
output distinguishing them.** This is the same shape as the defect the Flow Gate was built to close:
the gate exists because five PRs merged with no review, and this hole lets a PR merge with a review
of something else. Narrower, and not hypothetical — observed on PR #1110, where `Verdict: APPROVE`
and `Spec Review: PASS` were given on `abc3fa24c`, and a further commit followed. The gate would
have passed it on those verdicts; it was caught by hand, which is exactly the attentiveness a gate
exists to replace.

**What makes it fixable:** a GitHub review object carries `commit_id`, the commit it was submitted
against. A PR comment does not, so comment-borne verdicts have only `created_at` and are strictly
weaker — a fix must say what it does about them rather than treating them as always fresh.

**The trade to get right, and the reason this is not a one-line change.** If any follow-up commit
invalidates a verdict, then every PR-body edit forces a fresh review round, and a gate that expensive
is one people route around — worse than the hole. A docs-only exemption (every changed path ends in
`.md`) is the obvious relief and is consistent with the gate's existing docs-only rule. There is also
a reporting choice worth making deliberately: `MISSING` is strictest, but a distinct `STALE` status
tells the author whether they need to run a reviewer or get a fresh pass, and those are different
remedies.

### It happened in production while the fix was in review (measured 2026-10-24)

Not a hypothetical any more. **PR #1103 merged at 02:25:44Z carrying stale verdicts on all three
axes**, hours after this gap was written up and while the fix for it (#1116) was under review. The
fix's own blast-radius run had named #1103 as the one PR that would newly block — and it merged
before the fix did.

Measured, and the arithmetic matters because the raw diff grossly overstates it:

|                                                            | files | lines        |
| ---------------------------------------------------------- | ----- | ------------ |
| diff from the code/security verdict sha to the merged head | 53    | +6544 / −207 |
| of those, files the PR itself **owns**                     | 4     | +462 / −28   |
| same, measured from the spec `PASS` sha                    | 2     | +184 / −25   |

The 53-file figure is almost all base-branch movement — the branch merged `main` in between, which
brought three other PRs with it. **Quoting it as "merged without review" would be false**, and it is
the trap entry 301 describes: a real measurement, less precise than the claim it would support. The
honest number is the intersection of the drift with the PR's own net diff, which is exactly the
quantity #1116's rule computes (`drift ∩ P`) — the entry and the fix agree on what to measure.

What actually merged unreviewed: `account-meter.store.ts` and two of its spec files, **+462 lines of a
metering and quota store**, after `Verdict: APPROVE` and `Security Review: APPROVE` were both given on
`36c209006` and the head moved on. The spec `PASS` on `d1c2f578a` was stale too, by 184 lines of the
store itself. The PR had a `Security Review: BLOCK` earlier in its history, so this is not a surface
nobody worried about.

**The step this rests on, made explicit because it is the one that could be wrong.** "Merged on stale
verdicts" is only true if no fresh verdict landed between the last one and the merge. The full review
list (`--paginate`, so not a truncated page) ends at `Spec Review: PASS` at **00:52:25Z**; the merge is
at **02:25:44Z**. Nothing was submitted in that hour and a half, and the latest verdict on each axis
sits on a sha that is not the merged head: code and security on `36c209006`, spec on `d1c2f578a`, head
`f8afb7ab7`. Without that check the claim would rest on a snapshot taken earlier, which is a different
and weaker statement.

Reconstruct it with:

```
gh api repos/<owner>/<repo>/pulls/1103/reviews --paginate \
  --jq '.[] | select(.body | test("^(Verdict|Spec Review|Security Review):")) | "\(.commit_id[0:9]) \(.body | split("\n")[0])"'
gh pr view 1103 --json headRefOid,mergedAt
# then intersect: git diff --name-only <base>...<head>  vs  git diff --name-only <verdict sha> <head>
```

**The decisive fact, which is stronger than "the verdicts were stale".** The `Flow Gate` check run on
the merged head concluded **`success` at 02:14:04Z**, eleven minutes before the 02:25:44Z merge:

```
gh api repos/<owner>/<repo>/commits/f8afb7ab7/check-runs --jq '.check_runs[] | select(.name=="Flow Gate") | "\(.conclusion) \(.completed_at)"'
```

So the gate did not merely fail to notice. **It affirmatively certified every step as `done` for a head
whose code and security verdicts had been given three commits earlier.** A gate that stays silent is a
gap; a gate that returns a positive answer about something it did not measure is a false statement,
and it is the shape `verification-integrity.md` is built around — an instrument reporting a result when
it had not looked at the thing it was reporting on.

**Why this belongs in the entry rather than only in #1116's body:** it answers the objection that
head-pinning is ceremony. The gate reported every step `done` for this PR, and every step was `done` —
for code that is not what merged.

**Check on closing:** a PR with a positive review verdict on an older sha does NOT report that step
`done`; the same PR with only a subsequent docs commit still does; and the gate still fails closed on
a truncated or failed API fetch.

## 312. A read-only reviewer can check out a PR inside the orchestrator's own working directory (2026-10-24)

**Closed (2026-12-24).** PR #1660: pre-bash-cross-agent-blast.sh has the SHARED-CWD-CHECKOUT refusal for checkout/switch/reset/restore by an agent aimed at a tree it shares; cross-agent-hooks-smoke.sh has cases labelled 312.

`agent-isolation.md` says a read-only reviewer is deliberately NOT forced a worktree, and the dispatch
gate passes it silently, on the sound grounds that it reads a diff rather than a tree. Rule 4 then
tells it to make its own checkout if it needs to run something, and `pre:bash:cross-agent-blast`
refuses it a _foreign_ tree. **Nothing covers the session's own directory**, which is the one tree it
shares with the orchestrator — so the protection is complete against siblings and absent against the
parent.

**Observed, from the reflog rather than inferred.** A reviewer on PR #1102 made its own checkout as the
rule prescribes, and also ran a checkout in the session working directory:

```
e445077d8 checkout: moving from docs/worktree-leak-rate to refs/pr/1102
```

The orchestrator was left on a detached HEAD at someone else's PR head, with no error and no notice.
It then appended to a long-lived file and committed. Measured consequence:

|                                                  | lines |
| ------------------------------------------------ | ----- |
| the file on the orchestrator's branch            | 4842  |
| the file at the PR head it was silently moved to | 4792  |
| the resulting commit                             | 4829  |

The commit was a clean `+37` on the wrong base. Pushed to the branch, it would have **reverted two
earlier entries** — `grep -c` for each returned 0 in that commit — while reporting "1 file changed, 37
insertions(+)" and nothing else. This is `verification-integrity.md`'s silent-revert hazard reached
without staging anything stale: the base itself moved underfoot.

**Why `git add` by name did not help, and what did.** The staged set was correct and the diffstat was
correct; both describe the change relative to a HEAD that was not the intended one. What caught it was
`git push` failing with "You are not currently on a branch" — luck, in that the detachment happened to
block the one command that would have done damage. Had the reviewer checked out a _branch_ instead of
a ref, the push would have succeeded.

**Candidate answers, in increasing cost:**

1. Extend `pre:bash:cross-agent-blast` to refuse `git checkout` / `switch` / `reset` with a revision
   argument when the agent is non-isolated and the target tree is the session working directory. Cheap
   and precise; it does not restrict an agent's own scratch checkout, which is what the rule wants it
   to use.
2. Have write-capable commands assert the branch first. The orchestrator's own discipline already
   requires `git branch --show-current` before a write operation (`session_ops_lessons_2026_06_15`);
   this incident is what that line is for, and it was not run.
3. Dispatch reviewers with `isolation="worktree"` after all, which the rule rejects on cost grounds —
   and that reasoning still holds, so this is the fallback, not the fix.

**Check on closing:** a non-isolated agent that runs `git checkout <rev>` in the session working
directory is refused, and its own scratch-path checkout still succeeds.

## 313. The mutation gate reads a mutant killed only by rejection tests as surviving (2026-10-24)

**Open** — a tool fact with no mechanism behind it, measured independently twice. 313 was free when
taken and nothing has claimed it since; its sibling entry on the chain-directive quirk had to be
renumbered to 315, so the two no longer sit next to each other in the file.

Stryker's per-test attribution does not select a test whose assertion is on a **rejection** — that
the call under test throws, or that a promise rejects. A mutant whose only killers are such tests is
therefore reported as `Survived` while the suite does kill it: hand-mutate the line and the named
tests fail, every time. Found by the author of an account-meter store and confirmed by a reviewer,
which is the only reason anyone believed it rather than suppressing harder.

Two instances, with their numbers, so a later reader can re-run them rather than trust this entry.
Both are in the store's settlement path, and both were measured by applying the mutation by hand and
running the unit suite:

- the meter-lock `catch` that converts only a not-found error into a foreign-reservation refusal,
  forced always-true: **2 unit tests fail** ("an error that merely LOOKS like METER_NOT_FOUND ..."
  and "a plain failure inside the meter lock ..."), both of which assert on a rejection;
- the no-op arm of the settlement state machine, forced always-true: **2 unit tests fail**, the two
  refused-transition cases, which assert on a rejection for the same reason.

Why it costs more than the chain-directive quirk of entry 315: that one fails toward a red gate and
merely wastes time, while this one invites the wrong repair. The natural response to a survivor you
cannot explain is a suppression, and a suppression here hides a line the tests were already
guarding — so the gate stops watching a line that was never unwatched, and the file now tells the
next reader not to look.

The honest handling is a suppression whose reason carries **the measurement** — which mutation, which
tests fail, how many — so a later reader can re-run it instead of trusting it, and can delete the
directive the day the tool is fixed. Both suppressions in the account-meter store that cite this
quirk are written that way.

**Check on closing:** hand-mutate a line whose only coverage is a rejection assertion and compare the
suite's result with the gate's report. If they agree, the quirk is gone and every suppression citing
it can be deleted.

## 314. Readiness is stated in two places, and nothing reconciles them (2026-10-24)

**Closed (2026-12-24).** PR #1132: reconcileStatus in manifest.ts fails the manifest build when a status constant's permission differs from the provenance; manifest.spec.ts flips it in both directions and manifest.drift.spec.ts requires every exported *_SOURCE_STATUS to be reconciled.

**Open.** Introduced with the first four JSON source adapters, deliberately, as the lesser of two evils.

A source's readiness — whether we are permitted to collect from it — is recorded in its fixture's provenance
file, as the `permission` field with its evidence. One adapter now also carries a readiness constant in its
provider module, because a provider that reads as fully live while a JSON field alone calls it blocked is a
source that goes live by omission.

Two statements of one fact are only safe while something reconciles them. Today one spec asserts that the
constant's permission equals the provenance's, which covers that pair and nothing else: a second adapter
adding its own constant inherits no such check, and the fields the provenance has no counterpart for are
pinned by literals rather than derived. The manifest task is where the reconciliation belongs — it must fail
the manifest build when a constant and its provenance disagree, rather than preferring either — and until
that exists, the enforcement is a spec per adapter that someone has to remember to write.

**Check on closing:** flip a provenance `permission` to UNCLEAR for a source that also has a readiness
constant, and the build fails rather than the entry quietly staying ready. If the only thing that fails is
one hand-written spec, the reconciliation does not exist yet.

## 315. A Stryker directive inside a method chain is silently not honoured (2026-10-24)

**Open** — a tooling fact with no mechanism behind it, so it will be rediscovered unless it is written
down. Renumbered from 312 to 315 before merge: another session's entry 312 reached `main` first, and
by the cross-session protocol the second to merge renumbers. 313 is the entry below, and 314 is
claimed by a branch in flight.

A `// Stryker disable next-line <mutator>` comment suppresses the mutants of the statement below it.
Placed inside a multi-line method chain — above a chained call, or trailing the line before it — it
suppresses nothing: the mutant survives and the gate's `ignored` count does not move. Measured twice
independently on the same day: once by the author of the code, by arithmetic on the gate's own
`ignored` count across two placements, and once by a reviewer in an isolated Stryker sandbox, where
the identical directive above a single-line statement did remove its mutants.

Why it matters more than an ordinary tooling quirk: the failure is **silent in the direction of a
false red**, and the natural response to a survivor you believe you have suppressed is to suppress it
harder, or to excuse it in prose. The honest answers are to assert the line, or to restructure so the
directive sits above a statement rather than inside a chain.

Worth holding beside its opposite. This quirk fails toward a red gate, so it costs time and hides
nothing. A suppression whose stated reason has gone stale — because a test was later added that does
cover the line — fails the other way, toward green, and hides live signal. Both are about
suppressions and they point in opposite directions, so a review of one is not a review of the other.

**Check on closing:** place such a directive inside a chain and confirm the gate's `ignored` count
moves. If the count is unchanged, the directive is decoration and the line is still gated.

## 316. `.mjs` is formatted by nothing: outside lint-staged AND outside the CI formatting gate (2026-10-24)

**Closed (2026-12-24).** PR #1653: The lint-staged glob covers scripts/**/*.{mjs,cjs,js}, and the check-no-skip-hooks.yml filter includes mjs and cjs.

Surfaced by the architect while writing PR #1116, reported as "`lint-staged` globs do not cover
`scripts/**/*.mjs`, so the pre-commit hook never formatted them and the CI prettier gate would have
failed". **The first half is right and the second half is wrong**, and the correction is the finding:
nothing would have failed.

Measured on `origin/main`:

```
# the pre-commit side — no glob matches scripts/architect/flow-gate.mjs
python3 -c "import json,fnmatch;d=json.load(open('package.json'));print([k for k in d['lint-staged'] if fnmatch.fnmatch('scripts/architect/flow-gate.mjs',k)])"

# the CI side — the file-type filter in check-no-skip-hooks.yml
git show origin/main:.github/workflows/check-no-skip-hooks.yml | grep -E "grep -E '\\\\."
```

`lint-staged` declares seven globs, all under `apps/`, `packages/` or the repo root, and **none
matches**. The CI gate collects PR-changed files through
`grep -E '\.(ts|tsx|js|jsx|json|md|yml|yaml)$'` — and `\.js$` does **not** match `.mjs`, because the
dot is followed by `mjs`. So `.mjs` is outside both.

**Why the wrong half matters more than the right half.** "The hook misses it but CI catches it" is a
gap with a loud failure at the end, and it needs no action beyond widening a glob. "Neither checks it"
is silence: the extension the project uses for its own gate scripts — `scripts/architect/flow-gate.mjs`
is 43k and is what decides whether code may enter `main` — is formatted by nobody, and a reader
reviewing a diff in it cannot tell formatting noise from intent. The author reports having run prettier
by hand and the files being clean, which is true and is also the point: it held because someone
remembered.

This is also a second instance of the shape in `verification-integrity.md`: a gate reported as covering
something it does not. The author inferred CI coverage from the existence of a formatting gate rather
than from its file filter.

**Candidate fix, both ends, because fixing one reinstates the asymmetry:** add a `lint-staged` glob for
`scripts/**/*.{mjs,cjs,js}` (and `.claude/**` / `.github/**` scripts if they are formatted at all — not
checked here), and add `mjs|cjs` to the CI filter's alternation. Decide deliberately whether `.claude/`
and `.github/` shell and JS are in scope; this entry measured only `.mjs`.

**Check on closing:** a deliberately mis-formatted `scripts/**/*.mjs` committed with hooks active is
either reformatted by the pre-commit hook or fails the CI formatting gate — today it does neither, and
that is the assertion to re-run.

## 317. The integration-run model is a dichotomy; reality has a third case that reports a confident pass (2026-10-24)

**Closed (2026-12-24).** PR #1704: integrationSpecsDroppedByFilter in apps/api/vitest.config.mts names the integration specs that a path filter matches but the run excludes.

`isIntegrationRun` in `apps/api/vitest.config.mts` is
`process.argv.some((arg) => arg.includes('integration.spec'))`. When it is false,
`INTEGRATION_SPEC_EXCLUDE_GLOB` removes every `*.integration.spec.ts` **from discovery** — the files
are never parsed, so the summary reports no skip count.

**A correction to this entry's own first draft, measured independently by two reviewers.** It said
"nothing is reported as skipped", which overstated it: a generic `console.warn` does fire once at
config load. It fires on **every** unit run, says nothing about the files the user named, and the
run summary still shows no skip count — so the defect stands and the sentence did not. Recorded
because an entry about a misleading instrument should not itself overstate its evidence.

**None of that is new or undocumented.** It is stated in the config, in spec-file headers
(`transactions.drop-self-feeds.spec.ts`, `job-sourcing-budget-race.integration.spec.ts`), in
`.claude/rules/common/mutation-gate-integration-specs.md`, and `task-integration-db-guard-any-run.md`
is a whole task about one of its consequences. **The gap is that every one of those describes a
dichotomy** — an _unfiltered_ run (specs excluded) versus a run _filtered on `integration.spec`_
(specs run, guard attached, `fileParallelism: false`). The task file's own verification list has
exactly those two cases plus a variant of the second.

**The third case is the dangerous one and nothing names it:** a run filtered by a path that does not
contain the substring. You intended an integration run, your filter matches the files you want, and
they are excluded anyway — and the run exits 0 with a count of whatever else matched.

**Measured instance (PR #1102, round 1).** Filter `src/finance/salary-month-gap` matched two files, a
unit spec and an integration spec. The integration spec was dropped from discovery, the run printed
`Test Files 1 passed` where two matched, and the body reported "gap suite 40 passed" — a **true count
of the wrong file**. The two new integration cases had never executed. CI, which runs the filtered
`integration.spec` form, failed them. The body and CI disagreed for a whole review round, and the
author found it by finally reading `Test Files 1 passed` rather than the pass count.

**Why this is worse than an ordinary missing warning.** The other two cases announce themselves: the
unfiltered run visibly skips, the properly filtered run visibly runs. The third produces a green
number with no symptom. "0 passed" and "nothing ran" are distinguishable in this repo's rules;
"40 passed" and "40 passed of the files you did not ask about" are not.

**A second hazard in the same predicate, found by a reviewer hitting it by accident.** Because the
check is `argv.some(...)`, `vitest run integration.spec <other-path>` **ORs** the filters: it runs every
integration spec in the repository rather than the intersection. One reviewer did this unintentionally
and wrote to a scratch database for ~100 s before killing the run by PID. So the predicate has two
failure modes in opposite directions — a filter without the substring runs too few files and says
nothing, and a filter with it runs far too many.

**Candidates, cheapest first:**

1. Make the exclusion loud when a filter was supplied: if `argv` carries a positional filter, no
   element contains `integration.spec`, and the filter would otherwise match an excluded file, print
   one line naming the excluded files. The data is available at config time.
2. Reconcile counts rather than trusting them: teach whoever runs a narrowed suite to compare
   `Test Files N passed` against the number of files the filter matches (`vitest --list` or a glob).
   Procedural, and it is what actually caught this one.
3. Widen the predicate so an explicit path to an `*.integration.spec.ts` file counts as an
   integration run. Attractive and the riskiest of the three: it silently attaches the DB guard and
   `fileParallelism: false` to runs that do not have them today, so it needs the same scrutiny as
   `task-integration-db-guard-any-run` and probably belongs with it.

**Check on closing:** a run filtered by a path that matches an `*.integration.spec.ts` file either
executes it or says in one line that it did not — and in neither case does it exit 0 having silently
counted only the other files the filter matched.

## 318. A hostile JSON body stalls the event loop before the byte cap can refuse it, once a per-source cap is raised (2026-10-24)

**Closed (2026-10-24)** by the pre-parse node bound in the shared bounded-JSON reader; proof is the
`the pre-parse node bound` block of `bounded-json.spec.ts` and the closing note at the end of this entry.
Originally: found by the security review of the ATS A adapters (SR-M-1); the fix belongs to the shared
bounded-JSON reader, not to the adapters, so this entry is the deliverable and the next task to touch
that reader owns the repair. Number chosen by measurement: the highest `## NNN.` heading across all
574 fetched `origin` refs was 317 (a different entry, on `origin/docs/integration-run-third-case`;
this one first took 317 when 316 was the highest and was renumbered), so 318 was the next free one.
If another branch has claimed it since, renumber at merge.

The reader bounds a body in this order: bytes, then nesting depth (a pre-parse scan of the raw text),
then `JSON.parse`, then a node count after parsing. A body inside the byte cap and inside the depth
limit is therefore parsed in full before the node count can refuse it. At the default 2 MiB that is
cheap. The Greenhouse and Ashby adapters declare a **10 MiB** response cap (the plan's ceiling for a
per-source cap, justified by three measured real boards of 2.7, 5.6 and 8.0 MB and an Ashby board of
13.9 MB), and at that size the order matters.

Measured by feeding the reader a hostile 10 MiB body that fits the cap and the depth limit:

- 10 MiB of `[0,0,0,…]` parses in **1.6 s** at about **+310 MB RSS**, synchronously, so nothing else
  on the event loop runs meanwhile; the node-count limit then refuses it, after the cost is paid;
- 10 MiB of `[{},{},{},…]` parses in **2.8 s**;
- for contrast, a deeply nested body and a body one byte over the cap are both refused in about
  **2 ms**, because those two bounds fire before parsing — the bound that is missing is the one
  that matters for a flat body.

Compare the legitimate case: the real 8.0 MB Cloudflare board parses in 51 ms at +26 MB, so the
hostile cost is two orders of magnitude above the honest one, which is the room a pre-parse bound
has to work in.

Suggested cure (the reviewer's): count the commas of the raw text inside the existing depth-scan
pass and refuse a body whose element count already exceeds the node limit, so the flat case is
refused for the price of one scan, like the depth case is. A count of separators over-estimates
nodes slightly (strings with commas), which is the safe direction for a refusal.

Until it is fixed, the exposure is bounded by who can choose the body: the three public ATS
providers, reached only through a manifest the owner enables source by source, and not before the
transport carries a per-source byte cap at all (the entry titled "An adapter's declared byte cap
cannot reach the transport …", number 319) — until then the transport refuses anything over 2 MiB
and the 10 MiB is not reachable.

**Check on closing:** parse a 10 MiB `[0,0,…]` body through the shared bounded-JSON reader under a
10 MiB limit and a 200,000-node limit. Today it takes about 1.6 s and +310 MB before refusing; closed
means it is refused in single-digit milliseconds without allocating the parsed tree.

**Sequencing constraint, added 2026-10-24 — this entry must close before the transport is wired.**
Plan Task 2.5 builds the production `CollectionContext` and must call `transportOptionsFor` for an
adapter's declared cap to reach the transport at all. The moment it does, Greenhouse and Ashby's
declared **10 MiB** becomes live and this entry's window opens for two real sources at five times the
shared default. So: **fix this entry, then wire the transport.** If anyone wires first, that is a
decision to be stated and justified, not a step to be taken quietly.

Measured independently on 2026-10-24 by the security axis of PR #1119, **on Node v20.15.1 rather than
the pinned 22**, so the figures are indicative and not the pin's behaviour: 3.56M `{}` elements in a
10.2 MB body took ~679 ms and ~291 MB, synchronously on the event loop. A `[0,0,…]` body of similar
size took ~66 ms — that run **did not reproduce** the ~1.6 s figure recorded above for the array shape.
Both measurements are kept rather than reconciled, because which one is right is itself unresolved, and
a single averaged number would hide that.

**Closing note (2026-10-24).** The shape scan (`scanShape`) now counts, outside string literals only, structural
commas plus container openings, starting from 1 for the root, in the same pass as the depth bound, and
stops at the first breach. That figure is an upper bound of the post-parse count (it over-counts one per
empty container) and is checked before `JSON.parse`. The cure as first suggested, a raw comma count, was
rejected: prose inside strings is comma-heavy and a string-blind count refuses an honest ~4 MiB page.
Measured on the pinned **Node v22.23.1**, 10 MiB `[0,0,...]` and `[{},{},...]` under a 10 MiB / 200,000-node
limit: before the fix 286 ms / +404 MiB RSS and 496 ms / +303 MiB RSS (refused only after parsing); after,
4.8 ms and 4.6 ms with RSS +15 and +10 MiB, which is the body string itself, not a parsed tree. Proof:
`bounded-json.spec.ts`, describe `the pre-parse node bound` (spy shows `JSON.parse` is never called; array and
object boundaries; escaped quote and escaped backslash; ~4 MiB comma-heavy prose that must pass). When a body
breaks both depth and nodes, the reason now names whichever comes first in the text. Behaviour changes
beyond that, stated honestly: the scan runs before `JSON.parse`, so a MALFORMED body with more than
`maxNodes` structural commas used to be `NOT_JSON` and is now `TOO_MANY_NODES`, which `api-json.provider.ts`
and `smartrecruiters.provider.ts` map to `PAYLOAD_TOO_LARGE` instead of `PARSE_DRIFT` (acceptable: such a
body is hostile either way; spec: `reports TOO_MANY_NODES, not NOT_JSON, for a malformed body with too many separators` in `bounded-json.spec.ts`). The estimate also over-counts empty
containers: `[{},{},...]` is refused at about half the node limit (ratio 1.999; `{"tags":[],"x":1}` 1.333;
a 30-field record with three empty containers 1.097), a known conservative margin pinned by spec. The Node 20
figures recorded above were not re-run.

## 319. An adapter's declared byte cap cannot reach the transport, so a source whose pages exceed the transport's default is refused before its own cap is consulted (2026-10-24)

**Closed (2026-12-24).** FetchRequest.maxBytes exists, withByteCap copies the adapter's declared cap into the request, and bounded-fetch honours it; bounded-fetch.spec.ts covers a raised cap, the 2 MiB default and a refused cap above the ceiling.

**Open** — found while measuring the ATS A adapters; the work belongs to the task that owns the quota
adapters (Task 3.5b), whose adapters are the next to need a cap above the default. Distinct from entry
318: that one is the event-loop cost of parsing a large body and only exists once this one is fixed;
this one is why a large body never arrives at all today.

An adapter can declare its own response cap (`limits.maxBytes` on the JSON spec, up to the plan's
10 MiB ceiling), and the body decoder honours it. But the request an adapter hands to the loop,
`FetchRequest`, carries no per-request cap, and the transport (`http/bounded-fetch.ts`) applies its
own default of 2 MiB per response (ceiling 10 MiB, reachable only through its `maxBytes` option,
which nothing can set per request). So a source whose single response is larger than 2 MiB is refused
by the transport before the adapter's own cap is ever consulted, and the adapter's declaration is
inert. The plan already asks for the missing mechanism: Task 2.2's text says "per-source byte caps
from MP-02 within the 10 MiB ceiling or list-plus-detail mode", and that task is marked landed
without it.

Four measured cases, so this is not hypothetical (all 2026-10-24, single GET each):

- Greenhouse `content=true` list: airbnb **2.7 MB**, stripe **5.6 MB**, cloudflare **8.0 MB**: every
  board measured is over the default;
- Ashby job board: one board at **13.9 MB** (past even the 10 MiB ceiling, which is the honest
  `PAYLOAD_TOO_LARGE` for that board), three others at 2.6-3.0 MB;
- Arbeitnow page 1: **4,209,793 bytes**, with `per_page`, `limit`, `page_size`, `size` and `perPage`
  all ignored by the provider, so the page size cannot be lowered to fit.

The shape of the fix (not a decision): an additive optional `maxBytes?` on `FetchRequest`, honoured by
`bounded-fetch` when present, still bounded at the default when absent and refused when above the
hard ceiling; each adapter then passes its own declared cap into the request it builds, instead of
repeating a literal.

**Check on closing:** fetch a response of 3 MiB through the transport with the adapter's declared cap
at 10 MiB and see it delivered; fetch the same with no declared cap and see it refused at 2 MiB;
declare 11 MiB and see the declaration refused. Today the first is refused.

## 320. A board carrying a permanent unlisted posting never reaches the full-inventory claim, so absence-based closure never fires for it (2026-10-24)

**Closed (2026-12-24).** PR #1509: An unlisted Ashby posting is quarantined as NOT_AN_OPEN_VACANCY without weakening the claim; ashby.provider.spec.ts asserts coverage FULL_INVENTORY and that the posting is not marked present.

**Open** — a consequence of quarantining Ashby `isListed: false` postings, which is the right
treatment and the plan's; it currently belongs to nobody. Owner to be named by whoever owns the
disappeared-postings sweep (the consumer of the coverage claim).

**Fix in review (branch `feature/vacancy-closure-coverage`, backlog 470).** The first option was taken:
an unlisted posting is quarantined as `NOT_AN_OPEN_VACANCY`, which is now accounted for and does not
weaken the claim. The Ashby spec pins it: a board plus one unlisted posting is `SUCCEEDED` with coverage
`FULL_INVENTORY`, and the unlisted posting is not marked present, so a record of it closes by absence.

The base derives a batch's coverage from its counts, and any quarantined item makes the coverage
`PARTIAL` instead of `FULL_INVENTORY`. In the code comments of the lifecycle work `FULL_INVENTORY` is
the closure signal: only a complete inventory entitles the collector to treat a posting that is no
longer listed as gone. An Ashby board that permanently carries one unlisted posting (documented as
reachable by direct link only) will therefore be `PARTIAL` on every run, and none of its vacancies
will ever be closed by absence. Measured behaviour, pinned by a test in the Ashby spec: a board of one
listed posting is `SUCCEEDED` with coverage `FULL_INVENTORY`; the same board plus one unlisted posting
is `SUCCEEDED` with coverage `PARTIAL`.

Not observed in practice yet: none of 10 non-empty Ashby boards (1,612 postings) held an unlisted
posting, so the public listing appears to omit them and the case may never occur. If it does, the
options are a base-level adapter exclusion that is counted but does not weaken the claim, or accepting
`PARTIAL` for such a board. That choice belongs to the owner of the sweep.

**Check on closing:** a board with one deliberately unlisted posting is collected twice, and the
postings that disappeared between the runs are either closed (exclusion kept out of the coverage
claim) or the loss of closure is documented as accepted.

## 321. The Task 3.1 provenance specs list four providers by name and keep their own copy of the schema; consolidate onto the shared helper (2026-10-24)

**Closed (2026-12-24).** PR #1680: provenanceSchema has exactly one definition, in src/test/fixture-provenance.ts; fixture-provenance.spec.ts reads through it, the separate native-id.spec.ts is gone, and fixture-provenance.all.spec.ts walks every fixture directory.

**Open** — raised by the spec review of the ATS A adapters. The ATS A change added one shared
provenance schema and reader (`src/test/fixture-provenance.ts`) and a spec that walks every directory
under `__fixtures__` (`fixture-provenance.all.spec.ts`), which already covers the RSS captures that
had no hash check. It left Task 3.1's two older specs alone, to avoid conflicting with work in flight:
`fixture-provenance.spec.ts` still enumerates four providers by name and carries its own copy of the
schema with slightly different rules (status 200 required, raw and file hashes required to differ),
and `native-id.spec.ts` keeps its own table next to the new `ats-native-id.spec.ts`.

Two schemas and two provider lists describing one contract is a seam that will rot: a field added to
one is silently absent from the other, and a new provider is protected only if somebody remembers to
add it to the right list. Owner: the next task that touches either spec (Task 3.7 reads every
`*.provenance.json`, so it is the natural one).

**Check on closing:** `grep -rn "provenanceSchema" apps/api/src` finds exactly one definition, and
adding a provider directory with a fixture and no provenance file fails a spec without anyone editing
a list.

## 322. A stranded worktree's documented destination is an agent who is refused the same command (2026-10-24)

**Closed (2026-12-24).** PR #1658: The session's main thread may remove a tree recorded for its own subagent, while other sessions stay refused (worktree_ledger.py, agent-isolation.md rule 6); test-post-bash-worktree-ledger.sh covers it.

`agent-isolation.md` rule 6 says: "Your own — remove it, a foreign one — report to the orchestrator."
`pre:bash:cross-agent-blast` says the same thing in its own refusal text: "Чужой стух? Не трогай: сообщи
оркестратору, он видит всех агентов, а ты — нет." Both name the orchestrator as the party who resolves it.

**Measured: the orchestrator is refused that command too.** On PR #1120 the code reviewer finished, reported
its checkout clean, and said plainly that `git worktree remove` had been refused as `WORKTREE-UNRECORDED` and
that it had not bypassed the hook — exactly the behaviour the rule asks for. The orchestrator then ran the
removal itself, from its own worktree, with a fully expanded literal path and no variable anywhere in the
command, and was refused `WORKTREE-REMOVE`: the path is not recorded against the orchestrator either, because
the hook's record is written only to the agent that created the worktree.

So the escalation path terminates nowhere. The reviewer is right not to remove it, the orchestrator cannot, and
the rule's sentence describes a handoff that no code permits. **This is a rule naming a destination that cannot
act** — the same defect class as a deferral pointing at a file nobody tracks, one level up: the destination
exists as a role rather than as a file, and is equally unable to receive the item.

**What the orchestrator genuinely does and does not know.** It knows the agent is finished (its task notified
completion) and that the tree is clean (checked by `--git-dir`/`--work-tree`, which the hook does not intercept).
It does not know this from seeing the agent, which the hook correctly assumes; it knows it because the agent
reported and then stopped. That distinction is why extending the hook's trust to "any orchestrator" would be
wrong, and why the fix belongs in the record rather than in the predicate.

**Candidate answers, in increasing cost:**

1. **Record the dispatching session alongside the creating agent.** `git worktree add` under a session's
   scratchpad already identifies the session in the path; writing `<session_id> <path>` next to
   `<agent_id> <path>` would let the orchestrator of that session remove what its own children stranded,
   while a sibling agent stays refused. This keeps the predicate's shape and only widens the ledger.
2. **A `--released` handshake.** An agent that finishes with a checkout it cannot remove writes one line
   releasing it; the hook then permits removal by anyone in that session. More faithful (the agent asserts it is
   done rather than the orchestrator inferring it) and more machinery.
3. **Let the harness remove the scratchpad.** The session scratchpad is the harness's to clean, and a worktree
   inside it is only awkward because the main checkout holds a `.git/worktrees/<name>` administrative entry
   pointing into it. A `git worktree prune` on the main checkout after the session ends would collect them,
   and nothing in the rules says who runs it.

Until one of them lands, the correct behaviour for both agent and orchestrator is what happened here: leave it,
record it, and let the owner sweep — which is a running cost of roughly one stranded checkout per review round,
tracked in `.claude/tasks/SWEEP-stranded-checkouts-2026-10-24.md` (untracked file; its count was 15 before this
one).

**Check on closing:** an agent that creates a worktree in its session scratchpad and exits without removing it
leaves a tree that the dispatching orchestrator can remove in one command, while an agent of a different session
is still refused the same path.

## 323. Four small findings from the PR #1119 review rounds, each too small for its own entry (2026-10-24)

**Closed (2026-12-24).** PR #1679: billingObservationSchema validates observedAt with z.iso.datetime, accept-language is off the JSON header allowlist with a test, toolFailureAnnotation in mutation-gate.mjs names file, line and mutator, and env.ts refuses a short key through a named schema field with MIN_API_CREDENTIAL_CHARS.

Three review axes passed PR #1119 (Task 3.5b, quota-metered adapters) and raised sixteen identifiers. The
MED ones were fixed in the PR. These four are what is left: none blocks, each is checkable, and each would
otherwise live only in a review thread that nobody re-reads.

**`observedAt` is validated by shape and never read.** The TheirStack billing observation carries an
`observedAt` instant checked only against a format regex, so `2026-13-45T99:99:99.000Z` is accepted. The
field is recorded and no code consumes it. Two honest answers: validate it as a date, or drop it and let
the record say when the smoke happened in prose. **Check on closing:** an impossible calendar date is
refused, or the field no longer exists.

**`accept-language` is on the JSON header allowlist with no caller.** Measured at the time: every `headers`
literal across the five quota adapters and the five JSON providers on main sends only `accept` —
plus `content-type`, `authorization` and the RapidAPI pair where a scheme needs them. The allowlist's own
comment justifies itself as "what the adapters were MEASURED to send", and this member was not. It is the
same no-user problem that removed `from`, and the exact-set test pins it either way, so the test passing is
not evidence that it is used. **Check on closing:** the allowlist contains no member that no caller sends,
asserted by a search over the callers rather than by the allowlist's own test.

**A mutation-gate tool failure is reported without naming the mutant.** Runs on this branch report 712
mutants, 711 killed, 0 survived and **1 tool failure**, and the tool failure is attributed to a module-load
quirk in `muse.provider.ts`. A tool failure is neither a pass nor a survivor — a distinction this project
has already paid for once, by counting `[Survived]` mentions in a log instead of reading the gate's own
classification. The figure is only trustworthy if the one failure is named and shown to sit outside the
code whose mutants matter, in this case the secret-redaction floor and the billing derivation. **Check on
closing:** the gate's own output names the failing mutant, or the count is reported as 711 of 711 with the
twelfth excluded for a stated reason.

**The 8-character secret floor in `env.ts` is a boot-time refusal.** A key shorter than eight characters
stops the process rather than being rejected at use. That is the right direction and it is currently
unreachable, because no provider key is provisioned and none may be — so there is no deployed short key to
break. It becomes real the day the owner provisions one, and a provider that issues a short key would
present as a boot failure rather than as a configuration error. **Check on closing:** a short key produces
a message naming the variable and the floor, at whatever point it is rejected.

## 324. Flow Gate's MISSING bucket means two different things, and its legend asserts the wrong one (2026-10-24)

**Closed (2026-12-24).** PR #1661: flow-gate.mjs has the separate status REJECTED, and its legend says MISSING means no verdict of its kind exists.

A step's status can be `done`, `STALE`, `MISSING` or `n/a`. Measured on PR #1119 within one hour, the same
`MISSING` was printed for two unrelated situations:

| What was true                                   | What the gate printed |
| ----------------------------------------------- | --------------------- |
| no spec review existed at all (verdict count 0) | `Spec-Review          | MISSING | no "Spec Review: PASS" review`    |
| a spec review existed and said `ISSUES`         | `Spec-Review          | MISSING | the latest verdict … is negative` |

The detail text does distinguish them. The **status does not**, and the gate's own explanatory section in
the same output says: "unlike **MISSING**, which is a step nobody has looked at yet." That sentence is false
in the second case — someone looked and rejected it.

**Why it matters rather than being cosmetic.** The two call for opposite actions. "Nobody looked" means
dispatch the axis. "Reviewed and rejected" means address the findings, and dispatching a fresh reviewer
instead invites it to re-derive what the first one already said. The orchestrator read this exact line on
#1119, concluded no spec review had ever run, and was right — but only because it separately counted the
verdicts and got zero. The status alone did not support the conclusion it appeared to support.

**Candidate answers:** a distinct status for a negative standing verdict (`REJECTED` reads naturally beside
`STALE`), or, at minimum, correcting the legend so it stops claiming something the classifier does not
guarantee. The first is better; the second is nearly free and removes the false sentence.

**Check on closing:** a PR whose only spec review is negative prints a status distinguishable from a PR with
no spec review at all, and no explanatory text claims MISSING implies nobody looked.

Related: entry 311 (three other matcher and classifier gaps found by using the gate).

## 325. The critical-path zone list omits secret handling and committed personal data, so Security-Review reads n/a where the axis finds real defects (2026-10-24)

**Closed (2026-12-24).** PR #1643: contracts.md section 2.1 lists secrets, redaction and captured third-party content; flow-gate.mjs implements them (addsCredentialToRequest and the fixture and raw-capture globs) with tests labelled 325.

`contracts.md` §2.1 is the canonical list that makes `security-reviewer` mandatory, and Flow Gate implements
it faithfully. Verbatim, the five zones are auth/sessions/JWT/OAuth; finance/calculation logic/split
math/rates; RBAC/role visibility/data masking; wallets/transactions/company-account (USDT); Drizzle
migrations/new tables.

**Two PRs on 2026-10-24 printed `Security-Review | n/a` while carrying a real security surface:**

- **PR #1119** handles five providers' **API keys** and the redactor that keeps them out of logs, traces and
  errors. The axis was dispatched on the orchestrator's judgment, not by rule, and returned two MED
  findings — including the one that mattered most, verified by running it: that the exception `withSecrets`
  raises _about_ a too-short secret does not itself leak the secret, checked through `.message`, `.stack`,
  `JSON.stringify` and `util.inspect` with `showHidden`.
- **PR #1120** commits captured third-party pages as fixtures. An earlier head of it had to have 462
  e-mail addresses removed. A later change moved the capture directory, which would silently have dropped
  those files out of a personal-data scan had the executor not noticed unasked.

Neither surface is named by the list. "Data masking" is the nearest member and is about role visibility,
not about what lands in the repository or what leaves it in a request header.

**So the gate is correct and the list is incomplete** — which is the worse failure of the two, because a
faithful implementation of an incomplete rule reads as an authoritative `n/a`. Both dispatches happened
because someone remembered, which is the mechanism this project replaces with gates everywhere else.

**Candidate members, phrased as behaviour rather than as file paths:** code that places a credential in an
outbound request or formats one for a log; code that commits or relocates captured third-party content; and
code that defines or relaxes a redaction boundary.

**Check on closing:** a diff that adds a credential to an outbound request header, and a diff that commits a
captured third-party page, each make Security-Review required rather than `n/a`.

## 326. In zsh a variable named `path` is tied to `$PATH`, and clobbering it destroys the shell's commands (2026-10-24)

**Closed (2026-12-24).** PR #1642: verification-integrity.md forbids shell variables named path, cdpath, fpath, manpath, PATH or PROMPT; the remaining path= assignments are in bash scripts, not in a zsh context.

`verification-integrity.md` already records that this environment's Bash tool runs **zsh**, and names the
`${VAR}:path` modifier trap. This is a second, independent zsh trap in the same family, measured on
2026-10-24 while verifying PR #1120.

`path` is one of zsh's special parameters: it is an array **tied to `PATH`**. So an ordinary-looking
assignment inside a loop —

```sh
for f in a b; do path="some/relative/dir/$f"; ...; done
```

— replaces the command search path with one relative directory, and every subsequent command in that shell
fails with `command not found`, including `git`, `grep` and `wc`.

**Why it belongs with the swallowed-failure family rather than being a curiosity.** The failure arrives in a
shape that reads as a clean negative. In the measured case the loop printed field labels with empty values
and the commands' `command not found` lines appeared **before** the loop's own `echo` header, because the
command substitutions ran first in the environment that had just been destroyed. A field reading
`email-shaped strings: ` next to a label is one glance away from being read as zero. "Nothing matched" and
"nothing could run" were again indistinguishable at the consumer.

**The cure is a naming rule, not vigilance:** never name a shell variable `path`, `cdpath`, `fpath`,
`manpath`, `PATH` or `PROMPT`. For a file being examined in a loop, `blob`, `file` or `target` all work.

**Check on closing:** `grep -nE '(^|[^A-Za-z_])path=' ` over `scripts/`, `.claude/hooks/` and
`.github/workflows/` finds no assignment to a bare `path` in a zsh-executed context.

## 327. An unboarded JUNIOR crashes the production build on `/` (React #185) — and the two tests for it are `fixme` (2026-10-24)

**Closed (2026-12-24).** PR #1730, #1724: The onboarding gate now decides before a page mounts, no test.fixme is left in the two onboarding specs, and onboarding-regression-pr110.spec.ts checks an unboarded JUNIOR on both / and /project.

Found while gating the 54 previously ungated E2E specs (PR #1121). **A product defect, deliberately
not edited around:** the author left two tests as `test.fixme` rather than making them pass, which is
the right call and the reason this entry exists.

**Symptoms as reported.** An unboarded JUNIOR landing on `/` crashes the **production build** with
React error #185, "Maximum update depth exceeded" — a render loop, not a blank screen. It reproduces
on the real stack, not only under mocks: seed user `ivan.petrenko` gets an empty `<main>` on
`/project` and never reaches `/onboarding`. Under mocks, 13 of 15 cases in the affected spec fail.

**Suspected cause, and it is a hypothesis rather than a diagnosis:** the JUNIOR redirect in
`index.tsx` racing the onboarding gate in `route.tsx`. React #185 is minified, so reproduce in a
production build and get the real component stack before changing anything — `diagnosing-bugs`
applies and its gate is "no red command, no hypotheses".

**The part that makes this urgent rather than merely open: the defect is invisible in CI.** Both
tests are `test.fixme`, so they report as skipped on every run. Un-skipping them is part of the fix,
not a follow-up — without that there is nothing to confirm a fix against.

- `onboarding-flow.spec.ts` › "JUNIOR: unboarded user …"
- `onboarding-regression-pr110.spec.ts` › "Unboarded JUNIOR: …"

**Why this is in the backlog and not only in a task file — a lesson worth more than the bug.** The
reporter wrote its notes to `.claude/tasks/<task>.blocked.md`, and the spec reviewer filed it as a
finding because that path is **gitignored**: the notes live in one worktree and die with it. I then
wrote a task file for the fix and it had the identical defect, for the identical reason. **A follow-up
recorded in a gitignored path is not recorded.** `BACKLOG-followups.md` is committed and is the only
durable home in this repository; every `.blocked.md` any agent writes has this property, and the rule
that tells agents to write one does not say so.

**Also worth checking when this is fixed:** seed senior B (`dmytro.marchenko`) is deliberately not
onboarded, so the unboarded path is reachable for more than one role and may have more than one entry
point. State whether any other role is affected rather than fixing only the JUNIOR route.

**Check on closing:** an unboarded JUNIOR reaches `/onboarding` from `/` and from `/project` without
a render loop in a production build; both `fixme` markers are gone and both tests are green twice; and
a test fails if the race returns, since a redirect race fixed by reordering two effects is the kind of
fix that comes back silently.

## 328. ~20 trivially-passing "absent" assertions in an already-gated spec (`team.spec.ts`) (2026-10-24)

**Closed (2026-12-24).** PR #1724: team.spec.ts no longer has absence assertions on the removed Russian strings; it uses test ids, assertInCatalog(uk, ...) and a check for leftover Russian letters.

Found while gating the 54 previously ungated E2E specs (PR #1121). The gating PR fixed this class of
assertion in the specs it newly gated, and correctly left `team.spec.ts` alone because that spec was
already gated and rewriting ~20 assertions in it would have ballooned an unrelated diff. So it is a
real gap with a deliberate reason for not being closed here, which is exactly what belongs in the
backlog rather than in the PR.

**The defect.** `team.spec.ts` asserts the **absence** of Russian strings that the i18n migration
removed from the product — among them `Переименовать` (three sites), `Все роли`, `Статистика` /
`Активность`, `Участники команди` [sic], `Создана`, `Активные проекты`, `Добавить` / `Редактировать`,
the form placeholders, and `Отмена` / `Сохранить` — roughly 20 in all. An "is absent" assertion for a
string the product can no longer render **passes without testing anything**: it would pass even if the
feature it guards were deleted. This is the same class the gating PR fixed elsewhere by asserting
against the uk catalog or a role-neutral locator instead of a removed Russian literal.

**Why it is worth fixing rather than deleting.** Each assertion was written to check that some control
is reachable or some text shows for a role; the intent is real, only the anchor is dead. Rewrite each
to the uk catalog string (or a `data-testid` / role locator), so it fails when the control it names
disappears. Deleting them would remove the intent with the dead anchor.

**Scope note.** `polish-regressions` deliberately asserts the absence of an _old_ Russian spelling, and
that one is meaningful — do not sweep it with the rest. Distinguish "absence of a string the product
replaced with a localised one" (dead) from "absence of a spelling we deliberately removed" (a real
regression guard).

**Check on closing:** no "is absent" assertion in `team.spec.ts` keys on a Russian product string that
the uk/en catalog has replaced; each former such assertion now keys on the catalog string or a
testid, and fails when its control is removed.

## 329. The transaction-date policy is wired into 9 of 13 writers; the remainder needs a committed address (2026-10-24)

**Partly done (2026-12-25).** PR #1603 and PR #1606: `createExpense`, `createSalary`, `createAdminTransfer`,
`createManagerPayout` and `paySalary` resolve the date with `resolveCashWriteTxDate`, which sets bounds for every role
except ADMIN. **Left:** an ADMIN date has no bounds on these paths, the on-chain flows store the date the client sent,
and CR-809-M-5 is still a product decision.

PR #1113 ships the server-side transaction-date policy (retro of #809) wired into **9 of 13** writers,
by a deliberate owner-ratified scope decision: ship what can take the policy now, document the rest as
not done, split the remainder rather than hold a finance fix for a spec-harness rewrite. This is that
remainder's durable home — the PR body names it, but a PR body is not where the next person looks, and
the task files that described it (`task-retro-txdate-policy.md`, `task-retro-business-day-clock.md`)
are under `.claude/tasks/`, which is **gitignored** and dies with the worktree. (Same lesson as entry
327: a follow-up recorded only in a gitignored path is not recorded.)

**What remains, by behaviour, not coordinates:**

1. **Four writers do not call the policy** and so accept any client-supplied date:
   `createExpense`, `createSalary`, `createAdminTransfer` (in `transaction-entry.service.ts`) and
   `paySalary` (in `salary-payment.service.ts`). They are unwired because their specs mock the
   `transaction-date.util` **module** seam, so moving the seam means rewriting those specs — a design
   decision about the seam, which is why it was split out rather than rushed. `createSalary` is also
   the one `PLANNED` flow and needs its own future-date case, not the same bound as the executed ones.
2. **AC 2 of the #809 retro is not met:** on-chain-verified flows (`payPayoutRequest`, `submitDeposit`)
   are **bounded** but still persist the **client-supplied** date rather than the block timestamp,
   because `DepositVerification` exposes no timestamp and the adapter makes no `eth_getBlockByNumber`
   call. Taking the date from the verified block is the unfinished half. Until then an invoice for an
   on-chain-verified transfer can still carry an operator-chosen date within the bound, which is better
   than unbounded and is not the verified truth.
3. **CR-809-M-5 is untouched:** whether the NBU rate day should follow the picked settle date or stay
   on the booking day is a product decision never taken; the rate day currently follows the picker.

**Scoped by the security review of #1113 (2026-10-24), which changes what the remainder must do.**
Two facts, and the first is reassurance rather than work:

- **The four unwired writers are not a hole today.** All four are privilege-gated — `createExpense`,
  `createSalary` and `createAdminTransfer` require ADMIN or ACCOUNTANT, `paySalary` requires ADMIN —
  the year/calendar schema floor still applies. No unprivileged role can inject a date through them.
  That bounds the gap by the role gate, but it is **not** "none of them is invoice-facing" (an earlier
  edition of this entry said so; the security review of #1113, SR-M-1, found that false):
  `createSalary` and `paySalary` ARE invoice-facing. A SALARY row's `txDate` is stamped onto a salary
  invoice, a legal document, by `invoice-creation.service.ts` Trigger 2 on the transition to PAID. So
  an ADMIN/ACCOUNTANT can today put an unbounded, future or far-past date, with no audit reason, onto a
  legal invoice through those two writers.
- **But wiring the policy is not sufficient.** The residual at those four is that ADMIN/ACCOUNTANT can
  still **future-date EXECUTED rows** and **backdate out of window without an audit reason**. So the
  remainder must do three things, not one: route the four through the shared policy, _block future
  dates on EXECUTED rows there_, and _capture the audit reason_ on an out-of-window backdate. For
  `createSalary`/`paySalary` this is required, not optional hardening, because of the invoice path above.
- **AC 2 likewise needs more than the bound.** A bounded-but-client-chosen date on a verified transfer
  **can misstate the on-chain settlement date on an invoice**, which is a legal document. Closing it
  means adding the `eth_getBlockByNumber` lookup so the date comes from the verified block, not
  tightening the bound further.

Two residuals from the #1113 review round (CR-M-2 and a LOW):

- **CR-M-2:** the `PLANNED` transaction-date flow has no wired caller until `createSalary` lands, so
  the follow-up must exercise a future-date case for `PLANNED` (a future date is legitimate there,
  unlike on EXECUTED rows), or that branch of the policy ships untested by any real caller.
- **LOW:** `backdateReason` is accepted but inert on the DTOs of the four unwired writers: the schema
  takes it and nothing reads it. Clean it up (or make it live) when they are wired.

A fourth, cosmetic: `createSeniorIncome` and `createDropIncome` plumb a `backdateReason` the policy can
never consume for SENIOR/DROP — dead transport for something nothing reads. (#1113 removes it; noted
here in case it reappears when the four writers are wired.)

**Check on closing:** all 13 writers resolve their date through the one shared policy (grep the call
sites); the on-chain flows take their date from the block timestamp, not the client; and the
`⚠ NOT YET UNIVERSAL` block in `transaction-date-policy.ts` is gone because it has become universal.

## 330. Pushing with `DATABASE_URL=` empty means your integration specs did not run, and nothing says so (2026-10-24)

**Closed (2026-12-24).** vitest.config.mts prints one explicit warning on every non-integration run, including the pre-push run, that all *.integration.spec.ts files are skipped and how to run them.

`git-policy.md` requires feature branches to be pushed as `DATABASE_URL= git push` (the variable
empty). That rule is right and should stay: without it the pre-push integration specs connect to the
libpq default — the live `crm_db` — which is how a database once got wiped. The rule's stated purpose
is data safety and it achieves it.

**The unstated cost: with `DATABASE_URL=` empty the integration specs graceful-skip, so no integration
spec is ever exercised before a push.** The author gets a green pre-push gate and reads it as "my
changes pass", when the gate did not run the class of test most likely to catch a cross-service
regression. Nothing in the rule, the hook output or the gate summary says which tests were skipped or
why.

**Measured instance (PR #1113, 2026-10-24).** A new server-side upper bound on the transaction date
was added. The author's pre-push gate was 6/6 green. CI then failed "Integration Tests (Postgres)" at
**1 failed / 162 passed**: `drop-topup.integration.spec.ts` settles on a next-day fixture and the new
bound correctly refused it with `FINANCE_TX_DATE_IN_FUTURE`. The merge base was green, so the PR caused
it, and **the author could not have seen it** — the only place those specs execute is CI.

**Why this is the same family as entry 317 and worse than it looks.** 317 is a filtered run that drops
integration specs from discovery and still exits 0. This is the same shape reached by a different
route, and it is _mandated_ rather than accidental: every agent and every contributor follows it on
every push. So the pre-push gate systematically reports a pass for a test class it never ran, and the
first signal is a red CI job after the push.

**Candidates, and the first is cheap:**

1. **Make the skip loud.** When the integration specs graceful-skip, print one line naming the count
   skipped and the reason ("DATABASE_URL empty — integration specs not run"). The information exists
   at skip time; the author just never sees it. This alone converts a silent pass into an informed one.
2. **Give the pre-push gate a scratch database** rather than no database: point `DATABASE_URL` at a
   disposable DB (the `crm_scratch_*` convention already exists and the seed/integration guards
   already refuse anything that does not look disposable) so the specs actually run and the live DB
   stays protected. This is the real fix; it costs provisioning in the hook.
3. **State the cost in `git-policy.md` beside the rule** — one sentence: pushing with `DATABASE_URL=`
   empty means your integration specs did not run, so CI is the only place they execute. Cheapest of
   all and stops the misreading even if 1 and 2 are never done.

**Check on closing:** a developer or agent pushing a change that breaks an integration spec either
sees it fail pre-push, or sees an explicit line saying integration specs were not run — and in neither
case reads an unqualified green.

## 331. A stale service worker in a reused browser profile silently serves the OLD build to a QA pass (2026-10-24)

**Closed (2026-12-24).** PR #1644: manual-qa.md has a service-worker precondition before the first visual assertion and a mandatory report line with the registration count.

Found by the manual-QA re-check on PR #1102. Its first attempts at 320px tested **code that was not in
the branch** — no date column, and the `salary-parts` query never fired — and the render looked
plausible rather than broken, so nothing announced the problem.

**The cause.** The Playwright profile held a service worker registered by an **earlier production
build** on `localhost:3010`. A service worker is scoped to an origin, not to a build, so it survives
swapping the dev server behind that port and keeps serving its cached app shell. The agent was driving
a fresh Vite dev server and reading the previous build's UI.

**Why this is the dangerous shape rather than a nuisance.** The failure is a **false negative with a
plausible surface**: the page renders, the flows click through, and the only symptom is that new UI is
absent and new network calls do not happen — which reads exactly like "the feature is not working" or,
worse, like "the feature works and looks like this". A QA pass is the one gate whose whole value is
seeing the real thing, so an instrument that quietly shows the wrong build defeats it completely. It is
the same family as a filtered test run reporting green for tests it never executed (entry 317) and a
figure measured on the wrong Node version: the instrument answered about something other than the
subject.

**The cheap check, which costs one line before trusting any render:**

```
navigator.serviceWorker.getRegistrations().then(r => r.length)   // expect 0
```

Non-zero on a reused profile means unregister and clear caches before believing anything on screen.
The agent did exactly that, and all of its reported results come from the clean run — which is the only
reason the verdict is worth anything.

**Why it will recur.** The repository deliberately ships a service worker (there is a `cache` E2E
project testing it, with `sw-smoke` and `anti-stale` specs), agents reuse ports 3010/3011 constantly,
and the browser profile is shared across runs. So any agent that previews a production build on a port
another agent later uses for dev has armed this trap for them.

**Candidates:** have manual-qa assert zero registrations as a precondition of any visual pass and say
so in its report (cheapest, and it is a precondition like `node -v`); or have the dev-server start
script unregister service workers for its own origin; or give production previews a different port
range from dev servers so the origins never collide.

**Check on closing:** a QA pass on a reused profile either reports zero service-worker registrations
before its first assertion, or states that it unregistered them — and never reports a render without
one of those two.

## 332. Deferred non-blocking items from the PR #1119 / #1120 / #1122 review rounds (2026-10-24)

**Partly done (2026-12-24).** PR #1646, #1679: The BillingObservation example names B and L, the source-fetch ADR excludes ai-train=no text from training, the redactor catches the separator shapes with its over-matching recorded as deliberate, Recruitee joins with a blank line, Workable compares with a fixed locale, and the scan header lists its limits. **Left:** No Legal disposition on committing captured vacancy text as fixtures was found in docs/legal or docs/architecture.

These are LOW items the review axes raised on the three Task-3.x adapter PRs and that I (Master) chose not to
hold a merge for. Each is a sentence or a bounded, non-urgent fix; each has a verification condition so a
reader can tell whether it is still live. Grouped because none is worth its own heading and the shared
context is that all three adapter PRs are blocked, unkeyed, and inert in production.

**From #1119 (TheirStack quota adapter):**

- **The `BillingObservation` docblock's worked example writes "limit 100, reserve 25"**, where `limit`
  elsewhere in that block means the configured `L` (25 there). A reader can take `L` as 100 and compute
  `N = 1` instead of 38. The next sentence defines `B` and `L`, so it is ambiguous rather than wrong.
  **Check:** the example names `B` (account budget) and `L` (reservation) by the same symbols the formula
  uses.
- **A stale round-labelled line** ("Item 10") in the PR body carried the pre-correction 304-hazard wording;
  it is superseded by the round-7 entry and round-labelled, so it was left. **Check:** if that body is ever
  consolidated, the superseded line is removed rather than read as current.

**From #1122 (ATS-B adapters):**

- **Workable's `robots.txt` carries `Content-Signal: ai-train=no`.** The vacancy text this adapter collects
  must never be used to train or fine-tune a model in the inference layer. This binds `@crm/inference`, not
  the adapter, and there is nothing to enforce in #1122. **Check:** the inference layer's data-source policy
  names Workable-sourced text as train-excluded before any such text reaches a training or fine-tuning path.
- **The report redactor over-matches on English words**, rewriting prose like "token from" or a company
  name containing "Token" to `[REDACTED]`. It touches only reports, errors and invalid-sample messages,
  never stored vacancies, and leaks nothing — it destroys prose. It is shared code outside #1122's diff.
  **Check:** the redactor keys on a secret _value_ registered for redaction, not on a word.
- **The shared report redactor misses unregistered credentials** in `Bearer: x`, `X-…-Token: x` and
  `Token=x` shapes. Existing shared code, not introduced by #1122. **Check:** a credential in those shapes,
  not separately registered, is redacted from a report.
- **Recruitee's `description` and `requirements` are joined with no separator**, and Workable's `sameName`
  uses a locale-default `localeCompare`. Both LOW, both cosmetic. **Check:** the joined text has a boundary;
  the comparison uses a fixed locale.
- **Copyright of committed third-party job text and XML** in a public repo is a question for the legal
  agent, not a code fix. **Check:** legal has given a disposition on committing captured vacancy text as
  fixtures.

**From #1120 (free-JSON-B adapters), carried from earlier rounds and not re-raised as blockers:**

- **The personal-data scan reads addresses and profile links, not names.** Named individuals in free text
  (for example a managing director beside an Impressum address, or a first name beside a redacted profile
  link) are outside it by construction, and the spec header now says so. **Check:** the header's NOT COVERED
  list still names "personal names in free text".
- **The profile-link test covers `/in/` paths only** — a `/pub/` profile, `lnkd.in`, or a non-LinkedIn
  profile URL would pass. None is in the corpus. **Check:** either the test covers those forms, or the
  header lists them as not covered.

**A durability gap the spec axis raised on #1122, recorded here because it outlives that PR.** Two
decisions made during these rounds live only in gitignored task files, where a PR reader and the repo's own
history cannot see them: the loosening of Task 3.4's "`ats-config.ts` additive only" to "behaviour-preserving
extension", and the closure of the Recruitee-deadline manifest finding by deferral to Task 3.7. The
adapter-level fact is durable — `RECRUITEE_TOKEN_DEADLINE` is an exported constant the adapter enforces — but
**the manifest's obligation to import and assert against it lives only in the untracked 3.7 brief.** If that
brief is lost or reworded, nothing in the repository records that Task 3.7 must derive readiness from the
date rather than re-type it. **Check:** Task 3.7's PR, when it lands, carries that requirement in a tracked
file (its own code, a spec, or an ADR), not only in `.claude/tasks/`.

**The one that is not mine and not deferrable the same way:** the convergent integration-run defect is
already tracked as entry **317** ("The integration-run model is a dichotomy; reality has a third case that
reports a confident pass"), filed by a parallel session. The security axis found the same thing on #1119
independently; #1119 closed its instance by recording an actual filtered run with the executed count. No new
entry — 317 holds it, and this line exists so the #1119 provenance points at it.

## 333. Two follow-ups from PR #1122's round-2 review — the next layer of the SmartRecruiters dormancy guard (2026-10-24)

**Closed (2026-12-24).** PR #1139: The liveDespiteRobots option is gone: SmartRecruiters runs only with the recorded SMARTRECRUITERS_OWNER_DECISION object compared by reference; personio.provider.spec.ts asserts literal expected hosts for both .de and .com.

Both found by the code axis on PR #1122 at `b747340c`, both correctly judged non-blocking there, both the
_next_ layer of a guard that is sound for every path reachable today. Recorded so they are not lost when
that PR merges.

- **`createSmartRecruitersProvider(bounds, { liveDespiteRobots: true })` is a public export.** The provider
  is dormant by construction — the live loop (`collectSmartRecruiters`) is unexported, and the only route to
  it is the `liveDespiteRobots === true` option, which parsed config cannot supply, so the default export
  and every config refuse. But a **future non-spec caller** could arm the factory directly, and every
  current test would stay green, because the dormancy specs exercise the default export rather than forbid
  the armed one outside tests. The fix the reviewer proposed is a **source-scan test that no non-spec file
  contains `liveDespiteRobots`**. This belongs with registration — the first place such a caller could
  appear is plan Task 2.5 / Task 3.7 — and SmartRecruiters is `BLOCKED(robots)` with no authentic capture,
  so there is nothing to register today. **Check:** a test fails if any non-spec file references
  `liveDespiteRobots`, added no later than the change that first registers a phase-3 adapter.
- **The Personio host-declaration assertion compares two copies of the same template**, so it catches drift
  between the declared host and the request but not a mistake shared by both. The real protection is the
  slug-and-`tld` validation (`board` a single DNS label, `tld` limited to `de`/`com`), which is tested
  against hostile spellings. **Check:** the host assertion derives the expected host from something other
  than the same template the code uses, or the review note explains why the slug/tld validation makes that
  unnecessary.

Both are on the SmartRecruiters path, which cannot run in production until registration (Task 2.5) exists —
the same keystone every phase-3 adapter waits on.

## 334. The privacy scan's own controls are unguarded by CI, so a later loosening would be caught by nothing (2026-10-24)

**Closed (2026-12-24).** PR #1704: Scan helpers live in providers/sources/fixture-privacy-scan.ts, so the mutation gate mutates them, and the spec's controls exercise each one.

Raised by the spec axis on PR #1120 at `abc12d1b` as outside its own axis, and it is right that it needs a
home rather than a verdict.

`fixture-provenance.spec.ts` carries the personal-data scan for the job-source fixtures: a decode-first
`@`-token check, a decode-first `linkedin.com/in/` check with 13 planted-form controls, a whole-value
`isPlaceholder`, a root guard and a recommitted-raw guard. Those controls are real — during PR #1120 they
found two named individuals' e-mail addresses and three personal profile slugs that four hand-written scans
had missed, and one control (`/in&#x2Fbob`) exposed a genuine greedy-hex bug that read `&#x2Fb` as U+02FB.

**The gap: nothing mechanically proves the controls still bite.** The mutation gate loads spec files in its
dry run but does **not mutate them**, so a 0-survivor gate result says nothing about whether the scan's
regexes still catch anything. The only evidence they work is a **hand-mutation the author performed once**
— reverting the slug class to ASCII and making the entity read greedy, observing four controls fail, then
restoring the file. That is good practice and it is **not re-runnable by anyone**, so it does not survive
into the future. A later simplification of the scan — widening `isPlaceholder`, shortening the decode
rounds, narrowing the slug class back to ASCII — would pass CI green.

This is the same shape as the defect the whole PR was about, one level up: a property established by an act
rather than by an instrument.

**Candidate answers, in increasing cost:**

1. **Mutation-test the scan helpers by moving them out of the spec.** If `decodeDelimiters`, `PROFILE_LINK`
   and `isPlaceholder` lived in `src/test/` as a module rather than inside the spec file, the gate would
   mutate them and the 13 controls would become the thing that kills those mutants. Cheapest real fix, and
   it uses machinery that already exists.
2. **A meta-test that mutates the scan in-process** — apply a known loosening to a copy of the pattern and
   assert the control fails. Self-contained but writes a mutation harness by hand.
3. **Leave it and rely on review.** This is the status quo and is what the twelve rounds of #1120 show does
   not reliably hold.

**Check on closing:** a loosening of the slug class, the decode-round cap or `isPlaceholder` fails a check
in CI without anyone re-reading the spec.

Related: entry 332 (the scan reads delimiters and addresses, not names in free text), and the #1120 history
for what the controls caught.

## 335. Two instrument-honesty gaps in the fixture privacy scan, deferred from PR #1120's final axes (2026-10-24)

**Closed (2026-12-24).** PR #1680: The NOT COVERED list in fixture-provenance.spec.ts names Cloudflare data-cfemail.

Both raised at PR #1120's merged head (`4db0cd92`), both MED, both about what the scan _says_ it covers versus
what it covers, neither exposed data. Deferred rather than held for a fourteenth round: the source is blocked
and inert, three independent decode-first sweeps found no personal data in the tree, and each item is a
one-sentence or one-line change with no behavioural effect.

**The `@`-token scan cannot see a Cloudflare `data-cfemail` token, and the header does not say so (RM-SR-M-1).**
`an-terms.html` holds two such tokens; they XOR-decode to `contact@arbeitnow.com`, a role mailbox on
Arbeitnow's own terms page — not personal data, which is why this does not block. But the token is
XOR-obfuscated hex with no literal `@`, so the scan is blind to it: it would stay green if such a token held a
_personal_ address. The security axis checked the whole tree (2,539 files) and found no other `data-cfemail`
token. **Fix:** add `data-cfemail` / Cloudflare-email-protection to the spec header's NOT-COVERED list, or
decode the token in `hitsOf`. **Check on closing:** a planted `data-cfemail` token encoding a non-role address
either fails the scan or is named in the NOT-COVERED list.

**A decode-ceiling comment in `fixture-provenance.spec.ts` is one very long line (RM-CR-M-1).** Prettier
accepts it, so it is cosmetic; wrap it when the file is next touched. No check on closing beyond "prettier
still passes".

These join 334 (the scan's controls are not mutation-tested) as the standing instrument-limit set for the
fixture privacy scan: the scan is a denylist of encodings and its honest boundary is the header's NOT-COVERED
list, so that list is the thing to keep accurate as encodings are found.

## 336. Auto-merge refused a PR whose required contexts it had just confirmed green, declared it non-transient, and the same merge then succeeded by hand (2026-10-24)

**Closed (2027-01-02).** Verified already fixed on `main`: gh-merge-pr-with-retry.sh:17-34 now gives the base-branch-policy refusal exactly ONE delayed retry (stale-refusal race) while everything else still refuses without retry; shipped in PRs #1910/#2010.

**Cause not established.** This entry records measured facts and what is ruled out, deliberately
without a theory, because two plausible theories were formed and both were wrong.

**What happened, with timestamps from run 40081584341 on PR #1127 (a docs-only diff):**

- **09:22:27 — the workflow's own guard emitted:** `OK: every required context is present and passing`,
  listing all five (`Typecheck · Lint · Unit Tests`, `E2E Tests`, `Integration Tests (Postgres)`,
  `Mutation Gate`, `Flow Gate`).
- **09:22:28 — one second later, `gh pr merge` was refused:** `not mergeable: the base branch policy
prohibits the merge`, and the workflow logged `refused by branch protection policy (not a transient
error) — not retrying`.
- **Minutes later the identical `gh pr merge --squash` succeeded by hand**, with nothing about the PR
  changed in between (same head `96dc10add`, no new commits, no label change).

**Ruled out by measurement, not by argument:**

- **Branch protection is intact.** `branches/main/protection` reports five `required_status_checks.contexts`
  including `Flow Gate`, with `enforce_admins: true`, `required_linear_history: true`,
  `required_conversation_resolution: true`, `strict: false`. Nothing had been stripped.
- **No required context was skipped or absent.** Each of the five was individually `SUCCESS` on the PR.
- **Not the workflow-file restriction.** The diff was one `.md` file, so the `GITHUB_TOKEN` limitation
  on `.github/workflows/**` does not apply.

**The actionable part, independent of the cause: the "not retrying" policy is wrong here.** The
workflow declares this class non-transient and refuses to retry, yet the same merge succeeded on a
later attempt with no intervening change. Whatever the mechanism, it is time-dependent in effect, so
either the message should not claim non-transience, or the workflow should retry once after a short
delay before giving up. As it stands it reports a permanent-sounding failure for something that clears
on its own.

**A diagnostic trap this cost two wrong diagnoses, and it generalises to every CI log read here.**
The first theory was that protection had lost its required contexts, because the log contains the
string `reports zero required_status_checks.contexts`. **That line is the script's own source, echoed
by the runner, not output the script emitted** — the runner prefixes echoed script with an ANSI
sequence (`ESC[36;1m`), and a plain `grep` for an error string matches the `echo "::error::…"` that
_would_ print it as readily as a line that _did_. So **grepping a CI log for an error message finds
the error's source text as well as its occurrence**, and the two are indistinguishable without
separating echoed script from emitted output:

```
# emitted only — drop the runner's script-echo lines
grep -a '<needle>' run.log | grep -av $'\033[36;1m'
```

**Check on closing:** the auto-merge workflow either retries this class once before declaring failure,
or its message stops asserting non-transience; and whoever next debugs a CI log distinguishes echoed
script from emitted output before concluding anything from a matched string.

## 337. The sources-manifest seed delta cannot reach production until DevOps wires it, and three requirements for that wiring live only in a PR body (2026-10-24)

**Closed (2026-12-24).** PR #1155: 2026-10-24_job_sources_manifest_delta.sql is in drizzle/manual, listed in deploy.yml and applied after the store migration in one transaction by deploy-stack-on-vps.sh; check-prod-ddl-wiring.py pins it.

Task 3.7 (PR #1132) ships the forward seed delta staged in `apps/api/drizzle/manual-staged/`, **not**
`manual/`, because `scripts/devops/check-prod-ddl-wiring.py` fails any `manual/` file the deploy does not
wire. Staging is deliberate and safe: `deploy.yml` copies an explicit file list that excludes
`manual-staged/`, so the delta cannot run in production. The cost is that **nothing in the repository
tracks the staged file**: the wiring gate lists only `manual/` and `manual-private/`, so its
`Apply-order violations: 0` line prints 0 whether the staged file exists or not. The `git mv` that
promotes the file is therefore the load-bearing step, and the three requirements for it are written down
only in PR #1132's body.

**What DevOps must do, and the three things that are easy to get wrong:**

1. **Apply it after `2026-10-17_job_opportunities_store.sql`**, in `scripts/devops/deploy-stack-on-vps.sh`
   (the psql applies live there; `deploy.yml` only copies files). The delta writes `manifest_id`,
   `namespace`, `config_version`, `readiness`, columns that migration adds. In the script the 2026-10-05
   seed is applied before the store migration, so "right after the seed" is the wrong place and fails
   with `column "manifest_id" does not exist` under `ON_ERROR_STOP`. Review of #1132 caught this before
   merge; the original PR text had it wrong.
2. **Pass `--single-transaction`.** The delta ends in a `RAISE` when a manifest entry has no row, which
   happens if an operator hand-created a row with the same `(type, config)`. Without the flag, steps 1-3
   commit and step 4 never runs: a half-applied delta behind a loud failure. With it, the whole delta
   rolls back.
3. **Do the `git mv` and the four wiring edits in one change** (scp source list, apply step, hard-required
   file list, runbook §9), so the wiring gate goes from blind to enforcing in the same commit that makes
   the file live.

**The gap this entry exists to name:** the drift spec asserts the documented apply line contains
`--single-transaction`, which proves the _documentation_. The real `psql` call is in
`deploy-stack-on-vps.sh`, which #1132 does not touch, so if DevOps writes the step without the flag,
nothing goes red. Code review and spec review both noted this independently.

**A consequence to put in the runbook (raised by the security axis on #1132):** once the delta is wired, a
_permanent_ collision with an operator-made row makes every deploy fail until someone claims or retires that
row by hand. That is the loud failure the `RAISE` was added to produce, and it is the right trade against a
silent skip, but an operator meeting it for the first time during a deploy needs to be told what it means
and which row to look at. The error names the manifest id; the runbook should say what to do with it.
The DevOps PR that adds the apply step should be reviewed for the `--single-transaction` flag in
particular, since nothing else in the repository goes red without it.

**Check on closing:** `deploy-stack-on-vps.sh` applies the delta after the store migration with
`--single-transaction`; the file is in `manual/`, listed in all four wiring places; and a CI check fails if
the apply line lacks the flag, not merely if the header says it should.

Related: the seeded `readiness` column is a frozen snapshot (2026-10-24) and stays `CANDIDATE` for
`recruitee.board.bunq` after `RECRUITEE_TOKEN_DEADLINE`; nothing reads it today, and plan Task 2.5 must
evaluate `readinessAt` instead of trusting the column when it wires a source to run.

## 338. The accountant and senior-stats month windows are still UTC while the graph buckets by Kyiv month; three non-UTC test failures are invisible to CI (2026-10-24)

**Partly done (2026-12-24).** PR #1143, #1146, #1159, #1184, #1188: The main defect is closed: tx_date is NOT NULL and new rows get a date. **Left:** txDate is still nullable in the shared edit-cascade types, with '? ... : null' branches in drop-self.service.ts, edit-cascade.service.ts, salary.service.ts and transaction-mapper.util.ts; the display follow-ups are not shown fixed.

Raised in round 1 of the PR #1133 reviews (`retro-business-day-clock`) by three axes independently:
CR-M-2, SPEC-M-1 and SR-M-1 are the same finding.

**The defect.** PR #1133 moved the finance summary graph's per-month key to the Kyiv business month
(`transactionBusinessMonth`: a row with a non-null `txDate` is keyed by the UTC-midnight month of that
date; a row with a NULL `txDate` falls back to the Kyiv month of `createdAt` via `kyivMonthOf`).
`getAccountantSummary` (`paidThisMonth` / `validatedThisMonth`) and `getSeniorStats` (its month key and
the `monthStart` / `lastMonthStart` / `nextMonthStart` windows) still compute UTC month windows with
`Date.UTC`. The two disagree **only** for a legacy row with a NULL `txDate` whose `createdAt` falls in the
roughly 2-3 hour window at a month boundary where Kyiv is already a day ahead of UTC: the graph files it
in the new month, the KPI tiles in the previous one. A comment in `getAccountantSummary` that claimed its
window matched the graph "exactly, including for NULL-txDate rows" was corrected in #1133 to say the
windows remain UTC.

**Severity: MED (security-reviewer's rating).** Non-persisted: stored values are untouched. Every insert
path now persists a non-null Kyiv-day `txDate` (`resolveTransactionDate`), so new data cannot reach the
fallback branch. It is a transient dashboard reconciliation gap between two views, not a misstatement of
any invoice or record.

**What to do.** Two options, and they compose:

- Move both windows to the Kyiv month key, using the `@crm/shared` Kyiv helpers as the single source of
  truth. Code-only, reversible, and the cheaper of the two: it can ship in one PR with no data operation.
- Backfill NULL `txDate` so the class disappears and the `kyivMonthOf` fallback branch can be deleted
  outright. This removes the cause rather than aligning three readers, but it is a production-data
  operation, so it is owner-only (A3) and cannot be run by an agent.

Recommendation: do the window change first; treat the backfill as the owner's separate decision.

**Second part: three web tests fail under a non-UTC `TZ` and CI cannot see them.** On the #1133 head, under
`TZ=America/Los_Angeles`, these `apps/web` tests fail and are unrelated to that PR's diff: the
`ValidateQueue` info-card labels, the `PayoutDetailDialog` income-row fields, and the
`SettleSeniorPayoutDialog` createdAt date (renders `01.06.26`). They are the same bug class as #1133 - a
date rendered or fixtured in the wrong clock. CI runs in UTC, so nothing in CI sees them. `@crm/shared`
gained `tz:Europe/Kyiv` and `tz:America/Los_Angeles` vitest projects in #1133, but `apps/web` has none,
which is exactly why they stay invisible. Recommended: add the same TZ projects to the web finance specs,
then fix the three.

**Check on closing:**

- A NULL-`txDate` row created at 22:30 UTC on the last day of a month lands in the **same** month in the
  summary graph, the accountant tiles and the senior stats.
- A month-boundary test for that case runs and passes under both `TZ=Europe/Kyiv` and
  `TZ=America/Los_Angeles`.
- The `apps/web` finance specs pass under both `TZ=Europe/Kyiv` and `TZ=America/Los_Angeles`.

Sources: PR #1133 review round 1 (code-reviewer CR-M-2, spec-reviewer SPEC-M-1, security-reviewer SR-M-1).

**Addendum 2026-10-24 — two LOW findings from the QA re-pin of #1133 (QA-LOW-1, QA-LOW-2).**

- **QA-LOW-1 — same legacy NULL-`txDate` class.** In `PaySalaryDialog`, for a row whose `txDate` is NULL, the displayed date is the `createdAt` instant formatted in the browser's own zone (`formatTxOrCreated`), while the "earliest available date" hint is derived from the source row's UTC day. The two clocks disagree by a day for such a row. Verified at `TZ=America/Los_Angeles` (display `19.10.26`, hint `20.10.2026`); a viewer in Kyiv would see a one-day difference only between 21:00 and 24:00 UTC, which was reasoned from the same logic and not separately run. It disappears if NULL `txDate` is backfilled (the cheaper fix, owner-only, see above); otherwise align the hint to the same clock. Verification: a legacy row with `tx_date` NULL and `created_at` 2026-10-20 05:00 UTC shows the same calendar day in the displayed date and in the hint, under `TZ=Europe/Kyiv` and `TZ=America/Los_Angeles`.
- **QA-LOW-2 — unrelated and pre-existing.** The salary-month input in the create-transaction dialog renders "October 2026" in English inside the Ukrainian UI. #1133 does not touch it. Check: with the `uk` locale active, the month label is Ukrainian.

**Closure 2026-10-24 — both parts shipped; what is left open, and who decides.**

- **Part A shipped (PR #1143).** `getAccountantSummary` (`paidThisMonth`, `validatedThisMonth`) and `getSeniorStats` use the Kyiv business month through one helper, `businessMonthWindow`, in `@crm/shared`, which mirrors `transactionBusinessMonth`. 'Check on closing' bullets 1 and 2 hold: a NULL-`txDate` row created at 22:30 UTC on the last day of a month lands in the same month in the graph, the accountant tiles and the senior stats (an integration spec against a real Postgres, 4 tests, runs in CI), and the boundary unit spec runs in CI under `TZ=Europe/Kyiv` and `TZ=America/Los_Angeles` (new `tz:*` projects in `apps/api` and `packages/shared`). One behaviour change was disclosed and reviewed: `validatedThisMonth` now compares `validated_at` with the Kyiv month-start instant for ALL rows.
- **Part B shipped (PR #1146).** `apps/web` has `tz:Europe/Kyiv` and `tz:America/Los_Angeles` vitest projects for the finance specs; the three tests that failed under Los Angeles pass (in all three the test, not the product, was wrong); bullet 3 holds. A test that silently asserted nothing under Kyiv (it looked the zone up by the name `Europe/Kyiv`, while this Node reports the alias `Europe/Kiev`) now keys on the UTC offset.
- **Still open — QA-LOW-1.** For a NULL-`txDate` row, the date CELL in `PaySalaryDialog` (the `createdAt` instant in the browser zone) can differ from the hint and the picker minimum (the UTC day, which is the server's floor) in a non-UTC zone. A fix was attempted in #1146 and BACKED OUT after live QA: aligning the minimum to the browser day made the picker offer a date the server refuses with `FINANCE_PAYOUT_DATE_BEFORE_OBLIGATION` (the floor in `SalaryPaymentService` is the UTC day of `txDate ?? createdAt`). The real fix is on the server: the floor for a NULL-`txDate` row should be the Kyiv business day of `createdAt` (as `transactionBusinessMonth` already does for the month), with the client showing and offering the same day. That is a finance-validation change in `apps/api`, so it is the OWNER's decision. Check: a row with `tx_date` NULL and `created_at` 2026-10-20 05:00 UTC shows the same calendar day in the cell, the hint and the picker minimum under both zones, and paying with the picker's minimum succeeds under `America/Los_Angeles`.
- **Still open — QA-LOW-2.** Diagnosed, not changed: the salary-month field is a native `<input type="month">`, which Chromium renders from the browser locale and which ignores `lang`. No few-line fix exists. Options: a month-picker component modelled on `DatePickerField` (a popover with the date-fns `uk` locale); two `Select`s with `Intl`-localised month names; or a localised `formatMonthLabel` caption next to the native input. Check: with the `uk` locale active the month label is Ukrainian.
- **Still open — same bug class, other dialogs.** `usePayoutPaymentForm`'s `payoutMinDate` and `SettleSeniorPayoutDialog`'s `settleMinDate` still read the UTC day of `createdAt` when `txDate` is NULL; the server enforces the real bound. Check: a test per dialog, pinned under both zones.
- **Still open — smaller items.** (a) `getSeniorSummary` keeps `salaryMonth` on the UTC month of `now` while the incomes use the Kyiv month, a 2-3 hour mismatch inside one response (CR-M-2 of #1143). (b) `PaySalaryDialog` compares the Kyiv 'today' with the UTC-day source key when choosing the default pay date (predates #1146). (c) The offset-keyed tests in `tx-date.test.ts` return silently in an unpinned developer zone; the `tz:*` projects pin the zone in CI. (d) The pin test's `value >= '2026-10-20'` default-date assertion is weaker than its two literal neighbours. (e) `new Date(...).toISOString()` in the dialog throws a `RangeError` on an unparseable `createdAt` and would break its rendering (existing behaviour). (f) A code comment in `PaySalaryDialog.tsx` quotes a Russian UI label; comments in the repo are English.
- **Owner decisions this leaves.** (1) Move the server floor for NULL-`txDate` rows to the Kyiv business day (closes QA-LOW-1 and the two dialogs above in one change). (2) Backfill NULL `txDate` — a production-data operation — which would make the whole class, and the `kyivMonthOf` fallback branch, disappear.
- **Addendum 2026-10-25 — both owner decisions approved; the fallback removal is the last step.** The backfill is staged in `apps/api/drizzle/manual-staged/` (PR #1158) and needs a DevOps PR to wire it; the NULL-`txDate` writers (company IOU rows, the salary cron) now persist a date. Delete the `kyivMonthOf` fallback, and the NULL branch of `businessMonthWindow`, only after the owner confirms on production that `SELECT count(*) FROM transactions WHERE tx_date IS NULL` returns 0 once the new API version is live. Verification: no reference to `kyivMonthOf` remains and the graph, tiles and senior stats still agree for a month-boundary row.
- **Follow-up 2026-10-26 — de-wire the backfill (`ci/dewire-tx-date-kyiv-backfill`). DONE 2026-10-26.** The backfill was applied on production by deploy run 40319307008 (verified read-only: 0 NULL `tx_date`, backup table present) and then de-wired: the deploy no longer copies, applies or rollback-requires the file, which now sits in `KNOWN_NOT_WIRED` and stays in `drizzle/manual/` as history; the backup table is kept (privilege class E). Rollback to an image older than #1174 is allowed again, but only to one that writes no NULL `tx_date` — the first image containing #1159 (`810aabe3c`) or newer. The runbook keeps the NULL-count query as a manual health check, since no deploy step catches a returning NULL any more. Verification: `check-prod-ddl-wiring.py` is green and `grep` for the file name in `.github/workflows/deploy.yml` and `scripts/devops/deploy-stack-on-vps.sh` finds nothing. Original text: PR #1174 wires `2026-10-25_tx_date_kyiv_backfill.sql` into every deploy as a hard-required, run-once step (its backup table `_tx_date_kyiv_backfill_backup_20261025` is the run marker). Once the first production apply has succeeded, remove its apply block from `deploy-stack-on-vps.sh`, its copy step and rollback-preflight entry from `deploy.yml`, and its runbook mirror and apply-order entries, and add the file to `KNOWN_NOT_WIRED` with a reason, all in one PR. De-wiring is also the mandatory FIRST step of any rollback of the backfill. Verification: `check-prod-ddl-wiring.py` is green, and a `grep` for the file name in `.github/workflows/deploy.yml` and `scripts/devops/deploy-stack-on-vps.sh` finds nothing.
- **Done 2026-10-26 — the month-level fallback is removed (`refactor/remove-kyiv-month-of-fallback`).** Precondition held: production had 0 NULL `tx_date` rows after the backfill. Behaviour now: the `@crm/shared` month helper `kyivMonthOf` no longer exists ("the Kyiv month of now" is the first seven characters of `kyivDayOf`); `transactionBusinessMonth` keys a row only by its `txDate` and **throws** on a NULL one, naming the row, so the summary graph and the senior stats fail loud instead of filing money under another clock; the accountant `paidThisMonth` tile compares `tx_date` alone and **throws** too when a PAID money row has a NULL `tx_date`, naming the row (`getAccountantSummary: transaction <id> has a NULL tx_date`), so no view silently understates the month; `businessMonthWindow` keeps both bound pairs, the date-only pair for `tx_date` and the instant pair for `validated_at`. Verification: `git grep kyivMonthOf -- apps packages` finds nothing, and the real-Postgres agreement spec proves the graph, the tiles and the senior stats file a row written at 22:30Z on 31 October (with the Kyiv-day `tx_date` the writer persists) in November; a `getAccountantSummary` unit case feeds an aggregate row naming a NULL-`tx_date` PAID row and asserts the exact error above. **Still open:** (1) a `NOT NULL` constraint on `transactions.tx_date` is an owner-gated production migration, not done; (2) the day-level `transactionBusinessDay` keeps its `createdAt` fallback because payout requests without a transaction call it with no `txDate` at all; (3) display and list-ordering readers (`txDate ?? createdAt`, and the `coalesce(tx_date, created_at)` sort/filter backed by an expression index) and the income-compliance month check still carry the coalesce: harmless with 0 NULL rows, removable together with (1).
- **Follow-up 2026-10-30 (PR #1188, `transactions.tx_date` NOT NULL).** Tighten txDate to non-nullable in the shared response zod schemas, web readers and mapper ternaries; verification: typecheck passes with txDate typed Date and no `txDate ?? null`/`txDate ? ... : null` branch remains in apps/web, apps/api mappers and packages/shared.
- **Closure 2026-10-30 — entry 338 is complete on production.** `transactions.tx_date` is NOT NULL (PR #1188, applied by the deploy of `281b3b1e5`; verified read-only: `is_nullable` is NO, 0 NULL rows). What is still open from this entry, all non-blocking: (1) the type tightening above; (2) QA-LOW-1's two related dialogs now read a non-null Kyiv day, so confirm with a test per dialog under both tz projects that `payoutMinDate` and `settleMinDate` agree with the server floor; (3) `ValidateDialog` and `TransactionDetailDialog` still format `createdAt`/`txDate` in the browser zone for display: verification, a `21:30Z` row shows the same calendar day in the table cell and in both dialogs under `TZ=Europe/Kyiv` and `TZ=America/Los_Angeles`; (4) the dialog trigger height is 36px on mobile (UX-L-1 of the month picker): verification, every dialog `Select` trigger is at least 44px high below the `sm` breakpoint; (5) the finance list shows the salary month as a raw `YYYY-MM` string: verification, with the `uk` locale the list shows a localized month name; (6) the manual script `2026-08-12_admin_income_drop_backfill_apply.sql` now carries `tx_date` and stays de-wired: no action unless it is ever wired.
- **Unrelated flake found while closing 338.** The api unit spec for the job-sourcing recompute worker asserts an event-loop yield by wall-clock time (a 576 ms threshold exceeded at 609 ms on a loaded CI runner). Verification: the spec passes 20 times in a row under artificial CPU load, or asserts yield behaviour without a wall-clock bound.

## 339. The Arbeitnow 8 MiB cap is a declaration until Task 2.5 wires the transport (2026-10-24)

**Closed (2026-12-24).** PR #1165, #1681: runtime/collection-context.ts forwards maxBytes, parseBoundedJson refuses an excessive node count before the parse, fetchText refuses after the deadline, and response sizes have an allow-list.

**Open** — raised in round 1 of PR #1138 (`feature/r5-3.2b-arbeitnow-unblock`) by the security review
(SR-M-1, SR-M-2). The adapter declares `ARBEITNOW_MAX_BYTES` (8 MiB, under `MAX_RESPONSE_BYTES_CEILING`)
and the request carries it, but nothing in production builds the fetch that honours it yet; Task 2.5 owns
that wiring and its brief must carry the three points below.

- (a) **Egress and cap reach the fetch.** The production fetch for this source must be built with
  `allowedHosts` exactly `www.arbeitnow.com`, and a test must prove that the request's `maxBytes` reaches
  the transport (not only that the adapter puts it on the request, which is what the adapter spec pins).
- (b) **Transient memory per page.** One 8 MiB page is held as a body, a decoded string and a parsed
  tree, so the transient cost is a multiple of 8 MiB (estimate 100-200 MB; **not measured**). The node
  bound in `parseBoundedJson` is checked only after `JSON.parse`, so a pre-parse bound and a per-run
  deadline are Task 2.5's, not this adapter's.
- (c) **How to verify it is done.** Grep the production code (not specs) for a `fetchText` builder that
  calls `transportOptionsFor` for the Arbeitnow source; absent, the cap is still only a declaration.

## 340. Task 2.5 must own what a manifest cannot enforce (2026-10-24)

**Closed (2027-01-02).** PR #2079: `manifest.seed-sql.ts` and `2026-10-24_job_sources_manifest_delta.sql` now match only the 10 explicit `BLOCKER_CODES`, preserving hand-written admin blocks without DDL; `docs/runbooks/vacancy-sourcing.md` documents the two-step manual block + disable flow.

**Partly done (2026-12-24).** banScope is in ledger-catalog.ts and Remotive has its hostRate. **Left:** The claim step of the manifest delta still overwrites readiness for rows with manifest_id IS NULL, with no guard for a source an admin blocked.

**Open** — raised in round 1 of PR #1139 (`feature/r5-3.2c-hn-owner-decision`) by the security review
(SR-M-2 cross-run half, SR-L-3, SR-L-4). The owner decisions of 2026-10-24 are recorded as manifest data and
checked at build time; three things they depend on can only be enforced by the scheduler and the database, which
Task 2.5 builds. Its brief must carry all three.

- (a) **Cross-run stop-on-ban for SmartRecruiters.** The adapter stops its own run on a 401, 403, 451 or 429. A
  ban on one board must also stop the NEXT run of every board of that host (`api.smartrecruiters.com`); nothing
  in an adapter can see another run. How to verify: after a recorded `ACCESS_POLICY` or `RATE_LIMIT` for that
  host, the scheduler issues zero requests to it until an admin clears it (a scheduler test with two boards).
- (b) **Remotive's limits are enforced on manifest data only.** About 4 requests a day and never more than 2 a
  minute are held by the manifest cadence floor (`minIntervalHoursFloor`) and by the spec over manifest values
  in `manifest.owner-decisions.spec.ts`. The floor protects one entry; the total across entries is guarded only
  by that spec; an admin-editable `min_interval_hours` in `job_sources` is not bound until the scheduler exists,
  and nothing paces separate entries within a minute. How to verify: the scheduler reads a per-host request
  budget (day and minute) rather than each row's own interval.
- (c) **The seed delta's claim step and readiness.** The claim step overwrites `readiness` only for rows whose
  `manifest_id` is NULL, so an admin-set BLOCKED on an unclaimed legacy row (for example a Remotive or HN row)
  becomes CANDIDATE (`enabled` is never touched, so nothing starts running). A database that already ran an
  earlier delta keeps its old BLOCKED rows, which is the safe direction. How to verify: query
  `job_sources` for rows of the decided types where `manifest_id IS NULL` before applying the delta, and compare
  `readiness` and `admin_state` after; an admin BLOCKED that must survive needs an explicit guard in the claim
  step.

Sources: PR #1139 review round 1 (security-reviewer SR-M-2, SR-L-3, SR-L-4).

## 341. Task 2.5 leftovers: what the T3–T9 reviews carried out of scope (2026-10-26)

**Closed (2027-01-02).** PR #2079: removed the `tuning.onlyIds` test seam from `job-sourcing.cron.ts` (STAGED SQL headers and egress sub-item already closed on `main`).

**Partly done (2026-12-24).** PR #1650, #1679, #1681: Most sub-items are fixed, including the error class of a cycle that is not OPEN. **Left:** The headers of 2026-10-24_job_run_single_flight.sql and 2026-10-24_job_source_hosts.sql still say STAGED; job-sourcing.cron.ts still has the tuning.onlyIds test seam; one egress sub-item remains.

**Open** — Task 2.5 is merged (T8 with package B #1153, T3 #1160, T9 #1161, T7 #1162, T6 #1165, T5 #1169).
Every H/M finding of those reviews was closed or answered in its PR body; the items below are the LOW findings
and the deliberate "not done" answers, grouped by area. Each names a symbol or behaviour, not a place. Entries
339 and 340 are closed by this work (Arbeitnow cap and host pin: T6; cross-run stop-on-ban: T8 and T7; the seed
delta claim-step item (c) of 340 is not closed).

**Run ledger (T3).**

- `JobRunLedger` file size: the module is over the 800-line limit (main already was). Split it as one atomic,
  behaviour-preserving PR with the `decomposing-large-code` skill (CR-M-2 of PR #1169).
- The "a page was saved" rule in `endRun` counts a moved checkpoint as a page, so an adapter that alternates
  checkpoints A→B→A with zero records could earn NEUTRAL instead of FAILURE. Harden: require `received > 0` or a
  monotone cursor for a PARTIAL ending to count as progress.
- The idle-host filter (`HOST_IDLE`) ignores an expired-lease `STARTED` run that `claimHostSlot` still refuses, so
  an unrecovered stuck host burns claim-scan slots until recovery.
- `claimGate` does not check `host_key` against the adapter's `allowedHosts`; today `host_key` is written only by
  the seed migration.
- Settling a reservation found on an unlocked meter throws and would wedge `finish`; unreachable while the binding
  check holds.
- `openCycle` with an already-existing key writes a new row version each time (WAL only).
- `savePage` bounds each statement, not the whole page transaction (the ADR prescribes this).

**Run worker and context (T7, T6).**

- The post-finish re-write of an unrecorded ban is bounded only at the caller (T5's `boundedWrite`); on drain
  expiry only the first in-flight ban is flagged `unrecordedBan`.
- The local lease starts when the context is built, not at claim; ban-write retries run back to back with no
  backoff; `onModuleDestroy` does not abort in-flight runs; the heartbeat pool has no statement or connection
  timeout; the production heartbeat pool has not run against a real database; the production response cache is
  per run and in memory.
- RSS and XML loops still report a context refusal (DEADLINE, RUN_FENCED) as a network error.
- A late ban awaiting its 30 s retry lives in memory only and is lost if the process exits in that window.
- The resolved IP of a pinned host is never checked against private ranges (DNS rebinding is not blocked; the hosts
  are fixed vendor names, so exposure is small; predates T6).
- `reporting-wiring` has four `as unknown as` casts.
- The ADR table "Every way a run ends" has no row for a run that loses its local lease while the database row is
  still ours (ends FAILED with RUN_FENCED and counts +1 with backoff). ADR text is the Architect's zone.
- **Reed** does not meter its requests (the manifest declares a quota, so the claim requires a meter, and the
  production context refuses Reed's first request with `NOT_MARKED_SENT`: fails closed, nothing is charged). The
  adapter must reserve one request per request, like Jooble; AC 9 of T7 excepts Reed until then. Separate task
  with AutoTest for the adapter spec. Working Nomads has no fetch path and stays unwired.

**ADMIN reset and listing (T9).**

- `listExcluded` has no `LIMIT` (the table is small and the route ADMIN-only), counts a source as capped at a
  constant 3 although the ledger cap is configurable (1..5), and can answer 500 if a stored `host_key` exceeds 253
  characters or `last_error_code` / `pause_reason` exceed 64.
- Zod `.uuid()` is stricter than `ParseUUIDPipe`; a hand-seeded non-RFC-4122 id would make the listing's response
  parse throw.
- `@Throttle` on the reset route is declared but no spec exercises it.
- `resetFailures` sets `next_attempt_at` to now, which skips the meter-reset wait after a COST_STOP ending; confirm
  the meter reservation still enforces the budget on the next run. It does not clear `last_error_code`, so a source
  capped on a claim refusal can stay listed as CLAIM_REFUSED until its next claim. The free-text `reason` is stored
  as written.

**Cron handlers (T5).**

- The DOU cron now runs at 05:00 Kyiv (03:00 UTC in winter, 02:00 UTC in summer) and overlaps the UTC retention
  crons: move the retention crons to Europe/Kyiv or stagger them.
- `openCycle`, `recoverExpired`, the sweep and the DOU collection before the window are unbounded and their time
  counts against the window; a hung database call there delays DOU. `closeCycle` is bounded (5 s) but a timeout can
  leave the cycle OPEN, and replica A closing the shared cycle at the end of its window ends replica B's window.
- A handler retriggered the same Kyiv day after its cycle closed gets no claims. The "no open cycle" short-circuit
  matches on the error text; replace it by a typed error from the ledger.
- `tuning.onlyIds` is a mutable test seam on a production service. The cron wiring spec takes about 27 s to import.
- `JOB_COLLECTION_WINDOW_MS` is missing from `.env.example` and the deploy environment (DevOps; the 1 h default
  applies). The look-ahead of `countDue` is clamped to the 10-minute maximum of the due predicate; a host gap longer
  than that would not keep a window open (the manifest allows no rate below 1 per minute, so it cannot happen today).

**Deploy wiring and review hygiene (package B, #1155).**

- The headers of the two moved T8 SQL files and of the single-flight file still say STAGED and name the wrong
  predecessor: edit the single-flight file by hand; the manifest delta is generated, so change `generateSeedDelta`
  and regenerate. Check: grep `STAGED` and `manual-staged` over both files in the applied directory is empty.
- A pinned file in the applied directory that the deploy does not apply is not caught by the single-transaction
  function itself (the separate wiring checks cover it); a pin whose file was deleted and is no longer applied
  silently drops out.
- `appleboy/scp-action` is pinned by tag, not by commit, in every copy step.
- `retrySql` has no ceiling for a finite but huge delay (unreachable today); SR-L-12 of the same review round.
- Reviewers of one PR must not share a scratch file name: on PR #1169 the security reviewer's body overwrote the
  spec reviewer's, and review 5646287260 carries the wrong text (the right one is 5646345746). Dismiss the stale
  review when convenient.
- Scratch databases left on the local Postgres: `crm_scratch_t3ledger`, `crm_scratch_t3fix1`, `crm_scratch_t9admin`,
  `crm_scratch_t7e2e`, `crm_scratch_t6transport`, `crm_t5_scratch`; drop them.

Sources: PR #1153, #1160, #1161, #1162, #1165, #1169 review rounds (code, security and spec axes) and the
2026-10-24 ADR "Job-source run ownership".

## 342. Source-fetch units U1a and U6a: LOW findings, open owner questions, accepted legal risk (2026-10-26)

**Closed (2027-01-02).** Verified already fixed on `main`: All five U6a bullets are resolved at HEAD: the NOT-built-here header is gone, the redundant Number.isSafeInteger and the DETAIL_MODES check are gone, greenhouse.provider.ts:293 maps 404 and 410 to GONE, and gone-board handling shipped in 9926faa44b (PR #1680, ac_verified names 342a). U1a bullets are marked Resolved in the entry, and the ADR says questions 6/11/12 were answered by the owner on 2026-10-26 (source-fetch-strategy.md:1016).

**Open** — the LOW findings of the source-fetch units merged so far (U1a `nextSlot`, PR #1175; U6a Greenhouse
list and detail by id, PR #1176), the strategy ADR's open owner questions, and one recorded owner decision.
Each item names a symbol or behaviour.

**U1a (`nextSlot`).**

- **Resolved.** `gridMinutes` now refuses a non-integer step and non-safe-integer `first`/`end` (so `end = Infinity` and a step too small to move the value throw `RangeError`); the loop provably ends. It stays exported for its direct spec.
- **Resolved (A1: refuse).** The manifest drift spec now fails on any fetch-profile zone that is not a named IANA zone (offsets such as `+05:00`), per the strategy ADR; `nextSlot` itself still accepts what `Intl` accepts.

**U6a (Greenhouse adapter).**

- The header comment of the Greenhouse adapter still says list+detail is "NOT built here".
- A detail 404 caused by a deleted board returns 404 for every id of that board; the adapter cannot tell a
  gone posting from a gone board.
- A redundant `Number.isSafeInteger` check in the adapter.
- `detailMode` is not checked against `DETAIL_MODES` at runtime (only by type).
- A 410 maps to `FAILED` with an UPSTREAM class; decide whether it should be treated like a 404.

**Open owner questions (strategy ADR, section "Open questions").**

- **6, ADMIN alerts:** pending, re-asked in plain words; the recommendation stands (yes, to all admins).
- **11, requests per minute per multi-board host:** recommended 2 per minute per site, raised in steps after
  two weeks without a refusal.
- **12, batch approval of the first live requests of boards:** irreversible in the sense of the owner's
  supervised-first-request rule; without an answer no new board is contacted.

**Owner decision recorded: the legal review of provider terms was SKIPPED.** The owner accepted the risk of
DOU's automated-collection clause, Jobgether's machine-learning clause, Arbeitnow's non-commercial licence
and Remotive's third-party clause. Revisit if a provider objects.

Sources: PR #1175 and #1176 review rounds; `docs/architecture/2026-10-25-source-fetch-strategy.md`
(Owner decisions, Open questions).

---

## 343. Source-fetch tick: routinePages, tick-cycle retention, shared host budget (2026-10-30)

**Closed (2026-12-24).** PR #1211, #1681, #1683: Routine ticks are capped by routinePages with a spec, purgeClosedTickCycles deletes after 30 days, and board types carry hostRequestBudget with HOST_RATE_GAP integration specs.

From the PR #1189 reviews (SR-M-1, CR-M-1, SPEC-M-1). Three gaps that the tick unit leaves to later units.

**(i) A tick reads every page, not `routinePages`.** The strategy ADR says a tick reads the profile's
`routinePages` and a sweep reads all pages. Today the run context carries no page limit, so a tick reads
as many pages as the adapter allows. Before Arbeitnow (`routinePages: 1`) is registered, one unit must
pass the profile's `routinePages` into the run context and have adapters honour it. Owner: the Arbeitnow
adapter/registration unit. Verify: a spec runs a tick and a sweep against a fake adapter that serves
several pages; the tick requests `routinePages` pages and the sweep requests all.

**(ii) Tick cycles have no retention.** The tick opens up to 144 cycle rows a day (about 53,000 a year).
Decide which unit deletes or archives closed tick cycles and their keys (U2 or U4), and by what age.
Verify: after the retention job runs, closed tick cycles older than the chosen age are gone while sweep
cycles and runs still reference valid cycles.

**(iii) The per-host budget is not enforced.** Board types declare no `hostRate` today, so the shared
limit of 2 requests a minute per multi-board host (owner decision 11) has no effect until U11 declares it.
Until then boards are limited only by the per-source rules. Verify: a spec with two sources on one host
shows the second refused with `HOST_RATE_GAP` inside the gap; it fails today and passes after U11.

Sources: PR #1189 reviews; `docs/architecture/2026-10-25-source-fetch-strategy.md` (section 5, Owner
decision 11, unit U11).

## 344. pnpm-audit exceptions: the "build/dev-only" tier is asserted once, never re-checked (2026-10-31)

**Closed (2027-01-02).** Verified already fixed on `main`: scripts/devops/pnpm-audit-exceptions.json now holds exceptions: [] (the runbook shape with tier/reason/expires/verified/check is documented but no GHSA group is accepted); f440fb6f7d PR #1997 is titled 'no audit exceptions left'.

**Partly done (2026-12-24).** PR #1247, #1654: The audit exceptions file has the tier guard, reasons and an enforced expiry. **Left:** The remaining accepted groups in that file.

**Status 2026-11-03: (i) and (ii) RESOLVED** on branch chore/r5-4.6-pnpm-audit-tier-guard: `findTierViolations` in `check-pnpm-audit.mjs` now fails naming `module@version` when a build/dev-only group's module is installed without `dev: true` (lockfile path is an optional 4th argv, tests in `test-check-pnpm-audit.sh`); the minimatch reason now names `@stryker-mutator/core` and the `workbox-build` chain. **(iii) stays open** (recheck 2026-12-01).

From the PR #1195 security review (SR-M-1 and one LOW). Codebase Gardener run of 2026-10-31.

**(i) The tier is not enforced.** `check-pnpm-audit.mjs` matches an exception by GHSA id only. A group
whose `tier` says "build/dev-only" (today: minimatch GHSA-g3hv-75wg-m249, glob GHSA-3g3m-2fjr-6pw4) stays
accepted even if a later dependency puts that module on a production path, and the reason text goes stale
silently. Fix: for every group with a build/dev-only tier, the guard reads `pnpm-lock.yaml` and fails when
any installed version of a listed module lacks `dev: true`. Owner: DevOps (guard + its test in
`scripts/devops/tests/`). Verify: a fixture lockfile where one listed module is a production dependency
makes the guard exit non-zero naming the module; today it exits 0.

**(ii) Reason wording.** The minimatch group's reason names "lint/format tooling" for the 10.2.5 chains;
one chain is `@stryker-mutator/core`. The 5.1.9 chain reaches the PWA build through `workbox-build`, not
`vite-plugin-pwa` directly. Correct the text in the same change; the tier and the verdict are unaffected.

**(iii) Recheck.** Both exceptions carry a free-text recheck date of 2026-12-01; nothing expires them.
Verify: `pnpm audit` on that date — if `@lingui/cli`, `@nestjs/cli`, `workbox-build` or eslint ship on
minimatch >=11.0.1 / glob >=14.0.2, bump and delete the groups.

## 345. Source-fetch units U1b–U11: deferred LOW/MED findings not held in #342/#343 (2026-11-01)

**Partly done (2026-12-24).** PR #1250, #1686: The health-events triggers have their own DDL check, and HealthStateHelp and the other UI points exist. **Left:** BoardRef has no region; the UPDATED exclusion is still a Shortcut in source-health-weekly-report.cron.ts; the manifest keeps detailMode IN_LIST; validators are observed for single-page lists only (observeSinglePage).

**Open.** A sweep (2026-11-01) of the review threads of the merged source-fetch units beyond U1a/U6a
(#342) and the U3 tick gaps (#343) — U1b (#1179), U3 (#1186), U8b (#1199), U2 (#1200), U4 (#1205),
U5a (#1208), U7 (#1209), U11 (#1211), U6b (#1216). U1b's deferred items (`SPEC-L-1/2/3/5`) were all ADR
amendments that have since landed, and U6b deferred only per-page validator handling (its own A1, named
below). The remaining gaps, each by symbol/behaviour with a verification condition:

**(i) U4-D append-only triggers on an A-log table, not class B (U4 #1205; owner decision 2026-11-01).**
`job_source_health_events` is A-log (`crm_app` `SELECT`+`INSERT` only); the owner decided on 2026-11-01
it stays A-log and gets no retention `DELETE`, because class B carries a `crm_retention_owner`
`SELECT`+`DELETE` grant that contradicts append-only evidence. But the deploy catalog check's
append-only-trigger assertion is coded to fire on class-B tables, so U4 deferred declaring the trigger
names to U4-D "by promoting to class B" — now forbidden. U4-D must make that assertion cover an A-log
table without granting any `DELETE`. Owner: DevOps + security, go-live gated. Verify: on a scratch DB
built as `crm_app`, the deploy catalog check asserts the append-only triggers on
`job_source_health_events` while its grants stay `SELECT`+`INSERT` only (no `DELETE`/`TRUNCATE`).

**(ii) Health-metric fidelity limits accepted into merged behaviour (U2 #1200 CR-M-1 / SPEC-L-1/2/3;
read knowingly by U4 #1205).** Three run-metric semantics were accepted as-is and U4's detectors read
them: `envelope_fingerprint` is the union of field names over only the **first decoded response**, so
an optional or dynamic-id-keyed field shifts it with no real format change (a false `SCHEMA_DRIFT`) and
a shape change on page 2+ is invisible to the detector; `bytes_read` is the decoded UTF-8 length, not
wire bytes, so it diverges under compression (feeds `PAYLOAD_GROWTH`); `last_http_status` collapses
every 2xx to 200. Revisit when a detector needs higher fidelity. Verify: a detector-fidelity task adds a
spec showing `envelope_fingerprint` stable under optional/dynamic keys and sensitive to a page-2 shape
change, `bytes_read` reconciled against wire bytes under compression, and exact status preserved where a
consumer needs it.

**(iii) Discovery output carries no region (U8b #1199 CR-M-3).** `BoardRef` has no region field, so an
EU board token (`jobs.eu.lever.co`, `boards.eu.greenhouse.io`) is reported under the global board name.
Acceptable while discovery output is human-reviewed before it becomes a board line; add a `region` field
only if the discovery output is ever auto-ingested. Verify: once a `region` field exists, the discovery
query over a seeded EU-host record reports the region; today it reports the global name.

**(iv) Freshness `UPDATED` exclusion not wired (U5a #1208 SPEC-M-1).** The weekly freshness aggregate
(`weeklyAggregateSql`, its `fresh` CTE) does not apply the ADR section-9 `publishedAtMeaning: 'UPDATED'`
exclusion, because no manifest carries that field and no source is UPDATED today. When
`publishedAtMeaning` lands, UPDATED sources must be reported "not measurable" rather than a misleading
freshness figure. Verify: a seeded UPDATED source is reported "not measurable" in the weekly aggregate.

**(v) RESOLVED — Residual Russian comments in the notification module (U5a #1208).** The 932 Russian comment lines (measured; the original estimate was about 460) in
the notification module's non-spec source (the notification-registry services and controller, the email copy
module, the email cron/repository/outbox, the subject resolver and state service, and the test stub) are
translated to English, comments only; string literals and product copy are untouched. Verified by a Cyrillic
search over those sources (no line left) and an AST check that every changed line is a comment token. Spec
files in the module contain Russian text too; they were out of this item's scope and were not checked.

**(vi) SILENT threshold has no help affordance (U7 #1209 COPY-L-2).** The compact source list/detail on
the ADMIN source page surfaces no tooltip or help for the SILENT («Мовчить») threshold. When a
details/help affordance is added, surface the threshold there. Verify: the source page exposes the
SILENT threshold through a help/tooltip affordance.

**(vii) Greenhouse `requestsPerRun` vs the host budget when detail-on-demand lands (U11 #1211 SR-H-1b).**
Every board type sends one request a run today (`detailMode: 'IN_LIST'`), so `requestsPerRun: 1` is the
current ceiling. When U10 switches Greenhouse to `ON_DEMAND` (`detailPerRun: 5`), Greenhouse's
`requestsPerRun` must rise to cover list + detail and the per-host request budget must be revisited — a
5-request run does not fit a 2-a-minute budget, and `assertPolicy` fails loud on
`requestsPerRun > perMinute`. Owner: U10 / the owner. Verify: with Greenhouse `ON_DEMAND` and
`detailPerRun: 5`, `assertPolicy` passes only when `requestsPerRun` and the host budget are consistent.

**(viii) U6b per-page validators are future work (U6b #1216 SPEC-L-2, author A1).** Conditional
validators are stored and sent only by a fresh whole read of a single-page resource (`observeSinglePage`);
a source that grows to two pages is re-read in full and its validators dropped. A per-page conditional
design is deferred. Verify: a spec shows a multi-page source sending validators per page once the design
lands; today it sends none.

**(ix) Minor ADR wording (U3 #1186 SPEC-L-3).** The U3 sweep amendment says a recent run is skipped
within "one tick period plus a margin against cron jitter"; the implemented margin is one tick window
(pinned by the cron spec). A future docs pass should make the ADR wording exact. Verify: the ADR's
sweep-skip window matches the margin the cron spec asserts.

Sources: review threads / PR bodies of #1179, #1186, #1199, #1200, #1205, #1208, #1209, #1211, #1216;
`docs/architecture/2026-10-25-source-fetch-strategy.md` (2026-11-01 amendment, section 9, section 10,
sections U2/U4/U8b/U11).

Sources: PR #1195 reviews; `scripts/devops/pnpm-audit-runbook.md` Step 4.

## 346. Task 4.6 SR-H-2 (explicit `source_id` on `job_source_records`): follow-ups left after the merge (2026-11-02)

**Partly done (2026-12-24).** PR #1245, #1426, #1691: The coded sub-items are done, and owner-only reconcile is recorded in availability-reconcile-worker.ts. **Left:** Sub-items (iii) and (iv) below.

**Open (i, ii resolved 2026-11-03; v pinned, owner decision pending; iii, iv remain).** SR-H-2 (PR #1230, merged 2026-11-02) replaced the `(source_type, namespace)` guess with an
explicit `job_source_records.source_id` foreign key (`ON DELETE SET NULL`), a backfill, a fail-closed
resolver and `lockAndVerifyRecord` keyed on `source_id`. The three-axis review on the final head was
clean (security APPROVE, code APPROVE, spec PASS); what it carried out of scope, by symbol/behaviour with
a verification condition:

**(i) RESOLVED. The weekly source-health report attributed records by `(source_type, namespace)`
(SPEC-L-2).** In the `source-health-weekly-report` cron, `weeklyAggregateSql` joins `job_source_records`
to `job_sources` on the type and namespace pair, not on `source_id`, inside its freshness CTE. Where two
sources legitimately share the pair (non-inventory types such as `JSEARCH_API`; the inventory types are
unique once the SR-M-4 index is promoted), each source's freshness median and 90th percentile blend the
records of both. Health metric only, no availability effect. Fixed: the freshness CTE joins `job_source_records` on `source_id`; a NULL `source_id` is attributed to no source. Pinned by a `weeklyAggregateSql` unit fragment and a weekly-report integration spec (two `JSEARCH_API` sources sharing the pair, per-source p50/p90, a NULL-`source_id` record counted for neither). Original verify: a spec with two sources sharing
`(type, namespace)` and records of clearly different ages shows each source's p50 and p90 computed from
its own records, joined by `source_id`.

**(ii) RESOLVED (direct integration spec added: NULL `source_id` is refused with "does not belong"). `lockAndVerifyRecord` had no direct test for a record whose `source_id` is NULL (SR-LOW).**
Fail-closed rests on SQL NULL semantics plus the resolver's orphan test. Verify: a spec calls
`lockAndVerifyRecord` directly with a NULL-`source_id` record and expects the "does not belong" refusal.

**(iii) The promoted DDL header misdescribes the backfill tie-break (CR-LOW / SPEC-L-1).** The header of
`2026-11-02_job_source_records_source_id.sql` says the backfill picks the earliest `run.started_at`; the
statement orders by `run.started_at, run.id`. Doc-only, and the file is a deployed critical-path
migration: correct the comment only when the file is next edited for another reason. Verify: the header
text names both ordering keys.

**(iv) Residual NULL `source_id` is never healed.** Two classes stay NULL: records the previous image
created between the migration and the image swap (its writer did not stamp the column), and records whose
source was later deleted (`ON DELETE SET NULL`). The writer's `ON CONFLICT DO NOTHING` keeps an existing
row's `source_id` as it is, and the backfill ran once on prod with `UPDATE 0` (no pre-existing record was
linkable, which also holds for an empty table). The reconcile resolver treats NULL as "unknown source" and
no-ops the record, so this is inert while `JOB_AVAILABILITY_RECONCILE_ENABLED` is off. It is an owner
precondition for the flag flip, not a code change. Verify: before the flip, a read-only count of
`job_source_records` with `source_id IS NULL` against the total is taken and judged acceptable; if
material, add a heal path.

**(v) PINNED, behaviour unchanged (owner decision pending). A record listed by sibling sources on a non-inventory type is reconciled against its owner only
(introduced by SR-H-2 as a deterministic rule; before it the resolver picked an arbitrary source, the one
with the lowest `job_sources.id`).** The owner is the source that created the record (the writer stamps
`source_id` on the new row only). `reopenObservedRecord` and `expireWindowRecord` read only the owner's
runs, so if the owner stops listing a record that a sibling still lists, the record can expire or close
and stays that way while only the sibling lists it; it reopens only when the owner lists it again.
Availability correctness, fail-closed, not security.
Verify: a spec with two `JSEARCH_API` sources listing the same identity, where the owner then stops
listing it, pins the intended outcome (stay closed, or follow the sibling's runs).
Done: an inventory-counter integration spec, named as a pin of a deliberate rule, asserts the current outcome (closed by the owner's runs, not reopened by a sibling's later run).
Owner question: keep owner-only reconcile, or make reconcile follow sibling runs too?

Sources: PR #1230 review threads (security/code/spec, final head); prod deploy log of 2026-11-02 for the
`UPDATE 0` backfill result.

## 347. Task 4.6 dirty-work partition (S-P1/S-P2): unclaimed `AVAILABILITY:*` rows accumulate with the availability flag off (2026-11-03)

**Closed (2026-12-24).** PR #1333, #1683: 2026-11-03_job_dirty_work_partition_partial.sql is wired in deploy.yml and deploy-stack-on-vps.sh, and unclaimed availability work is purged after 14 days.

Found by: code review of the S-P2 producer fan-out (CR-M-1). Accepted trade-off of ADR
`2026-11-02-dirty-work-reason-partitioned-claim` (owner decision OD-2: write availability rows even while
the availability flag is off), recorded here because its cost is behavioural and unbounded.

Behaviour: after S-P2, every head advance of a source record and every canonical opportunity revision
writes an extra `job_dirty_work` row in the AVAILABILITY partition. While `JOB_AVAILABILITY_RECONCILE_ENABLED`
is off nobody claims them, and nothing prunes `job_dirty_work`. The match claim orders by `created_at`
and filters its partition afterwards, so it re-scans the oldest unclaimed availability rows on every
claim; cost per claim grows with the pile, for as long as the flag stays off (including the whole window
between the S-P2 deploy and the S-P3 exclusion removal).

Needed before the availability flag is turned on in production, or earlier if match claim latency rises:

1. a partition-aware partial index (the existing partial index only excludes `DETAIL_FETCH`), a manual-staged
   DDL promoted by the owner; and/or
   **STAGED: `manual-staged/2026-11-03_job_dirty_work_partition_partial.sql`, owner promotes.** Two
   partial indexes, `idx_job_dirty_work_pending_match` and `idx_job_dirty_work_pending_availability`,
   whose predicates are exactly `dirtyConsumerPredicate(<consumer>, reason, { inline: true })`; the claim
   in `dirtyWorkStatements.claim` now renders that conjunct with inline literals so a generic plan can use
   them. Verify: `job-dirty-work-partition-partial-ddl.integration.spec` (CI) EXPLAINs the real claim.
   That spec proves the new indexes are usable, not that the planner prefers them over
   `idx_job_dirty_work_pending_generic` (SPEC-L-1). After the owner promotes the file: compare
   `EXPLAIN (ANALYZE)` of the match claim with the generic index present, on a database holding an
   availability pile; if the match index is chosen, decide whether to drop
   `idx_job_dirty_work_pending_generic` (every extra index is write cost on this hot queue).
2. retention of unclaimed availability-partition rows past a horizon (an explicit, owner-reviewed rule,
   since the retention-guard spec forbids any deletion from this table by design).

Verify: with the availability flag off, the count of PENDING rows whose reason starts with `AVAILABILITY:`
grows by roughly one per head advance; compare `EXPLAIN (ANALYZE)` of the match claim with and without
those rows. Read-only on a scratch database only.

Sources: PR S-P2 review (CR-M-1); the ADR's "Growth while availability is off" consequence.

## 348. Task 4.6 S8g (detail-GONE closure): before-flip findings left for the ON_DEMAND flip (#10) (2026-11-03)

**Partly done (2026-12-24).** PR #1681: recordGone returns its outcome in runtime/detail-tail.ts. **Left:** The other sub-items wait for the first ON_DEMAND source (Greenhouse); the manifest keeps every source IN_LIST.

**Open.** S8g ships dark behind `JOB_DETAIL_GONE_CLOSURE_ENABLED` (default off) and a Greenhouse-only
contract list. Every gap below is inert until the Greenhouse `ON_DEMAND` flip (#10), because no source has a
detail adapter before it, and each belongs with that flip PR, which the owner gates.

**(i) U10's own GONE close stays live with the S8g flag off.** The U10 detail-tail port closes a record on a
GONE result without a tested adapter contract and without queueing the opportunity for the availability
consumer. With the S8g flag off the run worker keeps that U10 port. Needs an owner decision at the flip: stop
the U10 close so closure exists only behind the contract-gated path. The two paths also write a different
`board` in the `DETAIL_GONE` evidence: U10's close writes the bare namespace, the S8g closure writes the S8
board key `<source type>:<namespace>` that the inventory and window paths use; align U10 to the S8 key (or
remove its close) at the flip. Verify: with the flag off and a stub adapter returning GONE, no record is
closed; any `DETAIL_GONE` evidence present carries a `board` of the form `<source type>:<namespace>`.

**(ii) A posting listed but whose detail returns 404 can flap across runs.** The Greenhouse list and detail
are served from different caches and can disagree. **The same-run case is closed in S8g (SR-M-2):**
`createDetailGoneClosurePort` never closes a posting the same run listed; the row is failed retryable with
`DETAIL_GONE_LISTED_THIS_RUN`. What remains is cross-run precedence: a detail pass that does not list the
posting (a `DETAIL_ONLY` pass after a FOUND, or a run whose list omitted it) can still close a record that an
earlier run listed, and the next list run that shows it reopens it. Decide the intended precedence (list
evidence vs detail GONE) before the flip. Verify: a spec where list and detail disagree across two runs settles
on one state after two cycles.

**(iii) The closure queues opportunities without a `cycleId`.** The detail port carries no cycle; marked in
code as a shortcut to fix with #10. Verify: after the flip, rows queued by the closure carry the cycle that
produced the detail pass.

**(iv) `account()` scope-awareness.** The closure path never calls `endRun` or `account()`, but a detail-only run
does end through them (SR-M-1 of the U10 work, carried to the flip PR by its owner). Verify at the flip: a
DETAIL_ONLY ending leaves the list run's `consecutive_failures`, cooldown and stored validators unchanged.

**(v) A deleted or renamed board answers 404 for every posting (SR-M-1 of the S8g review).** Without a guard
the closure would close every wanted posting of that board (the only limit is the per-run detail cap), and the
reopen path cannot recover them because the list under the old board token fails too. **Partly closed in
S8g:** `createDetailGoneClosurePort` closes on GONE only when the same run observed another posting of the
same board alive (run membership in `job_run_records` from the list phase or an earlier FOUND detail; the
posting being closed never counts, and if the same run listed that posting the GONE is refused outright with
`DETAIL_GONE_LISTED_THIS_RUN`, see (ii)); otherwise the row is failed retryable with
`DETAIL_GONE_BOARD_UNCONFIRMED` and nothing closes, so a dead board exhausts its attempts and ends `FAILED`.
The proof is scoped by the run: a run belongs to one source and only its own handle writes its membership, so
a sibling source sharing the board's `(source type, namespace)` cannot vouch (CR-M-3, not a defect). Left for the flip: whether a `DETAIL_ONLY` pass (no list) should ever
close on GONE (today it closes only after a FOUND in the same pass), and whether to add the run-level stop
"every posting in a run is 404 → close none" on top. Verify: a spec where every posting 404s against a board
whose list also 404s or fails closes nothing (`detail-gone-closure.integration.spec` covers the list-died
case); re-check after the flip with the real Greenhouse adapter and the detail-pass cron.

**(vi) The tail report counts a refused GONE as gone (CR-M-1 of the S8g review).** `runDetailTail` increments
`gone` after `recordGone` returns, but the S8g port turns an uncontracted GONE into a poisoned failure and an
unconfirmed-board or listed-this-run GONE into a retryable failure, so `DetailTailReport.gone` over-counts and `failed` /
`retried` under-count. Fix in the SFS detail tail (owner of `runDetailTail`), e.g. let `recordGone` return
its outcome. Verify: a tail over one uncontracted GONE reports `gone: 0, failed: 1`.

Sources: S8g coder report; U10 Master hand-off message (freshness anchor and scope-aware `account()` ride with the flip); PR #1249 review (SR-M-1, CR-M-1, CR-L).

## 349. Task 6.1 SR-M-2: the triage-grant branch of queue visibility failed open between a revision bump and the recompute (2026-11-04) — decided and closed in code (SR-M-1, SR-M-2, SR-L-1); owner step remains

**Decision (owner, 2026-11-04): option 1, then the inputs version.** `job_opportunities` carries
`evaluated_revision`, `evaluation_verdict` (OPEN / EXCLUDED, the CLASSIFICATION and GLOBAL_RESTRICTIONS stages
only) and `evaluated_inputs_version` (`opportunityInputsVersion`: the digest of `MATCH_RULE_VERSION` and the sorted
values of the studio-wide KEYWORD exclusions, the only inputs those stages read besides the revision). All three
are NULL together (never evaluated) or set together. `installMatches` writes them in the transaction of the match
rows, including when there are no rows, and only for the opportunity's current revision. `loadRoster` reads
studio-wide exclusions with an empty roster too.

**Behaviour now.** A grant shows an opportunity only when it is not CLOSED/EXPIRED, was evaluated OPEN at its
current revision, and its recorded inputs version equals the live one (`JobQueueScopeService.resolve` puts it on
the TEAM scope). A revision bump, a studio-wide keyword exclusion change or a match rule deploy hides it at once,
before any recompute; never evaluated is hidden. `reconcileOnce` treats an OPEN/UNKNOWN opportunity whose recorded
revision or inputs version differs from the live one as unevaluated, under a `RECONCILE:EVAL:` lineage keyed on the
live inputs version, so a zero-row opportunity is re-enqueued after a rule or exclusion change, whatever the roster.
A per-senior stop-list does not hide it from the team (owner A1g). The LEAD branch is unchanged.

**Consequence.** `JobQueueScopeService` may be injected (Tasks 6.2, 6.3, 6.4).

**Closed limits.** (1) a studio-wide keyword exclusion no longer leaves a granted item visible until the queue
drains; (2) a rule-version bump no longer leaves a zero-row OPEN verdict in place; (3) an empty roster no longer
hides an exclusion written outside the hooked services from the sweep. Verify: the queue-scope integration spec's
SR-M-1 cases (keyword added after evaluation = 404 before any recompute; scope at another rule version = 404) and
the convergence spec's inputs-change case.

**Remaining known costs.** Any studio-wide keyword exclusion change and any deploy that changes the match rule
version hides EVERY granted opportunity until its recompute lands, at most 2,000 per 6-hour tick through the shared
MATCH queue, and only while `JOB_MATCH_RECONCILIATION_ENABLED` is on. Two keyword rows with the same value count
twice in the digest (a spare recompute, never a wrong answer). Per-senior inputs are deliberately outside the digest
(the LEAD branch checks them per row).

**Owner still has to do.** Promote the staged DDL `2026-11-04_job_opportunities_evaluation_verdict.sql`: before the
queue is exposed, and before `JOB_MATCH_RECONCILIATION_ENABLED` is true on a build carrying this code (with the flag
on and the columns absent, the sweep fails with 42703 every tick and matches stop being recomputed). After
promotion EVERY existing row is NULL, so every granted opportunity is hidden; OPEN and UNKNOWN rows stay NULL until
the sweep reaches them (`reconcileOnce` treats them as stale under the
`RECONCILE:EVAL:` reason, draining 2,000 per 6-hour tick through the shared MATCH queue); until then a grant keeps
them hidden. Read `SELECT count(*) FROM job_opportunities` before promoting, to size that backlog.

**Verify.** The sweep's backlog is every OPEN or UNKNOWN opportunity whose recorded revision differs from its
revision, or whose recorded inputs version differs from the LIVE digest (`opportunityInputsVersion` of the current
studio-wide exclusions). A non-NULL stale digest is part of it, so a count of NULL / revision-mismatch rows alone
reads 0 right after a keyword change or a rule deploy while the backlog is not drained. Count against the live
digest instead, with `$1` = the live digest (what `JobQueueScopeService.resolve` puts on a TEAM scope as
`inputsVersion`):

```sql
SELECT count(*) FROM job_opportunities
 WHERE availability IN ('OPEN', 'UNKNOWN')
   AND (evaluated_revision IS DISTINCT FROM revision OR evaluated_inputs_version IS DISTINCT FROM $1);
```

Do not use a digest-free fallback. Grouping by `evaluated_inputs_version` cannot tell the live digest from a stale
one: right after a keyword change or a rule deploy, every row still carries the one old digest, the
revision-mismatch count is 0, and the grouping looks drained while nothing is. Read the live digest first, then run
the count above. The count falls towards zero after promotion with the flag on, while the sweep drains the backlog.
The queue-scope integration spec's SR-M-1 / SR-M-2 cases assert the 404s.

Sources: PR #1253 review (SR-M-2, SR-M-4, SPEC-M-4, CR-M-3); PR #1255 security review (SR-M-1, SR-M-2, SR-L-1);
coder blocker analysis; owner decisions 2026-11-04.

## 350. Queue visibility: an opportunity evaluated OPEN before its posting's expiry stays visible after the expiry passes (2026-11-04)

**Closed (2026-12-24).** PR #1682: REPRESENTATIVE_EXPIRY_PASSED is used by the grant branch of queue-scope.ts and the sweep in reconciliation.ts, and an integration spec asserts the 404.

**Behaviour now.** Layer 1 classifies freshness against the clock at evaluation time, so a posting whose expiry
date is still ahead is evaluated OPEN. When that date passes, nothing changes the opportunity's revision, its
recorded inputs version or its availability, and those are all the triage-grant branch of queue visibility and the
match reconciliation sweep key on. The item stays OPEN and visible to a team holding a grant until something else
bumps the revision or the availability worker marks it EXPIRED. This predates PR #1255: the earlier per-row check
behaved the same.

**Candidate fixes.** (a) Record the earliest expiry the verdict relied on next to the evaluation record, and require
it to be in the future in the grant branch, so the predicate fails closed at the expiry. (b) Re-evaluate on a schedule:
have the sweep treat an OPEN opportunity whose expiry has passed since its evaluation as unevaluated.

**Verify.** Seed an opportunity evaluated OPEN at its current revision and the live inputs version, whose posting
expiry is in the past and whose availability is still OPEN; grant it to a team and call `assertVisible` with that
team's scope. Today it resolves (visible); after the fix it is a 404. Run this on a scratch DB or in an
integration spec only, never on the live `crm_db`: seeding writes rows.

Sources: PR #1255 spec review round 2.

## 351. Queue read service: generation publish cost grows with the opportunity table, and MP-13 is unmeasured at MP-07 size (2026-11-04)

**Behaviour now.** A first-page request that finds no servable generation publishes one: it ranks every listable
opportunity (a lateral aggregate over match rows, then a global sort) and keeps the top 5000 entries. Cost grows with
the number of listable opportunities, not with the retained 5000, and runs in the request path under the scope's
advisory lock. Measured before the merge with main: 50,000 opportunities, publish plus first page 3.3 s, unselective
page 83 ms, selective tab 164 ms (the budgets are assumptions; the plan names none). The same page and tally queries
also evaluate the per-row lateral joins over all retained entries on every page. The plan's MP-13 asks for
`EXPLAIN ANALYZE` of list, card and count on MP-07-sized data; no such run exists.

**Candidate fixes.** Pre-filter candidates before ranking (a bounded candidate window per scope, or a persisted
rank that the recompute maintains); publish from a background refresh instead of the request; narrow the lateral
joins to the page's rows after the keyset cut.

**Verify.** Run the MP-13 integration spec at MP-07 size on a scratch DB (never the live `crm_db`) and compare the
three numbers above; re-run after any candidate fix.

Sources: PR #1262 reviews (CR-M-1, SPEC-M-1, panel).

## 352. Queue cursor and generation policy: two low-severity gaps noted by the security review of Task 6.2 (2026-11-04)

**Closed (2026-12-24).** PR #1682: policySignature includes inputsVersion, and queue-cursor.ts answers JOB_QUEUE_REFRESH_REQUIRED (409) for a well-formed cursor whose MAC does not verify.

**Behaviour now.** (a) The generation policy signature, which binds a cursor to its generation, does not include the
studio-wide keyword-exclusion version. After a studio keyword change, an already served generation keeps its order
until it expires; visibility is re-checked on every read, so nothing leaks, only the order is stale on the
triage-grant path. (b) Rotating `SESSION_SECRET` makes every outstanding cursor fail the signature check and answer
400 malformed, not the 409 refresh-required a client knows how to recover from.

**Candidate fixes.** (a) Add the inputs version to the signature. (b) Key-id the cursor and accept the previous key
for one TTL, or map a signature failure on a well-formed cursor to refresh-required (weigh against the
tampering signal).

**Verify.** (a) Change a global keyword exclusion, then request page 2 with a cursor from before the change: today it
is served; after the fix it is a 409. (b) Sign a cursor with one secret, resolve with another: today 400. Scratch DB
or integration spec only.

Sources: PR #1262 security review (notes).

## 353. Queue suppression is only a row in the append-only action log, which the retention purge would remove (2026-11-04)

**Partly done (2026-12-24).** PR #1683: 2026-12-15_job_queue_purge_keep_suppressed.sql exists with specs. **Left:** check-prod-ddl-wiring.py lists it as deliberately not wired; the deploy wiring needs an owner decision.

**Behaviour now.** Suppressing an opportunity (ADMIN, `POST /job-queue/:id/suppress`) writes one `SUPPRESSED` row to
`job_queue_actions`, and every team read and write excludes an opportunity that carries such a row. Nothing else
records the suppression. The retention purge function for that log, shipped inert and not yet activated, deletes rows
of every kind after two years. When it is activated, a suppressed opportunity silently becomes visible again to every
team. The plan states that suppression records are kept for the contract term plus three years, which two years does
not satisfy. There is also no un-suppress route, so a suppression is otherwise permanent.

**Candidate fixes.** (a) Exclude `SUPPRESSED` rows from the purge function (a staged DDL change; promoting it is
owner-only). (b) Persist suppression in a table the purge never touches and read that instead of the log. Either way,
decide whether an un-suppress action is wanted.

**Verify.** On a scratch DB (never the live `crm_db`), seed a `SUPPRESSED` row older than the retention window, run the
purge function, then call `assertVisible` with a granted team's scope: today it resolves (visible); after the fix it
is a 404.

Sources: PR #1263 security review (SR-L-1) and panel review.

## 354. Extraction worker server: no request timeout, no concurrency cap, no close on a failed listen (2026-11-06)

**Closed (2027-01-02).** Verified already fixed on `main`: apps/api/src/extraction-worker/server.ts sets requestTimeout, connectionTimeout and the in-flight 503 cap (7393785131, PR #1704 'worker request limits'); its history after that is only the unrelated AI-stage removal (#2040).

**Partly done (2026-12-24).** PR #1704: requestTimeout and connectionTimeout are set in extraction-worker/server.ts, with specs. **Left:** The worker has no cap on requests in flight (503).

The worker's Fastify server (`buildExtractionWorker`) is created with no options, so `requestTimeout` and
`connectionTimeout` stay 0 and nothing caps concurrent requests. Only the collection worker shares the network, so a held-open
request needs a compromised peer. `startWorker` does not call `app.close()` when `listen` fails, but `proc.exit(1)` follows
at once, so nothing outlives it: low value, recorded to stop the question coming back.

**Candidate fixes.** (a) `Fastify({ requestTimeout: <call ceiling plus a margin> })`. (b) A small in-flight cap answering 503.
Skip the `app.close()` change unless start-up gains work that needs an orderly stop.

**Verify.** Open a connection to the worker, send half a request and hold it: today it stays open indefinitely; after the fix
it is closed at the ceiling.

Sources: PR #1273 security review (SR-L-2), plus the `startWorker` note in the same PR.

## 355. Model self-heal: candidates can starve and the state does not report it (2026-11-06)

**Closed (2026-12-24).** PR #1755: The probe start rotates daily, streaks go first, a failed probe retries the next day and MODEL_CANDIDATES_UNPROBED is logged; a spec checks that every candidate gets a probe slot over time.

Four gaps in the daily refresh, all of which lose probe slots rather than data, and nothing reports any of them:

- More than `MAX_BUSY_DEAD_ENTRIES` (50) family-matching blockers can hold out a healthy id: with 60 ids over 150 days the id is
  never probed while the held record stays at 50.
- An alive off-list id keeps a spare slot: with five listed entries and two new ids, the first promotes, the evicted entry takes
  the sixth slot on every day of a 30-day run, and the second new id gets no probes. It depends on listing order.
- A one-day 404 on a listed entry, while another survives, keeps it out for seven days. A spec pins this on purpose.
- More than `PROBE_CAP` unprobed off-list records lose the oldest at the `MAX_MODEL_RECORDS` cap, which restarts its count (the
  `shortcut:` comment on the constant).

**Candidate fixes.** A day-derived offset when scanning candidates; one next-day retry after a single 404; an event when a run
ends with eligible candidates it never probed.

**Verify.** Drive `refreshProvider` over a fake clock with a listing of 60 always-busy family ids plus one healthy id, placed
last, for 150 days: today the healthy id receives no probe; after a fix it does.

Sources: PR #1266 reviewers' session reports (CR3-L-3, SR3-L-1, SR3-L-2, CR3-L-1, SPEC3-L-1), round-4 notes. These ids are not on GitHub.

## 356. Route-state and managed-list edge cases under hostile or failing storage (2026-11-06)

**Closed (2026-12-24).** PR #1755: managed-models.ts refuses to write over an unreadable file, settleDays in state.ts drops impossible and future days, and the all-held and no-context cases have specs.

- A transient `unreadable` read (`EMFILE`, `EIO`) lets the managed-list writer overwrite the file and lose the other provider's
  list. It degrades to pinned ids with an event and heals at the next refresh.
- At the byte ceiling a refused `markSpent` is not held in memory, a refused `addTokens` undercounts, and `reserve` returns null,
  which stops hosted calls until the state shrinks. It needs a hostile or oversized state file.
- The `day` schema accepts impossible and far-future stamps (`9999-99-99`, `2999-01-01`), so a held model is never re-probed
  while listed. It needs write access to the `0600` file.
- Every listed id held: the start-up refresh has nothing to probe and fails with `NOTHING_SURVIVED`; the `AUTH` bit stays until a
  due re-probe. This fails closed and has no spec.
- A listed entry with no reported context can stay stamped forever: `geminiCandidates` needs a reported context at the floor, so
  its re-probe never comes due.
- Directory `fsync` failure is swallowed on every platform (pre-existing).
- `pickGroqModels` ranks by raw reported context, harmless while the family has two models.

**Candidate fixes.** Refuse the write on `unreadable`; validate `day` as a real date no later than tomorrow; add the all-held spec;
let a listed id with no reported context come due.

**Verify.** In `state.spec.ts` / `managed-models.spec.ts` style with a fake fs: make the read fail once with `EIO`, run a refresh
for one provider, and check the other provider's list is still in the file. Today it is gone. Load a state file with a `busyDead`
day of `2999-01-01`: today it is accepted.

Sources: PR #1266 reviewers' session reports (SR-L-1, SR-L-2, SR-L-21, SR-L-22, SR-L-23, SR-L-24, SPEC-L-10, CR3-L-2). These ids are not on GitHub.

## 357. `MIN_MANAGED_CONTEXT` is not tied to the local chunk size (2026-11-06)

**Closed (2026-12-24).** PR #1772: MIN_MANAGED_CONTEXT is gone; the floor is the route's own window (routeWindow in model-picks.ts and model-refresh.ts).

The ADR's guarantee is that every managed model fits every chunk. `MIN_MANAGED_CONTEXT` is a fixed 16 000 tokens, its `shortcut:`
comment waits on 5.4c-6, which has landed, and no code derives or checks the relation. Raising the local chunk size above what
16 000 tokens holds breaks the guarantee with no signal; the fit filter then moves such a chunk past that model at request time.

**Candidate fixes.** Assert the relation at router configuration time, or derive the floor from the local route's window.

**Verify.** Configure a local route whose window exceeds the floor: today the configuration is accepted with no event.

Sources: PR #1266 reviewers' session reports (SPEC-L-12, SPEC-M-3). These ids are not on GitHub.

## 358. Small-dose and budget accounting: low-severity gaps (2026-11-06)

**Closed (2027-01-02).** Verified already fixed on `main` during gardener Zone J audit.

**Partly done (2026-12-24).** PR #1381: The local route was removed by the hosted-only router: serialLocal and remoteQuote no longer exist, and localMs survives only in a spec as a withdrawn field, so those sub-items are moot. **Left:** I found no code that parks or blames a page that fails as the only candidate.

- `InMemoryModelBudget` has no local-time limit until MP-04 freezes one (`buildModelExtraction` derives the input ceiling; the
  time limit stays unset on purpose).
- A page failing as the only candidate is never blamed and never parks: it is retried every 24 h, one call a day.
- An abandoned call, or a structurer timeout during the hosted part, charges all elapsed time as `localMs`, the ADR's literal
  rule. This can end the budget early.
- An aborted call waiting in `serialLocal` is not woken; it is refused only after the request ahead finishes, up to one local
  timeout later.
- Only the router reports `localMs`; with the legacy `provider: local` the limit never fills.
- The `place` group's instruction asks for a quote on every value, but the schema has no `remoteQuote`. Harmless.

**Candidate fixes.** Pass the frozen limit at MP-04; split the charge by the part that was running; race the `serialLocal` wait
against the signal.

**Verify.** Abort a call queued behind a slow local request in a `router.spec.ts`-style test: today it settles only when the
slow request does; after the fix it settles at once.

Sources: PR #1271 reviewers' session reports (SR-L-1, SR-L-3, SR-L-4, CR-L-1, CR-L-3, CR-L-4, CR-L-5). These ids are not on GitHub.

## 359. CI runs neither the tests nor a mutation gate for `@crm/inference` (2026-11-06)

**Closed (2026-12-24).** PR #1424: The unit-test step in ci.yml and the mutation matrix both include @crm/inference.

The unit step of `ci.yml` filters `@crm/shared`, `@crm/api`, `@crm/web` and `@crm/landing`, and the Mutation Gate matrix lists
`@crm/shared`, `@crm/api` and `@crm/web`. Typecheck and lint do cover `@crm/inference`, so the whole router and its specs can
break on a PR with every check green.

**Candidate fixes.** Add `--filter @crm/inference` to the unit step and the package to the matrix. DevOps zone.

**Verify.** `grep -n 'crm/inference' .github/workflows/ci.yml` shows the package in the test step and the matrix; a PR with a
failing inference spec turns the required check red.

Sources: PR #1266 spec review (SPEC-L-13), restated on PR #1273.

## 360. `mutation-gate.mjs` is a false green on Windows (2026-11-06)

**Closed (2026-12-24).** PR #1308: isEntryPoint in mutation-gate.mjs compares through pathToFileURL and has a Windows branch.

The script's main guard compares `import.meta.url` with `` `file://${process.argv[1]}` ``. On Windows these are `file:///C:/...` and
`C:\...`, never equal, so the main function never runs and the process exits 0 with no report. CI on Linux is unaffected; a local
Windows run reads as a pass.

**Candidate fixes.** Compare through `url.pathToFileURL(process.argv[1]).href`. DevOps zone.

**Verify.** On Windows run the script against a package and check that the JSON report exists. Today none is written and the exit
code is 0. A sharper check (added 2026-11-09): on a branch with a known surviving mutant, `pnpm mutation:changed` on Windows passes,
while the same branch under WSL/Linux fails.

**Until fixed:** the changed-lines mutation gate (`pnpm mutation:changed`) must be run under WSL/Linux; a Windows result is not
evidence.

Sources: PR #1273 notes; confirmed by reading the guard.

## 361. Extraction worker env: stale key name, and two refusals the runbook does not state (2026-11-06)

**Closed (2026-11-18).** PR #1410 (the stale `ROUTER_API_KEY` name was already gone from both
files; the runbook now states the empty-key `ROUTER_ENV` refusal and the `validateEnv` refusal of a
shared env file, and documents `OPENROUTER_API_KEY` — the same empty-key refusal in the worker, but
no member of `WORKER_ONLY_ENV_KEYS`, so the separation check must not count it as a leak). Reopen if
the Verify check below fails.

- `.env.example` still carries `ROUTER_API_KEY=`, and the `docs/runbooks/extraction-worker.md` separation check greps for that
  name, while the code reads `GEMINI_API_KEY` and `GROQ_API_KEY`. So the check cannot see the real keys in the API's env.
- An empty `GEMINI_API_KEY=` or `GROQ_API_KEY=` fails `extractionWorkerEnvSchema` (`z.string().min(1).optional()`), so the whole
  worker refuses to start with `ROUTER_ENV`. An absent key only drops that route.
- The API's `validateEnv` refuses non-empty `WORKER_ONLY_ENV_KEYS`. The runbook says the worker has its own `0600` env file but
  not that a shared file would stop the API.

**Candidate fixes.** (DevOps zone) replace the stale name in `.env.example` and the check. Add both refusals to the runbook.

**Verify.** `grep -nw ROUTER_API_KEY .env.example docs/runbooks/extraction-worker.md` finds nothing; the runbook names `ROUTER_ENV` and
the API's refusal.

Sources: PR #1275 review and notes.

## 362. W-ops: compose guard limits and env-file separation (2026-11-06)

**Closed (2026-12-24).** PR #1672: check-extraction-worker-compose.mjs prefixes equal basenames with an index and prints docker's full stderr, with a test; the env-file separation is accepted.

- Env-file separation stays unchecked by a machine: resolved compose inlines env files, so it cannot tell where a key came from.
  Accepted and recorded in the runbook.
- `scripts/devops/check-extraction-worker-compose.mjs` can collide on a basename and truncates stderr. Neither shows today, since
  it is called with fixed, distinct files.
- The guard needs `docker compose` on the CI runner.
- Merging W-ops recreates `api` once at the next deploy, as it joins the new network. Informational, stated in the PR body.

**Candidate fixes.** Compare full paths and keep the whole stderr, if the guard gains a caller with arbitrary files.

**Verify.** Call the guard with two files of the same basename in different directories: today their results collide.

Sources: PR #1274 security review (SR-M-1, accepted) and council notes.

## 363. Weaker pins: `validateEnv` Stryker survivors, and dynamic `import()` past the boundary pin (2026-11-06)

**Closed (2026-12-24).** PR #1704, #1711: The boundary pattern covers import( and require(, start.spec.ts observes heal.record, and env.boundary.spec.ts covers the env.ts survivors.

- **Possible surviving mutants in `validateEnv`.** The only source is a coder's working note in a session transcript (the
  `FRONTEND_URL` block, plus the `local` and `openrouter` literals); the PR body claims zero survivors on the new code. So this is
  unconfirmed, and pre-existing if real.
- **The boundary pin reads static imports only.** `extraction-boundary.spec.ts` matches `from '...extraction-worker/...'` clauses, so
  a dynamic `import()` or `require()` passes. None exists in `apps/api/src`, and the key-name scan is a second layer; the reviewer
  accepted it with no finding.
- `heal.record` in `start.ts` has no dedicated test.

**Candidate fixes.** Run Stryker on `apps/api/src/config/env.ts` and close what survives; extend the pin's pattern to `import(` and
`require(`.

**Verify.** The Stryker JSON report for `env.ts` names its survivors. Add a dynamic `import()` of a worker module in a scratch
checkout: today the boundary spec stays green.

Sources: PR #1275 review and notes; session transcript for the survivors.

## 364. `xml-limits.spec.ts` wall-clock bound flakes under pre-push load (2026-11-06)

**Closed (2026-12-24).** PR #1480: xml-limits.spec.ts measures CPU time (cpuMs) instead of wall clock.

The 2 MiB run of processing instructions test asserts `elapsedMs` below `MAX_XML_WALL_CLOCK_MS * 4` (1000 ms). During one WSL pre-push
run it measured 1064 ms and failed the push; another push of the same code in the same session and a retry both passed. Nothing in
the parser changed, so this reads as load on the machine, not a limit breach, but that is one observation and not a measurement.

**Candidate fixes.** Assert the deadline the parser enforces rather than elapsed wall clock, or run the timed cases in isolation.

**Verify.** Run `xml-limits.spec.ts` repeatedly while the full API suite runs alongside and count failures of that case.

Source: WSL pre-push log for PR #1278.

## 365. The list-wrapped Gemini 404 is correct by code only, and the real error shape is unverified (2026-11-06)

**Partly done (2026-12-24).** PR #1755: gemini.fixtures.ts has a list-wrapped 404 fixture. **Left:** The Gemini 404 and per-day 429 shapes are still marked UNVERIFIED; a real error body is needed.

`errorJson` unwraps list bodies. A list-wrapped 403 has a fixture; a list-wrapped 404 does not. No real Gemini error body has been
observed yet, so the shape both rest on is an assumption until a live key is used.

**Candidate fixes.** Add the 404 fixture, and capture real bodies in the 5.4c-5 smoke.

**Verify.** `classified-chat.spec.ts` has a list-wrapped 404 case, and the 5.4c-5 smoke notes record the observed body shape.

Source: architect report for PR #1278.

## 366. What the first caller of `prepareCycle` (task 5.5b) must honour (2026-11-06)

**Closed (2027-01-02).** Verified already fixed on `main`: ef805d7cfa (PR #2040) removed buildModelExtraction and prepareCycle together with the HTML model stage and its message says 'Closes backlog: 366, 367'; git grep prepareCycle at HEAD finds only docs and the backlog entry, so the first caller the entry governs no longer exists.

Task 5.4c-4 builds the seam and leaves the call site to 5.5b, so four obligations have no caller to enforce them yet.

- **`prepareCycle` can block for about 10 minutes.** The worst case is 4 preflight timeouts, the backoff and the bounded health
  writes, with no abort signal; `finish()` can add up to 30 s more. Call it where that wait is acceptable, or add a deadline.
- **`finish()` must run in a `finally`.** Without it the cycle loses its counters, its hosted evidence and the reply's `health`
  codes. The next finished cycle repairs the flags; the counts stay lost.
- **The run's database role needs write grants on both tables.** Privilege class A gives `crm_collector` nothing on
  `job_model_route_daily` and `job_model_health_flags`. Under that role every health write is refused and absorbed as
  `MODEL_HEALTH_WRITE_FAILED`, so the signal goes quiet without failing anything. Move the tables to class C if the run uses it, and
  re-run the grants after the staged DDL.
- **A refused worker secret looks like a dead model.** It costs the full backoff and raises `MODEL_UNREACHABLE`. The failed attempt
  logs its HTTP status; there is no separate flag.

The first caller also inherits the open write-ordering gap of item 367.

**Verify.** The 5.5b call site wraps its work in `try` / `finally` with `finish()`, and an integration test writes both tables under
the role the run uses.

Source: reviews of PR #1277.

## 367. A model-health write queued for a pool connection can run after the wait ended (2026-11-07)

**Closed (2027-01-02).** Verified already fixed on `main`: Same PR #2040 removed the model-health flag store: createModelHealth, raiseFlag and MODEL_HEALTH_WRITE_FAILED have zero hits in apps/api/src at HEAD (job_model_health_flags remains only in the DDL spec pending the separate drop PR), so the late-write ordering harm the entry describes has no subject. (database.service Pool still sets no connectionTimeoutMillis - noted, no longer this item's fix.).

The pool built in `DatabaseService` sets neither `connectionTimeoutMillis` nor `query_timeout`. The server-side
`statement_timeout` of the model-health store starts only once a connection is checked out, and `boundedWrite` stops
waiting without cancelling. So on a saturated pool a health write can sit in the queue past the client wait, the cycle
logs `MODEL_HEALTH_WRITE_FAILED`, and the write commits later.

The harm is ordering: a late `clearFlag` landing after the next cycle's `raiseFlag` clears a live flag until that flag's
next write. Counters are unaffected beyond a late increment. No caller exists until task 5.5b, so nothing can hit this
today.

**Fix options.** A connection timeout on the shared pool (touches every query in the API, so it needs its own review), or
a small dedicated pool for the health store.

**Verify.** Saturate the pool in an integration test and assert that a health write whose wait ended never commits
afterwards. Drive it through the handler from `createModelHealth`: the store has no client wait of its own, because
`boundedWrite` sits in that handler. A direct store write can only reject by a pool checkout timeout, which exists once
one of the fixes above lands.

Source: review panel and security review of PR #1277.

---

## 368. Finance reads load whole `transactions` into memory (2026-11-07, human-planned)

`getAdminBalance`, `getSeniorBalance` and `getTotalEarned` in `BalanceService`, `TransactionsService.findAll`, and
`SummaryService.getSummary` with `computeDropAggregate` load all matching rows and aggregate in JS. `computeDropAggregate`
is O(drops × transactions). Cost grows with total history, on every balance or summary read.

**Why not automatic.** The aggregates carry money rules (ledger terms, holding and debt formulas), so moving them to SQL
needs a characterization suite first and a security review.

**Verify.** Log the query's row count for a summary read on a database with years of history, or read the query in each
function for a missing `where` or aggregate.

Source: gardener audit 2026-11-07.

## 369. Missing indexes on finance and membership tables (2026-11-07, human-planned)

**Closed (2027-01-02).** Verified already fixed on `main`: `2026-12-25_finance_read_indexes.sql:51` creates `idx_payout_requests_senior_id` with `to_regclass` `IF NOT EXISTS` and lock-bounded statements (PR #1938, `533b58c589`).

**Partly done (2026-12-25).** PR #1691: The membership indexes exist in 2026-12-15_membership_indexes.sql. **Left:**
`payout_requests.senior_id` has no index, and `transactions.payout_request_id` has only a partial one for
`PAYOUT_CONFIRMED` rows, so the other lookups by payout request scan the table (CR-L-1 of #1895).

`payout_requests.senior_id` has no index, so the owner filter in `findPayoutRequests` is a sequential scan (CR-M-1 on
PR #1284). `team_members` and `project_members` have only a primary key on `id`, and they are filtered by team, project and
user. `transactions` already has many partial and unique indexes, so check it query by query before adding more.

**Fix.** An additive migration through the normal path, with a security review. Take the column list from `EXPLAIN` on
real queries.

**Verify.** `SELECT indexname FROM pg_indexes WHERE tablename = 'payout_requests'` lists no index on `senior_id`.

Source: gardener audit 2026-11-07, code review of PR #1284.

## 370. Quadratic and per-row loops outside finance (2026-11-07, human-planned)

**Closed (2026-12-24).** PR #1690, #1698: Team mapping uses indexTeamProjects, interviews.service.ts updates in one batched UPDATE ... FROM (VALUES ...), and no seniorIds.includes is left in projects.

`teams.findAll` calls `mapTeam` per team over the full project list that `fetchAllProjects` returned, so the work is
O(teams × projects). Projects use `seniorIds.includes` inside a loop. The interview move runs one update per row.

**Verify.** Read the three call paths, or count queries for one call in an integration test.

Source: gardener audit 2026-11-07, review panel of PR #1285.

## 371. Controller defense in depth: `ParseUUIDPipe` and `@Roles` (2026-11-07)

**Closed (2027-01-02).** Verified already fixed on `main`: ParseUUIDPipe is on the route params (pending-settlement.controller.ts:116 and the contracts controllers, aa2497d8bb PR #1926); Zod .uuid() strictness no longer has the raw-Param gap the entry named.

**Partly done (2026-12-24).** The teams controller uses ParseUUIDPipe on every id. **Left:** Id params in transactions.controller.ts, balance.controller.ts and pending-settlement.controller.ts still have no ParseUUIDPipe.

Some finance and team routes check the role only in the controller or service body, and some id params lack
`ParseUUIDPipe`. The audit's three "RBAC hole" candidates were checked and are **not** holes: each has an assert. The
remaining cost is that a malformed id reaches Postgres and returns a 500 instead of a 400.

**Verify.** Send a non-UUID id to such a route and observe the status.

Source: gardener audit 2026-11-07.

## 372. Mutation job runs three legs on every push to `main` (2026-11-07)

**Closed (2027-01-02).** Verified already fixed on `main`: ci.yml 'Resolve run scope' sets GATE=false outside pull_request with the comment 'The gate is PR-only ... (backlog 372)' (lines ~1941-1952), so a push to main no longer sets up Stryker.

The mutation job in `ci.yml` runs its package legs on a push to `main`, where the changed-file set is already merged and
reviewed. This adds minutes to each post-merge run.

**Verify.** `gh run list --branch main --workflow ci.yml`, then read the mutation job duration.

Source: gardener audit 2026-11-07.

## 373. Russian error text remains in resumes and contact (2026-11-07)

**Closed (2027-01-02).** Verified already fixed on `main`: check-no-russian-letters.mjs scans all of apps/api/src (EXCLUDED_DIRS ['assets','test'], EXCLUDED_FILES the funnel lexicon, fixtures, seeds, specs) and 0e9d39d712 (PR #1946) made the job-sourcing error messages English; the remaining Cyrillic in dou.provider.ts is Ukrainian in comments, which the rule allows.

**Partly done (2026-12-24).** PR #1354, #1764: contact and resumes left EXCLUDED_DIRS in check-no-russian-letters.mjs. **Left:** contracts and job-sourcing are still excluded, and Russian messages remain in the job-sourcing service, controller and collector.

API error fallbacks must be English, but `ContactService`, `ResumesController` and `ResumeAiService` still throw or return
Russian messages. `EXCLUDED_DIRS` in `check-no-russian-letters.mjs` keeps `contact`, `resumes`, `contracts` and
`job-sourcing` out of the guard that would catch it. Move them to error codes, then shrink the list as a ratchet. These
messages may reach users, so the fix needs catalog strings in `uk` and `en`.

**Verify.** Grep for Cyrillic on `Exception(` and `message:` lines in those modules, and read `EXCLUDED_DIRS`.

Source: gardener audit 2026-11-07.

## 374. `AuthModule` `forwardRef` and repeated `ScheduleModule.forRoot` (2026-11-07)

**Closed (2027-01-02).** Verified already fixed on `main`: auth.module.ts has no forwardRef and ScheduleModule.forRoot() appears only in app.module.ts:81 with the comment 'The ONLY ScheduleModule.forRoot() in the api (backlog 374)', pinned by app.module.container.spec.ts:308 (843b3a8677 PR #1932).

**Partly done (2026-12-24).** PR #1694: AppModule has the only ScheduleModule.forRoot(). **Left:** AuthModule still imports forwardRef(() => UsersModule).

`AuthModule` depends on a `forwardRef` cycle, and `ScheduleModule.forRoot` is registered in more than one module. Neither
fails today. Both make the module graph harder to change.

**Verify.** Grep `forwardRef` in `AuthModule` and `ScheduleModule.forRoot` across `apps/api/src`.

Source: gardener audit 2026-11-07.

## 375. `toUsd` has three diverged copies, and two safe merges remain (2026-11-07)

**Partly done (2026-12-24).** One toUsd is left (finance/constants.ts). **Left:** parseInlineBold exists in both contract-pdf-render.util.ts and tos-pdf.service.ts; isZodErrorCode exists in both shared zod-errors.ts and web axios-utils.ts.

The three web `toUsd` copies (`amount-currency-input`, `user-dialog/validation`, `finance/constants`) have different
bodies, so merging them changes behaviour for at least one caller and needs a choice of the correct version. It is money.

`parseInlineBold` in the contract and ToS PDF code differs only by a comment, and `isZodErrorCode` in the API filter differs
from the shared and web copies only by a type annotation. Those two can merge without a behaviour change.

**Verify.** Grep the three symbols and diff the bodies.

Source: gardener audit 2026-11-07, review panel of PR #1285.

## 376. `DocumentsListSection` still sorts with `DEFAULT_LOCALE` (2026-11-07)

**Closed (2026-12-24).** PR #1328: DocumentsListSection sorts with useLocale(), with tests.

The TODO next to `sortDocuments` waits for a `useLocale()` hook, and that hook now exists in `apps/web/app/lib/i18n.ts`.
So `en` viewers still get `uk` collation with no remaining reason.

**Verify.** Read the TODO, then grep `export function useLocale`.

Source: gardener audit 2026-11-07.

## 377. Comments and messages that name removed things (2026-11-07)

**Partly done (2026-12-24).** CLAUDE-coder is gone from check-no-skip-hooks.yml, and e2e-watchdog.yml is removed. **Left:** Stale names remain: pm-snippets in pre-agent-dispatch-isolation.sh, pm-brief in documents and finance comments, PaymentChannelService in payout.ts and others, juniorCanViewLegend in users-access.service.ts, pm-state.json in scripts/pm.

These mention agents, files or functions that no longer exist: the refusal message in `pre-agent-dispatch-isolation.sh`
(pm snippets), `post-edit-write-coder-progress.sh`, `check-no-skip-hooks.yml` (CLAUDE-coder), `e2e-watchdog.yml`,
`labels-sync.yml`, `invoices.service.ts` (pm brief), `payout.ts` (`PaymentChannelService`), `users-access.service.ts`
(`juniorCanViewLegend`), `scripts/pm/wakeup-prompts` (`pm-state.json`). Hooks and workflows need their own zone owner, so
this is not one edit.

**Verify.** Grep each name in the file, then grep the same name for a definition.

Source: gardener audit 2026-11-07.

## 378. Unpin `ubuntu-24.04` after a Playwright bump (2026-11-07)

PR #1281 pinned the `e2e` and `lighthouse` jobs to `ubuntu-24.04`, because Playwright 1.59 cannot install chromium on the
image `ubuntu-latest` moved to. When bumping Playwright: confirm that the new version installs there, unpin, add the
runner image to the browser cache key (CR-M-3 on #1281), and fix the stale wording in `install-playwright-system-deps.sh`
(CR-L-1 on #1281).

**Verify.** Grep `ubuntu-24.04` in `.github/workflows`, and read the resolved Playwright version in `pnpm-lock.yaml`.

Source: PR #1281.

## 379. Gardener giants list is stale (2026-11-07, human-planned)

**Closed (2026-12-24).** PR #1641, #1861: company-account.service.ts is gone, users.service.ts and payout-settlement.service.ts are under 800 lines, and codebase-gardener.md records the owner's decision that the gardener splits giants itself.

The gardener prompt names `transactions.service.ts`, `schema.ts` and `users.service.ts` as giants to leave for a person.
`transactions.service.ts` is now under the 800-line limit, and `schema.ts` is a barrel over `database/schema/`.
`users.service.ts` is still over. Nineteen production files in total exceed the limit. Most are the job-sourcing and resume
clusters, deliberately left until after rollout. The ones outside those clusters need a seam chosen by a person
(`decomposing-large-code`), because they sit on finance and RBAC paths: `company-account.service.ts`,
`payout-settlement.service.ts`, `users.service.ts`. `generate-privilege-sql.ts` is outside the clusters too.

**Verify.** List tracked `.ts` and `.tsx` files over 800 lines, excluding specs and generated files.

Source: gardener audit 2026-11-07, review panel of PR #1285.

## 380. Invite and notification mailer warn lines are not pinned against the provider body (2026-11-07)

**Closed (2027-01-02).** Verified already fixed on `main`: The header of 2026-09-12_notification_emails.sql now names mailer-retry.util.ts instead of the removed file (56cecbd2a0, PR #1983 'comments name what exists now').

**Partly done (2026-12-24).** PR #1704: Specs of both mailers assert that a leaked address does not reach the output, and safeErrorReason lives in mailer-retry.util.ts. **Left:** The header of 2026-09-12_notification_emails.sql still names the invite mailer as the home of safeErrorReason.

`ContactService` has a spec that fails if the raw Resend error reaches a log or telemetry sink. The invite mailer and
`NotificationEmailCron` assertions use a message with no body or a substring match, so reverting either to the raw message
stays green. Add a body that quotes an address, and assert `not.toContain` on it. The header comment in the manual migration
for `notification_emails` also still names the invite mailer as the home of `safeErrorReason`, which is cosmetic.

**Verify.** Replace `safeErrorReason(err)` with `err.message` in either mailer, run its spec, and observe that it stays green.

Source: security review of PR #1287.

## 381. Queue infinite scroll: open focus, motion and screen-reader gaps (2026-11-07)

**Partly done (2026-12-24).** PR #1686: The status region is always mounted, focus is parked after a retry of the first load, and the spinner has motion-reduce:animate-none. **Left:** The list foot shrinking on retry is not shown fixed, and no real screen-reader pass is recorded.

**Re-checked 2026-11-09 against `main` after #1276 merged (`ec03d6fb`).** Two bullets of the first
version were closed inside #1276 before it merged and are removed from the list:

- CR-L-3 of #1276 (refresh-required retry drops focus to `body`) — closed: `JobQueueList` now hands
  focus to the restart button (`refreshFoot`) when the foot had focus and focus fell to `body`.
- CR-L-8 of #1276 (`focusFrom` left pending) — closed: `focusFrom` no longer exists; the new-row
  focus effect is keyed on the append and fires only when the append added rows (`added > 0`).

**Symptoms (still open).**

- The queue's first-load retry button unmounts on click and parks focus nowhere, so focus falls to `body`; only the team-list retry parks it on the list body (CR-L-11 of #1276).
- After a successful first-load retry, focus lands on a generic wrapper (QA-L-3 of #1272). That wrapper may be read with the stale error text, because focus moves before the re-render (UX-L-11 of #1272).
- `aria-busy` sits on the status skeleton, which is removed rather than updated, so the loading line is probably never announced (UX-L-10 of #1272).
- The foot shrinks 24 px when a retry starts, and `scrollTop` clamps (UX-L-2 of #1276).
- The shared `Skeleton` keeps pulsing under `prefers-reduced-motion` on every screen (UX-L-4 of #1276). Candidate fix: `motion-reduce:animate-none` on `Skeleton`.
- No real screen-reader pass of infinite scroll has been done. The owner decision of 2026-11-07 brings back an always-visible button if such a pass finds a problem.

**Candidate fixes.** Park focus on the list (or the loaded first row) after a first-load retry; keep one status region mounted and change only its text; `motion-reduce:animate-none` on `Skeleton`.

**Verify.** On `/job-queue`, fail the first load, click «Спробувати ще раз», and read `document.activeElement` after the list renders (today it is `body`). `JobQueueList` still puts `aria-busy` on the `job-queue-loading` block, which is removed rather than updated. Run with reduced motion and inspect the `Skeleton` animation. Do a VoiceOver or NVDA pass through a whole append.

Sources: PR #1272 and PR #1276 reviews.

## 382. Queue list: deferred design and copy items from the Task 7.2 reviews (2026-11-07)

**Partly done (2026-12-24).** PR #1302, #1376, #1686: The row decision is recorded in docs/design/vacancy-queue.md, and the filter label has a title. **Left:** ADMIN scope indicator, filter bottom sheet below 560 px, footer divider or scroll fade, generic source icon on the row, and the shell and copy points.

**Symptoms.**

- ADMIN has no indicator or control for the studio scope, so rows appear with no statement of whose they are (QA-L-2, SPEC-L-2 of #1272).
- Filters stay a popover at every width; the spec's bottom sheet below 560 px is not built (SPEC-M-2 of #1272). The owner decision of 2026-11-07 keeps the popover and returns to this after QA at 320 px.
- The filters footer has no divider or background above it (suggestion: `border-t pt-3`), and the list has no scroll fade, so a half-cut row is the only cue that more rows follow.
- The source on a row is only an icon with an `aria-label`, with no visible name. The icon is generic rather than the spec's 20 px source chip (SPEC-L-3 of #1272).
- The source `aria-label` has a double colon, «Джерело: Hacker News: Who is hiring», and a truncating filter checkbox label has no `title`.
- Optional copy: a hidden-tab empty state that says how a vacancy gets hidden (COPY-L-3 of #1272). The en "stop-listed" is slightly jargon (COPY-L-6 of #1272). COPY-L-4 of #1272 asked for no action and is recorded here so it is not re-raised.
- The sidebar label «Черга зовнішніх вакан…» clips without an ellipsis, the search placeholder clips at 320 px, and the brand link is under 44 px at 320 and 375 px. This is shell work (UX-L-6 of #1276).
- Row fidelity: `JobQueueRow` lacks matched tokens in the **hit** style and also-seen source names (the remainder of the owner carve-out on #1276; the seniority and chips half of SPEC-M-1 of #1272 is in PR #1283). Decide at the start of Task 7.3 to build or to drop them from the spec. In the same edit, fix the spec's `totalAlsoSeenOnCount`, because the schema field is `alsoSeenOnCount`.
- **Decided at Task 7.3 (PR #1302):** matched tokens in the amber **hit** style are NOT shown on the queue row; #1302 changes `docs/design/vacancy-queue.md` §4.3 to say so (until it merges, §4.3 on main still asks for amber hit tokens). Also-seen sources stay a count only on the row (`alsoSeenOnCount`); the card shows the list of source names. The row-fidelity bullet above is closed by this decision once #1302 merges.
- QA never exercised HR with real row data, because the seed gave HR an empty list.

**Candidate fixes.** Each item stands alone. The row decision is the only one tied to a task.

**Verify.** Open `/job-queue` as ADMIN and as HR with seeded grants at 320 px and 1440 px, and read each item above on screen.

Sources: PR #1272 and PR #1276 reviews.

## 383. Queue row and senior filter: gaps from the 7.2c and 7.2d follow-ups (2026-11-07)

**Closed (2027-01-02).** Verified already fixed on `main`: `runtime/recompute-inputs.ts:721` writes `seniority = ${opportunitySeniority(result)}::job_seniority` for every evaluated opportunity (`1268059901`, PR #1923), and the remaining bullets of the entry are conditional or recorded as accepted.

**Symptoms.**

- `job_opportunities.seniority` has no writer, so the row's seniority badge stays hidden until one exists. The owner chose a separate task for the writer.
- At content width 720 px and above, `@min-[720px]:order-first` shows age above counts while DOM and screen-reader order stays counts then age. Accepted as LOW: the facts are independent, the row is one button, and keyboard order is unaffected.
- The senior filter picker lists 200 seniors alphabetically, so a senior past the cap cannot be picked. An id already in the URL still filters.

**Candidate fixes.** Add a writer in the ingestion path. Move to a searched picker if a real team or studio can exceed the cap.

**Verify.** `SELECT count(*) FROM job_opportunities WHERE seniority IS NOT NULL` returns 0 until a writer exists. Compare the largest senior count per team and per studio against the cap.

Sources: PR #1282 and PR #1283.

## 384. Local tooling on Windows: gates that do not run, or run differently (2026-11-07)

**Partly done (2026-12-24).** PR #1308, #1729: isGitWorktree is fixed, maxWorkers replaces poolOptions, the pre-push hook pins Node 22, builds the route tree and runs the catalog gate, and mutation-gate.mjs resolves node.exe on Windows. **Left:** @crm/api specs from a Windows checkout are not shown to work; the leftover crm-ux1276 containers can only be checked on the machine.

**Symptoms.**

- `@crm/api` specs do not work on Windows, so any push touching `apps/api` cannot pass the pre-push hook from a Windows checkout. The working route is a WSL clone.
- `mutation-gate.mjs` on Windows: the false green is item 360. With a preload around it, the Node pin also fails with `could not start /c/nvm4w/nodejs/node: spawn /c/nvm4w/nodejs/node ENOENT`.
- Bash's default `node` here is v25.4.0, against the Node 22 pin.
- `isGitWorktree` in the web Vitest config returns false when the main checkout has no `node_modules`, so a t3 worktree gets `testTimeout` 15000 instead of 30000 and no fork limit. This also forced a 60 s timeout on `test-quality-rules.spec.ts`, whose comment still says "under CPU load" (SPEC-L-2 of #1276).
- `poolOptions.forks.maxForks` in that config may be ignored by Vitest 4 (unverified).
- A worktree without the generated, gitignored `routeTree.gen.ts` fails the pre-push typecheck with misleading errors: TS2307 on `./routeTree.gen`, and TS7053 in `login.tsx`. Every fresh worktree hits it; the workaround today is one `vite build` of `@crm/web` (the router plugin writes the file) before `@crm/web typecheck` or the pre-push hook.
- The pre-push hook does not run the catalog gate, so a text edit passes the hook and then fails CI with `Run 'pnpm i18n:extract' and commit the updated .po catalogs`.
- WSL load average stays near 27 while the CPU is 92% idle, so load average is not a usable signal on this VM. Cause unproven.
- A haiku coder died three times on this repo with "the context refilled too quickly after compaction". Sonnet completed the same work.
- After a Docker restart, containers named `crm-ux1276` may remain from a wedged daemon.

**Candidate fixes.** Resolve `isGitWorktree` from `git rev-parse --git-common-dir`. Generate the route tree before typecheck. Add `i18n:extract` plus a diff check to the hook, scoped to diffs that touch visible text.

**Verify.** From a t3 worktree, print the resolved `testTimeout`. Delete `routeTree.gen.ts` and run the hook. Run `docker ps -a --filter name=crm-ux1276`.

Sources: PR #1272, PR #1276 and PR #1283 push logs.

## 385. Web and API specs that fail under load but pass alone (2026-11-07)

**Partly done (2026-12-24).** PR #1350, #1480: The cascade-impact-panel and xml-limits specs are fixed, and the container spec timeout is raised. **Left:** The other listed web finance specs and the JobQueueRow spec are not shown fixed; this needs runs under load.

**Symptoms.** Each of these failed during a full run on a loaded machine and passes alone. No branch involved touched them:

- Web finance specs, with `findBy*` or element-not-found timeouts: `cascade-impact-panel` (including CP-24 with 4 workers), `paid-salary-amount-edit`, `PaySalaryDialog.paid-amount`, `DropFinancePage`, `TransactionRow.settle-senior`, `AdminEditTransactionDialog.followups`, `CreateTransactionDialog.sections`, `SettleSeniorPayoutDialog`.
- `JobQueueRow` spec, `renders title, company and source as one button that opens the card`, in Windows runs. Cause unproven.
- `app.module.container.spec.ts`: `Hook timed out in 270000ms` under pre-push load (seen again during the Phase 7 pushes). `xml-limits.spec.ts` is item 364.

**Candidate fixes.** Raise `findBy*` timeouts only where a cause is shown.

**Verify.** `VITEST_MAX_WORKERS=4 pnpm --filter @crm/web test` five times on a loaded machine, then list which of these fail.

Sources: pre-push logs of PR #1276, PR #1282 and PR #1283.

## 386. Native scrollbars render white in the dark theme (2026-11-07)

**Closed (2026-12-24).** PR #1726: The .dark rule in apps/web/app/styles/globals.css sets color-scheme: dark.

**Symptoms.** On Windows Chromium, native scrollbars are white on dark pages. The `.dark` rule does not set `color-scheme: dark`. This is app-wide and not caused by the job queue, whose scroller only exposes it.

**Candidate fixes.** Set `color-scheme: dark` in the `.dark` rule.

**Verify.** On any page, read `getComputedStyle(document.documentElement).colorScheme`. It is `normal` while this is open.

Sources: PR #1276 design review, UX-L-9.

## 387. Zone-of-write hook treated T3 worktrees as the main checkout — closed (2026-11-09)

**Recorded so it is not re-raised.** `pre:edit-write:zone-of-write` used to match agent worktrees by
the `/.claude/worktrees/` path string, so a T3 Code worktree (`.t3/worktrees/<name>`) was judged to be
the main checkout and child agents there needed the `.claude/.allow-direct-edits` escape hatch. PR
#1297 (`37d999f5`) replaced the string match with a linked-worktree check (`git-dir` under
`<git-common-dir>/worktrees/`), which covers T3 worktrees.

**Verify.** From a T3 worktree without `.claude/.allow-direct-edits`, an edit under `apps/web/**` is
allowed, and the same edit from the main checkout is refused. Reopen if either fails.

Sources: Phase 7 child-agent sessions; PR #1297.

## 388. «Показано перших {max} сеньйорів» ignores the uk plural (COPY-L-2, 2026-11-09)

**Closed (2026-12-24).** PR #1686: The uk catalog entry has the plural forms one, few, many and other for the maximum.

**Symptoms.** The senior filter's cap note is a fixed genitive plural, so a `{max}` value that needs
another form reads wrong in uk. The cap is `JOB_QUEUE_SENIOR_OPTIONS_MAX` (200 today, which happens
to take «сеньйорів»), so it shows only if the cap changes — but the string is a template and must not
depend on that.

**Candidate fixes.** An ICU plural with `one / few / many / other`, the way `SENIOR_COUNT` in the
same component already does it; mirror in en.

**Verify.** `grep -n "Показано перших" packages/shared/src/i18n/locales/uk/messages.po` shows a
`plural` message. Today it shows a plain one.

Sources: copy review of PR #1282, COPY-L-2.

## 389. Senior filter: same-named teams merge into one group (CR-L-1 of #1282, 2026-11-09)

**Closed (2026-12-24).** PR #1674: The senior picker groups by teamId, with 'no-team' as the fallback key.

**Symptoms.** The ADMIN senior picker groups options by `teamName` (a `Map` keyed by the name) and
renders each group with its heading as the React key. Two different teams with the same name are
shown as one group, with both teams' seniors under one heading; a team whose name equals the no-team
label collides with the no-team group on the React key.

**Candidate fixes.** Return the team id in `jobQueueSeniorOptionsResponseSchema` items; group and key
by it; keep the name for display.

**Verify.** Seed two teams with one name, each with a senior; open the filter as ADMIN. Today one
heading lists both seniors.

Sources: PR #1282 code review, CR-L-1.

## 390. `jobQueueSeniorOptionsResponseSchema` doc-comment promises more than the schema enforces (2026-11-09)

**Closed (2026-12-24).** PR #1674: The comment on jobQueueSeniorOptionsResponseSchema is reworded, and teamId is in the schema.

**Symptoms.** The doc-comment says `teamName` is "which team the picker groups them under" and that a
`null` team name occurs only for a senior "which only the STUDIO scope can list". The schema it
documents accepts `teamName: null` for any scope (nothing ties `null` to STUDIO), and it carries a
team **name**, not a team identity, so it cannot say "which team" when two teams share a name (item
389). A reader trusting the comment assumes both guarantees.

**Candidate fixes.** Reword the comment to what the schema guarantees, or make the schema carry what
the comment promises (a team id; a scope-aware refinement if `null` must be STUDIO-only).

**Verify.** Read the comment above `jobQueueSeniorOptionsResponseSchema` and compare it with the item
shape. Closed when the two agree.

Sources: PR #1282 review notes.

## 391. `job-run-worker.spec`: heartbeat timing flake (CR-M-2, 2026-11-09)

**Closed (2026-12-24).** PR #1680: The heartbeat case uses fake timers.

**Symptoms.** The case "a heartbeat that finds the run fenced closes the context" (block "the deadline
and the heartbeat (SR-M-18)") relies on a wall-clock `setTimeout` race between the adapter's wait and
the worker's heartbeat interval. Under load the heartbeat can land after the adapter's request, so
the run ends with an outcome other than `FAILED / RUN_FENCED`.

**Candidate fixes.** Drive the heartbeat with fake timers, or make the test adapter wait on a promise
the heartbeat stub resolves instead of on wall time.

**Verify.** Run that case 50 times under CPU load; any outcome other than `RUN_FENCED` shows the flake
is alive.

Sources: code review CR-M-2 during the Phase 7 pushes.

## 392. Nested turbo `lingui compile` times out inside `@crm/landing` typecheck under load (2026-11-09)

**Closed (2026-12-24).** PR #1463: The landing typecheck script runs tsc-rs --noEmit, and the turbo typecheck task depends on ^build and //#i18n:compile.

**Symptoms.** The `@crm/landing` `typecheck` script first runs `turbo run build --filter=@crm/shared`,
whose build includes `lingui compile`. Inside an outer turbo run under load that nested build times
out and fails the landing typecheck, though nothing in landing changed.

**Candidate fixes.** Express the shared build as a turbo `dependsOn` of landing's `typecheck` instead
of a nested turbo call.

**Verify.** `grep '"typecheck"' apps/landing/package.json` still shows the nested `turbo run build`;
run the root `typecheck` with other suites running and watch for the timeout.

Sources: Phase 7 pre-push logs.

## 393. Job-queue filter panel: layout and control gaps that predate Phase 7 (2026-11-09)

**Partly done (2026-12-24).** PR #1364: The senior group is first in the filter popover. **Left:** The Source group still lists every jobSourceTypeSchema option, and the popover in JobQueueFilters.tsx has no header or close button.

**Symptoms.**

- The senior group sits about 1500 px down the panel, below every other group, so it is effectively
  hidden.
- The Source group lists all 31 source types, including ones that never produced a vacancy.
- The group order follows no stated rule.
- The filter popover has no header and no close button; closing relies on outside click or Escape.

**Candidate fixes.** Fix the group order in `docs/design/vacancy-queue.md`; list only sources with
vacancies (or collapse them); add a header with a close button. Design Tier 2.

**Verify.** Open the `/job-queue` filters at 1440 px and 320 px; measure the senior group's offset and
count the Source options.

Sources: Phase 7 QA passes on PR #1282.

## 394. Stale `ci-failed` labels stay on PRs after checks turn green (2026-11-09)

**Closed (2026-12-24).** PR #1652: One ci_failed_label job both adds and removes ci-failed.

**Symptoms.** On #1282 the label stayed on after the checks turned green and was removed by hand.
Agents read the label as a live failure. Three CI jobs add `ci-failed` on failure (`quality`,
`integration`, `mutation`), but only `quality` removes it, on its own success. A failure in
`integration` or `mutation` is therefore cleared only by a later green `quality` run, never by the
failing job's own recovery, and the label can be stale whenever `quality` has already finished. The
exact sequence on #1282 is not confirmed.

**Candidate fixes.** Remove the label in one place that runs after every labelling job and sees all
their results. DevOps zone.

**Verify.** Push a red commit, then a green one, to a test PR; `gh pr view <n> --json labels` still
shows `ci-failed` while this is open.

Sources: PR #1282.

## 395. `nest --watch` restart storm in a dev session (2026-11-09)

**Symptoms.** During one dev session the API under `nest --watch` restarted about 77 times without
matching edits, so the stack spent most of the session restarting. Cause unproven (candidates:
generated files or worktree writes inside the watched tree).

**Candidate fixes.** Find which paths trigger restarts and exclude them from the watcher.

**Verify.** Run the API in watch mode (through `scripts/devops/dev-ttl.sh`, scratch database) for an
hour with no edits and count the restart lines in its log; more than zero keeps this open.

Sources: Phase 7 manual-QA sessions.

## 396. Task 7.3b: the card API lacks fields the design requires (SPEC-M-2 of #1302, 2026-11-09)

**Closed (2026-12-24).** PR #1313, #1337: jobQueueCardResponseSchema has lastSeenAt, stackKeywords, matchEvidence, availability, team, engagementForm, salary, noMatchReason and the submitted names on duplicates.

**Symptoms.** The card response (`/job-queue/:id`, `jobQueueCardResponseSchema`) does not return:
terms / engagement form with the salary flag, senior availability, the «Чому збіг» evidence, ADMIN
team headings, last-seen, the own-team duplicate line, and the full vacancy stack.
`docs/design/vacancy-queue.md` §5.1, §5.2, §5.6 and §5.8 require them, so the 7.3 card renders
without them.

**Also: zero-match vs triage is not distinguishable.** The queue derives `eligibility` as `LEAD`
only when the matched count (stop-listed seniors excluded) is above zero, otherwise `TRIAGE`. So a
vacancy whose every matched senior is stop-listed, and a vacancy that matched nobody, both arrive as
`TRIAGE`; the web tells them apart only by `stopListedSeniorCount`, and a true "matched nobody"
state has no field of its own. Decide in 7.3b whether the card/row needs an explicit reason.

**Status.** A separate follow-up task, **owner accepted the recommendation (A2): do it right after
Task 7.4.** Cross-zone (api ↔ shared ↔ web): `opus` and full review.

**Verify.** Compare the keys of `jobQueueCardResponseSchema` with the fields named in those design
sections; each missing key is an open part of this item. For the eligibility part: a vacancy with
only stop-listed matches and one with no matches return the same `eligibility` value.

Sources: PR #1302 spec review, SPEC-M-2; PR #1302 fix round 3 (QA-MED-1).

## 397. Toast close button: English aria-label in the uk UI, 42×42 at 320 (PR #1306 reviews, 2026-11-10)

**Closed (2026-12-24).** PR #1726: sonner.tsx sets closeButtonAriaLabel and a 44 px hit area on mobile for every toast.

**Symptoms.** The sonner close button on every toast is named "Close toast" in the `uk` UI (sonner default, app-wide).
At 320 px it measures 42×42, under the 44 px target (QA-LOW-2 of the #1306 round-4 manual QA). The job-queue toasts
already use a transparent 44 px hit area (`JOB_QUEUE_TOAST`); the rest of the app does not.

**Status.** Out of the 7.4 scope (app-wide `Toaster` in `apps/web/app/components/ui/sonner.tsx`). Coder, light track.

**Verify.** In the `uk` locale, every toast close button has a Ukrainian accessible name and a ≥ 44×44 hit area at 320 px.

Sources: PR #1306 manual QA rounds 2 and 4.

## 398. Vacancy card: the named «Подано · <time> · <name>» line wraps at 320 (PR #1306 design review round 2, 2026-11-10)

**Symptoms.** At 320 px the same-team submitted line of a senior block wraps onto a second line. Not counted as a finding
in the design review; the layout stays intact.

**Status.** Candidate polish for Task 7.3b or the next card change. ui-ux-designer decides wrap vs truncation.

**Verify.** Screenshot at 320 of a senior submitted by the own team with a long name: one line, or an accepted wrap.

Sources: PR #1306 design review 5837449312.

## 399. Dark theme: native scrollbars render light (PR #1306 design review round 2, 2026-11-10)

**Closed (2026-12-24).** Duplicate. PR #1726: Same defect as item 386 (native scrollbars in the dark theme); fixed by color-scheme: dark in globals.css.

**Symptoms.** Scroll containers (the card dialog, the queue list) show the browser's light native scrollbar on the dark
theme. `color-scheme: dark` (or a scrollbar token) is not set on the root.

**Status.** App-wide, ui-ux-designer + Coder, light track.

**Verify.** In Chromium on the dark theme, the card dialog's scrollbar is dark.

Sources: PR #1306 design review 5837449312.

## 400. Agent isolation: junctions into another checkout, and panel reviewers writing into the shared checkout (2026-11-10)

**Closed (2027-01-02).** PR #2078: hardened `READONLY-WRITE` guard (`cross_agent_blast_analyzer.py`) against globs, `cd -`, `GIT_DIR`/`GIT_WORK_TREE`, `env -C`, `~+`, and git writer flags.

**Partly done (2026-12-24).** PR #1660: pre-bash-cross-agent-blast.sh has the JUNCTION-FOREIGN and WORKTREE-JUNCTION predicates, with tests. **Left:** A reviewer's write into the shared checkout is not caught mechanically.

**Symptoms.** (a) A read-only panel reviewer created a worktree under `/tmp`, linked it to another agent's `node_modules`
with `mklink /J` junctions, then ran `git worktree remove --force`, which deleted through the junctions every tracked file
of `packages/shared/**` in that other checkout. `pre:bash:cross-agent-blast` did not refuse `mklink /J` nor a remove of a
worktree whose tree contains junctions to a foreign path. (b) Another panel reviewer wrote a file into the shared checkout
it was told to read only (PR #1308 round 3).

**Status.** DevOps (`.claude/hooks/**`). Read `hook-gates.md` first.

**Verify.** A hook test: `mklink /J` from a scratch path into a foreign worktree is refused; `git worktree remove --force` on a
tree that holds a junction is refused. A shared-checkout write by a reviewer is caught (for example by a `git status`
diff before and after the review, reported by Master).

Sources: PR #1306 panel round (nemotron, distrusted); PR #1308 round 3 (or:flint, distrusted).

## 401. Vacancy card: focus after «Оновити картку» and after «Не записувати» on a stale card (QA-LOW-1 of #1306 r4, 2026-11-10)

**Closed (2026-12-24).** PR #1686: The 'backlog 401' block in JobQueueActions.test.tsx checks that all three actions keep focus in the card.

**Symptoms.** After «Оновити картку», and after «Не записувати» on a card that went stale, focus lands on `<body>`
instead of a control in the card. Keyboard users lose their place. Also from the CR round-4 notes: focus drops to the
page when «Так, записати все одно» turns disabled on a foreign stale (same path as a plain submit).

**Status.** Coder, with Task 7.3b or as a light-track fix. A11y, so it is not cut.

**Verify.** A rendered `JobQueueCard` test: after each of the three actions, `document.activeElement` is inside the dialog.

Sources: PR #1306 manual QA round 4 (QA-LOW-1); code review 5841414216 (private notes).

## 402. Vacancy card: the Escape guard counts every pending write app-wide (CR round-4 note on #1306, 2026-11-10)

**Closed (2027-01-02).** Verified already fixed on `main`: Fixed by 5075deb45c fix(job-sourcing): quiet sources, volume check, resume keywords (backlog 366, 402, 572, 585) (#2007), 2026-12-27. JobQueueCard.tsx:296 now useIsMutating({ mutationKey: QUEUE_WRITE_KEY }) > 0 (['job-queue-write']), so unrelated app-wide mutations no longer block Escape.

**Symptoms.** The card blocks Escape while `useIsMutating()` is non-zero. The count is app-wide, so an unrelated pending
mutation elsewhere also blocks closing the card.

**Status.** Coder, light track: scope the count with a `mutationKey` filter for the job-queue writes.

**Verify.** A test: an unrelated pending mutation does not block Escape; a job-queue write does.

Sources: code review 5841414216 (private notes).

## 403. CI: a stale `ci-failed` label is never removed by a later passing mutation job (2026-11-10)

**Closed (2026-12-24).** PR #1652: The `ci_failed_label` job in `ci.yml` is the only owner of the `ci-failed` label and needs the quality, integration and mutation summary jobs.

**Symptoms.** A failing mutation or integration job sets `ci-failed` on the PR. A later green run of the same job does
not remove it; only the quality job clears it. On #1306 the label stayed after every check was green (auto-merge was not
blocked).

**Status.** DevOps (`.github/workflows/**`).

**Verify.** On a test PR: a failing mutation job sets the label; the next passing run of that job removes it.

Sources: PR #1306 merge.

## 404. API log: `JobSourcingCronService: collection window: claim failed (RangeError)` (2026-11-10)

**Closed (2026-12-24).** PR #1681: A closed cycle raises `NoOpenCycleError` and `runCollectionWindow` logs it as a normal end; covered in `collection-window.spec.ts` and `job-run-ledger.window.integration.spec.ts`.

**Symptoms.** The API log on the WSL QA stack carries `JobSourcingCronService: collection window: claim failed` with a
`RangeError` while the cron claims a collection window. Seen during the #1306 live reviews; impact on collection not yet
measured.

**Status.** Coder, `superpowers:systematic-debugging` first (no red command, no hypotheses).

**Verify.** Run the API on a scratch database through one cron window; the log has no `claim failed` line.

Sources: PR #1306 manual QA / design review live stacks.

## 405. Two reporting test failures on `origin/main` under WSL (DevOps report, 2026-11-10)

**Symptoms.** While working on PR #1308, DevOps saw two tests of the reporting module fail on `origin/main` in WSL. They pass
in CI, so the failure is environment-dependent (timezone or locale suspected, not verified).

**Status.** Coder; capture the test names and the failure text on the first run.

**Verify.** `pnpm --filter @crm/api test -- report` in WSL with an empty `DATABASE_URL`: zero failures.

Sources: PR #1308 DevOps report.

## 406. Teams: JUNIOR add-to-team check loads every project with members (gardener 2026-11-14)

**Closed (2026-12-24).** PR #1690: `assertJuniorHasNoActiveProject` in `team-membership.util.ts` does one bounded `project_members` lookup with `leftAt IS NULL` and keeps the code `JUNIOR_ALREADY_ON_ANOTHER_PROJECT`.

**Symptoms.** In `team-membership.util.ts`, adding a JUNIOR to a team calls `deps.fetchAllProjects()` and scans every
project's member list in JS to answer one question: does this user have an active project membership. Work grows with
projects × members (a growing table) for a single-user check. Related to 370 (the `teams.findAll` load-all), but a
separate call site.

**Status.** Human-planned (RBAC path: the JUNIOR active-project rule must keep its exact meaning, `leftAt IS NULL`).
Replace with one `EXISTS` query on `project_members` for `userId` with `leftAt IS NULL`; keep the error code
`JUNIOR_ALREADY_ON_ANOTHER_PROJECT`.

**Verify.** The team-membership unit tests still pass, and the JUNIOR branch issues one bounded query instead of
calling `fetchAllProjects`.

Sources: gardener 2026-11-14 complexity scan.

## 407. Invoices: project names resolved one `findFirst` per linked project (gardener 2026-11-14)

**Closed (2026-12-24).** PR #1713: `resolveProjectNames` in `invoice-project-names.util.ts` reads all names with one `findMany` and `inArray`; both services use it and it has unit tests.

**Symptoms.** `InvoiceCreationService` resolves `projectNames` with an awaited `projects.findFirst` per distinct
`projectId` of the linked incomes; `InvoicesService` has the same per-row `findFirst` in a loop. N+1 on the invoice
path; N is bounded by the linked incomes of one invoice, and a code comment already calls it tolerated.

**Status.** Low priority (finance path, so security-reviewer on the fix). The PDF body does not render `projectNames`
(`buildDescription` in `invoice-pdf-render.util.ts` keeps it only for audit and logging), so a batched
`inArray(projects.id, ids)` query does not touch the signed PDF; keep the first-seen order for the log line anyway.

**Verify.** A unit test asserts one projects query per invoice build and the same `projectNames` array as before.

Sources: gardener 2026-11-14 complexity scan.

## 408. Team-member insert: one row per call, spread across services (gardener 2026-11-14)

**Closed (2026-12-24).** PR #1690: `addTeamMembers` in `team-members-write.util.ts` is the only writer that inserts `teamMembers` outside specs and the seed.

**Symptoms.** `insert(teamMembers).values({ teamId, userId })` runs one row per awaited call inside loops in
`TeamsService.createTeam`, `TeamsService.createDropTeam`, `RejoinTeamService` and `UserCreationService`; single-row
inserts also sit in the `TeamsService` senior rotation and senior assignment paths, `team-membership.util.ts` and
`team-reconcile.service.ts`. Bounded (a team has few members), so not a hot path; the cost is duplicated
membership-write logic, not latency.

**Status.** Low priority. A shared "add members" helper with one multi-row insert is a dedup candidate; the specs that
mock `insert` for these services change with it (count them before starting).

**Verify.** `git grep -n "insert(teamMembers)" -- apps/api/src ':!*.spec.ts'` lists only the shared helper.

Sources: gardener 2026-11-14 complexity scan.

## 428. Hooks: an inline `python3 -c` body past 32 KB refuses every Bash call on Windows (2026-11-11)

**Closed (2026-12-24).** PR #1317: The analyzer lives in `.claude/hooks/lib/cross_agent_blast_analyzer.py` and runs as a file; `check-hook-inline-python-size.py` and its test cap inline bodies.

**Symptoms.** After `pre:bash:cross-agent-blast` grew its analyzer, every Bash call in a Windows session whose checkout was on
`origin/main` was refused with `INTERNAL ERROR: the analyzer did not run (rc=126)`, even `echo ok`. Windows caps a whole
command line at 32767 characters; the analyzer was passed as one `-c` argument, so `python3.exe` never launched, and the
fail-closed branch turned that into a refusal of everything. Linux CI has a far higher limit, so the guard tests stayed green.
Agents on older checkouts were unaffected, which is why it surfaced only for the orchestrator.

**Status.** DevOps, branch `fix/cross-agent-blast-windows-argmax`: the analyzer runs from a file under `.claude/hooks/lib/`,
and a guard test caps the size of any inline `-c` body of a hook.

**Verify.** On Windows Git Bash, with the checkout on `main`: `echo ok` runs, and a broadcast-kill payload fed to the hook
still exits 2. On Linux CI the size guard fails when an inline `-c` body of any hook exceeds its cap.

Sources: Master session 2026-11-11 (vacancy-sourcing Phase 7).

## 429. Mutation gate under WSL: `SourceBudgetPanel` AC7 test times out at concurrency 4 (2026-11-11)

**Symptoms.** The `@crm/web` dry run of `scripts/devops/mutation-gate.mjs --changed` in WSL failed in the initial test run with
`SourceBudgetPanel (AC7) still names the source and its trigger while it is broken — Hook timed out in 10000ms` at
`MUTATION_CONCURRENCY=4`. The same job in CI passed on the same head; at concurrency 2 the WSL run is green. The same family as
the load-dependent flake recorded for the CP-28 / CP-29 cases above.

**Status.** Coder (web tests): the test's setup hook must not depend on machine load (no real timers in the hook body, or a
longer hook timeout scoped to this file with a written reason).

**Verify.** Three WSL dry runs of the web mutation gate in a row at `MUTATION_CONCURRENCY=4` without a hook timeout.

Sources: PR #1312 mutation run.

## 430. Windows pre-push: API suite fails for environment reasons, pushes go through WSL (2026-11-11)

**Symptoms.** On the owner's Windows machine the pre-push hook's `@crm/api` test run fails on cases that pass in WSL and in CI,
so feature branches of the vacancy-sourcing epic were pushed from WSL worktrees fed by `git bundle`. The failing cases were not
captured.

**Status.** DevOps: capture the failing test names and error text on the first Windows run, then decide between fixing the
cases and documenting WSL as the supported push host.

**Verify.** `DATABASE_URL= git push` from Windows Git Bash of a feature branch that changes `apps/api` (so the pre-push run
includes the `@crm/api` suite) completes with that suite green.

Sources: vacancy-sourcing Phase 7 pushes (branches changing `apps/api`).

## 431. WSL: a fresh clone hangs on a credential prompt during `git fetch` / `git push` (2026-11-11)

**Closed (2026-12-24).** PR #1646: `docs/runbooks/wsl-git-push.md` documents the push from WSL with `GIT_TERMINAL_PROMPT=0`, a worktree of the configured clone and the bundle hand-off.

**Symptoms.** A new clone inside WSL without the owner's configured credential helper waits forever for a username on HTTPS
fetch or push, which reads as a hung agent. Working around it needs `GIT_TERMINAL_PROMPT=0` (fail fast) and worktrees of the
one WSL clone that has a helper configured.

**Status.** DevOps: document the WSL push recipe in a runbook (`docs/runbooks/`), with `GIT_TERMINAL_PROMPT=0` and the
bundle hand-off. Do not print or copy the helper's value.

**Verify.** Following the runbook from a fresh WSL shell pushes a branch without any interactive prompt.

Sources: vacancy-sourcing Phase 7 pushes.

## 432. `JobSuggestionDialog` still renders Russian visible strings (2026-11-11)

**Closed (2026-12-24).** Obsolete. PR #1431: `JobSuggestionDialog.tsx`, the component the item is about, was deleted by #1431.

**Symptoms.** The job-sourcing suggestion dialog (`JobSuggestionDialog`) shows hard-coded Russian text, not Lingui macros with
`uk` source and `en`, so the dialog does not follow the UI locale.

**Status.** Coder: migrate the module's visible strings to Lingui (`uk` + `en`); copy-reviewer per language.

**Verify.** The Lingui `no-unlocalized-strings` lint covers the dialog's file with no exemption and passes (the
`check-no-russian-letters` script scans `apps/api` and the catalogs, not `apps/web`); the dialog renders fully in `uk` and in
`en`.

Sources: vacancy-sourcing Phase 7 reviews.

## 411. `noMatchReason` has no real-DB case for another team's TRIAGE / LEAD rows (2026-11-11)

**Closed (2026-12-24).** PR #1682: `job-queue.service.integration.spec.ts` has the two asked cases: TRIAGE and LEAD of a senior in team B answer `NO_MATCH` to the HR of team A.

**Symptoms.** The job-queue card's `noMatchReason` for an HR actor counts only the actor's own team's match rows. Today that is
pinned only by a unit spec on the SQL text, not by an integration case on a real database. A regression in the team scoping
would let another team's TRIAGE or LEAD row change what HR sees, and no real-DB test would fail.

**Status.** Coder: add one case to the job-queue service integration spec. A senior who belongs only to team B gets a TRIAGE
match row (and, in a second case, a LEAD row) on an opportunity; HR of team A must still get `NO_MATCH`. Scratch DB only.

**Verify.** The integration spec has such a case, it runs on a scratch database (non-zero case count), and it fails when the
team predicate is removed from the `noMatchReason` stats.

Sources: PR #1313 security review round 2 (SR2-L-1).

## 412. Quota bar: a meter's `resetsAt` is not shown (2026-11-11)

**Closed (2026-12-24).** PR #1686: `QuotaBar` shows the reset moment from `resetsAt`, with a test.

**Symptoms.** `QuotaBar` shows used / reserved / uncertain of the limit, but not when the meter window resets, although
the `meter.resetsAt` field is in the ADMIN source projection. An admin sees a full bar with no hint when it empties.

**Status.** Coder: add the reset time under the bar for a meter with a non-null `resetsAt` (uk + en, Lingui), the same
wording as the legacy budget row («оновиться …»). Copy review on the new string.

**Verify.** A unit test renders a meter with `resetsAt` and finds the formatted reset time; a meter with `resetsAt: null`
shows none.

Sources: PR #1312 copy review round 4 (COPY4-L-2 follow-up).

## 413. Errors without an API error code show the raw server text (2026-11-11)

**Closed (2026-12-24).** PR #1731: `extractBackendMessage` never returns server prose without a code; pinned in `axios-utils.spec.ts`.

**Symptoms.** `getUserFacingErrorMessage` translates an error envelope by its code; without a code it returns
`extractBackendMessage` verbatim (by design, for validation details and business rules). A backend text written in
English or Russian therefore reaches a `uk` user as is. Seen on the source switch refusal path; the helper is app-wide
and older than that PR.

**Status.** Decide first (A2): either every endpoint a user can hit returns an envelope code, or the backend-message
fallback is limited to known validation shapes and the rest gets the generic localized message. Check the callers that
rely on the backend text before changing the helper.

**Verify.** A unit test feeds the helper an error with no code and a plain backend `message`, and the expected output is
the one the decision names.

Sources: PR #1312 manual QA round 4 (QA4-LOW-2).

## 414. Job queue: the list row still shows «Потребує розгляду» for an excluded opportunity (2026-11-11)

**Closed (2026-12-24).** PR #1686: `showsTriageBadge` is the one rule used by both `JobQueueRow` and `JobQueueCard`, with tests.

**Symptoms.** `JobQueueCard` hides the triage badge when `noMatchReason` is `EXCLUDED` (Task 7.3b, UX-M-2). `JobQueueRow`
derives its badge from `eligibility === 'TRIAGE'` alone, so the same opportunity shows the badge in the list and not on
the card.

**Status.** Coder: one rule for both. Either the list item carries `noMatchReason` (or an equivalent flag) and the row
applies the card's rule, or the decision is recorded that the list keeps the coarse badge. Check the list payload first.

**Verify.** A unit test renders a row and a card for the same excluded TRIAGE item and both agree on the badge.

Sources: PR #1313 code review round 4 (CR4-L-1).

## 415. Job queue: stack keywords have no canonical casing (2026-11-11)

**Closed (2026-12-24).** PR #1686: `displayKeyword` in `keyword-display.ts` is used by the card, the row and `MatchedSeniors`, with a test.

**Symptoms.** Stack chips show keywords as stored, in lowercase («typescript», «postgresql»). CSS capitalisation would
misspell names like TypeScript, so the card keeps the raw token.

**Status.** Coder: a small casing map for known keywords in `@crm/shared` (display only; matching stays lowercase),
used by the card and the senior «Збіг за:» chips. Unknown tokens stay as stored.

**Verify.** A unit test maps «typescript» to «TypeScript» and leaves an unknown token unchanged.

Sources: PR #1313 ui-ux review round 3 (UX-L-4, Master A1).

## 416. Job queue: the triage empty state names the employer (2026-11-11)

**Closed (2026-12-24).** PR #1686: The triage empty state in `MatchedSeniors` no longer names the employer.

**Symptoms.** For a TRIAGE card with a verified employer, the empty state wording points at the employer as the reason,
although the triage reason may be elsewhere.

**Status.** Copy first (copy-reviewer, uk + en): a neutral wording. Then Coder swaps the catalog entries.

**Verify.** The empty state of a TRIAGE card with a verified employer does not name the employer.

Sources: PR #1313 manual QA round 3 (QA-LOW-2, Master A1).

## 417. Job queue card: the «Опис» heading renders over an empty description (2026-11-11)

**Closed (2026-12-24).** PR #1686: The description section is hidden when `descriptionMd` is blank, with a test.

**Symptoms.** `JobQueueCard` always renders the «Опис» `h3` above `PostingMarkdown`. The card response schema allows an
empty `descriptionMd` (only the job-suggestion request refuses one), so a card can show the heading with nothing under it.

**Status.** Coder: hide the section, or show a short muted «Опис відсутній» / "No description" line (copy review on the
new string; design §5.1 first).

**Verify.** A unit test renders a card with `descriptionMd: ''` and finds neither an empty «Опис» section nor a heading
without content.

Sources: Phase 7 Task 7.3 review notes (Master).

## 418. Source switch card: two quotas beside a meter, one of them unlabelled (2026-11-11)

**Closed (2026-12-24).** PR #1686: `SourceBudgetPanel` labels account meter and source cap separately, lists a source from 80 % spent and has an exhausted state, with tests.

**Symptoms.** A source with an account meter shows the meter as a bar; its own per-source budget row appears only when
the budget is `MISCONFIGURED` or `EXHAUSTED`. So an `ACTIVE` per-source cap that is nearly spent shows nothing, and when
the row does appear, its window («на місяць» / «на добу») and reset time belong to the per-source budget while the bar
belongs to the meter, with nothing on the card telling the two apart. A healthy legacy-counter source also lost its
window label: the bar carries no window. A meter that is full while the per-source budget is `ACTIVE` shows a full bar
and no exhausted line (the missing meter reset time is item 412).

**Status.** Design first (Mode A, `docs/design/vacancy-queue.md` §7, §8): label the bar as the account meter and the row
as the source cap, show each window, and decide whether a nearly spent cap is shown. Then Coder (uk + en, Lingui) and
copy review.

**Verify.** Unit tests: a metered source with an `ACTIVE` budget and a metered source with an `EXHAUSTED` budget in a
different window each render both labels and both windows; a full meter with an `ACTIVE` budget renders an exhausted
state.

Sources: PR #1321 copy review (COPY-4), code review (CR-L-1), second-opinion panel (claude:sonnet, gemini), live QA
(QA LOW 2: «Ліміт вичерпано» above a meter bar at 24% reads as a contradiction), design review (UX-01: both
quotas are called «Ліміт»).

## 419. Source switch card: limit wording beside the bar (2026-11-11)

**Closed (2026-12-24).** PR #1686: The source budget UI uses one term for the source limit and has the trigger line that says when collection starts, with tests.

**Symptoms.** en uses "Limit reached" / "The limit is misconfigured" directly above "Quota:", so one concept has two
words (uk keeps «Ліміт»). «Ліміт вичерпано на місяць» / "Limit reached per month" can read as "exhausted for a month",
and the en is not grammatical. The trigger line «(за розкладом)» / «(за кнопкою)» is a parenthetical with no subject,
more visible now that it is its own line.

**Status.** Copy (uk + en): one term for the limit, a window phrase that reads as "for this month" / "this month's
limit", and a subject for the trigger line (new msgids). Copy review on the result.

**Verify.** `pnpm i18n:extract` diff holds only the reworded ids; the card tests assert the new strings.

Sources: PR #1321 copy review (COPY-1, COPY-2, COPY-3).

## 420. Source switch card: a «Працює» chip beside «збір зупинено» (2026-11-11)

**Closed (2026-12-24).** PR #1686: `deriveSourceState` returns `stopped` for MISCONFIGURED, EXHAUSTED and a full meter, with tests.

**Symptoms.** A source whose per-source budget is `MISCONFIGURED` keeps the enabled-state chip «Працює» while the
budget row says «збір зупинено», so the card states two opposite things about the same source.

**Status.** Design first (`docs/design/vacancy-queue.md` §7, §8): decide whether the chip reflects the switch only or
the effective collection state, then Coder (uk + en) and copy review.

**Verify.** A unit test renders an enabled source with a `MISCONFIGURED` budget and asserts the chip and the budget row
agree.

Sources: PR #1321 live QA (QA LOW 3), design review (UX-02: the state chip ignores the budget state).

## 421. Job sources list: no stable order, a toggled source moves to the end (2026-11-11)

**Closed (2026-12-24).** PR #1682: `readSourceList` orders by `jobSources.type, jobSources.id`; the unit spec "listSources - a stable order (backlog 421)" pins it.

**Symptoms.** The sources list response has no explicit sort, so after a toggle the changed source can come back last
and the card jumps under the pointer. The web list renders the API order as is.

**Status.** Coder: give the list query an explicit, stable order (for example by source key) and pin it in the API
spec. API change, not web.

**Verify.** An integration spec toggles one source and asserts the list order is unchanged.

Sources: PR #1321 live QA (QA LOW 1; pre-existing, not from that PR).

## 422. Cross-agent blast hook: the worktree ownership ledger is inactive on native Windows (2026-11-11)

**Closed (2026-12-24).** PR #1658: `ROOT_RE` in `worktree_ledger.py` accepts the Git Bash `/tmp/claude` and the AppData Temp spellings; `test-pre-bash-cross-agent-blast.sh` has the "422" case.

**Symptoms.** `pre:bash:cross-agent-blast` records a worktree as owned only when the agent's working directory matches
the Linux scratchpad shape (`/tmp/claude-<id>/...`). On native Windows the harness scratchpad is `/tmp/claude/<hash>/...`,
so `record_owned` never runs, and every removal of an agent's own worktree is refused as `WORKTREE-UNRECORDED`. It fails
closed (safe) but makes the ledger useless on Windows; agents report their checkouts to the owner instead.

**Status.** DevOps: derive the own-scratchpad root from both spellings, with a test per spelling. Pre-existing, not from
PR #1317.

**Verify.** In the blast suite, an agent whose scratchpad is spelled `/tmp/claude/<hash>/` creates and then removes its
own worktree: the removal is allowed; a sibling's stays refused.

Sources: PR #1317 rounds 3-4 (Master).

## 423. Cross-agent blast hook: the ownership ledger is a plain file any sibling can append to (2026-11-11)

**Closed (2026-12-24).** PR #1658: The analyzer has the LEDGER-WRITE predicate and `is_owned` ignores scratchpad and ancestor lines; "423" cases exist in both hook suites.

**Symptoms.** The ledger that `is_owned` reads lives in the session-shared scratchpad. A sibling agent that deliberately
appends `<its id>\t<victim path>` to it is then allowed to remove the victim's worktree. The hook's threat model is an
accidental command, not a deliberate forgery, so this is defense in depth.

**Status.** Decide first (DevOps + security-reviewer): either move the ledger out of agent-writable space, or have
`pre:bash:cross-agent-blast` refuse any command that writes to the ledger path. Pre-existing, not from PR #1317.

A narrower variant of the same gap: `is_owned` ignores a recorded line naming the session directory itself, but not
one naming `<session>/scratchpad` (where sibling checkouts actually live) or its `/private` spelling. Such a line still
lets its owner remove any sibling under it. It needs a line written on purpose or left by an older hook version. Fix
with the item above, or in `is_owned`: skip a recorded path that equals the hook's cwd or is an ancestor of it, or
require at least two path components below `own_scratch`.

**Verify.** A blast-suite case: a sibling appends a forged line, then its removal of the victim is still refused. A
second case: a ledger line naming the scratchpad directory itself (the smoke suite's `$SCR`), then a sibling's removal
is refused with `WORKTREE-UNRECORDED`.

Sources: PR #1317 round 4 panel (nim:step), reproduced by the panel reviewer, not by Master; PR #1317 round 5
security review (SR5-L-1, the scratchpad-directory variant).

## 424. Hook size guard and blast suite: three small limits (2026-11-11)

**Closed (2026-12-24).** PR #1672: `test-check-hook-inline-python-size.sh` asserts `SUBST_RESYNC`, `FINAL_QUOTE`, `kw_var_case` and `IF_GIT_C`, and `decode_reason` handles cp1252 with an assertion.

**Symptoms.**

- `check-hook-inline-python-size.py` heredoc resync: after a comment containing an apostrophe (`# don't`) a later
  `case … a)` line can be misread, so a body behind it is silently not measured. No live hook hits it today.
- The same guard reports UNMEASURED for a hook whose last word is a closed multi-line quoted word with no final
  newline: a false positive that fails closed.
- `test-pre-bash-cross-agent-blast.sh` `run_hook_reason` prints the decoded reason through a cp1252 pipe on native
  Windows; printing the hook's emoji raises, the reason is empty and one assertion fails. Green on Linux CI.
- The guard's shell-keyword skip in `catch_all()` (it picks the command word after `if`, `then`, `while`, `do`, `!` …)
  is pinned by no test: every keyword case uses `"$PY"`, which `python_like()` matches by itself. Reverting the skip
  keeps the size suite green. Untested forms: `if sudo -E "$RUNTIME" -c '<big>'`, `then timeout 5 "$INTERP" -c '<big>'`,
  `while nice -n 5 "$RUNTIME" -c '<big>'` (must be UNMEASURED) and `if git -C "$PYDIR" -c user.name=x commit …` (must
  stay clean).

**Status.** DevOps, one PR, one red test each.

**Verify.** Each case above has a guard or suite test that fails before the fix.

Sources: PR #1317 round 4 code review (CR4-L-3, CR4-L-4) and panel (nim:step); round 5 code review (CR5-L-1).

## 425. Job queue triage grants: the policy version is a client stamp, never checked — closed (2026-11-11)

**Closed (2026-11-15).** PR #1332 (`a3e9b4582`) added server-side policy versioning: a grant on a stale version answers 409 `JOB_QUEUE_VERSION_CONFLICT`. Reopen if the Verify spec below fails.

**Symptoms.** `POST /job-queue/:id/team-triage` stores the client-sent `policyVersion` as an audit stamp; no server
value validates it. The plan says policy versions bump on membership / exclusion writes and a stale one is a conflict,
but no such version exists. Task 7.4b sends `0` ("unversioned"), so a grant is not invalidated when team membership
changes after the ADMIN opened the card.

**Status.** Owner decision (RBAC, A3): implement server-side policy versioning (a migration plus the conflict check),
or accept the stamp and drop the field from the contract. Listed in the Phase 7 decision brief.

**Verify.** If implemented: an integration spec bumps membership between card load and grant, and the grant answers
409 `JOB_QUEUE_VERSION_CONFLICT`.

Sources: PR #1313 spec review (SPEC-M-2), Task 7.4b brief (Master).

## 426. Job queue triage grants: a re-grant dead-ends, and the server trusts the client for triage-only — closed (2026-11-12)

**Closed (2026-11-15).** PR #1332 (`a3e9b4582`) added a distinct re-grant code, the server-side eligibility check and an expiry ceiling. Reopen if the Verify spec below fails.

**Symptoms.**

- A grant to a team that already holds a live grant on the opportunity answers 409 `JOB_QUEUE_VERSION_CONFLICT`
  (`grantTeamTriage`, the "current grant is live" branch). That is the same code as a stale card revision, so the
  «Призначити команді…» dialog shows «Дані змінилися. Оновіть картку й повторіть.»; the refresh changes nothing and
  every retry fails the same way. The card exposes no grants, so the client cannot pre-empt it.
- `grantTeamTriage` checks ADMIN, the revision, a manual card and a live team (SENIOR or DROP), but not that the opportunity is
  in triage (`eligibility`). The triage-only rule lives only in the web menu; an ADMIN's crafted request can grant a
  LEAD or EXCLUDED opportunity.
- No expiry ceiling on either side: a multi-year grant is accepted.

**Status.** API + web, one PR. Decide (A2): a distinct 409 code for "this team already has access" (the dialog then
says until when), or treat a re-grant as an extension. Add the server-side eligibility check. Pick a ceiling, or record
that none is needed.

**Verify.** An integration spec: two grants to the same team, the second answers the new code (or extends); a grant on
a non-triage opportunity is refused.

Sources: PR #1322 second-opinion panel (nim:step), confirmed by Master against the service.

## 427. Triage grant dialog and the shared date picker: three layout lows — closed (2026-11-12)

**Closed (2026-11-15).** PR #1334 (`7218076ca`) fixed all three: the hint keeps its layout slot, the picker is disabled on an empty list, and the shared calendar and date picker meet the 44 px mobile target. Reopen if a Verify check below fails.

**Symptoms.**

- The triage grant dialog (`TriageGrantForm`) shows its "choose a team and give a reason" hint only while the form is
  incomplete. The dialog is vertically centred, so when the last field is filled the hint leaves and the dialog jumps
  (about 18 px, 28 px at 320) under the caret in the reason field.
- With no SENIOR team to offer, the team picker still opens, as an empty sliver over the "no team can take this
  vacancy" note.
- The shared `DatePickerField` calendar renders 36 px day cells at 320 and 375, under the 44 px mobile target of the
  design spec §11. Every date picker in the app has it, not only the grant dialog.

**Status.** Web only, polish; the first two are one small PR on `TriageGrantForm` (keep the hint in the layout and
toggle its visibility; disable the picker when the list is empty). The third is a separate change to the shared
component and its callers' layouts. Deferred from PR #1322: a fix there would have restarted six required reviews for
three lows.

**Verify.** At 320 the grant dialog does not move when the reason is typed; the picker is disabled on an empty list;
calendar day cells are at least 44 px on mobile in every date picker.

Sources: PR #1322 design reviews (rounds 1 and 2: UX-L-1, UX-L-4, UX-L-5).

## 433. Session switch: stale-page queries refetch as the new user and 403 (QA-MED-1 of #1330, 2026-11-14)

**Closed (2026-11-15).** PR #1334 (`7218076ca`) ties the refetch to the router lifecycle. Reopen if the Verify check below shows a 403.

**Symptoms.** When the signed-in user changes under an open page, `watchSessionOwner` resets every query except
`auth/me`; the still-mounted queries of the old page refetch with the new cookie. If the new account has fewer
rights, the console shows a burst of 403s (about 5 for HR to JUNIOR, 1 for ADMIN to HR). No previous-account data
shows; the noise appears until the next navigation.

**Fix direction.** Tie the refetch to the router lifecycle: purge now, let queries of the page being left refetch only
after the navigation settles, or skip refetch for queries the new role cannot read. `resetQueries` without refetch
alone breaks the header and bell queries.

**Verify.** Switch HR to JUNIOR in a second tab, navigate in the first: no 403 in the console, and no previous-account
rows (job-queue scenario 10b stays green).

Sources: manual-qa on #1330 (QA-MED-1); also from the same review: sonnet panel lows (an `idbDel` that never settles
blocks the impersonation reload; a superseded check discards its answer when the newer one fails).

## 434. Production schema drift: code reads columns of unapplied staged DDL (Phase 8.3 check, 2026-11-14)

**Closed in code (2026-11-15).** PR #1333 (`3bce1d999`) promoted the six staged files through `deploy.yml`; the deploy of that commit succeeded, and PR #1338 (`dcfa2d6b5`) fits the three CIC builds inside the ssh-action window. The production Verify check below (object presence, a day of log) is still open: it needs owner-permitted read-only SSH (`docs/runbooks/vacancy-sourcing.md` §13.1).

**Symptoms.** Six files of `apps/api/drizzle/manual-staged/` have no objects in production: the run metrics and
`job_sources.slowdown_level` (`2026-10-31_job_run_metrics_slowdown`), `job_source_health_events`, the two partial
`job_dirty_work` index files, `uq_job_sources_inventory_type_namespace`, and the model-health tables. The Drizzle schema
declares them, so every query that selects the whole row or names them fails with `42703` / `42P01`:

- observed: `JobSourceHealthService.runDetectorPass` fails on every 10-minute tick (`column 'bytes_read' does not
exist`), logged as `Job sourcing cron step failed [tick: health detector pass]`;
- inferred from the code, not yet seen in a log: `JobSourcingService.collectAll` (the 05:00 Kyiv DOU run and the
  ADMIN manual collect) and `listSources` (`/admin/sources`) select every `job_sources` column, so they fail since #1200.

Separately, `job_postings` and `job_suggestions` hold 0 rows in production; whether that is this drift or an older cause
is not established. No migration ledger exists, so nothing reports drift; it was found by object presence checks.

**Status.** Owner decision (A3, prod DDL): promote the missing staged files through `deploy.yml` steps. The
health-events file carries the open U4 security decision (append-only, not privilege class B). Phase 8 decision brief
item 1. Blocks every activation wave (`docs/runbooks/vacancy-sourcing.md` §11.0).

**Verify.** `docs/runbooks/vacancy-sourcing.md` §13.1 object presence finds every object; a day of API log has 0
`db_state=42703` / `42P01`; the 05:00 DOU run writes `job_postings` rows; `/admin/sources` loads as ADMIN. A guard that
fails CI when the Drizzle schema declares a column no applied `manual/` file creates would stop the next one.

Sources: Master read-only production check, 2026-11-14 (owner-permitted SSH).

## 435. Local stand gaps seen during the 2026-11-15 found-along-the-way waves (2026-11-15)

**Closed (2026-12-24).** PR #1848: The TanStack router pair was raised to the versions that end the `_nonReactive` crash (#1848), and `provision-worktree.sh` with `docs/runbooks/worktree-bootstrap.md` gives each task its own scratch database (#1675).

**Symptoms.**

- TanStack Router logs a `_nonReactive` error from `loadRouteMatch` on some navigations in dev. Not reproduced on
  demand; the router pair is EXACT-pinned (`.claude/rules/common/version-pins.md`), so a fix is a pin decision.
- The shared local `crm_qa` database is behind the Drizzle schema: agents create per-task scratch databases instead.
- A fresh worktree needs `pnpm install --frozen-lockfile` and `pnpm --filter @crm/web build` (for `routeTree.gen.ts`)
  before `db:push` and web tests work; agents keep rediscovering it.

**Status.** Owner call: the router item touches version pins; the other two are local-stand hygiene (refresh
`crm_qa` from the schema, or document scratch databases as the norm; a worktree bootstrap script).

**Verify.** No `_nonReactive` error in a dev session over the job-queue flow; `crm_qa` matches the schema
(`db:push` on it is a no-op); a fresh worktree runs the web unit suite after one bootstrap command.

Sources: Master, wave 1-3 coder and manual-qa reports (2026-11-14/15).

## 436. No per-process cap on concurrent resume verification runs (R36, 2026-11-14)

**Closed (2026-11-15).** PR #1349 (a FIFO in-process semaphore sized by `RESUME_VERIFICATION_MAX_CONCURRENT_RUNS`, default 3, bounds the run bodies; the stalled-run sweep ages a row from its claim and skips runs waiting for a slot). Reopen if the Verify check below fails.

**Symptoms.** Every submit, staged edit, regenerate and template run of `ResumeVerificationService`
fires its own detached `VerificationRunner.run`. Nothing bounds how many runs one API process holds
at once; only the Typst render gate bounds the renders. Many seniors submitting together means many
parallel model calls. This is a cost risk, not a correctness one: each run still claims its row by
compare-and-set.

**Candidate fixes.** A small in-process semaphore around the run body (queued runs wait, the sweep
still owns stalled ones), sized by an env value.

**Verify.** Submit more resumes at once than the chosen cap with a fake writer that blocks; the count
of runs past their claim at the same moment never exceeds the cap.

Sources: verified-base-resume review R36 (Task 23).

## 437. The profile tab bar clips its last tab at 320 px (2026-11-14)

**Parked (2026-11-15).** Owner: waits for the CRM redesign v2.

**Symptoms.** On `/profile` at 320 px wide the `AnimatedTabs` bar of `UserProfileShell` shows its
last visible tab cut at the right edge when the viewer sees all tabs
(including Resume).

**Candidate fixes.** Let the tab list scroll horizontally with a visible edge fade, or wrap it.

**Verify.** A 320 px screenshot of `/profile?tab=resume` for a viewer with every tab: each tab label
is fully inside the viewport or reachable by a horizontal scroll that shows it whole.

Sources: verified-base-resume manual QA (Task 23 brief).

## 438. First visit remounts the whole app when the session locale differs (2026-11-14)

**Closed (2026-11-15).** PR #1343 (`a589d002b`) holds the auth loading state until the session locale is active, so the keyed remount in `LocaleScopedApp` runs under the pending UI. Reopen if the Verify check below shows two mounts.

**Symptoms.** `client.tsx` activates the pre-login locale; `context/auth.tsx` then activates the
session's own locale. `LocaleScopedApp` keys the outlet by the locale, so on a first visit whose
session locale differs from the pre-login one the whole route tree mounts twice: local state set in
between is lost and mount-time requests run again.

**Candidate fixes.** Resolve the session locale before the first mount of the outlet, or keep the
pre-login locale in step with the session (store it on login).

**Verify.** With an `en` session and a `uk` pre-login locale, open a CRM page in a fresh browser
profile: the page root mounts once (a mount counter or a request log of its first query shows one
call).

Sources: verified-base-resume manual QA (Task 23 brief).

## 439. `cascade-impact-panel.test.tsx` is still timing-flaky under load (recurrence of 195, 2026-11-14)

**Closed (2026-11-15).** PR #1350 (cleans up overlay and scroll-lock state in beforeEach/afterEach). Reopen if the Verify check below fails.

**Symptoms.** The verified-base-resume branch saw this web test fail under a loaded full run and
pass alone, the pattern item 195 describes. It is not related to the resume code.

**Candidate fixes.** The ones in item 195: isolate the overlay and scroll-lock cleanup, or run the
file sequentially.

**Verify.** Three full `@crm/web` runs in a row on a loaded machine with no failure of this file.

Sources: verified-base-resume pre-push runs (Task 23 brief); item 195.

## 440. `ResumeVerificationPanel.test.tsx` is at the 800-line limit (2026-11-14)

**Closed (2026-11-15).** PR #1350 (moves staged-PDF block to ResumeVerificationPanel.staged-pdf.test.tsx with shared render helper and splits contact patterns into resume-completeness.contacts.spec.ts). Reopen if the Verify check below fails.

**Symptoms.** The panel test file is at 799 lines, so the next staged-PDF case pushes it over the
file-size limit. `packages/shared/src/schemas/resume-completeness.spec.ts` is over it already (961
lines, R101).

Files: `apps/web/app/components/user-profile/resume/__tests__/ResumeVerificationPanel.test.tsx`,
`packages/shared/src/schemas/resume-completeness.spec.ts`.

**Candidate fixes.** Move the staged-PDF block (preview, download, template line) into its own test
file with the shared render helper, before adding to it. Split the completeness spec by concern
(contact patterns, completeness codes).

**Verify.** `wc -l` of every `ResumeVerificationPanel*.test.tsx` is at most 800, and the web suite
case count for these files is unchanged after the split.

Sources: verified-base-resume review (Task 23 brief).

## 441. A failed delete of a superseded resume source leaves an unswept CV in R2 (2026-11-14)

**Closed (2026-11-15).** PR #1352 (a daily `ResumeOrphanSweepCron` deletes every `senior-resumes/` object no `senior_resumes` row references once it is older than 24 h). Reopen if the Verify check below fails.

**Symptoms.** When a senior's resume source is replaced, or an upload loses its queue CAS, the
resumes service deletes the object nobody points at. If that delete fails it only logs a warning
("Superseded resume source not deleted" / "Unreferenced resume source not deleted"). The CV stays
under the per-user `senior-resumes/<userId>/` prefix. No job sweeps that prefix, and user erasure
does not walk it, so personal data outlives the row that referenced it.

**Candidate fixes.** A periodic sweep of `senior-resumes/` that deletes every object no
`senior_resumes` row references (source key or staged/current PDF key), with a grace age so an
in-flight upload is not taken. Or an erasure-by-user that deletes the whole `senior-resumes/<userId>/`
prefix, run with account deletion.

**Verify.** Force the superseded-source delete to fail (stub `s3.delete` to throw), replace the
source, run the sweep: the orphan is gone, and the referenced source and PDFs are still there.

Sources: verified-base-resume security review, finding SR-L-4 (Task 23 fix round 1).

## 442. A VERIFIED resume is not re-checked after a rename or a Telegram change (2026-11-14)

**Closed (2026-11-15).** PR #1353 (a real change of display name, legal name or Telegram stamps `senior_resumes.recheck_needed_at` on a VERIFIED resume, confirm clears it, the panel shows a "re-check needed" badge). Reopen if the Verify check below fails.

**Symptoms.** Verification redacts the senior's display name, legal name and stored Telegram handle from the
resume text before any model call, and confirm detects a display-name change only while the run is still
awaiting confirm. Once a resume is VERIFIED, a later change of the display name, legal name or Telegram handle
does not reopen it. The verified PDF and facts may then carry the new name or handle in free text, and nothing
re-runs the contact scan against the new values.

**Candidate fixes.** On a profile update that changes any redaction input, mark the senior's VERIFIED resume
stale (a status or a flag) so HR sees "re-check needed", and re-run only the contact scan against the stored
facts. Or store the owner fingerprint on the verified report and compare it on every read that feeds a model.

**Verify.** Verify a resume, rename the senior, open the resume: it shows the stale state, and a re-check with the
new name finds a hit seeded in the facts.

Sources: verified-base-resume second-opinion, finding SO23-6 (Task 23). Owner note in the PR.

## 443. Russian API messages in the resumes area should become codes + catalog lines (2026-11-14)

**Closed (2026-11-15).** PR #1354 (resumes API errors and stored error messages become shared `RESUME_*` codes shown through the uk/en catalog). Reopen if the Verify check below fails.

**Symptoms.** Some stored or returned strings in the resumes area are Russian text, not codes: the PDF render
error message, the extraction `errorMessage`, the resolve-miss message, and `NotFoundException('Резюме не найдено')`
in the verification service (reused from main). The web shows them verbatim, so an `en` user sees Russian and the
`uk` default is not the catalog's wording.

**Candidate fixes.** Move each to an API error code in `packages/shared/src/schemas/api-errors/`, keep an English
fallback `message`, and show the catalog line for the code in the web.

**Verify.** `grep -rnP '[\x{0400}-\x{04FF}]' apps/api/src/resumes --include=*.ts` (non-test) finds no user-facing
string; the status panel shows the catalog line in both locales.

Sources: verified-base-resume Task 23 rulings R78 and R88.

## 444. Contact scanner: normalise zero-width and fullwidth characters before matching (2026-11-14)

**Closed (2026-11-15).** PR #1351 (normalise zero-width and fullwidth characters before contact matching). Reopen if the Verify check below fails.

**Symptoms.** The contact patterns in `packages/shared/src/schemas/resume-completeness.ts` match on NFC text
only. A contact written with zero-width characters (U+200B..U+200D, U+2060, U+FEFF) between its letters, or in
fullwidth forms (`ｊｏｈｎ＠ｘ．ｃｏｍ`), is neither flagged by the completeness check nor redacted before the
model call. The code carries a `shortcut:` comment for this.

**Candidate fixes.** Add one normalisation pass shared by both sides: NFKC, then strip `\p{Cf}`, keeping an
index map back to the original text so redaction spans still land on the original characters.

**Verify.** `j​ohn@x.com` and the fullwidth form are both flagged by `checkResumeCompleteness` and come back
redacted from `redactContacts`; the completeness-vs-redaction fuzz stays clean.

Sources: verified-base-resume second-opinion (Task 23, ruling R103).

## 445. Contact scanner: years-only lists flag as a phone (2026-11-14)

**Closed (2026-11-15).** PR #1351 (drop candidate phone matches whose digit groups are all 4-digit years in 1950..2099). Reopen if the Verify check below fails.

**Symptoms.** `2019 · 2020 · 2021`, `1999—2003—2007` and the en-dash form match `RESUME_PHONE_PATTERN`
(9+ digits joined by separators), so submit is blocked with CONTACT_IN_TEXT and HR must rephrase.

**Candidate fixes.** Before reporting a phone hit, drop a match whose digit groups are all 4-digit years in
1950..2099 joined by a separator. Keep the redaction side unchanged (over-redaction is the safe direction) or
apply the same guard on both sides so they agree.

**Verify.** The three year lists are not flagged; `+380 67 123 45 67` and `067-123-45-67` still are.

Sources: verified-base-resume Task 23 round 7, ruling R105.

## 446. Resume confirm step: the kept-result notice sits too far from the action (2026-11-14)

**Parked (2026-11-15).** Owner: waits for the CRM redesign v2.

**Symptoms.** After a staged edit or regenerate whose check was unavailable, the row comes back AWAITING_CONFIRM on
the previous result, and the kept-result notice (`resume-verification-kept`) renders below the whole confirm step.
The user acts on a field near the top, sees the text go back, and does not see the line that says why.

**Candidate fix.** In the CRM redesign, move the notice next to the action that triggered it (the edited or
regenerated field), or pin it at the top of the confirm step. Owner rule: no layout work in the verified-base-resume
PR, so this waits for the redesign.

**Verify.** After a kept failure on a field, the notice is visible without scrolling, next to that field, at 320 px
and at 1440 px.

Sources: verified-base-resume Task 26 manual QA, finding QA-L-2.

## 447. Resume PDF download returns 500 when the stored PDF object is missing (2026-11-16)

**Closed (2026-11-16).** PR #1360 (a missing live PDF object re-queues the render and answers 202 QUEUED instead of a 500). Reopen if the Verify check below fails.

**Symptoms.** `GET /api/users/:userId/resume/pdf` reads `pdf_s3_key` with `S3Service.getObject` and lets a
`NoSuchKey` through as a 500. The row still says the PDF is ready, the same fingerprint means no re-render is
queued, so the download stays broken until the source changes.

**Candidate fix.** In `getRenderedPdf`, on `NoSuchKey` for the current PDF, queue a re-render and answer the existing
202 "not ready" state (or a clear not-ready error code), instead of a 500.

**Verify.** With the row's `pdf_s3_key` object deleted from the bucket, the endpoint answers 202 (not 500), and
after the render lands the same endpoint returns the PDF.

Sources: PR #1352 (orphan sweep, backlog 441) fix round 1.

## 448. Staged resume PDFs under `resumes/<id>/staged/` have no orphan sweep (2026-11-16)

**Closed (2026-11-16).** PR #1360 (the orphan sweep also deletes aged unreferenced `resumes/<id>/staged/<run>.pdf` objects). Reopen if the Verify check below fails.

**Symptoms.** `ResumeOrphanSweepCron` lists only `senior-resumes/`. Staged PDFs are written to
`resumes/<resumeId>/staged/<runId>.pdf` (`stagedPdfKey`), so a staged PDF whose cleanup delete failed stays in
R2 with nothing left to reach it.

**Candidate fix.** Extend the same sweep to the `resumes/` prefix (keys matching `resumes/<id>/staged/`), with its own
referenced set (`staged_pdf_s3_key` and `staged_previous->'pdfKey'`), the same 24 h grace, HEAD re-check and cap.

**Verify.** An aged staged PDF no row points at is deleted; the row's current staged PDF, the
`staged_previous` PDF and a staged PDF younger than 24 h stay.

Sources: PR #1352 (orphan sweep, backlog 441) fix round 1.

## 449. Contact scanner: a contact glued to another survives one redaction pass (2026-11-16)

**Closed (2026-11-16).** PR #1362 (`redactContacts` repeats its pass to a fixed point within 8 passes and redacts the whole field at the bound). Reopen if the Verify check below fails.

**Symptoms.** `redactContacts` replaces every hit of one pass, but a contact whose boundary is blocked by a
neighbouring contact is not a hit until that neighbour is gone: `0671234567Petrenko` gives `[REDACTED]Petrenko`,
and `tg: @ivan_dev0671234567` gives `tg: @ivan_dev[REDACTED]`, so the handle leaks. `Ivan Petrenko#` was never
redacted before PR #1351 round 3 made `#` and `+` name boundaries. The `redactContacts` docstring claimed the result
is a fixed point; it is not, and a second pass redacts more.

**Candidate fix.** Redact to a fixed point (repeat the scan on the result until it stops changing, with a small
bound), or match contacts independent of order (a boundary may also be the edge of another contact's span).

**Verify.** `0671234567Petrenko`, `tg: @ivan_dev0671234567` and `Ivan Petrenko#` (name `Ivan Petrenko`, handle
`@ivan_dev`) are fully redacted, and `redactContacts(redactContacts(x)) === redactContacts(x)` holds on a fuzzed
corpus of glued contacts.

Sources: PR #1351 (contact scanner normalisation, backlog 444/445) security review round 2, SR-M-2.

## 450. Multipart limit errors answer an uncoded 413 (2026-11-16)

**Closed (2026-11-16).** PR #1361 (resume and documents parts/files limits answer coded 413s `RESUME_UPLOAD_TOO_MANY_PARTS` / `DOCUMENT_UPLOAD_TOO_MANY_PARTS`; documents upload owns its 10 MB limit and answers `DOCUMENT_TOO_LARGE`; skipped file parts are drained). Reopen if the Verify check below fails.

**Symptoms.** The resume upload maps only `FST_REQ_FILE_TOO_LARGE` to a coded 413. A second file part
(`FST_FILES_LIMIT`) or too many parts (`FST_PARTS_LIMIT`) reaches the client as the multipart plugin's own 413 with no
code, so the UI cannot show a catalog line. The documents upload passes no per-route limit: it relies on the global
`fileSize` in `main.ts`, so its limit can drift from `DOCUMENT_MAX_BYTES`, and its oversize answer is the uncoded 413,
not `DOCUMENT_TOO_LARGE`.

**Candidate fix.** In the resume upload catch, map both limit codes to one coded 413
(`RESUME_UPLOAD_TOO_MANY_PARTS`) with uk and en catalog lines. In the documents upload, pass
`limits: { fileSize: DOCUMENT_MAX_BYTES }` to `req.parts` and map `FST_REQ_FILE_TOO_LARGE` to `DOCUMENT_TOO_LARGE`
with its MB cap. Keep both limits at 10 MB.

**Verify.** A resume upload with two file parts answers 413 `RESUME_UPLOAD_TOO_MANY_PARTS`; a document over 10 MB
answers 413 `DOCUMENT_TOO_LARGE` with `maxMb: 10`; other multipart failures are unchanged.

Sources: verified-base-resume follow-up (PR #1354, QA-LOW-4 coded 413 for the resume size limit).

## 451. Resume PDF download file name is always Russian (2026-11-16)

**Closed (2026-11-16).** PR #1360 (the PDF download is named by the viewer locale through `@RequestLocale()`). Reopen if the Verify check below fails.

**Symptoms.** `resumeContentDisposition` always names the downloaded PDF `Резюме — <name>.pdf` in the
`filename*` slot, on both `GET /api/users/:userId/resume/pdf` and `.../resume/staged-pdf`, so an `en` user
saves a file with a non-English name.

**Fix.** The two routes read the viewer's locale with `@RequestLocale()` (stored user locale, then the
`pref_locale` cookie, then `Accept-Language`, then `uk`) and pass it to `resumeContentDisposition`: `uk` keeps
`Резюме — <name>.pdf`, `en` gets `Resume — <name>.pdf`. The ASCII `filename=` fallback is unchanged.

**Verify.** With locale `uk` the decoded `filename*` is `Резюме — <name>.pdf`, with `en` it is
`Resume — <name>.pdf`, on both routes; the `filename=` slot holds only printable ASCII in both.

## 452. Submit stays enabled for a verified resume the server refuses (2026-11-16)

**Closed (2026-11-16).** PR #1359 (disable resume submit when verified and unflagged). Reopen if the Verify check below fails.

**Symptoms.** For a VERIFIED resume that is not flagged for re-check (`recheckNeededAt: null`), the Submit button on the completeness panel (`resume-facts-submit`) stays enabled. Every click fails with HTTP 409 `RESUME_ALREADY_VERIFIED`, producing error toasts while leaving the user without an explanation of why resubmission is rejected.

**Fix.** Disable the completeness Submit button whenever the resume is VERIFIED, `recheckNeededAt` is falsy, and there are no unsaved fact edits (`!canSave`). Display the localized explanation via `aria-describedby` using the existing `RESUME_ALREADY_VERIFIED` catalog string.

**Verify.** With a VERIFIED resume with `recheckNeededAt: null` and unchanged facts, the Submit button is disabled, references the accessible reason via `aria-describedby`, and no 409 request is sent on click. Editing any fact enables the button so changes can be saved and resubmitted.

## 453. Contact scanner: separators, non-adjacent parts, non-ASCII digits, glued digits and combining marks (2026-11-16)

**Closed (2026-11-16).** PR #1362 (the gate joins split parts across a hyphen or a comma and tries their ordered subsequences, the normaliser folds non-ASCII digits, a digit is a redaction edge, and the generic patterns also run on the accent-folded and digit-unfolded text). Reopen if the Verify check below fails.

**Symptoms.** Five residual gaps in the contact scanner after PR #1351:

- (a) The gate joins the parts of a split stored name (ZWSP/ZWNJ inside it) only by whitespace, so
  `Petr-in` or `Li, Yu` for the stored `Ivan Petr` U+200C `in` passes.
- (b) The gate tries only contiguous runs of the split parts, so `Li Bo` for the stored `Ivan Li` U+200B `Yu`
  U+200B `Bo` passes.
- (c) A phone written in non-ASCII decimal digits (`٠٦٧١٢٣٤٥٦٧`, Extended Arabic-Indic, Devanagari) is
  neither flagged nor redacted.
- (d) A name glued to a digit (`Petrenko1990`) is not redacted: a digit is not a name edge.
- (e) A combining mark on a digit (`067` U+0301 `123 45 67`) splits the phone, and it is not matched.

**Candidate fix.** (a) allow a hyphen or a comma between run parts in the gate; (b) try ordered subsequences of
2+ non-first parts with 3+ letters, both orders, within `MAX_RUN_PARTS`; (c) fold `\p{Nd}` to ASCII in
`normaliseContactText` with exact spans; (d) a digit is a name edge for redaction only, the gate keeps main's
token; (e) run the generic patterns on the accent-folded text too, which drops `\p{Mn}`.

**Verify.** Each row of (a)-(e) is pinned in `contact-scan.residuals.spec.ts` and
`resume-completeness.residuals.spec.ts`; `Senior engineer in Kyiv since 2020` still passes for the stored
`Ivan Petr` U+200C `in`; the differential against main (`scanContacts` hits, `redactedSpans` coverage,
completeness flags) loses nothing.

Sources: PR #1351 (contact scanner normalisation, backlog 444/445) security review residuals.

## 454. Contact scanner perf tests measure a too-short window (2026-11-16)

**Closed (2026-11-16).** PR #1362 (each perf-ratio arm doubles its repeats until it runs at least 20 ms, with the ratio limits unchanged). Reopen if the Verify check below fails.

**Symptoms.** The perf-ratio tests in `contact-scan.spec.ts` time arms of a few milliseconds (the 3-part arm of the
split-parts test ran about 8 ms), so timer resolution and scheduler noise decide the ratio and the test can flake
or hide a slowdown.

**Candidate fix.** Raise iterations so each arm runs at least about 20 ms, without widening the ratio limits.

**Verify.** Each arm of the perf-ratio tests is calibrated to at least 20 ms (`MIN_ARM_MS`, the faster of two
runs per step); the timed short arm is asserted at least 10 ms (`MIN_ARM_MS * 0.5`), so the test, not this line,
sets the floor. The ratio limits are the ones on main.

**Ruling (AC3, PR #1362).** AC3 stop rule hit (3.9x unfiltered); kept subset runs with in-text filter, worst case
4.6x on a text holding every part, bounded by MAX_RUN_PARTS=8; pinned by `the gate at its run bound stays bounded
and the in-text filter keeps absent parts free`.

Sources: PR #1351 (contact scanner normalisation, backlog 444/445) security review residuals.

## 455. Re-check badge has no hint for the senior (parked for redesign v2, 2026-11-16)

**Symptoms.** QA-LOW-2 on PR #1353: the senior sees the re-check badge on a resume, but no text says what it
means or that nothing is needed from them.

**Decision.** Owner, 2026-11-16: wait for redesign v2, same as items 437 and 446; do not add the hint before.

**Verify.** The redesigned resume screen gives the badge a readable, accessible explanation in uk and en.

## 456. Contact gate passes split-name parts joined by `/`, `;` and other joiners (2026-11-16)

**Closed (2026-12-24).** PR #1748: `RUN_GAP` in `contact-scan.ts` takes the slash, semicolon, pipe, plus and tilde joiners, repeats and the extra dashes; covered in `contact-scan.residuals.spec.ts` and `contact-scan.timing.spec.ts`. One joiner stays out by decision, recorded beside the code.

**Symptoms.** The gate (`scanContacts`, behind `hasContact`) refuses split name parts only when a run joins them with
whitespace, a dash, a comma, a period, an underscore or a middle dot. `Li / Yu` and `Li; Yu` pass. Model output and
staged edits are checked only by this gate (nothing redacts them afterwards), so a form that passes reaches clients.

**Candidate fix.** Add `/` and `;` to `RUN_GAP` (and any joiner dropped from the PR #1362 change, see 453a). Each
addition needs a false-positive measurement over clean text first: count new refusals on the pass corpus, and keep the
joiner only at zero.

**More joiners to measure the same way.** `|`, `:`, `+`, `~`, and a repeated joiner (`Li -- Yu`, `Li ... Yu`; both pass today, checked 2026-11-16, while a single `Li - Yu` is refused):
`RUN_GAP` takes one joiner per gap, so a doubled one passes today. Repeated forms are a separate measurement from the
single joiner, because a repeat widens the gap the pattern accepts.

**Dash code points, checked against NFKC.** `normaliseContactText` applies NFKC before the match, so a code point NFKC
already maps onto a listed form needs no entry. Checked in Node 2026-11-16: U+2011 NFKC-folds to U+2010 and U+2026
folds to `...`; both are covered once their folded form is. Not folded, so each needs its own entry in `RUN_GAP`:
U+058A (Armenian hyphen), U+2E3A (two-em dash), U+2E3B (three-em dash), U+301C (wave dash). Add the ones that pass the
false-positive measure, and no others.

**Perf.** The `splitNameRuns` doc comment quotes 4.6x for a text holding every part, measured by hand against main. No
test pins it: add a perf case with the parts repeated many times in the text, both bound-side (8 parts) and past the
bound, before the joiner set grows, so the run cost is measured at its worst and not only on the perf spec's text.

**Verify.** `scanContacts('by Li / Yu today', ctx)` refuses; the pass corpus of `contact-scan*.spec.ts` gives zero new refusals.

Sources: PR #1362 security review (SR-L-1), code and second-opinion reviews on the same branch.

## 457. Contact gate misses a first name plus one part, and a surname with glued digits (2026-11-16)

**Closed (2026-12-24).** PR #1748: The short-name forms of the item are refused and the digit edge is set by `GATE_DIGIT_EDGE_LETTERS`; pinned in `contact-scan.residuals.spec.ts`.

**Symptoms.** Stored `Ivan Li Yu`: `Li, Ivan` and `Ivan-Li` pass the gate. A surname with glued digits (`Surname1990`)
passes the gate, while redaction reads the digit as an edge (453d). The gate keeps main's token rule for digits.
The same class, measured 2026-11-16: stored `Li Yu Chen` (one reading `LiYu Chen`, the other `Li`, `Yu`, `Chen`) lets `Li - Yu` pass, while `Ivan Kot Li Yu` refuses it. The first stored part never takes part in a gate run, and while runs are active two-letter parts are not lone sources, so a first part with one more part has no source at all.

**Candidate fix.** Decide the first-name-plus-one-part reading and the digit edge for the gate separately; each needs a
false-positive measurement, since a first name alone is a common word.

**Verify.** The rows `Li, Ivan`, `Ivan-Li` and `Surname1990` are pinned as their chosen result; the pass corpus stays clean.

Sources: PR #1362 security review (SR-L-1 scope note), PR #1351 round 7 gate notes.

## 458. The `@*handle` pattern is quadratic on a long run of `@` (2026-11-16)

**Closed (2026-12-24).** PR #1788: `telegramSource` uses the bounded `handleRun`; `contact-scan.timing.spec.ts` has the "(458)" linear-time case.

**Symptoms.** The handle source `@*handle` (`telegramSource` in `contact-scan.ts`) backtracks quadratically on a long
run of `@` before the handle. The same on main. The 2000-character edit cap bounds it to about 15 ms on the gate, so it
is not a leak, but it is a cost per field.

**Candidate fix.** Match the optional `@` run linearly (a single `@`-prefix lookbehind or a scan that consumes the run
once), keeping the `@@ivan_dev` and `x@ivan_dev` rows.

**Verify.** A perf arm on a 2000-character `@` run stays inside the existing budget, with the handle rows unchanged.

Sources: PR #1362 security review (SR-L-2).

## 459. #1360 follow-ups: render claim, pre-change Typst failures, keyless re-queue, orphan source delete (2026-11-16)

**Partly done (2026-12-24).** PR #1775: `pdf_render_claimed_at`, the missing-PDF requeue (`resumes-pdf-missing.spec.ts`) and the delete of a superseded source in `uploadSource` (`resumes-source-replace.spec.ts`) are in place (#1750, #1775, #1783). **Left:** Part (b): no recorded owner decision on the data fix for Typst failure rows from before the change.

**Symptoms.** (a) A render claimed but not started re-queues on every poll; a claim-time column is needed. (b) Pre-change
Typst failures keep a stale key and fingerprint pair; this is an owner data-fix decision. (c) A keyless row re-queues on
every poll while its render is in flight. (d) An old source whose delete failed at replacement waits for the orphan sweep;
a source-prefix delete would clear it at once.

**Candidate fix.** (a) and (c) as one change on the render queue; (b) after the owner decides the data fix; (d) a
source-prefix delete in the replacement path.

**Verify.** Each item has its own test that fails on the current behaviour and passes after the change.

Sources: PR #1360 security review (SR2-L-2, SR3-L-2, SR4-L-1) and review on the same branch.

## 460. Worker `/resume-write` does not check the keys inside `payload` (2026-11-18)

**Closed (2026-12-25).** PR #1414: the worker parses `payload` with a strict schema, so an unknown key is refused.

**Symptoms.** `resumeWriteBodySchema` is strict for the body, but it accepts any JSON object as `payload`. A key the API
never builds (a name, an email, a link), at the top level of `payload` or in an experience item, is sent on to the
provider. Nothing in the shipped flow builds such a payload: `writingPayload` is its only producer and passes every
free-text value through `redactAll`, and `toFeedback` does the same for feedback lines. So this is missing defence in
depth, not a leak. A key allowlist cannot see a contact inside a free-text value; that stays the caller's redaction.

**Candidate fix.** Give the `WritingPayload` shape a strict schema in the shared link contract and parse `payload` with it
in the worker. The worker and the API then change together, so the worker is re-pinned with that deploy.

**Verify.** A `/resume-write` body whose `payload` holds an unknown key, at the top level or in an experience item, gives
400 and sends nothing; the same body without the key is sent.

Sources: PR #1396 fix round (AC 15, probe of the worker), security finding SR-M-1. Owner question: do this before the
OpenRouter route is enabled, or keep the caller's redaction as the only boundary.

**Status 2026-11-18: RESOLVED** by PR #1414. Owner decision: build it before the OpenRouter route. The worker parses
`payload` with a strict schema from the link contract, so an unknown key at the top level or in an experience item
gives 400 and nothing is sent. The worker was re-pinned with that deploy.

## 461. The mutation gate builds no mutants for `@crm/inference` (2026-11-18)

**Closed (2027-01-02).** Verified already fixed on `main`: Fixed by 807625fef2 ci(hooks): mutation gate re-verifies zero-test mutants and covers @crm/inference (backlog 465, 461) (#1424), 2026-11-19. mutation-gate.mjs now has the '@crm/inference' package entry (line 392).

**Symptoms.** `packages/inference` has no Stryker config, and `scripts/devops/mutation-gate.mjs --changed` reports mutants
for `@crm/shared`, `@crm/api` and `@crm/web` only. A change in the router therefore passes the gate with 0 mutants of its
own. In PR #1396 the proof rule of `FLAG_REJECTED` and the `CREDIT` probe scope were covered by a red-then-green test log
instead.

**Candidate fix.** Add the package to the gate with its own Stryker config; measure the CI time first.

**Verify.** A changed line under `packages/inference/src/router` appears as mutants in the gate's JSON report.

Sources: PR #1396 fix round report.

**RESOLVED** by PR #1424 (2026-11-19).

- `@crm/inference` is a `PACKAGES` entry in the gate, so both `--changed` and `--full` derive it, and
  it is a leg of the CI matrix and the nightly sweep with the same budget pair as `@crm/shared`. The
  nightly tally (`check-mutation-tally.mjs`) requires its report, so a missing leg is red rather than
  silent.
- No per-package Stryker config: the package's vitest config is the same node-environment shape
  `@crm/shared` runs under, so the gate's generated config covers it.
- Verified on the OpenRouter-router commit's own diff: 623 mutants, 463 of them under `src/router`,
  0 tool failures. Measurement and the budget rationale are in the runbook's "Measured cost".
- Residual, not a regression: that historical diff has 32 surviving mutants and 2 no-coverage
  mutants. The gate is diff-scoped, so they are only red again for a PR that changes those lines.
  Test-only helpers under `src/**/__fixtures__/**` are excluded; `__test-helpers__` is mutated, as in
  `apps/api`.

## 462. CI: the WebKit E2E shard fails when the apt lock stays held (2026-11-18)

**Closed (2027-01-02).** Verified already fixed on `main`: Original cause resolved by PR #1403; the 2026-12-25 re-open (slow apt mirror ate the step time budget on 2026-12-23) is fixed by HEAD commit 816aa25bb5 fix(ci): survive a slow apt mirror in the E2E setup (#2063), 2027-01-01 (apt-deb-cache.sh one-call index check, official-mirror retry, ci.yml).

**Symptoms.** In the job `E2E (webkit-iphone)`, the step `Install Playwright system deps (cached run)`
(`scripts/devops/install-playwright-system-deps.sh`) ends green with a `::warning::` when the apt lock stays held through
both retry tiers. Its reasoning holds for Chromium, which the runner image already serves. It does not hold for WebKit:
the browser then fails to start for a missing `libwoff2dec` library, and every case of the shard fails. Seen on `main`,
PR #1396 and PR #1399 on 2026-11-17 and 2026-11-18. `gh run rerun <run id> --failed` clears it.

**Candidate fix.** For a shard whose browser needs libraries the image does not ship, end the step red when the install
was skipped (or check that the library is present after the step), so the job fails at the install step with a named
reason.

**Verify.** A WebKit run whose apt lock is held ends red at the install step, not in the test step.

Sources: CI runs of PR #1396 and PR #1399.

**Status 2026-11-18: RESOLVED** by PR #1403, merged before this item was filed. The WebKit shard sets `DEPS_VERIFY_BROWSER=webkit`; when the install is skipped for the apt lock, a launch probe runs, and a missing shared library (`libwoff2dec`) ends the step red with `::error::` naming it. Chromium shards stay warning-only. The failing runs of #1396 and #1399 predate #1403. Reopen if a WebKit run with a held apt lock fails in the test step, not the install step.

**Open again (2026-12-25, low, DevOps).** The WebKit shard was red twice on 2026-12-23 (PR #1787 and PR #1796) before
any test ran: a slow apt mirror used up the whole time budget of `install-playwright-system-deps.sh`. A rerun was
green. Idea: run the shard in the Playwright container image, which has the libraries.

## 463. Resume redaction matches the owner's name only in the script it is stored in (2026-11-18)

**Closed (2027-01-02).** Verified already fixed on `main`: Section carries "Status 2026-11-18: RESOLVED by PR #1416" (a18ab392a2): redactContacts reads each stored name through transliteratedNameSource (name-transliteration.ts, contact-scan.ts:281 cites backlog 463). Residual: ADR 2026-11-03 H.9 D11 still carries the old open question (docs-only leftover).

**Symptoms.** `redactAll` builds its name patterns from `displayName` and `legalFullName` as they are stored. Name
matching folds accents and apostrophes, but not scripts or transliterations (the contract note above `scanContacts`
says so: a Cyrillic context name does not hit Latin text). When both stored names are Cyrillic and the resume facts are
written in Latin script, a name inside a free-text value is not replaced, and `writingPayload` sends it on. The
structured name is never in the payload, so this needs the name to appear inside a sentence. The gap is older than the
OpenRouter route (it came with the tailored-resume work) and applies to every route; emails, phones and links are not
affected, they are matched by shape.

**Candidate fix.** Pass the name in both scripts: add a transliterated reading of each stored name to the contact
context, or store a Latin name beside the Cyrillic one and pass both.

**Verify.** With a Cyrillic `displayName` and a free-text value that holds the Latin spelling of that name,
`writingPayload` replaces the name; today it does not.

**Owner question.** Fix this before the OpenRouter `:free` route is enabled, or accept the limit? When it is answered,
amend §11 Q1 of `docs/superpowers/specs/2026-11-10-tailored-resume-design.md`: it still states that the name never
leaves. ADR 2026-11-03 H.9 D11 records the same open question.

Sources: PR #1396 security re-review (note to Master, not a finding of that PR).

**Status 2026-11-18: RESOLVED** by PR #1416. `redactContacts` now reads each stored Cyrillic name part through
`transliteratedNameSource` as well as its stored spelling, so a Cyrillic `displayName` or `legalFullName` is replaced
inside Latin free text before `writingPayload` sends it. The submission gate `scanContacts` keeps the stored script
only, on purpose. Limits are stated in §11 Q1 of `docs/superpowers/specs/2026-11-10-tailored-resume-design.md`: a
spelling outside the reading table is not matched, and a Cyrillic letter the table does not read leaves its part
untransliterated. ADR 2026-11-03 H.9 D11 still carries the old open question.

## 464. The surname of a surname-first legal name is not redacted alone (2026-11-18)

**Closed (2027-01-02).** Verified already fixed on `main`: Section carries "Status 2026-11-19: RESOLVED by PR #1422" (3c68112266, commit names backlog 464): ContactContext.surnameFirst, both edge parts redacted alone in stored script and Latin reading, isSurnameSource predicate.

**Symptoms.** In the joined reading of a stored name, `readingSources` (`contact-scan.ts`) builds the full name and the
LAST part alone, as the surname; lone parts other than the last come only from a split reading (a name split by an
invisible character). A legal name stored surname first (`Петренко Іван`, invented, the order contracts use) therefore
redacts the given name alone, while the real surname written alone in resume text stays, in the stored script and in
Latin, at any length.

**Candidate fix.** Take the surname from the `displayName` part that the legal name also holds, or read both edge parts
of a multi-part legal name as a possible surname (the Latin 4-letter rule for a part alone still applies).

**Verify.** With an invented legal name stored surname first, that surname written alone in the stored script and in
its Latin reading (4 or more letters) is redacted by `redactAll`.

**Status 2026-11-19: RESOLVED** by PR #1422. `ContactContext` gained `surnameFirst`; on a context marked
`surnameFirst` the redaction ALWAYS matches BOTH edge parts of a multi-part name alone, in the stored script and in
the Latin reading. `ownerContactContexts` marks only the `legalFullName` context, so the `displayName` context and
the submission gate `scanContacts` keep the last-part rule unchanged. A narrowing that read a second stored spelling
(`displayName`) as normal order was built and then deleted in review round 1: a one-part or itself-surname-first
spelling made it name the wrong edge, and the real surname stayed in the text. Redacting the owner's own given name
in their own resume is the accepted cost of never leaving the surname. Round 2 extended the same rule to the per-part
reading of a name stored with an invisible separator (ZWSP, a soft hyphen) between surname and given name: that
reading offered only its parts after the first alone, so the surname of such a name was still left standing. The
first part of that reading is now a lone source too on a `surnameFirst` context in the redaction pass, weighed by
`isSurnameSource(storedSource(part))` — the predicate the joined reading uses, which counts letters AFTER folding, so
a one-syllable Hangul surname (one letter raw, three jamo folded) is redacted alone as it already was when the same
name was stored with a plain space (round 3); the gate pass is unchanged. Verification condition unchanged, plus: with a
`displayName` of `Petrenko Ivan` or of one part only, both edges of the legal name are still redacted, and a legal
name stored with U+200B between its two parts redacts its surname alone.

Sources: PR #1416 review rounds (backlog 463).

## 465. Mutation gate: a mutant runs zero tests on some runs of the same code (2026-11-18)

**Closed (2027-01-02).** Verified already fixed on `main`: Section carries "RESOLVED by PR #1424 (2026-11-19)": mutation-gate.mjs re-mutates every zero-test mutant alone and fails the build on a second zero-test (partitionRetriedToolFailures); residual runner defect deliberately not fixed and documented in scripts/devops/mutation-gate-runbook.md.

**Symptoms.** On PR #1416 the diff mutation gate left one ArrowFunction mutant unverified (the runner executed zero
tests for it), and an earlier run of the same code left a different one. Both were killed when applied by hand
(emptying `inText` fails 31 specs, emptying the second reading's `toSource` fails 98). A mutant that runs no test reads
like coverage the gate never measured.

**Candidate fix.** Find why per-test coverage misses those mutants, and make the gate fail, not pass, on a mutant that
ran zero tests.

**Verify.** Two gate runs on the same head report the same mutant set, and a mutant with zero tests run is a failure.

Sources: PR #1416 verification notes.

**RESOLVED** by PR #1424 (2026-11-19), with one residual named below. The first-pass mutant and the
re-run's are matched by full mutant identity — file, the whole span, mutator, replacement
(`mutantKey`) — because a line commonly carries several mutants of one mutator, and a killed sibling
under a looser key marked its unkilled neighbour verified.

- **Same mutant set on one head: confirmed.** Two `@crm/api` diff runs on the same tree produced the same 230 mutants,
  identical per-mutant `coveredBy` and `static` flags, and differed only in which mutants timed out versus were killed
  (three each way). Nothing about the mutant SET is run-dependent.
- **Root cause (not this repo's code).** `@stryker-mutator/vitest-runner` asks Vitest which specs are "related" to the
  sandboxed copy of the mutated file; Vitest's `getTestDependencies` walks each spec's import graph through the module
  graph's cached transform result and returns early when a module has none, truncating the walk. With no spec left,
  `ctx.start()` throws `FILES_NOT_FOUND`, which the runner catches as "no tests found" and reports as a completed run
  with an empty test list — which Stryker records as `Survived`, `testsCompleted: 0`. The module graph is per-process
  mutable state, so the trigger is run order and concurrency, never the changed code.
- **Reproduced, with the decisive field.** On a large single-file diff (the whole of `content-gates.ts` treated as new,
  317 mutants) each of two runs produced exactly one zero-test mutant, at a different location each time. One of them
  carried Stryker's own perTest `coveredBy: 69` beside `testsCompleted: 0` — a coverage gap cannot look like that. Its
  isolated re-run killed it.
- **Shipped behaviour.** `mutation-gate.mjs` re-mutates every zero-test mutant alone (`retryToolFailures`, narrowed to
  the mutant's own line span) and fails the build only for the ones no test is recorded against the second time; a retry
  that writes no report is a could-not-run. The partition requires positive evidence of a test having run
  (`partitionRetriedToolFailures`), so a mutant missing from the retry report stays red.
- **Residual, deliberately not fixed:** the runner defect itself. The deterministic workaround (`vitest.related: false`)
  was measured and rejected — it also un-narrows Stryker's initial dry run, which then fails on specs that need a
  database. So the retry is a strong discriminator, not a proof. Full derivation and both measurements:
  `scripts/devops/mutation-gate-runbook.md`, "Tool failure vs a surviving mutant".

## 466. Contact scan cost is linear but unbounded on ZWSP-split names (2026-11-18)

**Closed (2026-12-24).** PR #1748: `MAX_NAME_SOURCES` caps the name sources, and past the cap the gate refuses the field; `contact-scan.timing.spec.ts` has the "(466)" case.

**Symptoms.** A stored name split by zero-width spaces into many short parts gives many sources. On a 40 000-char text
dense with near-hits, `scanContacts` (the submission gate) takes about 2.3 s and the redaction about 1.0 s, doubling
with the text. It is linear (no backtracking) and was on main before PR #1416, but a synchronous 2 s in the API is a
cheap slowdown for a user who can set their own `displayName`.

**Candidate fix.** Cap the number of sources (or of hits) per scan call, fail-closed: past the cap, redact or flag
rather than skip.

**Verify.** The worst ZWSP-split name at the field length limits, on a 40 000-char near-hit text, scans and redacts
under a fixed bound in `contact-scan.timing.spec.ts`.

**Status 2026-11-19: PARTIAL** by PR #1422 — the redaction half is capped, the gate half stays OPEN. `nameSources`
now returns `{ sources, capped }` and caps at the exported `MAX_NAME_SOURCES`; past the cap `findSpans` returns one
span over the whole field, so the field redacts whole and no source is run over the text — the fail-closed exit the
pass limit already took. A field holding no non-whitespace character is left as it is instead: `[REDACTED]` there
would read as a contact that was never present. The cap is asserted BY COUNT and by the redacted output in
`contact-scan.surname-first.spec.ts`, not by a timing bound.
**Still open:** `scanContacts` (the submission gate) is deliberately not capped — a hit past a cap would refuse
honest text, a dropped source would fail the gate open, and both are owner decisions on gate width. Its worst case
stays linear in the field length, bounded only by the existing run-part limit.

Sources: PR #1416 security review round 4, SR-M-1.

## 467. Arbeitnow page 1 sits within ~8.7% of the shared 10 MiB response ceiling (2026-11-19)

**Status: CLOSED 2026-11-21 by PR #1438.** The Arbeitnow per-source cap is now 24 MiB, and a run whose
average page size passes 80% of its cap raises a near-cap health warning. The first prod run after the
deploy read page 1 at 18.7 MB (78% of the cap). The warning reads the average page, not the largest
one; the per-page column is item 473. Original text below.

**Status: OPEN (historical).** The Arbeitnow per-source cap now equals `MAX_RESPONSE_BYTES_CEILING` (10 485 760 bytes):
live page 1 measured 9 569 670 bytes decoded on 2026-11-19, up from 4 209 793 on 2026-10-24, and the page
size cannot be chosen. A page past the ceiling fails the whole run as `PAYLOAD_TOO_LARGE` (no partial
collection) and no per-source lever is left. Options, each an owner decision: raise the shared ceiling;
a streaming or degrade-not-fail parse of an oversize page; or accept the failed run as the declared bound.
A parse at this size costs hundreds of ms and ~300 MB RSS (see 318); it was not measured on prod.
**Verify:** the decoded size of Arbeitnow page 1 on the latest prod run, and whether any run failed with
`PAYLOAD_TOO_LARGE`.

Sources: PR #1425 code review, spec review and second-opinion.

## 468. An HR re-submit restores a card the senior archived themselves (2026-11-19)

**Closed (2026-12-24).** PR #1698: `archived_by` and `resubmitted_at` exist; `createSubmittedInterviewCard` keeps a self-archived card archived and marks it, and the board shows the mark through `isResubmitted`.

**Open.** `ARCHIVED` does not record who archived a senior's interview card, so an HR re-submit of the
same opportunity restores a card the senior put away on purpose. Telling the two apart needs a marker
the schema does not have (an `archived_by` / `archive_reason` column, its DDL) plus an owner decision on
what a re-submit does with a self-archived card. Today's behaviour is the one the owner asked for (an HR
cancel archives the card only while it is in `SUBMITTED`).
**Verify:** the senior archives a card, HR re-submits the same opportunity; the card should stay archived
(or the senior should see it flagged as re-submitted). Today it comes back.

Sources: PR #1431, security review round 1 SR-L-4 (deferred, agreed in round 2).

## 469. Six ATS board files may hide the same zero-test mutant as SmartRecruiters (2026-11-19)

**Closed (2026-12-24).** PR #1680: Ashby, Greenhouse, Lever, Personio, Recruitee and Workable each have their own `*.boards.spec.ts` that pins the board list.

**Open (hypothesis).** The board tables for `ashby`, `greenhouse`, `lever`, `personio`, `recruitee` and
`workable` are built at module scope like the SmartRecruiters one, with no pins of their own. A mutant
there breaks the module import, every spec importing it fails at collection, and the mutation gate
records a survivor that "0 tests cover" (same class as 465). Only SmartRecruiters was measured and fixed
(an `await import(...)` load spec plus a board-table pin that imports nothing from the manifest).
**Verify:** one mutation-gate run scoped to each board file; a survivor with zero covering tests confirms it.

Sources: PR #1429 body ("Follow-up, not fixed here").

## 470. Availability closures never fire on prod (2026-11-19)

**Partly done (2026-12-24).** PR #1509: `expiryWindowMsFor`, `run-absence-producer.ts` and `coverageOf` expire postings that left a source, and `sitemap-jsonld.ts` reports `listingComplete`, with tests. **Left:** HTML collectors that read a listing plus details stay PARTIAL, and the closure count on production is not confirmed.

**Open.** Availability reconciliation is switched on (`JOB_AVAILABILITY_RECONCILE_ENABLED`, hourly), but
both closure paths need run coverage `FULL_INVENTORY` or `WINDOW`. `deriveCoverage` forces `PARTIAL` on
any quarantined or invalid item, and `FRESHNESS_MAX_AGE_MS` covers only `REMOTIVE_API` and `JOBICY_API`,
so every SUCCEEDED prod run is `PARTIAL` (all 882 at the time of the review) and nothing closes. The
owner's purpose, "a taken-down posting leaves the HR queue", is not delivered yet. The HTML sources are
`PARTIAL` by construction (detail budget), so a posting that leaves their sitemap is never closed either.
Related: 320 (Ashby unlisted postings), 472 (the coverage column is never written).
**Verify:** `SELECT coverage, count(*) FROM job_collection_runs WHERE outcome = 'SUCCEEDED' GROUP BY 1`
on prod, and the count of opportunities closed by availability reconciliation.

**Fix in review (branch `feature/vacancy-closure-coverage`, task `task-vacancy-closure-coverage`).**
A quarantined item that still names its posting is accounted for and no longer drops the inventory
claim; `NOT_AN_OPEN_VACANCY` is accounted for too; an item that names no posting, an invalid item, a
resumed, truncated, failed or `NOT_MODIFIED` run stays `PARTIAL`. Quarantined and held postings are
marked present in the run, so they are never read as absent. A sitemap read whole is the source's
inventory (`FULL_INVENTORY`). Every source has an expiry window (`expiryWindowMsFor`, 3 days by default,
longer for slow feeds), and a WINDOW record expires only after three successful WINDOW runs started
since it was last seen. At the end of a SUCCEEDED run the ledger enqueues absence work for the
reconciler. Not covered: listing-plus-detail HTML collectors stay `PARTIAL`.

**Accepted residuals after the security and code review rounds (PR #1509).** Each one fails safe, but
each one leaves something open:

- A WINDOW miss counts only for postings the feed can still reach (`FEED_DEPTH_MS`). TheirStack's depth
  is 7 days and its expiry window is 21, so its records in effect never window-expire. Only the 60-day
  retention sweep removes them. A TheirStack source configured below 7 days is not read.
- A capped run (`PAGE_CAP`, `CURSOR_CYCLE`) claims no coverage, and JSearch reads one page per run. So
  capped Arbeitnow, Himalayas, 4dayweek and JSearch runs expire less.
- A run whose not-open share is at most half still closes the postings it did not list.
- A finished run-absent row is re-armed in place. `FAILED` and `DEFERRED` rows are not, so they stay.
  Their number is bounded by failures and head moves.
- The absence enqueue still runs while a source is in drop-guard review. No review flag is stored,
  only a log line, so the enqueue cannot test for it.

**Verify:** no record of a `THEIRSTACK_API` source reaches `EXPIRED`. Each record has at most one `DONE`
`job_dirty_work` row with a run-absent reason.

Sources: PR #1426 review, SPEC-M-1; PR #1443 body (closed jobs).

## 471. `job_collection_runs` has no `quarantined` counter (2026-11-20)

**Closed (2026-12-24).** PR #1691: The `quarantined` column with its DDL and CHECKs is written by `JobRunLedger.finish` and counted in `received`; covered in the ledger and detector specs.

**Open.** A run's quarantined items are not counted anywhere persistent, so a source whose every item is
quarantined (for example a board that is 100% `MISSING_COMPANY`) reports `received = 0` and cannot be
told from an empty feed, and the health detectors cannot tell quarantine from schema drift. Proposal: a
`quarantined integer NOT NULL DEFAULT 0` column, both `ck_job_collection_runs_*` CHECKs extended
(`created + revised + unchanged + duplicates + invalid + quarantined = received` on SUCCEEDED;
`invalid + quarantined + persistence_errors <= received` for every outcome), threaded through
`terminalCounters`, `endRun`, `refusalOf` and the detectors. Needs staged DDL, deploy-workflow wiring and a
security review of the new CHECK; inert until the wiring lands.
**Verify:** a run of a source whose items are all quarantined stores a non-zero `received` and the same
number as `quarantined`.

Sources: PR #1434 body (Follow-ups).

## 472. `job_collection_runs.coverage` is never written (2026-11-20)

**Closed (2026-12-24).** PR #1509: `coverageOf` in `job-run-ledger.ts` writes the coverage column, with a spec.

**Open (pre-existing).** The column defaults to `'PARTIAL'` and no writer sets it, so the
`coverage = 'FULL_INVENTORY'` filter in the inventory counter updater can never match. Related: 470.
**Verify:** `SELECT DISTINCT coverage FROM job_collection_runs` returns only `PARTIAL`, and no code path
writes the column (grep its writers).

**Fix in review (branch `feature/vacancy-closure-coverage`).** `JobRunLedger.endRun` now writes the
column from the run's ending: the batch's coverage on SUCCEEDED, `PARTIAL` for every other outcome and
for a SUCCEEDED ending that makes no claim (`coverageOf`). No DDL: the column and enum already exist.

Sources: PR #1434 round 1, CR-L-4.

## 473. The near-cap payload warning reads the average page, not the largest (2026-11-21)

**Open (owner decision: DDL).** `RunMetrics.maxPageBytes` is tracked in memory but not stored; the
near-cap detector reads the run's average page size, so one oversize page among small ones can pass
unwarned. Proposal: a `job_collection_runs.max_page_bytes` column written by `endRun`, read by the
detector.
**Verify:** a run with one page near the cap and several small pages raises the near-cap warning.

Sources: PR #1438 body (Follow-ups).

## 474. The in-memory run report folds quarantined items into `invalid` (2026-11-20)

**Closed (2027-01-02).** Verified already fixed on `main`: Fixed by 1268059901 fix(api): close the vacancy-collection leftovers and store the vacancy seniority (#1923), 2026-12-25. toStoredReportCounts (reporting-provider.ts:262) now returns invalid = invalid + discarded and quarantined separately; job-run-ending.ts carries a quarantined field (own column, backlog 471).

**Open (pre-existing, low).** `toStoredReportCounts` adds quarantined items to the in-memory `RunReport`
`invalid` count, while the stored run row leaves them uncounted (see 471). The two reports of one run
disagree.
**Verify:** a run with quarantined items and no invalid ones; compare the in-memory report's `invalid` with
the stored row's `invalid`.

Sources: PR #1434 second-opinion round 2 (deepseek, L).

## 475. An HR enrolled in more than one team got an empty vacancy queue (2026-11-20)

**Closed (2026-12-24).** PR #1481: `resolveView` gives an HR the union of all own teams (`TEAMS` scope); `job-queue.hr-teams.integration.spec.ts` checks that each opportunity is listed exactly once.

**Open (observed, mechanism unproven).** In a local E2E database an HR enrolled in three teams received
`[]` from the vacancy queue instead of the union of its teams' opportunities, although one of its teams
had a `LEAD` match on the expected opportunity. Seen once, through cross-spec pollution of a shared
scratch database; PR #1431 touched no queue read path, so it was reported, not changed. If real, a
multi-team HR sees nothing (RBAC visibility).
**Verify:** seed an HR into two teams, each with a matched opportunity; the HR's queue read returns both.

Sources: PR #1431 body ("Observation for a follow-up").

## 476. Interviews board lock: no index on the senior, no lock on an empty board (2026-11-20)

**Closed (2026-12-24).** PR #1698: `idx_interviews_senior_id` exists and `lockSeniorBoard` first locks the senior's `users` row, so an empty board is serialised too.

**Open (low).** The board lock (`lockSeniorBoard`, row locks on the senior's interview rows) filters
interviews by senior with no index on that column (perf only; 8 prod rows at the time), and an empty board
has no rows to lock, so two concurrent first inserts on an empty board are not serialised.
**Verify:** `SELECT indexname FROM pg_indexes WHERE tablename = 'interviews'` lists no senior index; two
concurrent creates on an empty board can land the same position.

Sources: PR #1431 second-opinion round 6 (dropped as backlog items).

## 477. The admin sources page shows an `ACCESS_POLICY`-paused source as running (2026-11-19)

**Closed (2026-12-24).** PR #1686: `deriveSourceState` returns paused with the code `ACCESS_POLICY`, with a test.

**Open.** `deriveSourceState` in `apps/web` reads a card as `paused` only for a host pause, a future
`cooldownUntil` or `adminState = 'PAUSED'`, and surfaces `lastErrorCode` only on a paused card. An
`ACCESS_POLICY` pause (DOU, The Muse) sets no cooldown, so such a source reads `running` although every
run reports it as paused. UI change, behind the design gate.
**Verify:** with `DOU_RSS` paused `ACCESS_POLICY` on prod, the admin sources page shows it as paused with
its error code.

Sources: PR #1427 body.

## 478. Russian strings remain in job-sourcing errors (2026-11-19)

**Closed (2027-01-02).** Verified already fixed on `main`: Fixed by 0e9d39d712 fix(api): English messages in the job-sourcing errors (#1946), 2026-12-26. No Cyrillic remains in job-sourcing.service.ts, job-sourcing.controller.ts, job-sourcing.collector.ts or safe-failure-message.ts (grep clean; remaining Cyrillic in specs is fixture data, and api-json.observe.ts holds only a comment example).

**Partly done (2026-12-24).** PR #1681: `SourceRateLimitedError` and `JobSourceBudgetExhaustedError` are English now, but `job-sourcing.service.ts`, `job-sourcing.controller.ts`, `job-sourcing.collector.ts` and `safe-failure-message.ts` still hold Russian error messages. **Left:** Move the remaining Russian messages to coded errors or English.

**Open.** `SourceRateLimitedError` and the source-budget error still carry Russian text; the job-sourcing
module is not migrated to the language policy yet, which leaves existing strings until it is.
**Verify:** grep the job-sourcing module for Cyrillic letters in error messages.

Sources: PR #1427 body.

## 479. A Next Level Jobs page that fails to parse is never retried by id (2026-11-21)

**Closed (2027-01-02).** Verified already fixed on `main` during gardener Zone J audit.

**Open.** An unparseable job page is re-fetched only while it is still unseen; there is no per-id retry
budget, so a transient bad page can be lost for good.
**Verify:** a fixture page that fails once and parses on the second fetch ends up stored.

Sources: PR #1443 body (Follow-ups).

## 480. A persistent 5xx on the newest Next Level Jobs id pins the collection loop (2026-11-21)

**Closed (2027-01-02).** Verified already fixed on `main` during gardener Zone J audit.

**Open.** The newest-id loop goes through the shared metered fetch; a 410 is handled by task sources-16,
but a persistent 5xx on the newest id still stops progress past it on every run.
**Verify:** a fixture where the newest id answers 500 on every request; the run should still reach older ids.

Sources: PR #1443 delta review round 1, D-2.

## 481. Collector `invalidSamples` have no reader (2026-11-21)

**Closed (2026-12-24).** PR #1679: The run end writes a structured, redacted `collector_invalid_samples` log line; covered in `job-run-worker.spec.ts`.

**Open.** The Next Level Jobs collector records invalid samples (including "JSON-LD ok but no apply
button", which catches a renamed apply-button class), but nothing persists, logs or reads them, and they
share a cap of `MAX_SAMPLES = 5`. A silent dedup loss after a site redesign is invisible. Proposal: persist
or log the samples, or a button-miss counter read by source health.
**Verify:** a run with apply-button misses leaves a trace an ADMIN or the health check can read.

Sources: PR #1443 fix round 2 (D-3) and delta review round 2, L-1.

## 482. JustJoin.it detail budget never drains its inventory (2026-11-21)

**Open (owner decision).** JustJoin.it lists about 11 000 active jobs against 20 details a run, so coverage
never drains even at 4 runs a day (task sources-15 keeps the per-run bounds). Raising the budget is the
owner's call (request volume against a site whose terms prohibit automated extraction; risk accepted
2026-11-20).
**Verify:** stored JustJoin.it postings per day against the sitemap's job count.

Sources: PR #1444 body (Follow-ups).

## 483. The JustJoin.it sitemap parse is bounded by caps, not streamed (2026-11-21)

**Open.** The sitemap caps (including `MAX_XML_ELEMENTS`) sit about 1.8x above the measured size; past
about 20 000 active jobs every run fails loud as `PARSE_DRIFT`. Upgrade to a streaming parse (or parse in
the extraction worker) before raising the caps.
**Verify:** the JustJoin.it sitemap job count on prod against the cap; any `PARSE_DRIFT` run.

Sources: PR #1444 body (Follow-ups).

## 484. JSON-LD observation dates are mapped twice (2026-11-21)

**Closed (2026-12-24).** PR #1680: `mapSitePosting` in `sitemap-jsonld.ts` now calls the exported `jsonLdDates` of `listing-detail.collector.ts`; the inline mapping is gone.

**Open (cleanup).** `jsonLdDates` in the listing-detail collector and the inline mapping in
`mapSitePosting` do the same job; one exported helper would serve both.
**Verify:** grep both mappings; after the change one helper has both callers.

Sources: PR #1445 body (Follow-ups).

## 485. No Fluff Jobs JSON-LD `skills` objects raise harmless `FIELD_INVALID` issues (2026-11-21)

**Closed (2026-12-24).** PR #1680: The shared JSON-LD parser accepts `skills` as `{ name }` and DefinedTerm objects; `json-ld.spec.ts` pins it.

**Open (low).** No Fluff Jobs publishes `skills` as objects; the shared JSON-LD parser expects strings and
reports each as a `FIELD_INVALID` issue, which is noise in the run's issues.
**Verify:** a No Fluff Jobs run reports no `FIELD_INVALID` for `skills`.

Sources: PR #1445 body (Follow-ups).

## 486. The mutation gate fails confusingly when it runs during a `git push` (2026-11-21)

**Closed (2026-12-24).** PR #1648: `mutation-gate.mjs` reports a held build lock through `liveBuildLockHolder` and `isBuildLockFailure`; `test-mutation-gate-reporting.sh` has the "backlog 486" cases.

**Open (tooling).** The mutation gate and the pre-push hook use the same build-cache lock; a gate run
during a push fails with a misleading error. Run alone, it works.
**Verify:** start a gate run, push from the same checkout; the gate should wait or say the lock is held.

Sources: PR #1445 body (Follow-ups).

## 487. The reset-failures dialog has a 24x24 close button and no Cancel at 375 px (2026-11-21)

**Closed (2026-12-24).** PR #1790: The close control of the shared `DialogContent` in `dialog.tsx` is 44x44 (`h-11 w-11`), which meets the item's condition.

**Open (low, shared dialog primitive).** On the admin sources page at 375 px the reset-failures dialog's
close "×" is 24x24 (below the touch target size) and there is no Cancel button; Escape and an overlay
click both work.
**Verify:** open the dialog at 375 px; the close target is at least 44x44 or a Cancel button exists.

Sources: PR #1442 manual QA, QA-LOW-5.

## 488. SmartRecruiters reads one real hiring board (2026-11-21)

**Open (low).** `SMARTRECRUITERS_ATS` has one real hiring board; the `smartrecruiters` board is a CONTROL board.
A second real board needs its own capture and evidence file before it is added.
**Verify:** the `SMARTRECRUITERS_ATS` rows on prod list the boards; a second real board has an evidence file.

Sources: PR #1429 body.

## 489. Tailored batch read loads every base resume's full content for eligibility (2026-11-22)

**Closed (2026-12-24).** PR #1782: Verification stores `verified_text_latin`, and `tailored-resumes.service.ts` reads that flag; the spec "backlog 489: ... never selects the resume text" pins it.

**Open (low, perf).** The tailored batch GET, the PDF read and POST read each senior's whole base resume,
because the non-English eligibility check scans nearly the whole document. Store an eligibility flag per
verified base version, written at verification, and read only that.
**Verify:** the people read in the tailored service selects no `senior_resumes.content`; the eligibility
answer is unchanged for a non-English base.

Sources: PR #1462 fix round 1, item G (second-opinion finding).

## 490. A storage failure during a base-resume delete answers a generic 500 (2026-11-23)

**Closed (2026-12-24).** PR #1750: A failed storage erase answers 503 `RESUME_DELETE_STORAGE_FAILED` with `uk` and `en` catalog entries; `resume-dirty.integration.spec.ts` checks that the row stays and the retry deletes it.

**Open (low, UX).** Deleting a senior's base resume erases its stored files inside the delete transaction. When
storage fails or times out, the transaction rolls back and the row is kept (correct), but the client gets a
generic 500 with no error code, so the UI cannot say "storage is unavailable, try again". Answer a 503 with a coded
error and add its `uk` and `en` message to the catalog.
**Verify:** a delete whose storage erase fails answers 503 with the new code, the row is still there, and a retry
after storage recovers deletes it.

Sources: PR #1462 review round 3, CR-L-4 (code-reviewer).

## 491. The bookmarklet has no site profiles for Lever, Workable, Ashby, Djinni or signed-in LinkedIn (2026-11-24)

**Open (medium, coverage).** The external vacancy intake spec lists seven site profiles for the bookmarklet:
DOU, LinkedIn job view, Greenhouse, Lever, Workable, Ashby and Djinni. PR #1484 ships DOU, Greenhouse and the
public (signed-out) LinkedIn job page, each built from a saved copy of a real page. The signed-in LinkedIn job
view uses other markup and goes the generic way, as do Lever, Workable, Ashby and Djinni (through JSON-LD
`JobPosting`, the generic reader, or the page text the CRM parses). Djinni and signed-in LinkedIn come first,
because the spec's goal names them. Each profile needs a saved real page as its fixture; selectors guessed
without one are not added.
**Verify:** for each new site, a saved real page in `apps/web/app/bookmarklet/__fixtures__/` gives
`recognition: 'recognized'` with the title, company and description read by its profile.

Sources: PR #1484 spec review, SPR-M-1 (spec-reviewer); PR #1484 manual QA, QA-MED-2.

## 492. The bookmarklet install steps on a phone describe a desktop browser (2026-11-24)

**Closed (2026-12-24).** PR #1790: `browserOf` in `BookmarkletInstallDialog.tsx` detects Android and iOS and shows phone steps without the drag link, with tests.

**Open (low, UX).** The "To CRM" install dialog picks its steps from the browser family only (Chromium, Firefox,
Safari), so a phone gets desktop steps: a keyboard shortcut for the bookmark manager and dragging to a bookmarks
bar, neither of which exists on Android Chrome or iOS Safari. Mobile browsers can still run a bookmarklet that
was saved by editing a bookmark's address. Either show mobile steps (save any page, edit the bookmark, paste the
script as its address; run it from the address bar by its name) or say that installing works on a computer.
**Verify:** open the install dialog with an Android Chrome or iOS Safari user agent; the steps shown can be
followed on that device.

Sources: PR #1484 manual QA, QA-LOW-1.

## 493. The mutation gate turns a budget timeout into a BLOCK on Windows (2026-11-25)

**Closed (2026-12-24).** PR #1648: `cleanupSandbox` in `mutation-gate.mjs` catches and logs a failed `rmSync`, so a timeout keeps exit 2; `test-mutation-gate-reporting.sh` has the "backlog 493" case.

**Open (medium, DevOps).** When `scripts/devops/mutation-gate.mjs` runs out of its time budget, it kills Stryker
and then removes the package's `.stryker-tmp` sandbox with an unguarded `rmSync` in the child `close` handler.
On Windows the killed workers still hold files in the sandbox, so `rmSync` throws `EBUSY`. The uncaught throw
ends the process with exit 1, which `pre:bash:mutation-gate` reads as a real finding (BLOCK) instead of the
timeout's exit 2 (SKIP). A push from Windows is then refused with no survivor behind it. Guard that cleanup
(catch, log, continue) so a timeout always ends as exit 2; a leftover sandbox is removed by the next run.
**Verify:** on Windows, a `--changed` run that exceeds its budget exits 2 and prints the timeout note, and the
pre-push gate reports SKIP, not BLOCK.

Sources: PR #1508 review, CR-M-2 (code-reviewer); the coder's push attempts on `feature/vacancy-queue-sort`.

## 494. The shared Select trigger shows its focus ring on mouse focus too (2026-11-25)

**Closed (2026-12-24).** PR #1790: The trigger in `select.tsx` has only a `focus-visible:ring-2` ring; the `focus:` ring is gone.

**Open (low, UI).** The trigger of the shared `Select` (`apps/web/app/components/ui/select.tsx`) draws a 1 px
focus ring on `:focus`, so it also appears after a mouse click. Other toolbar controls draw a 2 px ring on
`:focus-visible` only, so a Select next to them looks different and flashes a ring on click. Change the shared
component to the 2 px `focus-visible` ring; every Select in the app picks it up.
**Verify:** clicking a Select trigger shows no ring; tabbing to it shows the same 2 px ring as the neighbouring
toolbar controls, on light and dark themes.

Sources: PR #1508 design review, UX-L-1 (ui-ux-designer).

## 495. Integration specs wait on real clocks for 10–24 s per test (2026-11-28)

**Closed (2026-12-24).** PR #1591, #1760: `writerPace` in the verification integration specs is replaced by an instant pace, and `shorten-lock-timeout.ts` shortens the lock waits in the DDL and period-month specs; the outcomes are still asserted. The times were read from code, not measured in a CI log.

**Human-planned (medium, Coder + AutoTest; touches service timeouts).** Several Postgres integration
specs spend most of their time waiting out a real timeout instead of a configured short one. Measured on
PR run 45849497324 (`--reporter=verbose`): `verification-runner.integration.spec.ts` "writer unavailable"
and "a run that fails at the writer uploads nothing" take exactly 20.0 s each, "re-submit from
AWAITING_CONFIRM" 24.1 s; the forward-DDL partial-index specs for `job_dirty_work` take 12.0 s each; the
`transactions.tx_date NOT NULL` "fails fast (lock_timeout …)" case 10.0 s; the recompute-worker
"infrastructure failure is RETRY" case 15.1 s; `createDrizzleModelHealthStore` "a write blocked by a lock"
3.0 s ×4. Together about 130 s of integration time. Shortening them means injecting a smaller writer /
lock timeout into the service under test (or fake timers where no real DB wait is involved), which can
change product defaults — not a gardener auto-fix.
**Verify:** the verbose integration log lists none of these cases at ≥ 10 s, and each still asserts the
same outcome (FAILED WRITER_UNAVAILABLE, the `lock_timeout` refusal, RETRY).

Sources: Codebase Gardener run 2026-11-28 (CI timing audit).

## 496. The apps/api unit suite spends twice as long importing as testing (2026-11-28)

**Progress (2027-01-02, still open).** PR #2080 added `stub-heavy-packages.ts` across 48 free API unit specs (-23% import time, -15% CPU); PR #2082 extracted job-sourcing and `detect-mime.util.ts` leaves (static module loads across 1,007 specs cut from 92,371 to 70,678, -23.5%; runtime import cycles 7 -> 6).

**Human-planned (medium, Coder).** The apps/api vitest run (job `quality_core`, before PR #1516) reports
`Duration 497.56s (transform 39.72s, import 900.20s, tests 430.59s)` over 782 files: module loading costs
more than the tests themselves (wide barrel imports pulling the Nest module graph into unit specs is the
likely cause, unproven). Slowest files: `contact-scan.round4.spec.ts` 50.4 s (a 20 000-generated-texts
property loop), `resume-text-extraction.service.spec.ts` 35.9 s, `app.module.container.spec.ts` 34.1 s,
`next-slot.spec.ts` 18.7 s plus two more tz projects (12.9 s / 14.8 s). Lowering a property-test iteration
count weakens the test and is the owner's call; trimming import graphs is a refactor.
**Verify:** the same Duration line shows `import` below `tests`, with the same file and test counts.

Sources: Codebase Gardener run 2026-11-28 (CI timing audit).

## 497. The ledger concurrency spec runs 1000 iterations (124 s) on every PR (2026-11-28)

**Closed (2026-12-24).** PR #1657: `ci.yml` sets `T3_CONCURRENCY_ITERATIONS` to 200 for PR runs and `ledger-concurrency-nightly.yml` keeps 1000.

**Human-planned (low, owner decision).** `job-run-ledger.concurrency.integration.spec.ts` "1000 iterations,
no deadlock" takes 124.4 s per PR run; the count comes from `T3_CONCURRENCY_ITERATIONS` (default 1000).
PR #1516 gives it its own integration leg so it no longer lengthens a hash shard. Whether every PR needs
1000 iterations (versus a lower PR count and the full count nightly) is a coverage trade-off for the owner.
**Verify:** the owner's choice is recorded on this entry; if the PR count is lowered, the ledger leg's
log shows the lower iteration count and a nightly run still sets `T3_CONCURRENCY_ITERATIONS=1000`.

Sources: Codebase Gardener run 2026-11-28 (CI timing audit).

## 498. The legal knowledge files are still in Russian (2026-11-28)

**Closed (2026-12-24).** PR #1647: The legal knowledge files named by the item are in English on main; the remaining Cyrillic is Ukrainian legal terms and names.

**Open (low, owner; Legal reviews the translation).** `.claude/knowledge/legal/domain-lessons.md` and both `cross-cutting/` files
(`citation-rules.md`, `escalation-zones.md`) are Russian prose the Legal agent reads as rules. The gardener
translated only the README: these carry legal conclusions and citation rules where a translation slip
changes meaning. The knowledge-base README makes the owner its maintainer (the Legal agent does not edit
it), so the translation goes through an owner PR that the Legal agent reviews; keep Ukrainian statute names and quotes in
the original.
**Verify:** the Cyrillic left in those files is Ukrainian legal terms or quotations only.

Sources: Codebase Gardener run 2026-11-28 (meta audit).

## 499. The PR template has no `## Concurrency design` slot (2026-12-02)

**Closed (2026-12-24).** PR #1653: The pull request template has the `## Concurrency design` section and the `### Accepted (stop rule)` slot.

**Open (low, DevOps or Master).** `contracts.md` §2.3 makes the PR body mirror the task file's
`## Concurrency design` section on critical-zone check-then-write PRs, and §4.2 adds a PR-body section
`### Accepted (stop rule)`. `.github/pull_request_template.md` offers neither heading, so Master types
them by hand. The template is outside the architect zone, so the review-convergence PR did not edit it.
Add both as optional headings with a one-line "delete if not a §2.1 check-then-write PR" hint.
**Verify:** `grep -n "Concurrency design\|Accepted (stop rule)" .github/pull_request_template.md` prints two lines.

Sources: PR #1562 review (second opinion, item M10).

## 500. The mutation gate drops survivors seen only on the retry pass (2026-12-02)

**Closed (2026-12-24).** PR #1769: `retrySurvivorsForFirstPass` in `mutation-gate.mjs` keeps retry-only survivors, the summary lists the zero-test mutants, and `test-mutation-gate-reporting.sh` pins it.

**Open (low, DevOps).** On PR #1559 (fix round 10) the diff mutation gate reported no survivors while three
mutants in the team-membership util survived only on its retry pass; they were checked by hand and killed by
a test. The retry step that re-runs first-pass survivors keeps only the mutants still alive on both passes, so
a mutant that survives only the retry is silently dropped. Separately, a mutant whose test run fails to start
(0 tests run) is reported as a tool failure and exits 1 without naming the mutant as killed or survived.
**Verify:** a gate run where a mutant survives only the retry pass lists it as a survivor and fails; a
tool-failure mutant is named in the report.

Sources: PR #1559 fix rounds 10-11.

## 501. Removing a team member takes no derived-dirty mark and 404s on an uppercase user id (2026-12-02)

**Closed (2026-12-24).** PR #1744, #1756: `removeTeamMember` lowercases the id and calls `markSeniorDirty` after the row write; `reconcileSeniorTeamTx` lowercases the HR ids.

**Open (low, Coder).** `removeTeamMember` (teams) writes the membership row but never marks the senior's derived
data dirty, unlike every add and archive path after PR #1559. It also compares the route's user id with the
stored (lowercase) id as a plain string, so an uppercase uuid that the request schema accepts answers
`TEAM_MEMBER_NOT_FOUND`. Some other main-branch paths still compare raw body or route uuids the same way
(review findings SR-R10-L-1, SR-R10-L-2). Both are main behaviour, out of PR #1559's scope.
**Verify:** removing a member marks the senior dirty after the row write; the remove and the other uuid
compares succeed with an uppercase id (unit tests).

Sources: PR #1559 review rounds 10-11.

## 502. Lock-order exceptions accepted under the stop rule on the MANAGER write paths (2026-12-02)

**Closed (2026-12-25).** The last exception, `reconcileSeniorTeamTx`, is named in the `enqueueDerivedDirty` docblock
together with the hire path (PR #1744). The others were fixed in PR #1620, #1732 and #1744.

**Open (low, Coder; no data loss in any case).** Accepted under the owner stop rule (2026-12-01) and the
2026-12-02 decision (LOW/MED lock-order findings without data loss go to the backlog). The documented order is
user rows, then team rows, then the derived-dirty advisory lock. Known exceptions, each a possible deadlock
that Postgres resolves by aborting one transaction:

- SO-R7-E2: the project staff lock answers the exclusivity 403 before the senior not-found / role / archived
  checks, so a senior an ADMIN deletes concurrently gets a 403 instead of a 404.
- SR-R8-L-1: an ADMIN senior-team reconcile with `hrIds` locks the team row before the HR user rows.
- R9-L-1 (same on main): `rotateSenior` and `archiveDropTeam` lock the drop team's senior membership row and
  the team row in opposite orders.
- A MANAGER add of a JUNIOR or HR user to a DROP team locks the added user before the team's DROP user row.
- R12-SR-L-1: `addTeamMember` locks the senior's user row (notification FK) after the team row, while a
  MANAGER edit of their senior with `teamTelegramChannel` locks senior, then team: worst case a 500 on the
  edit or dropped add notifications.
- `ProjectsService.create` takes the derived-dirty advisory lock before the approval and notification inserts
  lock user rows (main behaviour).
  **Verify:** each path takes its locks in the documented order (call-order unit tests), or the exception is
  named in the `enqueueDerivedDirty` docblock.

Sources: PR #1559 review rounds 7-12.

## 503. Small leftovers from PR #1559 (2026-12-02)

**Closed (2026-12-24).** The `addTeamMember` comment covers both branches, and `assertCanJoinTeam` refuses an archived user.

**Open (low, Coder).** (a) R13-SR-L-1: the round-12 comment on the ADMIN/HR add to a DROP team says the
membership insert takes the team row through its foreign key; on the reactivation branch the code updates the
old membership row and takes no team-row lock. Reword the comment. (b) Adding an archived user to a team is
not refused at the API; decide whether it should be (with the archived-user refusal used for projects).
**Verify:** (a) the comment names both branches; (b) a decision is recorded, and if refused, a unit test pins it.

Sources: PR #1559 review rounds 9 and 13.

## 504. Web UI for manager salary-expense attribution (2026-12-06)

**Partly done (2026-12-24).** Part (a) is on main: `ExpenseScopeFields.tsx` gives the expense scope and category. **Left:** Parts (b) conflict flag, (c) manager attribution edit control and (d) salary month gap screen have no code in `apps/web/app`.

**Open (low, Coder).** PR #1598 ships the API only. The web app needs: (a) the scope and category selectors on
the company expense form (today a missing scope books GENERAL and a missing category OTHER), (b) the
`salary_override_conflict` flag on a junior SALARY row (the junior's active projects carry differing salary
overrides), shown to ADMIN only, (c) the ADMIN row-edit control that calls the transaction manager-attribution
endpoint, and (d) a NEW ADMIN view for the salary-month gap report (`GET /api/finance/salary-month-gap`, the
backfill action): no web code calls that endpoint today, so this is a new screen, not a column on an existing
one. It lists each missing receiver, including the `MISSING_MONTHLY_SALARY` reason with a null expected amount.
Mixed managers set no flag (the snapshot stays empty); a manager-conflict indicator would be new work, not part
of this item. Until (d) ships, a junior without a salary is visible only through that API and the cron's warning
log line.
**Verify:** each of (a)-(d) is reachable in the UI for ADMIN and hidden for other roles; the conflict flag in (b)
appears for a SALARY row with `salary_override_conflict` true; an E2E or component test pins the gap view and
its reason display.

Sources: PR #1598 review round 1 (SPEC-M findings), task-1598-fix2; round 2 (SO2-2, SPEC-L-4, CR2-L-2).

## 505. CD-1 / CD-2: reads outside the salary attribution transaction or lock order (2026-12-06)

**Open (low, Coder).** Junior salary attribution reads project memberships and the project manager inside the
salary insert transaction without locking them. Memberships are written by ADMIN, HR and MANAGER through the
project-members service, and the project manager by the project service; a write that commits between the
read and the insert changes nothing already booked but can attribute that month's salary to the previous
manager. Decide whether the read takes a share lock on the membership rows, or the race is accepted and
documented.
CD-2 (same PR, same window): the salary cron reads the amount (`monthlySalary`, project salary overrides) before
the per-receiver insert transaction and the attribution inside it. A salary or override change that commits in
between books the old amount with the current attribution. The window is one cron run and ADMIN can correct the
row. Decide whether the amount is re-read inside the insert transaction, or the window is accepted.
**Verify:** a decision is recorded for CD-1 and CD-2; if locked, a unit test pins the lock and the concurrency
design names every membership writer; if the amount moves inside the transaction, a unit test pins that read.

Sources: PR #1598 review round 1 (CD-1 in Concurrency design), task-1598-fix2 item 6; round 2 SR-L-4 (CD-2).

## 506. Make monthlySalary required for JUNIOR (2026-12-06)

**Closed (2026-12-24).** PR #1604: `refineMonthlySalaryRequired` in `salary-required.ts` is used by the create and update schemas, the API answers `MONTHLY_SALARY_REQUIRED`, and API and web tests cover it.

**Open (medium, Coder).** Owner decision (A3, 2026-12-06): every junior must have a monthly salary. PR #1598
only stops accruing a guessed amount and lists such juniors in the salary-month gap report with reason
`MISSING_MONTHLY_SALARY`. This item is the root fix. A separate PR makes the field required: Zod validation on
create, on role change to JUNIOR, and on update (clearing monthlySalary on a JUNIOR), a data check for existing
juniors without a salary, and the UI form change.
**Verify:** creating a JUNIOR, switching a user to JUNIOR, or updating a JUNIOR to clear monthlySalary is refused
with a typed error (unit + integration 400); the gap report has no `MISSING_MONTHLY_SALARY` rows on a clean seed.

Sources: owner decision 2026-12-06 in task-1598-fix2; PR #1598; round 2 SPEC-L-5.

## 507. History for project memberships and the project manager (2026-12-06)

**Open (low, Coder/Architect).** Salary attribution for a past month filters memberships by their join and
leave dates, but project status and the project manager have no history: a re-run or a late salary for an
old month uses the current project manager and status. Decide whether to keep a manager/status history table
(or snapshot on membership change) so attribution for a past month uses the values of that month.
Two related gaps from the same review:

- The salary amount, the accrued population and the `MISSING_MONTHLY_SALARY` list use the junior's CURRENT
  memberships (open, no leave date), while the manager snapshot uses the memberships covering the salary month.
  A junior who leaves one of two projects during the month is paid from the remaining project's override, while
  the snapshot still sees both. Main computed the amount the same way, so this is not a regression. Decide
  whether the amount should read the month's memberships too.
- A junior who switches projects mid-month with two different managers gets an empty manager snapshot (mixed
  managers); ADMIN sets it through the row edit. Option: prefer the project still open at month end.

**Verify:** a decision is recorded (ADR or backlog note); if built, a unit test attributes a past month to the
manager of that month after the manager changed, a test pins which memberships the amount reads, and a test pins
the mid-month switch case.

Sources: PR #1598 review round 1, task-1598-fix2 item 2; round 2 SPEC-L-6, SO2-4.

## 508. Split three oversized finance unit specs (2026-12-06)

**Closed (2027-01-02).** PR #2075: split `salary-payment.service.spec.ts` (802 lines) into `salary-payment.service.spec.ts` (430 lines) and `salary-payment.flip.spec.ts` (412 lines), preserving all 63 cases across all three timezones plus 4-role RBAC coverage.

**Open (low, Coder).** `salary-month-gap.unit.spec.ts`, `salary-payment.service.spec.ts` and
`salary-archived-receiver.unit.spec.ts` were already over 800 lines on main and grew in PR #1598. Split each by
behaviour into sibling specs (for example by the method or the rule under test), keeping the shared harness in
one helper module. No behaviour change; the case count stays the same.
**Verify:** each of the three files and every new sibling is at or under 800 lines; the unit suite case count is
unchanged before and after the split.

Sources: PR #1598 review round 2 (SO2-7).

## 509. Surface the rows the profit layer drops by its guards (2026-12-06)

**Closed (2027-01-02).** Verified `readUncountedProfitRows` already bounded on `main` during gardener Zone F audit; `partner-accounts.service.ts` fan-out also bounded to 4 via `mapAtMost` in PR #2076.

**Open (medium, Coder).** The profit-layer read (`readManagerEarned`, `readProjectNetProfit`, row rule
`isProfitRowCounted`) silently drops a post-cutoff row of an earned class when a snapshot it needs is missing:

- an income without `seniorSharePercent` or `dropSharePercent` (out of `earned` and out of project net profit
  too, so a legacy-shaped income written after the `2026-12` cutoff by a writer that did not snapshot shares
  leaves the project figure as well);
- a row with `managerId` set but `managerSharePercent` null, or a profit row with no manager at all (out of
  every manager's `earned`; a project row still counts in project net profit).

Nothing reports these rows, so a manager's figure can be low without a trace. Add a read that counts (and
lists, for ADMIN) such rows per manager / project / period, so the PR 7b balance screen and the PR 9 partner
accounts can warn next to the figure.
**Verify:** on a scratch DB, a post-cutoff accepted income with a null drop share, and a project expense with a
manager but no manager share, each appear in the new read and in neither `readManagerEarned` sum; a fully
snapshotted row does not appear.

Sources: PR #1600 review round 1 (SO1-2, SPEC-L-3); manager-role plan PR 6.

## 510. Split company-account.service.spec.ts and payout-settlement.service.ts (2026-12-06)

**Closed (2026-12-24).** PR #1689: `payout-settlement.service.ts` is 715 lines, and `company-account.service.spec.ts` was deleted together with its service.

**Open (low, Coder).** Two finance files are over 800 lines on main. `company-account.service.spec.ts` is a unit
spec that no backlog item covers. `payout-settlement.service.ts` is a production file already named in item 379; it
needs a seam chosen by a person (`decomposing-large-code`) because it is on the settlement path. PR #1601 moved the
paid-income column map out of the service instead of growing it, and did not split either file. Split the spec by
behaviour into sibling specs with a shared harness module; split the service along the seam item 379 chooses. No
behaviour change.
**Verify:** both files and every new sibling are at or under 800 lines; the unit suite case count is unchanged before
and after the split.

Sources: PR #1601 review round 1 (SPEC-L-4); item 379.

## 511. `GET /transactions/:id` with a non-UUID id answers 500 instead of 400 (2026-12-06)

**Closed (2027-01-02).** Verified already fixed on `main`: Fixed by aa2497d8bb fix(finance): one date rule for every manual cash row and a real 400 for a bad id (#1926), 2026-12-26 - after the item's 2026-12-25 cause note. TransactionsController :id params carry ParseUUIDPipe (transactions.controller.ts:114, 156, 184, ...), so a non-UUID answers 400.

**Open (low, Coder).** A request for a single transaction whose id is not a UUID answers 500 for every role (QA
measured it as ADMIN and MANAGER); the cause is not yet traced. The id is a path parameter at a trust boundary: validate
it as a UUID before the read (the way other `:id` routes parse their params) and answer 400 with the shared
validation error envelope.
**Verify:** `GET /transactions/not-a-uuid` answers 400 for ADMIN and for MANAGER; a well-formed unknown UUID still
answers 404; a unit test covers the parse.

**Cause (2026-12-25):** the `:id` params of `TransactionsController` have no `ParseUUIDPipe`. Item 371 lists the same
gap for the other finance controllers; fix both together.

Sources: PR #1601 QA review round 3 (pre-existing, both roles).

## 512. `/finance` touch targets under 44 px at 390 px width (2026-12-06)

**Closed (2027-01-02).** Verified already fixed on `main`: Fixed by c5d1d3c2d6 fix(web): small screen defects, finance control sizes ... (#2036), 2026-12-28: TransactionsTable.tsx filter controls are h-8 max-lg:min-h-11 (44 px below lg), and the TransactionRow project link under the party cell has max-lg:py-3.5 (>=44 px hit area at 390 px).

**Open (low, Coder + ui-ux-designer).** On a 390 px viewport the `/finance` filter buttons are 32 px high and the
project links under the party cell are 16 px high, below the 44 px mobile target of `responsive-design.md`. The
defect is the same for every role. Raise the hit area on mobile (padding or a larger hit box, not a larger font)
without changing the laptop and large layouts.
**Verify:** at 390 px every `/finance` filter button and project link has a hit area of at least 44 × 44 px
(Playwright bounding box); at 1440 px the table layout is unchanged.

Sources: PR #1601 QA review round 3 (pre-existing).

## 513. `SegmentedToggle` tabs 24 px tall on mobile (2026-12-09)

**Closed (2026-12-24).** PR #1790: `segmented-toggle.tsx` has `min-h-11 min-w-11` below the `lg` breakpoint.

**Open (low, Coder + ui-ux-designer).** The shared `SegmentedToggle` renders tabs 24 px tall on a 375 px viewport,
below the 44 px mobile target of `responsive-design.md`. It is shared by many callers, so the fix is one change in
the component (a larger hit box on mobile, not a larger font), checked on every caller.
**Verify:** at 375 px every `SegmentedToggle` tab has a hit area of at least 44 × 44 px (Playwright bounding box);
the laptop layout is unchanged.

Sources: PR #1608 QA review round 2 (QA-R2-L-2, accepted under the stop rule).

## 514. Show the manager's share of net profit on the MANAGER profile (2026-12-09)

**Closed (2026-12-24).** PR #1759: `OverviewTab.tsx` renders the manager share card, and `manager-share-profile.spec.ts` covers it.

**Open (low, Coder).** An ADMIN sets a MANAGER's share of net profit when creating the user, but the user profile
does not show it afterwards; the only way to see it is the edit dialog.
**Verify:** an ADMIN opening a MANAGER profile sees the share; no other role sees it (unit + E2E).

Sources: PR #1611 QA review round 1 (QA-LOW-2, accepted under the stop rule).

## 515. Partner-accounts row header reads as the button label (2026-12-09)

**Closed (2026-12-24).** PR #1762: In `PartnerAccountsSection.tsx` the button is named by the manager's name and the details text is an `aria-describedby` hint.

**Open (low, Coder).** In the ADMIN partner-accounts table the manager's name is a button whose accessible name is
"Account details for {name}". Because the button sits in the row header, a screen reader announces that whole
phrase before every amount in the row. Label-in-name holds, so it is not a WCAG failure; it is noise.
**Verify:** a screen reader (or the accessibility tree) announces the row header as the manager's name, and the
button still announces that it opens the details.

Sources: PR #1608 second-opinion round 3 (SO-R3-2, accepted under the stop rule).

## 516. Harden the MANAGER E2E helpers (2026-12-09)

**Closed (2026-12-24).** PR #1786: `manager-role.spec.ts` asserts the ToS form and the onboarding status, uses UUID ids and logs in again in `finally`. The repeat run was not executed in this audit.

**Open (low, AutoTest).** The MANAGER helpers in `apps/e2e/tests/manager-role.spec.ts` have small gaps: the
not-onboarded ToS case does not assert the accept form itself, the `/tos/current` mock uses non-UUID ids, the
real-stack helper does not assert the onboarding status after the ToS, and the ADMIN re-login is not in a `finally`.
**Verify:** each gap is closed in the spec, and the spec passes `--repeat-each=3`.

Sources: PR #1610 review rounds 2–4 (SPEC-R2-L-1, SO-R3-1..3, SO-R4-1, SO-R4-2, accepted under the stop rule).

## 517. Partner-accounts badge row has no row header below 1280 (2026-12-09)

**Closed (2026-12-24).** PR #1762: The badge and unknown-balance rows in `PartnerAccountsSection.tsx` have `headers={nameId}`.

**Open (low, Coder + a11y).** Below `xl` (1280) the status badges of a manager sit in their own full-width row
under the manager row, with no row header. A screen-reader user moving by cell hears the badges without the
manager's name; the only link is `aria-describedby` on the name cell, and each flagged manager adds a second row
to the table's row count. The "balance unknown" row uses the same pattern.
**Verify:** at 768 and 1024 a screen reader announces the manager's name with the badges (row header or
`headers` attribute), and the unknown-balance row follows the same fix.

Source: PR #1608 review round 4 (SO-R4-3).

## 518. Shared CRM dialog does not return focus to its opener (2026-12-09)

**Closed (2026-12-24).** PR #1790: `useReturnFocus` is used by `crm-dialog.tsx` and `alert-dialog.tsx`; `dialog-return-focus.test.tsx` covers it.

**Open (low, Coder + a11y).** `CrmDialogContent` (43 callers) and `AlertDialogContent` (19 callers) do not return
focus to the element that opened them when the dialog was opened by state, not by a Radix trigger: focus drops to
`<body>` on close.
`DialogContent` and `SheetContent` already do this through the `useReturnFocus` hook (PR #1608).
**Verify:** a state-opened `CrmDialogContent` or `AlertDialogContent` returns focus to its opener on Esc and on the close button, and a
caller that prevents the close auto-focus keeps control (unit test).

Sources: PR #1608 review rounds 4–5 (QA-R4-L-2, QA-R5-L-2, pre-existing).

## 519. Finance row "attach receipt" opens the detail dialog from the keyboard (2026-12-09)

**Closed (2026-12-24).** PR #1813: The key handler of `TransactionRow` returns when `e.target !== e.currentTarget`, so keys on inner controls do not open the row.

**Open (low, Coder).** On a finance transaction row, Enter or Space on the «Attach receipt» button opens the
transaction detail dialog instead of the attach-receipt sheet; a mouse click works. The row's keyboard handler
most likely catches the key event before the button does.
**Verify:** Enter and Space on the button open the attach-receipt sheet and not the detail dialog (unit or E2E
test), and Enter on the row itself still opens the detail.

Source: PR #1608 review round 4 (QA-R4-L-3, pre-existing).

## 520. Company account card: a large USDT balance has no overflow guard (2026-12-10)

**Closed (2026-12-24).** Obsolete. PR #1677: The company account card was removed with the Company Account UI; `/stats` no longer has it.

**Open (low, Coder).** On ADMIN `/stats` the company account card prints its USDT balance on one line at a fixed
`text-2xl`, with no container-based size step, wrap rule or compact format. The card sits in the narrow side
column next to the chart from `lg`, so an 8-digit balance plus the `USDT` suffix can run past the card padding
there. The stat cards above it already size their value by the card's width (`@container`) and stay inside it.
**Verify:** with an 8-digit balance (`12,345,678.90 USDT`) the figure stays on one line inside the card at
1024, 1280, 1440 and 1920, and at 320 and 768 (E2E overflow check like the stat-card one).

Source: PR #1608 review round 8 (SO-R8-L-4, pre-existing).

## 521. Stats KPI cards print a negative amount as `$-1,234.00` (2026-12-10)

**Closed (2026-12-24).** PR #1762: All KPI cards on `/stats` use `formatUsd`, covered by `format-usd.test.ts`.

**Open (low, Coder).** The ADMIN `/stats` KPI cards (net balance and the last-month figures) build the amount as
`$` followed by the number formatted with `toLocaleString`, so a negative value reads `$-67,985,724.00`: the sign
sits after the currency symbol. The partner-account figures already print `−$40.00` through their own
formatter. One money formatter for the page would fix both the sign position and the minus glyph.
**Verify:** a negative net balance shows `−$67,985,724.00` (sign before the symbol) in `uk` and `en`, positive
amounts are unchanged, and a unit test covers zero, positive and negative values.

Source: PR #1608 review round 8 (QA-R8-LOW-3, pre-existing).

## 522. Finance chart y-axis labels lose the `$` with 8-digit data (2026-12-10)

**Closed (2026-12-24).** PR #1762: The `YAxis` in `FinanceChart.tsx` uses the compact `formatUsdTick`.

**Open (low, Coder).** On the `/stats` finance chart, with 8-digit figures the y-axis tick labels are cut at the left
edge of the plot area: the `$` prefix is no longer visible. The axis has a fixed width, so longer labels
overflow it. The behaviour is identical on `origin/main`; the partner-accounts change did not
introduce it.
**Verify:** with an 8-digit series, every y-axis tick shows its full label including the `$` at 320, 768, 1024, 1280,
1440 and 1920 (axis width grows with the longest label, or ticks switch to a compact format).

Source: PR #1608 review round 9 (QA-R9-LOW-4, pre-existing).

## 523. No HTTP test covers MANAGER `DROP_PENDING_PAYOUT` read or settle (2026-12-10)

**Closed (2027-01-02).** Verified already fixed on `main`: Added by a23a4d2fb9 test: close the lane T test gaps, split three salary specs, harden two gates (#1968), 2026-12-26: manager-cash-settle.rbac.integration.spec.ts:215 "DROP_PENDING_PAYOUT: he reads and settles his own; another manager's is absent and refused".

**Open (low, Coder).** A MANAGER reads his `DROP_PENDING_PAYOUT` rows through `GET /transactions` and settles them
through `settleCompanyBySourceTransaction`. Both go through the same `managerMoneyScope` predicate and settle
policy as the `SENIOR_PENDING_PAYOUT` rows, which have HTTP integration tests. The DROP rows are covered only at
the unit level (`manager-money-scope.util.spec.ts`).
**Verify:** an HTTP integration spec as MANAGER shows his own DROP pending row in `GET /transactions` and settles
it (2xx), while another manager's DROP row is absent from the list and its settle returns 403.

Source: PR #1617 security review (SR-L-1).

## 524. Every E2E leg pays its own build and set-up: about 150 s fixed cost on each of 11 legs (2026-12-12)

**Partly done (2026-12-24).** PR #1657: The `cache` and `docs-money` E2E legs are merged into `cache-docs-money` in `ci.yml`. **Left:** Each E2E leg still runs its own `pnpm build` and set-up.

**Open (human-planned, DevOps).** Each E2E matrix leg in `ci.yml` checks out, installs, runs `pnpm build`
(34–65 s per leg) and seeds its own database before its first test. Measured on the 3 most recent successful PR
runs of `ci.yml` (gh runs 48895846236, 48898179746, 48899238242): the job minus its "Run E2E tests" step is
about 130–190 s on every leg, while the test step itself is 37–63 s on the three lightest legs (landing, cache,
docs-money). So most of the runner time of a light leg is set-up.
**Options.** Build once in an upstream job and hand the `dist` output to the legs as an artifact (adds a serial
step before the matrix; a net win only if download + restore is well under the build time), or fold the lightest
legs together (fewer legs, less runner-queue pressure; see 527). Both change CI structure and the required
`E2E Tests` aggregate must keep its exact name.
**Verify:** total runner-seconds of the E2E legs per PR run drop, and the longest E2E job does not grow.

Source: gardener run 2026-12-12 (CI speed measurement).

## 525. Item 496 re-measured: import still dominates unit-test time, in `@crm/web` as well (2026-12-12)

**Closed (2026-12-24).** Duplicate. A new measurement of item 496; the text says it is an update to 496 and both close together.

**Open (human-planned, Coder/DevOps). An update to item 496, not a new problem;** close both together. Vitest's own summary line in the CI logs (gh run 48899238242):
`@crm/api` shard 1/2 reports `import 473.37s, tests 157.62s` (wall 236.63 s), shard 2/2 `import 413.62s,
tests 152.48s`; `@crm/web` shard 2/2 reports `import 413.44s, environment 132.70s, setup 75.20s, tests 336.52s`
(wall 340.03 s). Import is cumulative across workers, but it is still about 3× the test time in api.
Single slow files are secondary: `app.module.container.spec.ts` 28.6 s (2 tests), `resume-text-extraction.service.spec.ts`
25.7 s, `ResumeFactsForm.sections.test.tsx` 22.2 s, `JobQueueActions.test.tsx` 21.0 s.
**Candidate directions.** Find the heavy import roots (barrel files that pull the whole Nest module graph or the
Lingui catalogs into every spec), measure with `vitest --reporter=verbose` or a
per-file import profile (Vitest 4 no longer uses `vite-node`); consider `deps.optimizer` for web. Changing pool/isolation settings changes test
semantics and needs a separate decision.
**Verify:** the `import` figure in the same summary line drops on both api shards with the same test count.

Source: gardener run 2026-12-12 (CI speed measurement).

## 526. Integration shards are unbalanced: 389 s against 221 s (2026-12-12)

**Partly done (2026-12-24).** PR #1657: Ten more heavy files are pinned to the `ledger + heavy` leg; the `ci.yml` comment predicts a spread of about 60 s. **Left:** Confirm the real shard durations in a CI log.

**Open (human-planned, DevOps).** The three hash shards of `Integration (shard i/3)` each hold 117 files but run
389.51 s, 221.08 s and 350.88 s (vitest summary, gh run 48899238242; job 454 s / 291 s / 421 s). Integration files run
one at a time, so a few heavy files decide a shard: shard 1 holds `job-opportunities-store-forward-ddl.integration.spec.ts`
(28.2 s) and `canonical.store.integration.spec.ts` (23.0 s). `Integration (shard 1/3)` is the longest test job of a
PR run once the E2E legs are rebalanced (PR #1627).
**Options.** Pin the heaviest files to the existing `ledger concurrency` leg the same way that leg was split out
(each hash shard excludes them); or a fourth hash shard (one more runner job, see 527).
**Verify:** the three hash shards' vitest `Duration` values are within about 60 s of each other, and every
integration file still runs in exactly one leg.

Source: gardener run 2026-12-12 (CI speed measurement).

## 527. PR wall time is runner-queue bound, not job bound (2026-12-12)

**Open (human-planned, owner/DevOps).** A PR run of `ci.yml` starts about 30 jobs. When several PR runs overlap,
jobs wait for a runner: in gh run 48899238242 `Integration (shard 3/3)` started 465 s after the first job and
ended 4 s before the run did (wall 890 s), and in 48895846236 `E2E (misc)` started at +395 s. The one sampled run
without overlap started every job within 4 s of the first. So wall time moves by several minutes with load,
independent of any single job's length.
**Options.** Fewer, fuller legs (524), skipping legs whose inputs did not change (path-scoped legs), or more runner
capacity. A paid runner plan is an owner decision.
**Verify:** compare per-job start offsets across PR runs before and after; wall time alone is too noisy.

Source: gardener run 2026-12-12 (CI speed measurement).

## 528. Tests that wait in real time (2026-12-12)

**Progress (2027-01-02, still open).** PR #2075 replaced fixed `setTimeout` sleeps with deterministic `pg_stat_activity` / condition waits across 8 API integration specs; web specs remain.

**Partly done (2026-12-24).** PR #1786: The cascade panel test has no real `setTimeout`, and `waitForTimeout` is down to 7 calls in 6 E2E specs. **Left:** Real sleeps in the `job-run-worker.lease`, `canonical.store` and `job-sourcing.cron` integration specs, and the last `waitForTimeout` calls.

**Open (human-planned, AutoTest/Coder).** Fixed real waits found by grep, not fake timers:

- `cascade-impact-panel.test.tsx` (web): 9 real `setTimeout` waits (seven of 500–600 ms past the dialog's 400 ms
  debounce before asserting "no request", one of 300 ms, one of 100 ms); the file takes 20.0 s in CI (41 tests).
  Items 195 and 439 were a leaked Radix overlay (`data-scroll-locked`) under load, not these waits, but fake
  timers interact with Radix's own timers, so the switch needs its own run under load, not a mechanical edit.
- Integration specs with real sleeps around lease and timestamp semantics: `job-run-worker.lease.integration.spec.ts`
  (1.2–1.5 s), `canonical.store.integration.spec.ts` (1.1 s), `job-sourcing.cron.integration.spec.ts` (0.5 s, 0.8 s). They test real clock behaviour against Postgres; replacing
  them needs a clock seam. Same family as item 495 (the 10–24 s real timeouts), which is larger; fix them together.
  Not in this list: `interviews-move-order.integration.spec.ts` (0.5 s ×2) holds Postgres row locks to prove lock
  contention, so its sleeps are part of what it tests.
- E2E: 38 `waitForTimeout(...)` calls in `apps/e2e/tests`, the longest 3000 ms in `company-share-cta.spec.ts`.
  **Verify:** each replaced wait is an assertion on the awaited condition (or fake-timer advance), and the file's test
  count and assertions are unchanged.

Source: gardener run 2026-12-12 (CI speed measurement).

## 529. `POST /transactions/manager-payout` has no idempotency key (2026-12-12)

**Closed (2026-12-24).** PR #1779: `createManagerPayoutSchema` requires `idempotencyKey`, the dialog sends it, a partial unique index backs it, and `money-create-replay.integration.spec.ts` covers replay.

**Open (medium, Coder).** The MANAGER payout create takes no idempotency key, unlike expense, admin income,
admin transfer and company deposit since PR #1633. A double submit, or a resubmit after a lost answer, writes two
PAID `MANAGER_PAYOUT` rows; with a receipt link both rows carry it. The create dialog sends the payout without a key.
**Verify:** the payout schema requires `idempotencyKey`; a second create with the same key and data replays the
first row, other data answer `FINANCE_CREATE_IDEMPOTENCY_CONFLICT`, and a real-database spec shows one row after two
concurrent creates with one key.

Source: PR #1633 review follow-ups.

## 530. `declareUsdtProjectIncome` replays by key without comparing the submission (2026-12-12)

**Closed (2027-01-02).** Verified already fixed on `main`: Fixed by 29f6392543 fix(finance): one key and one set of replay rules for both project income routes (#1912), 2026-12-25 (after the 2026-12-24 "Left" note). declareUsdtProjectIncome (admin-income.service.ts:427) now calls findTransactionCreateReplay with the full submission (amount, currency, projectId, receiverId, notes, receipts, txDate), which enforces creator 403, manager scope 403, 409 DELETED and 409 INTENT_MISMATCH; comment cites "backlog 530/531".

**Partly done (2026-12-24).** `usdtIncomeReplay` compares the receiver and the funding source and answers `INTENT_MISMATCH`. **Left:** The other fields, the ADMIN creator check, and the deleted-row and scope check through `findTransactionCreateReplay`.

**Open (medium, Coder).** The USDT project income create finds an earlier row by its key and returns it without
comparing the amount, receiver or other submitted fields, and, for an ADMIN caller, without checking that the
caller created that row. It also shares the `ADMIN_INCOME` key namespace with `createAdminIncome`, which does both
checks through `findTransactionCreateReplay`. Routing it through the same helper (one key, one set of rules across
both routes) also closes item 531.
**Verify:** a second USDT income with the same key and other data answers 409 `INTENT_MISMATCH`; another
ADMIN's key answers 403; a key first used on one income route and then on the other is refused, not replayed as
the other route's row. The shared helper's two further checks apply to the USDT route too: a soft-deleted row
answers 409 `DELETED`, never a silent replay; a MANAGER's key on a row of a project he no longer manages answers
the scope 403 (project scope re-checked on replay). Added by PR #1640 fix round 2 (security review note).

Source: PR #1633 review follow-ups.

## 531. Payment type flipped to USDT between a lost answer and the retry books income twice (2026-12-12)

**Closed (2027-01-02).** Verified already fixed on `main`: Same PR #1912: the dialog sends one key for both routes (useCreateTransactionMutation.ts: "One key for both income routes: a retry after the project's payment type changed meets the row the first route wrote, never a second income") and both API routes share the ADMIN_INCOME key namespace and replay rules.

**Open (medium, Coder).** The create dialog routes an admin income to `createAdminIncome` or to
`declareUsdtProjectIncome` by the project's payment type, and each route has its own key in the dialog. When the
project's payment type changes between a lost answer and the resubmit, the retry goes to the other route with
another key and books the income a second time. One key for both routes, checked by the shared replay rules of
item 530, closes it.
**Verify:** after a lost answer on a FOP project income, switching the project to USDT and resubmitting answers
409 with the existing row's id instead of writing a second income.

Source: PR #1633 review follow-ups.

## 532. A salary idempotency conflict does not refresh the transactions list (2026-12-12)

**Open (low, Coder).** In the create dialog, `FINANCE_CREATE_IDEMPOTENCY_CONFLICT` refreshes the list and the
summary, but the salary path answers its own `FINANCE_SALARY_IDEMPOTENCY_CONFLICT`, which the dialog treats as a
plain refusal: the list stays stale, and the person cannot see the existing salary record the error tells them about.
**Verify:** a salary create answered with `FINANCE_SALARY_IDEMPOTENCY_CONFLICT` refreshes the transactions list and
the summary, with a hook unit test next to the create-conflict case.

Source: PR #1633 review follow-ups.

## 533. The DROP finance page never refreshes after a create (2026-12-12)

**Open (low, Coder).** After a DROP user records an income, the queries behind the DROP finance page are not
invalidated, so the new row and the totals show only after a reload or a refetch on focus.
**Verify:** after a successful DROP income create, the DROP finance page shows the new row without a reload, with a
unit test on the invalidated query keys.

Source: PR #1633 review follow-ups.

## 534. A company deposit replayed by its hash returns a deleted deposit and skips the creator check (2026-12-12)

**Closed (2026-12-24).** Obsolete. PR #1689: The company deposit submit service and controller were removed with the company account writes.

**Open (low, Coder).** When a deposit is found by its transaction hash rather than by its key (a row that holds
another key, or none), the submit returns that row even when it is soft-deleted, and without checking that the
caller created it. The key path refuses both (403 for another creator, 409 `DELETED`). The deleted-row answer on the
key path versus the hash-consumed code stays as it is by design; this item is the hash path only.
**Verify:** a submit whose hash matches a soft-deleted deposit is refused, not answered with that deposit's id; a
hash matching another user's deposit is refused, not answered with that user's row.

Source: PR #1633 review follow-ups.

## 535. Manual DDL files set `lock_timeout`, but writers still queue behind a waiting `SHARE` lock (2026-12-12)

**Closed (2026-12-24).** PR #1745, #1763, #1819: The manual index SQL files use short lock attempts, and `manual-index-lock-wait.integration.spec.ts` covers them.

**Open (low, DevOps).** The manual index files (for example the finance create idempotency indexes) set
`lock_timeout` before `CREATE UNIQUE INDEX`. While that statement waits for its `SHARE` lock on `transactions`,
every new writer queues behind it, so writes can stall for up to the full timeout during a deploy. A short
`lock_timeout` with a retry loop, or `CREATE INDEX CONCURRENTLY` outside a transaction, bounds the stall.
**Verify:** during a deploy that applies a manual index file against a table with a long-running reader, concurrent
inserts into `transactions` wait no longer than the chosen short timeout, and the file still applies on retry.

Source: PR #1633 review follow-ups.

## 536. A receipt file bound to a soft-deleted transaction cannot be attached again (2026-12-12)

**Open (low, Coder).** `uq_transactions_receipt_document_id` covers every row whose receipt file is set,
deleted or not, and moving a transaction to the trash keeps its `receipt_document_id`. So a receipt file that
proved a transaction later deleted cannot prove a new one: the create answers 409
`FINANCE_RECEIPT_DOCUMENT_ALREADY_BOUND` and the user must upload the same file again. Two fixes: add
`deleted_at IS NULL` to the index predicate (a manual DDL file), or clear the binding on delete. With the first,
restoring the deleted transaction becomes a new collision point when the file is bound again meanwhile, and the
restore needs its own 409. With the second, a restore comes back without its receipt.
**Verify:** after a transaction with a file receipt is deleted, a new create with the same receipt file
succeeds; restoring the deleted transaction then gives a defined answer (409 or a restored row without the
receipt), never a 500.

Source: PR #1637 review follow-ups.

## 537. Attaching or editing a receipt file already bound elsewhere still answers 500 (2026-12-12)

**Open (low, Coder).** Every create and pay path that can carry a file receipt now maps a refusal by
`uq_transactions_receipt_document_id` to 409 `FINANCE_RECEIPT_DOCUMENT_ALREADY_BOUND` (`isReceiptAlreadyBound` /
`rethrowReceiptAlreadyBound` in the finance receipt helpers). The paths that change the receipt of an existing
row do not: the receipt attach/replace entrance and the ADMIN edit map only the tx-hash registry conflict and
rethrow the receipt refusal as a raw 500.
**Verify:** attaching, replacing or editing a receipt to a file already bound to another transaction answers
409 `FINANCE_RECEIPT_DOCUMENT_ALREADY_BOUND` and changes nothing.

Source: PR #1637 review follow-ups.

## 538. Payout confirmation and expense read the allowed party without a lock (2026-12-15)

**Closed (2027-01-02).** Verified `FOR SHARE` lock already in place on `main` during gardener Zone F audit.

**Open (low, Coder). Accepted under the stop rule (SR-L-1 / CR-L-3, PR #1640).** The MANAGER payout
confirmation and the expense with a named payer check the allowed party (the actor, or an active ADMIN who is
not a former partner) with a plain read on the write transaction. An ADMIN archived or given `admin_until`
after that read and before the insert commits is still named on the row. Money is not at risk: the row records
the partner who was active when the money moved. Salary pay and settle re-assert the party in their claim
`UPDATE`, and income reads the receiver `FOR SHARE`, so only these two insert paths keep the window.
**Verify:** the party's `users` row is read `FOR SHARE` (users before projects, the income path's lock order)
on both paths, and an ADMIN archived concurrently with the write blocks until the write commits or is refused.

Source: PR #1640 review (security 6346948017 SR-L-1, code 6347079023 CR-L-3), entry MFP-CONC-1.

## 539. Decompose three finance files over 800 lines (2026-12-15)

**Closed (2026-12-25).** PR #1881 and PR #1884 split `salary-payment.service.ts` and `transactions.service.ts`; all
three files are under 800 lines.

**Open (low, Coder).** `salary-payment.service.ts`, `transactions.service.ts` (API) and
`CreateTransactionDialog.tsx` (web) are each over 800 lines and grew in PR #1640. Split each along a seam
(`decomposing-large-code`), with behaviour unchanged and the mutation gate green on the moved lines.
**Verify:** each file is under 800 lines; unit, integration and E2E suites pass unchanged.

Source: PR #1640 code review 6347079023 CR-L-1.

## 540. A MANAGER sees an ADMIN-paid expense with an empty sender (2026-12-16)

**Closed (2027-01-02).** Verified already fixed on `main`: PR #2056 (3fc5c7529c) "a manager sees the company as the sender of an expense the admin paid" with tests red without it; the manager read mapper now shows CheekyCheeseIT, payer id still hidden.

**Open (low, product call).** When a MANAGER records an expense and names an ADMIN as the payer
(`payerAdminId`), his own read of that row shows the sender as empty: the MANAGER read mapper strips the
counterparty. The manager finance parity design note said such a row "shows as the company". Decide which one
is right; revisit together with the Company Account removal task, which changes what "the company" means.
**Verify:** a MANAGER's read of an expense he recorded with an ADMIN payer shows the agreed sender label, and
the ADMIN's read is unchanged.

Source: PR #1640 manual QA MQA-1.

## 541. MANAGER settle defaults the date to the source row's day and answers 400 (2026-12-16)

**Closed (2027-01-02).** Verified already fixed on `main`: PR #1945 (7ceffb98f4) body "Backlog 541" ac_verified 1,2,3: "For a MANAGER the settlement date starts on the first day the server accepts".

**Open (low, Coder).** The settle dialog (and the confirm-payout dialog) defaults the payment date to the
source row's business day (`latestSettleBusinessDay`). For a MANAGER the backend bounds the cash write date
(`resolveCashWriteTxDate`), so an old source row gives a default that the server refuses with 400
`FINANCE_TX_DATE_TOO_OLD`. Default a MANAGER's date to the latest day the server accepts, or show the bound in
the date picker.
**Verify:** a MANAGER settling an obligation whose source row is older than the allowed window submits the
default date successfully; an ADMIN's default is unchanged.

Source: PR #1640 manual QA MQA-3.

## 542. ADMIN pay and settle dialogs list a former partner as payer (2026-12-16)

**Closed (2027-01-02).** Verified already fixed on `main`: PR #1941 (cae54baeac) switched FundingSourceFields.tsx to useCashParties; file line 102 comment "/finance/cash-parties for every viewer: active ADMINs only"; archived payer refused FINANCE_PAYER_ADMIN_ARCHIVED since #1640.

**Partly done (2026-12-24).** Salary pay and settle refuse an archived ADMIN payer with `FINANCE_PAYER_ADMIN_ARCHIVED`. **Left:** `useAdminPayers` in `FundingSourceFields.tsx` still reads `/users` by role instead of `/finance/cash-parties`.

**Open (low, Coder).** The ADMIN payer list in `FundingSourceFields` (PaySalaryDialog, SettleSeniorPayoutDialog)
comes from `/users` filtered by role ADMIN, so a former partner (archived or past `admin_until`) is offered.
Check whether the backend accepts such a payer on salary pay and settle; if it does, refuse him there, and in
either case source the list from `/finance/cash-parties` (active ADMINs only), as the MANAGER picker does.
**Verify:** the ADMIN payer list holds only active ADMINs; a request naming a former partner as payer is
refused by the server.

Source: PR #1640 manual QA MQA-4.

## 543. Deploy copies each DDL file to the server in its own step (2026-12-19)

**Closed (2026-12-25).** PR #1768: one step copies all files. In the deploy after it the copy job took 35 s and the
whole deploy 11 min.

**Open (medium, DevOps).** `deploy.yml` holds about 100 `appleboy/scp-action` steps, one per SQL file. Each opens
its own connection and takes about 12 seconds, so the job "Copy compose files to VPS" alone runs for about 20
minutes of every deploy. Copy all wired files in one step and keep the existence checks of the hard-required files. Do not
copy the files listed in `KNOWN_NOT_WIRED` of `check-prod-ddl-wiring.py`: they are deliberately unwired. The same
workflow checks the repository out several times in one job; drop a checkout only if no later step needs it, and keep
the rollback ones and the `if: always()` one.
Blocked on 2026-12-19: PR #1689 and PR #1698 change `deploy.yml`.
**Verify:** one copy step moves every wired DDL file and none of `KNOWN_NOT_WIRED`; a missing hard-required file still fails the deploy; the job takes
under 3 minutes.

Source: gardener run 2026-12-19, deploy run 50422204404.

## 544. Dialogs on the Team page: focus, raw English error, hidden error (2026-12-19)

**Closed (2027-01-02).** Verified already fixed on `main`: Partly-done note credits #1790 (CrmDialogContent focus, translateZodIssue); remaining aria-invalid now present in HrCreateSeniorDialog.tsx lines 204/236/289, and PR #2036 (c5d1d3c2d6) "Create a user, add member, archive: errors are linked to their fields".

**Partly done (2026-12-24).** PR #1790: Focus returns to the opener through `CrmDialogContent`, and `HrCreateSeniorDialog` shows an inline catalog message through `translateZodIssue`. **Left:** The email and name fields of `HrCreateSeniorDialog` have no `aria-invalid`, so `focusFirstInvalid` does not find them; the same fields of the create user dialog show no `aria-invalid` either.

**Open (low, Coder).** Three older defects of the Team page dialogs. (1) After "create senior" or "create user" is
closed with Esc, the focus lands on `body`, not on the button that opened the dialog; the avatar dialog does this
correctly. (2) "Create senior" with an empty name shows the raw Zod text "Too small: expected string to have >=2
characters" in the Ukrainian UI. (3) "Create user" with an empty email and name shows only a toast: no inline error,
no `aria-invalid`, the email field is out of view and the toast covers the dialog title.
**Verify:** Esc returns the focus to the opening button in both dialogs; an empty required field shows an inline
message from the catalog in `uk` and `en`, with `aria-invalid`, and is scrolled into view.

Source: PR #1705 manual QA, QA-LOW-1 to QA-LOW-3.

## 545. Code comments still describe the removed ACCOUNTANT role (2026-12-19)

**Open (low, Coder).** About 70 non-test source files across `apps/api`, `apps/web` and `packages/shared` still contain
the word accountant, most of them in comments that describe a live actor, and some names keep it
(`resolveHrAccountantSalaryReceivers`). Four comments also point to `PaymentChannelService`, which no longer exists.
Reword them to the live roles. Keep historical error codes, migrations and the technology catalogue.
Blocked on 2026-12-19: the open finance PRs change the same files; do it after the company account removal.
**Verify:** `git grep -i accountant` over non-test source lists only the historical codes, migrations and the
technology catalogue; `git grep PaymentChannelService` lists nothing that describes it as live.

Source: gardener run 2026-12-19.

## 546. Project forms cast the rate field to a number (2026-12-19)

**Closed (2026-12-24).** PR #1724: No `as unknown as number` is left in `apps/web/app`; the project forms keep the rate as text, and `rateError` / `parseRate` in `project-field-errors.ts` validate and parse it.

**Open (low, Coder).** The create, edit and create-from-hired project forms (`use-create-project-form.ts`,
`ProjectCreateDialog.tsx`, `ProjectEditDialog.tsx`, `ProjectEditFields.tsx`, `CreateProjectFromHiredDialog.tsx`)
hide an empty or unparsed rate behind `as unknown as number`. Give the forms their own input type in which the rate may be empty, and parse it to a number
on submit with the shared schema.
**Verify:** no `as unknown as number` in `apps/web/app`; an empty rate still shows the same validation message.

Source: gardener run 2026-12-19, audit finding 12.

## 547. Source files over 800 lines that still wait for a split (2026-12-19)

**Partly done (2026-12-25).** Most of the 33 files were split; `api-json.provider.ts`, `job-sourcing.service.ts` and
`reporting-provider.ts` are no longer over 800 lines. **Left:** without the two data files these are still over 800
lines: `prerender.mjs` (landing), `job-run-ledger.ts`, `database/schema/job-queue.ts`, `manager-cash-write.policy.ts`,
`integrations.index.tsx`, `OverviewTab.tsx`, `pending-settlement.service.ts`, `TransactionDetailDialog.tsx` and
`api-errors/auth-users-projects.ts`. Open redesign PRs change two of them: `OverviewTab.tsx` (#1857) and
`TransactionDetailDialog.tsx` (#1859); `integrations.index.tsx` waits for redesign wave 7. The runbook
`docs/runbooks/codebase-gardener.md` says which of the files stay whole on purpose and which are still to split; it
also counts the `.mjs` scripts.

**Blocked (medium, gardener).** On 2026-12-19 the repository had 34 non-test files over 800 lines. That run split
`packages/shared/src/schemas/job-sourcing.ts` (PR #1703), so 33 remain. Two are data and stay whole (`ledger-catalog.snapshot.ts`,
`manifest.definitions.ts`). The rest need a stage planner each, and by the owner's decision of 2026-12-15 only one
planner works at a time until the backlog is closed. Largest first in the job-sourcing and resumes zones:
`api-json.provider.ts`, `job-sourcing.service.ts`, `reporting-provider.ts`, `resumes.service.ts`,
`job-run-ledger.ts`, `queue-actions.service.ts`, `manifest.ts`, `html-provider.ts`, `JobQueueActions.tsx`; the command below lists the smaller ones. Files in the finance, projects, teams,
users and contracts zones also wait for the open PRs there (539 already covers two of the seven finance files).
**Verify:** `git ls-files` with `wc -l` lists no non-test `.ts` or `.tsx` file over 800 lines except
`ledger-catalog.snapshot.ts`, `manifest.definitions.ts` and `*.gen.ts`.

Source: gardener run 2026-12-19.

## 548. Hidden admin tab links take keyboard focus (2026-12-22)

**Closed (2027-01-02).** Verified already fixed on `main`: PR #2036 (c5d1d3c2d6): apps/web/app/routes/_authenticated/admin/route.tsx lines 91-111 wrap the six sr-only links in span aria-hidden=true and give every link tabIndex={-1}; route.test.tsx still asserts the admin-templates-tab- ids.

**Open (low, Coder).** The admin layout route (`AdminTemplatesRoot`) repeats its six tabs as `sr-only` links whose test
ids start with `admin-templates-tab-`, kept for E2E. Tab from the visible tab strip lands on these six invisible links
(WCAG 2.4.7), and a screen reader reads the admin navigation twice. Add `tabIndex={-1}` to each hidden link and
`aria-hidden` to their wrapper, or drop the block once no E2E spec targets those ids.
**Verify:** from the last visible admin tab, one Tab press moves focus into the page content; the admin route unit test
still finds every `admin-templates-tab-` id.

Source: design review UX-P-2 on PR #1737 (pre-existing; PR #1737 added the sixth link).

## 549. Onboarding sign button is under 44 px below 1024 (2026-12-22)

**Closed (2027-01-02).** Verified already fixed on `main`: PR #2036 (c5d1d3c2d6): SignContractStep.tsx line 365 button class "w-full max-lg:min-h-11" (44 px below 1024, desktop height kept).

**Open (low, Coder).** The «Підписати контракт» button in `SignContractStep` renders 36 px tall from 320 to 1023 px,
under the 44 px touch target that `responsive-design.md` requires below 1024.
**Verify:** at 375 and 768 the button measures at least 44 px tall; at 1024 it keeps the desktop height.

Source: manual QA finding QA-LOW-2 on PR #1737 (pre-existing, outside that diff).

## 550. The all-boards interviews read has no limit (2026-12-24)

**Open (low, Coder).** `GET /interviews?seniorId=all` (`InterviewsService.findAllBoards`, `readBoards`) returns every
card of every board the caller may open, closed stages included, and each move, create or delete on that board reads it
again. One senior's board had the same shape, but its size was bounded by one person. Act when the `all` answer for
ADMIN passes 1000 cards or 1 MB: load the closed stages (HIRED, REJECTED, ARCHIVED) on demand, or limit them by date.
**Verify:** on a scratch database with 2000 interviews, the first `all` read returns only the active stages plus the
closed-stage counts, and the board and the phone list still show the right count on every stage.

Source: code review CR-M-1 and security review SR-L-1 on PR #1840.

## 551. The interviews detail panel stops short of the right edge on wide screens (2026-12-24)

**Open (medium, Coder + ui-ux-designer).** `AppShell` caps every page at 1152 px and centres it. The interviews board
and its non-modal detail panel (`InterviewDetailSheet`, from 1440 px) live inside that cap: at 1440 the panel ends 28 px
short of the right edge, at 1920 it leaves 268 px empty on its right while the board shows about 2.5 columns. The
approved frame puts the panel against the right edge. A page cannot leave the cap by itself, because the sidebar width is
state of the shell. Give the shell an opt-in for wide pages (a route option or a prop), and use it for the board.
**Verify:** at 1440 and 1920 with a card open, the right edge of the panel equals the right edge of the content area,
with the sidebar open and collapsed; other pages keep the 1152 px cap.

Source: design review UX-M-1 on PR #1840 (the shell files belonged to a parallel branch then).

## 552. The hire dialog has small touch targets below 1024 (2026-12-24)

**Open (medium, Coder).** In `CreateProjectFromHiredDialog` the close button measures 24×24 px, the «Файл» / «Посилання»
tabs 28 px, and the fields and buttons 36 px, under the 44 px that `responsive-design.md` requires below 1024. The close
button comes from the shared `CrmDialogContent`, so the other dialogs built on it have the same one.
**Verify:** at 375 and 768 every control of the dialog measures at least 44 px; at 1024 the desktop sizes stay.

Source: design review UX-M-3 on PR #1840 (the dialog came with PR #1746).

## 553. Dragging an interview card is announced in English with raw ids (2026-12-24)

**Closed (2027-01-02).** Verified already fixed on `main`: PR #1965 (a6a941c6a6): InterviewBoard.tsx line 173 passes accessibility={{announcements...}} to DndContext and InterviewBoard.test.tsx line 192 asserts the announcement texts.

**Open (low, Coder + copy-reviewer).** `InterviewBoard` passes no `accessibility` option to `DndContext`, so a screen
reader hears the library's English defaults with the card's UUID and the stage code (`SUBMITTED`), in the Ukrainian
interface too. «Дії» → «Перемістити» moves the card without dragging and reads correctly. Pass `announcements` and
`screenReaderInstructions` from the Lingui catalog, naming the company and the stage label.
**Verify:** pick up a card with Space and move it with the arrows: the live region names the company and the stage in the
language of the interface, and holds no UUID.

Source: manual QA finding QA-LOW-1 on PR #1840 (pre-existing).

## 554. A SENIOR without a team sees no HR to choose in the rejoin dialog (2026-12-24)

**Closed (2027-01-02).** Verified already fixed on `main`: PR #1942 (72cc28ab2e) "a senior without a team can choose the HR for a new one": RejoinTeamDialog.tsx lines 73-76 read GET /teams/hr-options (id and name of active HRs), not /api/users.

**Open (medium, Coder + security-reviewer).** `RejoinTeamDialog` fills its HR choice from `GET /api/users`, and
`UsersController.findAll` answers 403 to every role except ADMIN, HR and MANAGER. The dialog is for a SENIOR, so its
`hrUsers` is always empty there: nobody can be chosen, the only HR is not preselected, and the browser logs the 403. Give
the dialog a read that a SENIOR may call and that returns only the id and name of the active HR users. Do not open the
global user list to SENIOR.
**Verify:** on a scratch database, a SENIOR without a team opens the dialog: the active HR users are listed, a single one
is preselected, no request answers 403, and `GET /api/users` still answers 403 to a SENIOR.

Source: manual QA finding QA-LOW-1 of the second pass on PR #1840 (pre-existing).

## 555. Signing an invoice: a leftover file, one untested order, a link written early (2026-12-25)

**Closed (2027-01-02).** Verified already fixed on `main`: PR #1937 (14a5e5d918, "Backlog 555") added documents-reconciliation.cron.ts weekly dry run for stored files without a row and grew invoice-signature-integrity.integration.spec.ts; PR #1973 (4f241fca70, "Backlog 555") added the test that a failed company signature keeps neither the signature nor the invoice link.

**Open (low, Coder).** PR #1869 made the signature and the stored link one step. What is left around `signInvoice` and
the invoice issue path:

- After a crash, a database error or an unclear upload failure a signed PDF can stay in storage under
  `documents/INVOICE/` without a row. Only the ADMIN endpoint `POST /api/documents/reconcile-orphans` finds it (48 h
  grace, dry run by default); no scheduled job does (CD-1 of #1869).
- No test holds the upload outside the transaction: moving it in, before the row lock, keeps both specs green. The
  effect would be a database connection held during the upload, not wrong data (LOW-3 of the gate on #1869).
- The invoice issue path seemed to write the document link before the company signature. Read in code only. Reproduce
  a failure between the two writes first; fix it like #1869, or drop this point.

**Verify:** A scheduled job reports an orphan under that prefix; a test turns red when the upload moves into the
transaction; a forced failure between link and company signature leaves the invoice as it was.

Source: gate review of PR #1869.

## 556. The first receipt of a payment settled again can be deleted (2026-12-25)

**Closed (2027-01-02).** Verified already fixed on `main`: PR #1918 (9ea14f577d) "Backlog 556 ... ac_verified: 556": document-delete-guard.util.ts now checks the transaction_audit_log journal; documents-transaction-owned.integration.spec.ts and drop-topup specs cover it.

**Open (medium, Coder + security-reviewer).** After a cascade revert and a new settle, or after a top-up, the earlier
receipt file is linked only from `transaction_audit_log`. The delete guard for documents looks at live links, so the
owner of the file or an ADMIN can delete the proof of a payment that was made. Read in code by two sessions, not run.

- The guard needs a lookup in the journal (a JSON column without an index: measure it).
- Decide first what happens to a receipt a person replaced on purpose: it is in the journal too, and must stay
  deletable or not by an explicit rule. The safe default is to keep both.

**Verify:** On a scratch database settle, revert and settle a payment with two different receipts, then delete the
first file as its owner: the API refuses with the same code as for a linked file.

Source: finding SPEC-L-4 on PR #1851, confirmed while working on #1863.

## 557. Restoring a transaction whose document is in the archive (2026-12-25)

**Closed (2027-01-02).** Verified already fixed on `main`: PR #1918 (9ea14f577d) "Backlog 557": new code FINANCE_RESTORE_DOCUMENT_ARCHIVED thrown in transaction-trash.service.ts line 250 with uk+en messages (messages.ts line 194, fallback-en.ts line 71) and receipt-document-live.integration.spec.ts.

**Open (low, Coder + copy-reviewer).** Two gaps with one new error code and one text (uk and en):

- A transaction whose INVOICE document was archived meanwhile is restored with a link to an archived document, so
  opening it answers 404 until an ADMIN restores the document. The receipt side refuses the restore since #1883.
- When the receipt document is archived, the refusal says that the receipt document was not found. It should say that
  the document is in the archive and must be restored first (CR-L-3 of #1883).

**Verify:** Archive the invoice document while its transaction is in the trash, then restore the transaction: 409 with
the new code, and the text names the archive. The same text for a receipt.

Source: reviews of PR #1851 and PR #1883.

## 558. A click made offline is sent by itself after the network returns (2026-12-25)

**Closed (2027-01-02).** Verified already fixed on `main`: PR #1945 (7ceffb98f4) "Backlog 558": apps/web/app/lib/query-client.ts line 18 sets networkMode 'always' as the shared default; a write pressed offline fails at once.

**Open (medium, Coder).** Mutations use the default `networkMode` of TanStack Query (`online`): without a network the
request waits with no error and goes out later by itself, money actions included. Archive, restore and document
download already set `networkMode: 'always'`; the shared client in `apps/web/app/lib/query-client.ts` sets nothing.

- Set the default once for all mutations and pass over the money forms: each must show an error at once and keep what
  was typed.
- The preview of a PDF opened offline and the terms step of the onboarding wait in the same way, but those are reads:
  see the onboarding item below.

**Verify:** In the browser go offline, press save in the expense form, go online: an error is shown at once and no
request is sent later.

Source: found while working on PR #1849; QA of PR #1846.

## 559. Project finance settings: a stale form can overwrite a newer change (2026-12-25)

**Closed (2027-01-02).** Verified already fixed on `main`: PR #1944 (e4f50905e3) "Backlog 559": stale save refused with 409 under the project lock; project-finance-settings-race.realdb.integration.spec.ts drives two updates from the same updatedAt.

**Open (low, Coder).** No form calls the finance settings endpoint of a project yet. Before one does:

- The request has no `expectedUpdatedAt`, so two people can overwrite each other without a message. Add an optional
  nullable field, compared at millisecond precision (FS-2).
- The lock order of #1722 is held only by a unit test with a mocked transaction.

**Verify:** Two updates that started from the same `updatedAt`: the second answers 409; an integration test turns red
when the two locks change places.

Source: second-opinion review of stage S5; PR #1722.

## 560. Payouts and obligations: a button that can only fail (2026-12-25)

**Open (low, Coder).** Small gaps of the finance page. The first two were seen on PR #1895 and existed before it.

- After a 403 on "Confirm payment" or settle the transactions list is not read again, so the button stays until a
  reload (QA-LOW-1).
- A pending payout whose share was kept back at income is refused as closed, but its row still shows as waiting for
  payment, with a settle button (QA-LOW-2, seen on a fixture row).
- The obligations list answers an unknown `status` with the unfiltered list and reads an unknown currency as USD. No
  screen sends either (SPEC-L-1 of #1883).
- No unit test holds "role check before the query is parsed" for `balances/*` in `BalanceController` (CR-L-1 of
  #1883).
- The income dates of the payout dialog are cut at 320 px (QA of #1733, not looked at again).
- The card «Доходи в роботі» on the DROP dashboard counts pending and validated incomes, its caption names only the
  pending ones (QA-LOW-12 of #1733).
- Two fast presses can still send two requests on: validate, delete, restore, edit by an ADMIN, check hash, confirm
  payout, pay payout and new payout request. PR #1906 (open) does this for the other finance forms.
  The server side of delete, restore, edit by an ADMIN and check hash was not read.

**Verify:** Per point; for the first, answer 403 to the settle request in a component test and expect the list query
to be invalidated; for the last, call the button's click twice in one tick and expect one request.

Source: PR #1895, PR #1883, PR #1733 and PR #1906.

## 561. Monthly salary accrual: three cases nobody is told about (2026-12-25)

**Closed (2027-01-02).** Verified already fixed on `main`: PR #1947 (dfae2d6df3) "Backlog 561" ac_verified 1-5: the monthly job tells ADMINs who still has no salary, sends missed notifications again, and skips people created after the month.

**Open (medium, Coder).** Left over from PR #1695. Reported by the author, not run again:

- A failed accrual writes a log line; there is no notification type for it.
- If the invoice or the notification fails after the salary row was inserted, that step is not tried again.
- A person hired between two runs of the job gets the salary of the previous month. Check the rule for the first month
  before changing it.

**Verify:** An accrual with a forced invoice failure is completed by the next run and an ADMIN is notified; a person
hired after the last run of a month gets no row for that month.

Source: reports on PR #1694 and PR #1695.

## 562. Manual DDL for finance: what a replay does not repair or limit (2026-12-25)

**Closed (2027-01-02).** Verified DDL/index item already closed on `main` during gardener Zone F audit.

**Open (low, Coder + DevOps).** The files in `apps/api/drizzle/manual` run on every deploy. Known limits after #1745,
#1763 and #1819:

- `VALIDATE CONSTRAINT` in the multiple salary prepare file runs without a time limit, because the limit ends with its
  DO block. It does not stop readers or writers, but the deploy can wait behind a long vacuum or index build (CR-L-2
  of #1819).
- A disabled immutability trigger stays disabled on a replay; the old file enabled it again. No code disables it
  (SR-L-1 of #1819).
- The view `non_deleted_transactions` is no longer repaired when somebody edited it by hand (SR-L-2 of #1819).
- The index files skip an index by its name; they do not compare the definition or `indisvalid` (SR-L-1 of #1745). The
  runbook does not say so, and no test covers the failure after the tenth attempt (CR-L-2, CR-L-3).
- `manual-ddl-lock-timeout.spec.ts` misses `EXECUTE`, a limit set inside a DO block and followed by DDL after it,
  `RESET lock_timeout`, and DDL hidden between a `/*` inside a `--` comment and a later `*/`. No file has these forms
  today.

**Verify:** Replay the files on a scratch database with the trigger disabled, the view edited and one index invalid:
each is repaired or reported; the spec turns red on a probe file per form.

Source: reviews of PR #1745, PR #1763 and PR #1819.

## 563. Documents: actions offered that cannot work, no progress (2026-12-25)

**Progress (2027-01-02, still open).** PR #2081 closed the popup-blocker download bullet (`use-document-download.ts` `userActivation` fallback); remaining bullets stay open.

**Open (low, Coder).** Seen on main by the QA of the named PRs:

- "Delete permanently" is offered for a document that a transaction still holds, and the API refuses. The list answer
  should say that it is held (QA-LOW-1 of #1851).
- A permanent delete started in the details shows no progress while the storage does not answer (QA-LOW-2 of #1851).
- If the browser blocks the new tab of a document link, the person sees nothing: `use-document-download.ts` ignores
  the result of `window.open`.
- A mouse double click on a busy download button moves the focus to the page container (QA-LOW-2 of #1846).

**Verify:** Open the archive as ADMIN with a document held by a transaction: no delete action, or a disabled one with
the reason.

Source: QA of PR #1846 and PR #1851, gate review of PR #1846.

## 564. Navigation: lost scroll position, lost filter, wrong error page (2026-12-25)

**Open (low, Coder).** All were seen on main before the router update of #1848:

- "Back" from an opened item returns to the top of the list (vacancies, projects, teams, users). The router sets no
  `scrollRestoration`.
- `/profile?tab=` with an unknown tab shows the general error page; it should open the overview tab. The search schema
  has a default, but no fallback for a wrong value.
- The filter of the vacancies list is not in the address, so a reload drops it. The finance filter has the same
  defect; PR #1859 fixes that one.
- A page that is forbidden for the role mounts for a moment before the guard redirects. The API refuses its data.

**Verify:** Open `/profile?tab=nope`: the overview tab; scroll a list, open an item, press Back: the same row is in
view.

Source: QA and gate review of PR #1848.

## 565. User forms and the profile: small gaps in errors and focus (2026-12-25)

**Open (low, Coder).** Seen by QA on the named PRs; those without a symbol were not looked at again:

- In the profile, a rejected share answer: `use-user-profile.ts` turns any 404 or 409 into "already decided" and
  refreshes only on that or on success (SPEC-L-3 and CR-L-7 of #1731).
- The own name replaced by spaces gives only the general toast; the admin forms show the error at the field (QA-LOW-1
  of #1863).
- An email over 255 characters has no error at the field in the user dialog; the sole proprietor tab shows the same
  "too long" sentence twice (#1731).
- The create dialog moves by 22 px when a wrong Telegram name is corrected, so the next click on "add role" is lost
  (QA-L-2 of #1732). A click on "Edit" within 100 ms of Escape is ignored (QA-L-4 of #1732).
- After "Show password" on a credential the focus is on `body` (QA of #1813).
- A share proposal on a project whose senior gets no cut reads "0% → 0%" in the notification and in the confirmation
  (COPY-L-1 of #1834); when the team shares cannot be read it still reads as a real change (CR-L-1 of #1834).
- No shared test fails when `locale` in `managerCreateDropSchema` accepts null (CR-L-2 of #1872).

**Verify:** Per point; for the first, answer 404 to the approve request in a hook test and expect the real reason.

Source: PR #1731, PR #1732, PR #1813, PR #1834, PR #1863 and PR #1872.

## 566. Archive and restore dialogs: wording and three missing tests (2026-12-25)

**Open (low, Coder + copy-reviewer).** Left after #1807, #1826, #1849 and #1892:

- A MANAGER who opens the archive dialog of a team or a senior outside the scope gets an empty grey box, and the team
  dialog asks for "the senior's name" while it expects the team name. The server refuses the archive itself (QA-L-3 of
  #1732, QA-LOW-4 of #1826).
- The toast after restoring a drop names only the user, though the team comes back too (QA-LOW-2 of #1826). Archiving
  from the profile says the same about the user only (QA-LOW-14 of #1733).
- A long name without a break is cut or scrolls the dialog sideways; a name with quotes gives nested quotes; «команда
  Команда …» when the name starts with the word; the project prompt uses «назва» where the sentence needs «назву».
- When the consequences cannot be read, the hidden description still asks for the name although the field is gone.
- No test holds the Enter guard of `ArchiveUserConfirmDialog` or the role that `UnarchiveButton` passes (CR-L-1,
  CR-L-2 of #1849).
- An archived drop who also has another active drop team gets advice that points at the refused team. No normal way to
  this state is known (CR-L-2 of #1807).

**Verify:** As a MANAGER open the archive dialog of a team outside the scope: a reason is shown and no name is asked
for.

Source: PR #1732, PR #1733, PR #1807, PR #1826 and PR #1849.

## 567. Team page: cut content on a phone and unhandled refusals (2026-12-25)

**Open (low, Coder).** The redesign PRs open today do not change the team pages.

- At 320 and 375 px the content is wider than the screen: header buttons and member cards are cut, senior team names
  are 0 px wide and drop team names one letter (QA of #1732 and QA-LOW-13 of #1733).
- In `$teamId.tsx` adding and editing a member awaits `mutateAsync` without a catch, so a refusal ends as an unhandled
  rejection. A member who is already gone stays on the page after the 404 until a reload (#1731).
- A double click on "Rename" sends two requests and shows two toasts; "Unlink" behaves the same (QA-LOW-2, QA-LOW-4 of
  #1731).
- The change from `mutateAsync` to `mutate` for the rename has no test that was seen to fail without it (#1732).

**Verify:** A screenshot of `/team/$teamId` at 320 px has no sideways scroll; a component test answers 404 to the
member request and expects the list to be read again.

Source: QA of PR #1731, PR #1732 and PR #1733.

## 568. Teams and users API: five small gaps (2026-12-25)

**Progress (2027-01-02, still open).** PR #2077 closed bullet 1 (`team-notifications.util.ts` lowercase ID) and bullet 4 (`senior-share-change.race.realdb.integration.spec.ts`); bullets 2, 3, and 5 remain.

**Open (low, Coder + security-reviewer).** All fail closed or are cosmetic. The first was read in code, not run.

- An HR whose own id comes in uppercase is refused in `user-creation.service.ts` (403), and
  `team-notifications.util.ts` compares the raw added id as text, so an uppercase id is not recognised as the added
  member. Normalise the id at the boundary.
- The loser of two concurrent re-adds of a SENIOR gets `TEAM_ALREADY_HAS_SENIOR` instead of an answer that the person
  is already in the team (#1718).
- Creating a JUNIOR with a project sends no `PROJECT_MEMBER_ADDED`; the members service does (CD-2 of #1720). Whether
  it should is a question to the owner; change nothing before the answer.
- `senior-share-change.service.ts` opens proposals in the way that #1719 fixed elsewhere. The user lock seems to
  protect it: add the race test or note why it is not needed.
- Deleting a senior user cascades and leaves meeting transcripts without a link to an interview (#1698).

**Verify:** Per point; send the id in uppercase in the two API tests and expect the normal answer.

Source: PR #1698, PR #1718, PR #1719, PR #1720 and PR #1756.

## 569. Project pages: a share shown as certain, cut names, lost focus (2026-12-25)

**Open (low, Coder).**

- When the team shares cannot be read, the approval banner and the distribution card (`$projectId.tsx`,
  `ProjectTeamCards.tsx`) show the stored share as if it were final (CR-L-4 of #1726). After the own share of a
  project is cleared the page shows the general default although the share of the team applies (LOW-7 of #1733).
- Long names are cut without a tooltip, and a SENIOR's list has a profile link that is 0 px wide and has no name
  (QA-L-4, QA-L-6 of #1726).
- After a corrected field error the next click or Tab lands on the dialog; when Tab wraps in a scrolled dialog the
  focused control is off the screen (QA-L-31, QA-L-33 of #1724).
- A company name of only spaces passes the check on blur, and Save keeps the old value without a word (#1731).
- A junior who is busy on another project can be picked in the dialog; the toast does not say why the person was not
  added (QA of #1746).
- The projects page shows the error card on every `isError`, so a failed background refresh would hide a list that is
  already loaded (CR-L-5 of #1728; read in code, not reproduced).
- Waits for the owner: an ADMIN or HR can create a project for an archived senior (`lockProjectStaff` refuses only for
  a MANAGER), and a SENIOR who hires from the interview sheet gets a project at rate 0 without the dialog
  (`project-interview-seed.service.ts`).

**Verify:** Answer 500 to the team shares in a component test: the card says the share is not confirmed.

Source: PR #1724, PR #1726, PR #1728, PR #1731, PR #1733 and PR #1746.

## 570. A logo uploaded in the create-project form is not bound to the project (2026-12-25)

**Closed (2027-01-02).** Verified already fixed on `main`: PR #1921 (008aea8218) "Backlog 570 ... ac_verified: 570": the uploaded logo belongs to the new project from creation; a reused logoDocumentId is refused with LOGO_DOCUMENT_WRONG_PROJECT; PR #2030 covers the saved-project path.

**Open (low, Coder).** The logo is uploaded before the project exists. `assertLogoDocument` refuses the logo of
another project, but the uploaded document keeps no project id after the create, so another new project can take the
same file. The hire path uses the same check.
**Verify:** Create a project with an uploaded logo, then create a second one with the same `logoDocumentId`: refused
with the code used for the logo of another project.

Source: finding SPEC-L-1 on PR #1799 (older than that PR).

## 571. Interviews: board leftovers (2026-12-25)

**Open (low, Coder).**

- The `createdAt` and `updatedAt` of a card made or restored by a submission show that moment to the HR of another
  team (#1725). Masking only; no name is shown.
- After Cancel or Escape in the hire dialog opened from the board the focus is on `body` (QA of #1746).
  `/interviews?seniorId=` with an empty value shows zeros (CR-L-4 of #1728).
- After a reload within a second of a move the board can show the old column for up to 60 s (QA-LOW-5 of #1731).
- On the hire path the "to recompute" mark is not the last write of the transaction; #1744 fixed this order only for
  `create()` (CR-L-2 of #1746).
- Recordings: in `retryPendingPurges` a failed count query leaves that batch for the next full pass; `complete` reads
  the clock before it waits for the lock, so the lease can start slightly old (CR-L-1, CR-L-2 of #1822).
- A late webhook delivery together with a provider clock that runs ahead is not handled (rest of item 291); the
  receipt row is written in its own transaction, and the upload `create` of a recording holds its database connection
  during the calls to the provider (#1698).
- At 768 px a card that is dropped high in an empty column goes back to its old one (QA-L-6 of #1725, not looked at
  again).

**Verify:** Per point; for the first, read the card as an HR of another team and compare the time with the time of the
submission.

Source: PR #1698, PR #1725, PR #1728, PR #1731, PR #1746 and PR #1822.

## 572. Job queue and vacancies screens: small gaps (2026-12-25)

**Open (low, Coder).**

- The browser logs a 404 for `/tailored` when that feature is off (QA-L-8 of #1726). The "?" button in the HR queue is
  2 px past the edge at 320 px (QA-L-7).
- A wrong filter value says only "check the fields" and does not name the field (CR-L-2, CR-L-3 of #1731).
- `expectedSubmissionId` sent without `expectedVersion` is ignored without a message, and its comparison is
  case-sensitive (#1725).
- The cold load of the queue announces its loading line twice (CR-L-4 of #1686). The count of stopped sources is
  missing from the summary of `SourceBudgetPanel`. The stall factor of 4 in `use-source-health-labels.ts` repeats the
  API value without a contract test (CR-L-3 of #1686).
- Keywords are made unique before they get their canonical spelling, so «TypeScript TypeScript» can appear (QA-L-1 of
  #1686). Wording: "Judge it manually", "jobs" against "vacancies" in English, and the Ukrainian plural of
  `SENIORS_TRUNCATED` (COPY-L-1 to COPY-L-3 of #1686).

**Verify:** Per point; load the queue with a screen reader and count the announcements.

Source: PR #1686, PR #1725, PR #1726 and PR #1731.

## 573. Vacancy collection: code without a caller, unbounded statements, egress ranges (2026-12-25)

**Closed (2027-01-02).** PR #2074: fixed job-sourcing O(n^2) hot paths (`api-json.observe.ts`, `tech-match.ts`, `job-source-health.service.ts`), batched N+1 writes, hardened LaraJobs aside parsing, and removed dead exported types.

**Open (low, Coder).**

- `settleDeadAttemptReservations` has no production caller, so a reservation of an attempt that died without a run is
  never released; the function also does not check that the attempt is dead (SR-L-1, SR-L-2 of #1681).
- `UNCLAIMED_AVAILABILITY_PURGE_SQL` is one DELETE without a batch size; `alertsTodaySql` has no lower bound on the
  moment of the alert.
- A 410 of a Greenhouse detail page is read as a server fault; the comment of `listGoneCode` does not say that it is
  meant for list calls only.
- The "gone" rule also parks XML and RSS feeds, wider than the job boards the owner named; an enable after a disable
  skips the gone check once; the reason drops out of the health view after 14 days (reviews of #1680).
- The subscription branch of the queue visibility rule has the expiry gap that the grant branch had in item 350
  (#1682, reported by the author, not checked again).
- Egress: `64:ff9b::/96` and `2002::/16` are not refused addresses; `smartrecruiters.provider.ts` uses its own cache
  key and skips the slot check of item 297; `dou.provider.ts` calls fetch directly (#1679).
- The integration specs of the triage writes catch 2 of 9 hand-made faults; the unit spec catches the others (CR-L-1
  of #1821). A comment in `job-sourcing.suggestions.ts` should say that the suppression also hides a mutant that tests
  catch (CR-L-5 of #1810).

**Verify:** Per point; for egress, a unit test per range that expects `EGRESS_FORBIDDEN_ADDRESS`.

Source: PR #1679, PR #1680, PR #1681, PR #1682, PR #1810 and PR #1821.

## 574. Onboarding: focus, offline, long addresses (2026-12-25)

**Open (low, Coder).** PR #1856 rebuilds these screens. Look at each point again on that branch.

- After the wizard of a new account replaces the old one, after a signature, and when newer terms bring the person
  back, the focus is on `body` (QA-LOW-1 of #1825, QA-LOW-4 of #1885).
- At 320 px the toast covers the address in the header and the log-out button for about 7 s, and a long address is cut
  (QA-LOW-2, QA-LOW-3 of #1825).
- The terms step opened offline shows only the spinner, with no reason and no "Try again" (QA-LOW-5 of #1885). While
  the status request fails the wizard sends about 119 calls a minute (QA-L-7 of #1730).
- A second tab stays in the wizard after it was finished in the first one, and signing answers 409 until a reload
  (QA-L-8 of #1730). An old tab whose preview is refused tells the person to call an administrator, not to reload (QA
  of #1870).
- In the web step `sent` stays true after a success, so the button can stay dead if the status asks for the same step
  again; `confirmOnboardingStep` waits for `auth/me` without a limit (CR-L-1, CR-L-2 of #1825, read in code).
- `tosVersionId` is optional in the accept request so that an old web client still works. Require it when old tabs are
  gone (follow-up of #1885).

**Verify:** Walk the wizard with the keyboard at 320 px: the focus is on the heading of each new step.

Source: PR #1730, PR #1825, PR #1870 and PR #1885.

## 575. Texts: one term per meaning in contracts and statistics (2026-12-25)

**Open (low, copy-reviewer + Coder).**

- The heading «Документ верифіковано» (what the public page may claim is a question to the owner), and the dialog that
  says "confirmed" twice (SPEC-L-2, F-1 of #1733). The API
  text of the conflict differs from the note on the screen (F-2).
- The last wizard step mixes «Контракт» with «договору» and «профіль користувача» with «профіль співробітника» (F-3).
  The seed contract templates say «Переважний метод оплати» (F-4). The hint on `/stats` reads like a label (F-5).
- `CONTEXT.md` and the Ukrainian catalog use different words for "senior". Choose one and note it in the glossary.
- Russian comments are left in `apps/web/app/__tests__/support/mobile-keyboard-registry.ts`.

**Verify:** The copy review of the changed keys passes for uk and en.

Source: copy review of PR #1733, PR #1732.

## 576. Landing: form errors, one untranslated page, a font without Cyrillic (2026-12-25)

**Closed (2027-01-02).** Verified already fixed on `main`: NotFoundPage in apps/landing/app/routes/__root.tsx (line 202) is localised per URL segment with on-demand dictionaries for uk/ru/es/pt (#1965); contact-form.tsx lines 196-198 focus the first invalid field and wire aria-invalid; Cyrillic font subsets landed in #1962; es vacancy.relatedHeading is now "Vacantes similares" (es.ts line 356); poolOptions is gone from apps/landing/vitest.config.ts.

**Open (low, Coder + copy-reviewer).**

- `NotFoundPage` in `__root.tsx` is always in English.
- The application form does not focus the first wrong field and offers no email address when sending fails. Both forms
  check the fields as typed but send them trimmed (CR-L-2 of #1727).
- The placeholder `you@domain.com` is cut at 1024 px. The self-hosted Inter file has Latin letters only.
- The Spanish heading `vacancy.relatedHeading` says "Puestos similares", other Spanish texts say "vacantes".
- `apps/landing/vitest.config.ts` still sets `poolOptions`, which Vitest 4 removed (SPEC-L-2 of #1729).

**Verify:** Open an unknown address in each of the five languages; send the form with one wrong field and read
`document.activeElement`.

Source: PR #1727 and PR #1729.

## 577. Contracts: suppressions that hide caught mutants, an empty seed contract (2026-12-25)

**Closed (2027-01-02).** PR #2080 + PR #2082: removed the dead fallback and Stryker suppression in `contract-variables.util.ts`, added `Object.hasOwn` guards, and seeded `company_details` plus `companyDetailsSnapshot` in `seed/onboarding.ts` so all 20 seeded contracts pass `assertReadyToOffer`.

**Open (low, Coder).**

- Four `Stryker disable` comments in `contract-variables.util.ts` also silence five mutants that tests catch today.
  Delete or narrow them (CR-L-1 of #1868).
- The comment of `readContractVariables` does not say that the caller must check first who may read the contract. It
  has one caller, which does (SR-L-1 of #1868).
- The seeded JUNIOR contract has ten empty fields, so a seeded junior cannot sign (`CONTRACT_NOT_READY`, QA of #1870).

**Verify:** The mutation run of the file reports the five mutants as killed; a seeded junior can finish the
onboarding.

Source: gate review of PR #1868, QA of PR #1870.

## 578. Resumes: waits, a wrong comment, missing tests (2026-12-25)

**Closed (2027-01-02).** Verified already closed by PR #1920 during gardener Zone C audit.

**Open (low, Coder).**

- The answer to an upload waits for the clean-up of older source files. The wait for a free sandbox may count towards
  the limit of 600 s after which a run is taken as stuck (risk, not reproduced).
- The comment above the delete route in `resumes.controller.ts` says that a SENIOR may erase the own resume; the code
  refuses it (gate of #1877).
- The suppression reasons in `resume-erase.ts` name a spec that does not cover the guarded delete, and no test pins
  `BASE_ERASE_TIMEOUT_MS` (gate of #1866). No unit test covers `describeDbError` in the error line of
  `verification-sweep.ts` (LOW-1 of #1824). The checks of the tailored sweep log a failure and alert nobody (SR-L-1 of
  #1818).
- Model router: retries of a model that comes and goes have no cap, `restNonAlive` is counted while the model list
  cannot be read, and a stamp that is not a date resets the state file (CR-L-1, CR-L-3, SPEC-L-3 of #1755).
- The name check lets some separators through between the parts of a name (a bullet, an ampersand, a star, a
  backslash, an ideographic comma) and a short surname joined to digits, because `RUN_GAP` is a closed list (gate of
  #1748). Same contract as items 463 and 464.

**Verify:** Per point; for the last, one test per separator with an invented name.

Source: PR #1748, PR #1755, PR #1818, PR #1824, PR #1866 and PR #1877.

## 579. Test gates: two ways to look at nothing and pass (2026-12-25)

**Closed (2027-01-02).** PR #1913 + PR #2071: `mutation-gate.mjs` split into `scripts/devops/lib/mutation-*.mjs` with `test-mutation-gate-unknown-package.sh`, block-comment handling in `check-mutation-suppressions.mjs`, and O(n) scan fix.

**Open (medium, DevOps).**

- `mutation-gate.mjs` accepts an unknown package name in `MUTATION_PACKAGES` (`web` instead of `@crm/web`), prints
  "nothing to mutate" and exits 0.
- `check-mutation-suppressions.mjs` accepts a directive that binds to nothing, for example a comment after the last
  statement of a block. It checks only the form and the reason (found on #1903; the same family as item 315).
- `test-mutation-gate-node-pin.sh` was seen to fail on a machine whose Node differs from `.nvmrc`; not looked at
  again.

**Verify:** Run the gate with an unknown name: it exits non-zero and lists the known packages; put a directive on the
last line of a block: the checker refuses it.

Source: work on PR #1877 and PR #1903.

## 580. Two deploy scripts can overlap on the server (2026-12-25)

**Closed (2027-01-02).** Verified already fixed on `main`: PR #1910 (e746230f26) "Backlog 580 ac_verified 580": the deploy script takes a lock on the server and waits up to 10 minutes; follow-ups #1989 (a run waits for a leftover deploy script before it writes files) and #2002 (every server job waits for a deploy script left running).

**Open (medium, DevOps).** `deploy.yml` has `cancel-in-progress: true`. Cancelling stops the runner, not the script
that already runs on the server over SSH, and no `flock` guards that script. A merge in the wrong moment can stop a
deploy between two DDL files or start a second one beside it. Seen in the review of #1819, not reproduced.

- Smallest fix: the server script takes a lock file at its start and the second one waits or fails loudly; or the
  deploy job is queued instead of cancelled.

**Verify:** Start the server script twice in a test container: the second one waits or exits with a clear message, and
the DDL steps of the two never mix.

Source: review of PR #1819; stage S5.

## 581. CI and image builds still depend on Docker Hub limits (2026-12-25)

**Closed (2027-01-02).** Verified already fixed on `main`: PR #1910 (ac_verified 581): image builds use registry mirrors and E2E Postgres pulls with three attempts; PR #1968 removed the follow-redirects override from package.json (grep now empty); scripts/devops/tests/test-install-playwright-system-deps.sh now runs under lib/run-with-timeout.sh (touched by #1910/#1968/#1999).

**Open (low, DevOps).**

- Image builds pull their base images and buildkit from Docker Hub without a login (SPEC-L-1 of #1740); so do a few
  images in the end-to-end and nightly workflows (CR-L-1 of #1714). The mirror can answer 429 for an image it has not
  cached, and `docker run` is not repeated (CR-L-1 of #1740).
- The `follow-redirects` override in the root `package.json` can go: axios asks for a safe version itself since #1848.
- A case of `test-install-playwright-system-deps.sh` depends on the speed of the runner.

**Verify:** A build with Docker Hub blocked succeeds, or the workflow says in one line why it cannot; `pnpm audit` is
unchanged without the override.

Source: PR #1714, PR #1740 and PR #1848.

## 582. Local hooks: false refusals and blind spots (2026-12-25)

**Closed (2027-01-02).** PR #2078: closed in the hooks and guards hygiene pass (6,124 passing guard-test assertions).

**Open (low, DevOps + Architect).**

- False refusals: `OWNER-SWEEP` on a long compound command, `pre:bash:safety` on the word "alias",
  `pre:bash:cross-agent-blast` on a `sed` pattern read as a path. The live-database guard and `DEVSERVER-TTL`
  contradict each other for a built API started with `node dist/main`.
- Blind spots: the edit hook does not see a redirect or `sed` that writes to `apps/**` in a clone;
  `pre-bash-prettier-gate.sh` does not check `.mjs` files.
- The i18n commit hook reads the working tree, not the index, and its guard test misses four breakages, for example
  `pnpm i18n:extract || true`; the ESLint rule has gaps and false positives (CR-L-1 to CR-L-4 of #1729).
- Rules: `zone-of-write.md` has no exception for a coder who registers a new spec in an end-to-end shard of `ci.yml`,
  and the step table of `contracts.md` does not name the rule that #1739 added.

**Verify:** The guard test of each hook has a case for the point; the two rule files name the cases.

Source: work of stages S6 and S7, PR #1729 and PR #1739.

## 583. Integration specs: shared data and one call limit (2026-12-25)

**Progress (2027-01-02, still open).** Gardener Zone G confirmed all free bullets are closed on `main`; blocked bullets remain.

**Open (low, AutoTest/Coder).**

- `users.manager-drops.rbac.integration.spec.ts` makes exactly 5 calls to `POST /users/drops` as one MANAGER, the
  limit of the endpoint for a minute. The next case added there gets 429 (CR-L-1 of #1872).
- `project-write-race.realdb.integration.spec.ts` reads the whole notifications table; the
  `notification-email.cron.crm-app` spec fails when older mail rows are in the queue.
- `manager-share-profile.spec.ts` and `manager-share-create.spec.ts` leave one archived MANAGER per run (#1759).
- No unit test notices when the project list also loads team overrides for hidden rows (CR-L-1 of #1828).
- No test pins the first interview schema in `manual-index-lock-wait.integration.spec.ts` against a dropped schema
  prefix; the deadlock branch is tested in the interviews file only (CR-L-2 of #1763, not looked at again).

**Verify:** Run each spec twice on the same scratch database, and once with foreign rows in the two tables: green.

Source: PR #1759, PR #1763, PR #1828 and PR #1872.

## 584. Critical path lists miss five places (2026-12-25)

**Closed (2027-01-02).** Verified already fixed on `main`: PR #1908 (0f476f3393) "Closes backlog 584": the five paths (contract access, user-create rules, two provider files, contact-redaction patterns) are in CRITICAL_PATH_GLOBS of scripts/architect/flow-gate.mjs and scripts/devops/owner-verdict-zones.json.

**Open (medium, DevOps + security-reviewer).** A PR that changes only these files is not asked for a security review.
The lists are `CRITICAL_PATH_GLOBS` in `scripts/architect/flow-gate.mjs` and `scripts/devops/owner-verdict-zones.json`
(it must contain the first; a unit test checks that).

- RBAC: `apps/api/src/contracts/**` and `apps/api/src/users/user-create-input.util.ts`.
- Credentials: `api-json.page-attempt.ts` and `api-json.collect-pages.ts` (they hold what `api-json.provider.ts` held
  when it was listed) and `packages/shared/src/schemas/resume-contact-text.ts` (the redaction uses it, CR-L-2 of
  #1788).

**Verify:** The unit test of the two lists passes, and the gate asks for `Security-Review` on a diff that changes only
one of the files.

Source: reviews of PR #1774, PR #1788 and PR #1868.

## 585. Accepted limits of the backlog closeout (2026-12-25)

**Closed (2027-01-02, obsolete).** Superseded backlog closeout record: actionable items were consumed by later PRs (#1995, #2007, #2030) and the remaining limits are owner-accepted.

**Accepted (low).** Written down so that nobody files them again. None of them loses money or data or shows a person
what the role may not see.

- A permanent delete that stops half way: the thumbnail goes first, so a restored document can lack its preview. The
  file is whole and the card shows its icon (CD-1 of #1882).
- A resume removed by another request during the last try of a delete still answers 409; the next request gets 404
  (CD-1 of #1877).
- Newer terms published while a person works are asked for after the 5 minutes for which the status is reused (QA of
  #1870).
- Two sources that enqueue the same postings in opposite order can deadlock in the bridge. The run fails and the next
  one delivers everything; seen only in a forced race (gate of #1901).
- An emoji written as two numeric references in a feed stays as that text; display only (CR-L-3 of #1901).
- The salary note limit counts UTF-16 units, the column counts characters. The request schema lets no longer note in
  (CR-L-2 of #1883).
- A share of random texts keeps a piece that the old redaction of telemetry removed; they are not real secrets (SR-L-3
  of #1811). A hung query stops the purge job until the pool frees it (CR-L-1 of #1717, see item 367).
- The 400 of the money list repeats an unknown query name, only to the ADMIN who sent it (SR-L-3 of #1819).
- No test covers an offline refresh of a profile that is already loaded in the edit form (CR-L-4 of #1892), and
  "Loading…" there shares its message context with the source list (COPY-L-2 of #1892).

**Status.** Act on a point only when somebody meets it.

Source: gate reviews of PR #1717, #1811, #1819, #1870, #1877, #1882, #1883, #1892 and #1901.
