# MANAGER role — RBAC audit checklist (design §5)

Tracked checklist for `docs/superpowers/plans/2026-11-27-manager-role-plan.md`. Generated on 2026-11-27 from
`origin/main` at `17e233a6d` by the script in the appendix; **regenerated at the start of PR 2** on `593afb0f4`
(after the ACCOUNTANT removal, PR 1b–1d); ticks carried over by file + symbol.

## How to read a row

`- [ ] \`<symbol>\` — <kinds> — **<proposed class>**`

- **Kinds:** `admin-cmp` (`=== / !== 'ADMIN'`), `@Roles(...)` (resolved role set; `(empty)` = an override that opens
  the handler), `no-roles` (controller handler with no method- or class-level `@Roles`: `RolesGuard` is a no-op, the
  service must check), `role-branch` (any other role literal compared or listed, `.includes(role)`, `switch (role)`),
  `db-role` (Drizzle `eq/inArray(…role)` or SQL `role = '…'`).
- **Classes describe MANAGER's grant only.** Every other role keeps exactly the access it has today; a row classed
  `ADMIN only` that also serves SENIOR / DROP / HR (e.g. `submitDeposit`) means "MANAGER gets nothing here", not
  "other roles lose it".
  - `ADMIN only` — MANAGER is refused: company account, dividends, admin summary, validation / compliance /
    edit-cascade tools, row edit / soft-delete, `backfillSalaryMonth`, `BACKDATE_EXEMPT_ROLES`, `isPrivilegedViewer`,
    audit log, requisites change, impersonation, templates, admin job-sourcing settings.
  - `ADMIN only (default-deny)` — infrastructure no grant reaches (guards' internals, contact form, telemetry, test
    harness); MANAGER is refused by default.
  - `ADMIN or MANAGER-in-scope` — MANAGER gets it scoped by `getManagerScope` (his people, his projects) or by the
    row snapshot `managerId` for money. Owner answer Q-E opens every product module this way (plan PR 3b). His own
    session endpoints (`auth` `me` / logout, notifications) are in this class with scope = himself.
  - `MANAGER-specific` — a new MANAGER branch with its own semantics: HOLDING / `in hand`, partner accounts,
    `getTotalEarned`, the finance `getSummary`.
- Classes are **proposed** by path and symbol rules (appendix). PR 2 confirms each row against the §5 action table and
  Q-E, ticks it, and names the PR that grants it. A row whose grant is in neither is re-classed `ADMIN only`.

## Counts and reconciliation

- Entries (file + symbol): 638 in 230 files.
- Raw occurrences: admin-cmp 251, roles 139, no-roles 116, role-branch 404, db-role 37.
- Proposed classes: ADMIN only 131, ADMIN only (default-deny) 8, ADMIN or MANAGER-in-scope 494, MANAGER-specific 5.

Reconciled against a raw `grep` over the same roots (non-test files):

- `=== / !== 'ADMIN'`: raw grep 272 lines; the script counts 256. The 16 others are comment lines, which the script skips.
- `@Roles(`: raw grep 186 lines; the script counts 139 calls. The 47 others are mentions inside comments and JSDoc
  (e.g. "No `@Roles(...)` here") and one inside an SQL comment in `manifest.seed-sql.ts`.
- The design estimate "~79 files" was made on ADMIN comparisons only; the measured figure is 138 files for those, 233
  files for all five kinds.
- Rows named `(module scope)` are top-level constants (role arrays, enum and Zod definitions); `(class)` is a
  class-level `@Roles`.

## PR 2 progress

- A tick means the MANAGER deny (or his self grant) has test evidence. The evidence is named on the row. The class
  shown is the confirmed one; a row whose class changed in review says so.
- Every row ends in `grant: <PR>`, taken from that PR's Scope text in the plan: `none` on an ADMIN only row, `PR 2` on
  his self endpoints (granted here), `PR 3` for users / projects / teams / credentials and the web `/team`,
  `/projects`, `/routing`, `PR 3b` for the product modules of Q-E, and the finance PR (5a / 5b / 5c / 7a / 7b / 9) the
  plan names for a money row. Review round 1 re-classed 6 rows ADMIN only: no plan PR grants them to the MANAGER (the
  DROP self endpoints). The project finance settings (`get`, `upsert`) hold the senior share and junior salary
  overrides; design §5 opens those on his projects and plan PR 3 AC 4 enforces it, so both carried the PR 3 grant (the
  `upsert` later stayed ADMIN only: owner decision 2026-12-01, OQ-6). A 20-row spot-check of the grant markers
  against the plan scopes (seeded sample) found no other mismatch.
- Ticked: 638 of 638. By class: ADMIN only 137, ADMIN only (default-deny) 8, ADMIN or MANAGER-in-scope 488, MANAGER-specific 5.
- State on origin/main (issue #1615 group 7, checked at `3dd8b6a3e`; PR #1631 fix round 1 re-checked the changed
  rows on a later origin/main). The `grant` field stays the planned-grant column (`none`, `PR 2`, `PR 3`, `PR 3b`, `PR 5b`,
  `PR 5c`, `PR 7a`, `PR 7b`, `PR 9`). After it, the row's state on origin/main is the last of these markers:
  - `granted: PR #<n>`: the merged PR whose diff gives the MANAGER that access, directly or through the handler or
    service that reaches the row.
  - `not granted: owner decision <date> (<ref>): <why>`: the row is **ADMIN only** (or ADMIN / HR only) by an owner
    decision.
  - `not granted: owner question open (<ref>): <why>`: **ADMIN only** by an A1 default while the owner's answer is
    pending.
  - `(not granted as of 3dd8b6a3e)`: a planned grant that is still open (a tracked gap).
  - `n/a (target list)` after a `none` plan field: a list of target roles that decides nothing about the caller; not a gap.
  - a `none` plan field with no later marker: an ADMIN only row that no plan PR grants.
- Totals after PR #1631 fix round 1 (640 rows: the 638 generated plus `confirmHandover` and `createManagerPayout`,
  added by hand): granted 401, not granted by owner decision 34, owner question open 4, open 50, n/a (target list) 2, plan field `none` with no later marker 149. By
  class: ADMIN only 178, ADMIN only (default-deny) 10, ADMIN or MANAGER-in-scope 448, MANAGER-specific 3, ADMIN / HR
  only 1. The `Ticked:` line above is the PR 2 snapshot.
- HTTP evidence (PR 2 continuation): `<module>.manager-deny.rbac.integration.spec.ts` boots the compiled `AppModule`
  against a scratch database with an ONBOARDED MANAGER and calls every handler of the module's controllers over
  HTTP. A 403 counts only when it is the handler's own (an `ONBOARDING_REQUIRED` body fails the sweep). A row read
  "reached only by handlers the sweep shows refusing MANAGER" was checked against the importers of its file.
- Web evidence (PR 2 continuation): the layout's role redirect runs in an effect, so a page outside his route map
  can mount for one frame. A web row is therefore ticked only with three facts named: the route map
  (`route-access.spec.ts`), the redirect (`apps/e2e/tests/manager-role.spec.ts`) and the backend deny of the page's
  data. A component row additionally needs the import graph: its file is not imported, directly or transitively, by
  `/profile`, `/onboarding`, `/pending`, the layout or the root. Files that are (the profile shell and tabs, the
  user dialog, the sidebar, onboarding context) are ticked only on a test that renders them with role MANAGER, named
  on the row.
- History (PR 2 continuation): an earlier revision of this note counted 178 ticks. 17 of them rested on
  classification only, with no test named (auth `me`, the six notifications handlers, onboarding `status`,
  `getPending`, `getMe`, the five recording-media handlers, the two telemetry handlers). Each now names its test.
- Unticked: 0. No row rests on reading alone: every tick names its test.
- Deny tails (review round 1, SPEC-H-2): each of the 255 `role-branch` / `db-role` rows carries a `tail:` clause
  that answers "what does a role no branch names receive?" with `file:symbol`. Buckets: deny tail 65 (the chain ends in
  a throw, an empty result or a pre-gate), data role 103 (the literal tests a target or row role, not the caller's),
  definition 37 (a role set, enum or type), web 41 (the row's route deny or MANAGER render test is the deny), fixed in
  review round 1: 9 rows, 5 fixes (the teams `findAll` / `assertAccess` tails added earlier in this round count as deny tail). The fixes turn a fall-through into an allow-list: `findBySenior` (403),
  the job-sourcing first gate (ADMIN / HR), `addTeamMember` target roles (`TEAM_ROLE_CANNOT_BE_MEMBER`; review round 2, owner decision 2026-11-29: MANAGER is a
  valid target, ADMIN-only, `TEAM_ADD_MANAGER_ADMIN_ONLY`), the team
  roster mapper (SENIOR / HR / DROP; round 2 adds MANAGER, contacts masked for a JUNIOR viewer), the `createUser` actor (ADMIN / HR). Each has an exhaustive `Record<Role, …>`
  test plus a case for a role the code does not name.
- Review round 2 (owner decision 2026-11-29, SPEC-H-5): ADMIN may add a MANAGER as a team member and the roster shows
  him; only ADMIN may (`teams/team-membership.util.ts:addTeamMember`, `TEAM_ADD_MANAGER_ADMIN_ONLY` 403). His row grants
  nothing: `common/hr-access.service.ts:TEAMMATE_ROLES` (every role but MANAGER) filters `getActiveTeamPeers`,
  `hrSharesActiveTeamWith`, the team-members preview and the team-join notifications. Every other `team_members`
  consumer was read and is allow-listed by role already: `getHrScope` (SENIOR / DROP), `isHrInTargetTeam`
  (SENIOR / DROP / HR), interview `getAccessibleSeniorIds` (SENIOR), project-scoped read and `buildEffectiveTeam` (HR),
  the projects drop team (SENIOR actor), `finance/active-teams.util` (own teams in SENIOR flows), resume
  `templateForNewResume` (a template name from `senior_resumes`, which a MANAGER has none of), the pending queue
  (senior ids). Deny spec: `teams/team-manager-member.rbac.integration.spec.ts` (red before the filter: HR and SENIOR
  teammates listed and downloaded the MANAGER's SCAN / RESUME).
- Review round 3 (owner decision 2026-11-29, SR-M-1 / CR3-M-2): removing a MANAGER member is ADMIN-only too
  (`teams/team-membership.util.ts:removeTeamMember`, `TEAM_REMOVE_MANAGER_ADMIN_ONLY` 403 before any write; unit test
  in `team-membership.util.spec.ts`, HTTP test in `team-manager-member.rbac.integration.spec.ts`: the team HR is
  refused and the row stays active, ADMIN removes him). CR3-M-1: an added MANAGER gets no `TEAM_MEMBER_ADDED`
  notification (he is refused that team); his teammates are still told he joined.
- The six `meeting-recorder.controller.ts` rows read `no-roles`, but `MeetingRecorderAdminController` carries a
  class-level `@Roles('ADMIN')`. The generator attributed both classes in the file to one.

## Inventory

#### `apps/api/src/admin/admin-summary.service.ts`

- [x] `getSummary` — admin-cmp — **ADMIN only** — PR 2: reached only through handlers refusing the MANAGER with RolesGuard 403 before the body (`interviews.manager-deny.rbac.integration.spec.ts` sweep); grant: none

#### `apps/api/src/admin/admin.controller.ts`

- [x] `getSummary` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none

#### `apps/api/src/auth/auth.controller.ts`

- [x] `impersonate` — @Roles('ADMIN'); admin-cmp — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `me` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: self endpoint: `GET /api/auth/me` answers about himself only (`notifications.manager-deny.rbac.integration.spec.ts`); grant: PR 2; granted: PR #1530 (self endpoint)
- [x] `stopImpersonating` — admin-cmp; no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: MANAGER session with no impersonation: 400 `IMPERSONATION_NOT_ACTIVE`, no ADMIN session issued (`notifications.manager-deny.rbac.integration.spec.ts`); grant: none

#### `apps/api/src/auth/onboarding.guard.ts`

- [x] `rawUrl` — admin-cmp — **ADMIN only** — PR 2: MANAGER owing a contract is held at the guard with `ONBOARDING_REQUIRED` (owner 2026-11-29: stays blocked), owing nothing passes (`apps/api/src/auth/onboarding.guard.spec.ts` "MANAGER owing a contract" / "MANAGER owing nothing passes"); grant: none

#### `apps/api/src/common/guards/roles.guard.ts`

- [x] `canActivate` — role-branch — **ADMIN only (default-deny)** — PR 2: every `@Roles` route without MANAGER answers the onboarded MANAGER 403 over HTTP (all `*.manager-deny.rbac.integration.spec.ts` sweeps); tail: deny tail: `common/guards/roles.guard.ts:canActivate`, `RolesGuard.canActivate`: a role outside the handler's `@Roles` list is refused (`FORBIDDEN_INSUFFICIENT_ROLE`); grant: none

#### `apps/api/src/common/hr-access.service.ts`

- [x] `inArray` — db-role; role-branch — **ADMIN only (default-deny)** — PR 2: an active MANAGER in an HR's team adds no senior and no drop id to the HR scope; the SENIOR beside him does (`apps/api/src/common/hr-scope.rbac.integration.spec.ts` "a MANAGER in the HR team gives no scope"); tail: data role: `common/hr-access.service.ts:inArray` tests a target or row role, not the caller's; grant: none
- [x] `isNull` — role-branch — **ADMIN only (default-deny)** — PR 2: same test: the `isNull(left_at)` active-member read keeps the SENIOR, never the MANAGER (`hr-scope.rbac.integration.spec.ts`); tail: data role: `common/hr-access.service.ts:isNull` tests a target or row role, not the caller's; grant: none

#### `apps/api/src/contact/contact.service.ts`

- [x] `submit` — db-role — **ADMIN only (default-deny)** — PR 2: the contact form mails ADMIN only: a seeded MANAGER is not a recipient (`apps/api/src/contact/contact.integration.spec.ts` happy path, `lastInput.to` not containing the MANAGER email); tail: data role: `contact/contact.service.ts:submit` tests a target or row role, not the caller's; grant: none

#### `apps/api/src/contracts/contract-rendering.ts`

- [x] `fopParts` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing MANAGER (`documents.manager-deny.rbac.integration.spec.ts`; finance sweep for the transactions importer): he sees his own rows only, another user's row refused; tail: data role: `contracts/contract-rendering.ts:fopParts`, tests the contract subject's role, not the caller's; a role no branch names renders no share percent; grant: PR 3b; PR #1581 (manager-scope docs-contracts): unchanged code: renders the contract subject's role; reached through the employee-contracts reads above, requisites withheld for him (`contracts.manager-scope.rbac.integration.spec.ts`); granted: PR #1581

#### `apps/api/src/contracts/contract-templates.controller.ts`

- [x] `current` — admin-cmp; no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: MANAGER refused (403/404, never the onboarding block, never the other user's row) on real SENIOR rows the ADMIN control reaches; self endpoints answer his own rows only (`documents.manager-deny.rbac.integration.spec.ts`); grant: none
- [x] `getById` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `list` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `previewPdf` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `previewRendered` — @Roles('ADMIN', 'HR') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `publish` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none

#### `apps/api/src/contracts/contract-templates.service.ts`

- [x] `getCurrentForRole` — admin-cmp — **ADMIN only** — PR 2: reached only through handlers refusing MANAGER (`documents.manager-deny.rbac.integration.spec.ts`; finance sweep for the transactions importer): he sees his own rows only, another user's row refused; grant: none
- [x] `targetRole` — admin-cmp — **ADMIN only** — PR 2: reached only through handlers refusing MANAGER (`documents.manager-deny.rbac.integration.spec.ts`; finance sweep for the transactions importer): he sees his own rows only, another user's row refused; grant: none

#### `apps/api/src/contracts/employee-contracts.controller.ts`

- [x] `(class)` — @Roles('ADMIN') on class — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b; granted: PR #1581 (manager-scope docs-contracts): `@Roles('ADMIN', 'MANAGER')` on the class; the service body checks scope (`manager-contract-access.ts`) (`contracts.manager-scope.rbac.integration.spec.ts`)
- [x] `get` — @Roles((empty)); admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused (403/404, never the onboarding block, never the other user's row) on real SENIOR rows the ADMIN control reaches; self endpoints answer his own rows only (`documents.manager-deny.rbac.integration.spec.ts`); grant: PR 3b; granted: PR #1581 (manager-scope docs-contracts): reads the contract of a user in his read scope with a role he may read (SENIOR / JUNIOR / HR / DROP), payout requisites and salary withheld; another manager's or an ADMIN user is 403 `CONTRACT_VIEW_SELF_ONLY` (`contracts.manager-scope.rbac.integration.spec.ts`, `manager-contract-access.spec.ts`)
- [x] `getPdf` — @Roles((empty)); admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused (403/404, never the onboarding block, never the other user's row) on real SENIOR rows the ADMIN control reaches; self endpoints answer his own rows only (`documents.manager-deny.rbac.integration.spec.ts`); grant: PR 3b; granted: PR #1581 (manager-scope docs-contracts): reads the contract of a user in his read scope with a role he may read (SENIOR / JUNIOR / HR / DROP), payout requisites and salary withheld; another manager's or an ADMIN user is 403 `CONTRACT_VIEW_SELF_ONLY` (`contracts.manager-scope.rbac.integration.spec.ts`, `manager-contract-access.spec.ts`); not widened: signed snapshots carry requisites, so another user's SIGNED contract stays refused to him; his own stay self-only (owner question, PR body decision brief) (`contracts.manager-scope.rbac.integration.spec.ts`)

#### `apps/api/src/contracts/employee-contracts.service.ts`

- [x] `resolveUserFieldEmpty` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing MANAGER (`documents.manager-deny.rbac.integration.spec.ts`; finance sweep for the transactions importer): he sees his own rows only, another user's row refused; tail: data role: `contracts/employee-contracts.service.ts:resolveUserFieldEmpty`, tests the contract subject's role; a role no branch names has no share field to fill (`return false`); grant: PR 3b; PR #1581 (manager-scope docs-contracts): unchanged code: tests the contract subject's role (`contracts.manager-scope.rbac.integration.spec.ts`); granted: PR #1581
- [x] `where` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing MANAGER (`documents.manager-deny.rbac.integration.spec.ts`; finance sweep for the transactions importer): he sees his own rows only, another user's row refused; grant: PR 3b; granted: PR #1581 (manager-scope docs-contracts): writes (draft create, edit, custom values, ready, revert, reset) only for a user exclusively his, so only roles he may create (AC 4); else 403 `MANAGER_USER_NOT_EXCLUSIVE` and the row unchanged (`contracts.manager-scope.rbac.integration.spec.ts`, `employee-contracts.manager-gates.spec.ts`)

#### `apps/api/src/contracts/onboarding-contract.controller.ts`

- [x] `getForSigning` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: MANAGER refused (403/404, never the onboarding block, never the other user's row) on real SENIOR rows the ADMIN control reaches; self endpoints answer his own rows only (`documents.manager-deny.rbac.integration.spec.ts`); grant: PR 3b; PR #1581 (manager-scope docs-contracts): nothing to widen: self endpoint (his own onboarding status); AC 4 contract writes are the employee-contracts rows above; not granted: owner decision 2026-12-09 (PR #1610): a MANAGER needs no employee contract, so nothing is granted here; since then no contract is created or prepared for a MANAGER (existing rows stay readable) and the handler stays self-only
- [x] `getOwnPdf` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: MANAGER refused (403/404, never the onboarding block, never the other user's row) on real SENIOR rows the ADMIN control reaches; self endpoints answer his own rows only (`documents.manager-deny.rbac.integration.spec.ts`); grant: PR 3b; PR #1581 (manager-scope docs-contracts): nothing to widen: self endpoint (his own onboarding status); AC 4 contract writes are the employee-contracts rows above; not granted: owner decision 2026-12-09 (PR #1610): a MANAGER needs no employee contract, so nothing is granted here; since then no contract is created or prepared for a MANAGER (existing rows stay readable) and the handler stays self-only

#### `apps/api/src/contracts/signed-contracts.controller.ts`

- [x] `downloadPdf` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: MANAGER refused (403/404, never the onboarding block, never the other user's row) on real SENIOR rows the ADMIN control reaches; self endpoints answer his own rows only (`documents.manager-deny.rbac.integration.spec.ts`); grant: PR 3b; PR #1581 (manager-scope docs-contracts): not widened: signed snapshots carry requisites, so another user's SIGNED contract stays refused to him; his own stay self-only (owner question, PR body decision brief) (`contracts.manager-scope.rbac.integration.spec.ts`); not granted: owner question open (PR #1581 decision brief, item 1; `assertNotManagerOnSignedSnapshot` refuses "until the owner decides otherwise"): a SIGNED snapshot freezes payout requisites, so another user's signed contract stays refused to a MANAGER
- [x] `findMine` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: MANAGER refused (403/404, never the onboarding block, never the other user's row) on real SENIOR rows the ADMIN control reaches; self endpoints answer his own rows only (`documents.manager-deny.rbac.integration.spec.ts`); grant: PR 3b; PR #1581 (manager-scope docs-contracts): nothing to widen: self endpoint (his own onboarding status); AC 4 contract writes are the employee-contracts rows above; not granted: owner decision 2026-12-09 (PR #1610): a MANAGER needs no employee contract, so nothing is granted here; since then no contract is created or prepared for a MANAGER (existing rows stay readable) and the handler stays self-only
- [x] `findOne` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: MANAGER refused (403/404, never the onboarding block, never the other user's row) on real SENIOR rows the ADMIN control reaches; self endpoints answer his own rows only (`documents.manager-deny.rbac.integration.spec.ts`); grant: PR 3b; PR #1581 (manager-scope docs-contracts): not widened: signed snapshots carry requisites, so another user's SIGNED contract stays refused to him; his own stay self-only (owner question, PR body decision brief) (`contracts.manager-scope.rbac.integration.spec.ts`); not granted: owner question open (PR #1581 decision brief, item 1; `assertNotManagerOnSignedSnapshot` refuses "until the owner decides otherwise"): a SIGNED snapshot freezes payout requisites, so another user's signed contract stays refused to a MANAGER
- [x] `getMyContractStatus` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: MANAGER refused (403/404, never the onboarding block, never the other user's row) on real SENIOR rows the ADMIN control reaches; self endpoints answer his own rows only (`documents.manager-deny.rbac.integration.spec.ts`); grant: PR 3b; PR #1581 (manager-scope docs-contracts): nothing to widen: self endpoint (his own onboarding status); AC 4 contract writes are the employee-contracts rows above; not granted: owner decision 2026-12-09 (PR #1610): a MANAGER needs no employee contract, so nothing is granted here; since then no contract is created or prepared for a MANAGER (existing rows stay readable) and the handler stays self-only
- [x] `sign` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: MANAGER refused (403/404, never the onboarding block, never the other user's row) on real SENIOR rows the ADMIN control reaches; self endpoints answer his own rows only (`documents.manager-deny.rbac.integration.spec.ts`); grant: PR 3b; PR #1581 (manager-scope docs-contracts): nothing to widen: self endpoint (his own onboarding status); AC 4 contract writes are the employee-contracts rows above; not granted: owner decision 2026-12-09 (PR #1610): a MANAGER needs no employee contract, so nothing is granted here; since then no contract is created or prepared for a MANAGER (existing rows stay readable) and the handler stays self-only

#### `apps/api/src/contracts/signed-contracts.service.ts`

- [x] `userRole` — admin-cmp — **ADMIN only** — PR 2: reached only through handlers refusing MANAGER (`documents.manager-deny.rbac.integration.spec.ts`; finance sweep for the transactions importer): he sees his own rows only, another user's row refused; grant: PR 3b; PR #1581 (manager-scope docs-contracts): not widened: signed snapshots carry requisites, so another user's SIGNED contract stays refused to him; his own stay self-only (owner question, PR body decision brief) (`contracts.manager-scope.rbac.integration.spec.ts`); not granted: owner question open (PR #1581 decision brief, item 1; `assertNotManagerOnSignedSnapshot` refuses "until the owner decides otherwise"): a SIGNED snapshot freezes payout requisites, so another user's signed contract stays refused to a MANAGER
- [x] `where` — admin-cmp — **ADMIN only** — PR 2: reached only through handlers refusing MANAGER (`documents.manager-deny.rbac.integration.spec.ts`; finance sweep for the transactions importer): he sees his own rows only, another user's row refused; grant: PR 3b; PR #1581 (manager-scope docs-contracts): not widened: signed snapshots carry requisites, so another user's SIGNED contract stays refused to him; his own stay self-only (owner question, PR body decision brief) (`contracts.manager-scope.rbac.integration.spec.ts`); not granted: owner question open (PR #1581 decision brief, item 1; `assertNotManagerOnSignedSnapshot` refuses "until the owner decides otherwise"): a SIGNED snapshot freezes payout requisites, so another user's signed contract stays refused to a MANAGER

#### `apps/api/src/credentials/credentials.controller.ts`

- [x] `create` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3; granted: PR #1559
- [x] `list` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3; granted: PR #1559
- [x] `remove` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3; granted: PR #1559
- [x] `reveal` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3; granted: PR #1559
- [x] `update` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3; granted: PR #1559

#### `apps/api/src/credentials/credentials.service.ts`

- [x] `assertAccess` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: project and user credentials: every handler refuses MANAGER on a real row, the row unchanged (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3; granted: PR #1559
- [x] `canAccess` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: project and user credentials: every handler refuses MANAGER on a real row, the row unchanged (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); tail: deny tail: `credentials/credentials.service.ts:canAccess`, `CredentialsService.canAccess`: ends in `return false` for any role not named; grant: PR 3; granted: PR #1559
- [x] `viewer` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: project and user credentials: every handler refuses MANAGER on a real row, the row unchanged (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3; granted: PR #1559

#### `apps/api/src/credentials/user-credentials.controller.ts`

- [x] `list` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused with the handler's 403 over HTTP on a real senior's id, bodies that pass Zod (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3; granted: PR #1559
- [x] `reveal` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused with the handler's 403 over HTTP on a real senior's id, bodies that pass Zod (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3; granted: PR #1559
- [x] `update` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused with the handler's 403 over HTTP on a real senior's id, bodies that pass Zod (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3; granted: PR #1559

#### `apps/api/src/database/schema/enums.ts`

- [x] `(module scope)` — role-branch — **ADMIN only** — PR 2: enum value added; parity with `roleSchema` (`role-enum-parity.spec.ts`); tail: data role: `database/schema/enums.ts:(module scope)`, the team-type enum, not a role chain; grant: none

#### `apps/api/src/documents/document-scope.util.ts`

- [x] `eq` — db-role — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing MANAGER (`documents.manager-deny.rbac.integration.spec.ts`; finance sweep for the transactions importer): he sees his own rows only, another user's row refused; tail: data role: `documents/document-scope.util.ts:eq` tests a target or row role, not the caller's; grant: PR 3b; PR #1581 (manager-scope docs-contracts): unchanged: teammate / HR scope stays SENIOR / HR only; the MANAGER scope is `document-manager-access.util.ts` (`documents.manager-scope.rbac.integration.spec.ts`); granted: PR #1581
- [x] `hrAccess` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing MANAGER (`documents.manager-deny.rbac.integration.spec.ts`; finance sweep for the transactions importer): he sees his own rows only, another user's row refused; tail: deny tail: `documents/document-scope.util.ts:hrAccess`, `getTeammateIds` takes `actorRole: 'SENIOR' | 'HR'`: the compiler refuses any other caller role; grant: PR 3b; PR #1581 (manager-scope docs-contracts): unchanged: teammate / HR scope stays SENIOR / HR only; the MANAGER scope is `document-manager-access.util.ts` (`documents.manager-scope.rbac.integration.spec.ts`); granted: PR #1581

#### `apps/api/src/documents/document-upload-rbac.util.ts`

- [x] `category` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER is outside every upload allowlist except his own avatar (RESUME/SCAN/RECEIPT/LOGO `CATEGORY_FORBIDDEN`, CONTRACT `CONTRACT_RESTRICTED`, INVOICE `INVOICE_FORBIDDEN`); the in-scope grant is a later PR (`apps/api/src/documents/document-upload-rbac.util.spec.ts` MATRIX); tail: deny tail: `documents/document-upload-rbac.util.ts:category`, `assertCanUploadCategory`: a role outside ADMIN / HR / SENIOR / JUNIOR / DROP throws `DOCUMENT_UPLOAD_CATEGORY_FORBIDDEN`; each category case ends in a throw; grant: PR 3b; granted: PR #1581 (manager-scope docs-contracts): RESUME / SCAN upload only for a user exclusively his (403 `MANAGER_USER_NOT_EXCLUSIVE` otherwise); CONTRACT / INVOICE upload stays refused; RECEIPT follows owner D-RECEIPT (PR 7b); LOGO (owner 2026-12-27): an own file of the MANAGER, for a live project they manage or with no project named, otherwise 403 `MANAGER_PROJECT_OUT_OF_SCOPE` (`documents.manager-scope.rbac.integration.spec.ts`, `document-manager-access.util.spec.ts`)

#### `apps/api/src/documents/document-visibility.util.ts`

- [x] `and` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing MANAGER (`documents.manager-deny.rbac.integration.spec.ts`; finance sweep for the transactions importer): he sees his own rows only, another user's row refused; tail: deny tail: `documents/document-visibility.util.ts:and`, `visibleClauses` is built by allow-list pushes per named role; an unnamed role gets only the clause every role has (his own AVATAR row); grant: PR 3b; granted: PR #1581 (manager-scope docs-contracts): list and by-id (download / preview / thumbnail) show his people's RESUME / SCAN, his live projects' uploaded CONTRACT and every LOGO; RECEIPT / AVATAR / INVOICE stay his own; anything else is hidden, by id a 404 `DOCUMENT_NOT_FOUND`; filters never widen it (AC 3) (`documents.manager-scope.rbac.integration.spec.ts`, `document-manager-access.util.spec.ts`, `documents.manager.service.spec.ts`)
- [x] `conditions` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing MANAGER (`documents.manager-deny.rbac.integration.spec.ts`; finance sweep for the transactions importer): he sees his own rows only, another user's row refused; grant: PR 3b; granted: PR #1581 (manager-scope docs-contracts): list and by-id (download / preview / thumbnail) show his people's RESUME / SCAN, his live projects' uploaded CONTRACT and every LOGO; RECEIPT / AVATAR / INVOICE stay his own; anything else is hidden, by id a 404 `DOCUMENT_NOT_FOUND`; filters never widen it (AC 3) (`documents.manager-scope.rbac.integration.spec.ts`, `document-manager-access.util.spec.ts`, `documents.manager.service.spec.ts`)
- [x] `filters` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing MANAGER (`documents.manager-deny.rbac.integration.spec.ts`; finance sweep for the transactions importer): he sees his own rows only, another user's row refused; grant: PR 3b; granted: PR #1581 (manager-scope docs-contracts): list and by-id (download / preview / thumbnail) show his people's RESUME / SCAN, his live projects' uploaded CONTRACT and every LOGO; RECEIPT / AVATAR / INVOICE stay his own; anything else is hidden, by id a 404 `DOCUMENT_NOT_FOUND`; filters never widen it (AC 3) (`documents.manager-scope.rbac.integration.spec.ts`, `document-manager-access.util.spec.ts`, `documents.manager.service.spec.ts`)
- [x] `visibleClauses` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing MANAGER (`documents.manager-deny.rbac.integration.spec.ts`; finance sweep for the transactions importer): he sees his own rows only, another user's row refused; tail: deny tail: `documents/document-visibility.util.ts:visibleClauses`, `buildVisibilityClause`: clauses are added per named role only; a role no branch names gets no clause, so `'NONE'` (empty list); grant: PR 3b; granted: PR #1581 (manager-scope docs-contracts): list and by-id (download / preview / thumbnail) show his people's RESUME / SCAN, his live projects' uploaded CONTRACT and every LOGO; RECEIPT / AVATAR / INVOICE stay his own; anything else is hidden, by id a 404 `DOCUMENT_NOT_FOUND`; filters never widen it (AC 3) (`documents.manager-scope.rbac.integration.spec.ts`, `document-manager-access.util.spec.ts`, `documents.manager.service.spec.ts`)

#### `apps/api/src/documents/documents.controller.ts`

- [x] `download` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused (403/404, never the onboarding block, never the other user's row) on real SENIOR rows the ADMIN control reaches; self endpoints answer his own rows only (`documents.manager-deny.rbac.integration.spec.ts`); grant: PR 3b; granted: PR #1581 (manager-scope docs-contracts): list and by-id (download / preview / thumbnail) show his people's RESUME / SCAN, his live projects' uploaded CONTRACT and every LOGO; RECEIPT / AVATAR / INVOICE stay his own; anything else is hidden, by id a 404 `DOCUMENT_NOT_FOUND`; filters never widen it (AC 3) (`documents.manager-scope.rbac.integration.spec.ts`, `document-manager-access.util.spec.ts`, `documents.manager.service.spec.ts`)
- [x] `hardDelete` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none; PR #1581 (manager-scope docs-contracts): still refused: 403, no row changed (`documents.manager-scope.rbac.integration.spec.ts`)
- [x] `list` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused (403/404, never the onboarding block, never the other user's row) on real SENIOR rows the ADMIN control reaches; self endpoints answer his own rows only (`documents.manager-deny.rbac.integration.spec.ts`); grant: PR 3b; granted: PR #1581 (manager-scope docs-contracts): list and by-id (download / preview / thumbnail) show his people's RESUME / SCAN, his live projects' uploaded CONTRACT and every LOGO; RECEIPT / AVATAR / INVOICE stay his own; anything else is hidden, by id a 404 `DOCUMENT_NOT_FOUND`; filters never widen it (AC 3) (`documents.manager-scope.rbac.integration.spec.ts`, `document-manager-access.util.spec.ts`, `documents.manager.service.spec.ts`)
- [x] `preview` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused (403/404, never the onboarding block, never the other user's row) on real SENIOR rows the ADMIN control reaches; self endpoints answer his own rows only (`documents.manager-deny.rbac.integration.spec.ts`); grant: PR 3b; granted: PR #1581 (manager-scope docs-contracts): list and by-id (download / preview / thumbnail) show his people's RESUME / SCAN, his live projects' uploaded CONTRACT and every LOGO; RECEIPT / AVATAR / INVOICE stay his own; anything else is hidden, by id a 404 `DOCUMENT_NOT_FOUND`; filters never widen it (AC 3) (`documents.manager-scope.rbac.integration.spec.ts`, `document-manager-access.util.spec.ts`, `documents.manager.service.spec.ts`)
- [x] `reconcileOrphans` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none; PR #1581 (manager-scope docs-contracts): still refused: 403, no row changed (`documents.manager-scope.rbac.integration.spec.ts`)
- [x] `restore` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none; PR #1581 (manager-scope docs-contracts): still refused: 403, no row changed (`documents.manager-scope.rbac.integration.spec.ts`)
- [x] `softDelete` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: MANAGER refused (403/404, never the onboarding block, never the other user's row) on real SENIOR rows the ADMIN control reaches; self endpoints answer his own rows only (`documents.manager-deny.rbac.integration.spec.ts`); grant: PR 3b; PR #1581 (manager-scope docs-contracts): not widened (restrictive reading): soft delete stays owner-or-ADMIN, 403 `DOCUMENT_DELETE_OWNER_OR_ADMIN_ONLY` for a document in his scope too, no row changed (owner question, PR body decision brief) (`documents.manager-scope.rbac.integration.spec.ts`); not granted: owner decision 2026-12-05 (PR #1595): the MANAGER documents tab is read only; delete stays owner-or-ADMIN
- [x] `thumbnail` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused (403/404, never the onboarding block, never the other user's row) on real SENIOR rows the ADMIN control reaches; self endpoints answer his own rows only (`documents.manager-deny.rbac.integration.spec.ts`); grant: PR 3b; granted: PR #1581 (manager-scope docs-contracts): list and by-id (download / preview / thumbnail) show his people's RESUME / SCAN, his live projects' uploaded CONTRACT and every LOGO; RECEIPT / AVATAR / INVOICE stay his own; anything else is hidden, by id a 404 `DOCUMENT_NOT_FOUND`; filters never widen it (AC 3) (`documents.manager-scope.rbac.integration.spec.ts`, `document-manager-access.util.spec.ts`, `documents.manager.service.spec.ts`)
- [x] `upload` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused (403/404, never the onboarding block, never the other user's row) on real SENIOR rows the ADMIN control reaches; self endpoints answer his own rows only (`documents.manager-deny.rbac.integration.spec.ts`); grant: PR 3b; granted: PR #1581 (manager-scope docs-contracts): RESUME / SCAN upload only for a user exclusively his (403 `MANAGER_USER_NOT_EXCLUSIVE` otherwise); CONTRACT / INVOICE upload stays refused; RECEIPT follows owner D-RECEIPT (PR 7b); LOGO (owner 2026-12-27): an own file of the MANAGER, for a live project they manage or with no project named, otherwise 403 `MANAGER_PROJECT_OUT_OF_SCOPE` (`documents.manager-scope.rbac.integration.spec.ts`, `document-manager-access.util.spec.ts`)

#### `apps/api/src/documents/documents.service.ts`

- [x] `effectiveFilters` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing MANAGER (`documents.manager-deny.rbac.integration.spec.ts`; finance sweep for the transactions importer): he sees his own rows only, another user's row refused; tail: deny tail: `documents/documents.service.ts:effectiveFilters`, `DocumentsService.list`: the DROP pin narrows; visibility itself comes from `buildVisibilityClause`, where a role no branch names gets `'NONE'` and the list returns `[]`; grant: PR 3b; granted: PR #1581 (manager-scope docs-contracts): list and by-id (download / preview / thumbnail) show his people's RESUME / SCAN, his live projects' uploaded CONTRACT and every LOGO; RECEIPT / AVATAR / INVOICE stay his own; anything else is hidden, by id a 404 `DOCUMENT_NOT_FOUND`; filters never widen it (AC 3) (`documents.manager-scope.rbac.integration.spec.ts`, `document-manager-access.util.spec.ts`, `documents.manager.service.spec.ts`)
- [x] `filters` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing MANAGER (`documents.manager-deny.rbac.integration.spec.ts`; finance sweep for the transactions importer): he sees his own rows only, another user's row refused; grant: PR 3b; granted: PR #1581 (manager-scope docs-contracts): list and by-id (download / preview / thumbnail) show his people's RESUME / SCAN, his live projects' uploaded CONTRACT and every LOGO; RECEIPT / AVATAR / INVOICE stay his own; anything else is hidden, by id a 404 `DOCUMENT_NOT_FOUND`; filters never widen it (AC 3) (`documents.manager-scope.rbac.integration.spec.ts`, `document-manager-access.util.spec.ts`, `documents.manager.service.spec.ts`)
- [x] `findActiveOrThrow` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing MANAGER (`documents.manager-deny.rbac.integration.spec.ts`; finance sweep for the transactions importer): he sees his own rows only, another user's row refused; tail: deny tail: `documents/documents.service.ts:findActiveOrThrow`, chain ends in `throw apiError('DOCUMENT_NOT_FOUND', 404)`; grant: PR 3b; granted: PR #1581 (manager-scope docs-contracts): list and by-id (download / preview / thumbnail) show his people's RESUME / SCAN, his live projects' uploaded CONTRACT and every LOGO; RECEIPT / AVATAR / INVOICE stay his own; anything else is hidden, by id a 404 `DOCUMENT_NOT_FOUND`; filters never widen it (AC 3) (`documents.manager-scope.rbac.integration.spec.ts`, `document-manager-access.util.spec.ts`, `documents.manager.service.spec.ts`)
- [x] `hardDelete` — admin-cmp — **ADMIN only** — PR 2: reached only through handlers refusing MANAGER (`documents.manager-deny.rbac.integration.spec.ts`; finance sweep for the transactions importer): he sees his own rows only, another user's row refused; grant: none; PR #1581 (manager-scope docs-contracts): still refused: 403, no row changed (`documents.manager-scope.rbac.integration.spec.ts`)
- [x] `restore` — admin-cmp — **ADMIN only** — PR 2: reached only through handlers refusing MANAGER (`documents.manager-deny.rbac.integration.spec.ts`; finance sweep for the transactions importer): he sees his own rows only, another user's row refused; grant: none; PR #1581 (manager-scope docs-contracts): still refused: 403, no row changed (`documents.manager-scope.rbac.integration.spec.ts`)
- [x] `softDelete` — admin-cmp — **ADMIN only** — PR 2: reached only through handlers refusing MANAGER (`documents.manager-deny.rbac.integration.spec.ts`; finance sweep for the transactions importer): he sees his own rows only, another user's row refused; grant: PR 3b; PR #1581 (manager-scope docs-contracts): not widened (restrictive reading): soft delete stays owner-or-ADMIN, 403 `DOCUMENT_DELETE_OWNER_OR_ADMIN_ONLY` for a document in his scope too, no row changed (owner question, PR body decision brief) (`documents.manager-scope.rbac.integration.spec.ts`); not granted: owner decision 2026-12-05 (PR #1595): the MANAGER documents tab is read only; delete stays owner-or-ADMIN

#### `apps/api/src/finance/admin-edit.service.ts`

- [x] `currentUser` — admin-cmp — **ADMIN only** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: none

#### `apps/api/src/finance/admin-income.service.ts`

- [x] `currentUser` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7b; #1622 (`AdminIncomeService.resolveNamedIncomeReceiver`): an ADMIN caller may name the project's active manager as the income receiver; MANAGER-caller rules unchanged; granted: PR #1603
- [x] `eq` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7b; granted: PR #1603

#### `apps/api/src/finance/balance.controller.ts`

- [x] `getAdmin` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: MANAGER refused with the handler's 403 over HTTP, ADMIN control 2xx (`balance.manager-deny.rbac.integration.spec.ts`); grant: none
- [x] `getSenior` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: MANAGER refused with the handler's 403 over HTTP, ADMIN control 2xx (`balance.manager-deny.rbac.integration.spec.ts`); grant: none
- [x] `getTotalEarned` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: MANAGER refused with the handler's 403 over HTTP, ADMIN control 2xx (`balance.manager-deny.rbac.integration.spec.ts`); grant: PR 9 (`getTotalEarned` MANAGER branch); not granted: owner decision 2026-12-07 (PR #1602): the total-earned figure is finance oversight, not self-reporting, so the card stays ADMIN only
- [x] `list` — no-roles (guard no-op: service must check); role-branch — **ADMIN only** — PR 2: MANAGER refused with the handler's 403 over HTTP, ADMIN control 2xx (`balance.manager-deny.rbac.integration.spec.ts`); tail: deny tail: `finance/balance.controller.ts:list`, assertCanListPendingObligations throws for a role other than ADMIN/SENIOR; grant: none

#### `apps/api/src/finance/balance.service.ts`

- [x] `add` — admin-cmp; role-branch — **ADMIN only** — PR 2: reached only by the balance handlers, which refuse MANAGER over HTTP (`balance.manager-deny.rbac.integration.spec.ts`); tail: data role: `finance/balance.service.ts:add`, target role: TOTAL_EARNED_ROLES throw (FORBIDDEN_INSUFFICIENT_ROLE); grant: none
- [x] `assertCanListPendingObligations` — admin-cmp — **ADMIN only** — PR 2: reached only by the balance handlers, which refuse MANAGER over HTTP (`balance.manager-deny.rbac.integration.spec.ts`); grant: none
- [x] `assertCanReadAdminBalance` — admin-cmp — **ADMIN only** — PR 2: reached only by the balance handlers, which refuse MANAGER over HTTP (`balance.manager-deny.rbac.integration.spec.ts`); grant: none
- [x] `assertCanReadSeniorBalance` — admin-cmp; role-branch — **ADMIN only** — PR 2: reached only by the balance handlers, which refuse MANAGER over HTTP (`balance.manager-deny.rbac.integration.spec.ts`); tail: deny tail: `finance/balance.service.ts:assertCanReadSeniorBalance`, throw; grant: none
- [x] `assertCanReadTotalEarned` — admin-cmp — **ADMIN only** — PR 2: MANAGER branch throws Forbidden (`balance.total-earned-salary-roles.spec.ts`, AC 4); grant: PR 9 (`getTotalEarned` MANAGER branch); not granted: owner decision 2026-12-07 (PR #1602): the total-earned figure is finance oversight, not self-reporting, so the card stays ADMIN only

#### `apps/api/src/finance/company-account.controller.ts`

- [x] `createDividend` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `getAccount` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `getDepositStatus` — @Roles('SENIOR', 'DROP', 'ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `submitDeposit` — @Roles('SENIOR', 'DROP') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `updateRequisites` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `updateWallet` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none

#### `apps/api/src/finance/company-account.service.ts`

- [x] `currentUser` — admin-cmp; role-branch — **ADMIN only** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); tail: deny tail: `finance/company-account.service.ts:currentUser`, role !== ADMIN throws; grant: none
- [x] `eq` — admin-cmp — **ADMIN only** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: none
- [x] `getAccount` — admin-cmp — **ADMIN only** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: none
- [x] `getDepositStatus` — admin-cmp — **ADMIN only** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: none
- [x] `updateWallet` — admin-cmp — **ADMIN only** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: none

#### `apps/api/src/finance/company-obligations.util.ts`

- [x] `dbtx` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7b; granted: PR #1603

#### `apps/api/src/finance/drop-self.service.ts`

- [x] `getDropSelfPayments` — role-branch — **ADMIN only** — PR 2: reached only by the drop-self handlers, which refuse MANAGER over HTTP (`finance.manager-deny.rbac.integration.spec.ts` sweep); re-classed ADMIN only in review round 1: DROP self-service figures; the plan gives the MANAGER no DROP self surface; tail: deny tail: `finance/drop-self.service.ts:getDropSelfPayments`, role !== DROP throws; grant: none
- [x] `getDropSelfSummary` — role-branch — **ADMIN only** — PR 2: reached only by the drop-self handlers, which refuse MANAGER over HTTP (`finance.manager-deny.rbac.integration.spec.ts` sweep); re-classed ADMIN only in review round 1: DROP self-service figures; the plan gives the MANAGER no DROP self surface; tail: deny tail: `finance/drop-self.service.ts:getDropSelfSummary`, role !== DROP throws; grant: none
- [x] `query` — role-branch — **ADMIN only** — PR 2: reached only by the drop-self handlers, which refuse MANAGER over HTTP (`finance.manager-deny.rbac.integration.spec.ts` sweep); re-classed ADMIN only in review round 1: DROP self-service figures; the plan gives the MANAGER no DROP self surface; tail: deny tail: `finance/drop-self.service.ts:query`, role !== DROP throws; grant: none

#### `apps/api/src/finance/edit-cascade.service.ts`

- [x] `currentUser` — admin-cmp — **ADMIN only** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: none

#### `apps/api/src/finance/finance-predicates.util.ts`

- [x] `isInternalCompanySide` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: only caller `mapTx` never maps a row for MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7b; granted: PR #1551, PR #1601

#### `apps/api/src/finance/income-compliance.util.ts`

- [x] `currentUser` — admin-cmp — **ADMIN only** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: none

#### `apps/api/src/finance/income-receipt.service.ts`

- [x] `assertTransactionWritable` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: senior-income edit and receipt attach on a seeded row: MANAGER 403, row unchanged (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7b; granted: PR #1603
- [x] `currentUser` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: senior-income edit and receipt attach on a seeded row: MANAGER 403, row unchanged (`finance.manager-deny.rbac.integration.spec.ts`); tail: deny tail: `finance/income-receipt.service.ts:currentUser`, role check throws; grant: PR 7b; granted: PR #1603 (`attachOrReplaceReceipt` MANAGER branch: a cash row in his money scope only, else the scope 403)

#### `apps/api/src/finance/onchain-claim.service.ts`

- [x] `currentUser` — admin-cmp — **ADMIN only** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: none
- [x] `inspectOnChainHash` — admin-cmp — **ADMIN only** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: none

#### `apps/api/src/finance/payout-confirmation.service.ts`

- [x] `currentUser` — admin-cmp — **ADMIN only** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7b; not granted: owner decision 2026-11-28 (PR #1514): the plan keeps the validation tools ADMIN only
- [x] `readBack` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7b; granted: PR #1603

#### `apps/api/src/finance/payout-request-read.service.ts`

- [x] `findPayoutRequest` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER payout list is `[]` while ADMIN sees the seeded row; detail refused (`finance.manager-deny.rbac.integration.spec.ts`); tail: deny tail: `finance/payout-request-read.service.ts:findPayoutRequest`, `if (!isPrivileged && !isOwner) throw new ForbiddenException()` (ADMIN, or SENIOR/DROP owner); grant: PR 7a (not granted as of 3dd8b6a3e)
- [x] `findPayoutRequests` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER payout list is `[]` while ADMIN sees the seeded row; detail refused (`finance.manager-deny.rbac.integration.spec.ts`); tail: deny tail: `finance/payout-request-read.service.ts:findPayoutRequests`, !isPrivileged && !isOwnerScoped returns empty; grant: PR 7a (not granted as of 3dd8b6a3e)

#### `apps/api/src/finance/payout-request.service.ts`

- [x] `currentUser` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); tail: deny tail: `finance/payout-request.service.ts:currentUser`, role check throws; grant: PR 7a (not granted as of 3dd8b6a3e)

#### `apps/api/src/finance/payout-settlement.service.ts`

- [x] `currentUser` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); tail: deny tail: `finance/payout-settlement.service.ts:currentUser`, role check throws; grant: PR 7b (not granted as of 3dd8b6a3e)

#### `apps/api/src/finance/pending-settlement.controller.ts`

- [x] `listCompany` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); re-classed ADMIN only in #1615 group 6 (PR #1617): MANAGER sees his pending rows via `GET /transactions` (his `SENIOR_PENDING_PAYOUT` / `DROP_PENDING_PAYOUT` rows in `managerMoneyScope`; SENIOR rows HTTP-tested in `manager-money-read.rbac.integration.spec.ts`, DROP rows through the same predicate, `manager-money-scope.util.spec.ts`) and settles them from the finance-page row (`canSettleSeniorPayout` in `TransactionRow`, `settleCompanyBySourceTransaction`); `apps/web` calls no list endpoint; grant: none
- [x] `listSenior` — @Roles('ADMIN', 'SENIOR') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); re-classed ADMIN only in #1615 group 6 (PR #1617): MANAGER sees his pending rows via `GET /transactions` (his `SENIOR_PENDING_PAYOUT` / `DROP_PENDING_PAYOUT` rows in `managerMoneyScope`; SENIOR rows HTTP-tested in `manager-money-read.rbac.integration.spec.ts`, DROP rows through the same predicate, `manager-money-scope.util.spec.ts`) and settles them from the finance-page row (`canSettleSeniorPayout` in `TransactionRow`, `settleCompanyBySourceTransaction`); `apps/web` calls no list endpoint; grant: none
- [x] `settleCompanyBySourceTransaction` — @Roles('ADMIN', 'MANAGER') — **ADMIN or MANAGER-in-scope** — granted: PR #1603 (PR 7b part 1): his own post-cutoff IOU on a live project, paid from his own pocket (`manager-cash-write.policy.ts`; `manager-cash-settle.rbac.integration.spec.ts`)

#### `apps/api/src/finance/pending-settlement.service.ts`

- [x] `actor` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7b; granted: PR #1603
- [x] `conjuncts` — role-branch — **ADMIN only** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); tail: deny tail: `finance/pending-settlement.service.ts:conjuncts`, `listSeniorObligations` opens with `role !== SENIOR && role !== ADMIN -> throw FINANCE_PENDING_ACCRUALS_LIST_FORBIDDEN`; grant: PR 7b; not granted: owner decision 2026-12-10 (PR #1617): a MANAGER reads his pending rows through `GET /transactions` in `managerMoneyScope` instead
- [x] `listCompanyObligations` — admin-cmp — **ADMIN only** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7b; not granted: owner decision 2026-12-10 (PR #1617): a MANAGER reads his pending rows through `GET /transactions` in `managerMoneyScope` instead
- [x] `listSeniorObligations` — admin-cmp — **ADMIN only** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7b; not granted: owner decision 2026-12-10 (PR #1617): a MANAGER reads his pending rows through `GET /transactions` in `managerMoneyScope` instead

#### `apps/api/src/finance/project-finance-settings.service.ts`

- [x] `currentUser` — admin-cmp — **ADMIN only** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); the project finance-settings read behind the `get` / `upsert` handlers, so it follows them: plan PR 3 (design §5, AC 4) grants the MANAGER his project's share / salary settings, PR 5a only stores the manager share (review round 2, SPEC-M-2); grant: PR 3; not granted: owner decision 2026-12-01 (PR #1559): OQ-6, the upsert writes the senior share directly
- [x] `getProjectFinanceSettings` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); the project finance-settings read behind the `get` / `upsert` handlers, so it follows them: plan PR 3 (design §5, AC 4) grants the MANAGER his project's share / salary settings, PR 5a only stores the manager share (review round 2, SPEC-M-2); grant: PR 3; granted: PR #1559

#### `apps/api/src/finance/salary-payment.service.ts`

- [x] `assertTransactionWritable` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7b; granted: PR #1603
- [x] `createMonthlySalaries` — db-role — **ADMIN only** — PR 2: the monthly salary cron accrues no salary for an active MANAGER with a monthly salary set; the active HR employee beside him is paid (`apps/api/src/finance/salary-archived-receiver.integration.spec.ts` AC1, `ACTIVE_MANAGER_ID`); MANAGER salary accrual is not in PR 2; tail: data role: `finance/salary-payment.service.ts:createMonthlySalaries` tests a target or row role, not the caller's; grant: PR 5c (salary cron); not granted: owner decision 2026-12-09 (PR #1611): a MANAGER has no salary, his pay is a share of net profit
- [x] `currentUser` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7b; granted: PR #1603

#### `apps/api/src/finance/salary.service.ts`

- [x] `Array` — db-role — **ADMIN only** — PR 2: same test: the HR receiver read (`eq(role, 'HR')`) never picks the MANAGER (`salary-archived-receiver.integration.spec.ts`); tail: data role: `finance/salary.service.ts:Array` tests a target or row role, not the caller's; grant: PR 5c; not granted: owner decision 2026-12-09 (PR #1611): a MANAGER has no salary, his pay is a share of net profit
- [x] `currentUser` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 5c; granted: PR #1603 (`getSalaryParts` admits MANAGER, parts limited to his money scope)
- [x] `project` — role-branch — **ADMIN only** — PR 2: the project-salary branch is JUNIOR-only: a MANAGER member of an ACTIVE project accrues nothing, the JUNIOR beside him does (`apps/api/src/finance/junior-salary-draft-project-guard.unit.spec.ts`); tail: data role: `finance/salary.service.ts:project`, JUNIOR receiver role (target); grant: PR 5c; not granted: owner decision 2026-12-09 (PR #1611): a MANAGER has no salary, his pay is a share of net profit
- [x] `query` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 5c; granted: PR #1603

#### `apps/api/src/finance/senior-drop-income.service.ts`

- [x] `currentUser` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); tail: deny tail: `finance/senior-drop-income.service.ts:currentUser`, role check throws; grant: PR 5b (not granted as of 3dd8b6a3e)

#### `apps/api/src/finance/summary.service.ts`

- [x] `allTxs` — db-role — **ADMIN only** — PR 2: reached only by summary handlers, which refuse MANAGER over HTTP (`finance.manager-deny.rbac.integration.spec.ts` sweep); tail: data role: `finance/summary.service.ts:allTxs` tests a target or row role, not the caller's; grant: none
- [x] `dropBalances` — db-role — **ADMIN only** — PR 2: reached only by summary handlers, which refuse MANAGER over HTTP (`finance.manager-deny.rbac.integration.spec.ts` sweep); tail: data role: `finance/summary.service.ts:dropBalances` tests a target or row role, not the caller's; grant: none
- [x] `getSeniorSummary` — admin-cmp — **ADMIN only** — PR 2: reached only by summary handlers, which refuse MANAGER over HTTP (`finance.manager-deny.rbac.integration.spec.ts` sweep); grant: none
- [x] `getSummary` — admin-cmp — **MANAGER-specific** — PR 2: reached only by summary handlers, which refuse MANAGER over HTTP (`finance.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 7b (HOLDING by user and period) / PR 9 (stats card); granted: PR #1607

#### `apps/api/src/finance/transaction-date-policy.ts`

- [x] `BACKDATE_EXEMPT_ROLES` — role-branch — **ADMIN only** — PR 2: every write handler that applies it refuses MANAGER over HTTP (`finance.manager-deny.rbac.integration.spec.ts` sweep); tail: deny tail: `finance/transaction-date-policy.ts:BACKDATE_EXEMPT_ROLES`, allow-list set {ADMIN}; other roles get the backdate limit; grant: none

#### `apps/api/src/finance/transaction-entry.service.ts`

- [x] `assertSalaryCreationIntent` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); tail: data role: `finance/transaction-entry.service.ts:assertSalaryCreationIntent`, receiver role: SALARY_ELIGIBLE_ROLES allow-list throws; grant: PR 7b; granted: PR #1603
- [x] `currentUser` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7b; granted: PR #1603

#### `apps/api/src/finance/transaction-mapper.util.ts`

- [x] `mapTx` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: never maps a row for MANAGER: list `[]`, row read refused (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7a; granted: PR #1551, PR #1601
- [x] `seniorSharePercentSource` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: never maps a row for MANAGER: list `[]`, row read refused (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7a; granted: PR #1551, PR #1601

#### `apps/api/src/finance/transaction-trash.service.ts`

- [x] `adminDeleteTransaction` — admin-cmp — **ADMIN only** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: none
- [x] `currentUser` — admin-cmp — **ADMIN only** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: none
- [x] `restoreTransactionRow` — admin-cmp — **ADMIN only** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: none

#### `apps/api/src/finance/transaction-visibility.util.ts`

- [x] `assertTransactionReadAccess` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER row read refused, seeded row (`finance.manager-deny.rbac.integration.spec.ts`); tail: deny tail: `finance/transaction-visibility.util.ts:assertTransactionReadAccess`, ends in throw new ForbiddenException(); grant: PR 7a; granted: PR #1551, PR #1601
- [x] `isPrivilegedViewer` — admin-cmp — **ADMIN only** — PR 2: MANAGER row read refused, seeded row (`finance.manager-deny.rbac.integration.spec.ts`); grant: none

#### `apps/api/src/finance/transactions.controller.ts`

- [x] `adminDelete` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `adminEdit` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `attachReceipt` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: seeded row, valid body: MANAGER 403, row unchanged (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7b; granted: PR #1603
- [x] `backfillSalaryMonth` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `confirmHandover` — @Roles('ADMIN') — **ADMIN only** — added in the #1631 fix round (not in the PR 2 generation): `@Roles('ADMIN')` on the route and `currentUser.role !== 'ADMIN'` → 403 first in `TransactionEntryService.confirmHandover`; only the receiving ADMIN confirms a pending MANAGER handover, anything else 409 `FINANCE_HANDOVER_NOT_PENDING` (`transactions.confirm-handover.unit.spec.ts`; route added in PR #1603); grant: none
- [x] `confirmPayout` — @Roles('ADMIN') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 7b; granted: PR #1603
- [x] `create` — @Roles('SENIOR', 'DROP') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 7b (not granted as of 3dd8b6a3e)
- [x] `createAdminIncome` — @Roles('ADMIN') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 7b; #1622 (`TransactionsController` → `AdminIncomeService`): ADMIN may name the project's active manager as receiver, another manager → 400 `FINANCE_INCOME_RECEIVER_NOT_ALLOWED`; MANAGER grant unchanged; granted: PR #1603
- [x] `createAdminTransfer` — @Roles('ADMIN') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 7b; granted: PR #1603
- [x] `createDropIncome` — @Roles('DROP') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 7b (not granted as of 3dd8b6a3e)
- [x] `createExpense` — @Roles('ADMIN') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 7b; granted: PR #1603
- [x] `createManagerPayout` — @Roles('ADMIN') — **ADMIN only** — added in the #1631 fix round (not in the PR 2 generation): an ADMIN pays a MANAGER; `@Roles('ADMIN')` on the route and `currentUser.role !== 'ADMIN'` → 403 first in `TransactionEntryService.createManagerPayout` (`manager-payout.unit.spec.ts`, `manager-payout.rbac.integration.spec.ts`; route added in PR #1606); grant: none
- [x] `createSalary` — @Roles('ADMIN') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 7b; granted: PR #1603
- [x] `createSeniorIncome` — @Roles('SENIOR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 7b (not granted as of 3dd8b6a3e)
- [x] `declareUsdtProjectIncome` — @Roles('ADMIN') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 7b; #1622 (`TransactionsController` → `AdminIncomeService`): ADMIN may name the project's active manager as receiver, another manager → 400 `FINANCE_INCOME_RECEIVER_NOT_ALLOWED`; MANAGER grant unchanged; granted: PR #1603
- [x] `findAll` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER list is `[]` while ADMIN sees the seeded row (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7a; granted: PR #1551, PR #1601
- [x] `findOne` — @Roles('ADMIN', 'SENIOR', 'DROP'); no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: seeded row: ADMIN 200, MANAGER 403 (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7a; granted: PR #1551, PR #1601
- [x] `get` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused with the handler's 403 over HTTP (`finance.manager-deny.rbac.integration.spec.ts` sweep); the project finance-settings read (senior share and junior salary overrides) of his project, design §5 in scope, re-checked in review round 1 against plan PR 3 AC 4; grant: PR 3; granted: PR #1559
- [x] `getAuditLog` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `getDropSelfIncomes` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: MANAGER refused with the handler's 403 over HTTP (`finance.manager-deny.rbac.integration.spec.ts` sweep); re-classed ADMIN only in review round 1: a DROP self endpoint; the plan gives the MANAGER no DROP self surface; grant: none
- [x] `getDropSelfPayments` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: MANAGER refused with the handler's 403 over HTTP (`finance.manager-deny.rbac.integration.spec.ts` sweep); re-classed ADMIN only in review round 1: a DROP self endpoint; the plan gives the MANAGER no DROP self surface; grant: none
- [x] `getDropSelfSummary` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: MANAGER refused with the handler's 403 over HTTP (`finance.manager-deny.rbac.integration.spec.ts` sweep); re-classed ADMIN only in review round 1: a DROP self endpoint; the plan gives the MANAGER no DROP self surface; grant: none
- [x] `getEditCascadePreview` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `getExchangeRate` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: owner decision 2026-11-29, an explicit exception to AC 2: the public FX rate stays open to every authenticated role, MANAGER included (no role branch). MANAGER gets 200 with the rate of a persisted day (`apps/api/src/finance/finance.manager-deny.rbac.integration.spec.ts` "exchange rate: the MANAGER gets 200 and the rate itself"), and the handler answers a malformed date with `FINANCE_DATE_FORMAT_INVALID` 400 (same spec); grant: open to every role here (owner decision 2026-11-29: the rate is public data, an explicit exception to AC 2); granted: PR #1530
- [x] `getIncomeCompliance` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `getSalaryMonthGap` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `getSalaryParts` — @Roles('ADMIN') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none; granted: PR #1603 (supersedes the `none` plan field above): `@Roles('ADMIN', 'MANAGER')`, `SalaryService.getSalaryParts` limits him to `managerMoneyScope`
- [x] `getSeniorSummary` — @Roles('SENIOR', 'ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `getSummary` — @Roles('ADMIN') — **MANAGER-specific** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 7b (HOLDING by user and period) / PR 9 (stats card); granted: PR #1607
- [x] `inspectOnChainHash` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `manualConfirm` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `pay` — @Roles('SENIOR', 'DROP') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 7b (not granted as of 3dd8b6a3e)
- [x] `paySalary` — @Roles('ADMIN') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 7b; granted: PR #1603
- [x] `releaseOnChainHash` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `restore` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `updateDropIncome` — @Roles('DROP') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 7b (not granted as of 3dd8b6a3e)
- [x] `updateSeniorIncome` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: seeded row: MANAGER 403, row unchanged (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7b (not granted as of 3dd8b6a3e)
- [x] `upsert` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: MANAGER refused with the handler's 403 over HTTP (`finance.manager-deny.rbac.integration.spec.ts` sweep); the project finance settings hold the senior share and junior salary overrides, which design §5 ("Senior share / drop share / junior salary change: in scope") opens on his projects and plan PR 3 AC 4 enforces (re-checked in review round 1, not ADMIN only); grant: PR 3; not granted: owner decision 2026-12-01 (PR #1559, OQ-6): the finance-settings upsert stays ADMIN only (it writes the senior share directly); he reads the settings of his live project (`get`)
- [x] `validate` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none

#### `apps/api/src/finance/transactions.service.ts`

- [x] `allTxs` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER list is `[]`, row read refused (`finance.manager-deny.rbac.integration.spec.ts`); tail: deny tail: `finance/transactions.service.ts:allTxs`, else if role !== ADMIN: result = []; grant: PR 7a; granted: PR #1551, PR #1601
- [x] `currentUser` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER list is `[]`, row read refused (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7a; granted: PR #1551, PR #1601

#### `apps/api/src/integrations/meeting-recorder/interview-recordings.controller.ts`

- [x] `detail` — @Roles('ADMIN', 'SENIOR', 'HR') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `link` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `list` — @Roles('ADMIN', 'SENIOR', 'HR') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `listUnmatched` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `mediaList` — @Roles('ADMIN', 'SENIOR', 'HR') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `mediaPlayback` — @Roles('ADMIN', 'SENIOR', 'HR') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `purgeRecording` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none

#### `apps/api/src/integrations/meeting-recorder/media/recording-media.controller.ts`

- [x] `complete` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: no session: bearer token of an ADMIN-created connection; a MANAGER or ADMIN session without the bearer gets 401 (`recording-media.manager-deny.rbac.integration.spec.ts`; bearer control `recording-media-guards.spec.ts`); grant: none
- [x] `create` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: no session: bearer token of an ADMIN-created connection; a MANAGER or ADMIN session without the bearer gets 401 (`recording-media.manager-deny.rbac.integration.spec.ts`; bearer control `recording-media-guards.spec.ts`); grant: none
- [x] `part` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: no session: bearer token of an ADMIN-created connection; a MANAGER or ADMIN session without the bearer gets 401 (`recording-media.manager-deny.rbac.integration.spec.ts`; bearer control `recording-media-guards.spec.ts`); grant: none
- [x] `playback` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: no session: bearer token of an ADMIN-created connection; a MANAGER or ADMIN session without the bearer gets 401 (`recording-media.manager-deny.rbac.integration.spec.ts`; bearer control `recording-media-guards.spec.ts`); grant: none
- [x] `status` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: no session: bearer token of an ADMIN-created connection; a MANAGER or ADMIN session without the bearer gets 401 (`recording-media.manager-deny.rbac.integration.spec.ts`; bearer control `recording-media-guards.spec.ts`); grant: none

#### `apps/api/src/integrations/meeting-recorder/meeting-recorder.controller.ts`

- [x] `constructor` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `createConnection` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: MANAGER refused by the class-level `@Roles('ADMIN')` of `MeetingRecorderAdminController`; the generator read it as no-roles (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `listConnections` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: MANAGER refused by the class-level `@Roles('ADMIN')` of `MeetingRecorderAdminController`; the generator read it as no-roles (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `replaceMediaToken` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: MANAGER refused by the class-level `@Roles('ADMIN')` of `MeetingRecorderAdminController`; the generator read it as no-roles (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `resetPairing` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: MANAGER refused by the class-level `@Roles('ADMIN')` of `MeetingRecorderAdminController`; the generator read it as no-roles (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `setSecret` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: MANAGER refused by the class-level `@Roles('ADMIN')` of `MeetingRecorderAdminController`; the generator read it as no-roles (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `updateConnection` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: MANAGER refused by the class-level `@Roles('ADMIN')` of `MeetingRecorderAdminController`; the generator read it as no-roles (`manager-deny.roles-sweep.unit.spec.ts`); grant: none

#### `apps/api/src/integrations/meeting-recorder/meeting-recorder.service.ts`

- [x] `currentUser` — admin-cmp — **ADMIN only** — PR 2: reached only through handlers refusing the MANAGER with RolesGuard 403 before the body (`interviews.manager-deny.rbac.integration.spec.ts` sweep); grant: none

#### `apps/api/src/interviews/interview-access-policy.service.ts`

- [x] `currentUser` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing the MANAGER with RolesGuard 403 before the body (`interviews.manager-deny.rbac.integration.spec.ts` sweep); tail: deny tail: `interviews/interview-access-policy.service.ts:currentUser`, ends in throw new ForbiddenException(); grant: PR 3b; granted: PR #1580 (`interviews.manager-scope.rbac.integration.spec.ts` + `interview-access-policy.manager.unit.spec.ts`)
- [x] `getAccessibleSeniorIds` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing the MANAGER with RolesGuard 403 before the body (`interviews.manager-deny.rbac.integration.spec.ts` sweep); tail: data role: `interviews/interview-access-policy.service.ts:getAccessibleSeniorIds`, member role SENIOR (target); grant: PR 3b; granted: PR #1580 (`interviews.manager-scope.rbac.integration.spec.ts` + `interview-access-policy.manager.unit.spec.ts`)

#### `apps/api/src/interviews/interviews.controller.ts`

- [x] `assertNotDrop` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: every handler of the module refuses the onboarded MANAGER over HTTP: RolesGuard 403 before the handler body (`interviews.manager-deny.rbac.integration.spec.ts` sweep); tail: deny tail: `interviews/interviews.controller.ts:assertNotDrop`, RolesGuard @Roles(ADMIN,SENIOR,HR) on every handler; assertNotDrop is the DROP message; grant: PR 3b; granted: PR #1580 (`interviews.manager-scope.rbac.integration.spec.ts` + `interview-access-policy.manager.unit.spec.ts`)
- [x] `boardSeniors` — @Roles('ADMIN', 'SENIOR', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b; granted: PR #1580 (`interviews.manager-scope.rbac.integration.spec.ts` + `interview-access-policy.manager.unit.spec.ts`)
- [x] `create` — @Roles('ADMIN', 'SENIOR', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b; granted: PR #1580 (`interviews.manager-scope.rbac.integration.spec.ts` + `interview-access-policy.manager.unit.spec.ts`)
- [x] `findBySenior` — @Roles('ADMIN', 'SENIOR', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b; granted: PR #1580 (`interviews.manager-scope.rbac.integration.spec.ts` + `interview-access-policy.manager.unit.spec.ts`)
- [x] `hrSummary` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b; granted: PR #1580 (`interviews.manager-scope.rbac.integration.spec.ts` + `interview-access-policy.manager.unit.spec.ts`)
- [x] `move` — @Roles('ADMIN', 'SENIOR', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b; granted: PR #1580 (`interviews.manager-scope.rbac.integration.spec.ts` + `interview-access-policy.manager.unit.spec.ts`)
- [x] `remove` — @Roles('ADMIN', 'HR') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b; granted: PR #1580 (`interviews.manager-scope.rbac.integration.spec.ts` + `interview-access-policy.manager.unit.spec.ts`); narrows the grant above; not granted: owner decision 2026-12-05 (PR #1593), applied in PR #1595: interview delete stays ADMIN / HR, a MANAGER gets 403
- [x] `update` — @Roles('ADMIN', 'SENIOR', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b; granted: PR #1580 (`interviews.manager-scope.rbac.integration.spec.ts` + `interview-access-policy.manager.unit.spec.ts`)

#### `apps/api/src/interviews/interviews.service.ts`

- [x] `accessibleSeniorIds` — admin-cmp; db-role — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing the MANAGER with RolesGuard 403 before the body (`interviews.manager-deny.rbac.integration.spec.ts` sweep); tail: deny tail: `interviews/interviews.service.ts:accessibleSeniorIds`, `getBoardSeniors`/`accessibleSeniorIds` chain ends in `throw new ForbiddenException()`; grant: PR 3b; granted: PR #1580 (`interviews.manager-scope.rbac.integration.spec.ts` + `interview-access-policy.manager.unit.spec.ts`)
- [x] `create` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing the MANAGER with RolesGuard 403 before the body (`interviews.manager-deny.rbac.integration.spec.ts` sweep); tail: deny tail: `interviews/interviews.service.ts:create`, role !== HR/SENIOR/ADMIN throws first; grant: PR 3b; granted: PR #1580 (`interviews.manager-scope.rbac.integration.spec.ts` + `interview-access-policy.manager.unit.spec.ts`)
- [x] `currentUser` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing the MANAGER with RolesGuard 403 before the body (`interviews.manager-deny.rbac.integration.spec.ts` sweep); tail: fixed in review round 1: `interviews/interviews.service.ts:currentUser`, findBySenior: added else if role !== ADMIN throw (find-by-senior.roles.unit.spec.ts); grant: PR 3b; granted: PR #1580 (`interviews.manager-scope.rbac.integration.spec.ts` + `interview-access-policy.manager.unit.spec.ts`)
- [x] `getBoardSeniors` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing the MANAGER with RolesGuard 403 before the body (`interviews.manager-deny.rbac.integration.spec.ts` sweep); tail: deny tail: `interviews/interviews.service.ts:getBoardSeniors`, ends in throw new ForbiddenException(); grant: PR 3b; granted: PR #1580 (`interviews.manager-scope.rbac.integration.spec.ts` + `interview-access-policy.manager.unit.spec.ts`)
- [x] `getHrSummary` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing the MANAGER with RolesGuard 403 before the body (`interviews.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b; granted: PR #1580 (`interviews.manager-scope.rbac.integration.spec.ts` + `interview-access-policy.manager.unit.spec.ts`)
- [x] `projectScope` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing the MANAGER with RolesGuard 403 before the body (`interviews.manager-deny.rbac.integration.spec.ts` sweep); tail: deny tail: `interviews/interviews.service.ts:projectScope`, getHrSummary: role !== HR && !== ADMIN throws first; grant: PR 3b; granted: PR #1580 (`interviews.manager-scope.rbac.integration.spec.ts` + `interview-access-policy.manager.unit.spec.ts`)
- [x] `remove` — admin-cmp; role-branch — **ADMIN only** — PR 2: reached only through handlers refusing the MANAGER with RolesGuard 403 before the body (`interviews.manager-deny.rbac.integration.spec.ts` sweep); tail: deny tail: `interviews/interviews.service.ts:remove`, role !== ADMIN && !== HR throws first; grant: PR 3b; granted: PR #1580 (`interviews.manager-scope.rbac.integration.spec.ts` + `interview-access-policy.manager.unit.spec.ts`); narrows the grant above; not granted: owner decision 2026-12-05 (PR #1593), applied in PR #1595: interview delete stays ADMIN / HR, a MANAGER gets 403

#### `apps/api/src/invoices/invoice-creation.service.ts`

- [x] `earliestLinkedIncome` — admin-cmp — **ADMIN only** — PR 2: a MANAGER counterparty gets no contract number (the linked-income lookup is skipped) (`apps/api/src/invoices/invoice-creation.service.spec.ts` "a MANAGER counterparty has no contract number"); grant: PR 3b; PR #1581 (manager-scope docs-contracts): not widened: an invoice stays counterparty-only (it carries the company requisites and the amount); his projects' invoices are refused in list, detail (403 `INVOICE_ACCESS_DENIED`), sign and the documents INVOICE tab (owner question, PR body decision brief) (`invoices.manager-scope.rbac.integration.spec.ts`); #1615 group 5 (#1618): list, detail and the documents INVOICE tab were widened to invoices of rows in `managerSnapshotScope` (see the `listInvoices` / `assertCanViewInvoice` rows); sign stays counterparty-only; this row's own creation behaviour is unchanged; not granted: owner decision 2026-12-09 (PR #1610): a MANAGER has no employee contract, so a MANAGER counterparty's invoice carries no contract number (the null branch itself dates from PR #1530); owner D1-D3 (PR #1618) widened invoice reads, not creation

#### `apps/api/src/invoices/invoice-query.service.ts`

- [x] `isNotNull` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing MANAGER (`documents.manager-deny.rbac.integration.spec.ts`; finance sweep for the transactions importer): he sees his own rows only, another user's row refused; grant: PR 3b; PR #1581 (manager-scope docs-contracts): not widened: an invoice stays counterparty-only (it carries the company requisites and the amount); his projects' invoices are refused in list, detail (403 `INVOICE_ACCESS_DENIED`), sign and the documents INVOICE tab (owner question, PR body decision brief) (`invoices.manager-scope.rbac.integration.spec.ts`); #1615 group 5: granted: PR #1618 — `InvoiceQueryService.listInvoices` returns a MANAGER his counterparty invoices plus the invoices of rows in `managerSnapshotScope` (an `IN (SELECT … FROM transactions WHERE managerSnapshotScope(viewer.id))` subquery), counterparty name shown; no other role widened; owner 2026-12-11: names shown (D1), PDF withheld (D2) (`invoices.manager-scope.rbac.integration.spec.ts` "a SENIOR_INCOME and an aggregated PAYOUT invoice in his scope: listed and opened; 403 to the other manager")

#### `apps/api/src/invoices/invoice-view-access.util.ts`

- [x] `assertCanViewInvoice` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing MANAGER (`documents.manager-deny.rbac.integration.spec.ts`; finance sweep for the transactions importer): he sees his own rows only, another user's row refused; grant: PR 3b; PR #1581 (manager-scope docs-contracts): not widened: an invoice stays counterparty-only (it carries the company requisites and the amount); his projects' invoices are refused in list, detail (403 `INVOICE_ACCESS_DENIED`), sign and the documents INVOICE tab (owner question, PR body decision brief) (`invoices.manager-scope.rbac.integration.spec.ts`); #1615 group 5: granted: PR #1618 — a MANAGER also opens an invoice of a row in `managerSnapshotScope` (`inManagerSnapshotScope`, probed by `InvoiceQueryService.getInvoice`); no other role widened; owner 2026-12-11: names and signers shown (D1), PDF withheld (`pdfAvailable: false`, documents routes 404, D2)

#### `apps/api/src/invoices/invoices.controller.ts`

- [x] `detail` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused (403/404, never the onboarding block, never the other user's row) on real SENIOR rows the ADMIN control reaches; self endpoints answer his own rows only (`documents.manager-deny.rbac.integration.spec.ts`); grant: PR 3b; PR #1581 (manager-scope docs-contracts): not widened: an invoice stays counterparty-only (it carries the company requisites and the amount); his projects' invoices are refused in list, detail (403 `INVOICE_ACCESS_DENIED`), sign and the documents INVOICE tab (owner question, PR body decision brief) (`invoices.manager-scope.rbac.integration.spec.ts`); #1615 group 5: granted: PR #1618 — his counterparty invoice, or a row in `managerSnapshotScope` (`toManagerScopedInvoiceDto`: counterparty and signer names and ids shown per owner D1 2026-12-11; `documentId: null`, `pdfAvailable: false` per D2); else 403 `INVOICE_ACCESS_DENIED`; web surface: the `/documents` INVOICE tab detail dialog (PDF-unavailable state)
- [x] `list` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused (403/404, never the onboarding block, never the other user's row) on real SENIOR rows the ADMIN control reaches; self endpoints answer his own rows only (`documents.manager-deny.rbac.integration.spec.ts`); grant: PR 3b; PR #1581 (manager-scope docs-contracts): not widened: an invoice stays counterparty-only (it carries the company requisites and the amount); his projects' invoices are refused in list, detail (403 `INVOICE_ACCESS_DENIED`), sign and the documents INVOICE tab (owner question, PR body decision brief) (`invoices.manager-scope.rbac.integration.spec.ts`); #1615 group 5: granted: PR #1618 — his counterparty invoices plus rows in `managerSnapshotScope`, counterparty name shown (owner D1 2026-12-11); web surface: the `/documents` INVOICE tab for MANAGER, fed by `GET /api/invoices` (owner D3)
- [x] `sign` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: MANAGER refused (403/404, never the onboarding block, never the other user's row) on real SENIOR rows the ADMIN control reaches; self endpoints answer his own rows only (`documents.manager-deny.rbac.integration.spec.ts`); grant: PR 3b; PR #1581 (manager-scope docs-contracts): not widened: an invoice stays counterparty-only (it carries the company requisites and the amount); his projects' invoices are refused in list, detail (403 `INVOICE_ACCESS_DENIED`), sign and the documents INVOICE tab (owner question, PR body decision brief) (`invoices.manager-scope.rbac.integration.spec.ts`); #1615 group 5 (#1618): not widened — signing stays counterparty-only (403 `INVOICE_NOT_COUNTERPARTY` on a scope invoice); web surface: the sign button shows only on his own invoice; not granted: owner decision 2026-12-11 (PR #1618): D3, a MANAGER signs only his own invoices

#### `apps/api/src/invoices/invoices.service.ts`

- [x] `getAdminId` — db-role — **ADMIN only** — PR 2: reached only through handlers refusing MANAGER (`documents.manager-deny.rbac.integration.spec.ts`; finance sweep for the transactions importer): he sees his own rows only, another user's row refused; tail: data role: `invoices/invoices.service.ts:getAdminId` tests a target or row role, not the caller's; grant: none; PR #1581 (manager-scope docs-contracts): still ADMIN only: data role, no MANAGER grant (`invoices.manager-scope.rbac.integration.spec.ts`)
- [x] `inArray` — admin-cmp — **ADMIN only** — PR 2: reached only through handlers refusing MANAGER (`documents.manager-deny.rbac.integration.spec.ts`; finance sweep for the transactions importer): he sees his own rows only, another user's row refused; grant: PR 3b; PR #1581 (manager-scope docs-contracts): not widened: an invoice stays counterparty-only (it carries the company requisites and the amount); his projects' invoices are refused in list, detail (403 `INVOICE_ACCESS_DENIED`), sign and the documents INVOICE tab (owner question, PR body decision brief) (`invoices.manager-scope.rbac.integration.spec.ts`); #1615 group 5 (#1618): list, detail and the documents INVOICE tab were widened to invoices of rows in `managerSnapshotScope` (see the `listInvoices` / `assertCanViewInvoice` rows); sign stays counterparty-only; this row's own behaviour is unchanged; not granted: owner decision 2026-12-11 (PR #1618): D3, a MANAGER signs only his own invoices

#### `apps/api/src/job-sourcing/admin/job-source-admin.controller.ts`

- [x] `addNote` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `listExcluded` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `listSourceHealth` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `resetFailures` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `setEnabled` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `sourceDetail` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none

#### `apps/api/src/job-sourcing/admin/job-source-admin.service.ts`

- [x] `assertAdmin` — admin-cmp — **ADMIN only** — PR 2: reached only through handlers refusing the MANAGER with RolesGuard 403 before the body (`interviews.manager-deny.rbac.integration.spec.ts` sweep); grant: none

#### `apps/api/src/job-sourcing/dirty-producers.ts`

- [x] `reason` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: role-change producers: MANAGER to SENIOR and SENIOR to MANAGER enqueue a roster recompute; MANAGER to JUNIOR and ADMIN to MANAGER do nothing; `markSeniorDirty` ignores a MANAGER (`apps/api/src/job-sourcing/dirty-producers.spec.ts`); tail: data role: `job-sourcing/dirty-producers.ts:reason`, target row role SENIOR; grant: PR 3b; PR #1579: no change — the role here is the target row's, not the caller's; granted: PR #1559

#### `apps/api/src/job-sourcing/funnel/evaluate.ts`

- [x] `projectionsForViewer` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: `Viewer` excludes MANAGER at the type level (`expectTypeOf` never), and a forced MANAGER viewer gets no projection while ADMIN does (`apps/api/src/job-sourcing/funnel/evaluate.spec.ts`); tail: deny tail: `job-sourcing/funnel/evaluate.ts:projectionsForViewer`, wanted stays null for other roles: empty projection; grant: PR 3b; PR #1579: no change — no production caller; `Viewer` still excludes MANAGER (not granted as of 3dd8b6a3e)

#### `apps/api/src/job-sourcing/health/active-admins.ts`

- [x] `activeAdminIds` — db-role — **ADMIN only** — PR 2: source-health alerts go to active ADMINs only: a MANAGER is not a recipient (`apps/api/src/job-sourcing/health/source-health-alerts.integration.spec.ts` AC1); tail: data role: `job-sourcing/health/active-admins.ts:activeAdminIds` tests a target or row role, not the caller's; grant: none

#### `apps/api/src/job-sourcing/job-sourcing.controller.ts`

- [x] `collect` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `createExclusion` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b; granted: PR #1579 (manager-scope job-sourcing): a senior he reads (`getManagerScope`) only, another manager's or the owner's senior is the coded 403 (`job-sourcing.manager-scope.rbac.integration.spec.ts`)
- [x] `deleteExclusion` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b; granted: PR #1579 (manager-scope job-sourcing): a senior he reads (`getManagerScope`) only, another manager's or the owner's senior is the coded 403 (`job-sourcing.manager-scope.rbac.integration.spec.ts`)
- [x] `listExclusions` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b; granted: PR #1579 (manager-scope job-sourcing): a senior he reads (`getManagerScope`) only, another manager's or the owner's senior is the coded 403 (`job-sourcing.manager-scope.rbac.integration.spec.ts`)
- [x] `listSources` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `listSuggestions` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b; granted: PR #1579 (manager-scope job-sourcing): a senior he reads (`getManagerScope`) only, another manager's or the owner's senior is the coded 403 (`job-sourcing.manager-scope.rbac.integration.spec.ts`)
- [x] `openOpportunity` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b; granted: PR #1579 (manager-scope job-sourcing): an opportunity a senior he reads matches, else the uniform `JOB_OPPORTUNITY_NOT_FOUND` 404 (`job-sourcing.manager-scope.rbac.integration.spec.ts`)
- [x] `updateStatus` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b; granted: PR #1579 (manager-scope job-sourcing): a senior he reads (`getManagerScope`) only, another manager's or the owner's senior is the coded 403 (`job-sourcing.manager-scope.rbac.integration.spec.ts`)

#### `apps/api/src/job-sourcing/job-sourcing.service.ts`

- [x] `assertCanManageGlobal` — admin-cmp — **ADMIN only** — PR 2: MANAGER is refused the global exclusion list with the ADMIN/HR 403 (`apps/api/src/job-sourcing/job-sourcing-rbac.integration.spec.ts` "MANAGER: no public method serves him"); grant: none
- [x] `assertCanManageSources` — admin-cmp — **ADMIN only** — PR 2: same test: MANAGER is refused source management with the service refusal 403 (`job-sourcing-rbac.integration.spec.ts`); grant: none
- [x] `assertSourcingRole` (was `assertNotSenior`, renamed in review round 2) — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the first gate of every public method lets only ADMIN and HR on; MANAGER and SENIOR get the coded `FORBIDDEN_INSUFFICIENT_ROLE` 403 (`job-sourcing-rbac.integration.spec.ts` MANAGER per-method test); tail: fixed in review round 1: `job-sourcing/job-sourcing.service.ts:assertSourcingRole`, allow-list ADMIN/HR (job-sourcing.roles.unit.spec.ts); grant: PR 3b; granted: PR #1579 (manager-scope job-sourcing): allow-list ADMIN / HR / MANAGER (`job-sourcing.roles.unit.spec.ts`); MANAGER scope is checked next per senior
- [x] `findEligibleSeniorIds` — db-role — **ADMIN only** — PR 2: an active MANAGER team member is no eligible senior; the SENIOR beside him is (`apps/api/src/job-sourcing/job-sourcing-rbac.integration.spec.ts` "MANAGER: an active team member is no eligible senior", via `findSeniorsForTesting`); tail: data role: `job-sourcing/job-sourcing.service.ts:findEligibleSeniorIds` tests a target or row role, not the caller's; grant: PR 3b; PR #1579: no change — the role here is the target row's, not the caller's; not granted: owner decision 2026-11-27 (PR #1579): global job-sourcing collection stays ADMIN only (Q-E)
- [x] `notFound` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER falls to the uniform `JOB_OPPORTUNITY_NOT_FOUND` 404 on an opportunity a live SENIOR matches; ADMIN opens it (`apps/api/src/job-sourcing/runtime/roster-roles.integration.spec.ts` "MANAGER: openOpportunity ... is the uniform 404"); tail: deny tail: `job-sourcing/job-sourcing.service.ts:notFound`, assertOpportunityVisible ends in throw notFound(); grant: PR 3b; granted: PR #1579 (manager-scope job-sourcing): an opportunity a senior he reads matches, else the uniform `JOB_OPPORTUNITY_NOT_FOUND` 404 (`job-sourcing.manager-scope.rbac.integration.spec.ts`)
- [x] `user` — admin-cmp; db-role; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: same test: the live-senior join (`u.role = 'SENIOR'`) and the ADMIN/HR branches leave MANAGER with the 404 (`roster-roles.integration.spec.ts`); tail: deny tail: `job-sourcing/job-sourcing.service.ts:user`, assertCanAccessSenior ends in throw; grant: PR 3b; granted: PR #1579 (manager-scope job-sourcing): a senior he reads (`getManagerScope`) only, another manager's or the owner's senior is the coded 403 (`job-sourcing.manager-scope.rbac.integration.spec.ts`)

#### `apps/api/src/job-sourcing/queue/job-queue.controller.ts`

- [x] `cancel` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b; granted: PR #1579 (manager-scope job-sourcing): the write resolves his managed team and ties him through `teams.manager_id` (`actorTeamTie`); an item outside it is the uniform 404 (`job-sourcing.manager-scope.rbac.integration.spec.ts` dismiss)
- [x] `card` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b; granted: PR #1579 (manager-scope job-sourcing): scoped to the live teams he manages (`teams.manager_id`), never STUDIO; another manager's or the owner's item is the uniform 404 (`job-sourcing.manager-scope.rbac.integration.spec.ts`; `queue-scope.service.spec.ts` MANAGER)
- [x] `createManualCard` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b; granted: PR #1579 (manager-scope job-sourcing): the write resolves his managed team and ties him through `teams.manager_id` (`actorTeamTie`); an item outside it is the uniform 404 (`job-sourcing.manager-scope.rbac.integration.spec.ts` dismiss)
- [x] `dismiss` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b; granted: PR #1579 (manager-scope job-sourcing): the write resolves his managed team and ties him through `teams.manager_id` (`actorTeamTie`); an item outside it is the uniform 404 (`job-sourcing.manager-scope.rbac.integration.spec.ts` dismiss)
- [x] `grantTeamTriage` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `list` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b; granted: PR #1579 (manager-scope job-sourcing): scoped to the live teams he manages (`teams.manager_id`), never STUDIO; another manager's or the owner's item is the uniform 404 (`job-sourcing.manager-scope.rbac.integration.spec.ts`; `queue-scope.service.spec.ts` MANAGER)
- [x] `opened` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b; granted: PR #1579 (manager-scope job-sourcing): scoped to the live teams he manages (`teams.manager_id`), never STUDIO; another manager's or the owner's item is the uniform 404 (`job-sourcing.manager-scope.rbac.integration.spec.ts`; `queue-scope.service.spec.ts` MANAGER)
- [x] `parseManual` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b; granted: PR #1579 (manager-scope job-sourcing): the write resolves his managed team and ties him through `teams.manager_id` (`actorTeamTie`); an item outside it is the uniform 404 (`job-sourcing.manager-scope.rbac.integration.spec.ts` dismiss)
- [x] `pickManual` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b; granted: PR #1579 (manager-scope job-sourcing): the write resolves his managed team and ties him through `teams.manager_id` (`actorTeamTie`); an item outside it is the uniform 404 (`job-sourcing.manager-scope.rbac.integration.spec.ts` dismiss)
- [x] `recompute` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); re-classed **ADMIN only** in PR #1579 (manager-scope job-sourcing): studio-wide (triage subscriptions and grants, suppress and recompute need the STUDIO scope a MANAGER never gets); MANAGER refused with the 403 (`job-sourcing.manager-scope.rbac.integration.spec.ts`, case `job queue › triage, suppress and recompute stay ADMIN only`); grant: none
- [x] `revokeTeamTriage` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); re-classed **ADMIN only** in PR #1579 (manager-scope job-sourcing): studio-wide (triage subscriptions and grants, suppress and recompute need the STUDIO scope a MANAGER never gets); MANAGER refused with the 403 (`job-sourcing.manager-scope.rbac.integration.spec.ts`, case `job queue › triage, suppress and recompute stay ADMIN only`); grant: none
- [x] `seniorOptions` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b; granted: PR #1579 (manager-scope job-sourcing): scoped to the live teams he manages (`teams.manager_id`), never STUDIO; another manager's or the owner's item is the uniform 404 (`job-sourcing.manager-scope.rbac.integration.spec.ts`; `queue-scope.service.spec.ts` MANAGER)
- [x] `seniors` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b; granted: PR #1579 (manager-scope job-sourcing): scoped to the live teams he manages (`teams.manager_id`), never STUDIO; another manager's or the owner's item is the uniform 404 (`job-sourcing.manager-scope.rbac.integration.spec.ts`; `queue-scope.service.spec.ts` MANAGER)
- [x] `sources` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b; granted: PR #1579 (manager-scope job-sourcing): scoped to the live teams he manages (`teams.manager_id`), never STUDIO; another manager's or the owner's item is the uniform 404 (`job-sourcing.manager-scope.rbac.integration.spec.ts`; `queue-scope.service.spec.ts` MANAGER)
- [x] `submit` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b; granted: PR #1579 (manager-scope job-sourcing): the write resolves his managed team and ties him through `teams.manager_id` (`actorTeamTie`); an item outside it is the uniform 404 (`job-sourcing.manager-scope.rbac.integration.spec.ts` dismiss)
- [x] `subscribeTeamTriage` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); re-classed **ADMIN only** in PR #1579 (manager-scope job-sourcing): studio-wide (triage subscriptions and grants, suppress and recompute need the STUDIO scope a MANAGER never gets); MANAGER refused with the 403 (`job-sourcing.manager-scope.rbac.integration.spec.ts`, case `job queue › triage, suppress and recompute stay ADMIN only`); grant: none
- [x] `suppress` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); re-classed **ADMIN only** in PR #1579 (manager-scope job-sourcing): studio-wide (triage subscriptions and grants, suppress and recompute need the STUDIO scope a MANAGER never gets); MANAGER refused with the 403 (`job-sourcing.manager-scope.rbac.integration.spec.ts`, case `job queue › triage, suppress and recompute stay ADMIN only`); grant: none
- [x] `undo` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b; granted: PR #1579 (manager-scope job-sourcing): the write resolves his managed team and ties him through `teams.manager_id` (`actorTeamTie`); an item outside it is the uniform 404 (`job-sourcing.manager-scope.rbac.integration.spec.ts` dismiss)
- [x] `unsubscribeTeamTriage` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); re-classed **ADMIN only** in PR #1579 (manager-scope job-sourcing): studio-wide (triage subscriptions and grants, suppress and recompute need the STUDIO scope a MANAGER never gets); MANAGER refused with the 403 (`job-sourcing.manager-scope.rbac.integration.spec.ts`, case `job queue › triage, suppress and recompute stay ADMIN only`); grant: none

#### `apps/api/src/job-sourcing/queue/job-queue.service.ts`

- [x] `query` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing the MANAGER with RolesGuard 403 before the body (`interviews.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b; granted: PR #1579 (manager-scope job-sourcing): the card's triage-grant block stays ADMIN only (`user.role === 'ADMIN'`); a MANAGER gets his card without it, like an HR (`job-sourcing.manager-scope.rbac.integration.spec.ts`)

#### `apps/api/src/job-sourcing/queue/queue-actions.service.ts`

- [x] `VALUES` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing the MANAGER with RolesGuard 403 before the body (`interviews.manager-deny.rbac.integration.spec.ts` sweep); tail: data role: `job-sourcing/queue/queue-actions.service.ts:VALUES`, actorIsHr flag; caller gated by isJobQueueRole; grant: PR 3b; granted: PR #1579 (manager-scope job-sourcing): the write resolves his managed team and ties him through `teams.manager_id` (`actorTeamTie`); an item outside it is the uniform 404 (`job-sourcing.manager-scope.rbac.integration.spec.ts` dismiss)
- [x] `lockActor` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing the MANAGER with RolesGuard 403 before the body (`interviews.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b; granted: PR #1579 (manager-scope job-sourcing): the write resolves his managed team and ties him through `teams.manager_id` (`actorTeamTie`); an item outside it is the uniform 404 (`job-sourcing.manager-scope.rbac.integration.spec.ts` dismiss)
- [x] `scopeTeamId` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing the MANAGER with RolesGuard 403 before the body (`interviews.manager-deny.rbac.integration.spec.ts` sweep); tail: data role: `job-sourcing/queue/queue-actions.service.ts:scopeTeamId`, actorIsHr flag; caller gated by isJobQueueRole; grant: PR 3b; granted: PR #1579 (manager-scope job-sourcing): the write resolves his managed team and ties him through `teams.manager_id` (`actorTeamTie`); an item outside it is the uniform 404 (`job-sourcing.manager-scope.rbac.integration.spec.ts` dismiss)

#### `apps/api/src/job-sourcing/queue/queue-recompute.service.ts`

- [x] `enqueue` — admin-cmp — **ADMIN only** — PR 2: MANAGER cannot enqueue a recompute: refused (`apps/api/src/job-sourcing/queue/queue-recompute.service.spec.ts` refusal it.each); re-classed **ADMIN only** in PR #1579 (manager-scope job-sourcing): studio-wide (triage subscriptions and grants, suppress and recompute need the STUDIO scope a MANAGER never gets); MANAGER refused with the 403 (`job-sourcing.manager-scope.rbac.integration.spec.ts`, case `job queue › triage, suppress and recompute stay ADMIN only`); grant: none

#### `apps/api/src/job-sourcing/queue/queue-scope.service.ts`

- [x] `db` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER is a 403 on the queue and touches no data (`apps/api/src/job-sourcing/queue/queue-scope.service.spec.ts` "%s is a 403 and touches no data"); tail: deny tail: `job-sourcing/queue/queue-scope.service.ts:db`, non-HR answers null, resolve refuses a role outside JOB_QUEUE_ROLES (403); grant: PR 3b; granted: PR #1579 (manager-scope job-sourcing): scoped to the live teams he manages (`teams.manager_id`), never STUDIO; another manager's or the owner's item is the uniform 404 (`job-sourcing.manager-scope.rbac.integration.spec.ts`; `queue-scope.service.spec.ts` MANAGER)

#### `apps/api/src/job-sourcing/queue/queue-scope.ts`

- [x] `JOB_QUEUE_ROLES` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER is not a job-queue role (`apps/api/src/job-sourcing/queue/queue-scope.spec.ts` `isJobQueueRole` table, `['MANAGER', false]`); tail: deny tail: `job-sourcing/queue/queue-scope.ts:JOB_QUEUE_ROLES`, allow-list ['ADMIN','HR']; grant: PR 3b; granted: PR #1579 (manager-scope job-sourcing): MANAGER is a queue role (`queue-scope.spec.ts` table, `['MANAGER', true]`); scope from `isTeamScopedRole`
- [x] `isJobQueueRole` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: same table (`queue-scope.spec.ts`); tail: deny tail: `job-sourcing/queue/queue-scope.ts:isJobQueueRole`, allow-list includes; grant: PR 3b; granted: PR #1579 (manager-scope job-sourcing): MANAGER is a queue role (`queue-scope.spec.ts` table, `['MANAGER', true]`); scope from `isTeamScopedRole`
- [x] `visibleOpportunityPredicate` — db-role — **ADMIN or MANAGER-in-scope** — PR 2: a LEAD match row copied for a MANAGER grants no visibility; the SENIOR's row does (`apps/api/src/job-sourcing/runtime/roster-roles.integration.spec.ts` "MANAGER: a LEAD match row stamped for him"); tail: data role: `job-sourcing/queue/queue-scope.ts:visibleOpportunityPredicate` tests a target or row role, not the caller's; grant: PR 3b; PR #1579: no change — the role here is the target row's, not the caller's; granted: PR #1579

#### `apps/api/src/job-sourcing/queue/senior-eligibility.ts`

- [x] `refuse` — db-role — **ADMIN or MANAGER-in-scope** — PR 2: `assertSeniorEligible` refuses a MANAGER with the uniform 404; the SENIOR of the same team passes (`apps/api/src/job-sourcing/runtime/roster-roles.integration.spec.ts`); tail: data role: `job-sourcing/queue/senior-eligibility.ts:refuse` tests a target or row role, not the caller's; grant: PR 3b; PR #1579: no change — the role here is the target row's, not the caller's; granted: PR #1579

#### `apps/api/src/job-sourcing/runtime/recompute-inputs.ts`

- [x] `loadRoster` — db-role — **ADMIN or MANAGER-in-scope** — PR 2: the roster, a TEAM scope and the live versions carry the SENIOR, never the MANAGER beside him (`apps/api/src/job-sourcing/runtime/roster-roles.integration.spec.ts` "MANAGER: the roster, a TEAM scope"); tail: data role: `job-sourcing/runtime/recompute-inputs.ts:loadRoster` tests a target or row role, not the caller's; grant: PR 3b; PR #1579: no change — the role here is the target row's, not the caller's; granted: PR #1579

#### `apps/api/src/job-sourcing/store/canonical.store.ts`

- [x] `asAdminActor` — admin-cmp — **ADMIN only** — PR 2: the canonical store refuses a MANAGER at the actor mint (`apps/api/src/job-sourcing/store/canonical.store.integration.spec.ts` "refuses a MANAGER at the mint"); grant: none
- [x] `assertAdmin` — db-role — **ADMIN only** — PR 2: same test: an ADMIN demoted to MANAGER is refused at the database check with `ForbiddenActorError` (`canonical.store.integration.spec.ts`); tail: deny tail: `job-sourcing/store/canonical.store.ts:assertAdmin`, rows.length !== 1 throws ForbiddenActorError; grant: none

#### `apps/api/src/legends/legends.controller.ts`

- [x] `addEntry` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b; granted: PR #1581 (manager-scope docs-contracts): reads and writes the legend of his live project (`managerId` = him, not archived; his DRAFT / REJECTED too); defaults only for a subject in his read scope whose role he may read; a project outside his scope is 404 `PROJECT_NOT_FOUND`, like a missing one (fix round 1, S8-1 / S8-6) (`legends.manager-scope.rbac.integration.spec.ts`, `legends.manager.service.spec.ts`)
- [x] `getLegend` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b; granted: PR #1581 (manager-scope docs-contracts): reads and writes the legend of his live project (`managerId` = him, not archived; his DRAFT / REJECTED too); defaults only for a subject in his read scope whose role he may read; a project outside his scope is 404 `PROJECT_NOT_FOUND`, like a missing one (fix round 1, S8-1 / S8-6) (`legends.manager-scope.rbac.integration.spec.ts`, `legends.manager.service.spec.ts`)
- [x] `upsertLegend` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b; granted: PR #1581 (manager-scope docs-contracts): reads and writes the legend of his live project (`managerId` = him, not archived; his DRAFT / REJECTED too); defaults only for a subject in his read scope whose role he may read; a project outside his scope is 404 `PROJECT_NOT_FOUND`, like a missing one (fix round 1, S8-1 / S8-6) (`legends.manager-scope.rbac.integration.spec.ts`, `legends.manager.service.spec.ts`)

#### `apps/api/src/legends/legends.service.ts`

- [x] `canAccess` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); tail: deny tail: `legends/legends.service.ts:canAccess`, ends in return false; grant: PR 3b; granted: PR #1581 (manager-scope docs-contracts): reads and writes the legend of his live project (`managerId` = him, not archived; his DRAFT / REJECTED too); defaults only for a subject in his read scope whose role he may read; a project outside his scope is 404 `PROJECT_NOT_FOUND`, like a missing one (fix round 1, S8-1 / S8-6) (`legends.manager-scope.rbac.integration.spec.ts`, `legends.manager.service.spec.ts`)
- [x] `canReceiveDefaults` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b; granted: PR #1581 (manager-scope docs-contracts): reads and writes the legend of his live project (`managerId` = him, not archived; his DRAFT / REJECTED too); defaults only for a subject in his read scope whose role he may read; a project outside his scope is 404 `PROJECT_NOT_FOUND`, like a missing one (fix round 1, S8-1 / S8-6) (`legends.manager-scope.rbac.integration.spec.ts`, `legends.manager.service.spec.ts`)
- [x] `loadProject` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b; granted: PR #1581 (manager-scope docs-contracts): reads and writes the legend of his live project (`managerId` = him, not archived; his DRAFT / REJECTED too); defaults only for a subject in his read scope whose role he may read; a project outside his scope is 404 `PROJECT_NOT_FOUND`, like a missing one (fix round 1, S8-1 / S8-6) (`legends.manager-scope.rbac.integration.spec.ts`, `legends.manager.service.spec.ts`)

#### `apps/api/src/notifications/notifications.controller.ts`

- [x] `delete` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: self endpoint: answers his own rows only; another user's notification / approval is neither read, changed nor deleted (`notifications.manager-deny.rbac.integration.spec.ts`); grant: PR 2; granted: PR #1530 (self endpoint)
- [x] `getPreferences` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: self endpoint: answers his own rows only; another user's notification / approval is neither read, changed nor deleted (`notifications.manager-deny.rbac.integration.spec.ts`); grant: PR 2; granted: PR #1530 (self endpoint)
- [x] `list` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: self endpoint: answers his own rows only; another user's notification / approval is neither read, changed nor deleted (`notifications.manager-deny.rbac.integration.spec.ts`); grant: PR 2; granted: PR #1530 (self endpoint)
- [x] `markAllRead` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: self endpoint: answers his own rows only; another user's notification / approval is neither read, changed nor deleted (`notifications.manager-deny.rbac.integration.spec.ts`); grant: PR 2; granted: PR #1530 (self endpoint)
- [x] `markRead` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: self endpoint: answers his own rows only; another user's notification / approval is neither read, changed nor deleted (`notifications.manager-deny.rbac.integration.spec.ts`); grant: PR 2; granted: PR #1530 (self endpoint)
- [x] `updatePreferences` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: self endpoint: answers his own rows only; another user's notification / approval is neither read, changed nor deleted (`notifications.manager-deny.rbac.integration.spec.ts`); grant: PR 2; granted: PR #1530 (self endpoint)

#### `apps/api/src/onboarding/onboarding.controller.ts`

- [x] `status` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused (403/404, never the onboarding block, never the other user's row) on real SENIOR rows the ADMIN control reaches; self endpoints answer his own rows only (`documents.manager-deny.rbac.integration.spec.ts`); grant: PR 2; granted: PR #1530 (self endpoint); PR #1581 (manager-scope docs-contracts): nothing to widen: self endpoint (his own onboarding status); AC 4 contract writes are the employee-contracts rows above

#### `apps/api/src/onboarding/onboarding.service.ts`

- [x] `getStatus` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing MANAGER (`documents.manager-deny.rbac.integration.spec.ts`; finance sweep for the transactions importer): he sees his own rows only, another user's row refused; grant: PR 2; granted: PR #1530 (self endpoint); PR #1581 (manager-scope docs-contracts): nothing to widen: self endpoint (his own onboarding status); AC 4 contract writes are the employee-contracts rows above

#### `apps/api/src/pending/pending.controller.ts`

- [x] `getPending` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: self endpoint: answers his own rows only; another user's notification / approval is neither read, changed nor deleted (`notifications.manager-deny.rbac.integration.spec.ts`); grant: PR 2; granted: PR #1530 (self endpoint)

#### `apps/api/src/pending/pending.service.ts`

- [x] `proposedByMe` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: self endpoint: answers his own rows only; another user's notification / approval is neither read, changed nor deleted (`notifications.manager-deny.rbac.integration.spec.ts`); grant: PR 2; granted: PR #1530 (self endpoint)

#### `apps/api/src/projects/project-access.service.ts`

- [x] `assertAccess` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); tail: deny tail: `projects/project-access.service.ts:assertAccess`, ends in throw new ForbiddenException(); grant: PR 3; #1615 g3 (owner 2026-12-10, supersedes OQ-5): granted: PR #1623 — archived visibility: his archived project opens read-only; writes on archived stay refused for every role; another manager's archived project stays refused (`projects/manager-archive.rbac.integration.spec.ts`)
- [x] `user` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); tail: deny tail: `projects/project-access.service.ts:user`, assertHrCanManageProject: every caller first throws for role not ADMIN/HR; grant: PR 3; granted: PR #1551

#### `apps/api/src/projects/project-archive.service.ts`

- [x] `archive` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3; #1615 g3 (owner 2026-12-10, supersedes OQ-5): granted: PR #1623 — MANAGER: own project (403 `MANAGER_PROJECT_OUT_OF_SCOPE`), cascade in scope (403 `MANAGER_ARCHIVE_OUT_OF_SCOPE`), project row locked `FOR UPDATE` (`projects/manager-archive.rbac.integration.spec.ts`)
- [x] `eq` — db-role — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); tail: data role: `projects/project-archive.service.ts:eq` tests a target or row role, not the caller's; grant: PR 3; granted: PR #1623
- [x] `getArchiveImpact` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3; #1615 g3 (owner 2026-12-10, supersedes OQ-5): granted: PR #1623 — MANAGER: own project only (`projects/manager-archive.rbac.integration.spec.ts`)
- [x] `unarchive` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3; #1615 g3 (owner 2026-12-10, supersedes OQ-5): granted: PR #1623 — MANAGER: own project; the senior pair unarchive runs only when every active team of the senior is his (`assertUnarchiveCascadeInScope`) (`projects/manager-archive.rbac.integration.spec.ts`)

#### `apps/api/src/projects/project-interview-seed.service.ts`

- [x] `u` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: a MANAGER teammate is not seated as an interviewer; only the HR is (`apps/api/src/projects/project-interview-seed.service.unit.spec.ts`); tail: data role: `projects/project-interview-seed.service.ts:u` tests a target or row role, not the caller's; grant: PR 3; granted: PR #1580

#### `apps/api/src/projects/project-map.util.ts`

- [x] `(module scope)` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3; #1622 (`mapProjectToDto`): `managerId` in the DTO for ADMIN viewers only, every other role reads `null`; granted: PR #1551
- [x] `isJuniorMember` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); tail: deny tail: `projects/project-map.util.ts:isJuniorMember`, mapper; reached only after projects findAll (filtered = []) / assertAccess throw; grant: PR 3; granted: PR #1551
- [x] `pendingApproverIdsByProjectId` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); tail: deny tail: `projects/project-map.util.ts:pendingApproverIdsByProjectId`, mapper; reached only after projects findAll (filtered = []) / assertAccess throw; grant: PR 3; granted: PR #1551

#### `apps/api/src/projects/project-members.service.ts`

- [x] `addMember` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3; granted: PR #1551
- [x] `isNull` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); tail: data role: `projects/project-members.service.ts:isNull`, target role JUNIOR; grant: PR 3; granted: PR #1551
- [x] `removeMember` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3; granted: PR #1551

#### `apps/api/src/projects/project-members.util.ts`

- [x] `assertCanAddMember` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); tail: data role: `projects/project-members.util.ts:assertCanAddMember`, target allow-list JUNIOR/HR throws; grant: PR 3; granted: PR #1551
- [x] `assertCanRemoveMember` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); tail: data role: `projects/project-members.util.ts:assertCanRemoveMember`, target role HR; grant: PR 3; granted: PR #1551
- [x] `assertNoActiveJunior` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); tail: data role: `projects/project-members.util.ts:assertNoActiveJunior` tests a target or row role, not the caller's; grant: PR 3; granted: PR #1551

#### `apps/api/src/projects/project-read.service.ts`

- [x] `project` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); tail: deny tail: `projects/project-read.service.ts:project`, findOne goes through assertAccess (throw tail); grant: PR 3; granted: PR #1551

#### `apps/api/src/projects/project-scoped-read.service.ts`

- [x] `eq` — db-role — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); tail: data role: `projects/project-scoped-read.service.ts:eq` tests a target or row role, not the caller's; grant: PR 3 (not granted as of 3dd8b6a3e)
- [x] `findDropOwnProjects` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); tail: deny tail: `projects/project-scoped-read.service.ts:findDropOwnProjects`, role !== DROP throws; grant: PR 3 (not granted as of 3dd8b6a3e)
- [x] `project` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); tail: deny tail: `projects/project-scoped-read.service.ts:project`, !isAdmin && !isActiveJunior && !isTeamHr throws; grant: PR 3 (not granted as of 3dd8b6a3e)

#### `apps/api/src/projects/project-share-change.service.ts`

- [x] `cancelSeniorShareChange` — admin-cmp — **ADMIN or MANAGER-in-scope** — a MANAGER cancels a pending senior-share proposal only on his own live project (`assertManagerMayCancel`: missing project 404 `PROJECT_NOT_FOUND`, his archived project 400 `PROJECT_ALREADY_ARCHIVED`, any other project 403 `MANAGER_PROJECT_OUT_OF_SCOPE`), never on a project where he is the senior (403 `MANAGER_OWN_SENIOR_SHARE_FORBIDDEN`, owner OQ-4); any other non-ADMIN role gets 403 (`project-share-change.manager-cancel.unit.spec.ts`; `projects.manager-writes.rbac.integration.spec.ts` "cancel: his live project 201, proposal gone; foreign 403 and his archived 400, kept"); class changed from ADMIN only in the #1631 fix round (SR-H-1); grant: PR 3; granted: PR #1559

#### `apps/api/src/projects/project-team.util.ts`

- [x] `drop` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); tail: deny tail: `projects/project-team.util.ts:drop`, mapper; reached only after assertAccess throw; grant: PR 3; granted: PR #1551
- [x] `hrs` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); tail: deny tail: `projects/project-team.util.ts:hrs`, mapper; reached only after assertAccess throw; grant: PR 3; granted: PR #1551
- [x] `teamRows` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3; granted: PR #1551

#### `apps/api/src/projects/project-update-data.util.ts`

- [x] `db` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); tail: data role: `projects/project-update-data.util.ts:db`, target role DROP; grant: PR 3; granted: PR #1559
- [x] `role` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3; granted: PR #1559

#### `apps/api/src/projects/project-visibility.util.ts`

- [x] `canSeePendingSeniorShare` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3 (not granted as of 3dd8b6a3e)

#### `apps/api/src/projects/projects.controller.ts`

- [x] `addMember` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3; granted: PR #1551
- [x] `approveDraft` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3 (not granted as of 3dd8b6a3e)
- [x] `approveSeniorShareChange` — no-roles (guard no-op: service must check) — **ADMIN only** — no role gate: only the invited approver of the proposal may act, whatever his role, and never under impersonation (403); any other caller, MANAGER included, reaches no proposal. On this projects side a MANAGER who is the project senior is refused 403 `MANAGER_OWN_SENIOR_SHARE_FORBIDDEN` (owner OQ-4, `ProjectShareChangeService.assertNotManagersOwnShare`), and a MANAGER approving on a manager-owned project gets 400 `PROJECT_MANAGER_OWNED_SENIOR_SHARE_FORBIDDEN` (owner decision 2026-12-03) (`project-share-change.manager-cancel.unit.spec.ts` "approve / reject — owner OQ-4"; `projects.manager-deny.rbac.integration.spec.ts` sweep); the class means no MANAGER grant, not an ADMIN gate (#1631 fix round, SR-L-1); grant: none
- [x] `archive` — @Roles('ADMIN', 'MANAGER') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3; #1615 g3 (owner 2026-12-10, supersedes OQ-5): granted: PR #1623 — `DELETE /projects/:id`; `ProjectArchiveService` scopes a MANAGER to `projects.managerId = me` with the whole cascade in his scope (`projects/manager-archive.rbac.integration.spec.ts`)
- [x] `archiveImpact` — @Roles('ADMIN', 'MANAGER') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3; #1615 g3 (owner 2026-12-10, supersedes OQ-5): granted: PR #1623 — `GET /projects/:id/archive-impact`, his own project only (`projects/manager-archive.rbac.integration.spec.ts`)
- [x] `auditLog` — @Roles('ADMIN'); admin-cmp — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `cancelSeniorShareChange` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — no `@Roles`: the service body gates (`ProjectShareChangeService.cancelSeniorShareChange`); a MANAGER cancels a pending senior-share proposal only on his own live project (`assertManagerMayCancel`: missing project 404 `PROJECT_NOT_FOUND`, his archived project 400 `PROJECT_ALREADY_ARCHIVED`, any other project 403 `MANAGER_PROJECT_OUT_OF_SCOPE`), never on a project where he is the senior (403 `MANAGER_OWN_SENIOR_SHARE_FORBIDDEN`, owner OQ-4); any other non-ADMIN role gets 403 (`project-share-change.manager-cancel.unit.spec.ts`; `projects.manager-writes.rbac.integration.spec.ts` "cancel: his live project 201, proposal gone; foreign 403 and his archived 400, kept"); class changed from ADMIN only in the #1631 fix round (SR-H-1); grant: PR 3; granted: PR #1559
- [x] `create` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3; granted: PR #1551
- [x] `findAll` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER list is `[]` while ADMIN sees the seeded project (`projects.manager-deny.rbac.integration.spec.ts`); grant: PR 3; granted: PR #1551
- [x] `findDropOwnProjects` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3 (not granted as of 3dd8b6a3e)
- [x] `findOne` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3; granted: PR #1551
- [x] `getHrContact` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3 (not granted as of 3dd8b6a3e)
- [x] `rejectDraft` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3 (not granted as of 3dd8b6a3e)
- [x] `rejectSeniorShareChange` — no-roles (guard no-op: service must check) — **ADMIN only** — no role gate: only the invited approver of the proposal may act, whatever his role, and never under impersonation (403); any other caller, MANAGER included, reaches no proposal. On this projects side a MANAGER who is the project senior is refused 403 `MANAGER_OWN_SENIOR_SHARE_FORBIDDEN` (owner OQ-4, `ProjectShareChangeService.assertNotManagersOwnShare`) (`project-share-change.manager-cancel.unit.spec.ts` "approve / reject — owner OQ-4"; `projects.manager-deny.rbac.integration.spec.ts` sweep); the class means no MANAGER grant, not an ADMIN gate (#1631 fix round, SR-L-1); grant: none
- [x] `removeMember` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3; granted: PR #1551
- [x] `unarchive` — @Roles('ADMIN', 'MANAGER') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3; #1615 g3 (owner 2026-12-10, supersedes OQ-5): granted: PR #1623 — `POST /projects/:id/unarchive`; the senior/team cascade must stay in his scope (`projects/manager-archive.rbac.integration.spec.ts`)
- [x] `update` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3; granted: PR #1559

#### `apps/api/src/projects/projects.service.ts`

- [x] `assertFinanceFieldsAllowed` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3; granted: PR #1559
- [x] `eq` — db-role — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); tail: data role: `projects/projects.service.ts:eq` tests a target or row role, not the caller's; grant: PR 3; granted: PR #1551
- [x] `findAll` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); tail: deny tail: `projects/projects.service.ts:findAll`, else if role !== ADMIN: filtered = []; grant: PR 3; granted: PR #1551
- [x] `isNull` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); tail: deny tail: `projects/projects.service.ts:isNull`, `findAll` tail `else if (role !== 'ADMIN') filtered = []`; grant: PR 3; granted: PR #1551

#### `apps/api/src/resumes/resume-access.ts`

- [x] `(module scope)` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: every resume handler refuses MANAGER on a real senior with a resume row (`users.manager-deny.rbac.integration.spec.ts` sweep); tail: deny tail: `resumes/resume-access.ts:(module scope)`, canAccessResume ends in return false; grant: PR 3b; granted: PR #1580 (`resumes.manager-scope.rbac.integration.spec.ts` + `resumes.manager.unit.spec.ts`)
- [x] `mode` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: every resume handler refuses MANAGER on a real senior with a resume row (`users.manager-deny.rbac.integration.spec.ts` sweep); tail: deny tail: `resumes/resume-access.ts:mode`, canAccessResume ends in return false; grant: PR 3b; granted: PR #1580 (`resumes.manager-scope.rbac.integration.spec.ts` + `resumes.manager.unit.spec.ts`)

#### `apps/api/src/resumes/resumes.controller.ts`

- [x] `confirm` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused with the handler's 403 over HTTP on a real senior's id, bodies that pass Zod (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b; granted: PR #1580 (`resumes.manager-scope.rbac.integration.spec.ts` + `resumes.manager.unit.spec.ts`)
- [x] `editStaged` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused with the handler's 403 over HTTP on a real senior's id, bodies that pass Zod (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b; granted: PR #1580 (`resumes.manager-scope.rbac.integration.spec.ts` + `resumes.manager.unit.spec.ts`)
- [x] `get` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused with the handler's 403 over HTTP on a real senior's id, bodies that pass Zod (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b; granted: PR #1580 (`resumes.manager-scope.rbac.integration.spec.ts` + `resumes.manager.unit.spec.ts`)
- [x] `getPdf` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused with the handler's 403 over HTTP on a real senior's id, bodies that pass Zod (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b; granted: PR #1580 (`resumes.manager-scope.rbac.integration.spec.ts` + `resumes.manager.unit.spec.ts`)
- [x] `getSource` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused with the handler's 403 over HTTP on a real senior's id, bodies that pass Zod (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b; granted: PR #1580 (`resumes.manager-scope.rbac.integration.spec.ts` + `resumes.manager.unit.spec.ts`)
- [x] `getStagedPdf` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: real staged row: MANAGER gets the hiding 404, ADMIN gets past it (`users.manager-deny.rbac.integration.spec.ts`); grant: PR 3b; granted: PR #1580 (`resumes.manager-scope.rbac.integration.spec.ts` + `resumes.manager.unit.spec.ts`)
- [x] `ingestText` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused with the handler's 403 over HTTP on a real senior's id, bodies that pass Zod (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b; granted: PR #1580 (`resumes.manager-scope.rbac.integration.spec.ts` + `resumes.manager.unit.spec.ts`)
- [x] `regenerateStaged` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused with the handler's 403 over HTTP on a real senior's id, bodies that pass Zod (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b; granted: PR #1580 (`resumes.manager-scope.rbac.integration.spec.ts` + `resumes.manager.unit.spec.ts`)
- [x] `remove` — no-roles (guard no-op: service must check) — **ADMIN / HR only** — PR 2: MANAGER refused with the handler's 403 over HTTP on a real senior's id, bodies that pass Zod (`users.manager-deny.rbac.integration.spec.ts` sweep); kept refused: PR #1580 review round 1 (CR-H-1) — erasing a resume (row and stored files) is a hard delete like an application delete, so a MANAGER gets `403 FORBIDDEN_INSUFFICIENT_ROLE` on his own senior too, before any lookup (`resumes.manager-scope.rbac.integration.spec.ts` + `resumes.manager.unit.spec.ts`); grant: PR 3b; not granted: owner decision 2026-11-27 (PR #1580, Q-E as applied by its code review CR-H-1): a candidate-file hard delete stays ADMIN / HR, and erasing a resume is one
- [x] `submit` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused with the handler's 403 over HTTP on a real senior's id, bodies that pass Zod (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b; granted: PR #1580 (`resumes.manager-scope.rbac.integration.spec.ts` + `resumes.manager.unit.spec.ts`)
- [x] `update` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused with the handler's 403 over HTTP on a real senior's id, bodies that pass Zod (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b; granted: PR #1580 (`resumes.manager-scope.rbac.integration.spec.ts` + `resumes.manager.unit.spec.ts`)
- [x] `updateFacts` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused with the handler's 403 over HTTP on a real senior's id, bodies that pass Zod (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b; granted: PR #1580 (`resumes.manager-scope.rbac.integration.spec.ts` + `resumes.manager.unit.spec.ts`)
- [x] `updateHeader` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused with the handler's 403 over HTTP on a real senior's id, bodies that pass Zod (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b; granted: PR #1580 (`resumes.manager-scope.rbac.integration.spec.ts` + `resumes.manager.unit.spec.ts`)
- [x] `updateLayout` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused with the handler's 403 over HTTP on a real senior's id, bodies that pass Zod (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b; granted: PR #1580 (`resumes.manager-scope.rbac.integration.spec.ts` + `resumes.manager.unit.spec.ts`)
- [x] `updateTemplate` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused with the handler's 403 over HTTP on a real senior's id, bodies that pass Zod (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b; granted: PR #1580 (`resumes.manager-scope.rbac.integration.spec.ts` + `resumes.manager.unit.spec.ts`)
- [x] `uploadSource` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused with the handler's 403 over HTTP on a real senior's id, bodies that pass Zod (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b; granted: PR #1580 (`resumes.manager-scope.rbac.integration.spec.ts` + `resumes.manager.unit.spec.ts`)

#### `apps/api/src/resumes/resumes.service.ts`

- [x] `where` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by users handlers the sweep shows refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`); tail: data role: `resumes/resumes.service.ts:where` tests a target or row role, not the caller's; grant: PR 3b; granted: PR #1580 (`resumes.manager-scope.rbac.integration.spec.ts` + `resumes.manager.unit.spec.ts`)

#### `apps/api/src/tailored-resumes/tailored-resumes.controller.ts`

- [x] `detail` — @Roles('ADMIN', 'HR', 'MANAGER') — **ADMIN or MANAGER-in-scope** — granted: PR #1621 (#1615 group 1): scoped by the job queue scope to the live teams he manages (`teams.manager_id`); another manager's card, senior, team or variant is the uniform 404 `JOB_OPPORTUNITY_NOT_FOUND` (`tailored-resumes.manager-scope.rbac.integration.spec.ts`; `tailored-resumes.controller.spec.ts`). History: refused to MANAGER by `RolesGuard` in PR 2; grant planned in PR 3b (plan Q-E: tailored resumes)
- [x] `edit` — @Roles('ADMIN', 'HR', 'MANAGER') — **ADMIN or MANAGER-in-scope** — granted: PR #1621 (#1615 group 1): scoped by the job queue scope to the live teams he manages (`teams.manager_id`); another manager's card, senior, team or variant is the uniform 404 `JOB_OPPORTUNITY_NOT_FOUND`; the write locks his team tie in its transaction (`JobQueueScopeService.lockActor`) before the senior check, so a tie lost concurrently is the same 404 (`tailored-resumes.manager-scope.rbac.integration.spec.ts`; `tailored-resumes.controller.spec.ts`). History: refused to MANAGER by `RolesGuard` in PR 2; grant planned in PR 3b (plan Q-E: tailored resumes)
- [x] `generate` — @Roles('ADMIN', 'HR', 'MANAGER') — **ADMIN or MANAGER-in-scope** — granted: PR #1621 (#1615 group 1): scoped by the job queue scope to the live teams he manages (`teams.manager_id`); another manager's card, senior, team or variant is the uniform 404 `JOB_OPPORTUNITY_NOT_FOUND`; the write locks his team tie in its transaction (`JobQueueScopeService.lockActor`) before the senior check, so a tie lost concurrently is the same 404 (`tailored-resumes.manager-scope.rbac.integration.spec.ts`; `tailored-resumes.controller.spec.ts`). History: refused to MANAGER by `RolesGuard` in PR 2; grant planned in PR 3b (plan Q-E: tailored resumes)
- [x] `list` — @Roles('ADMIN', 'HR', 'MANAGER') — **ADMIN or MANAGER-in-scope** — granted: PR #1621 (#1615 group 1): scoped by the job queue scope to the live teams he manages (`teams.manager_id`); another manager's card, senior, team or variant is the uniform 404 `JOB_OPPORTUNITY_NOT_FOUND` (`tailored-resumes.manager-scope.rbac.integration.spec.ts`; `tailored-resumes.controller.spec.ts`). History: refused to MANAGER by `RolesGuard` in PR 2; grant planned in PR 3b (plan Q-E: tailored resumes)
- [x] `pdf` — @Roles('ADMIN', 'HR', 'MANAGER') — **ADMIN or MANAGER-in-scope** — granted: PR #1621 (#1615 group 1): scoped by the job queue scope to the live teams he manages (`teams.manager_id`); another manager's card, senior, team or variant is the uniform 404 `JOB_OPPORTUNITY_NOT_FOUND` (`tailored-resumes.manager-scope.rbac.integration.spec.ts`; `tailored-resumes.controller.spec.ts`). History: refused to MANAGER by `RolesGuard` in PR 2; grant planned in PR 3b (plan Q-E: tailored resumes)

#### `apps/api/src/teams/team-access.util.ts`

- [x] `allProjects` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: membership returns only for `MEMBER_ROLES`, a MANAGER member falls to the final throw (`teams.drop.spec.ts`); tail: deny tail: `teams/team-access.util.ts:allProjects`, assertAccess ends in throw (MEMBER_ROLES allow-list); grant: PR 3; granted: PR #1551
- [x] `isHrOfTeam` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); tail: data role: `teams/team-access.util.ts:isHrOfTeam` tests a target or row role, not the caller's; grant: PR 3; granted: PR #1559

#### `apps/api/src/teams/team-archive.util.ts`

- [x] `and` — db-role; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); tail: data role: `teams/team-archive.util.ts:and` tests a target or row role, not the caller's; grant: PR 3; granted: PR #1623
- [x] `archiveTeam` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); tail: deny tail: `teams/team-archive.util.ts:archiveTeam`, role !== ADMIN throws; grant: PR 3; #1615 g3 (owner 2026-12-10, supersedes OQ-5): granted: PR #1623 — MANAGER: own team (403 `MANAGER_TEAM_OUT_OF_SCOPE`), cascade in scope (`projects/manager-archive.rbac.integration.spec.ts`)
- [x] `currentUser` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3; granted: PR #1623

#### `apps/api/src/teams/team-mapping.util.ts`

- [x] `currentUser` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); tail: fixed in review round 1: `teams/team-mapping.util.ts:currentUser`, roster ROSTER_ROLES allow-list SENIOR/HR/DROP (team-mapping.util.spec.ts roster allow-list; users.manager-deny SR-L-2 team card); grant: PR 3; granted: PR #1551
- [x] `filteredJuniorMembers` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); tail: fixed in review round 1: `teams/team-mapping.util.ts:filteredJuniorMembers`, roster ROSTER_ROLES allow-list SENIOR/HR/DROP (team-mapping.util.spec.ts roster allow-list; users.manager-deny SR-L-2 team card); grant: PR 3; granted: PR #1551
- [x] `juniorMembers` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); tail: fixed in review round 1: `teams/team-mapping.util.ts:juniorMembers`, roster ROSTER_ROLES allow-list SENIOR/HR/DROP (team-mapping.util.spec.ts roster allow-list; users.manager-deny SR-L-2 team card); grant: PR 3; granted: PR #1551
- [x] `mapDropTeam` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); tail: fixed in review round 1: `teams/team-mapping.util.ts:mapDropTeam`, roster ROSTER_ROLES allow-list SENIOR/HR/DROP (team-mapping.util.spec.ts roster allow-list; users.manager-deny SR-L-2 team card); grant: PR 3; granted: PR #1551

#### `apps/api/src/teams/team-membership.util.ts`

- [x] `currentUser` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); tail: data role: `teams/team-membership.util.ts:currentUser`, removed member role HR; a MANAGER member is removed by ADMIN only (`TEAM_REMOVE_MANAGER_ADMIN_ONLY`, owner 2026-11-29, team-membership.util.spec.ts + team-manager-member.rbac.integration.spec.ts); grant: PR 3; granted: PR #1559

#### `apps/api/src/teams/team-notifications.util.ts`

- [x] `title` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); tail: data role: `teams/team-notifications.util.ts:title`, member role of recipients; a MANAGER member is skipped as a recipient (`TEAMMATE_ROLES`, team-notifications.util.spec.ts "an existing MANAGER member is not told who joined"), and an added MANAGER gets no `TEAM_MEMBER_ADDED` (CR3-M-1, "an added MANAGER is not told about the team he is refused"); grant: PR 3; granted: PR #1559

#### `apps/api/src/teams/teams.controller.ts`

- [x] `addMember` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3; granted: PR #1559
- [x] `archive` — @Roles('ADMIN', 'MANAGER') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3; #1615 g3 (owner 2026-12-10, supersedes OQ-5): granted: PR #1623 — `DELETE /teams/:id`; `teams.managerId = me`, the cascade in his scope (`projects/manager-archive.rbac.integration.spec.ts`)
- [x] `archiveImpact` — @Roles('ADMIN', 'MANAGER') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3; #1615 g3 (owner 2026-12-10, supersedes OQ-5): granted: PR #1623 — `GET /teams/:id/archive-impact`, his own team only (`projects/manager-archive.rbac.integration.spec.ts`)
- [x] `auditLog` — @Roles('ADMIN'); admin-cmp — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `create` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3; granted: PR #1559
- [x] `findAll` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: empty list over real HTTP, MANAGER seeded as an active member (`teams.manager-deny.rbac.integration.spec.ts`); grant: PR 3; granted: PR #1551
- [x] `findOne` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: 403 over real HTTP, MANAGER seeded as an active member (`teams.manager-deny.rbac.integration.spec.ts`); grant: PR 3; granted: PR #1551
- [x] `removeMember` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3; granted: PR #1559
- [x] `rotateSenior` — @Roles('ADMIN', 'HR', 'MANAGER') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); granted: PR #1620 — a live DROP team he manages, to a senior exclusively his, both checked on rows locked user-then-team (`teams.manager-rotate-senior.rbac.integration.spec.ts`, `teams.drop.spec.ts`)
- [x] `unarchive` — @Roles('ADMIN', 'MANAGER') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3; #1615 g3 (owner 2026-12-10, supersedes OQ-5): granted: PR #1623 — `POST /teams/:id/unarchive`, his own team; a DROP team keeps its 404 (PR #1559 SR-R4-L-2) (`projects/manager-archive.rbac.integration.spec.ts`)
- [x] `update` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3; granted: PR #1559

#### `apps/api/src/teams/teams.service.ts`

- [x] `and` — db-role — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); tail: data role: `teams/teams.service.ts:and` tests a target or row role, not the caller's; grant: PR 3; granted: PR #1620, PR #1623
- [x] `create` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3; granted: PR #1559
- [x] `currentUser` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: explicit MANAGER deny via `assertAccess` (`teams.drop.spec.ts`); tail: deny tail: `teams/teams.service.ts:currentUser`, role !== HR throws; granted: PR #1620 — `rotateSenior` admits a MANAGER through `assertManagerStillMayAdd` before this tail (`teams.drop.spec.ts`)
- [x] `findAll` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: a MANAGER takes the final `filtered = []` branch (`teams.drop.spec.ts`, MANAGER seeded as member); tail: deny tail: `teams/teams.service.ts:findAll`, deny tail added in round 1 (teams.drop.spec.ts exhaustive); grant: PR 3; granted: PR #1551

#### `apps/api/src/telemetry/telemetry.controller.ts`

- [x] `reportError` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: public intake: the MANAGER call is accepted (204) and returns no data (`notifications.manager-deny.rbac.integration.spec.ts`); grant: none
- [x] `reportEvents` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: public intake: the MANAGER call is accepted (204) and returns no data (`notifications.manager-deny.rbac.integration.spec.ts`); grant: none

#### `apps/api/src/test/create-user-harness.ts`

- [x] `baseInput` — role-branch — **ADMIN only (default-deny)** — PR 2: no product role branch: a test helper whose default role is JUNIOR; it grants nothing at runtime; tail: data role: `test/create-user-harness.ts:baseInput`, test harness, not product code; grant: none

#### `apps/api/src/tos/tos.controller.ts`

- [x] `accept` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: MANAGER refused (403/404, never the onboarding block, never the other user's row) on real SENIOR rows the ADMIN control reaches; self endpoints answer his own rows only (`documents.manager-deny.rbac.integration.spec.ts`); grant: none
- [x] `current` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: MANAGER refused (403/404, never the onboarding block, never the other user's row) on real SENIOR rows the ADMIN control reaches; self endpoints answer his own rows only (`documents.manager-deny.rbac.integration.spec.ts`); grant: none
- [x] `list` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `previewPdf` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `publish` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none

#### `apps/api/src/users/admin-user-update.service.ts`

- [x] `assertAssignableRoleOnChange` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by users handlers the sweep shows refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`); tail: data role: `users/admin-user-update.service.ts:assertAssignableRoleOnChange`, effective target role SENIOR checks; MANAGER change locked by MANAGER_ROLE_CHANGE_FORBIDDEN; grant: PR 3; granted: PR #1559
- [x] `assertSeniorOnlyRoles` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by users handlers the sweep shows refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`); tail: data role: `users/admin-user-update.service.ts:assertSeniorOnlyRoles` tests a target or row role, not the caller's; grant: PR 3; granted: PR #1559
- [x] `assertSeniorRoleFloor` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by users handlers the sweep shows refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`); tail: data role: `users/admin-user-update.service.ts:assertSeniorRoleFloor` tests a target or row role, not the caller's; grant: PR 3; granted: PR #1559

#### `apps/api/src/users/drop-creation.service.ts`

- [x] `actor` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only by users handlers the sweep shows refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`); grant: PR 3; granted: PR #1559

#### `apps/api/src/users/profile-view.util.ts`

- [x] `filteredUser` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: a real senior's profile 403 for MANAGER, own profile 200 (`users.manager-deny.rbac.integration.spec.ts`); tail: data role: `users/profile-view.util.ts:filteredUser` tests a target or row role, not the caller's; grant: PR 3; granted: PR #1551

#### `apps/api/src/users/rejoin-team.service.ts`

- [x] `rejoinTeam` — role-branch — **ADMIN only** — PR 2: reached only by users handlers the sweep shows refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`); tail: data role: `users/rejoin-team.service.ts:rejoinTeam`, target role !== SENIOR throws; grant: none

#### `apps/api/src/users/role-guards.util.ts`

- [x] `assertAssignableRole` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused as a change target (`role-guards.util.spec.ts`); tail: data role: `users/role-guards.util.ts:assertAssignableRole`, target role guards; MANAGER assignment throws MANAGER_ROLE_CHANGE_FORBIDDEN; grant: PR 3; granted: PR #1559
- [x] `assertSeniorOnlyRoles` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: target-role rules for every role, MANAGER included, in an exhaustive `Record<Role,…>` table (`role-guards.util.spec.ts`); reached only from user writes the MANAGER is refused (`users.manager-deny.rbac.integration.spec.ts` sweep); tail: data role: `users/role-guards.util.ts:assertSeniorOnlyRoles`, target role guards; MANAGER assignment throws MANAGER_ROLE_CHANGE_FORBIDDEN; grant: PR 3; granted: PR #1559
- [x] `assertSeniorRoleFloor` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: target-role rules for every role, MANAGER included, in an exhaustive `Record<Role,…>` table (`role-guards.util.spec.ts`); reached only from user writes the MANAGER is refused (`users.manager-deny.rbac.integration.spec.ts` sweep); tail: data role: `users/role-guards.util.ts:assertSeniorRoleFloor`, target role guards; MANAGER assignment throws MANAGER_ROLE_CHANGE_FORBIDDEN; grant: PR 3; granted: PR #1559
- [x] `currentRole` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: no change into or out of MANAGER (`role-guards.util.spec.ts`); tail: data role: `users/role-guards.util.ts:currentRole`, target role guards; MANAGER assignment throws MANAGER_ROLE_CHANGE_FORBIDDEN; grant: PR 3; granted: PR #1559
- [x] `requestedRole` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: no change into or out of MANAGER (`role-guards.util.spec.ts`); grant: PR 3; granted: PR #1559
- [x] `target` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: target-role rules for every role, MANAGER included, in an exhaustive `Record<Role,…>` table (`role-guards.util.spec.ts`); reached only from user writes the MANAGER is refused (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3; granted: PR #1559

#### `apps/api/src/users/salary.service.ts`

- [x] `set` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by users handlers the sweep shows refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`); tail: data role: `users/salary.service.ts:set` tests a target or row role, not the caller's; grant: PR 3; granted: PR #1559

#### `apps/api/src/users/senior-availability.controller.ts`

- [x] `get` — @Roles('ADMIN', 'SENIOR', 'MANAGER') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3; granted: PR #1619 (owner 2026-12-10 chat: read + write): a senior he reads (`getManagerScope`), else 403 (`senior-availability.manager-scope.rbac.integration.spec.ts` "read")
- [x] `set` — @Roles('ADMIN', 'SENIOR', 'MANAGER') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3; granted: PR #1619 (owner 2026-12-10 chat: read + write): only a senior exclusively his (`isExclusivelyMine`), else 403, row untouched (`senior-availability.manager-scope.rbac.integration.spec.ts` "write" + "two managers")

#### `apps/api/src/users/senior-availability.service.ts`

- [x] `authorize` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on a real senior's availability read and write (`users.manager-deny.rbac.integration.spec.ts` sweep); tail: deny tail: `users/senior-availability.service.ts:authorize`, viewer.role !== ADMIN throws; grant: PR 3; granted: PR #1619 (owner 2026-12-10 chat: read + write): a MANAGER branch (`authorizeManager`) reads a senior in `getManagerScope`, writes only `isExclusivelyMine`, every other MANAGER case 403 (`senior-availability.service.spec.ts` MANAGER block)

#### `apps/api/src/users/senior-share-change.service.ts`

- [x] `cancelSeniorShareChange` — admin-cmp — **ADMIN or MANAGER-in-scope** — a MANAGER cancels a pending senior-share proposal only for a user exclusively his (`assertManagerMayWriteUser`, else 403 `MANAGER_USER_NOT_EXCLUSIVE`); any other non-ADMIN role gets 403 `SHARE_CANCEL_ADMIN_ONLY` (`senior-share-change.manager-cancel.unit.spec.ts`; `users.manager-writes.rbac.integration.spec.ts` "senior share cancel: his senior 201, proposal gone; a shared or foreign senior 403, kept"); class changed from ADMIN only in the #1631 fix round (SR-H-1); grant: PR 3; granted: PR #1559

#### `apps/api/src/users/team-members-preview.service.ts`

- [x] `eq` — db-role — **ADMIN or MANAGER-in-scope** — PR 2: reached only by users handlers the sweep shows refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`); tail: deny tail: `users/team-members-preview.service.ts:eq`, only caller users.controller getUserTeam throws unless getViewPermissions gives the team tab (MANAGER never gets it); a MANAGER target matches no branch: empty seniorIds; a MANAGER member row is dropped from the roster (`TEAMMATE_ROLES`, `team-manager-member.rbac.integration.spec.ts`); grant: PR 3 (not granted as of 3dd8b6a3e)
- [x] `isNull` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by users handlers the sweep shows refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`); tail: deny tail: `users/team-members-preview.service.ts:isNull`, only caller users.controller getUserTeam throws unless getViewPermissions gives the team tab (MANAGER never gets it); a MANAGER target matches no branch: empty seniorIds; a MANAGER member row is dropped from the roster (`TEAMMATE_ROLES`, `team-manager-member.rbac.integration.spec.ts`); grant: PR 3 (not granted as of 3dd8b6a3e)
- [x] `ne` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by users handlers the sweep shows refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`); tail: deny tail: `users/team-members-preview.service.ts:ne`, only caller users.controller getUserTeam throws unless getViewPermissions gives the team tab (MANAGER never gets it); a MANAGER target matches no branch: empty seniorIds; a MANAGER member row is dropped from the roster (`TEAMMATE_ROLES`, `team-manager-member.rbac.integration.spec.ts`); grant: PR 3 (not granted as of 3dd8b6a3e)
- [x] `rows` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by users handlers the sweep shows refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`); tail: deny tail: `users/team-members-preview.service.ts:rows`, only caller users.controller getUserTeam throws unless getViewPermissions gives the team tab (MANAGER never gets it); a MANAGER target matches no branch: empty seniorIds; a MANAGER member row is dropped from the roster (`TEAMMATE_ROLES`, `team-manager-member.rbac.integration.spec.ts`); grant: PR 3 (not granted as of 3dd8b6a3e)
- [x] `seniorIds` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by users handlers the sweep shows refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`); tail: deny tail: `users/team-members-preview.service.ts:seniorIds`, only caller users.controller getUserTeam throws unless getViewPermissions gives the team tab (MANAGER never gets it); a MANAGER target matches no branch: empty seniorIds; a MANAGER member row is dropped from the roster (`TEAMMATE_ROLES`, `team-manager-member.rbac.integration.spec.ts`); grant: PR 3 (not granted as of 3dd8b6a3e)

#### `apps/api/src/users/team-reconcile.service.ts`

- [x] `activeMembers` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only from ADMIN user writes refused to the MANAGER over HTTP (`users.manager-deny.rbac.integration.spec.ts` sweep); tail: data role: `users/team-reconcile.service.ts:activeMembers` tests a target or row role, not the caller's; grant: PR 3; granted: PR #1559

#### `apps/api/src/users/user-archive.service.ts`

- [x] `actor` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by archive handlers the users and teams sweeps show refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`, `projects.manager-deny.rbac.integration.spec.ts`); tail: data role: `users/user-archive.service.ts:actor`, target must be DROP, else `METHOD_DROP_ONLY`; grant: PR 3; granted: PR #1559
- [x] `archive` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by archive handlers the users and teams sweeps show refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`, `projects.manager-deny.rbac.integration.spec.ts`); tail: data role: `users/user-archive.service.ts:archive`, target role branches; caller ADMIN only; grant: PR 3; granted: PR #1623
- [x] `getArchiveImpact` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by archive handlers the users and teams sweeps show refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`, `projects.manager-deny.rbac.integration.spec.ts`); tail: data role: `users/user-archive.service.ts:getArchiveImpact`, tests the target user's role; actor gated by `@Roles('ADMIN')`; grant: PR 3; #1615 g3 (owner 2026-12-10, supersedes OQ-5): granted: PR #1623 — MANAGER: the `DELETE /users/:id` rule; `pendingTransactions` counted from his snapshot only (`projects/manager-archive.rbac.integration.spec.ts`)
- [x] `ne` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by archive handlers the users and teams sweeps show refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`, `projects.manager-deny.rbac.integration.spec.ts`); tail: data role: `users/user-archive.service.ts:ne`, tests the target user's role (DROP impact); actor gated by `@Roles('ADMIN')`; grant: PR 3; granted: PR #1559
- [x] `unarchivePairTx` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by archive handlers the users and teams sweeps show refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`, `projects.manager-deny.rbac.integration.spec.ts`); tail: data role: `users/user-archive.service.ts:unarchivePairTx`, tests the archived user's role (target), actor gated by `@Roles('ADMIN')`; grant: none; #1615 g3 (owner 2026-12-10, supersedes OQ-5): granted: PR #1623 — now takes the actor; a MANAGER reaches it only through his own project / team unarchive with the cascade in scope (`projects/manager-archive.rbac.integration.spec.ts`)

#### `apps/api/src/users/user-creation.service.ts`

- [x] `assertSeniorOnlyRoles` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by users handlers the sweep shows refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`); tail: data role: `users/user-creation.service.ts:assertSeniorOnlyRoles` tests a target or row role, not the caller's; grant: PR 3; granted: PR #1551
- [x] `assertTeamStaff` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by users handlers the sweep shows refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`); tail: fixed in review round 1: `users/user-creation.service.ts:assertTeamStaff`, pre-gated by the createUser actor allow-list (create-user.actor-roles.unit.spec.ts); grant: PR 3; granted: PR #1551
- [x] `createUser` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by users handlers the sweep shows refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`); tail: fixed in review round 1: `users/user-creation.service.ts:createUser`, actor allow-list ADMIN/HR before the HR branches (create-user.actor-roles.unit.spec.ts); grant: PR 3; granted: PR #1551
- [x] `enrolledHrIds` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by users handlers the sweep shows refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`); tail: fixed in review round 1: `users/user-creation.service.ts:enrolledHrIds`, pre-gated by createUser actor allow-list (create-user.actor-roles.unit.spec.ts); grant: PR 3; granted: PR #1551
- [x] `locale` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by users handlers the sweep shows refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`); tail: data role: `users/user-creation.service.ts:locale` tests a target or row role, not the caller's; grant: PR 3; granted: PR #1551
- [x] `memberIds` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by users handlers the sweep shows refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`); tail: data role: `users/user-creation.service.ts:memberIds` tests a target or row role, not the caller's; grant: PR 3; granted: PR #1551

#### `apps/api/src/users/user-profile.service.ts`

- [x] `data` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: a real senior's profile 403 for MANAGER, own profile 200 (`users.manager-deny.rbac.integration.spec.ts`); grant: PR 3; granted: PR #1551

#### `apps/api/src/users/user-update.util.ts`

- [x] `set` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by users handlers the sweep shows refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`); tail: data role: `users/user-update.util.ts:set`, effectiveRole is the target's role (dropSharePercent written only for a DROP target); grant: PR 3; granted: PR #1559

#### `apps/api/src/users/user-write.util.ts`

- [x] `predicates` — db-role; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only from user writes refused to the MANAGER over HTTP (`users.manager-deny.rbac.integration.spec.ts` sweep: users, salary, senior-share approve/reject); tail: data role: `users/user-write.util.ts:predicates`, target role check, throws TECHNICAL_ROLES_SENIOR_ONLY; grant: PR 3; granted: PR #1559
- [x] `set` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only from user writes refused to the MANAGER over HTTP (`users.manager-deny.rbac.integration.spec.ts` sweep: users, salary, senior-share approve/reject); tail: data role: `users/user-write.util.ts:set` tests a target or row role, not the caller's; grant: PR 3; granted: PR #1559

#### `apps/api/src/users/users-access.service.ts`

- [x] `(module scope)` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: a real senior's profile 403 for MANAGER, own profile 200 (`users.manager-deny.rbac.integration.spec.ts`); tail: data role: `users/users-access.service.ts:(module scope)` tests a target or row role, not the caller's; grant: PR 3; granted: PR #1551
- [x] `fields` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER self flags pinned, salary / share flags false (`users-access.service.spec.ts`); tail: data role: `users/users-access.service.ts:fields` tests a target or row role, not the caller's; grant: PR 3; granted: PR #1551
- [x] `getViewPermissions` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: exhaustive `Record<Role, …>` test; MANAGER self = overview + requisites, any other target = no tabs (`users-access.service.spec.ts`); tail: deny tail: `users/users-access.service.ts:getViewPermissions`, tabs/actions start empty; an unnamed viewer role pushes nothing; resume needs tabs.length>0; grant: PR 3; granted: PR #1551
- [x] `isHrInTargetTeam` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: opens only SENIOR / DROP / HR / JUNIOR targets; any other target role (MANAGER) reaches its `return false` (deny tail, `UsersAccessService.isHrInTargetTeam`). An HR who shares an active team with the MANAGER is refused his profile with 403 while the SENIOR teammate in the same team opens (`users.manager-deny.rbac.integration.spec.ts` "an HR teammate of the MANAGER is refused his profile"); a real senior's profile 403 for MANAGER, own profile 200 (same spec); tail: data role: `users/users-access.service.ts:isHrInTargetTeam` tests a target or row role, not the caller's; grant: PR 3; granted: PR #1551
- [x] `isNull` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: a real senior's profile 403 for MANAGER, own profile 200 (`users.manager-deny.rbac.integration.spec.ts`); tail: data role: `users/users-access.service.ts:isNull` tests a target or row role, not the caller's; grant: PR 3; granted: PR #1551

#### `apps/api/src/users/users-list.util.ts`

- [x] `withActiveProjectFlag` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by users handlers the sweep shows refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`); tail: data role: `users/users-list.util.ts:withActiveProjectFlag` tests a target or row role, not the caller's; grant: PR 3; granted: PR #1551

#### `apps/api/src/users/users.controller.ts`

- [x] `approveSeniorShareChange` — no-roles (guard no-op: service must check) — **ADMIN only** — no role gate: only the invited approver (the senior whose share changes) may act, whatever his role, and never under impersonation (403 `SHARE_DECISION_IMPERSONATION`); a non-approver, MANAGER included, gets 404 `APPROVAL_NOT_FOUND_OR_CLOSED`, proposal and share untouched (`users.manager-deny.rbac.integration.spec.ts`); the class means no MANAGER grant, not an ADMIN gate (#1631 fix round, SR-L-1); grant: none
- [x] `archiveDrop` — @Roles('ADMIN') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3; granted: PR #1559
- [x] `archiveImpact` — @Roles('ADMIN', 'MANAGER') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3; #1615 g3 (owner 2026-12-10, supersedes OQ-5): granted: PR #1623 — `GET /users/:id/archive-impact` under the same rule as `DELETE /users/:id` (`assertManagerMayWriteUser` + `assertArchiveCascadeInScope`) (`projects/manager-archive.rbac.integration.spec.ts`)
- [x] `archiveUser` — @Roles('ADMIN') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3; granted: PR #1559
- [x] `cancelSeniorShareChange` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — no `@Roles`: the service body gates (`SeniorShareChangeService.cancelSeniorShareChange`); a MANAGER cancels a pending senior-share proposal only for a user exclusively his (`assertManagerMayWriteUser`, else 403 `MANAGER_USER_NOT_EXCLUSIVE`); any other non-ADMIN role gets 403 `SHARE_CANCEL_ADMIN_ONLY` (`senior-share-change.manager-cancel.unit.spec.ts`; `users.manager-writes.rbac.integration.spec.ts` "senior share cancel: his senior 201, proposal gone; a shared or foreign senior 403, kept"); class changed from ADMIN only in the #1631 fix round (SR-H-1); grant: PR 3; granted: PR #1559
- [x] `changePersonalEmail` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `changeRequisites` — @Roles('ADMIN'); admin-cmp — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `changeRole` — @Roles('ADMIN') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3; granted: PR #1559
- [x] `changeSalary` — @Roles('ADMIN') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3; granted: PR #1559
- [x] `createDrop` — @Roles('ADMIN') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3; granted: PR #1559
- [x] `createSeniorAsHr` — role-branch — **ADMIN only** — PR 2: MANAGER refused with the handler's 403 over HTTP on a real senior's id, bodies that pass Zod (`users.manager-deny.rbac.integration.spec.ts` sweep); tail: data role: `users/users.controller.ts:createSeniorAsHr`, requestedRole (target) must be SENIOR; grant: none
- [x] `createUser` — @Roles('ADMIN', 'HR'); admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); tail: data role: `users/users.controller.ts:createUser`, dto.role (target) check; actor gated by @Roles + service allow-list; grant: PR 3; granted: PR #1551
- [x] `findAll` — admin-cmp; no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused with the handler's 403 over HTTP on a real senior's id, bodies that pass Zod (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3; granted: PR #1551
- [x] `getAuditLog` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `getMe` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: self endpoint: 200 with his own row only (`users.manager-deny.rbac.integration.spec.ts`); grant: PR 2; granted: PR #1530 (self endpoint)
- [x] `getProfile` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: own profile 200; a real senior's profile 403, no field leaked (`users.manager-deny.rbac.integration.spec.ts`); grant: PR 2 (own profile) and PR 3 (another user's profile); granted: PR #1530 (own profile) and PR #1551 (a user in his read scope, `UsersAccessService.getViewPermissions`)
- [x] `getSalaryMeta` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: self endpoint: 200, no other user's data (`users.manager-deny.rbac.integration.spec.ts`); grant: PR 2; granted: PR #1530 (self endpoint)
- [x] `getUserTeam` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused with the handler's 403 over HTTP on a real senior's id, bodies that pass Zod (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3 (not granted as of 3dd8b6a3e)
- [x] `getUserTransactions` — @Roles('ADMIN'); admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 7a (money read scope); granted: PR #1601
- [x] `rejectSeniorShareChange` — no-roles (guard no-op: service must check) — **ADMIN only** — no role gate: only the invited approver (the senior whose share changes) may act, whatever his role, and never under impersonation (403 `SHARE_DECISION_IMPERSONATION`); a non-approver, MANAGER included, gets 404 `APPROVAL_NOT_FOUND_OR_CLOSED`, proposal and share untouched (`users.manager-deny.rbac.integration.spec.ts`); the class means no MANAGER grant, not an ADMIN gate (#1631 fix round, SR-L-1); grant: none
- [x] `rejoinTeam` — no-roles (guard no-op: service must check); role-branch — **ADMIN only** — PR 2: MANAGER refused with the handler's 403 over HTTP on a real senior's id, bodies that pass Zod (`users.manager-deny.rbac.integration.spec.ts` sweep); tail: deny tail: `users/users.controller.ts:rejoinTeam`, currentUser.role !== SENIOR -> throw REJOIN_TEAM_SENIOR_ONLY; grant: none
- [x] `resendPersonalEmailInvite` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `setNote` — @Roles('ADMIN') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3; granted: PR #1559
- [x] `unarchiveUser` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `updateMe` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: self endpoint: writes his own row; an injected other id is ignored, the other row untouched (`users.manager-deny.rbac.integration.spec.ts`); grant: PR 2; granted: PR #1530 (self endpoint)
- [x] `updateMeRequisites` — admin-cmp; no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: self endpoint: writes his own row; an injected other id is ignored, the other row untouched (`users.manager-deny.rbac.integration.spec.ts`); grant: PR 2; granted: PR #1530 (self endpoint)
- [x] `updateUser` — @Roles('ADMIN') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3; granted: PR #1559

#### `apps/api/src/users/users.service.ts`

- [x] `assertAdminTargetEditableForRoleChange` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only from `changeRole`, refused to the MANAGER over HTTP (`users.manager-deny.rbac.integration.spec.ts` sweep); per-role rules in `role-guards.util.spec.ts`; tail: data role: `users/users.service.ts:assertAdminTargetEditableForRoleChange`, tests the target's stored role (an ADMIN target is frozen), not the caller's; grant: PR 3; granted: PR #1559
- [x] `findAll` — db-role — **ADMIN or MANAGER-in-scope** — PR 2: reached only by users handlers the sweep shows refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`); tail: data role: `users/users.service.ts:findAll` tests a target or row role, not the caller's; grant: PR 3; granted: PR #1551
- [x] `rolesGuarded` — db-role — **ADMIN or MANAGER-in-scope** — PR 2: reached only from ADMIN user writes refused to the MANAGER over HTTP (`users.manager-deny.rbac.integration.spec.ts` sweep); per-role rules in `role-guards.util.spec.ts`; tail: data role: `users/users.service.ts:rolesGuarded` tests a target or row role, not the caller's; grant: PR 3 (not granted as of 3dd8b6a3e)

#### `apps/api/src/vacancies/applications.service.ts`

- [x] `actor` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER is refused the resume URL with 403 `ADMIN_HR_ONLY` and the preview with the uniform 404, like SENIOR (`apps/api/src/vacancies/applications.service.spec.ts`); grant: PR 3b; granted: PR #1580 (`vacancies.manager-scope.rbac.integration.spec.ts` + `vacancies.manager.unit.spec.ts`)
- [x] `assertAdminOrHr` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing the MANAGER with RolesGuard 403 before the body (`interviews.manager-deny.rbac.integration.spec.ts` sweep); resume preview: MANAGER gets the hiding 404 `APPLICATION_NOT_FOUND` on a real application while the ADMIN control gets 200 on the same row (`interviews.manager-deny.rbac.integration.spec.ts`); grant: PR 3b; granted: PR #1580 (`vacancies.manager-scope.rbac.integration.spec.ts` + `vacancies.manager.unit.spec.ts`)
- [x] `notifyAdminsAndHr` — db-role; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: an application notifies ADMIN and HR only: a seeded MANAGER gets no notification (`apps/api/src/vacancies/vacancies.integration.spec.ts` apply happy path); tail: data role: `vacancies/applications.service.ts:notifyAdminsAndHr` tests a target or row role, not the caller's; grant: PR 3b; kept restrictive: PR #1580, a public application notifies ADMIN / HR only, no MANAGER fan-out (not granted as of 3dd8b6a3e)

#### `apps/api/src/vacancies/vacancies.controller.ts`

- [x] `create` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b; granted: PR #1580 (`vacancies.manager-scope.rbac.integration.spec.ts` + `vacancies.manager.unit.spec.ts`)
- [x] `getResumePreviewUrl` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER gets the hiding 404 `APPLICATION_NOT_FOUND` on a real application while the ADMIN control gets 200 on the same row (`interviews.manager-deny.rbac.integration.spec.ts`); grant: PR 3b; granted: PR #1580 (`vacancies.manager-scope.rbac.integration.spec.ts` + `vacancies.manager.unit.spec.ts`)
- [x] `getResumeUrl` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b; granted: PR #1580 (`vacancies.manager-scope.rbac.integration.spec.ts` + `vacancies.manager.unit.spec.ts`)
- [x] `list` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b; granted: PR #1580 (`vacancies.manager-scope.rbac.integration.spec.ts` + `vacancies.manager.unit.spec.ts`)
- [x] `listApplications` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b; granted: PR #1580 (`vacancies.manager-scope.rbac.integration.spec.ts` + `vacancies.manager.unit.spec.ts`)
- [x] `remove` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b; granted: PR #1580 (`vacancies.manager-scope.rbac.integration.spec.ts` + `vacancies.manager.unit.spec.ts`)
- [x] `removeApplication` — @Roles('ADMIN', 'HR') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b; kept refused: PR #1580, a candidate-file hard-delete stays ADMIN / HR (Q-E) (`vacancies.manager-scope.rbac.integration.spec.ts` 403 + `interviews.manager-deny.rbac.integration.spec.ts` sweep); not granted: owner decision 2026-11-27 (PR #1580): a candidate-file hard-delete stays ADMIN / HR (Q-E)
- [x] `update` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b; granted: PR #1580 (`vacancies.manager-scope.rbac.integration.spec.ts` + `vacancies.manager.unit.spec.ts`)
- [x] `updateApplication` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b; granted: PR #1580 (`vacancies.manager-scope.rbac.integration.spec.ts` + `vacancies.manager.unit.spec.ts`)

#### `apps/api/src/vacancies/vacancies.service.ts`

- [x] `assertAdminOrHr` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing the MANAGER with RolesGuard 403 before the body (`interviews.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b; granted: PR #1580 (`vacancies.manager-scope.rbac.integration.spec.ts` + `vacancies.manager.unit.spec.ts`)

#### `apps/api/src/zod-exception.filter.ts`

- [x] `FINANCE_CRITICAL_PREFIXES` — admin-cmp — **ADMIN only** — PR 2: a MANAGER on a finance route gets the generic validation message (`apps/api/src/zod-exception.filter.spec.ts` it.each); grant: none

#### `apps/web/app/components/archive/UserArchiveImpact.tsx`

- [x] `renderBody` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER gets his own warning, no cascade text (`apps/web/app/components/archive/__tests__/UserArchiveImpact.test.tsx` `archive-warning-manager`); tail: definition: `components/archive/UserArchiveImpact.tsx:renderBody` is a role set / enum / type, no caller decision; grant: PR 3; granted: PR #1623
- [x] `value` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: same test: the MANAGER body names no SENIOR / JUNIOR / DROP / ADMIN / MANAGER cascade (`UserArchiveImpact.test.tsx`); tail: definition: `components/archive/UserArchiveImpact.tsx:value` is a role set / enum / type, no caller decision; grant: PR 3; granted: PR #1623

#### `apps/web/app/components/crm/nav-sidebar.tsx`

- [x] `NavSidebar` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER sees only /pending and /profile (`apps/web/app/components/crm/__tests__/nav-sidebar.test.tsx` "MANAGER sees only his self routes"); tail: web `components/crm/nav-sidebar.tsx:NavSidebar`: the evidence above is the deny (route map + redirect + backend 403 for a page outside his map, or a render with role MANAGER for a page he reaches); grant: per item: PR 3 (/team, /projects, /routing), PR 3b (product modules), PR 7a (/finance); granted: PR #1551, PR #1571, PR #1593, PR #1601
- [x] `className` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: same test: no team / drop / junior items render their class branches for MANAGER (`nav-sidebar.test.tsx`); tail: web `components/crm/nav-sidebar.tsx:className`: the evidence above is the deny (route map + redirect + backend 403 for a page outside his map, or a render with role MANAGER for a page he reaches); grant: per item: PR 3 (/team, /projects, /routing), PR 3b (product modules), PR 7a (/finance); granted: PR #1551, PR #1571, PR #1593, PR #1601

#### `apps/web/app/components/documents/document-card.tsx`

- [x] `DocumentCard` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: imported only by pages outside MANAGER's route map (import graph from `/profile`, `/onboarding`, `/pending`, the layout and the root; `/` renders him only a placeholder, `index.role-dispatch.test.tsx`). Route map: `route-access.spec.ts` "MANAGER reaches only his self routes"; a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); the data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3b; granted: PR #1593

#### `apps/web/app/components/documents/document-detail-dialog.tsx`

- [x] `DocumentDetailDialog` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: imported only by pages outside MANAGER's route map (import graph from `/profile`, `/onboarding`, `/pending`, the layout and the root; `/` renders him only a placeholder, `index.role-dispatch.test.tsx`). Route map: `route-access.spec.ts` "MANAGER reaches only his self routes"; a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); the data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3b; granted: PR #1593

#### `apps/web/app/components/documents/document-row.tsx`

- [x] `DocumentRow` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: imported only by pages outside MANAGER's route map (import graph from `/profile`, `/onboarding`, `/pending`, the layout and the root; `/` renders him only a placeholder, `index.role-dispatch.test.tsx`). Route map: `route-access.spec.ts` "MANAGER reaches only his self routes"; a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); the data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3b; granted: PR #1593

#### `apps/web/app/components/job-queue/DismissMenu.tsx`

- [x] `onClose` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: imported only by pages outside MANAGER's route map (import graph from `/profile`, `/onboarding`, `/pending`, the layout and the root; `/` renders him only a placeholder, `index.role-dispatch.test.tsx`). Route map: `route-access.spec.ts` "MANAGER reaches only his self routes"; a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); the data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3b; granted: PR #1593

#### `apps/web/app/components/job-queue/ExternalSubmissionDialog.tsx`

- [x] `activeSeniors` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: imported only by pages outside MANAGER's route map (import graph from `/profile`, `/onboarding`, `/pending`, the layout and the root; `/` renders him only a placeholder, `index.role-dispatch.test.tsx`). Route map: `route-access.spec.ts` "MANAGER reaches only his self routes"; a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); the data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: data role: `components/job-queue/ExternalSubmissionDialog.tsx:activeSeniors` tests a target or row role, not the caller's; grant: PR 3b; granted: PR #1593

#### `apps/web/app/components/job-queue/JobQueueActions.tsx`

- [x] `Boolean` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: imported only by pages outside MANAGER's route map (import graph from `/profile`, `/onboarding`, `/pending`, the layout and the root; `/` renders him only a placeholder, `index.role-dispatch.test.tsx`). Route map: `route-access.spec.ts` "MANAGER reaches only his self routes"; a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); the data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3b; granted: PR #1593
- [x] `onRefused` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: imported only by pages outside MANAGER's route map (import graph from `/profile`, `/onboarding`, `/pending`, the layout and the root; `/` renders him only a placeholder, `index.role-dispatch.test.tsx`). Route map: `route-access.spec.ts` "MANAGER reaches only his self routes"; a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); the data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: data role: `components/job-queue/JobQueueActions.tsx:onRefused` tests a target or row role, not the caller's; grant: PR 3b; granted: PR #1593

#### `apps/web/app/components/job-queue/JobQueueCard.tsx`

- [x] `onClose` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: imported only by pages outside MANAGER's route map (import graph from `/profile`, `/onboarding`, `/pending`, the layout and the root; `/` renders him only a placeholder, `index.role-dispatch.test.tsx`). Route map: `route-access.spec.ts` "MANAGER reaches only his self routes"; a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); the data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3b; granted: PR #1593

#### `apps/web/app/components/job-queue/JobQueueRow.tsx`

- [x] `className` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: imported only by pages outside MANAGER's route map (import graph from `/profile`, `/onboarding`, `/pending`, the layout and the root; `/` renders him only a placeholder, `index.role-dispatch.test.tsx`). Route map: `route-access.spec.ts` "MANAGER reaches only his self routes"; a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); the data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3b; granted: PR #1593
- [x] `onOpen` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: imported only by pages outside MANAGER's route map (import graph from `/profile`, `/onboarding`, `/pending`, the layout and the root; `/` renders him only a placeholder, `index.role-dispatch.test.tsx`). Route map: `route-access.spec.ts` "MANAGER reaches only his self routes"; a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); the data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3b; granted: PR #1593

#### `apps/web/app/components/job-queue/MatchedSeniors.tsx`

- [x] `onAccessLost` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: imported only by pages outside MANAGER's route map (import graph from `/profile`, `/onboarding`, `/pending`, the layout and the root; `/` renders him only a placeholder, `index.role-dispatch.test.tsx`). Route map: `route-access.spec.ts` "MANAGER reaches only his self routes"; a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); the data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3b; granted: PR #1593, PR #1621

#### `apps/web/app/components/projects/ProjectRow.tsx`

- [x] `ProjectRow` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: imported only by pages outside MANAGER's route map (import graph from `/profile`, `/onboarding`, `/pending`, the layout and the root; `/` renders him only a placeholder, `index.role-dispatch.test.tsx`). Route map: `route-access.spec.ts` "MANAGER reaches only his self routes"; a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); the data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: web `components/projects/ProjectRow.tsx:ProjectRow`: the evidence above is the deny (route map + redirect + backend 403 for a page outside his map, or a render with role MANAGER for a page he reaches); grant: PR 3; granted: PR #1551
- [x] `title` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: imported only by pages outside MANAGER's route map (import graph from `/profile`, `/onboarding`, `/pending`, the layout and the root; `/` renders him only a placeholder, `index.role-dispatch.test.tsx`). Route map: `route-access.spec.ts` "MANAGER reaches only his self routes"; a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); the data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3; granted: PR #1551

#### `apps/web/app/components/ui/share-slider.tsx`

- [x] `ShareSlider` — db-role — **ADMIN only (default-deny)** — PR 2: the role prop type is `'SENIOR' | 'DROP'`, MANAGER cannot be passed (`apps/web/app/components/ui/__tests__/share-slider.test.tsx` `expectTypeOf`, enforced by `pnpm typecheck`); tail: definition: `components/ui/share-slider.tsx:ShareSlider` is a role set / enum / type, no caller decision; grant: none

#### `apps/web/app/components/user-profile/UserProfileShell.tsx`

- [x] `avatarUrl` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the teamless banner is SENIOR-only: a teamless MANAGER on his own profile gets none, a teamless SENIOR does (`apps/web/app/components/user-profile/__tests__/UserProfileShell.tab-labels.test.tsx` "self, teamless"); tail: definition: `components/user-profile/UserProfileShell.tsx:avatarUrl` is a role set / enum / type, no caller decision; grant: PR 3; granted: PR #1593
- [x] `canEdit` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: ADMIN viewer on a MANAGER profile: ContractTab gets `canEdit: true`, `targetRole: 'MANAGER'` (`UserProfileShell.tab-labels.test.tsx`); grant: PR 3; granted: PR #1593
- [x] `setDirtyGuardOpen` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: a dirty contract tab on a MANAGER profile opens the same guard (`UserProfileShell.tab-labels.test.tsx`); tail: web `components/user-profile/UserProfileShell.tsx:setDirtyGuardOpen`: the evidence above is the deny (route map + redirect + backend 403 for a page outside his map, or a render with role MANAGER for a page he reaches); grant: PR 3; granted: PR #1593
- [x] `tabLabel` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER keeps the plural projects label, only JUNIOR gets the singular (`UserProfileShell.tab-labels.test.tsx`); tail: definition: `components/user-profile/UserProfileShell.tsx:tabLabel` is a role set / enum / type, no caller decision; grant: PR 3; granted: PR #1593

#### `apps/web/app/components/user-profile/admin-actions/AdminActionsMenu.tsx`

- [x] `close` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER passes `isSenior: false` to `useUnarchiveUser` (`apps/web/app/components/user-profile/admin-actions/__tests__/AdminActionsMenu.unarchive-role.test.tsx`); MANAGER self gets no actions (`users-access.service.spec.ts` SELF_TABS `actions: []`); tail: web `components/user-profile/admin-actions/AdminActionsMenu.tsx:close`: the evidence above is the deny (route map + redirect + backend 403 for a page outside his map, or a render with role MANAGER for a page he reaches); grant: PR 3; granted: PR #1623

#### `apps/web/app/components/user-profile/self-edit/ProfileEditFields.tsx`

- [x] `scheduleSave` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER keeps the stack, a 1-item stack saves with no roles error (`apps/web/app/components/user-profile/self-edit/__tests__/ProfileEditFields.senior-roles.test.tsx`); tail: web `components/user-profile/self-edit/ProfileEditFields.tsx:scheduleSave`: the evidence above is the deny (route map + redirect + backend 403 for a page outside his map, or a render with role MANAGER for a page he reaches); grant: PR 2; granted: PR #1530 (self endpoint)

#### `apps/web/app/components/user-profile/self-edit/RequisitesEditForm.tsx`

- [x] `RequisitesEditForm` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER: the Bank UAH tab is enabled, no USDT-only title (`apps/web/app/components/user-profile/self-edit/__tests__/RequisitesEditForm.usdt-only-hint.test.tsx`); grant: PR 2; granted: PR #1530 (self endpoint)

#### `apps/web/app/components/user-profile/tabs/FinanceTab.tsx`

- [x] `EARNED_TARGET_ROLES` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER is not an earned-target role: ADMIN on a MANAGER profile sees no card and calls no total-earned endpoint (`apps/web/app/components/user-profile/tabs/__tests__/FinanceTab.total-earned.test.tsx`); tail: definition: `components/user-profile/tabs/FinanceTab.tsx:EARNED_TARGET_ROLES` is a role set / enum / type, no caller decision; grant: PR 9 (`getTotalEarned` MANAGER branch) (not granted as of 3dd8b6a3e)
- [x] `FinanceTab` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: a MANAGER viewer is not privileged: no card, no call (`FinanceTab.total-earned.test.tsx`); MANAGER never gets the finance tab (`users-access.service.spec.ts`); grant: PR 9 (`getTotalEarned` MANAGER branch); granted: PR #1602

#### `apps/web/app/components/user-profile/tabs/NotificationSettingsTab.tsx`

- [x] `ErrorState` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER is outside `CAN_SEE_ADMIN_GROUP_ROLES`: no admin group (`apps/web/app/components/user-profile/tabs/__tests__/NotificationSettingsTab.test.tsx`); tail: definition: `components/user-profile/tabs/NotificationSettingsTab.tsx:ErrorState` is a role set / enum / type, no caller decision; grant: PR 2; granted: PR #1530 (self endpoint)

#### `apps/web/app/components/user-profile/tabs/OverviewTab.tsx`

- [x] `className` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER profile, self and ADMIN view: no DROP requisites snippet / banner, no availability, no credentials even with `projectCredentials` (`apps/web/app/components/user-profile/tabs/__tests__/OverviewTab.senior-availability.test.tsx` "OverviewTab — MANAGER profile", JUNIOR control); tail: web `components/user-profile/tabs/OverviewTab.tsx:className`: the evidence above is the deny (route map + redirect + backend 403 for a page outside his map, or a render with role MANAGER for a page he reaches); grant: PR 3; granted: PR #1619
- [x] `kpiCards` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: no role branch reaches MANAGER here: the KPI share card is driven by `permissions.fields.share`, which a MANAGER target never gets, ADMIN or self viewing (`apps/api/src/users/users-access.service.spec.ts` "looking at a MANAGER: no share and no sharePending field"); without it no «Частка» card (`apps/web/app/components/user-profile/tabs/__tests__/OverviewTab.share-card.test.tsx`); tail: web `components/user-profile/tabs/OverviewTab.tsx:kpiCards`: the evidence above is the deny (route map + redirect + backend 403 for a page outside his map, or a render with role MANAGER for a page he reaches); grant: PR 3; granted: PR #1619
- [x] `onClick` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the admin-cmp is the senior-availability line (`me?.role === 'ADMIN'`): MANAGER viewer on a senior and a MANAGER profile get no setter (`OverviewTab.senior-availability.test.tsx`); tail: web `components/user-profile/tabs/OverviewTab.tsx:onClick`: the evidence above is the deny (route map + redirect + backend 403 for a page outside his map, or a render with role MANAGER for a page he reaches); grant: PR 3; granted: PR #1619 (owner 2026-12-10 chat: read + write): a MANAGER on a senior sees the section, the setter only when `fields.contractWrite` (= `isExclusivelyMine`), else read-only (`OverviewTab.senior-availability.test.tsx`)
- [x] `pendingPercent` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER takes the stack card, not technical roles, and no JUNIOR credentials section (`OverviewTab.senior-availability.test.tsx` MANAGER block + JUNIOR control); the pending share badge is driven by `fields.sharePending`, never set for a MANAGER target (`users-access.service.spec.ts`); tail: web `components/user-profile/tabs/OverviewTab.tsx:pendingPercent`: the evidence above is the deny (route map + redirect + backend 403 for a page outside his map, or a render with role MANAGER for a page he reaches); grant: PR 3; granted: PR #1619

#### `apps/web/app/components/user-profile/tabs/ProjectsTab.tsx`

- [x] `queryFn` — role-branch — **ADMIN only** — PR 2: MANAGER gets the active / archived lists, asked by his own id (`apps/web/app/components/user-profile/tabs/__tests__/ProjectsTab.roles.test.tsx`); tail: definition: `components/user-profile/tabs/ProjectsTab.tsx:queryFn` is a role set / enum / type, no caller decision; grant: PR 3; not granted: owner decision 2026-12-01 (PR #1559): the profile projects tab stays closed to a MANAGER viewer

#### `apps/web/app/components/users/ArchiveUserConfirmDialog.tsx`

- [x] `onSuccess` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: imported only by pages outside MANAGER's route map (import graph from `/profile`, `/onboarding`, `/pending`, the layout and the root; `/` renders him only a placeholder, `index.role-dispatch.test.tsx`). Route map: `route-access.spec.ts` "MANAGER reaches only his self routes"; a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); the data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: web `components/users/ArchiveUserConfirmDialog.tsx:onSuccess`: the evidence above is the deny (route map + redirect + backend 403 for a page outside his map, or a render with role MANAGER for a page he reaches); grant: PR 3 (not granted as of 3dd8b6a3e)

#### `apps/web/app/components/users/ProfileNameLink.tsx`

- [x] `ProfileNameLink` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: imported only by pages outside MANAGER's route map (import graph from `/profile`, `/onboarding`, `/pending`, the layout and the root; `/` renders him only a placeholder, `index.role-dispatch.test.tsx`). Route map: `route-access.spec.ts` "MANAGER reaches only his self routes"; a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); the data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: web `components/users/ProfileNameLink.tsx:ProfileNameLink`: the evidence above is the deny (route map + redirect + backend 403 for a page outside his map, or a render with role MANAGER for a page he reaches); grant: PR 3; granted: PR #1551

#### `apps/web/app/components/users/RejoinTeamDialog.tsx`

- [x] `onValueChange` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: an active MANAGER is not listed as HR and not posted in `hrIds` (`apps/web/app/components/users/__tests__/RejoinTeamDialog.submit.test.tsx`); tail: data role: `components/users/RejoinTeamDialog.tsx:onValueChange` tests a target or row role, not the caller's; grant: PR 3 (not granted as of 3dd8b6a3e)
- [x] `queryFn` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: same test: the HR filter over `/users` drops the MANAGER row (`RejoinTeamDialog.submit.test.tsx`); tail: data role: `components/users/RejoinTeamDialog.tsx:queryFn` tests a target or row role, not the caller's; grant: PR 3 (not granted as of 3dd8b6a3e)

#### `apps/web/app/components/users/UnarchiveButton.tsx`

- [x] `UnarchiveButton` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: imported only by pages outside MANAGER's route map (import graph from `/profile`, `/onboarding`, `/pending`, the layout and the root; `/` renders him only a placeholder, `index.role-dispatch.test.tsx`). Route map: `route-access.spec.ts` "MANAGER reaches only his self routes"; a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); the data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: web `components/users/UnarchiveButton.tsx:UnarchiveButton`: the evidence above is the deny (route map + redirect + backend 403 for a page outside his map, or a render with role MANAGER for a page he reaches); grant: PR 3 (not granted as of 3dd8b6a3e)

#### `apps/web/app/components/users/UserDialog.tsx`

- [x] `UserDialog` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: a MANAGER edited by ADMIN: role select locked, no self-ADMIN hint; own ADMIN row shows it (`apps/web/app/components/users/__tests__/UserDialog.edit-prefill.test.tsx`); grant: PR 3; granted: PR #1571
- [x] `onSubmit` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER create: one POST /users with salary + bank method, no HR / team / roles / share, no /users/drops (`apps/web/app/components/users/__tests__/UserDialog.create-payload-wiring.test.tsx`); tail: data role: `components/users/UserDialog.tsx:onSubmit` tests a target or row role, not the caller's; grant: PR 3; granted: PR #1571

#### `apps/web/app/components/users/UserRow.tsx`

- [x] `UserRow` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: imported only by pages outside MANAGER's route map (import graph from `/profile`, `/onboarding`, `/pending`, the layout and the root; `/` renders him only a placeholder, `index.role-dispatch.test.tsx`). Route map: `route-access.spec.ts` "MANAGER reaches only his self routes"; a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); the data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3 (not granted as of 3dd8b6a3e)
- [x] `onClick` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: imported only by pages outside MANAGER's route map (import graph from `/profile`, `/onboarding`, `/pending`, the layout and the root; `/` renders him only a placeholder, `index.role-dispatch.test.tsx`). Route map: `route-access.spec.ts` "MANAGER reaches only his self routes"; a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); the data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: web `components/users/UserRow.tsx:onClick`: the evidence above is the deny (route map + redirect + backend 403 for a page outside his map, or a render with role MANAGER for a page he reaches); grant: PR 3 (not granted as of 3dd8b6a3e)

#### `apps/web/app/components/users/constants.ts`

- [x] `CREATE_ALLOWED_ROLES` — role-branch — **ADMIN only (default-deny)** — PR 2: create list is every role but ADMIN, MANAGER included (`apps/web/app/components/users/__tests__/constants.roles.test.ts`); tail: data role: `components/users/constants.ts:CREATE_ALLOWED_ROLES`, the role list a creator may assign to a NEW user (target), no caller decision; class changed in the #1631 fix round (CR-L-3), as `types/roles.ts:ROLES`; grant: none; n/a (target list): decides nothing about the caller, and a MANAGER caller is offered `MANAGER_CREATE_ROLES` instead (`users/user-dialog/IdentitySection.tsx`, PR #1571)
- [x] `ROLES` — role-branch — **ADMIN only (default-deny)** — PR 2: ROLES equals the shared enum, MANAGER included (`constants.roles.test.ts`); tail: data role: `components/users/constants.ts:ROLES`, display list of target roles for the role picker; no caller decision; class changed in the #1631 fix round (CR-L-3), as `types/roles.ts:ROLES`; grant: none; n/a (target list): decides nothing about the caller: the edit dialog's role picker offers it minus MANAGER to any viewer (`users/user-dialog/IdentitySection.tsx`), and the `/users` page role filter lists it

#### `apps/web/app/components/users/user-dialog/ContractDataSection.tsx`

- [x] `ContractDataSection` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER create shows the section (`apps/web/app/components/users/user-dialog/__tests__/ContractDataSection.test.tsx`); grant: PR 3; granted: PR #1571
- [x] `onSubmit` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER create with an empty legal name is not refused (`ContractDataSection.test.tsx`); tail: definition: `components/users/user-dialog/ContractDataSection.tsx:onSubmit` is a role set / enum / type, no caller decision; grant: PR 3; granted: PR #1571

#### `apps/web/app/components/users/user-dialog/FinanceSection.tsx`

- [x] `FinanceSection` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER gets the salary field (`apps/web/app/components/users/user-dialog/__tests__/FinanceSection.test.tsx`); tail: definition: `components/users/user-dialog/FinanceSection.tsx:FinanceSection` is a role set / enum / type, no caller decision; grant: PR 3; granted: PR #1571
- [x] `approverName` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: no pending share proposal renders for MANAGER (`FinanceSection.test.tsx`); tail: definition: `components/users/user-dialog/FinanceSection.tsx:approverName` is a role set / enum / type, no caller decision; grant: PR 3 (not granted as of 3dd8b6a3e)

#### `apps/web/app/components/users/user-dialog/PaymentRequisitesSection.tsx`

- [x] `PaymentRequisitesSection` — admin-cmp — **ADMIN only** — PR 2: MANAGER with the bank method sees the toggle and IBAN, no USDT-only note (`apps/web/app/components/users/user-dialog/__tests__/PaymentRequisitesSection.test.tsx`); grant: PR 3; not granted: owner decision 2026-11-28 (PR #1514): payout requisites stay ADMIN only

#### `apps/web/app/components/users/user-dialog/TeamSection.tsx`

- [x] `TeamSection` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER renders no team section (`apps/web/app/components/users/user-dialog/__tests__/TeamSection.test.tsx`); tail: definition: `components/users/user-dialog/TeamSection.tsx:TeamSection` is a role set / enum / type, no caller decision; grant: PR 3; granted: PR #1571
- [x] `onBlur` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: same test: no team fields mount for MANAGER (`TeamSection.test.tsx`); tail: definition: `components/users/user-dialog/TeamSection.tsx:onBlur` is a role set / enum / type, no caller decision; grant: PR 3; granted: PR #1571
- [x] `onValueChange` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: same test: no team pickers mount for MANAGER (`TeamSection.test.tsx`); tail: data role: `components/users/user-dialog/TeamSection.tsx:onValueChange` tests a target or row role, not the caller's; grant: PR 3; granted: PR #1571

#### `apps/web/app/components/users/user-dialog/TechStackSection.tsx`

- [x] `TechStackSection` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER submit with no technology shows no error (`apps/web/app/components/users/user-dialog/__tests__/TechStackSection.test.tsx`); tail: definition: `components/users/user-dialog/TechStackSection.tsx:TechStackSection` is a role set / enum / type, no caller decision; grant: PR 3; granted: PR #1571

#### `apps/web/app/components/users/user-dialog/payloads.ts`

- [x] `String` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER create payload: 4100 UAH becomes 100 USD (`apps/web/app/components/users/user-dialog/__tests__/payloads.test.ts` `describe('MANAGER')`); tail: data role: `components/users/user-dialog/payloads.ts:String` tests a target or row role, not the caller's; grant: PR 3; granted: PR #1571
- [x] `emptyStack` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER payload carries no technical roles (`payloads.test.ts`); tail: data role: `components/users/user-dialog/payloads.ts:emptyStack` tests a target or row role, not the caller's; grant: PR 3; granted: PR #1571
- [x] `payload` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER payload: no team / share / project fields, projectId omitted (`payloads.test.ts`); tail: data role: `components/users/user-dialog/payloads.ts:payload` tests a target or row role, not the caller's; grant: PR 3; granted: PR #1571
- [x] `paymentMethod` — admin-cmp — **ADMIN only** — PR 2: MANAGER keeps the bank method (`payloads.test.ts`); grant: PR 3; not granted: owner decision 2026-11-28 (PR #1514): payout requisites stay ADMIN only
- [x] `paymentMethodUpdate` — admin-cmp — **ADMIN only** — PR 2: MANAGER edit: null server method defaults to bank, USDT counts as changed (`payloads.test.ts`); grant: PR 3; not granted: owner decision 2026-11-28 (PR #1514): payout requisites stay ADMIN only
- [x] `value` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER edit payload has no `hrIds` (`payloads.test.ts`); tail: data role: `components/users/user-dialog/payloads.ts:value` tests a target or row role, not the caller's; grant: PR 3; granted: PR #1571

#### `apps/web/app/components/users/user-dialog/useTeamSelection.ts`

- [x] `setSelectedHrIds` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: a MANAGER edit seeds no HRs (`apps/web/app/components/users/user-dialog/__tests__/useTeamSelection.test.ts`); tail: data role: `components/users/user-dialog/useTeamSelection.ts:setSelectedHrIds` tests a target or row role, not the caller's; grant: PR 3; granted: PR #1571

#### `apps/web/app/components/users/user-dialog/useUserDialogData.ts`

- [x] `queryFn` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: editing a MANAGER makes no `/teams` request; `juniorActiveProjects` is `[]` (`apps/web/app/components/users/user-dialog/__tests__/useUserDialogData.test.ts`); tail: data role: `components/users/user-dialog/useUserDialogData.ts:queryFn` tests a target or row role, not the caller's; grant: PR 3; granted: PR #1571

#### `apps/web/app/components/users/user-dialog/useUserDialogMutations.ts`

- [x] `setCurrentStep` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER create advances with no join-drop toast (`apps/web/app/components/users/user-dialog/__tests__/useUserDialogMutations.test.ts`); tail: definition: `components/users/user-dialog/useUserDialogMutations.ts:setCurrentStep` is a role set / enum / type, no caller decision; grant: PR 3; granted: PR #1571

#### `apps/web/app/components/users/user-dialog/validation.ts`

- [x] `defaultPaymentMethod` — admin-cmp — **ADMIN only** — PR 2: MANAGER defaults to `BANK_UAH_FOP`, exhaustive `Record<Role, string>` (`apps/web/app/components/users/user-dialog/__tests__/validation.test.ts`); grant: PR 3; not granted: owner decision 2026-11-28 (PR #1514): payout requisites stay ADMIN only
- [x] `seniorRolesError` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: `seniorRolesError('MANAGER', [])` is undefined (`validation.test.ts`); tail: definition: `components/users/user-dialog/validation.ts:seniorRolesError` is a role set / enum / type, no caller decision; grant: PR 3; granted: PR #1571

#### `apps/web/app/context/onboarding.tsx`

- [x] `useOnboardingGate` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER is not short-circuited: status is asked, an owed contract keeps him gated (`apps/web/app/context/__tests__/onboarding.test.tsx`); grant: PR 2; granted: PR #1530 (self endpoint)

#### `apps/web/app/hooks/use-role-guard.ts`

- [x] `useRoleGuard` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: imported only by pages outside MANAGER's route map (import graph from `/profile`, `/onboarding`, `/pending`, the layout and the root; `/` renders him only a placeholder, `index.role-dispatch.test.tsx`). Route map: `route-access.spec.ts` "MANAGER reaches only his self routes"; a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); the data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: web `hooks/use-role-guard.ts:useRoleGuard`: the evidence above is the deny (route map + redirect + backend 403 for a page outside his map, or a render with role MANAGER for a page he reaches); grant: PR 3 / PR 3b (with the page that imports it); granted: PR #1551, PR #1593

#### `apps/web/app/lib/route-access.ts`

- [x] `(module scope)` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: exhaustive role test (`route-access.spec.ts`); tail: definition: `lib/route-access.ts:(module scope)` is a role set / enum / type, no caller decision; grant: PR 3 (/team, /projects, /routing); granted: PR #1551, PR #1571
- [x] `ROUTE_ACCESS` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER allowed only `/profile`, `/onboarding`, `/pending` (`route-access.spec.ts`); tail: definition: `lib/route-access.ts:ROUTE_ACCESS` is a role set / enum / type, no caller decision; grant: PR 3 (/team, /projects, /routing); granted: PR #1551, PR #1571
- [x] `isRouteAllowed` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: exhaustive role test (`route-access.spec.ts`); tail: definition: `lib/route-access.ts:isRouteAllowed` is a role set / enum / type, no caller decision; grant: PR 3 (/team, /projects, /routing); granted: PR #1551, PR #1571
- [x] `resolveRoleHome` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: `resolveRoleHome('MANAGER') === '/profile'`, exhaustive (`route-access.spec.ts`, AC 6); tail: deny tail: `lib/route-access.ts:resolveRoleHome`, `ROLE_HOME[role] ?? '/profile'`: an unnamed role lands on his own profile, never a work page (`route-access.spec.ts`); grant: PR 3 (/team, /projects, /routing); granted: PR #1530

#### `apps/web/app/routes/_authenticated/admin/contracts.index.tsx`

- [x] `ALL_ROLES` — role-branch — **ADMIN only** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: definition: `routes/_authenticated/admin/contracts.index.tsx:ALL_ROLES` is a role set / enum / type, no caller decision; grant: none

#### `apps/web/app/routes/_authenticated/admin/login-as.tsx`

- [x] `LoginAsPage` — admin-cmp — **ADMIN only** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: none
- [x] `fetchNonAdminUsers` — admin-cmp — **ADMIN only** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: none

#### `apps/web/app/routes/_authenticated/admin/route.tsx`

- [x] `ADMIN_TABS` — admin-cmp — **ADMIN only** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: none

#### `apps/web/app/routes/_authenticated/documents.tsx`

- [x] `DocumentsPageContent` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3b; granted: PR #1593
- [x] `useRoleGuard` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: definition: `routes/_authenticated/documents.tsx:useRoleGuard` is a role set / enum / type, no caller decision; grant: PR 3b; granted: PR #1593

#### `apps/web/app/routes/_authenticated/documents/constants.ts`

- [x] `canSeeOwnerFilter` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: allow-list, MANAGER false (`documents/__tests__/constants.test.ts`, exhaustive `Record<Role, boolean>`); grant: PR 3b; granted: PR #1595

#### `apps/web/app/routes/_authenticated/finance/components/TransactionRow.tsx`

- [x] `TransactionRow` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`) Also mounted by the profile `FinanceTab`, which MANAGER never gets (`users-access.service.spec.ts`: MANAGER tabs overview + requisites only).; tail: definition: `routes/_authenticated/finance/components/TransactionRow.tsx:TransactionRow` is a role set / enum / type, no caller decision; grant: PR 7a (web `/finance` read scope); granted: PR #1551, PR #1601

#### `apps/web/app/routes/_authenticated/finance/components/dialogs/CompanySharePayoutModal.tsx`

- [x] `validatedTxs` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 7b (`confirmPayout`) (not granted as of 3dd8b6a3e)

#### `apps/web/app/routes/_authenticated/finance/components/dialogs/CreateTransactionDialog.tsx`

- [x] `formatNumber` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: web `routes/_authenticated/finance/components/dialogs/CreateTransactionDialog.tsx:formatNumber`: the evidence above is the deny (route map + redirect + backend 403 for a page outside his map, or a render with role MANAGER for a page he reaches); grant: PR 7b; granted: PR #1603
- [x] `queryFn` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: data role: `routes/_authenticated/finance/components/dialogs/CreateTransactionDialog.tsx:queryFn` tests a target or row role, not the caller's; grant: PR 7b; granted: PR #1603

#### `apps/web/app/routes/_authenticated/finance/components/dialogs/FundingSourceFields.tsx`

- [x] `queryFn` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 7b; granted: PR #1603

#### `apps/web/app/routes/_authenticated/finance/components/dialogs/PayoutDetailDialog.tsx`

- [x] `onClose` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 7a (web `/finance` read scope) (not granted as of 3dd8b6a3e)

#### `apps/web/app/routes/_authenticated/finance/components/dialogs/TransactionDetailDialog.tsx`

- [x] `queryFn` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`) Also mounted by the profile `FinanceTab`, which MANAGER never gets (`users-access.service.spec.ts`: MANAGER tabs overview + requisites only).; grant: PR 7a (web `/finance` read scope); granted: PR #1551

#### `apps/web/app/routes/_authenticated/finance/components/receipt-permissions.ts`

- [x] `tx` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 7b; granted: PR #1603

#### `apps/web/app/routes/_authenticated/finance/index.tsx`

- [x] `FinancePage` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: definition: `routes/_authenticated/finance/index.tsx:FinancePage` is a role set / enum / type, no caller decision; grant: PR 7a (web `/finance` read scope); granted: PR #1601

#### `apps/web/app/routes/_authenticated/index.tsx`

- [x] `CrmDashboard` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: AdminDashboard for ADMIN only; MANAGER redirected to `/profile` (`index.role-dispatch.test.tsx`, AC 6); tail: web `routes/_authenticated/index.tsx:CrmDashboard`: the evidence above is the deny (route map + redirect + backend 403 for a page outside his map, or a render with role MANAGER for a page he reaches); grant: PR 2 (role home, done here); granted: PR #1530

#### `apps/web/app/routes/_authenticated/interviews/components/CreateProjectFromHiredDialog.tsx`

- [x] `onRemove` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: data role: `routes/_authenticated/interviews/components/CreateProjectFromHiredDialog.tsx:onRemove` tests a target or row role, not the caller's; grant: PR 3b (not granted as of 3dd8b6a3e)
- [x] `roles` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: definition: `routes/_authenticated/interviews/components/CreateProjectFromHiredDialog.tsx:roles` is a role set / enum / type, no caller decision; grant: PR 3b (not granted as of 3dd8b6a3e)

#### `apps/web/app/routes/_authenticated/interviews/components/RecordingDetailDialog.tsx`

- [x] `key` — admin-cmp — **ADMIN only** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3b; not granted: owner decision 2026-11-28 (PR #1514): the meeting-recorder integration stays ADMIN only (owner answer Q-E)

#### `apps/web/app/routes/_authenticated/interviews/index.tsx`

- [x] `useRoleGuard` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: web `routes/_authenticated/interviews/index.tsx:useRoleGuard`: the evidence above is the deny (route map + redirect + backend 403 for a page outside his map, or a render with role MANAGER for a page he reaches); grant: PR 3b; granted: PR #1593

#### `apps/web/app/routes/_authenticated/interviews/unmatched.tsx`

- [x] `UnmatchedInterviewRecordingsPage` — role-branch — **ADMIN only** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: definition: `routes/_authenticated/interviews/unmatched.tsx:UnmatchedInterviewRecordingsPage` is a role set / enum / type, no caller decision; grant: PR 3b; not granted: owner decision 2026-11-28 (PR #1514): the meeting-recorder integration stays ADMIN only (owner answer Q-E)

#### `apps/web/app/routes/_authenticated/job-queue/index.tsx`

- [x] `JobQueuePage` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: web `routes/_authenticated/job-queue/index.tsx:JobQueuePage`: the evidence above is the deny (route map + redirect + backend 403 for a page outside his map, or a render with role MANAGER for a page he reaches); grant: PR 3b; granted: PR #1593
- [x] `notice` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3b; granted: PR #1593
- [x] `prefill` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: definition: `routes/_authenticated/job-queue/index.tsx:prefill` is a role set / enum / type, no caller decision; grant: PR 3b; granted: PR #1593
- [x] `returnToTop` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3b; granted: PR #1593
- [x] `sort` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3b; granted: PR #1593
- [x] `submissionTeams` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: data role: `routes/_authenticated/job-queue/index.tsx:submissionTeams` tests a target or row role, not the caller's; grant: PR 3b; granted: PR #1593

#### `apps/web/app/routes/_authenticated/legend.tsx`

- [x] `LegendPage` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: web `routes/_authenticated/legend.tsx:LegendPage`: the evidence above is the deny (route map + redirect + backend 403 for a page outside his map, or a render with role MANAGER for a page he reaches); grant: PR 3b (not granted as of 3dd8b6a3e)

#### `apps/web/app/routes/_authenticated/profile/$userId.tsx`

- [x] `UserDetailPage` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER is self-only like JUNIOR, a foreign id sends him to /profile (`profile/__tests__/userId.self-only.test.tsx`, exhaustive `Record<Role, boolean>`; `manager-role.spec.ts` E2E); tail: web `routes/_authenticated/profile/$userId.tsx:UserDetailPage`: the evidence above is the deny (route map + redirect + backend 403 for a page outside his map, or a render with role MANAGER for a page he reaches); grant: PR 3; granted: PR #1571

#### `apps/web/app/routes/_authenticated/project.tsx`

- [x] `JuniorProjectHub` — role-branch — **ADMIN only (default-deny)** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: definition: `routes/_authenticated/project.tsx:JuniorProjectHub` is a role set / enum / type, no caller decision; grant: none

#### `apps/web/app/routes/_authenticated/projects/$projectId.tsx`

- [x] `ProjectDetailPage` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: definition: `routes/_authenticated/projects/$projectId.tsx:ProjectDetailPage` is a role set / enum / type, no caller decision; grant: PR 3; granted: PR #1551
- [x] `availableToAdd` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: data role: `routes/_authenticated/projects/$projectId.tsx:availableToAdd` tests a target or row role, not the caller's; grant: PR 3; granted: PR #1551
- [x] `queryFn` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: data role: `routes/_authenticated/projects/$projectId.tsx:queryFn` tests a target or row role, not the caller's; grant: PR 3; granted: PR #1551

#### `apps/web/app/routes/_authenticated/projects/ProjectEditFields.tsx`

- [x] `RBAC` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: web `routes/_authenticated/projects/ProjectEditFields.tsx:RBAC`: the evidence above is the deny (route map + redirect + backend 403 for a page outside his map, or a render with role MANAGER for a page he reaches); grant: PR 3 (not granted as of 3dd8b6a3e)
- [x] `approverName` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: web `routes/_authenticated/projects/ProjectEditFields.tsx:approverName`: the evidence above is the deny (route map + redirect + backend 403 for a page outside his map, or a render with role MANAGER for a page he reaches); grant: PR 3 (not granted as of 3dd8b6a3e)

#### `apps/web/app/routes/_authenticated/projects/ProjectHero.tsx`

- [x] `fallback` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3; granted: PR #1551

#### `apps/web/app/routes/_authenticated/projects/ProjectOverviewTab.tsx`

- [x] `ProjectOverviewTab` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: data role: `routes/_authenticated/projects/ProjectOverviewTab.tsx:ProjectOverviewTab` tests a target or row role, not the caller's; grant: PR 3; granted: PR #1551
- [x] `RBAC` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3; granted: PR #1551
- [x] `label` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: web `routes/_authenticated/projects/ProjectOverviewTab.tsx:label`: the evidence above is the deny (route map + redirect + backend 403 for a page outside his map, or a render with role MANAGER for a page he reaches); grant: PR 3; granted: PR #1551

#### `apps/web/app/routes/_authenticated/projects/ProjectTeamCards.tsx`

- [x] `className` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: data role: `routes/_authenticated/projects/ProjectTeamCards.tsx:className` tests a target or row role, not the caller's; grant: PR 3; granted: PR #1551
- [x] `disabled` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: web `routes/_authenticated/projects/ProjectTeamCards.tsx:disabled`: the evidence above is the deny (route map + redirect + backend 403 for a page outside his map, or a render with role MANAGER for a page he reaches); grant: PR 3 (not granted as of 3dd8b6a3e)
- [x] `project` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: web `routes/_authenticated/projects/ProjectTeamCards.tsx:project`: the evidence above is the deny (route map + redirect + backend 403 for a page outside his map, or a render with role MANAGER for a page he reaches); grant: PR 3; granted: PR #1551
- [x] `variant` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: data role: `routes/_authenticated/projects/ProjectTeamCards.tsx:variant` tests a target or row role, not the caller's; grant: PR 3; granted: PR #1551

#### `apps/web/app/routes/_authenticated/projects/ProjectTransactions.tsx`

- [x] `project` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 7a (money read scope) (not granted as of 3dd8b6a3e)
- [x] `queryFn` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: definition: `routes/_authenticated/projects/ProjectTransactions.tsx:queryFn` is a role set / enum / type, no caller decision; grant: PR 7a (money read scope); granted: PR #1551, PR #1601

#### `apps/web/app/routes/_authenticated/projects/index.tsx`

- [x] `ProjectsPage` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: web `routes/_authenticated/projects/index.tsx:ProjectsPage`: the evidence above is the deny (route map + redirect + backend 403 for a page outside his map, or a render with role MANAGER for a page he reaches); grant: PR 3; granted: PR #1551
- [x] `list` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: web `routes/_authenticated/projects/index.tsx:list`: the evidence above is the deny (route map + redirect + backend 403 for a page outside his map, or a render with role MANAGER for a page he reaches); grant: PR 3; granted: PR #1551
- [x] `onChange` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3; granted: PR #1623
- [x] `queryFn` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: data role: `routes/_authenticated/projects/index.tsx:queryFn` tests a target or row role, not the caller's; grant: PR 3; granted: PR #1551

#### `apps/web/app/routes/_authenticated/projects/use-project-permissions.ts`

- [x] `project` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: web `routes/_authenticated/projects/use-project-permissions.ts:project`: the evidence above is the deny (route map + redirect + backend 403 for a page outside his map, or a render with role MANAGER for a page he reaches); grant: PR 3 (not granted as of 3dd8b6a3e)

#### `apps/web/app/routes/_authenticated/stats.tsx`

- [x] `StatsPage` — admin-cmp — **MANAGER-specific** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 9 (stats card); granted: PR #1608

#### `apps/web/app/routes/_authenticated/team/$teamId.tsx`

- [x] `TeamDetailPage` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: definition: `routes/_authenticated/team/$teamId.tsx:TeamDetailPage` is a role set / enum / type, no caller decision; grant: PR 3; granted: PR #1551
- [x] `candidateUsers` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: data role: `routes/_authenticated/team/$teamId.tsx:candidateUsers` tests a target or row role, not the caller's; grant: PR 3 (not granted as of 3dd8b6a3e)
- [x] `onError` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: web `routes/_authenticated/team/$teamId.tsx:onError`: the evidence above is the deny (route map + redirect + backend 403 for a page outside his map, or a render with role MANAGER for a page he reaches); grant: PR 3; granted: PR #1620
- [x] `onRemove` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: web `routes/_authenticated/team/$teamId.tsx:onRemove`: the evidence above is the deny (route map + redirect + backend 403 for a page outside his map, or a render with role MANAGER for a page he reaches); grant: PR 3 (not granted as of 3dd8b6a3e)
- [x] `queryFn` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: web `routes/_authenticated/team/$teamId.tsx:queryFn`: the evidence above is the deny (route map + redirect + backend 403 for a page outside his map, or a render with role MANAGER for a page he reaches); grant: PR 3; granted: PR #1551, PR #1620

#### `apps/web/app/routes/_authenticated/team/index.tsx`

- [x] `TeamPage` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: web `routes/_authenticated/team/index.tsx:TeamPage`: the evidence above is the deny (route map + redirect + backend 403 for a page outside his map, or a render with role MANAGER for a page he reaches); grant: PR 3; granted: PR #1551, PR #1571
- [x] `queryFn` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: web `routes/_authenticated/team/index.tsx:queryFn`: the evidence above is the deny (route map + redirect + backend 403 for a page outside his map, or a render with role MANAGER for a page he reaches); grant: PR 3; granted: PR #1551
- [x] `result` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: data role: `routes/_authenticated/team/index.tsx:result` tests a target or row role, not the caller's; grant: PR 3; granted: PR #1551
- [x] `variants` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: data role: `routes/_authenticated/team/index.tsx:variants` tests a target or row role, not the caller's; grant: PR 3; granted: PR #1551

#### `apps/web/app/routes/_authenticated/team/team-detail/components/ActiveProjectsCard.tsx`

- [x] `members` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: web `routes/_authenticated/team/team-detail/components/ActiveProjectsCard.tsx:members`: the evidence above is the deny (route map + redirect + backend 403 for a page outside his map, or a render with role MANAGER for a page he reaches); grant: PR 3; granted: PR #1551

#### `apps/web/app/routes/_authenticated/team/team-detail/components/MembersCard.tsx`

- [x] `href` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: web `routes/_authenticated/team/team-detail/components/MembersCard.tsx:href`: the evidence above is the deny (route map + redirect + backend 403 for a page outside his map, or a render with role MANAGER for a page he reaches); grant: PR 3; granted: PR #1551
- [x] `onRemove` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: web `routes/_authenticated/team/team-detail/components/MembersCard.tsx:onRemove`: the evidence above is the deny (route map + redirect + backend 403 for a page outside his map, or a render with role MANAGER for a page he reaches); grant: PR 3 (not granted as of 3dd8b6a3e)
- [x] `variant` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: data role: `routes/_authenticated/team/team-detail/components/MembersCard.tsx:variant` tests a target or row role, not the caller's; grant: PR 3; granted: PR #1551

#### `apps/web/app/routes/_authenticated/team/team-detail/components/TeamDetailHeader.tsx`

- [x] `onArchive` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: web `routes/_authenticated/team/team-detail/components/TeamDetailHeader.tsx:onArchive`: the evidence above is the deny (route map + redirect + backend 403 for a page outside his map, or a render with role MANAGER for a page he reaches); grant: PR 3; granted: PR #1623
- [x] `onClick` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3; granted: PR #1623
- [x] `viewerRole` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: web `routes/_authenticated/team/team-detail/components/TeamDetailHeader.tsx:viewerRole`: the evidence above is the deny (route map + redirect + backend 403 for a page outside his map, or a render with role MANAGER for a page he reaches); grant: PR 3; granted: PR #1623

#### `apps/web/app/routes/_authenticated/team/team-detail/components/TeamNotFound.tsx`

- [x] `TeamNotFound` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: web `routes/_authenticated/team/team-detail/components/TeamNotFound.tsx:TeamNotFound`: the evidence above is the deny (route map + redirect + backend 403 for a page outside his map, or a render with role MANAGER for a page he reaches); grant: PR 3; granted: PR #1551

#### `apps/web/app/routes/_authenticated/users/index.tsx`

- [x] `useRoleGuard` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: web `routes/_authenticated/users/index.tsx:useRoleGuard`: the evidence above is the deny (route map + redirect + backend 403 for a page outside his map, or a render with role MANAGER for a page he reaches); grant: PR 3 (not granted as of 3dd8b6a3e)

#### `apps/web/app/routes/_authenticated/vacancies/$vacancyId.tsx`

- [x] `VacancyDetailPage` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: definition: `routes/_authenticated/vacancies/$vacancyId.tsx:VacancyDetailPage` is a role set / enum / type, no caller decision; grant: PR 3b; granted: PR #1593

#### `apps/web/app/routes/_authenticated/vacancies/index.tsx`

- [x] `VacanciesListPage` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: definition: `routes/_authenticated/vacancies/index.tsx:VacanciesListPage` is a role set / enum / type, no caller decision; grant: PR 3b; granted: PR #1593

#### `packages/shared/src/schemas/contracts.ts`

- [x] `(module scope)` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: definition: `schemas/contracts.ts:(module scope)` is a role set / enum / type, no caller decision; grant: PR 3b; granted: PR #1549

#### `packages/shared/src/schemas/finance/income.ts`

- [x] `mandatoryReceiptRefine` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: definition: `schemas/finance/income.ts:mandatoryReceiptRefine` is a role set / enum / type, no caller decision; grant: PR 7b; granted: PR #1603

#### `packages/shared/src/schemas/finance/payout.ts`

- [x] `(module scope)` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: definition: `schemas/finance/payout.ts:(module scope)` is a role set / enum / type, no caller decision; grant: PR 7a / PR 7b; granted: PR #1603

#### `packages/shared/src/schemas/projects.ts`

- [x] `(module scope)` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: definition: `schemas/projects.ts:(module scope)` is a role set / enum / type, no caller decision; grant: PR 3; granted: PR #1559

#### `packages/shared/src/schemas/teams.ts`

- [x] `(module scope)` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: definition: `schemas/teams.ts:(module scope)` is a role set / enum / type, no caller decision; grant: PR 3; granted: PR #1559

#### `packages/shared/src/schemas/users.ts`

- [x] `(module scope)` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: `roleSchema` gains MANAGER (`users.spec.ts`); tail: data role: `schemas/users.ts:(module scope)`, Zod role enums of a user row / request body (target role), no caller decision; grant: PR 3; granted: PR #1551
- [x] `refineRequisitePresence` — admin-cmp; role-branch — **ADMIN only** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); tail: data role: `schemas/users.ts:refineRequisitePresence` tests a target or row role, not the caller's; grant: PR 3; not granted: owner decision 2026-11-28 (PR #1514): payout requisites stay ADMIN only

#### `packages/shared/src/types/roles.ts`

- [x] `ROLES` — role-branch — **ADMIN only (default-deny)** — PR 2: literal added; parity test (`role-enum-parity.spec.ts`); tail: data role: `types/roles.ts:ROLES`, the role enum itself, no caller decision; grant: none

## Appendix — generator

Run from the repo root: `python3 -I gen.py > inventory.md` after saving the block below as `gen.py` outside the repo.

```python
#!/usr/bin/env python3
"""RBAC audit inventory for the MANAGER role (design §5).

Lists, in non-test source, grouped by file and enclosing symbol:
  - every `=== 'ADMIN'` / `!== 'ADMIN'` comparison                       (kind: admin-cmp)
  - every `@Roles(...)`, multi-line and spread included                    (kind: roles)
  - every controller handler with no method- or class-level `@Roles`      (kind: no-roles)
  - every other role branch: a role literal compared or listed next to
    `role`, `.includes(...role)`, `switch (...role)`                       (kind: role-branch)
  - every Drizzle / SQL predicate on a role column                         (kind: db-role)
with a proposed class: ADMIN only | ADMIN or MANAGER-in-scope | MANAGER-specific.
Run from the repo root: python3 -I <this file>   (prints Markdown to stdout)
"""
import os
import re
import sys

ROOTS = ['apps/api/src', 'apps/web/app', 'packages/shared/src']
TEST = re.compile(r'\.(spec|test)\.tsx?$|/__test-helpers__/|/__tests__/|/testing/|/seed')
LIT = r"""['"](ADMIN|SENIOR|JUNIOR|HR|ACCOUNTANT|DROP)['"]"""
ADMIN_CMP = re.compile(r"""(===|!==)\s*['"]ADMIN['"]|['"]ADMIN['"]\s*(===|!==)""")
ROLE_BRANCH = re.compile(
    r"(\brole\b|Role\b)[^\n]*(===|!==)\s*" + LIT + r"|" + LIT + r"\s*(===|!==)[^\n]*\brole\b"
    r"|\.includes\([\w.?]*role\)|switch\s*\([\w.?]*role\)|\[\s*" + LIT + r"(\s*,\s*" + LIT + r")*\s*\]"
)
DB_ROLE = re.compile(r"(eq|ne|inArray|notInArray)\(\s*[\w.]*\.role\b|\brole\s*(=|<>|IN)\s*'?\(?'?(ADMIN|SENIOR|JUNIOR|HR|ACCOUNTANT|DROP)|\$\{[\w.]*\.role\}\s*(=|<>|IN)")
HTTP = re.compile(r'^\s*@(Get|Post|Put|Patch|Delete)\(')
SYMBOL = re.compile(
    r'^\s*(?:export\s+)?(?:default\s+)?(?:public\s+|private\s+|protected\s+)?(?:static\s+)?(?:readonly\s+)?'
    r'(?:async\s+)?(?:function\s+)?(?:const\s+|let\s+)?([A-Za-z_$][\w$]*)\s*(?:[=:]\s*(?:async\s*)?\(|\(|<|=\s*(?:async\s+)?function|\s*=\s*\{|\s*=\s*\[|:\s*[A-Z])'
)
SKIP = {'if', 'for', 'while', 'switch', 'return', 'catch', 'await', 'map', 'filter', 'some', 'every',
        'useMemo', 'useCallback', 'useEffect', 'useQuery', 'useMutation', 'super', 'expect', 'z'}

A, S, M = 'ADMIN only', 'ADMIN or MANAGER-in-scope', 'MANAGER-specific'
# Symbol overrides first (design §5 table rows that cut across a module), then path rules.
SYMBOL_RULES = [
    (r'(?i)dividend|companyAccount|company_account|deposit|onchain|adminSummary|managerShare|setManager|grantAdmin', A),
    # Company-level tools and row edit stay ADMIN only (plan Global Constraints, Assumptions).
    (r'^(adminEdit|adminDelete|backfillSalaryMonth|BACKDATE_EXEMPT_ROLES|isPrivilegedViewer|manualConfirm|'
     r'getIncomeCompliance|getSalaryMonthGap|getSalaryParts|getEditCascadePreview|getAccount|getAuditLog|'
     r'changeRequisites|resendPersonalEmailInvite|unarchiveUser|createSeniorAsHr|impersonate|stopImpersonating|'
     r'adminDeleteTransaction|restoreTransactionRow|restore|hardDelete|reconcileOrphans|validate|collect|listSources|'
     r'grantTeamTriage|assertAdmin|asAdminActor|activeAdminIds|getAdminId|link|listUnmatched|purgeRecording|'
     r'changePersonalEmail|getAccountantSummary|getSeniorSummary|getAdmin|assertCanReadAdminBalance|'
     r'assertCanReadSeniorBalance|assertCanListPendingObligations|approveSeniorShareChange|rejectSeniorShareChange|cancelSeniorShareChange|'
     r'assertCanManageSources|assertCanManageGlobal|unarchivePairTx|rejoinTeam)$', A),
    (r'(?i)auditLog', A),
    (r'(?i)holding|partner|TotalEarned|legacyBalance|summaryDebt', M),
]
# MANAGER's own session endpoints (PR 2 grants them).
SELF = re.compile(r'auth/auth\.controller\.ts$')
SELF_SYMBOLS = {'me', 'logout'}
PATH_RULES = [
    (r'finance/(company-account|dividend|onchain|edit-cascade)|admin-edit|transaction-trash|income-compliance|'
     r'integrations/|meeting-recorder|finance/summary', A),
    # finance/balance: ADMIN only except the MANAGER-specific symbols the SYMBOL_RULES M row catches first.
    (r'finance/balance', A),
    (r'admin-summary|(^|/)admin/', A),
    (r'finance/(summary|balance|stats)|routes/_authenticated/stats|components/.*stats', M),
    (r'/tos/|auth/|job-sourcing/admin|contract-templates|meeting-recorder\.controller|/database/|telemetry|zod-exception|/config/', A),
    # Owner answer Q-E: every product module opens to MANAGER, scoped to his people / projects (PR 3b).
    (r'(^|/)(interviews?|vacanc\w*|job-sourcing|resumes?|tailored[\w-]*|documents?|contracts?|invoices?|legends?|'
     r'onboarding|notifications?|job-queue|archive)(/|\.|-)', S),
    # Web role plumbing MANAGER needs for any grant (nav, guards, role pickers).
    (r'nav-sidebar|use-role-guard|role-select', S),
    (r'finance/|/salary|/payout|/pending|approvals/|drop-creation|users/|projects/|teams/|credentials/|'
     r'routes/_authenticated/(finance|team|projects|routing|index|profile|users)|components/(finance|team|projects|users|user-profile|layout|nav)|'
     r'schemas/(users|finance|projects|teams)|lib/route-access|context/', S),
]
# Everything else (guards, integrations, telemetry, infrastructure) is ADMIN only by default-deny.
DEFAULT_DENY = A + ' (default-deny)'


def classify(path, sym):
    if SELF.search(path) and sym in SELF_SYMBOLS:
        return S
    if sym == 'getSummary' and 'finance/' in path:
        return M  # the finance summary gets a scoped MANAGER branch (PR 9); the admin summary stays ADMIN only
    for pat, cls in SYMBOL_RULES:
        if re.search(pat, sym):
            return cls
    for pat, cls in PATH_RULES:
        if re.search(pat, path):
            return cls
    return DEFAULT_DENY


def symbol_before(lines, idx):
    for j in range(idx, max(-1, idx - 150), -1):
        m = SYMBOL.match(lines[j])
        if m and m.group(1) not in SKIP:
            return m.group(1)
    return '(module scope)'


def handler_after(lines, idx):
    for j in range(idx + 1, min(len(lines), idx + 25)):
        s = lines[j].strip()
        if s.startswith('@') or not s:
            continue
        m = re.match(r'(?:public\s+|private\s+)?(?:async\s+)?([A-Za-z_$][\w$]*)\s*\(', s)
        if m:
            return m.group(1)
    return '(unresolved handler)'


def roles_call(lines, i):
    text, j = lines[i][lines[i].index('@Roles('):], i
    while text.count('(') > text.count(')') and j + 1 < len(lines):
        j += 1
        text += ' ' + lines[j].strip()
    inner = text[len('@Roles('):]
    depth, out = 1, ''
    for ch in inner:
        depth += ch == '('
        depth -= ch == ')'
        if depth == 0:
            break
        out += ch
    return re.sub(r'\s+', ' ', out).strip() or '(empty)', j


def scan(path, rows, raw):
    lines = open(path, encoding='utf-8').read().split('\n')
    is_ctrl = path.endswith('.controller.ts')
    class_roles = False
    in_block = False
    for i, line in enumerate(lines):
        s = line.strip()
        if in_block:
            in_block = '*/' not in s
            continue
        if s.startswith('/*'):
            in_block = '*/' not in s
            continue
        if s.startswith('*') or s.startswith('//') or s.startswith('--'):
            continue
        code = re.sub(r'\s//.*$', '', line)
        if ADMIN_CMP.search(code):
            raw['admin-cmp'] += len(ADMIN_CMP.findall(code))
            rows.setdefault((path, symbol_before(lines, i)), set()).add('admin-cmp')
        elif ROLE_BRANCH.search(code):
            raw['role-branch'] += 1
            rows.setdefault((path, symbol_before(lines, i)), set()).add('role-branch')
        if DB_ROLE.search(code):
            raw['db-role'] += 1
            rows.setdefault((path, symbol_before(lines, i)), set()).add('db-role')
        if '@Roles(' in code:
            raw['roles'] += 1
            roles, end = roles_call(lines, i)
            nxt = next((lines[k].strip() for k in range(end + 1, min(len(lines), end + 6)) if lines[k].strip()), '')
            if is_ctrl and re.match(r'(export\s+)?class\s', nxt):
                class_roles = True
                rows.setdefault((path, '(class)'), set()).add(f'@Roles({roles}) on class')
            else:
                rows.setdefault((path, handler_after(lines, end)), set()).add(f'@Roles({roles})')
        if is_ctrl and HTTP.match(line) and not class_roles:
            block, k = [], i
            while k > 0 and (lines[k - 1].strip().startswith('@') or lines[k - 1].strip().startswith(')') or lines[k - 1].strip().startswith("'") or lines[k - 1].strip().endswith(',')):
                k -= 1
                block.append(lines[k])
            k = i
            while k + 1 < len(lines) and not re.match(r'\s*(?:public\s+|private\s+)?(?:async\s+)?[A-Za-z_$][\w$]*\s*\(', lines[k + 1]):
                k += 1
                block.append(lines[k])
            if not any('@Roles(' in b for b in block) and '@Public' not in ' '.join(block):
                raw['no-roles'] += 1
                rows.setdefault((path, handler_after(lines, i)), set()).add('no-roles (guard no-op: service must check)')


def main():
    rows, raw = {}, {'admin-cmp': 0, 'roles': 0, 'no-roles': 0, 'role-branch': 0, 'db-role': 0}
    for root in ROOTS:
        for dp, _, files in os.walk(root):
            for f in files:
                p = os.path.join(dp, f)
                if p.endswith(('.ts', '.tsx')) and not TEST.search(p) and 'routeTree.gen' not in p:
                    scan(p, rows, raw)
    by_file, counts = {}, {}
    for (p, sym), kinds in rows.items():
        by_file.setdefault(p, []).append((sym, sorted(kinds)))
    out = []
    for p in sorted(by_file):
        out.append(f'\n#### `{p}`\n')
        for sym, kinds in sorted(by_file[p]):
            cls = classify(p, sym)
            counts[cls] = counts.get(cls, 0) + 1
            out.append(f'- [ ] `{sym}` — {"; ".join(kinds)} — **{cls}**')
    print(f'Entries (file + symbol): {sum(counts.values())} in {len(by_file)} files.')
    print('Raw occurrences: ' + ', '.join(f'{k} {v}' for k, v in raw.items()) + '.')
    print('Proposed classes: ' + ', '.join(f'{k} {v}' for k, v in sorted(counts.items())) + '.')
    print('\n'.join(out))
    return 0


if __name__ == '__main__':
    sys.exit(main())
```
