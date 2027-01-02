# project-state — Facts inventory

Single source of truth for the **factual state of the project**: phases, migrations, RBAC, business rules, the shared schemas inventory, technical gotchas.

**Who should read:** all agents upfront at session start (~25 KB).
**Who updates:**

| Information              | Update owner | When                                   |
| ------------------------ | ------------ | -------------------------------------- |
| Phase status             | Master       | After each merge                       |
| Drizzle migrations       | Master       | After `db:generate`                    |
| RBAC matrix              | Master       | On a logic change                      |
| Canonical versions       | DevOps       | On an upgrade (then also — `RULES.md` §7) |
| Shared schemas inventory | Coder/Master | On adding a new module                 |
| Tech gotchas             | Coder        | On discovery                           |

---

## 1. Phases — current status

- [x] **PHASE 1**: Layout (Sidebar + Header, RBAC navigation)
- [x] **PHASE 2**: Team (Teams, team_members)
- [x] **PHASE 3**: Projects (Projects, project_members)
- [x] **PHASE 4**: Interviews (Interviews Kanban, dnd-kit)
- [x] **PHASE 5**: Finance (transactions, NBU rates, PDF, etherscan; the finance model refactored → payout_requests + pending_obligations)
- [x] **PHASE 6**: Documents (S3-compatible: dev RustFS / prod Cloudflare R2 — MinIO removed 2026-09-24, #709; the `documents` table, PDF inline preview, search/sort, receipt lifecycle)
- [x] **PHASE 7**: Profiles (`/profile`, `/profile/$userId`, telegram+phone, **photo S3** via `avatarDocumentId`) + Legend **per-project** (#150 + #164: `legends` with projectId UNIQUE + `legend_entries` journal; RBAC: the related ADMIN/HR/JUNIOR see/edit it, the subject is excluded)
- [x] **Contracts + Onboarding** (outside the original 9-phase plan): `contract_templates`, `employee_contracts`, `signed_contracts`, ToS (`tos_versions`/`tos_acceptances`), a template variables system, a two-column UA|EN PDF, `/onboarding`
- [x] **DROP role**: payment-routing (`dropSharePercent`, `payout_requests`, `pending_obligations`)
- [x] **PHASE 8**: **"Company account" (USDT ERC-20)** ✅ closed — a single wallet; incoming verification by a link to a tx (etherscan + a block progress bar, idempotent by `txHash`); ADMIN dividends; salary/expense/admin-income + drop-payout via the company account. **NOT on-chain** (smart contracts cancelled by the owner 2026-06-17). PR #249–#265 (+ #277 throttle). Details — §1.1
- [ ] **PHASE 9**: Dashboard — partly stale (per-role dashboards are already at the root `/` #223); redefine = a generic ADMIN/SENIOR dashboard (#231 MED-defer) + cross-role analytics. See ADR 2026-06-17 Part 3(c)
- [x] **VACANCY SOURCING — store (r5 Phase 1)** ✅ closed 2026-10-21, on production. External vacancy sourcing → relevance → autosubmit; the store half is built, the collection half is not. Details — §1.2
- [ ] **PHASE 9**: Dashboard — see the line above this block; unchanged by the vacancy epic.
- **Current focus (snapshot 2026-11-15, replacing the 2026-11-14 one):** the vacancy-sourcing epic, now at **r5 Phase 8 (rollout)**. Phase 7 closed (#1323, #1324, #1330, #1331). Phase 8: runbook `docs/runbooks/vacancy-sourcing.md` + measurement log + human-only items 8–11 written; activation (8.2) waits on the owner decision brief in `.claude/tasks/task-vacancy-8-rollout.md`; nothing is enabled. The first read-only production check (8.3, 2026-11-14) found **schema drift** (six `manual-staged/` files unapplied while the code reads their columns; backlog 434). Owner approved the prod DDL; #1333 promoted the files through `deploy.yml` and its deploy succeeded (2026-11-15), #1338 fits the CIC builds in the ssh window. The production re-check (runbook §13.1) is still open and needs owner-permitted read-only SSH. Details — §1.2 (Phase 7 table there is historical). The **Claude Design** migration status stays unverified.

### 1.2. VACANCY SOURCING — store shipped, collection not (r5 Phase 1, closed 2026-10-21)

> Plan and design: `docs/superpowers/plans/2026-10-10-vacancy-sourcing-plan.r5.md` and its `-design.r5.md`
> sibling. The `2026-10-04` pair is **superseded** by r5 and kept only for task-number traceability.

**What is on production.** The whole `job_opportunities` store — 16 canonical, collection and queue
tables across three increments (#1011, #1015, #1017) — its forward DDL (#1022), the append-only
triggers on `job_queue_actions` with the two sanctioned retention shapes (#1026), least-privileged
database roles taking the API off the bootstrap role (#1027, ADR `2026-10-17-db-least-privilege-roles`),
and the end-of-retention purge **live on a daily schedule** (#1062). The shared contract surface lives
in `packages/shared/src/schemas/job-sourcing.ts` with its own api-errors module.

**Retention policy, frozen by the owner 2026-10-17:** two years, uniform across every event kind; at
expiry the rows are **deleted**; free-text reasons are prevented at input rather than redacted after.
The legal memo recording the erasure analysis is `docs/legal/2026-10-17-job-queue-actions-erasure.md`.

**What is NOT built, stated so nobody infers otherwise from "Phase 1 closed":**

- **No collection.** No provider fetches anything into this store yet; Phase 2 (provider kit) is in
  progress elsewhere. Nothing writes to the queue tables, which is why several hardening items below
  are deferrable.
- **Erasure of a person from the audit log is NOT discharged** — legal memo §8 item 3. A redaction
  cannot append its required `REASON_REDACTED` evidence row, because the enum value and two CHECK
  branches do not exist, so `crm_retention_redact_action_reason` fails closed with `42501`. Deliberate:
  a grant is justified by a failing run, not by a trigger covering for it. Task 1.4b.
- **`job_queue_actions.created_at` is writer-settable**, and the live purge makes that load-bearing —
  the trigger's own two-year bound reads the same untrusted column. Must land before the first writer
  to that table. Backlog 263.
- **Task 1.1 was never executed as its own increment**; its contents arrived with Task 1.2 and were
  reconciled after the fact (19 findings, 6 fixed in #1063, 13 routed to the tasks that produce or
  consume the shapes). The three external-URL guards are kept in step **by hand** — backlog 261.

**Phase 7 — the queue UI (status 2026-11-09).**

| Task                  | State                                   | Where                                                                                                                       |
| --------------------- | --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| 7.2 list              | merged                                  | #1272 (`f00b1e44`)                                                                                                          |
| 7.2b infinite scroll  | merged                                  | #1276 (`ec03d6fb`)                                                                                                          |
| 7.2c chips            | merged                                  | #1283 (`a0dfe24e`)                                                                                                          |
| 7.2d senior filter    | merged                                  | #1282 (`4da1e29f`)                                                                                                          |
| 7.3 card              | in review                               | #1302                                                                                                                       |
| 7.3b card API fields  | proposed; owner decision pending (A2)   | backlog item 396; recommended right after 7.4                                                                               |
| 7.4 actions + i18n    | not started                             | `.claude/tasks/task-vacancy-7-4-actions.md`                                                                                 |
| 7.5 ADMIN source      | not started (Design Tier 2)             | plan r5                                                                                                                     |
| 7.6 E2E               | not started (incl. 320 px overflow)     | plan r5                                                                                                                     |
| Phase 8               | not started                             | 8.1 runbook · 8.2 owner + DevOps activation · 8.3 post-deploy checks                                                        |

**Owner constraint still binding:** external GET requests to job sites, for measurement or scraping,
need the owner's explicit go-ahead in chat first. None have been made (superseded 2026-11-19: owner go-ahead for connect-all, see §1.3).

### 1.3. JOB SOURCES — connect-all phase closed (state on prod 2026-11-21)

> Per-site research (access path, terms, decision, block): `docs/superpowers/research/2026-11-20-html-sources.md`.
> Runbook: `docs/runbooks/vacancy-sourcing.md`. Rule still binding: **NO_EVASION** — a 403, a 429 or a
> Cloudflare / bot challenge ends the run; no User-Agent change, proxy or headless browser.

- **Connected (collecting on prod):** every source on the owner's 2026-11-19 list except the four below,
  including Djinni (works: postings stored although the feed withholds the employer, #1433), We Work
  Remotely (#1428), Arbeitnow (24 MiB cap with a near-cap warning, #1438), Working Nomads and
  SmartRecruiters (#1429), and six HTML sources: Next Level Jobs (#1443), The Hub, JustJoin.it,
  Landing.jobs (#1444), Dice and No Fluff Jobs (#1445). The owner accepted the terms risk for the HTML
  sites whose terms prohibit or do not address automated collection.
- **Not connected:** EU Remote Jobs — by owner decision (terms forbid it, no feed). DOU —
  Cloudflare challenge on the server IP; stays enabled and pauses itself with the
  `ACCESS_POLICY` reason (#1427). Welcome to the Jungle — 403 from CloudFront; no adapter. Both are
  technical blocks under NO_EVASION, not open work.
- **Removed:** The Muse — vendor removed the API, 404 on 2026-11-23.
- **Vacancy listed by a second source (owner decision 2026-12-27):** a listing by any source that shares the
  record keeps it from expiring and reopens it when closed. Only its owner, normally the first source, judges
  absence; an owner that is deleted or no longer collected loses the record to the next source that lists it.
  Limit: an owner that reads whole lists can still close a record another source lists (ADR 2026-11-01).
- **Enabling:** new sources keep seeding `enabled = false`; an ADMIN enables one with the enable switch on
  the admin sources page (#1442, which also shows real runs and resets failures).
- **Availability reconciliation** runs hourly and is switched on in prod (#1426). Both closure paths need a
  run with `FULL_INVENTORY` or `WINDOW` coverage; a source we read only up to a page cap ends every run
  `PARTIAL` and can never show that a posting is gone (backlog 470).
- **Vacancy age limit (owner decisions 2026-11-25 and 2026-12-27):** 60 days from the publication date (else
  first seen); 30 days when only sources that can never show a closure still list the vacancy.
  For a record that several sources share, its owner decides which limit applies.
- **Owner decisions 2026-11-21 (tasks in flight):**
  - HTML sources run **4 times a day** (task sources-15).
  - SmartRecruiters host budget **10 requests a minute** (task sources-15).
  - A **structured salary field** (min / max / currency / period), filled from structured sources only, no
    free-text parsing (task sources-17).
  - **Cross-source dedup**: normalized title + company within 14 days, the ATS copy wins; Ashby keyed by
    job id (task sources-18).
  - Hardening of the sitemap core (robots.txt checked in code, no redirects, 410 on a detail page, one
    request report per fetch, a linear Next Level Jobs apply-button scan) is task sources-16 (Master A1).

### 1.1. PHASE 8 — implemented ✅ (REDEFINED 2026-06-17; smart contracts cancelled)

> The full roadmap + safety-gates + open questions — ADR `docs/architecture/2026-06-17-planning-audit-roadmap.md` (Part 3b, Part 5).

- **NOT on-chain.** No Solidity / Hardhat / mainnet deploy / external audit / multisig. Risk M (not H).
- **Company account:** a single wallet (USDT ERC-20) to which SENIORs and DROPs transfer money.
- **Incoming confirmation:** the sender sends a **link to the transaction** → the backend verifies it via `etherscan.service.ts` (already exists). Confirmed (≥ the block threshold) → credit; pending → a **block-resolution progress bar** in the UI. Idempotent by `txHash`.
- **One transfer, one settlement** (`consumed_tx_hashes`): a payout, a salary and a company deposit each need a
  transfer that no other record holds. Incomes are the exception (owner decision 2026-12-27, #1721): two or more
  incomes may name one transfer and none is refused. An income of a SENIOR or a DROP, an expense, an admin
  transfer, a manager payout and a paid owed share never claim their transfer. Whatever the kinds, two live records
  on one transfer show the ADMIN a warning in the list and in the windows. Four cases are normal and show none: the
  incomes of the ADMIN and of the MANAGER of one project, exactly one share each; an income with its own payout;
  owed shares that the ADMIN pays together, also after an edit reopened one; expenses with nothing but expenses.
  `PAYOUT_CONFIRMED` and `PAYOUT_ADMIN` only repeat the transfer of their payout: they are not counted and carry no
  warning, the payout does. One ADMIN_INCOME holds the claim; a release passes it to another live ADMIN_INCOME.
  A tronscan.org link counts too (`extractTransferHash`, 64 hex without 0x): its transfer is claimed and marked,
  never verified on-chain. The typed hash of a payout or a salary stays 0x-only.
- **ADMIN dividends:** withdrawal from the company account as dividends (the business logic on the Finance page); 50/50 between ADMINs is preserved + a **shared company account** for salaries/expenses.
- **Safety:** no auto-credit without confirmed; RBAC (withdrawal only by ADMIN); a Legal pre-check (UA crypto/AML/taxes); integration guard tests (FM-5). The design — Mode A.

---

## 2. Tech stack — canonical decisions

- **Monorepo:** Turborepo + pnpm
- **Frontend:** React + **Vite SPA** (NOT TanStack Start/vinxi) + TanStack Router/Form/Query + Tailwind v4 + shadcn/ui + Framer Motion
- **Backend:** NestJS 11 + a Fastify adapter + Drizzle ORM (PostgreSQL)
- **Validation:** Zod v4 (strict). All API requests/responses via `.parse()`. DTO in NestJS via Zod, NOT class-validator.
- **Testing:** Vitest (unit), Playwright (E2E)
- **Routing:** TanStack Router file-based (`apps/web/app/routes/**`)
- **Styling:** Tailwind v4 + shadcn/ui. No hardcoded colors (`text-[#...]`)
- **Animations:** Framer Motion, 200-300ms, only appropriate ones

Versions — see `RULES.md` §7.

---

## 3. RBAC — the role matrix

6 roles (`ROLES` in `packages/shared/src/types/roles.ts`): `ADMIN | SENIOR | JUNIOR | HR | DROP | MANAGER`. Authentication is global (`APP_GUARD` `JwtAuthGuard`). `RolesGuard` is not global and does nothing without `@Roles`, so each endpoint checks the role either with `@UseGuards(RolesGuard)` + `@Roles` together, or with an assert in the controller or service body.

| Role           | What it can do                                                                          |
| -------------- | --------------------------------------------------------------------------------------- |
| **ADMIN**      | Everything. Sees all data of all users. Excluded from all teams (an RBAC quirk)         |
| **SENIOR**     | Their projects, their interview board, their transactions                               |
| **JUNIOR**     | Projects where they are an active member (project_members with leftAt=NULL)             |
| **HR**         | Their teams (SENIOR and DROP), the projects in their scope (§4.1), the interview boards of their seniors |
| **DROP** | Payment routing: their own team, the projects they are the drop of, their own transactions |
| **MANAGER** | The projects and teams assigned to them (`managerId`), the people in that scope (`getManagerScope`; writes only to people exclusively theirs, `isExclusivelyMine`), the cash rows recorded under them, their own partner account. Creates and pays the salary of any active JUNIOR or HR except themselves, also outside that scope and for months after the legacy cutoff (`managerPayableSalaryScope`, owner 2026-12-20) |

### 3.1. Sidebar navigation (RBAC visibility)

| Item       | Route         | ADMIN | SENIOR | JUNIOR | HR  | DROP | MANAGER |
| ---------- | ------------- | ----- | ------ | ------ | --- | ---- | ------- |
| My project | `/project`    | —     | —      | ✓      | —   | —    | —       |
| Dashboard  | `/`           | ✓     | ✓      | —      | ✓   | ✓    | —       |
| Pending    | `/pending`    | ✓     | ✓      | ✓      | ✓   | ✓    | ✓       |
| Finance    | `/finance`    | ✓     | ✓      | ✓      | ✓   | ✓    | ✓       |
| Stats      | `/stats`      | ✓     | —      | —      | —   | —    | ✓       |
| Users      | `/users`      | ✓     | —      | —      | —   | —    | —       |
| Team       | `/team`       | ✓     | ✓      | —      | ✓   | ✓    | ✓       |
| Projects   | `/projects`   | ✓     | ✓      | —      | ✓   | —    | ✓       |
| Interviews | `/interviews` | ✓     | ✓      | —      | ✓   | —    | ✓       |
| Documents  | `/documents`  | ✓     | ✓      | ✓      | ✓   | ✓    | ✓       |
| Legend     | `/legend`     | —     | —      | ✓      | —   | —    | —       |
| Vacancies  | `/vacancies`  | ✓     | —      | —      | ✓   | —    | ✓       |
| Job queue  | `/job-queue`  | ✓     | —      | —      | ✓   | —    | ✓       |
| Admin      | `/admin`      | ✓     | —      | —      | —   | —    | —       |
| Profile    | `/profile`    | ✓     | ✓      | ✓      | ✓   | ✓    | ✓       |

The matrix is a copy of `ROUTE_ACCESS` and `DASHBOARD_NAV_ROLES` in `apps/web/app/lib/route-access.ts`; the sidebar reads `ROUTE_ACCESS` through `navRolesFor` and takes the Dashboard item straight from `DASHBOARD_NAV_ROLES`, so a mismatch here means this file is stale, not the code. Rows are in sidebar order. The Dashboard row is visibility only: `/` has no `ROUTE_ACCESS` entry and no role is refused there (`JUNIOR` is redirected from `/` to `/project`). A `SENIOR` without an active team loses Projects and Interviews.

Stats (`/stats`): a role outside the row is sent to its role home (`ROLE_HOME`: `/`; for `JUNIOR` that is `/project`, for `MANAGER` `/profile`). `ADMIN` sees the whole page: the economic part, the income-compliance section, the company and partner balances, the HR / Team / Projects placeholders. `MANAGER` sees only their own partner account (`ManagerStatsView`).

---

## 4. Business rules (key constraints)

### 4.1. Teams

- ADMIN is excluded from all teams (`TEAM_ADMIN_CANNOT_BE_MEMBER`).
- ADMIN or MANAGER creates and archives a team; a MANAGER only their own, with people exclusively theirs. An HR gets a team by creating a SENIOR, which builds the senior's team.
- A JUNIOR on a team roster is **derived** from `project_members`, whatever `team_members` holds (ADMIN, HR or the team's MANAGER can store a JUNIOR there too). `TeamsService.mapTeam()` pulls JUNIORs from `project_members` WHERE `leftAt IS NULL` AND `project.seniorId = team's senior`.
- Protection: you cannot remove the SENIOR (`TEAM_CANNOT_REMOVE_SENIOR`; rotate the senior or archive the team), you cannot remove the last HR (`HR_REQUIRED_MINIMUM_ONE`).
- Rotating the senior of a drop team (`POST /teams/:id/rotate-senior`): ADMIN, or the team's MANAGER with a senior exclusively theirs (owner decision 2026-12-23). Every other role, an HR of the team included, gets 403; the UI shows the action to ADMIN and MANAGER only.
- **HR scope** (owner decision 2026-11-19, reverses task-hr-team-exclude-drop): a project is in an HR's scope when its SENIOR **or** its DROP is an active member of one of the HR's active teams (`getHrScope` / `hrCoversProject` in `common/hr-access.service.ts`). HR lists DROP teams, opens the DROP's profile, and reaches juniors of drop-projects. Creating a project stays senior-scoped. An HR cannot add a SENIOR or a DROP to a team (`TEAM_ADD_SENIOR_ADMIN_ONLY`, `TEAM_ADD_DROP_ADMIN_ONLY`), since that membership grants scope: ADMIN adds them, and a MANAGER when the person is exclusively theirs. HR CONTRACT documents stay senior-only (open owner question).

### 4.2. Projects

- One JUNIOR maximum per active project.
- `project_members.leftAt` — a soft delete: `NULL` = active, `timestamp` = left.
- Only a JUNIOR or an HR can be added as a `project_member` (`assertCanAddMember`, `PROJECT_MEMBER_ROLE_RESTRICTED`).
- Closing a project means archiving it (`archivedAt`); it can be restored. `project_status` holds only `DRAFT | ACTIVE | REJECTED`, there is no `CLOSED`.
- `seniorId` — an FK to `users.id`, directly in the `projects` table (not via `project_members`).

### 4.3. Interviews

- Each board is personal to a senior. `?seniorId=<uuid>` in the URL via TanStack Router `validateSearch`.
- HR sees the boards of their seniors; MANAGER — the boards of the seniors in their scope (`getManagerScope`): create, update and move only where the senior is theirs alone (`assertManagerOwnsBoard`), never delete; ADMIN — all.
- DnD via dnd-kit with `closestCenter` (mandatory for a cross-column drag).
- `position` — an integer, renormalized on each move.
- Stages: `SUBMITTED | HR_SCREEN | ENGLISH_CHECK | TECH_INTERVIEW | FINAL_INTERVIEW | CLIENT_INTERVIEW | OFFER_RECEIVED | HIRED | REJECTED | ARCHIVED`.
  The first move to HIRED must carry the project with a rate above 0, for every role that may move the card
  (`INTERVIEW_HIRE_PROJECT_REQUIRED`; owner 2026-12-27). No project is created for an archived SENIOR,
  whoever creates it.
  `SUBMITTED` is the first column (same order as the Postgres `interview_stage` enum): an HR submit from
  the vacancy queue lands there as the senior's interview card (#1431).
- SENIOR has **no** access to the vacancy queue; the senior sees HR queue results only as Interviews cards.
- **Vacancy-queue scope** (owner decision 2026-11-24, reverses #1481 "DROP teams never take part"):
  every live (non-archived) team of either type, SENIOR or DROP, is a queue scope. An HR reads the
  union of their own live teams, so an HR of DROP teams only gets a queue, not the no-team state;
  active SENIOR-role members of a drop team appear in the queue, the senior picker and the card,
  and are eligible for triage, submit and external submission. HR never gets the studio scope;
  archived teams and left memberships stay excluded; ADMIN may name any live team.
- An HR cancel archives the card only while it is still in `SUBMITTED` (owner decision 2026-11-19).
  `ARCHIVED` does not record who archived a card, so an HR re-submit restores a card the senior archived
  themselves (backlog 468).
- **Interview recordings are kept 12 months, then purged** (owner decision 2026-12-27, backlog 280), counted
  from their arrival in the CRM, never from the recorder's clock. Deleting the interview purges them at
  once. A purge clears the transcript, notes, analysis, title, meeting link, media files and file names; the
  emptied row stays, so the CRM refuses the same recording (recorder source + recording id) when it is sent
  again, through a second connection too. A copy already live in another connection is a recording of its own:
  it stays until its own purge; if it is not linked, an ADMIN purges it through the API (the unmatched list in
  the web app has no button for it). A recorder whose CRM destination was deleted and created again has a new source and new ids: what it sends counts as a
  new recording.
  Media that never got a recording row expires 12 months after its upload. The nightly job works in batches
  and logs counts only. `meeting_recorder_audit_log` never holds a meeting link, only that it was set, changed
  or cleared, so it is not pruned.

### 4.4. Finance

- Workflow: SENIOR or DROP declares project income → ADMIN validates or rejects it (`PATCH /api/transactions/:id/validate`) → SENIOR or DROP creates a payout request and pays it (smart contracts were cancelled, see §1.1). The JUNIOR's salary is a separate fixed `SALARY` row. Of the profit left after the senior and drop shares, project expenses, junior salary and manager-settlement expenses, the MANAGER earns their snapshotted `managerSharePercent`; the rest of the profit is the ADMIN's.
- Monthly salary (owner decision 2026-12-27): every JUNIOR who is not archived and has an amount gets one salary a month, the same rule as for HR. Projects play no part in who is paid: a junior on two projects gets one salary, and one on a DRAFT or REJECTED project or on none is paid too. The amount is always the junior's own `monthlySalary` (owner, 2026-12-27: "the junior gets only the salary set in their profile"); a project cannot set another one, and the old columns `project_finance_settings.junior_salary_override` and `transactions.salary_override_conflict` are dropped (`2026-12-28_drop_salary_override_columns.sql`). A person who was invited and never signed in is paid too once an ADMIN set the amount. The row is booked on the ACTIVE, not archived project whose open membership covers the month (several: the earliest joined, then the lowest id); otherwise on no project. A project that was archived in an earlier month and restored in a later one does not count for the months between. The manager's charge follows `resolveJuniorSalaryAttribution`: also a project that ended during the month. A month at whose end an HR or JUNIOR was archived is not listed after their restore. A junior or HR without an amount is not paid and stands in the ADMIN's list of missing salaries.
- A planned salary (its day is still ahead) that an ADMIN pays early gets the real payment day, not the planned one; the day may go back to the day the row was created (owner, 2026-12-27). A MANAGER pays only from the salary's own day.
- Transaction statuses (`transactionStatusEnum`): `PENDING → VALIDATED → PENDING_PAYMENT → PAID`, or `PENDING → REJECTED`. No current writer sets `LOCKED` or `PENDING_CASH_CONFIRM` (`accepted-tx-status.ts`).
- Invoice statuses (`invoiceStatusSchema`): `PENDING → SIGNED`.
- Payout request statuses (`payoutRequestStatusEnum`): `PENDING → PAID`.
- Rates: NBU (`nbu-currency.service.ts`).
- Etherscan integration: `etherscan.service.ts` — verification of crypto transactions.
- PDF invoices: `apps/api/src/invoices/invoice-pdf*.ts`.

### 4.5. Documents / Profile

- Files (documents, photos) — AWS S3 with compression:
  - `sharp` for images
  - `pdf-lib` for PDF
- A USDT wallet is mandatory for SENIOR and ADMIN (USDT-only roles). Other roles may use `BANK_UAH_FOP`.
- Changing the wallet — with a confirmation (security).

---

## 5. Drizzle migrations (0000–0009 applied)

> ⚠ **Fact (2026-06-11):** the baseline is **squashed** → `0000_purple_runaways` (all core tables) + `0001_employee_contracts`, `0002`–`0003` (contracts/onboarding), `0004_contract_templates_remove_version`, `0005`, `0006_employee_contracts_custom_values`, `0007_cleanup_orphan_senior_payout_requests`, `0008_quick_mac_gargan`, `0009_legends_per_project`. The table below — is **pre-squash historical** (the names/numbering do NOT correspond to anything on disk: those migration files are gone, and `apps/api/drizzle/` now holds only `manual*/`; the `schema.ts` comments about "migration 0007–0013" — are also historical).

| Migration                    | What                                                                                                                                                                       |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0000_lethal_dark_beast.sql` | `users` + the role enum (`ADMIN/SENIOR/JUNIOR/HR/ACCOUNTANT`)                                                                                                               |
| `0001_*`                     | `teams` + `team_members`                                                                                                                                                    |
| `0002_*`                     | `projects` + `project_members` + enums (currency, project_status)                                                                                                          |
| `0003_*`                     | `interviews` + the `interview_stage` enum                                                                                                                                  |
| `0004–0011`                  | Finance: `transactions`, `expenses`, `junior_payments`, `invoices`, `invoice_transactions`, `payouts`, `payout_transactions`, the partner enum, `exchange_rate`, `project_logo` |

**Apply:** `pnpm --filter @crm/api drizzle-kit migrate`
**Seed:** `pnpm --filter @crm/api db:seed`
**Create a new one:** `pnpm --filter @crm/api db:generate`

### 5.1. Active DB tables (23)

`users` · `teams` · `team_members` · `projects` · `project_finance_settings` · `project_members` · `interviews` · `payout_requests` · `transactions` · `pending_obligations` · `documents` · `invoice_signatures` · `contract_templates` · `signed_contracts` · `tos_versions` · `tos_acceptances` · `employee_contracts` · `notifications` · `user_audit_log` · `team_audit_log` · `project_audit_log` · `legends` · `legend_entries`

> **The finance model is refactored:** the old `expenses`/`junior_payments`/`invoices`/`invoice_transactions`/`payouts`/`payout_transactions` → consolidated into `transactions` (+`seniorSharePercent`/source) + `payout_requests` + `pending_obligations`.

---

## 6. Shared schemas inventory (`packages/shared/src/schemas/`)

The Single Source of Truth for all types. Frontend and backend import from `@crm/shared`.

> ⚠ **Fact (2026-06-09):** the table below is incomplete. The real files: `auth`, `users`, `payment-requisites`, `teams`, `projects`, `interviews`, `finance`, `invoices`, `documents`, `contracts`, `employee-contracts`, `tos`, `onboarding`, `notifications`, `admin-actions`, `audit-log`, `view-permissions` (`api.ts` removed).

| File            | Main exports                                                                                                                                                                                                                                                                                                                                             |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `auth.ts`       | `SessionUser`, `googleCallbackSchema`                                                                                                                                                                                                                                                                                                                   |
| `users.ts`      | `userSchema`, related types                                                                                                                                                                                                                                                                                                                             |
| `teams.ts`      | `teamMemberSchema`, `teamSchema`, `createTeamSchema`, `updateTeamSchema`, `addTeamMemberSchema`                                                                                                                                                                                                                                                         |
| `projects.ts`   | `projectMemberSchema`, `projectSchema`, `createProjectSchema`, `updateProjectSchema`, `addProjectMemberSchema`                                                                                                                                                                                                                                          |
| `interviews.ts` | `interviewStageSchema`, `interviewSchema`, `createInterviewSchema`, `updateInterviewSchema`, `moveInterviewSchema`                                                                                                                                                                                                                                      |
| `finance.ts`    | `transactionSchema`, `createTransactionSchema`, `validateTransactionSchema`, `submitPaymentSchema`, `expenseSchema`, `createExpenseSchema`, `invoiceSchema`, `createInvoiceSchema`, `signInvoiceSchema`, `payoutSchema`, `createPayoutSchema`, `submitPayoutSchema`, `juniorPaymentSchema`, `partnerBalanceSchema`, `financeSummarySchema`, `nbuRateSchema` |
| `api.ts`        | Common API types                                                                                                                                                                                                                                                                                                                                       |

Export a new schema from `packages/shared/src/schemas/index.ts`.

---

## 7. Auth

- **Google OAuth ONLY**, manual (without Passport — fewer dependencies, no conflicts with Fastify).
- JWT in an HttpOnly cookie, 7 days, signed `@nestjs/jwt`, payload = `SessionUser`.
- Endpoints:
  - `GET /api/auth/google` — a redirect to Google
  - `GET /api/auth/google/callback` — an email check in the DB → a JWT cookie → a redirect to the workspace root `/`
  - `GET /api/auth/me` — the current user
  - `GET /api/auth/logout`
- State CSRF: a random state in a signed cookie `oauth_state`, TTL 600 sec.
- Strict check: if the email is not in the `users` table → 403 → `/login?error=unauthorized`.

### 7.1. Dev Login (User Testing only)

`POST /api/auth/dev-login {email}` — for scripted login without OAuth. Enabled in the production build when `VITE_DEV_LOGIN=true` (passed by `scripts/pm/prep-user-testing.sh`). OAuth via a tunnel does NOT work — this is a compensation.

---

## 8. Design system components (`apps/web/app/components/ui/`)

`button` · `input` · `label` · `card` · `badge` (with role variants) · `separator` · `skeleton` · `avatar` · `sonner` · `scroll-area` · `tooltip` · `dropdown-menu` · `dialog` · `sheet`

Use as the base, do not replace with your own implementations.

---

## 9. Tech gotchas — known issues

- **`routeTree.gen.ts`** — generated by `@tanstack/router-plugin` (a Vite plugin) on `vite dev` / `pnpm dev`. Do not edit manually.
- **Vite SPA**: `app/client.tsx` — the entry point (`createRoot` + `RouterProvider`). `index.html` in the root of `apps/web/`. This is **NOT** TanStack Start/vinxi — SSR is not needed.
- **Fastify**: forced via `pnpm.overrides` (a conflict with `@fastify/helmet`); the version lives in `version-pins.md`.
- **`pnpm.overrides`**: do NOT add for `@tanstack/router-*` — it breaks the build.
- **TanStack Router + Plugin**: a peer-matched pair, EXACT-pinned — react-router `1.170.46` + plugin `1.168.48` (the numbers do NOT match; do not bump separately and do not switch to caret) — see `rules/common/version-pins.md`.
- **Tailwind v4 dark mode**: `@custom-variant dark (&:is(.dark *))` + `class="dark"` on `<html>`.
- **shadcn/ui tokens**: `@theme inline {}` maps CSS vars → Tailwind utilities. `:root` = light, `.dark` = dark.
- **`exactOptionalPropertyTypes`**: Radix CheckboxItem `checked` — pass via `...props`, do NOT destructure.
- **tw-animate-css**: a CSS package for Tailwind v4 animations (`@import "tw-animate-css"` in `globals.css`).
- **`@crm/shared` + the API tsconfig**: `"main"` and `"types"` in `packages/shared/package.json` for compatibility with `moduleResolution: "Node"`. The API tsconfig uses `"ignoreDeprecations": "5.0"`.
- **Interviews dnd-kit**: `closestCenter` collision detection — mandatory for a cross-column drag. Each column has `useDroppable({ id: stage })` — for a drop into an empty column.

---

## 10. Seed data (for tests)

Test users: `SEED_USERS` in `apps/api/src/database/seed/users.data.ts`, every role except `MANAGER`. Google OAuth is unavailable in CI — the tests go via Playwright fixtures (`asAdmin`, `asSenior`, `asHr`, `asJunior`, `asDrop`).

`pnpm --filter @crm/api db:seed` — to populate.

---

## 11. CI/CD pipeline (current)

**Active workflows** in `.github/workflows/`:

| Workflow                  | Trigger                              | What it does                                      |
| ------------------------- | ------------------------------------ | ------------------------------------------------- |
| `ci.yml`                  | `push` / `pull_request`              | typecheck + lint + unit tests + label `ci-failed` |
| `auto-merge-on-label.yml` | `pull_request` labeled               | Auto-squash-merge on the label `merge-approved`   |
| `labels-sync.yml`         | push to `main` that changes `.github/labels.yml`; dispatched by the merge workflows after a bot merge that changes it; by hand | Creates and updates the labels of `.github/labels.yml`; deletes undeclared ones only on a manual run with `delete-undeclared=true` |
| `flow-gate.yml`           | `pull_request_target`                | `Flow Gate`: every flow step satisfied by evidence or skipped by a `Skip-<Step>: <reason>` PR-body line; docs-only (`*.md`) exempt — `contracts.md` §4.1 |
| `architect-scripts.yml`   | `pull_request` (scripts/architect)   | node:test for `scripts/architect/*.test.mjs`, asserts a non-zero pass count |

**Flow Gate is required.** It is in `.github/required-checks.json`, so both merge workflows stop on
a red `Flow Gate`; while branch protection answers, it must list it too (command in `contracts.md`
§4.1, bound to the GitHub Actions app). Verify: `gh api repos/yaremenko-maksym/CheekyCheeseIT_CRM/branches/main/protection --jq '.required_status_checks.contexts'` lists `Flow Gate`.
The merge automation reads the required checks from `.github/required-checks.json`, which must equal branch protection as a set (a difference stops every automatic merge); change order: `contracts.md` §4.1 ("Changing the required checks").
The default is visible to every harness through `.github/pull_request_template.md` (`## Flow`) and
the committed root `AGENTS.md` (turbo appends its managed block to it; that block stays committed).

Master dispatches Coder/Reviewer/AutoTest/DevOps **locally** via `Agent(isolation="worktree")`. Any mentions of "PM runs `gh workflow run coder.yml`" in old docs — are stale.

---

## 12. Where this info used to live

This information was previously scattered across:

- `CLAUDE.md` (root) — phases, migrations, business rules, design system, RBAC sidebar
- `CLAUDE-coder.md` — the monorepo structure, status, migrations, gotchas, business logic
- `CLAUDE-pm.md` — the phase status
- `CLAUDE-reviewer.md` — version pins, DB tables, shared schemas
- `CLAUDE-ba.md` — the business model, key constraints, the phase status
- `CLAUDE-devops.md` — versions, secrets, the pipeline
- `CLAUDE-autotest.md` — seed users

All these stub files are **removed** (CLAUDE-ba — Phase 6 2026-06-03; the other 6 — wisdom-transfer
cleanup 2026-06-16). The information is now updated here and here only — the stubs are not needed.
