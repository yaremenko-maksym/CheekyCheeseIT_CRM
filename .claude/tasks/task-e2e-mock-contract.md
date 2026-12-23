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
- A1 (fix round 1, CR-M-1): a mismatch is reported with `expect.soft(...)` inside the route handler,
  and the route is still fulfilled with the original body. A throw would only hang the request;
  `expect.soft` fails the current test for any page (fixture page, `browser.newPage()`, extra
  contexts) and for specs that import `test` straight from `@playwright/test`. The per-page error
  record, `assertMockContract` and the `page` fixture override are gone.
- A1 (fix round 3, owner decision): in the four shared route files (`mock-routes-core/projects/finance/misc.ts`),
  installed for every mocked spec, every live route whose answer has an `@crm/shared` schema goes
  through `jsonValid`, mutations included, with the body the service returns (read in the controller,
  service and mapper; no request echo; real UUID fixtures). A mock with no web or E2E caller is deleted.
  The only reason left for a raw call there is "no schema that accepts the real answer"; each such call
  has a row in the PR table and is held by the ratchet. Single-spec inline mocks stay raw (task boundary).
- A1 (fix round 3, SPEC-M-7): "no schema" is decided by comparing the keys of the returned type with every
  schema `packages/shared/src/schemas` exports, not by the route name; the PR body has the result per row.
- A1 (fix round 3): a write that returns no body (`addMember` on projects and teams) answers through
  `noContent(route, status)`, an empty body, which the ratchet does not count.
- A1: a route is migrated only when `@crm/shared` has its response schema; no schema is written and
  no schema is changed. A schema gap found on the way is named in the PR, not fixed
  (`userProfileSchema` lacks `updatedAt`, which `GET /users/:id` sends, and the `GET /users` list
  also sends `updatedAt` and `hasActiveProject`, so that list stays raw).
- A1 (fix round 1, CR-M-4 / SPEC-M-3): the ratchet counts every `.fulfill(` call and every `jsonOk(`
  call in all TypeScript under `apps/e2e` (except `node_modules` and generated output; since fix round 3
  `route-helpers.ts` is counted and pinned at 3), unless the call is visibly not JSON (a non-JSON `contentType`, or status 204). Strings,
  template literals, regex literals and comments are skipped, so a `)` inside them does not end a
  call. Known limit: a local helper that wraps `fulfill` counts once, at its definition.
- A1 (fix round 1): `--update` only lowers or removes a pin. Raising a pin or adding a file is a hand
  edit of `apps/e2e/scripts/mock-contract-baseline.json`, visible in review. Known limit: replacing
  one raw mock by another in the same file keeps the count, so it passes.
- A1: the ratchet runs inside `@crm/e2e`'s `lint` script (CI "Typecheck·Lint·Unit" runs `pnpm lint`),
  so there is no new workflow and no `ci.yml` edit.
- A1: fixture ids that a schema requires to be UUIDs became UUIDs (teams, interviews, projects,
  legend entries), as the API sends UUIDs. Specs that hard-coded the old ids now read them from the
  fixtures.
- A1: error bodies go through `jsonValid(route, apiErrorEnvelopeSchema, body, status)`; the default
  `GET /users/:id/contract` 404 is the first one. A mock 404 for a route whose controller returns
  `null` or a list was replaced with that real 200 body, not wrapped in an envelope.
- A1: a schema that documents a shape the API does not send is not used for that route (`contractMeDtoSchema`
  describes `GET /contracts/me`, but the controller returns signed-contract rows, so the mock is checked
  against `signedContractSchema.array()`).
- A1 (fix round 2, item 5): only a `contentType` or `status` at the top level of the `fulfill`
  options object exempts a call; the same keys nested inside `json`/`body` or inside a comment do not.
- A1 (fix round 2, item 6): the ratchet's entry check compares real paths (`realpathSync`) of
  `process.argv[1]` and the module file, so it runs through a symlinked checkout.
- A1 (fix round 3, CR-H-1 / CR-M-2): the control pair lives in `apps/e2e/tests/documents-pdf-preview.spec.ts`,
  which CI already shards, so no `ci.yml` edit. A valid body must pass and a schema-breaking body is
  marked `test.fail()`, on the same page and flow; if the page never opens, the valid twin fails.
- A1 (fix round 2, item 8): the baseline holds per-file pins only; the unread `total` is gone.
- A1 (fix round 2): the `PROJECTS` and `INTERVIEWS` fixtures carry every key the services send
  (`projectSchema` nullable fields; `resubmitted`, `createdProjectId`), with `createdProjectId`
  set only on the HIRED interview.
- A1 (fix round 2): `GET /transactions/:id` answers one fixed transaction with a UUID id, not the URL id,
  because several specs use non-UUID ids such as `tx-1` that the real API would refuse with 400.
- A1 (fix round 2): the API has no `GET /documents/:id`; the shared mock branch still answers a valid
  `documentSchema` body in case a spec reaches it. `GET /projects/:id` is checked against
  `projectDetailSchema` (web reads it as `ProjectDetailDto`).
