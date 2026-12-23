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

- A1: `jsonValid` sends the ORIGINAL body, never the parsed one. Sending the parsed body would let a
  schema default or strip quietly repair a wrong mock, which is the defect this task exists to catch.
- A1: unknown keys fail, at any depth. A key the schema strips fails as "not in the response schema";
  a key the schema fills with a default fails as "missing". Reason: web types are `z.infer` of these
  schemas, so typed client code cannot read a key outside the schema, and a mock that carries one
  documents a response the API does not send. Keys whose value is `undefined` are ignored (JSON drops them).
- A1: a throw inside a route handler can only hang the request, so the helper also records the error
  per page and the `page` fixture override in `mock-auth.ts` fails the test in teardown. That covers
  every spec using `mockAuthAs` / the `as*` role fixtures.
- A1: all four shared route files (`mock-routes-core/projects/finance/misc.ts`) are migrated where a
  schema exists; they are installed for every mocked spec. Mutation echoes and routes without a
  response schema in `@crm/shared` stay raw and are held by the ratchet (numbers in the PR).
  Single-spec inline mocks stay raw too (task boundary).
- A1: a route is migrated only when `@crm/shared` has its response schema; no schema is written. The
  rest stay raw, listed in the PR.
- A1: the ratchet is syntactic: it counts `jsonOk(` calls and `.fulfill(` calls whose argument
  mentions JSON, per file. It over-counts mocks built through another validating path (for example
  `fixtures/job-queue.ts`), which is conservative. Pins are per file, so moving a raw mock to another
  file also fails. `--update` can raise a pin; that is visible in the diff of
  `apps/e2e/scripts/mock-contract-baseline.json`.
- A1: the ratchet runs inside `@crm/e2e`'s `lint` script (CI "Typecheck·Lint·Unit" runs `pnpm lint`),
  so there is no new workflow and no `ci.yml` edit.
- A1: team fixture ids became UUIDs, because `teamSchema` requires them and the API sends UUIDs; two
  specs that hard-coded the old ids now read them from `TEAMS` / `DROP_TEAM`.
- A1: error bodies go through `jsonValid(route, apiErrorEnvelopeSchema, body, status)`; the default
  `GET /users/:id/contract` 404 is the first one. A mock 404 for a route whose controller returns
  `null` or a list was replaced with that real 200 body, not wrapped in an envelope.
- A1: a schema that documents a shape the API does not send is not used for that route (`contractMeDtoSchema`
  describes `GET /contracts/me`, but the controller returns signed-contract rows, so the mock is checked
  against `signedContractSchema.array()`).
- A1: the extra browser contexts of `finance-senior-flow.spec.ts` bypass the `page` fixture, so that test
  calls `assertMockContract` on both pages itself. The `beforeAll` warm-up page of
  `invoices-signing-flow.spec.ts` is left unchecked: it asserts nothing about the app.
