# Task: company details in contracts are edited in the admin area

## Agent: stage-planner → coder / devops / autotest leaves

## Status: review

## Priority: high

## Branch: feat/admin-company-details

## Design tier: 1 (new page) — spec `docs/design/admin-company-details.md`

Claude Design is not reachable from this delegated run, so Mode A is degraded: a written spec built only from
existing admin components, checked by screenshots at four device classes.

## Context

Every system contract variable that describes the company is hardcoded (`CONTRACT_COMPANY` in
`common/pdf/pdf.constants.ts` and the `companyName` literal in `contract-rendering.ts`). Four of them are empty
strings, so a contract can be marked ready and signed with blank company details and nobody is warned. The owner
wants to edit them in the admin area without a developer.

## Design (fixed for all leaves)

**Keys.** One key set everywhere (form, API, storage snapshot, contract token): `companyName`,
`companyLegalName`, `companyAddress`, `companyCountry`, `companyContactEmail`, `companyRegNumber`, `companyVat`,
`companyBank`, `companyAuthorityBasis`. `companyContactEmail` is new as a standard variable.

**Storage.** Table `company_details`, one row (`id = 1`, enforced by CHECK), `version`, `updated_at`, `updated_by`.
Seeded with today's constants through `INSERT ... ON CONFLICT DO NOTHING`, because manual SQL files are replayed on
every deploy. A missing row reads as the same constants with version 0, and the first save inserts it.

**Freeze at mark-ready.** `employee_contracts.company_details_snapshot jsonb NULL`. Mark-ready writes the details
it has just checked in the same UPDATE as the status. Resolver by contract state:

| Contract state           | Company details used                                                       |
| ------------------------ | -------------------------------------------------------------------------- |
| DRAFT, template previews | stored details, live                                                       |
| READY_TO_SIGN, signing   | the snapshot; NULL (marked ready before this change) → the old constants   |
| SIGNED (body)            | `body_markdown_snapshot`, unchanged                                        |
| SIGNED (PDF header)      | `variables_filled` of the signed row, per field; absent → the old constant |

So the employee signs exactly what was shown to them. Reverting to draft clears the snapshot, and the next
mark-ready takes the new details.

**Text safety.** Substitution stays a single pass. On save these are rejected: `{{…}}`, `[ВПИШИ`, `|`, backtick,
`**`, `<`, control characters, and a leading `#`, `>`, `-`, `*`, `_` (it would become markdown at line start). Only
bank details may hold line breaks; blank lines are dropped.

**Line breaks.** A line break in a value becomes U+2028 (line separator) in the rendered body, and the PDF renderer
breaks the line there in paragraphs, bullets, quotes, headings and table cells. `<br>` is not used: today it prints
literally in bullets and cells, and changing that would change regenerated PDFs of signed contracts.

**Header.** Long values wrap; the letterhead grows only when there are more than three lines, so existing
documents stay byte-identical.

## API

- `GET /api/company-details` — ADMIN. `{ …nine keys, version, updatedAt }`.
- `PUT /api/company-details` — ADMIN. All nine keys plus `expectedVersion`. 409 `COMPANY_DETAILS_STALE` when the
  stored version differs. 400 on validation.
- `POST /api/users/:id/contract/ready` — new refusal 400 `CONTRACT_COMPANY_DETAILS_MISSING {fields}`.

## RBAC

| Role                              | Company details page and API |
| --------------------------------- | ---------------------------- |
| ADMIN                             | read, update                 |
| SENIOR, JUNIOR, HR, DROP, MANAGER | 403                          |

## Concurrency design

- Lock order: update path: `company_details` row `FOR UPDATE` → insert into `user_audit_log`. Mark-ready path:
  `employee_contracts` row `FOR UPDATE` → plain read of `company_details`. No path takes both locks.
- Guaranteed under lock: two admins cannot overwrite each other — the version is compared on the locked row; for a
  missing row the insert is `ON CONFLICT DO NOTHING` and zero rows means 409.
- Guaranteed under lock: the details a contract was checked against are the details frozen into it — one read,
  used for both the check and the UPDATE of the locked contract row.
- Guaranteed under lock: signing uses the snapshot of the locked contract row, and only if its text is the one in
  the preview the signer opened (hash of the text and the letterhead; otherwise 409 `CONTRACT_TEXT_CHANGED`).
- Accepted best-effort: none.
- Helper: `CompanyDetailsService.update` (the only writer); `EmployeeContractsService.markReady` / `revert` (the only
  writers of the snapshot).

## Seams under test

- `renderContractSnapshot` / `buildContractVariableMap` — values, blanks, line breaks.
- `ContractPdfService.generateContractPdf` — byte pins on existing bodies, header source.
- `GET|PUT /api/company-details` over HTTP on a real database.
- `EmployeeContractsService.markReady`, `SignedContractsService.sign` on a real database.
- `VariablesPanel`, the company page (component tests), one E2E.

## Acceptance criteria

1. The migration creates `company_details` and the snapshot column, seeds exactly today's values, is idempotent, and
   a replay does not overwrite an edited row (test applies the file twice around an edit).
2. The table has a privilege class; generated grants and check SQL are regenerated; the file is wired into every
   deploy list before the grants file and `check-prod-ddl-wiring.py` passes.
3. The shared schema trims, limits length, validates the email, requires name, legal name, address and country, and
   rejects the forbidden markup listed above (unit tests).
4. `GET` and `PUT` return 403 to each of the five other roles and 401 to an anonymous caller, against a real
   database.
5. A save writes one audit row in the same transaction: actor, time, action `company_details_update`, names of the
   changed fields, values redacted. A save with no change writes none.
6. A stale `expectedVersion` gets 409 and changes nothing.
7. Previews, ready-to-sign documents, new signatures and the PDF header use the stored details;
   `companyContactEmail` is a standard variable.
8. Editing the details changes neither the body, the header nor the PDF hash of a signed contract, including one
   signed before this change; PDF bytes for bodies that exist today are pinned.
9. Details changed between mark-ready and signing do not change what the employee signs; after revert and a new
   mark-ready the new details are used.
10. Mark-ready is refused with a localized message naming the blank fields the body uses; a contract marked ready
    before this change can still be signed.
11. Multi-line bank details render as separate lines in a paragraph, a list item and a table cell.
12. The variables panel shows each company variable's current value and marks the empty ones.
13. The «Реквізити компанії» page works in uk and en at 320 / 768 / 1024 / 1440, with loading, error, dirty, saved
    and conflict states, and is reachable from the admin tabs; non-admins do not reach it.
14. One E2E edits a value and sees it in the template editor and in the rendered template preview.
15. Typecheck, lint and the unit suites pass (or fail exactly as on `origin/main`).

## Interaction tests

- Save is disabled while the form is unchanged or a save is running.
- A server or client field error sits next to its field and is linked to it for screen readers.
- After a 409 the page offers to load the newer values and does not silently drop the typed text.

## Assumptions

- Details freeze at mark-ready, not at signing — the employee must sign what was shown · rollback: one PR.
- Signing refuses a text that changed after the page was opened: the gap existed before, but editable details make it
  likelier · rollback: one PR.
- Contracts marked ready before this change keep the old constants — they were shown with them · rollback: one PR.
- The blank check runs only at mark-ready, for every role that can mark ready (ADMIN and MANAGER) · rollback: trivial.
- Audit rows go to `user_audit_log` with the acting admin as target, since the table requires a target user; values
  are redacted as for other requisites · rollback: trivial.
- The PDF preview in the template editor keeps `{{tokens}}` visible (earlier owner decision); its header uses the
  stored details, and the values themselves are shown in the variables panel · rollback: trivial.
- The brand wordmark in the PDF letterhead stays a constant: it is a logo, not a contract variable.
- Deploy wiring (`.github/workflows`, `scripts/devops`, runbook) ships in this branch in its own leaf: the
  migration cannot be merged without it.
- `POST /contracts/sign`, `GET /contracts/me` and `GET /contracts/:id` no longer return company values in
  `variablesFilled` to non-admins, `companyName` included; the contract text and PDF still show them · rollback:
  trivial.
- `GET /users/:id/contract/variables` keeps its roles, but only an ADMIN gets company values there; a MANAGER gets
  filled or not filled. The contract text, its PDF preview (MANAGER in scope) and the rendered template preview (HR)
  still show the values the text uses. Owner decision 2026-12-21.
- Unsigned contract PDFs are sent with `no-store`: a cached copy could show older details than the ones mark-ready
  freezes · rollback: trivial.
- Switching admin tabs with unsaved details gives no warning; closing or reloading the browser tab does · rollback:
  trivial.

## Effects on deploy and rollback

- The seeded row has no contact email, registration number or bank details, because today's constants have none. From
  the deploy until an admin fills the page, a contract whose text uses one of them cannot be marked ready.
- Order: manual SQL file → grants file → container swap. The deploy wiring commit must be merged together with the rest.
- Rollback: first return every contract marked ready with edited details to draft, otherwise the old code signs it with
  the old constants. Then merge a revert PR of the application code that keeps the SQL file, its deploy wiring, the
  Drizzle declarations and the privilege class of the table; the old code ignores the table and the column.
- Rolling forward again after a rollback: a contract reverted and marked ready by the old code still holds its earlier
  frozen copy, so return ready contracts to draft and mark them ready again.
- A sign page opened before the deploy sends no text hash and gets 409; reloading the page fixes it.
- Rollback of the schema: `ALTER TABLE employee_contracts DROP COLUMN company_details_snapshot; DROP TABLE
  company_details;`, only after the code is rolled back. This loses the edited details and the frozen copies.

## Evidence

Real-database runs used a private scratch PostgreSQL 16, never `crm_db`.

| AC            | Evidence                                                                                                                                                                                                                      |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1             | `company-details-ddl.integration.spec.ts` applies the file twice around an edit                                                                                                                                               |
| 2             | Privilege class and generated files: `db-privileges.integration.spec.ts`. **Deploy wiring is a separate commit that is not on this branch yet** (see below); without it `check-prod-ddl-wiring.py` fails                      |
| 3             | `packages/shared/src/schemas/company-details.spec.ts`                                                                                                                                                                         |
| 4, 5, 6       | Company details RBAC, audit and stale-version specs over HTTP on a real database; 12 of them fail when `@Roles` is removed                                                                                                    |
| 7, 8, 9, 10   | Freeze integration spec (sign, edit, regenerate, compare hash; revert and mark ready again; ready before the change) and PDF byte pins                                                                                        |
| 11            | `ContractPdfService` unit specs: paragraph, list item, table cell                                                                                                                                                             |
| 12, 13        | Component tests; uk and en screenshots at 320, 375, 768, 1024, 1280, 1440 and 1920 on a real stack, no page overflow and no console errors                                                                                   |
| 14            | `apps/e2e/tests/admin-company-details.spec.ts`: 4 passed, 12 passed with `--repeat-each=3`                                                                                                                                    |
| 15            | Pre-push hook on Linux, Node 22: shared 4155, web 10846, API 29643 tests passed, 0 failed; typecheck clean; lint 0 errors                                                                                                     |
| Integration   | 13 files, 218 passed (company details, contracts, onboarding, DDL, privileges)                                                                                                                                                |
| Whole E2E run | Chromium, 5 workers, fake object storage, database made by `db:push` + `db:seed` as in CI (no company details row): 1241 passed, 5 failed, 12 not run after a failure. None of the 5 touches company details |

The five: `pending.spec.ts` "confirm a pending project" and `notification-settings.spec.ts` "toggle a regular type off"
pass with one worker. `job-queue.spec.ts` "each seeded actor is authorized…" passes with one worker on a freshly seeded
database, here and on `origin/main`, and fails on a database other specs have already used. `tailored-resume.spec.ts` "HR
generates, downloads…" and "HR’s batch GET answers 200…" fail on `origin/main` too, built and seeded the same way (34
passed, 2 failed on both sides for these two files).

An earlier whole run found one failure this change had caused, an unmocked request in `admin-templates.spec.ts`; it is
fixed.

`typecheck:specs` of the API is not run in CI and reports the same 2251 errors here and on `origin/main`.

## Not on this branch yet

Changes under `.github/workflows` cannot be pushed until the owner's GitHub token has the `workflow` scope. They are one
local commit on top of this branch and **must be merged together with it**:

- the SQL file in every production deploy list, before the grants file;
- `tests/admin-company-details.spec.ts` in the `misc` E2E shard. Without it `check-e2e-shard-coverage.py` fails, and CI
  would not run the new spec.

## Do not touch

- Template texts, invoices, landing, `PDF_BRAND`, other migrations.

## Public repository

No real registration number, bank detail or production contract text anywhere. Fakes only (`TEST-REG-000`,
`Test Bank`, `contracts@example.com`).
