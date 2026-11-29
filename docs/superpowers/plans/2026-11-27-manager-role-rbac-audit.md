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
  plan names for a money row. Review round 1 re-classed 7 rows ADMIN only: no plan PR grants them to the MANAGER (the
  DROP self endpoints and the project finance-settings setter).
- Ticked: 638 of 638. By class: ADMIN only 138, ADMIN only (default-deny) 8, ADMIN or MANAGER-in-scope 487, MANAGER-specific 5.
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
- The six `meeting-recorder.controller.ts` rows read `no-roles`, but `MeetingRecorderAdminController` carries a
  class-level `@Roles('ADMIN')`. The generator attributed both classes in the file to one.

## Inventory

#### `apps/api/src/admin/admin-summary.service.ts`

- [x] `getSummary` — admin-cmp — **ADMIN only** — PR 2: reached only through handlers refusing the MANAGER with RolesGuard 403 before the body (`interviews.manager-deny.rbac.integration.spec.ts` sweep); grant: none

#### `apps/api/src/admin/admin.controller.ts`

- [x] `getSummary` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none

#### `apps/api/src/auth/auth.controller.ts`

- [x] `impersonate` — @Roles('ADMIN'); admin-cmp — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `me` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: self endpoint: `GET /api/auth/me` answers about himself only (`notifications.manager-deny.rbac.integration.spec.ts`); grant: PR 2 (self endpoint, granted here)
- [x] `stopImpersonating` — admin-cmp; no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: MANAGER session with no impersonation: 400 `IMPERSONATION_NOT_ACTIVE`, no ADMIN session issued (`notifications.manager-deny.rbac.integration.spec.ts`); grant: none

#### `apps/api/src/auth/onboarding.guard.ts`

- [x] `rawUrl` — admin-cmp — **ADMIN only** — PR 2: MANAGER owing a contract is held at the guard with `ONBOARDING_REQUIRED` (owner 2026-11-29: stays blocked), owing nothing passes (`apps/api/src/auth/onboarding.guard.spec.ts` "MANAGER owing a contract" / "MANAGER owing nothing passes"); grant: none

#### `apps/api/src/common/guards/roles.guard.ts`

- [x] `canActivate` — role-branch — **ADMIN only (default-deny)** — PR 2: every `@Roles` route without MANAGER answers the onboarded MANAGER 403 over HTTP (all `*.manager-deny.rbac.integration.spec.ts` sweeps); grant: none

#### `apps/api/src/common/hr-access.service.ts`

- [x] `inArray` — db-role; role-branch — **ADMIN only (default-deny)** — PR 2: an active MANAGER in an HR's team adds no senior and no drop id to the HR scope; the SENIOR beside him does (`apps/api/src/common/hr-scope.rbac.integration.spec.ts` "a MANAGER in the HR team gives no scope"); grant: none
- [x] `isNull` — role-branch — **ADMIN only (default-deny)** — PR 2: same test: the `isNull(left_at)` active-member read keeps the SENIOR, never the MANAGER (`hr-scope.rbac.integration.spec.ts`); grant: none

#### `apps/api/src/contact/contact.service.ts`

- [x] `submit` — db-role — **ADMIN only (default-deny)** — PR 2: the contact form mails ADMIN only: a seeded MANAGER is not a recipient (`apps/api/src/contact/contact.integration.spec.ts` happy path, `lastInput.to` not containing the MANAGER email); grant: none

#### `apps/api/src/contracts/contract-rendering.ts`

- [x] `fopParts` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing MANAGER (`documents.manager-deny.rbac.integration.spec.ts`; finance sweep for the transactions importer): he sees his own rows only, another user's row refused; grant: PR 3b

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

- [x] `(class)` — @Roles('ADMIN') on class — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b
- [x] `get` — @Roles((empty)); admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused (403/404, never the onboarding block, never the other user's row) on real SENIOR rows the ADMIN control reaches; self endpoints answer his own rows only (`documents.manager-deny.rbac.integration.spec.ts`); grant: PR 3b
- [x] `getPdf` — @Roles((empty)); admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused (403/404, never the onboarding block, never the other user's row) on real SENIOR rows the ADMIN control reaches; self endpoints answer his own rows only (`documents.manager-deny.rbac.integration.spec.ts`); grant: PR 3b

#### `apps/api/src/contracts/employee-contracts.service.ts`

- [x] `resolveUserFieldEmpty` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing MANAGER (`documents.manager-deny.rbac.integration.spec.ts`; finance sweep for the transactions importer): he sees his own rows only, another user's row refused; grant: PR 3b
- [x] `where` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing MANAGER (`documents.manager-deny.rbac.integration.spec.ts`; finance sweep for the transactions importer): he sees his own rows only, another user's row refused; grant: PR 3b

#### `apps/api/src/contracts/onboarding-contract.controller.ts`

- [x] `getForSigning` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused (403/404, never the onboarding block, never the other user's row) on real SENIOR rows the ADMIN control reaches; self endpoints answer his own rows only (`documents.manager-deny.rbac.integration.spec.ts`); grant: PR 3b
- [x] `getOwnPdf` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused (403/404, never the onboarding block, never the other user's row) on real SENIOR rows the ADMIN control reaches; self endpoints answer his own rows only (`documents.manager-deny.rbac.integration.spec.ts`); grant: PR 3b

#### `apps/api/src/contracts/signed-contracts.controller.ts`

- [x] `downloadPdf` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused (403/404, never the onboarding block, never the other user's row) on real SENIOR rows the ADMIN control reaches; self endpoints answer his own rows only (`documents.manager-deny.rbac.integration.spec.ts`); grant: PR 3b
- [x] `findMine` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused (403/404, never the onboarding block, never the other user's row) on real SENIOR rows the ADMIN control reaches; self endpoints answer his own rows only (`documents.manager-deny.rbac.integration.spec.ts`); grant: PR 3b
- [x] `findOne` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused (403/404, never the onboarding block, never the other user's row) on real SENIOR rows the ADMIN control reaches; self endpoints answer his own rows only (`documents.manager-deny.rbac.integration.spec.ts`); grant: PR 3b
- [x] `getMyContractStatus` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused (403/404, never the onboarding block, never the other user's row) on real SENIOR rows the ADMIN control reaches; self endpoints answer his own rows only (`documents.manager-deny.rbac.integration.spec.ts`); grant: PR 3b
- [x] `sign` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused (403/404, never the onboarding block, never the other user's row) on real SENIOR rows the ADMIN control reaches; self endpoints answer his own rows only (`documents.manager-deny.rbac.integration.spec.ts`); grant: PR 3b

#### `apps/api/src/contracts/signed-contracts.service.ts`

- [x] `userRole` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing MANAGER (`documents.manager-deny.rbac.integration.spec.ts`; finance sweep for the transactions importer): he sees his own rows only, another user's row refused; grant: PR 3b
- [x] `where` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing MANAGER (`documents.manager-deny.rbac.integration.spec.ts`; finance sweep for the transactions importer): he sees his own rows only, another user's row refused; grant: PR 3b

#### `apps/api/src/credentials/credentials.controller.ts`

- [x] `create` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3
- [x] `list` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3
- [x] `remove` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3
- [x] `reveal` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3
- [x] `update` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3

#### `apps/api/src/credentials/credentials.service.ts`

- [x] `assertAccess` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: project and user credentials: every handler refuses MANAGER on a real row, the row unchanged (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `canAccess` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: project and user credentials: every handler refuses MANAGER on a real row, the row unchanged (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `viewer` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: project and user credentials: every handler refuses MANAGER on a real row, the row unchanged (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `apps/api/src/credentials/user-credentials.controller.ts`

- [x] `list` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused with the handler's 403 over HTTP on a real senior's id, bodies that pass Zod (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3
- [x] `reveal` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused with the handler's 403 over HTTP on a real senior's id, bodies that pass Zod (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3
- [x] `update` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused with the handler's 403 over HTTP on a real senior's id, bodies that pass Zod (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3

#### `apps/api/src/database/schema/enums.ts`

- [x] `(module scope)` — role-branch — **ADMIN only** — PR 2: enum value added; parity with `roleSchema` (`role-enum-parity.spec.ts`); grant: none

#### `apps/api/src/documents/document-scope.util.ts`

- [x] `eq` — db-role — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing MANAGER (`documents.manager-deny.rbac.integration.spec.ts`; finance sweep for the transactions importer): he sees his own rows only, another user's row refused; grant: PR 3b
- [x] `hrAccess` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing MANAGER (`documents.manager-deny.rbac.integration.spec.ts`; finance sweep for the transactions importer): he sees his own rows only, another user's row refused; grant: PR 3b

#### `apps/api/src/documents/document-upload-rbac.util.ts`

- [x] `category` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER is outside every upload allowlist except his own avatar (RESUME/SCAN/RECEIPT/LOGO `CATEGORY_FORBIDDEN`, CONTRACT `CONTRACT_RESTRICTED`, INVOICE `INVOICE_FORBIDDEN`); the in-scope grant is a later PR (`apps/api/src/documents/document-upload-rbac.util.spec.ts` MATRIX); grant: PR 3b

#### `apps/api/src/documents/document-visibility.util.ts`

- [x] `and` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing MANAGER (`documents.manager-deny.rbac.integration.spec.ts`; finance sweep for the transactions importer): he sees his own rows only, another user's row refused; grant: PR 3b
- [x] `conditions` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing MANAGER (`documents.manager-deny.rbac.integration.spec.ts`; finance sweep for the transactions importer): he sees his own rows only, another user's row refused; grant: PR 3b
- [x] `filters` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing MANAGER (`documents.manager-deny.rbac.integration.spec.ts`; finance sweep for the transactions importer): he sees his own rows only, another user's row refused; grant: PR 3b
- [x] `visibleClauses` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing MANAGER (`documents.manager-deny.rbac.integration.spec.ts`; finance sweep for the transactions importer): he sees his own rows only, another user's row refused; grant: PR 3b

#### `apps/api/src/documents/documents.controller.ts`

- [x] `download` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused (403/404, never the onboarding block, never the other user's row) on real SENIOR rows the ADMIN control reaches; self endpoints answer his own rows only (`documents.manager-deny.rbac.integration.spec.ts`); grant: PR 3b
- [x] `hardDelete` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `list` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused (403/404, never the onboarding block, never the other user's row) on real SENIOR rows the ADMIN control reaches; self endpoints answer his own rows only (`documents.manager-deny.rbac.integration.spec.ts`); grant: PR 3b
- [x] `preview` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused (403/404, never the onboarding block, never the other user's row) on real SENIOR rows the ADMIN control reaches; self endpoints answer his own rows only (`documents.manager-deny.rbac.integration.spec.ts`); grant: PR 3b
- [x] `reconcileOrphans` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `restore` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `softDelete` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused (403/404, never the onboarding block, never the other user's row) on real SENIOR rows the ADMIN control reaches; self endpoints answer his own rows only (`documents.manager-deny.rbac.integration.spec.ts`); grant: PR 3b
- [x] `thumbnail` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused (403/404, never the onboarding block, never the other user's row) on real SENIOR rows the ADMIN control reaches; self endpoints answer his own rows only (`documents.manager-deny.rbac.integration.spec.ts`); grant: PR 3b
- [x] `upload` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused (403/404, never the onboarding block, never the other user's row) on real SENIOR rows the ADMIN control reaches; self endpoints answer his own rows only (`documents.manager-deny.rbac.integration.spec.ts`); grant: PR 3b

#### `apps/api/src/documents/documents.service.ts`

- [x] `effectiveFilters` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing MANAGER (`documents.manager-deny.rbac.integration.spec.ts`; finance sweep for the transactions importer): he sees his own rows only, another user's row refused; grant: PR 3b
- [x] `filters` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing MANAGER (`documents.manager-deny.rbac.integration.spec.ts`; finance sweep for the transactions importer): he sees his own rows only, another user's row refused; grant: PR 3b
- [x] `findActiveOrThrow` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing MANAGER (`documents.manager-deny.rbac.integration.spec.ts`; finance sweep for the transactions importer): he sees his own rows only, another user's row refused; grant: PR 3b
- [x] `hardDelete` — admin-cmp — **ADMIN only** — PR 2: reached only through handlers refusing MANAGER (`documents.manager-deny.rbac.integration.spec.ts`; finance sweep for the transactions importer): he sees his own rows only, another user's row refused; grant: none
- [x] `restore` — admin-cmp — **ADMIN only** — PR 2: reached only through handlers refusing MANAGER (`documents.manager-deny.rbac.integration.spec.ts`; finance sweep for the transactions importer): he sees his own rows only, another user's row refused; grant: none
- [x] `softDelete` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing MANAGER (`documents.manager-deny.rbac.integration.spec.ts`; finance sweep for the transactions importer): he sees his own rows only, another user's row refused; grant: PR 3b

#### `apps/api/src/finance/admin-edit.service.ts`

- [x] `currentUser` — admin-cmp — **ADMIN only** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: none

#### `apps/api/src/finance/admin-income.service.ts`

- [x] `currentUser` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7b
- [x] `eq` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7b

#### `apps/api/src/finance/balance.controller.ts`

- [x] `getAdmin` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: MANAGER refused with the handler's 403 over HTTP, ADMIN control 2xx (`balance.manager-deny.rbac.integration.spec.ts`); grant: none
- [x] `getSenior` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: MANAGER refused with the handler's 403 over HTTP, ADMIN control 2xx (`balance.manager-deny.rbac.integration.spec.ts`); grant: none
- [x] `getTotalEarned` — no-roles (guard no-op: service must check) — **MANAGER-specific** — PR 2: MANAGER refused with the handler's 403 over HTTP, ADMIN control 2xx (`balance.manager-deny.rbac.integration.spec.ts`); grant: PR 9 (`getTotalEarned` MANAGER branch)
- [x] `list` — no-roles (guard no-op: service must check); role-branch — **ADMIN only** — PR 2: MANAGER refused with the handler's 403 over HTTP, ADMIN control 2xx (`balance.manager-deny.rbac.integration.spec.ts`); grant: none

#### `apps/api/src/finance/balance.service.ts`

- [x] `add` — admin-cmp; role-branch — **ADMIN only** — PR 2: reached only by the balance handlers, which refuse MANAGER over HTTP (`balance.manager-deny.rbac.integration.spec.ts`); grant: none
- [x] `assertCanListPendingObligations` — admin-cmp — **ADMIN only** — PR 2: reached only by the balance handlers, which refuse MANAGER over HTTP (`balance.manager-deny.rbac.integration.spec.ts`); grant: none
- [x] `assertCanReadAdminBalance` — admin-cmp — **ADMIN only** — PR 2: reached only by the balance handlers, which refuse MANAGER over HTTP (`balance.manager-deny.rbac.integration.spec.ts`); grant: none
- [x] `assertCanReadSeniorBalance` — admin-cmp; role-branch — **ADMIN only** — PR 2: reached only by the balance handlers, which refuse MANAGER over HTTP (`balance.manager-deny.rbac.integration.spec.ts`); grant: none
- [x] `assertCanReadTotalEarned` — admin-cmp — **MANAGER-specific** — PR 2: MANAGER branch throws Forbidden (`balance.total-earned-salary-roles.spec.ts`, AC 4); grant: PR 9 (`getTotalEarned` MANAGER branch)

#### `apps/api/src/finance/company-account.controller.ts`

- [x] `createDividend` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `getAccount` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `getDepositStatus` — @Roles('SENIOR', 'DROP', 'ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `submitDeposit` — @Roles('SENIOR', 'DROP') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `updateRequisites` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `updateWallet` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none

#### `apps/api/src/finance/company-account.service.ts`

- [x] `currentUser` — admin-cmp; role-branch — **ADMIN only** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: none
- [x] `eq` — admin-cmp — **ADMIN only** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: none
- [x] `getAccount` — admin-cmp — **ADMIN only** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: none
- [x] `getDepositStatus` — admin-cmp — **ADMIN only** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: none
- [x] `updateWallet` — admin-cmp — **ADMIN only** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: none

#### `apps/api/src/finance/company-obligations.util.ts`

- [x] `dbtx` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7b

#### `apps/api/src/finance/drop-self.service.ts`

- [x] `getDropSelfPayments` — role-branch — **ADMIN only** — PR 2: reached only by the drop-self handlers, which refuse MANAGER over HTTP (`finance.manager-deny.rbac.integration.spec.ts` sweep); re-classed ADMIN only in review round 1: DROP self-service figures; the plan gives the MANAGER no DROP self surface; grant: none
- [x] `getDropSelfSummary` — role-branch — **ADMIN only** — PR 2: reached only by the drop-self handlers, which refuse MANAGER over HTTP (`finance.manager-deny.rbac.integration.spec.ts` sweep); re-classed ADMIN only in review round 1: DROP self-service figures; the plan gives the MANAGER no DROP self surface; grant: none
- [x] `query` — role-branch — **ADMIN only** — PR 2: reached only by the drop-self handlers, which refuse MANAGER over HTTP (`finance.manager-deny.rbac.integration.spec.ts` sweep); re-classed ADMIN only in review round 1: DROP self-service figures; the plan gives the MANAGER no DROP self surface; grant: none

#### `apps/api/src/finance/edit-cascade.service.ts`

- [x] `currentUser` — admin-cmp — **ADMIN only** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: none

#### `apps/api/src/finance/finance-predicates.util.ts`

- [x] `isInternalCompanySide` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: only caller `mapTx` never maps a row for MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7b

#### `apps/api/src/finance/income-compliance.util.ts`

- [x] `currentUser` — admin-cmp — **ADMIN only** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: none

#### `apps/api/src/finance/income-receipt.service.ts`

- [x] `assertTransactionWritable` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: senior-income edit and receipt attach on a seeded row: MANAGER 403, row unchanged (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7b
- [x] `currentUser` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: senior-income edit and receipt attach on a seeded row: MANAGER 403, row unchanged (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7b

#### `apps/api/src/finance/onchain-claim.service.ts`

- [x] `currentUser` — admin-cmp — **ADMIN only** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: none
- [x] `inspectOnChainHash` — admin-cmp — **ADMIN only** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: none

#### `apps/api/src/finance/payout-confirmation.service.ts`

- [x] `currentUser` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7b
- [x] `readBack` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7b

#### `apps/api/src/finance/payout-request-read.service.ts`

- [x] `findPayoutRequest` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER payout list is `[]` while ADMIN sees the seeded row; detail refused (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7a
- [x] `findPayoutRequests` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER payout list is `[]` while ADMIN sees the seeded row; detail refused (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7a

#### `apps/api/src/finance/payout-request.service.ts`

- [x] `currentUser` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7a

#### `apps/api/src/finance/payout-settlement.service.ts`

- [x] `currentUser` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7b

#### `apps/api/src/finance/pending-settlement.controller.ts`

- [x] `listCompany` — @Roles('ADMIN') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 7b
- [x] `listSenior` — @Roles('ADMIN', 'SENIOR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 7b
- [x] `settleCompanyBySourceTransaction` — @Roles('ADMIN') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 7b

#### `apps/api/src/finance/pending-settlement.service.ts`

- [x] `actor` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7b
- [x] `conjuncts` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7b
- [x] `listCompanyObligations` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7b
- [x] `listSeniorObligations` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7b

#### `apps/api/src/finance/project-finance-settings.service.ts`

- [x] `currentUser` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 5a
- [x] `getProjectFinanceSettings` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 5a

#### `apps/api/src/finance/salary-payment.service.ts`

- [x] `assertTransactionWritable` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7b
- [x] `createMonthlySalaries` — db-role — **ADMIN or MANAGER-in-scope** — PR 2: the monthly salary cron accrues no salary for an active MANAGER with a monthly salary set; the active HR employee beside him is paid (`apps/api/src/finance/salary-archived-receiver.integration.spec.ts` AC1, `ACTIVE_MANAGER_ID`); MANAGER salary accrual is not in PR 2; grant: PR 5c (salary cron)
- [x] `currentUser` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7b

#### `apps/api/src/finance/salary.service.ts`

- [x] `Array` — db-role — **ADMIN or MANAGER-in-scope** — PR 2: same test: the HR receiver read (`eq(role, 'HR')`) never picks the MANAGER (`salary-archived-receiver.integration.spec.ts`); grant: PR 5c
- [x] `currentUser` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 5c
- [x] `project` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the project-salary branch is JUNIOR-only: a MANAGER member of an ACTIVE project accrues nothing, the JUNIOR beside him does (`apps/api/src/finance/junior-salary-draft-project-guard.unit.spec.ts`); grant: PR 5c
- [x] `query` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 5c

#### `apps/api/src/finance/senior-drop-income.service.ts`

- [x] `currentUser` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 5b

#### `apps/api/src/finance/summary.service.ts`

- [x] `allTxs` — db-role — **ADMIN only** — PR 2: reached only by summary handlers, which refuse MANAGER over HTTP (`finance.manager-deny.rbac.integration.spec.ts` sweep); grant: none
- [x] `dropBalances` — db-role — **ADMIN only** — PR 2: reached only by summary handlers, which refuse MANAGER over HTTP (`finance.manager-deny.rbac.integration.spec.ts` sweep); grant: none
- [x] `getSeniorSummary` — admin-cmp — **ADMIN only** — PR 2: reached only by summary handlers, which refuse MANAGER over HTTP (`finance.manager-deny.rbac.integration.spec.ts` sweep); grant: none
- [x] `getSummary` — admin-cmp — **MANAGER-specific** — PR 2: reached only by summary handlers, which refuse MANAGER over HTTP (`finance.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 7b (HOLDING by user and period) / PR 9 (stats card)

#### `apps/api/src/finance/transaction-date-policy.ts`

- [x] `BACKDATE_EXEMPT_ROLES` — role-branch — **ADMIN only** — PR 2: every write handler that applies it refuses MANAGER over HTTP (`finance.manager-deny.rbac.integration.spec.ts` sweep); grant: none

#### `apps/api/src/finance/transaction-entry.service.ts`

- [x] `assertSalaryCreationIntent` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7b
- [x] `currentUser` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7b

#### `apps/api/src/finance/transaction-mapper.util.ts`

- [x] `mapTx` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: never maps a row for MANAGER: list `[]`, row read refused (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7a
- [x] `seniorSharePercentSource` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: never maps a row for MANAGER: list `[]`, row read refused (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7a

#### `apps/api/src/finance/transaction-trash.service.ts`

- [x] `adminDeleteTransaction` — admin-cmp — **ADMIN only** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: none
- [x] `currentUser` — admin-cmp — **ADMIN only** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: none
- [x] `restoreTransactionRow` — admin-cmp — **ADMIN only** — PR 2: reached only by handlers the finance sweep shows refusing MANAGER (`finance.manager-deny.rbac.integration.spec.ts`); grant: none

#### `apps/api/src/finance/transaction-visibility.util.ts`

- [x] `assertTransactionReadAccess` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER row read refused, seeded row (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7a
- [x] `isPrivilegedViewer` — admin-cmp — **ADMIN only** — PR 2: MANAGER row read refused, seeded row (`finance.manager-deny.rbac.integration.spec.ts`); grant: none

#### `apps/api/src/finance/transactions.controller.ts`

- [x] `adminDelete` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `adminEdit` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `attachReceipt` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: seeded row, valid body: MANAGER 403, row unchanged (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7b
- [x] `backfillSalaryMonth` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `confirmPayout` — @Roles('ADMIN') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 7b
- [x] `create` — @Roles('SENIOR', 'DROP') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 7b
- [x] `createAdminIncome` — @Roles('ADMIN') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 7b
- [x] `createAdminTransfer` — @Roles('ADMIN') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 7b
- [x] `createDropIncome` — @Roles('DROP') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 7b
- [x] `createExpense` — @Roles('ADMIN') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 7b
- [x] `createSalary` — @Roles('ADMIN') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 7b
- [x] `createSeniorIncome` — @Roles('SENIOR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 7b
- [x] `declareUsdtProjectIncome` — @Roles('ADMIN') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 7b
- [x] `findAll` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER list is `[]` while ADMIN sees the seeded row (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7a
- [x] `findOne` — @Roles('ADMIN', 'SENIOR', 'DROP'); no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: seeded row: ADMIN 200, MANAGER 403 (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7a
- [x] `get` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused with the handler's 403 over HTTP (`finance.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 5a
- [x] `getAuditLog` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `getDropSelfIncomes` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: MANAGER refused with the handler's 403 over HTTP (`finance.manager-deny.rbac.integration.spec.ts` sweep); re-classed ADMIN only in review round 1: a DROP self endpoint; the plan gives the MANAGER no DROP self surface; grant: none
- [x] `getDropSelfPayments` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: MANAGER refused with the handler's 403 over HTTP (`finance.manager-deny.rbac.integration.spec.ts` sweep); re-classed ADMIN only in review round 1: a DROP self endpoint; the plan gives the MANAGER no DROP self surface; grant: none
- [x] `getDropSelfSummary` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: MANAGER refused with the handler's 403 over HTTP (`finance.manager-deny.rbac.integration.spec.ts` sweep); re-classed ADMIN only in review round 1: a DROP self endpoint; the plan gives the MANAGER no DROP self surface; grant: none
- [x] `getEditCascadePreview` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `getExchangeRate` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: owner decision 2026-11-29, an explicit exception to AC 2: the public FX rate stays open to every authenticated role, MANAGER included (no role branch). MANAGER gets 200 with the rate of a persisted day (`apps/api/src/finance/finance.manager-deny.rbac.integration.spec.ts` "exchange rate: the MANAGER gets 200 and the rate itself"), and the handler answers a malformed date with `FINANCE_DATE_FORMAT_INVALID` 400 (same spec); grant: open to every role here (owner decision 2026-11-29: the rate is public data, an explicit exception to AC 2)
- [x] `getIncomeCompliance` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `getSalaryMonthGap` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `getSalaryParts` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `getSeniorSummary` — @Roles('SENIOR', 'ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `getSummary` — @Roles('ADMIN') — **MANAGER-specific** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 7b (HOLDING by user and period) / PR 9 (stats card)
- [x] `inspectOnChainHash` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `manualConfirm` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `pay` — @Roles('SENIOR', 'DROP') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 7b
- [x] `paySalary` — @Roles('ADMIN') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 7b
- [x] `releaseOnChainHash` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `restore` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `updateDropIncome` — @Roles('DROP') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 7b
- [x] `updateSeniorIncome` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: seeded row: MANAGER 403, row unchanged (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7b
- [x] `upsert` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: MANAGER refused with the handler's 403 over HTTP (`finance.manager-deny.rbac.integration.spec.ts` sweep); re-classed ADMIN only in review round 1: the project finance-settings setter; plan PR 5a keeps these setters ADMIN only; grant: none
- [x] `validate` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none

#### `apps/api/src/finance/transactions.service.ts`

- [x] `allTxs` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER list is `[]`, row read refused (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7a
- [x] `currentUser` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER list is `[]`, row read refused (`finance.manager-deny.rbac.integration.spec.ts`); grant: PR 7a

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

- [x] `currentUser` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing the MANAGER with RolesGuard 403 before the body (`interviews.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b
- [x] `getAccessibleSeniorIds` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing the MANAGER with RolesGuard 403 before the body (`interviews.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b

#### `apps/api/src/interviews/interviews.controller.ts`

- [x] `assertNotDrop` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: every handler of the module refuses the onboarded MANAGER over HTTP: RolesGuard 403 before the handler body (`interviews.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b
- [x] `boardSeniors` — @Roles('ADMIN', 'SENIOR', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b
- [x] `create` — @Roles('ADMIN', 'SENIOR', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b
- [x] `findBySenior` — @Roles('ADMIN', 'SENIOR', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b
- [x] `hrSummary` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b
- [x] `move` — @Roles('ADMIN', 'SENIOR', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b
- [x] `remove` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b
- [x] `update` — @Roles('ADMIN', 'SENIOR', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b

#### `apps/api/src/interviews/interviews.service.ts`

- [x] `accessibleSeniorIds` — admin-cmp; db-role — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing the MANAGER with RolesGuard 403 before the body (`interviews.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b
- [x] `create` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing the MANAGER with RolesGuard 403 before the body (`interviews.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b
- [x] `currentUser` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing the MANAGER with RolesGuard 403 before the body (`interviews.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b
- [x] `getBoardSeniors` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing the MANAGER with RolesGuard 403 before the body (`interviews.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b
- [x] `getHrSummary` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing the MANAGER with RolesGuard 403 before the body (`interviews.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b
- [x] `projectScope` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing the MANAGER with RolesGuard 403 before the body (`interviews.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b
- [x] `remove` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing the MANAGER with RolesGuard 403 before the body (`interviews.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b

#### `apps/api/src/invoices/invoice-creation.service.ts`

- [x] `earliestLinkedIncome` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: a MANAGER counterparty gets no contract number (the linked-income lookup is skipped) (`apps/api/src/finance/invoice-creation.service.spec.ts` "a MANAGER counterparty has no contract number"); grant: PR 3b

#### `apps/api/src/invoices/invoice-query.service.ts`

- [x] `isNotNull` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing MANAGER (`documents.manager-deny.rbac.integration.spec.ts`; finance sweep for the transactions importer): he sees his own rows only, another user's row refused; grant: PR 3b

#### `apps/api/src/invoices/invoice-view-access.util.ts`

- [x] `assertCanViewInvoice` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing MANAGER (`documents.manager-deny.rbac.integration.spec.ts`; finance sweep for the transactions importer): he sees his own rows only, another user's row refused; grant: PR 3b

#### `apps/api/src/invoices/invoices.controller.ts`

- [x] `detail` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused (403/404, never the onboarding block, never the other user's row) on real SENIOR rows the ADMIN control reaches; self endpoints answer his own rows only (`documents.manager-deny.rbac.integration.spec.ts`); grant: PR 3b
- [x] `list` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused (403/404, never the onboarding block, never the other user's row) on real SENIOR rows the ADMIN control reaches; self endpoints answer his own rows only (`documents.manager-deny.rbac.integration.spec.ts`); grant: PR 3b
- [x] `sign` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused (403/404, never the onboarding block, never the other user's row) on real SENIOR rows the ADMIN control reaches; self endpoints answer his own rows only (`documents.manager-deny.rbac.integration.spec.ts`); grant: PR 3b

#### `apps/api/src/invoices/invoices.service.ts`

- [x] `getAdminId` — db-role — **ADMIN only** — PR 2: reached only through handlers refusing MANAGER (`documents.manager-deny.rbac.integration.spec.ts`; finance sweep for the transactions importer): he sees his own rows only, another user's row refused; grant: none
- [x] `inArray` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing MANAGER (`documents.manager-deny.rbac.integration.spec.ts`; finance sweep for the transactions importer): he sees his own rows only, another user's row refused; grant: PR 3b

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

- [x] `reason` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: role-change producers: MANAGER to SENIOR and SENIOR to MANAGER enqueue a roster recompute; MANAGER to JUNIOR and ADMIN to MANAGER do nothing; `markSeniorDirty` ignores a MANAGER (`apps/api/src/job-sourcing/dirty-producers.spec.ts`); grant: PR 3b

#### `apps/api/src/job-sourcing/funnel/evaluate.ts`

- [x] `projectionsForViewer` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: `Viewer` excludes MANAGER at the type level (`expectTypeOf` never), and a forced MANAGER viewer gets no projection while ADMIN does (`apps/api/src/job-sourcing/funnel/evaluate.spec.ts`); grant: PR 3b

#### `apps/api/src/job-sourcing/health/active-admins.ts`

- [x] `activeAdminIds` — db-role — **ADMIN only** — PR 2: source-health alerts go to active ADMINs only: a MANAGER is not a recipient (`apps/api/src/job-sourcing/health/source-health-alerts.integration.spec.ts` AC1); grant: none

#### `apps/api/src/job-sourcing/job-sourcing.controller.ts`

- [x] `collect` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `createExclusion` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b
- [x] `deleteExclusion` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b
- [x] `listExclusions` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b
- [x] `listSources` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `listSuggestions` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b
- [x] `openOpportunity` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b
- [x] `updateStatus` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b

#### `apps/api/src/job-sourcing/job-sourcing.service.ts`

- [x] `assertCanManageGlobal` — admin-cmp — **ADMIN only** — PR 2: MANAGER is refused the global exclusion list with the ADMIN/HR 403 (`apps/api/src/job-sourcing/job-sourcing-rbac.integration.spec.ts` "MANAGER: no public method serves him"); grant: none
- [x] `assertCanManageSources` — admin-cmp — **ADMIN only** — PR 2: same test: MANAGER is refused source management with the service refusal 403 (`job-sourcing-rbac.integration.spec.ts`); grant: none
- [x] `assertNotSenior` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER is not a senior, so `assertNotSenior` lets him on; every later check refuses him (403 or the uniform 404) (`job-sourcing-rbac.integration.spec.ts` MANAGER per-method test); grant: PR 3b
- [x] `findEligibleSeniorIds` — db-role — **ADMIN or MANAGER-in-scope** — PR 2: an active MANAGER team member is no eligible senior; the SENIOR beside him is (`apps/api/src/job-sourcing/job-sourcing-rbac.integration.spec.ts` "MANAGER: an active team member is no eligible senior", via `findSeniorsForTesting`); grant: PR 3b
- [x] `notFound` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER falls to the uniform `JOB_OPPORTUNITY_NOT_FOUND` 404 on an opportunity a live SENIOR matches; ADMIN opens it (`apps/api/src/job-sourcing/runtime/roster-roles.integration.spec.ts` "MANAGER: openOpportunity ... is the uniform 404"); grant: PR 3b
- [x] `user` — admin-cmp; db-role; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: same test: the live-senior join (`u.role = 'SENIOR'`) and the ADMIN/HR branches leave MANAGER with the 404 (`roster-roles.integration.spec.ts`); grant: PR 3b

#### `apps/api/src/job-sourcing/queue/job-queue.controller.ts`

- [x] `cancel` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b
- [x] `card` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b
- [x] `createManualCard` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b
- [x] `dismiss` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b
- [x] `grantTeamTriage` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `list` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b
- [x] `opened` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b
- [x] `parseManual` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b
- [x] `pickManual` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b
- [x] `recompute` — @Roles('ADMIN') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b
- [x] `revokeTeamTriage` — @Roles('ADMIN') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b
- [x] `seniorOptions` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b
- [x] `seniors` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b
- [x] `sources` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b
- [x] `submit` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b
- [x] `subscribeTeamTriage` — @Roles('ADMIN') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b
- [x] `suppress` — @Roles('ADMIN') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b
- [x] `undo` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b
- [x] `unsubscribeTeamTriage` — @Roles('ADMIN') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b

#### `apps/api/src/job-sourcing/queue/job-queue.service.ts`

- [x] `query` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing the MANAGER with RolesGuard 403 before the body (`interviews.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b

#### `apps/api/src/job-sourcing/queue/queue-actions.service.ts`

- [x] `VALUES` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing the MANAGER with RolesGuard 403 before the body (`interviews.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b
- [x] `lockActor` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing the MANAGER with RolesGuard 403 before the body (`interviews.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b
- [x] `scopeTeamId` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing the MANAGER with RolesGuard 403 before the body (`interviews.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b

#### `apps/api/src/job-sourcing/queue/queue-recompute.service.ts`

- [x] `enqueue` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER cannot enqueue a recompute: refused (`apps/api/src/job-sourcing/queue/queue-recompute.service.spec.ts` refusal it.each); grant: PR 3b

#### `apps/api/src/job-sourcing/queue/queue-scope.service.ts`

- [x] `db` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER is a 403 on the queue and touches no data (`apps/api/src/job-sourcing/queue/queue-scope.service.spec.ts` "%s is a 403 and touches no data"); grant: PR 3b

#### `apps/api/src/job-sourcing/queue/queue-scope.ts`

- [x] `JOB_QUEUE_ROLES` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER is not a job-queue role (`apps/api/src/job-sourcing/queue/queue-scope.spec.ts` `isJobQueueRole` table, `['MANAGER', false]`); grant: PR 3b
- [x] `isJobQueueRole` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: same table (`queue-scope.spec.ts`); grant: PR 3b
- [x] `visibleOpportunityPredicate` — db-role — **ADMIN or MANAGER-in-scope** — PR 2: a LEAD match row copied for a MANAGER grants no visibility; the SENIOR's row does (`apps/api/src/job-sourcing/runtime/roster-roles.integration.spec.ts` "MANAGER: a LEAD match row stamped for him"); grant: PR 3b

#### `apps/api/src/job-sourcing/queue/senior-eligibility.ts`

- [x] `refuse` — db-role — **ADMIN or MANAGER-in-scope** — PR 2: `assertSeniorEligible` refuses a MANAGER with the uniform 404; the SENIOR of the same team passes (`apps/api/src/job-sourcing/runtime/roster-roles.integration.spec.ts`); grant: PR 3b

#### `apps/api/src/job-sourcing/runtime/recompute-inputs.ts`

- [x] `loadRoster` — db-role — **ADMIN or MANAGER-in-scope** — PR 2: the roster, a TEAM scope and the live versions carry the SENIOR, never the MANAGER beside him (`apps/api/src/job-sourcing/runtime/roster-roles.integration.spec.ts` "MANAGER: the roster, a TEAM scope"); grant: PR 3b

#### `apps/api/src/job-sourcing/store/canonical.store.ts`

- [x] `asAdminActor` — admin-cmp — **ADMIN only** — PR 2: the canonical store refuses a MANAGER at the actor mint (`apps/api/src/job-sourcing/store/canonical.store.integration.spec.ts` "refuses a MANAGER at the mint"); grant: none
- [x] `assertAdmin` — db-role — **ADMIN only** — PR 2: same test: an ADMIN demoted to MANAGER is refused at the database check with `ForbiddenActorError` (`canonical.store.integration.spec.ts`); grant: none

#### `apps/api/src/legends/legends.controller.ts`

- [x] `addEntry` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b
- [x] `getLegend` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b
- [x] `upsertLegend` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b

#### `apps/api/src/legends/legends.service.ts`

- [x] `canAccess` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b
- [x] `canReceiveDefaults` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b
- [x] `loadProject` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b

#### `apps/api/src/notifications/notifications.controller.ts`

- [x] `delete` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: self endpoint: answers his own rows only; another user's notification / approval is neither read, changed nor deleted (`notifications.manager-deny.rbac.integration.spec.ts`); grant: PR 2 (self endpoint, granted here)
- [x] `getPreferences` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: self endpoint: answers his own rows only; another user's notification / approval is neither read, changed nor deleted (`notifications.manager-deny.rbac.integration.spec.ts`); grant: PR 2 (self endpoint, granted here)
- [x] `list` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: self endpoint: answers his own rows only; another user's notification / approval is neither read, changed nor deleted (`notifications.manager-deny.rbac.integration.spec.ts`); grant: PR 2 (self endpoint, granted here)
- [x] `markAllRead` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: self endpoint: answers his own rows only; another user's notification / approval is neither read, changed nor deleted (`notifications.manager-deny.rbac.integration.spec.ts`); grant: PR 2 (self endpoint, granted here)
- [x] `markRead` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: self endpoint: answers his own rows only; another user's notification / approval is neither read, changed nor deleted (`notifications.manager-deny.rbac.integration.spec.ts`); grant: PR 2 (self endpoint, granted here)
- [x] `updatePreferences` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: self endpoint: answers his own rows only; another user's notification / approval is neither read, changed nor deleted (`notifications.manager-deny.rbac.integration.spec.ts`); grant: PR 2 (self endpoint, granted here)

#### `apps/api/src/onboarding/onboarding.controller.ts`

- [x] `status` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused (403/404, never the onboarding block, never the other user's row) on real SENIOR rows the ADMIN control reaches; self endpoints answer his own rows only (`documents.manager-deny.rbac.integration.spec.ts`); grant: PR 2 (self endpoint, granted here)

#### `apps/api/src/onboarding/onboarding.service.ts`

- [x] `getStatus` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing MANAGER (`documents.manager-deny.rbac.integration.spec.ts`; finance sweep for the transactions importer): he sees his own rows only, another user's row refused; grant: PR 2 (self endpoint, granted here)

#### `apps/api/src/pending/pending.controller.ts`

- [x] `getPending` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: self endpoint: answers his own rows only; another user's notification / approval is neither read, changed nor deleted (`notifications.manager-deny.rbac.integration.spec.ts`); grant: PR 2 (self endpoint, granted here)

#### `apps/api/src/pending/pending.service.ts`

- [x] `proposedByMe` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: self endpoint: answers his own rows only; another user's notification / approval is neither read, changed nor deleted (`notifications.manager-deny.rbac.integration.spec.ts`); grant: PR 2 (self endpoint, granted here)

#### `apps/api/src/projects/project-access.service.ts`

- [x] `assertAccess` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `user` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `apps/api/src/projects/project-archive.service.ts`

- [x] `archive` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `eq` — db-role — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `getArchiveImpact` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `unarchive` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `apps/api/src/projects/project-interview-seed.service.ts`

- [x] `u` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: a MANAGER teammate is not seated as an interviewer; only the HR is (`apps/api/src/projects/project-interview-seed.service.unit.spec.ts`); grant: PR 3

#### `apps/api/src/projects/project-map.util.ts`

- [x] `(module scope)` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `isJuniorMember` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `pendingApproverIdsByProjectId` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `apps/api/src/projects/project-members.service.ts`

- [x] `addMember` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `isNull` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `removeMember` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `apps/api/src/projects/project-members.util.ts`

- [x] `assertCanAddMember` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `assertCanRemoveMember` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `assertNoActiveJunior` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `apps/api/src/projects/project-read.service.ts`

- [x] `project` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `apps/api/src/projects/project-scoped-read.service.ts`

- [x] `eq` — db-role — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `findDropOwnProjects` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `project` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `apps/api/src/projects/project-share-change.service.ts`

- [x] `cancelSeniorShareChange` — admin-cmp — **ADMIN only** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: none

#### `apps/api/src/projects/project-team.util.ts`

- [x] `drop` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `hrs` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `teamRows` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `apps/api/src/projects/project-update-data.util.ts`

- [x] `db` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `role` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `apps/api/src/projects/project-visibility.util.ts`

- [x] `canSeePendingSeniorShare` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `apps/api/src/projects/projects.controller.ts`

- [x] `addMember` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3
- [x] `approveDraft` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3
- [x] `approveSeniorShareChange` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: none
- [x] `archive` — @Roles('ADMIN') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3
- [x] `archiveImpact` — @Roles('ADMIN') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3
- [x] `auditLog` — @Roles('ADMIN'); admin-cmp — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `cancelSeniorShareChange` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: none
- [x] `create` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3
- [x] `findAll` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER list is `[]` while ADMIN sees the seeded project (`projects.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `findDropOwnProjects` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3
- [x] `findOne` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3
- [x] `getHrContact` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3
- [x] `rejectDraft` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3
- [x] `rejectSeniorShareChange` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: none
- [x] `removeMember` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3
- [x] `unarchive` — @Roles('ADMIN') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3
- [x] `update` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3

#### `apps/api/src/projects/projects.service.ts`

- [x] `assertFinanceFieldsAllowed` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `eq` — db-role — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `findAll` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `isNull` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `apps/api/src/resumes/resume-access.ts`

- [x] `(module scope)` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: every resume handler refuses MANAGER on a real senior with a resume row (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b
- [x] `mode` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: every resume handler refuses MANAGER on a real senior with a resume row (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b

#### `apps/api/src/resumes/resumes.controller.ts`

- [x] `confirm` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused with the handler's 403 over HTTP on a real senior's id, bodies that pass Zod (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b
- [x] `editStaged` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused with the handler's 403 over HTTP on a real senior's id, bodies that pass Zod (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b
- [x] `get` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused with the handler's 403 over HTTP on a real senior's id, bodies that pass Zod (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b
- [x] `getPdf` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused with the handler's 403 over HTTP on a real senior's id, bodies that pass Zod (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b
- [x] `getSource` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused with the handler's 403 over HTTP on a real senior's id, bodies that pass Zod (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b
- [x] `getStagedPdf` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: real staged row: MANAGER gets the hiding 404, ADMIN gets past it (`users.manager-deny.rbac.integration.spec.ts`); grant: PR 3b
- [x] `ingestText` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused with the handler's 403 over HTTP on a real senior's id, bodies that pass Zod (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b
- [x] `regenerateStaged` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused with the handler's 403 over HTTP on a real senior's id, bodies that pass Zod (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b
- [x] `remove` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused with the handler's 403 over HTTP on a real senior's id, bodies that pass Zod (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b
- [x] `submit` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused with the handler's 403 over HTTP on a real senior's id, bodies that pass Zod (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b
- [x] `update` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused with the handler's 403 over HTTP on a real senior's id, bodies that pass Zod (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b
- [x] `updateFacts` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused with the handler's 403 over HTTP on a real senior's id, bodies that pass Zod (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b
- [x] `updateHeader` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused with the handler's 403 over HTTP on a real senior's id, bodies that pass Zod (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b
- [x] `updateLayout` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused with the handler's 403 over HTTP on a real senior's id, bodies that pass Zod (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b
- [x] `updateTemplate` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused with the handler's 403 over HTTP on a real senior's id, bodies that pass Zod (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b
- [x] `uploadSource` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused with the handler's 403 over HTTP on a real senior's id, bodies that pass Zod (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b

#### `apps/api/src/resumes/resumes.service.ts`

- [x] `where` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by users handlers the sweep shows refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`); grant: PR 3b

#### `apps/api/src/tailored-resumes/tailored-resumes.controller.ts`

- [x] `detail` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b (plan Q-E: tailored resumes)
- [x] `edit` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b (plan Q-E: tailored resumes)
- [x] `generate` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b (plan Q-E: tailored resumes)
- [x] `list` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b (plan Q-E: tailored resumes)
- [x] `pdf` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b (plan Q-E: tailored resumes)

#### `apps/api/src/teams/team-access.util.ts`

- [x] `allProjects` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: explicit MANAGER throw before the membership return (`teams.drop.spec.ts`); grant: PR 3
- [x] `isHrOfTeam` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `apps/api/src/teams/team-archive.util.ts`

- [x] `and` — db-role; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `archiveTeam` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `currentUser` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `apps/api/src/teams/team-mapping.util.ts`

- [x] `currentUser` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `filteredJuniorMembers` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `juniorMembers` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `mapDropTeam` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `apps/api/src/teams/team-membership.util.ts`

- [x] `currentUser` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `apps/api/src/teams/team-notifications.util.ts`

- [x] `title` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `apps/api/src/teams/teams.controller.ts`

- [x] `addMember` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3
- [x] `archive` — @Roles('ADMIN') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3
- [x] `archiveImpact` — @Roles('ADMIN') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3
- [x] `auditLog` — @Roles('ADMIN'); admin-cmp — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `create` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3
- [x] `findAll` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: empty list over real HTTP, MANAGER seeded as an active member (`teams.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `findOne` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: 403 over real HTTP, MANAGER seeded as an active member (`teams.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `removeMember` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3
- [x] `rotateSenior` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3
- [x] `unarchive` — @Roles('ADMIN') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3
- [x] `update` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on real rows (draft project, DROP team, ADMIN-created credential) with Zod-valid bodies: 403, or the module's hiding 404 where the ADMIN control reaches the same row (`projects.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3

#### `apps/api/src/teams/teams.service.ts`

- [x] `and` — db-role — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `create` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through projects / teams handlers the sweep shows refusing MANAGER, and the users handlers that refuse him (user creation / archive) (`projects.manager-deny.rbac.integration.spec.ts`, `users.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `currentUser` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: explicit MANAGER deny via `assertAccess` (`teams.drop.spec.ts`); grant: PR 3
- [x] `findAll` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: explicit MANAGER branch `filtered = []` (`teams.drop.spec.ts`, MANAGER seeded as member); grant: PR 3

#### `apps/api/src/telemetry/telemetry.controller.ts`

- [x] `reportError` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: public intake: the MANAGER call is accepted (204) and returns no data (`notifications.manager-deny.rbac.integration.spec.ts`); grant: none
- [x] `reportEvents` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: public intake: the MANAGER call is accepted (204) and returns no data (`notifications.manager-deny.rbac.integration.spec.ts`); grant: none

#### `apps/api/src/test/create-user-harness.ts`

- [x] `baseInput` — role-branch — **ADMIN only (default-deny)** — PR 2: no product role branch: a test helper whose default role is JUNIOR; it grants nothing at runtime; grant: none

#### `apps/api/src/tos/tos.controller.ts`

- [x] `accept` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: MANAGER refused (403/404, never the onboarding block, never the other user's row) on real SENIOR rows the ADMIN control reaches; self endpoints answer his own rows only (`documents.manager-deny.rbac.integration.spec.ts`); grant: none
- [x] `current` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: MANAGER refused (403/404, never the onboarding block, never the other user's row) on real SENIOR rows the ADMIN control reaches; self endpoints answer his own rows only (`documents.manager-deny.rbac.integration.spec.ts`); grant: none
- [x] `list` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `previewPdf` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `publish` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none

#### `apps/api/src/users/admin-user-update.service.ts`

- [x] `assertAssignableRoleOnChange` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by users handlers the sweep shows refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `assertSeniorOnlyRoles` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by users handlers the sweep shows refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `assertSeniorRoleFloor` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by users handlers the sweep shows refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `apps/api/src/users/drop-creation.service.ts`

- [x] `actor` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only by users handlers the sweep shows refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `apps/api/src/users/profile-view.util.ts`

- [x] `filteredUser` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: a real senior's profile 403 for MANAGER, own profile 200 (`users.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `apps/api/src/users/rejoin-team.service.ts`

- [x] `rejoinTeam` — role-branch — **ADMIN only** — PR 2: reached only by users handlers the sweep shows refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`); grant: none

#### `apps/api/src/users/role-guards.util.ts`

- [x] `assertAssignableRole` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused as a change target (`role-guards.util.spec.ts`); grant: PR 3
- [x] `assertSeniorOnlyRoles` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: target-role rules for every role, MANAGER included, in an exhaustive `Record<Role,…>` table (`role-guards.util.spec.ts`); reached only from user writes the MANAGER is refused (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3
- [x] `assertSeniorRoleFloor` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: target-role rules for every role, MANAGER included, in an exhaustive `Record<Role,…>` table (`role-guards.util.spec.ts`); reached only from user writes the MANAGER is refused (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3
- [x] `currentRole` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: no change into or out of MANAGER (`role-guards.util.spec.ts`); grant: PR 3
- [x] `requestedRole` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: no change into or out of MANAGER (`role-guards.util.spec.ts`); grant: PR 3
- [x] `target` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: target-role rules for every role, MANAGER included, in an exhaustive `Record<Role,…>` table (`role-guards.util.spec.ts`); reached only from user writes the MANAGER is refused (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3

#### `apps/api/src/users/salary.service.ts`

- [x] `set` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by users handlers the sweep shows refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `apps/api/src/users/senior-availability.controller.ts`

- [x] `get` — @Roles('ADMIN', 'SENIOR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3
- [x] `set` — @Roles('ADMIN', 'SENIOR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3

#### `apps/api/src/users/senior-availability.service.ts`

- [x] `authorize` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused on a real senior's availability read and write (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3

#### `apps/api/src/users/senior-share-change.service.ts`

- [x] `cancelSeniorShareChange` — admin-cmp — **ADMIN only** — PR 2: cancel refused by the sweep; approve / reject refused on a live proposal (`users.manager-deny.rbac.integration.spec.ts`); grant: none

#### `apps/api/src/users/team-members-preview.service.ts`

- [x] `eq` — db-role — **ADMIN or MANAGER-in-scope** — PR 2: reached only by users handlers the sweep shows refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `isNull` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by users handlers the sweep shows refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `ne` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by users handlers the sweep shows refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `rows` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by users handlers the sweep shows refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `seniorIds` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by users handlers the sweep shows refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `apps/api/src/users/team-reconcile.service.ts`

- [x] `activeMembers` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only from ADMIN user writes refused to the MANAGER over HTTP (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3

#### `apps/api/src/users/user-archive.service.ts`

- [x] `actor` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by archive handlers the users and teams sweeps show refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`, `projects.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `archive` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by archive handlers the users and teams sweeps show refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`, `projects.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `getArchiveImpact` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by archive handlers the users and teams sweeps show refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`, `projects.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `ne` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by archive handlers the users and teams sweeps show refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`, `projects.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `unarchivePairTx` — role-branch — **ADMIN only** — PR 2: reached only by archive handlers the users and teams sweeps show refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`, `projects.manager-deny.rbac.integration.spec.ts`); grant: none

#### `apps/api/src/users/user-creation.service.ts`

- [x] `assertSeniorOnlyRoles` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by users handlers the sweep shows refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `assertTeamStaff` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by users handlers the sweep shows refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `createUser` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by users handlers the sweep shows refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `enrolledHrIds` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by users handlers the sweep shows refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `locale` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by users handlers the sweep shows refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `memberIds` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by users handlers the sweep shows refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `apps/api/src/users/user-profile.service.ts`

- [x] `data` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: a real senior's profile 403 for MANAGER, own profile 200 (`users.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `apps/api/src/users/user-update.util.ts`

- [x] `set` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by users handlers the sweep shows refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `apps/api/src/users/user-write.util.ts`

- [x] `predicates` — db-role; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only from user writes refused to the MANAGER over HTTP (`users.manager-deny.rbac.integration.spec.ts` sweep: users, salary, senior-share approve/reject); grant: PR 3
- [x] `set` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only from user writes refused to the MANAGER over HTTP (`users.manager-deny.rbac.integration.spec.ts` sweep: users, salary, senior-share approve/reject); grant: PR 3

#### `apps/api/src/users/users-access.service.ts`

- [x] `(module scope)` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: a real senior's profile 403 for MANAGER, own profile 200 (`users.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `fields` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER self flags pinned, salary / share flags false (`users-access.service.spec.ts`); grant: PR 3
- [x] `getViewPermissions` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: exhaustive `Record<Role, …>` test; MANAGER self = overview + requisites, any other target = no tabs (`users-access.service.spec.ts`); grant: PR 3
- [x] `isHrInTargetTeam` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: opens only SENIOR / DROP / HR / JUNIOR targets; any other target role (MANAGER) reaches its `return false` (deny tail, `UsersAccessService.isHrInTargetTeam`). An HR who shares an active team with the MANAGER is refused his profile with 403 while the SENIOR teammate in the same team opens (`users.manager-deny.rbac.integration.spec.ts` "an HR teammate of the MANAGER is refused his profile"); a real senior's profile 403 for MANAGER, own profile 200 (same spec); grant: PR 3
- [x] `isNull` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: a real senior's profile 403 for MANAGER, own profile 200 (`users.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `apps/api/src/users/users-list.util.ts`

- [x] `withActiveProjectFlag` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only by users handlers the sweep shows refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `apps/api/src/users/users.controller.ts`

- [x] `approveSeniorShareChange` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: live proposal: MANAGER 404 `APPROVAL_NOT_FOUND_OR_CLOSED` (non-approver), proposal and share untouched (`users.manager-deny.rbac.integration.spec.ts`); grant: none
- [x] `archiveDrop` — @Roles('ADMIN') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3
- [x] `archiveImpact` — @Roles('ADMIN') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3
- [x] `archiveUser` — @Roles('ADMIN') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3
- [x] `cancelSeniorShareChange` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: MANAGER refused with the handler's 403 over HTTP on a real senior's id, bodies that pass Zod (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: none
- [x] `changePersonalEmail` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `changeRequisites` — @Roles('ADMIN'); admin-cmp — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `changeRole` — @Roles('ADMIN') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3
- [x] `changeSalary` — @Roles('ADMIN') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3
- [x] `createDrop` — @Roles('ADMIN') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3
- [x] `createSeniorAsHr` — role-branch — **ADMIN only** — PR 2: MANAGER refused with the handler's 403 over HTTP on a real senior's id, bodies that pass Zod (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: none
- [x] `createUser` — @Roles('ADMIN', 'HR'); admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3
- [x] `findAll` — admin-cmp; no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused with the handler's 403 over HTTP on a real senior's id, bodies that pass Zod (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3
- [x] `getAuditLog` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `getMe` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: self endpoint: 200 with his own row only (`users.manager-deny.rbac.integration.spec.ts`); grant: PR 2 (self endpoint, granted here)
- [x] `getProfile` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: own profile 200; a real senior's profile 403, no field leaked (`users.manager-deny.rbac.integration.spec.ts`); grant: PR 2 (own profile, granted here), another user's profile PR 3
- [x] `getSalaryMeta` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: self endpoint: 200, no other user's data (`users.manager-deny.rbac.integration.spec.ts`); grant: PR 2 (self endpoint, granted here)
- [x] `getUserTeam` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused with the handler's 403 over HTTP on a real senior's id, bodies that pass Zod (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3
- [x] `getUserTransactions` — @Roles('ADMIN'); admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 7a (money read scope)
- [x] `rejectSeniorShareChange` — no-roles (guard no-op: service must check) — **ADMIN only** — PR 2: live proposal: MANAGER 404 `APPROVAL_NOT_FOUND_OR_CLOSED` (non-approver), proposal and share untouched (`users.manager-deny.rbac.integration.spec.ts`); grant: none
- [x] `rejoinTeam` — no-roles (guard no-op: service must check); role-branch — **ADMIN only** — PR 2: MANAGER refused with the handler's 403 over HTTP on a real senior's id, bodies that pass Zod (`users.manager-deny.rbac.integration.spec.ts` sweep); grant: none
- [x] `resendPersonalEmailInvite` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `setNote` — @Roles('ADMIN') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3
- [x] `unarchiveUser` — @Roles('ADMIN') — **ADMIN only** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: none
- [x] `updateMe` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: self endpoint: writes his own row; an injected other id is ignored, the other row untouched (`users.manager-deny.rbac.integration.spec.ts`); grant: PR 2 (self endpoint, granted here)
- [x] `updateMeRequisites` — admin-cmp; no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: self endpoint: writes his own row; an injected other id is ignored, the other row untouched (`users.manager-deny.rbac.integration.spec.ts`); grant: PR 2 (self endpoint, granted here)
- [x] `updateUser` — @Roles('ADMIN') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3

#### `apps/api/src/users/users.service.ts`

- [x] `assertAdminTargetEditableForRoleChange` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: reached only from `changeRole`, refused to the MANAGER over HTTP (`users.manager-deny.rbac.integration.spec.ts` sweep); per-role rules in `role-guards.util.spec.ts`; grant: PR 3
- [x] `findAll` — db-role — **ADMIN or MANAGER-in-scope** — PR 2: reached only by users handlers the sweep shows refusing MANAGER (`users.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `rolesGuarded` — db-role — **ADMIN or MANAGER-in-scope** — PR 2: reached only from ADMIN user writes refused to the MANAGER over HTTP (`users.manager-deny.rbac.integration.spec.ts` sweep); per-role rules in `role-guards.util.spec.ts`; grant: PR 3

#### `apps/api/src/vacancies/applications.service.ts`

- [x] `actor` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER is refused the resume URL with 403 `ADMIN_HR_ONLY` and the preview with the uniform 404, like SENIOR (`apps/api/src/vacancies/applications.service.spec.ts`); grant: PR 3b
- [x] `assertAdminOrHr` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing the MANAGER with RolesGuard 403 before the body (`interviews.manager-deny.rbac.integration.spec.ts` sweep); resume preview: MANAGER gets the hiding 404 `APPLICATION_NOT_FOUND` on a real application while the ADMIN control gets 200 on the same row (`interviews.manager-deny.rbac.integration.spec.ts`); grant: PR 3b
- [x] `notifyAdminsAndHr` — db-role; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: an application notifies ADMIN and HR only: a seeded MANAGER gets no notification (`apps/api/src/vacancies/vacancies.integration.spec.ts` apply happy path); grant: PR 3b

#### `apps/api/src/vacancies/vacancies.controller.ts`

- [x] `create` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b
- [x] `getResumePreviewUrl` — no-roles (guard no-op: service must check) — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER gets the hiding 404 `APPLICATION_NOT_FOUND` on a real application while the ADMIN control gets 200 on the same row (`interviews.manager-deny.rbac.integration.spec.ts`); grant: PR 3b
- [x] `getResumeUrl` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b
- [x] `list` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b
- [x] `listApplications` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b
- [x] `remove` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b
- [x] `removeApplication` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b
- [x] `update` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b
- [x] `updateApplication` — @Roles('ADMIN', 'HR') — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER refused by `RolesGuard` (`manager-deny.roles-sweep.unit.spec.ts`); grant: PR 3b

#### `apps/api/src/vacancies/vacancies.service.ts`

- [x] `assertAdminOrHr` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: reached only through handlers refusing the MANAGER with RolesGuard 403 before the body (`interviews.manager-deny.rbac.integration.spec.ts` sweep); grant: PR 3b

#### `apps/api/src/zod-exception.filter.ts`

- [x] `FINANCE_CRITICAL_PREFIXES` — admin-cmp — **ADMIN only** — PR 2: a MANAGER on a finance route gets the generic validation message (`apps/api/src/zod-exception.filter.spec.ts` it.each); grant: none

#### `apps/web/app/components/archive/UserArchiveImpact.tsx`

- [x] `renderBody` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER gets his own warning, no cascade text (`apps/web/app/components/archive/__tests__/UserArchiveImpact.test.tsx` `archive-warning-manager`); grant: PR 3
- [x] `value` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: same test: the MANAGER body names no SENIOR / JUNIOR / DROP / ADMIN / MANAGER cascade (`UserArchiveImpact.test.tsx`); grant: PR 3

#### `apps/web/app/components/crm/nav-sidebar.tsx`

- [x] `NavSidebar` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER sees only /pending and /profile (`apps/web/app/components/crm/__tests__/nav-sidebar.test.tsx` "MANAGER sees only his self routes"); grant: per item: PR 3 (/team, /projects, /routing), PR 3b (product modules), PR 7a (/finance)
- [x] `className` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: same test: no team / drop / junior items render their class branches for MANAGER (`nav-sidebar.test.tsx`); grant: per item: PR 3 (/team, /projects, /routing), PR 3b (product modules), PR 7a (/finance)

#### `apps/web/app/components/documents/document-card.tsx`

- [x] `DocumentCard` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: imported only by pages outside MANAGER's route map (import graph from `/profile`, `/onboarding`, `/pending`, the layout and the root; `/` renders him only a placeholder, `index.role-dispatch.test.tsx`). Route map: `route-access.spec.ts` "MANAGER reaches only his self routes"; a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); the data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3b

#### `apps/web/app/components/documents/document-detail-dialog.tsx`

- [x] `DocumentDetailDialog` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: imported only by pages outside MANAGER's route map (import graph from `/profile`, `/onboarding`, `/pending`, the layout and the root; `/` renders him only a placeholder, `index.role-dispatch.test.tsx`). Route map: `route-access.spec.ts` "MANAGER reaches only his self routes"; a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); the data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3b

#### `apps/web/app/components/documents/document-row.tsx`

- [x] `DocumentRow` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: imported only by pages outside MANAGER's route map (import graph from `/profile`, `/onboarding`, `/pending`, the layout and the root; `/` renders him only a placeholder, `index.role-dispatch.test.tsx`). Route map: `route-access.spec.ts` "MANAGER reaches only his self routes"; a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); the data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3b

#### `apps/web/app/components/job-queue/DismissMenu.tsx`

- [x] `onClose` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: imported only by pages outside MANAGER's route map (import graph from `/profile`, `/onboarding`, `/pending`, the layout and the root; `/` renders him only a placeholder, `index.role-dispatch.test.tsx`). Route map: `route-access.spec.ts` "MANAGER reaches only his self routes"; a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); the data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3b

#### `apps/web/app/components/job-queue/ExternalSubmissionDialog.tsx`

- [x] `activeSeniors` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: imported only by pages outside MANAGER's route map (import graph from `/profile`, `/onboarding`, `/pending`, the layout and the root; `/` renders him only a placeholder, `index.role-dispatch.test.tsx`). Route map: `route-access.spec.ts` "MANAGER reaches only his self routes"; a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); the data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3b

#### `apps/web/app/components/job-queue/JobQueueActions.tsx`

- [x] `Boolean` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: imported only by pages outside MANAGER's route map (import graph from `/profile`, `/onboarding`, `/pending`, the layout and the root; `/` renders him only a placeholder, `index.role-dispatch.test.tsx`). Route map: `route-access.spec.ts` "MANAGER reaches only his self routes"; a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); the data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3b
- [x] `onRefused` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: imported only by pages outside MANAGER's route map (import graph from `/profile`, `/onboarding`, `/pending`, the layout and the root; `/` renders him only a placeholder, `index.role-dispatch.test.tsx`). Route map: `route-access.spec.ts` "MANAGER reaches only his self routes"; a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); the data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3b

#### `apps/web/app/components/job-queue/JobQueueCard.tsx`

- [x] `onClose` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: imported only by pages outside MANAGER's route map (import graph from `/profile`, `/onboarding`, `/pending`, the layout and the root; `/` renders him only a placeholder, `index.role-dispatch.test.tsx`). Route map: `route-access.spec.ts` "MANAGER reaches only his self routes"; a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); the data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3b

#### `apps/web/app/components/job-queue/JobQueueRow.tsx`

- [x] `className` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: imported only by pages outside MANAGER's route map (import graph from `/profile`, `/onboarding`, `/pending`, the layout and the root; `/` renders him only a placeholder, `index.role-dispatch.test.tsx`). Route map: `route-access.spec.ts` "MANAGER reaches only his self routes"; a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); the data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3b
- [x] `onOpen` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: imported only by pages outside MANAGER's route map (import graph from `/profile`, `/onboarding`, `/pending`, the layout and the root; `/` renders him only a placeholder, `index.role-dispatch.test.tsx`). Route map: `route-access.spec.ts` "MANAGER reaches only his self routes"; a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); the data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3b

#### `apps/web/app/components/job-queue/MatchedSeniors.tsx`

- [x] `onAccessLost` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: imported only by pages outside MANAGER's route map (import graph from `/profile`, `/onboarding`, `/pending`, the layout and the root; `/` renders him only a placeholder, `index.role-dispatch.test.tsx`). Route map: `route-access.spec.ts` "MANAGER reaches only his self routes"; a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); the data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3b

#### `apps/web/app/components/projects/ProjectRow.tsx`

- [x] `ProjectRow` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: imported only by pages outside MANAGER's route map (import graph from `/profile`, `/onboarding`, `/pending`, the layout and the root; `/` renders him only a placeholder, `index.role-dispatch.test.tsx`). Route map: `route-access.spec.ts` "MANAGER reaches only his self routes"; a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); the data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `title` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: imported only by pages outside MANAGER's route map (import graph from `/profile`, `/onboarding`, `/pending`, the layout and the root; `/` renders him only a placeholder, `index.role-dispatch.test.tsx`). Route map: `route-access.spec.ts` "MANAGER reaches only his self routes"; a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); the data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `apps/web/app/components/ui/share-slider.tsx`

- [x] `ShareSlider` — db-role — **ADMIN only (default-deny)** — PR 2: the role prop type is `'SENIOR' | 'DROP'`, MANAGER cannot be passed (`apps/web/app/components/ui/__tests__/share-slider.test.tsx` `expectTypeOf`, enforced by `pnpm typecheck`); grant: none

#### `apps/web/app/components/user-profile/UserProfileShell.tsx`

- [x] `avatarUrl` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the teamless banner is SENIOR-only: a teamless MANAGER on his own profile gets none, a teamless SENIOR does (`apps/web/app/components/user-profile/__tests__/UserProfileShell.tab-labels.test.tsx` "self, teamless"); grant: PR 3
- [x] `canEdit` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: ADMIN viewer on a MANAGER profile: ContractTab gets `canEdit: true`, `targetRole: 'MANAGER'` (`UserProfileShell.tab-labels.test.tsx`); grant: PR 3
- [x] `setDirtyGuardOpen` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: a dirty contract tab on a MANAGER profile opens the same guard (`UserProfileShell.tab-labels.test.tsx`); grant: PR 3
- [x] `tabLabel` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER keeps the plural projects label, only JUNIOR gets the singular (`UserProfileShell.tab-labels.test.tsx`); grant: PR 3

#### `apps/web/app/components/user-profile/admin-actions/AdminActionsMenu.tsx`

- [x] `close` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER passes `isSenior: false` to `useUnarchiveUser` (`apps/web/app/components/user-profile/admin-actions/__tests__/AdminActionsMenu.unarchive-role.test.tsx`); MANAGER self gets no actions (`users-access.service.spec.ts` SELF_TABS `actions: []`); grant: PR 3

#### `apps/web/app/components/user-profile/self-edit/ProfileEditFields.tsx`

- [x] `scheduleSave` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER keeps the stack, a 1-item stack saves with no roles error (`apps/web/app/components/user-profile/self-edit/__tests__/ProfileEditFields.senior-roles.test.tsx`); grant: PR 2 (self endpoint, granted here)

#### `apps/web/app/components/user-profile/self-edit/RequisitesEditForm.tsx`

- [x] `RequisitesEditForm` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER: the Bank UAH tab is enabled, no USDT-only title (`apps/web/app/components/user-profile/self-edit/__tests__/RequisitesEditForm.usdt-only-hint.test.tsx`); grant: PR 2 (self endpoint, granted here)

#### `apps/web/app/components/user-profile/tabs/FinanceTab.tsx`

- [x] `EARNED_TARGET_ROLES` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER is not an earned-target role: ADMIN on a MANAGER profile sees no card and calls no total-earned endpoint (`apps/web/app/components/user-profile/tabs/__tests__/FinanceTab.total-earned.test.tsx`); grant: PR 9 (`getTotalEarned` MANAGER branch)
- [x] `FinanceTab` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: a MANAGER viewer is not privileged: no card, no call (`FinanceTab.total-earned.test.tsx`); MANAGER never gets the finance tab (`users-access.service.spec.ts`); grant: PR 9 (`getTotalEarned` MANAGER branch)

#### `apps/web/app/components/user-profile/tabs/NotificationSettingsTab.tsx`

- [x] `ErrorState` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER is outside `CAN_SEE_ADMIN_GROUP_ROLES`: no admin group (`apps/web/app/components/user-profile/tabs/__tests__/NotificationSettingsTab.test.tsx`); grant: PR 2 (self endpoint, granted here)

#### `apps/web/app/components/user-profile/tabs/OverviewTab.tsx`

- [x] `className` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER profile, self and ADMIN view: no DROP requisites snippet / banner, no availability, no credentials even with `projectCredentials` (`apps/web/app/components/user-profile/tabs/__tests__/OverviewTab.senior-availability.test.tsx` "OverviewTab — MANAGER profile", JUNIOR control); grant: PR 3
- [x] `kpiCards` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: no role branch reaches MANAGER here: the KPI share card is driven by `permissions.fields.share`, which a MANAGER target never gets, ADMIN or self viewing (`apps/api/src/users/users-access.service.spec.ts` "looking at a MANAGER: no share and no sharePending field"); without it no «Частка» card (`apps/web/app/components/user-profile/tabs/__tests__/OverviewTab.share-card.test.tsx`); grant: PR 3
- [x] `onClick` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the admin-cmp is the senior-availability line (`me?.role === 'ADMIN'`): MANAGER viewer on a senior and a MANAGER profile get no setter (`OverviewTab.senior-availability.test.tsx`); grant: PR 3
- [x] `pendingPercent` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER takes the stack card, not technical roles, and no JUNIOR credentials section (`OverviewTab.senior-availability.test.tsx` MANAGER block + JUNIOR control); the pending share badge is driven by `fields.sharePending`, never set for a MANAGER target (`users-access.service.spec.ts`); grant: PR 3

#### `apps/web/app/components/user-profile/tabs/ProjectsTab.tsx`

- [x] `queryFn` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER gets the active / archived lists, asked by his own id (`apps/web/app/components/user-profile/tabs/__tests__/ProjectsTab.roles.test.tsx`); grant: PR 3

#### `apps/web/app/components/users/ArchiveUserConfirmDialog.tsx`

- [x] `onSuccess` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: imported only by pages outside MANAGER's route map (import graph from `/profile`, `/onboarding`, `/pending`, the layout and the root; `/` renders him only a placeholder, `index.role-dispatch.test.tsx`). Route map: `route-access.spec.ts` "MANAGER reaches only his self routes"; a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); the data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `apps/web/app/components/users/ProfileNameLink.tsx`

- [x] `ProfileNameLink` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: imported only by pages outside MANAGER's route map (import graph from `/profile`, `/onboarding`, `/pending`, the layout and the root; `/` renders him only a placeholder, `index.role-dispatch.test.tsx`). Route map: `route-access.spec.ts` "MANAGER reaches only his self routes"; a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); the data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `apps/web/app/components/users/RejoinTeamDialog.tsx`

- [x] `onValueChange` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: an active MANAGER is not listed as HR and not posted in `hrIds` (`apps/web/app/components/users/__tests__/RejoinTeamDialog.submit.test.tsx`); grant: PR 3
- [x] `queryFn` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: same test: the HR filter over `/users` drops the MANAGER row (`RejoinTeamDialog.submit.test.tsx`); grant: PR 3

#### `apps/web/app/components/users/UnarchiveButton.tsx`

- [x] `UnarchiveButton` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: imported only by pages outside MANAGER's route map (import graph from `/profile`, `/onboarding`, `/pending`, the layout and the root; `/` renders him only a placeholder, `index.role-dispatch.test.tsx`). Route map: `route-access.spec.ts` "MANAGER reaches only his self routes"; a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); the data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `apps/web/app/components/users/UserDialog.tsx`

- [x] `UserDialog` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: a MANAGER edited by ADMIN: role select locked, no self-ADMIN hint; own ADMIN row shows it (`apps/web/app/components/users/__tests__/UserDialog.edit-prefill.test.tsx`); grant: PR 3
- [x] `onSubmit` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER create: one POST /users with salary + bank method, no HR / team / roles / share, no /users/drops (`apps/web/app/components/users/__tests__/UserDialog.create-payload-wiring.test.tsx`); grant: PR 3

#### `apps/web/app/components/users/UserRow.tsx`

- [x] `UserRow` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: imported only by pages outside MANAGER's route map (import graph from `/profile`, `/onboarding`, `/pending`, the layout and the root; `/` renders him only a placeholder, `index.role-dispatch.test.tsx`). Route map: `route-access.spec.ts` "MANAGER reaches only his self routes"; a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); the data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `onClick` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: imported only by pages outside MANAGER's route map (import graph from `/profile`, `/onboarding`, `/pending`, the layout and the root; `/` renders him only a placeholder, `index.role-dispatch.test.tsx`). Route map: `route-access.spec.ts` "MANAGER reaches only his self routes"; a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); the data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `apps/web/app/components/users/constants.ts`

- [x] `CREATE_ALLOWED_ROLES` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: create list is every role but ADMIN, MANAGER included (`apps/web/app/components/users/__tests__/constants.roles.test.ts`); grant: PR 3
- [x] `ROLES` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: ROLES equals the shared enum, MANAGER included (`constants.roles.test.ts`); grant: PR 3

#### `apps/web/app/components/users/user-dialog/ContractDataSection.tsx`

- [x] `ContractDataSection` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER create shows the section (`apps/web/app/components/users/user-dialog/__tests__/ContractDataSection.test.tsx`); grant: PR 3
- [x] `onSubmit` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER create with an empty legal name is not refused (`ContractDataSection.test.tsx`); grant: PR 3

#### `apps/web/app/components/users/user-dialog/FinanceSection.tsx`

- [x] `FinanceSection` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER gets the salary field (`apps/web/app/components/users/user-dialog/__tests__/FinanceSection.test.tsx`); grant: PR 3
- [x] `approverName` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: no pending share proposal renders for MANAGER (`FinanceSection.test.tsx`); grant: PR 3

#### `apps/web/app/components/users/user-dialog/PaymentRequisitesSection.tsx`

- [x] `PaymentRequisitesSection` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER with the bank method sees the toggle and IBAN, no USDT-only note (`apps/web/app/components/users/user-dialog/__tests__/PaymentRequisitesSection.test.tsx`); grant: PR 3

#### `apps/web/app/components/users/user-dialog/TeamSection.tsx`

- [x] `TeamSection` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER renders no team section (`apps/web/app/components/users/user-dialog/__tests__/TeamSection.test.tsx`); grant: PR 3
- [x] `onBlur` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: same test: no team fields mount for MANAGER (`TeamSection.test.tsx`); grant: PR 3
- [x] `onValueChange` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: same test: no team pickers mount for MANAGER (`TeamSection.test.tsx`); grant: PR 3

#### `apps/web/app/components/users/user-dialog/TechStackSection.tsx`

- [x] `TechStackSection` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER submit with no technology shows no error (`apps/web/app/components/users/user-dialog/__tests__/TechStackSection.test.tsx`); grant: PR 3

#### `apps/web/app/components/users/user-dialog/payloads.ts`

- [x] `String` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER create payload: 4100 UAH becomes 100 USD (`apps/web/app/components/users/user-dialog/__tests__/payloads.test.ts` `describe('MANAGER')`); grant: PR 3
- [x] `emptyStack` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER payload carries no technical roles (`payloads.test.ts`); grant: PR 3
- [x] `payload` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER payload: no team / share / project fields, projectId omitted (`payloads.test.ts`); grant: PR 3
- [x] `paymentMethod` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER keeps the bank method (`payloads.test.ts`); grant: PR 3
- [x] `paymentMethodUpdate` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER edit: null server method defaults to bank, USDT counts as changed (`payloads.test.ts`); grant: PR 3
- [x] `value` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER edit payload has no `hrIds` (`payloads.test.ts`); grant: PR 3

#### `apps/web/app/components/users/user-dialog/useTeamSelection.ts`

- [x] `setSelectedHrIds` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: a MANAGER edit seeds no HRs (`apps/web/app/components/users/user-dialog/__tests__/useTeamSelection.test.ts`); grant: PR 3

#### `apps/web/app/components/users/user-dialog/useUserDialogData.ts`

- [x] `queryFn` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: editing a MANAGER makes no `/teams` request; `juniorActiveProjects` is `[]` (`apps/web/app/components/users/user-dialog/__tests__/useUserDialogData.test.ts`); grant: PR 3

#### `apps/web/app/components/users/user-dialog/useUserDialogMutations.ts`

- [x] `setCurrentStep` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER create advances with no join-drop toast (`apps/web/app/components/users/user-dialog/__tests__/useUserDialogMutations.test.ts`); grant: PR 3

#### `apps/web/app/components/users/user-dialog/validation.ts`

- [x] `defaultPaymentMethod` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER defaults to `BANK_UAH_FOP`, exhaustive `Record<Role, string>` (`apps/web/app/components/users/user-dialog/__tests__/validation.test.ts`); grant: PR 3
- [x] `seniorRolesError` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: `seniorRolesError('MANAGER', [])` is undefined (`validation.test.ts`); grant: PR 3

#### `apps/web/app/context/onboarding.tsx`

- [x] `useOnboardingGate` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER is not short-circuited: status is asked, an owed contract keeps him gated (`apps/web/app/context/__tests__/onboarding.test.tsx`); grant: PR 2 (self endpoint, granted here)

#### `apps/web/app/hooks/use-role-guard.ts`

- [x] `useRoleGuard` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: imported only by pages outside MANAGER's route map (import graph from `/profile`, `/onboarding`, `/pending`, the layout and the root; `/` renders him only a placeholder, `index.role-dispatch.test.tsx`). Route map: `route-access.spec.ts` "MANAGER reaches only his self routes"; a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); the data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3 / PR 3b (with the page that imports it)

#### `apps/web/app/lib/route-access.ts`

- [x] `(module scope)` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: exhaustive role test (`route-access.spec.ts`); grant: PR 3 (/team, /projects, /routing)
- [x] `ROUTE_ACCESS` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER allowed only `/profile`, `/onboarding`, `/pending` (`route-access.spec.ts`); grant: PR 3 (/team, /projects, /routing)
- [x] `isRouteAllowed` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: exhaustive role test (`route-access.spec.ts`); grant: PR 3 (/team, /projects, /routing)
- [x] `resolveRoleHome` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: `resolveRoleHome('MANAGER') === '/profile'`, exhaustive (`route-access.spec.ts`, AC 6); grant: PR 3 (/team, /projects, /routing)

#### `apps/web/app/routes/_authenticated/admin/contracts.index.tsx`

- [x] `ALL_ROLES` — role-branch — **ADMIN only** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: none

#### `apps/web/app/routes/_authenticated/admin/login-as.tsx`

- [x] `LoginAsPage` — admin-cmp — **ADMIN only** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: none
- [x] `fetchNonAdminUsers` — admin-cmp — **ADMIN only** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: none

#### `apps/web/app/routes/_authenticated/admin/route.tsx`

- [x] `ADMIN_TABS` — admin-cmp — **ADMIN only** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: none

#### `apps/web/app/routes/_authenticated/documents.tsx`

- [x] `DocumentsPageContent` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3b
- [x] `useRoleGuard` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3b

#### `apps/web/app/routes/_authenticated/documents/constants.ts`

- [x] `canSeeOwnerFilter` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: allow-list, MANAGER false (`documents/__tests__/constants.test.ts`, exhaustive `Record<Role, boolean>`); grant: PR 3b

#### `apps/web/app/routes/_authenticated/finance/components/TransactionRow.tsx`

- [x] `TransactionRow` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`) Also mounted by the profile `FinanceTab`, which MANAGER never gets (`users-access.service.spec.ts`: MANAGER tabs overview + requisites only).; grant: PR 7a (web `/finance` read scope)

#### `apps/web/app/routes/_authenticated/finance/components/dialogs/CompanySharePayoutModal.tsx`

- [x] `validatedTxs` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 7b (`confirmPayout`)

#### `apps/web/app/routes/_authenticated/finance/components/dialogs/CreateTransactionDialog.tsx`

- [x] `formatNumber` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 7b
- [x] `queryFn` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 7b

#### `apps/web/app/routes/_authenticated/finance/components/dialogs/FundingSourceFields.tsx`

- [x] `queryFn` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 7b

#### `apps/web/app/routes/_authenticated/finance/components/dialogs/PayoutDetailDialog.tsx`

- [x] `onClose` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 7a (web `/finance` read scope)

#### `apps/web/app/routes/_authenticated/finance/components/dialogs/TransactionDetailDialog.tsx`

- [x] `queryFn` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`) Also mounted by the profile `FinanceTab`, which MANAGER never gets (`users-access.service.spec.ts`: MANAGER tabs overview + requisites only).; grant: PR 7a (web `/finance` read scope)

#### `apps/web/app/routes/_authenticated/finance/components/receipt-permissions.ts`

- [x] `tx` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 7b

#### `apps/web/app/routes/_authenticated/finance/index.tsx`

- [x] `FinancePage` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 7a (web `/finance` read scope)

#### `apps/web/app/routes/_authenticated/index.tsx`

- [x] `CrmDashboard` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: AdminDashboard for ADMIN only; MANAGER redirected to `/profile` (`index.role-dispatch.test.tsx`, AC 6); grant: PR 2 (role home, done here)

#### `apps/web/app/routes/_authenticated/interviews/components/CreateProjectFromHiredDialog.tsx`

- [x] `onRemove` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3b
- [x] `roles` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3b

#### `apps/web/app/routes/_authenticated/interviews/components/RecordingDetailDialog.tsx`

- [x] `key` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3b

#### `apps/web/app/routes/_authenticated/interviews/index.tsx`

- [x] `useRoleGuard` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3b

#### `apps/web/app/routes/_authenticated/interviews/unmatched.tsx`

- [x] `UnmatchedInterviewRecordingsPage` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3b

#### `apps/web/app/routes/_authenticated/job-queue/index.tsx`

- [x] `JobQueuePage` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3b
- [x] `notice` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3b
- [x] `prefill` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3b
- [x] `returnToTop` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3b
- [x] `sort` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3b
- [x] `submissionTeams` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3b

#### `apps/web/app/routes/_authenticated/legend.tsx`

- [x] `LegendPage` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3b

#### `apps/web/app/routes/_authenticated/profile/$userId.tsx`

- [x] `UserDetailPage` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: MANAGER is self-only like JUNIOR, a foreign id sends him to /profile (`profile/__tests__/userId.self-only.test.tsx`, exhaustive `Record<Role, boolean>`; `manager-role.spec.ts` E2E); grant: PR 3

#### `apps/web/app/routes/_authenticated/project.tsx`

- [x] `JuniorProjectHub` — role-branch — **ADMIN only (default-deny)** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: none

#### `apps/web/app/routes/_authenticated/projects/$projectId.tsx`

- [x] `ProjectDetailPage` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `availableToAdd` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `queryFn` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `apps/web/app/routes/_authenticated/projects/ProjectEditFields.tsx`

- [x] `RBAC` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `approverName` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `apps/web/app/routes/_authenticated/projects/ProjectHero.tsx`

- [x] `fallback` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `apps/web/app/routes/_authenticated/projects/ProjectOverviewTab.tsx`

- [x] `ProjectOverviewTab` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `RBAC` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `label` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `apps/web/app/routes/_authenticated/projects/ProjectTeamCards.tsx`

- [x] `className` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `disabled` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `project` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `variant` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `apps/web/app/routes/_authenticated/projects/ProjectTransactions.tsx`

- [x] `project` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 7a (money read scope)
- [x] `queryFn` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 7a (money read scope)

#### `apps/web/app/routes/_authenticated/projects/index.tsx`

- [x] `ProjectsPage` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `list` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `onChange` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `queryFn` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `apps/web/app/routes/_authenticated/projects/use-project-permissions.ts`

- [x] `project` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `apps/web/app/routes/_authenticated/stats.tsx`

- [x] `StatsPage` — admin-cmp — **MANAGER-specific** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 9 (stats card)

#### `apps/web/app/routes/_authenticated/team/$teamId.tsx`

- [x] `TeamDetailPage` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `candidateUsers` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `onError` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `onRemove` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `queryFn` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `apps/web/app/routes/_authenticated/team/index.tsx`

- [x] `TeamPage` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `queryFn` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `result` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `variants` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `apps/web/app/routes/_authenticated/team/team-detail/components/ActiveProjectsCard.tsx`

- [x] `members` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `apps/web/app/routes/_authenticated/team/team-detail/components/MembersCard.tsx`

- [x] `href` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `onRemove` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `variant` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `apps/web/app/routes/_authenticated/team/team-detail/components/TeamDetailHeader.tsx`

- [x] `onArchive` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `onClick` — admin-cmp — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3
- [x] `viewerRole` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `apps/web/app/routes/_authenticated/team/team-detail/components/TeamNotFound.tsx`

- [x] `TeamNotFound` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `apps/web/app/routes/_authenticated/users/index.tsx`

- [x] `useRoleGuard` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `apps/web/app/routes/_authenticated/vacancies/$vacancyId.tsx`

- [x] `VacancyDetailPage` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3b

#### `apps/web/app/routes/_authenticated/vacancies/index.tsx`

- [x] `VacanciesListPage` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3b

#### `packages/shared/src/schemas/contracts.ts`

- [x] `(module scope)` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3b

#### `packages/shared/src/schemas/finance/income.ts`

- [x] `mandatoryReceiptRefine` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 7b

#### `packages/shared/src/schemas/finance/payout.ts`

- [x] `(module scope)` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 7a / PR 7b

#### `packages/shared/src/schemas/projects.ts`

- [x] `(module scope)` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `packages/shared/src/schemas/teams.ts`

- [x] `(module scope)` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `packages/shared/src/schemas/users.ts`

- [x] `(module scope)` — role-branch — **ADMIN or MANAGER-in-scope** — PR 2: `roleSchema` gains MANAGER (`users.spec.ts`); grant: PR 3
- [x] `refineRequisitePresence` — admin-cmp; role-branch — **ADMIN or MANAGER-in-scope** — PR 2: the route is not in MANAGER's route map (`route-access.spec.ts` "MANAGER reaches only his self routes"); a direct URL sends him to /profile (`apps/e2e/tests/manager-role.spec.ts`); its data endpoints refuse him (`manager-deny.roles-sweep.unit.spec.ts` + the module `*.manager-deny.rbac.integration.spec.ts`); grant: PR 3

#### `packages/shared/src/types/roles.ts`

- [x] `ROLES` — role-branch — **ADMIN only (default-deny)** — PR 2: literal added; parity test (`role-enum-parity.spec.ts`); grant: none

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
