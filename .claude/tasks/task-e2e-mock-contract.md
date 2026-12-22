# Task E: an E2E mock that the real API could not return fails the test

Owner: autotest. Branch: `test/audit-e-mock-contract`. Zone: `apps/e2e/**` + this file.

## Spec

- **E1.** The mock helpers in `apps/e2e/tests/fixtures/` take the `@crm/shared` response schema and
  parse the body with it (precedent: `apps/e2e/fixtures/job-queue.ts`). Migrate the shared route
  files, the ones many specs import.
- **E2.** A ratchet counts the unvalidated JSON mocks that remain. The count can only go down: a new
  unvalidated mock fails, and so does a pinned count higher than the real one. It runs in an existing
  CI job, without a new workflow and without a browser. The failure message tells a developer what
  to do.
- **E3.** A wrong mock found on the way is corrected to what the API really returns (checked against
  the API code, not only the schema). If the page then breaks, that is a product bug: not fixed here,
  the mock is not bent back, it is reported.

## Acceptance criteria

1. Shared route files (`mock-routes-*.ts`, installed for every mocked spec by `mockAuthAs`) send
   JSON through one validating helper; a mock with a missing field, a wrong enum value or a wrong
   type fails the test with a message naming the route and the field.
2. A ratchet (no browser, in an existing CI job) pins the count of raw JSON mocks in `apps/e2e`; one
   added raw mock fails it, and a pin higher than the real count fails it too.
3. Every wrong mock found is corrected to the API's real response and listed in the PR.

## Boundaries

- Shared route files only; single-spec inline mocks stay for the ratchet.
- One small helper; no new dependency, no mock framework.
- 4xx/5xx through `apiErrorEnvelopeSchema`.
- No new schema in `@crm/shared`; a response without one stays raw and is listed.
- Never edit `.github/workflows/ci.yml` or `.claude/tasks/task-audit-hardening.md`.

## Assumptions

(kept up to date during the work)
