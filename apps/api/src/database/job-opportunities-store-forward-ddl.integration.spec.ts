/**
 * The production forward DDL of the `job_opportunities` store (r5 Task 1.3a) produces
 * the SAME catalog as `drizzle-kit push` of the Drizzle schema — and applying it twice
 * changes nothing.
 *
 * Why this spec exists at all
 * ---------------------------
 * The store has TWO descriptions: `src/database/schema/job-{opportunities,collection,
 * metering,queue}.ts`, which is what dev and CI get through `db:push`, and
 * `drizzle/manual/2026-10-17_job_opportunities_store{,_indexes}.sql`, which is what
 * PRODUCTION gets — the prod image does not ship drizzle-kit. Nothing in the build
 * relates the two. A missing CHECK, a partial index whose predicate drifted, an FK with
 * `ON DELETE SET NULL` where the schema says `RESTRICT`: every one of those passes
 * typecheck, passes the unit suite, passes the `db:push` CI job, and is discovered on
 * production, where the only remedy is another hand-written migration. So the
 * comparison is done by EXECUTION, here, on every integration run.
 *
 * WHERE THE EXPECTED SET COMES FROM, AND WHY IT MATTERS (CR-M-1 / SPEC-M-1)
 * -------------------------------------------------------------------------
 * The first revision of this spec parsed its object list out of the SQL files and then
 * filtered the reference side by those same names. Code review and spec review found the
 * consequence independently: an object left out of the SQL shrinks BOTH sides together.
 * Measured on this branch before the fix, by deleting one object at a time from the SQL:
 *   - a missing CHECK on `job_sources`  -> spec GREEN. The hole, fully unprotected.
 *   - a missing table / `job_sources` column / index -> RED, but only because a
 *     hand-maintained count constant (18/18/44) happened to disagree. Counts catch a
 *     shrink; they do not catch a SWAP, and they are correct only while someone keeps
 *     updating them.
 *   - a missing enum -> the apply itself fails, because a column declares the type.
 * So nothing here is derived from the file under test any more:
 *   - WHICH objects belong to the store comes from the Drizzle schema sources (the
 *     `pgTable(…)` / `pgEnum(…)` declarations in the four store modules and
 *     `enums.ts`) plus a hardcoded record of what `job_sources` looked like BEFORE this
 *     store, which is a historical fact that cannot change;
 *   - WHAT each object should look like comes from `public`, built by `db:push`.
 * An object missing from the SQL is therefore an object the reference has and the
 * candidate does not — a difference, not a shared blind spot. The four red runs proving
 * that are recorded in the PR.
 *
 * What it compares
 * ----------------
 * Both sides are real databases, not metadata read twice:
 *   * `public` — built by `db:push` from the Drizzle schema (CI runs it before the
 *     integration suite; `assertRealDbSchema` below fails loudly if it did not);
 *   * an isolated schema — built by applying the two forward SQL files, statement by
 *     statement, exactly as `psql < file` would.
 * Then: enum types with their VALUE ORDER, columns with type / nullability / default /
 * identity / generated / collation / position, constraints with their full definition
 * (which is where FK actions and CHECK expressions live) and their validated state, and
 * indexes with their full definition (which is where `DESC NULLS LAST`, a partial
 * predicate and `NULLS NOT DISTINCT` live), plus `indisvalid` so a half-built concurrent
 * index is a failure and not a silent pass.
 *
 * Why an isolated schema and not a second database
 * ------------------------------------------------
 * Same reason as `user-locale-migration.integration.spec.ts`: `public` already HAS the
 * store (that is the reference side), so applying the files there would create nothing
 * and prove nothing. The isolated schema is what makes the forward SQL actually run.
 * It is possible only because no statement in those files is schema-qualified — see the
 * note on the foreign keys in part 1's header.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Pool, type PoolClient } from 'pg'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { splitSqlStatements } from './manual-sql-statements'
import { assertRealDbSchema, hasDatabaseUrl } from '../test/require-real-db'
import { shortenLockTimeout } from '../test/shorten-lock-timeout'
import { parkConcurrentBuild, withNotices } from './__test-helpers__/concurrent-index-build'
import {
  dropRolesCreatedReportingLeaks,
  installDeployRoles,
} from './__test-helpers__/deploy-ddl-preconditions'

const MANUAL_DIR = join(__dirname, '..', '..', 'drizzle', 'manual')
const SCHEMA_DIR = join(__dirname, 'schema')
const PART_1 = '2026-10-17_job_opportunities_store.sql'
const PART_2 = '2026-10-17_job_opportunities_store_indexes.sql'
/**
 * SR-M-4. The ALTER-shaped path for a store that is ALREADY deployed (r5 Task
 * 1.4b-ii: the REASON_REDACTED evidence row). Before this const existed the
 * part list was PART_1 + PART_2 and nothing in the repository applied this file
 * at all — so the two paths could drift apart, one of them be changed and the
 * other not, and no test anywhere would notice. The reviewer measured them
 * byte-identical on the day it was written, which is exactly why it is pinned
 * now, while that is still true: a missing pin is cheapest to add before it has
 * a divergence to report.
 */
const PART_3_MIGRATION = '2026-10-21_job_queue_reason_redacted.sql'
/**
 * r5 Task 1.4b-iii. The upgrade file for the redaction becoming callable. The part of it
 * this spec can see is the table half: `ck_job_queue_actions_redaction_reason_null`
 * (SR-M-5 of PR #1075), which part 1 declares inline in `CREATE TABLE IF NOT EXISTS` and
 * which therefore reaches a deployed database ONLY through this file. Its function half
 * (the redaction's new signature) is pinned against the triggers file in
 * `job-queue-append-only.integration.spec.ts`.
 */
const PART_4_MIGRATION = '2026-10-22_job_queue_redaction_callable.sql'
/**
 * r5 Task 2.5 T1. `job_collection_runs.account_key` and the two single-flight indexes
 * (`uq_job_collection_runs_one_started_per_{source,account}`) are declared in Drizzle,
 * so the `db:push` reference carries them, and production gets them ONLY through this
 * file. It is therefore part of every forward path below — applied after parts 1 and 2,
 * as `deploy.yml` will apply it — and on a fresh store it is a REAL upgrade: parts 1 and
 * 2 create `job_collection_runs` without the column, and this file adds it.
 *
 * It was STAGED in `drizzle/manual-staged/` until DevOps wired the deploy and moved it to
 * `manual/` (backlog 337, together with the 2026-10-24 manifest seed delta). `readPart`
 * looks in `manual/` first and still falls back to `manual-staged/`, where a migration
 * waits until its own deploy wiring lands: the move changes no byte of the file.
 */
const PART_5_MIGRATION = '2026-10-24_job_run_single_flight.sql'
/** The indexes PART_5 creates; the reference counts them beside part 2's own. */
const PART_5_INDEXES = [
  'uq_job_collection_runs_one_started_per_account',
  'uq_job_collection_runs_one_started_per_source',
] as const
/**
 * r5 Task 2.5 T8. `job_sources.host_key` (with its CHECK and `idx_job_sources_host_key`) and the
 * table `job_source_hosts` are declared in Drizzle (`job-sourcing.ts`), so the `db:push`
 * reference carries them, and production gets them ONLY through this file. Applied after
 * PART_5, as the deploy will. STAGED like PART_5 (`readPart` falls back to `manual-staged/`).
 */
const PART_6_MIGRATION = '2026-10-24_job_source_hosts.sql'
/** The index PART_6 creates; the reference counts it beside part 2's and PART_5's. */
const PART_6_INDEXES = ['idx_job_sources_host_key'] as const
/** The `job_sources` column PART_6 adds: not one of part 1's, so not in its header list. */
const PART_6_JOB_SOURCES_COLUMNS = ['host_key']
/** The tables PART_6 creates. Declared in `job-sourcing.ts`, which is not a store module. */
const PART_6_TABLES = ['job_source_hosts']
/**
 * Source fetch strategy U2. The six run metric columns and `job_sources.slowdown_level`, each with
 * its CHECK, are declared in Drizzle, so the `db:push` reference carries them, and production gets
 * them ONLY through this file. Applied after PART_6, as the deploy will. PROMOTED (lives in `manual/`),
 * so `readPart` finds it directly.
 */
const PART_7_MIGRATION = '2026-10-31_job_run_metrics_slowdown.sql'
/** The `job_sources` column PART_7 adds: not one of part 1's, so not in its header list. */
const PART_7_JOB_SOURCES_COLUMNS = ['slowdown_level']
/**
 * SR-M-4. The partial unique index `uq_job_sources_inventory_type_namespace` and the
 * partial CHECK `ck_job_sources_inventory_namespace_nonempty` (both keyed on `type IN (…)`, NO
 * column) are declared in Drizzle, so the `db:push` reference carries them, and production gets
 * them ONLY through this file. Applied after PART_7, as the deploy will. PROMOTED (lives in `manual/`),
 * so `readPart` finds it directly. Adds NO `job_sources` column.
 */
const PART_8_MIGRATION = '2026-11-02_job_sources_inventory_uniqueness.sql'
/** The index PART_8 creates; the reference counts it beside part 2's, PART_5's and PART_6's. */
const PART_8_INDEXES = ['uq_job_sources_inventory_type_namespace'] as const
/**
 * SR-H-2 (PR #1227). `job_source_records.source_id` (nullable), its ON DELETE SET NULL FK
 * `fk_job_source_records_source` and the index `idx_job_source_records_source` are declared in
 * Drizzle (`job-opportunities.ts`), so the `db:push` reference carries them, and production gets them
 * ONLY through this file. Applied after PART_8, as the deploy will. PROMOTED (lives in `manual/`),
 * so `readPart` finds it directly. Adds ONE column and ONE index to `job_source_records`.
 */
const PART_9_MIGRATION = '2026-11-02_job_source_records_source_id.sql'
/** The index PART_9 creates; the reference counts it beside the earlier parts'. */
const PART_9_INDEXES = ['idx_job_source_records_source'] as const
/**
 * PART_10 — CR-M-4: the generic-pending partial index
 * `idx_job_dirty_work_pending_generic` on `job_dirty_work (status, created_at) WHERE reason <>
 * 'DETAIL_FETCH'`, declared in Drizzle (`job-collection.ts`), so the `db:push` reference carries it
 * and production gets it ONLY through this file. Applied after PART_9, as the deploy will. PROMOTED
 * (lives in `manual/`), so `readPart` finds it directly. It is the one later part built with `CREATE INDEX
 * CONCURRENTLY`, which `applyParts` runs statement-by-statement in autocommit (not a transaction),
 * exactly as part 2's concurrent builds are.
 */
const PART_10_MIGRATION = '2026-11-02_job_dirty_work_pending_partial.sql'
/** The index PART_10 creates; the reference counts it beside part 2's, PART_5/6/8/9's. */
const PART_10_INDEXES = ['idx_job_dirty_work_pending_generic'] as const
/**
 * PART_11 — backlog 347 (1): the reason-partition partial indexes on
 * `job_dirty_work (status, created_at)`, declared in Drizzle (`job-collection.ts`) so the
 * `db:push` reference carries them; production gets them ONLY through this file. Applied after
 * PART_10, as the deploy will. PROMOTED (lives in `manual/`), so `readPart` finds it directly;
 * `CREATE INDEX CONCURRENTLY`, run statement-by-statement in autocommit by `applyParts`, like PART_10.
 */
const PART_11_MIGRATION = '2026-11-03_job_dirty_work_partition_partial.sql'
const PART_11_INDEXES = [
  'idx_job_dirty_work_pending_match',
  'idx_job_dirty_work_pending_availability',
] as const
/**
 * PART_12 — r5 Phase 6 T0: `job_queue_assignments` becomes a per-senior
 * submission — `senior_id` + its FK, UNIQUE(opportunity_id) replaced by
 * UNIQUE(opportunity_id, senior_id). Declared in Drizzle (`job-queue.ts`, `senior_id` LAST so
 * the column rank matches an `ADD COLUMN`); production gets it ONLY through this file. Applied
 * after PART_11, as the deploy will. PROMOTED (lives in `manual/`), so `readPart` finds it
 * directly. Adds no standalone index (the UNIQUE replaces one).
 */
const PART_12_MIGRATION = '2026-11-04_job_queue_submissions_per_senior.sql'
/**
 * PART_13 — r5 Task 6.1 SR-M-1/2: `job_opportunities` gains `evaluated_revision`,
 * `evaluation_verdict` (the new enum `job_opportunity_verdict`), `evaluated_inputs_version` and
 * their all-or-none CHECK. Declared in
 * Drizzle last, so the column rank matches an `ADD COLUMN`; production gets them ONLY through this
 * file. Applied after PART_12, as the deploy will. PROMOTED (lives in `manual/`), so `readPart`
 * finds it directly. Adds no standalone index.
 */
const PART_13_MIGRATION = '2026-11-04_job_opportunities_evaluation_verdict.sql'
/**
 * PART_14 — r5 Task 6.4c: `job_opportunities` gains `role_family` and its
 * bounded CHECK. Declared in Drizzle last, so the column rank matches an `ADD COLUMN`; production
 * gets it ONLY through this file. Applied after PART_13, as the deploy will. PROMOTED (lives in
 * `manual/`), so `readPart` finds it directly. Adds no index.
 */
const PART_14_MIGRATION = '2026-11-05_job_opportunities_role_family.sql'
/**
 * PART_15 — r5 Phase 6: `job_opportunities` gains `manual_team_id` and its
 * RESTRICT FK to `teams` (the manual card's owner team); `job_queue_assignments` gains
 * `resume_id` and its SET NULL FK to `senior_resumes`. Each declared in Drizzle last, so the column
 * rank matches an `ADD COLUMN`; production gets them ONLY through this file. Applied after PART_14,
 * as the deploy will. PROMOTED (lives in `manual/`), so `readPart` finds it directly. Adds no index.
 */
const PART_15_MIGRATION = '2026-11-05_job_opportunities_manual_team.sql'
/**
 * PART_16 — senior roles PR 2: `job_opportunities` gains `technical_roles`, `role_status`,
 * `role_classifier_version`, their CHECKs and a GIN index. The same file also adds
 * `users.technical_roles` (the stub `users` takes it like production does; `users` is not compared
 * here) and creates the `job_role_classifications` cache, which `technical-roles-forward-ddl` holds
 * to its Drizzle declaration — this spec only lists it as a known non-store table. Declared in
 * Drizzle last, so the column rank matches an `ADD COLUMN`. Applied after PART_15, as the deploy
 * will. PROMOTED (lives in `manual/`), so `readPart` finds it directly.
 */
const PART_16_MIGRATION = '2026-11-17_technical_roles.sql'
const PART_16_INDEXES = ['idx_job_opportunities_technical_roles'] as const
/**
 * PART_17 — senior roles 3b Task 3.4 / 6.1: the role-AI candidate scan's partial index
 * `idx_job_opportunities_role_pending` on `job_opportunities (last_observed_at DESC, id) WHERE
 * role_status = 'PENDING'`. Index only — no table, column or constraint — so the ALTER-path
 * comparison below does not list it, like PART_10/11. Applied after PART_16, which adds the
 * `role_status` column its predicate reads; before it the apply fails with 42703. PROMOTED (lives
 * in `manual/`), so `readPart` finds it directly. Its own predicate, column order and query plan
 * are held by `role-pending-index-forward-ddl.integration.spec.ts`.
 */
const PART_17_MIGRATION = '2026-11-18_job_opportunities_role_pending_index.sql'
const PART_17_INDEXES = ['idx_job_opportunities_role_pending'] as const
/**
 * PART_18 — role-AI spend Task 3: `ck_job_opportunities_role_status` gains `'OUT_OF_SCOPE'` (DROP +
 * ADD of the one CHECK, no column or index). Applied after PART_17, as the deploy will; before
 * PART_16 the constraint does not exist. PROMOTED (lives in `manual/`), so `readPart` finds it
 * directly. Its own upgrade and rollback are held by `role-status-out-of-scope-ddl.integration.spec.ts`.
 */
const PART_18_MIGRATION = '2026-11-19_role_status_out_of_scope.sql'
/**
 * PART_19 — sources-17 (PR #1451): `job_opportunities` gains `salary_min`, `salary_max`,
 * `salary_currency`, `salary_period`, `salary_monthly_top`, their three CHECKs and the partial
 * index `idx_job_opportunities_salary` on `(salary_currency, salary_monthly_top) WHERE
 * salary_currency IS NOT NULL`. Declared in Drizzle last, so the column rank matches an `ADD
 * COLUMN`; production gets them ONLY through this file. Applied after PART_18, as the deploy will.
 * PROMOTED (lives in `manual/`), so `readPart` finds it directly.
 */
const PART_19_MIGRATION = '2026-11-21_job_opportunities_salary.sql'
const PART_19_INDEXES = ['idx_job_opportunities_salary'] as const
/**
 * PART_20 — queue sort by publication date: `job_queue_generation_entries` gains the nullable
 * `published_at` snapshot and the nullable `published_order_key` with its CHECK and the unique
 * index `uq_job_queue_generation_entries_published_order`. Declared in Drizzle last, so the column
 * rank matches an `ADD COLUMN`. Applied after PART_19, as the deploy will. PROMOTED (in `manual/`).
 */
const PART_20_MIGRATION = '2026-11-25_job_queue_entries_published_at.sql'
const PART_20_INDEXES = ['uq_job_queue_generation_entries_published_order'] as const
/**
 * PART_21 — backlog 471: `job_collection_runs` gains `quarantined` (integer NOT NULL DEFAULT 0) and
 * its three counter CHECKs are rebuilt with the new term. Declared in Drizzle last, so the column
 * rank matches an `ADD COLUMN`. Applied after PART_20, as the deploy will. In `manual/`. No index.
 */
const PART_21_MIGRATION = '2026-12-15_job_collection_runs_quarantined.sql'
/** Created by PART_16, compared by `technical-roles-forward-ddl.integration.spec.ts`. */
const PART_16_OTHER_TABLES = ['job_role_classifications']
const REDACTION_REASON_NULL = 'ck_job_queue_actions_redaction_reason_null'
const SCHEMA = 'ddl_job_opportunities_store'
/** Its own schema, so the migration path cannot disturb the fresh-path comparison. */
const MIGRATION_SCHEMA = 'ddl_job_queue_reason_redacted_alter'
const CONFIG_GUARD_SCHEMA = 'ddl_job_sources_config_guard'
/** Its own schema too: the T1/T1b cases seed rows and bad states before PART_5 runs. */
const T1_SCHEMA = 'ddl_job_runs_single_flight'
/** Task 2.5 T8: PART_6 over planted bad states, in its own schema. */
const T8_SCHEMA = 'ddl_job_source_hosts'
/** A non-superuser used to reproduce the masked-progress-row case (SR-M-4). */
const UNPRIVILEGED_ROLE = 'ddl_forward_ddl_probe'
/** Two indexes on one table, so "a build on the same table" is expressible. */
const PARKABLE_TABLE = 'job_opportunities'
const PARKED_INDEX = 'idx_job_opportunities_availability'
const OTHER_INDEX_SAME_TABLE = 'idx_job_opportunities_candidate_key'
const STORE_PARK = { schema: SCHEMA, searchPath: SCHEMA, table: PARKABLE_TABLE }

/** The Drizzle modules that, between them, declare exactly this store's tables. */
const STORE_MODULES = [
  'job-opportunities.ts',
  'job-collection.ts',
  'job-metering.ts',
  'job-queue.ts',
]

/**
 * `job_sources` as production had it BEFORE this store — the one thing here that is
 * hardcoded, because it is the one thing neither side can supply: the reference
 * (`public`) carries the EXTENDED table, and deriving the split from the SQL under test
 * is the circularity this whole section exists to remove. It is a historical fact, taken
 * from a `db:push` of the tree at `fdcb4325` (the parent of #1011), so it cannot drift:
 * what production had in October 2026 is settled. If a future task adds a column to
 * `job_sources` OUTSIDE this store, it belongs in these lists.
 */
const PRE_STORE_JOB_SOURCES_COLUMNS = [
  'id',
  'type',
  'config',
  'enabled',
  'last_collected_at',
  'budget_limit',
  'budget_window',
  'budget_used',
  'budget_window_started_at',
  'trigger_mode',
  'min_interval_hours',
  'disabled_reason',
  'created_at',
  'updated_at',
] as const
const PRE_STORE_JOB_SOURCES_CONSTRAINTS = ['job_sources_pkey', 'uq_job_sources_type_config']
const PRE_STORE_JOB_SOURCES_INDEXES = ['job_sources_pkey', 'uq_job_sources_type_config']

/**
 * The `job_*` enum types that predate this store. `enums.ts` declares 28 in total; these
 * 8 are older, which is what leaves the 20 the forward DDL creates (19 in PART_1, one in
 * PART_13). (The arithmetic also explains the "~27" figure in the original task brief,
 * written before PART_13.)
 */
const PRE_STORE_ENUMS = [
  'job_exclusion_kind',
  'job_posting_signal_kind',
  'job_queue_status',
  'job_seniority',
  'job_source_budget_window',
  'job_source_trigger_mode',
  'job_source_type',
  'job_suggestion_status',
]

/** Tripwires on the DERIVED expectation — they fail if the reference side shifts. */
const EXPECTED = { tables: 19, enums: 20, jobSourcesColumns: 20, indexes: 44 } as const
/**
 * The standalone indexes beyond part 2's 44: T1's two (PART_5), T8's one (PART_6), SR-M-4's one
 * (PART_8), SR-H-2's one (PART_9), CR-M-4's one (PART_10), backlog 347's two (PART_11), the
 * senior-roles GIN index (PART_16), the PENDING candidate partial index (PART_17), the
 * salary partial index (PART_19) and the published-order index (PART_20). PART_7 adds columns
 * only, no index.
 */
const LATER_INDEXES = [
  ...PART_5_INDEXES,
  ...PART_6_INDEXES,
  ...PART_8_INDEXES,
  ...PART_9_INDEXES,
  ...PART_10_INDEXES,
  ...PART_11_INDEXES,
  ...PART_16_INDEXES,
  ...PART_17_INDEXES,
  ...PART_19_INDEXES,
  ...PART_20_INDEXES,
]

const STAGED_DIR = join(__dirname, '..', '..', 'drizzle', 'manual-staged')
const readPart = (name: string): string =>
  readFileSync(
    existsSync(join(MANUAL_DIR, name)) ? join(MANUAL_DIR, name) : join(STAGED_DIR, name),
    'utf8',
  )

/**
 * Membership, read off the Drizzle declarations rather than the SQL under test. Textual
 * on purpose: importing the four modules directly (rather than through the `./schema`
 * barrel) trips the finance/transactions circular initialisation, and the barrel cannot
 * say WHICH of its 67 tables belong to this store. The `pgTable('name'` form is uniform
 * across the codebase, and the count assertion below makes a parse failure loud.
 */
function declaredStoreTables(): string[] {
  const names = new Set<string>()
  for (const file of STORE_MODULES) {
    const source = readFileSync(join(SCHEMA_DIR, file), 'utf8')
    for (const match of source.matchAll(/pgTable\(\s*'([a-z_0-9]+)'/g)) names.add(match[1]!)
  }
  // T8's table, read from its own module BY NAME: `job-sourcing.ts` also declares the
  // pre-store tables, so it cannot join STORE_MODULES wholesale. A missing declaration fails
  // here rather than shrinking both sides of the comparison.
  const t8Source = readFileSync(join(SCHEMA_DIR, 'job-sourcing.ts'), 'utf8')
  for (const table of PART_6_TABLES) {
    if (!t8Source.includes(`pgTable(\n  '${table}'`)) {
      throw new Error(`job-sourcing.ts no longer declares ${table}`)
    }
    names.add(table)
  }
  return [...names].sort()
}

/** Every `job_*` enum the Drizzle schema declares, minus the ones that predate the store. */
function declaredStoreEnums(): string[] {
  const source = readFileSync(join(SCHEMA_DIR, 'enums.ts'), 'utf8')
  const all = new Set<string>()
  for (const match of source.matchAll(/pgEnum\(\s*'(job_[a-z_0-9]+)'/g)) all.add(match[1]!)
  return [...all].filter((name) => !PRE_STORE_ENUMS.includes(name)).sort()
}

const STORE_TABLES = declaredStoreTables()
const STORE_ENUMS = declaredStoreEnums()

/**
 * How a column's ordinal position is compared. Shared with the test that pins it, so
 * reverting it to a raw `attnum` fails there (CR-L-8) — `attnum` values are never
 * reused, so any catalog that has ever dropped a column carries gaps that a fresh
 * `db:push` does not, and comparing the raw number would fail on a developer's
 * long-lived database while CI stayed green. The RANK is what carries meaning.
 */
const POSITION_EXPRESSION = `CASE
              WHEN c.relname = 'job_sources' THEN NULL
              ELSE row_number() OVER (PARTITION BY c.relname ORDER BY a.attnum)
            END`

type Row = Record<string, unknown>
type Catalog = { enums: Row[]; columns: Row[]; constraints: Row[]; indexes: Row[] }

/**
 * THE index comparison (round 3, CR-M-5): the real case and its positive control both call
 * this one function, so the control proves the comparison the spec actually relies on —
 * not a re-statement of it that would stay green if the real one were deleted.
 */
function assertIndexesMatch(candidate: Catalog, ref: Catalog): void {
  // By NAME first, so a missing or extra index is reported by its name (a deep-equality
  // failure on 76 rows abbreviates them in the error message); then the full definitions,
  // which catch a same-named index whose shape drifted.
  // The names go into the assertion's own message, which vitest never truncates (it
  // abbreviates the compared values themselves).
  const names = (c: Catalog) => c.indexes.map((r) => String(r['name']))
  const missing = names(ref).filter((n) => !names(candidate).includes(n))
  const extra = names(candidate).filter((n) => !names(ref).includes(n))
  expect(
    [...missing, ...extra],
    `indexes missing from the candidate: [${missing.join(', ')}]; extra in it: [${extra.join(', ')}]`,
  ).toEqual([])
  expect(candidate.indexes).toEqual(ref.indexes)
}

/** The standalone (not constraint-backed) indexes of a catalog — what the tripwire counts. */
function standaloneIndexNames(ref: Catalog): unknown[] {
  const constraintBacked = new Set(
    ref.constraints.filter((r) => r['kind'] === 'p' || r['kind'] === 'u').map((r) => r['name']),
  )
  return ref.indexes.filter((r) => !constraintBacked.has(r['name'])).map((r) => r['name'])
}

/**
 * THE standalone-index tripwire (round 3, CR-M-5): part 2's 44 plus the two Task 2.5 T1
 * adds through PART_5, by count and by name. Shared by the derivation case and the
 * positive controls for the same reason as `assertIndexesMatch`.
 */
function assertStandaloneIndexTripwire(ref: Catalog): void {
  const standalone = standaloneIndexNames(ref)
  expect(standalone).toHaveLength(EXPECTED.indexes + LATER_INDEXES.length)
  // By name: the T1 / T8 indexes absent from the catalog, named in the assertion's own message.
  const absent = LATER_INDEXES.filter((n) => !standalone.includes(n))
  expect(absent, `T1 indexes absent by name: [${absent.join(', ')}]`).toEqual([])
}

/**
 * `pg_get_constraintdef` / `pg_get_indexdef` / `format_type` schema-qualify a name that
 * is not visible in the reading session's `search_path`, so the same object renders
 * differently depending on which side it is read from. Erase the schema prefix on both
 * sides and what remains is comparable.
 */
const unqualify = (text: string, schema: string): string =>
  text.split(`"${schema}".`).join('').split(`${schema}.`).join('')

/**
 * The catalog of the store's objects in one schema, restricted by the membership lists
 * above — never by anything the SQL under test says.
 */
async function readCatalog(client: PoolClient, schema: string): Promise<Catalog> {
  const enums = await client.query(
    `SELECT t.typname AS name, e.enumlabel AS label
       FROM pg_type t
       JOIN pg_enum e ON e.enumtypid = t.oid
       JOIN pg_namespace n ON n.oid = t.typnamespace
      WHERE n.nspname = $1 AND t.typname = ANY($2::text[])
      ORDER BY t.typname, e.enumsortorder`,
    [schema, STORE_ENUMS],
  )

  // CR-L-2: identity, generated, collation and ordinal position are compared too.
  // Position is compared only for the store's OWN tables, where both sides are built by
  // a single `CREATE TABLE`: on `job_sources` the reference gets the new columns inside
  // its `CREATE TABLE` while the candidate appends them with `ALTER TABLE`, so the
  // physical order legitimately differs there and carries no meaning either way.
  // CR-L-4: the DENSE rank of `attnum`, not `attnum` itself. A raw `attnum` differs
  // between two catalogs that agree on everything observable as soon as one of them has
  // ever had a column dropped — `attnum` values are never reused — so comparing it would
  // fail on a developer's long-lived database while CI, which is always freshly pushed,
  // stayed green. The rank compares the ORDER, which is the only part that means
  // anything, and is identical whatever the gaps.
  const columns = await client.query(
    `SELECT c.relname AS table_name, a.attname AS column_name,
            format_type(a.atttypid, a.atttypmod) AS data_type,
            a.attnotnull AS not_null,
            coalesce(pg_get_expr(d.adbin, d.adrelid), '') AS default_expr,
            a.attidentity AS identity,
            a.attgenerated AS generated,
            coalesce(co.collname, '') AS collation,
            ${POSITION_EXPRESSION} AS position
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_attribute a ON a.attrelid = c.oid
       LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
       LEFT JOIN pg_collation co ON co.oid = a.attcollation
      WHERE n.nspname = $1 AND c.relkind = 'r'
        AND a.attnum > 0 AND NOT a.attisdropped
        AND (c.relname = ANY($2::text[])
             OR (c.relname = 'job_sources' AND NOT (a.attname = ANY($3::text[]))))
      ORDER BY c.relname, a.attname`,
    [schema, STORE_TABLES, PRE_STORE_JOB_SOURCES_COLUMNS],
  )

  const constraints = await client.query(
    `SELECT c.relname AS table_name, con.conname AS name, con.contype AS kind,
            pg_get_constraintdef(con.oid) AS definition, con.convalidated AS validated
       FROM pg_constraint con
       JOIN pg_class c ON c.oid = con.conrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1
        AND (c.relname = ANY($2::text[])
             OR (c.relname = 'job_sources' AND NOT (con.conname = ANY($3::text[]))))
      ORDER BY c.relname, con.conname`,
    [schema, STORE_TABLES, PRE_STORE_JOB_SOURCES_CONSTRAINTS],
  )

  const indexes = await client.query(
    `SELECT c.relname AS table_name, ic.relname AS name,
            pg_get_indexdef(i.indexrelid) AS definition, i.indisvalid AS valid
       FROM pg_index i
       JOIN pg_class c ON c.oid = i.indrelid
       JOIN pg_class ic ON ic.oid = i.indexrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1
        AND (c.relname = ANY($2::text[])
             OR (c.relname = 'job_sources' AND NOT (ic.relname = ANY($3::text[]))))
      ORDER BY c.relname, ic.relname`,
    [schema, STORE_TABLES, PRE_STORE_JOB_SOURCES_INDEXES],
  )

  // CR-L-2: table-level storage and policy flags, folded into the column rows so a
  // single comparison covers them. `relpersistence` would catch an UNLOGGED table (a
  // plausible hand-written slip that loses the table on crash recovery) and
  // `relrowsecurity` an RLS difference, which matters once 1.3b/1.3c land.
  const relFlags = await client.query(
    `SELECT c.relname AS table_name, c.relpersistence AS persistence,
            c.relrowsecurity AS row_security, c.relkind AS kind
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND c.relname = ANY($2::text[])
      ORDER BY c.relname`,
    [schema, STORE_TABLES],
  )

  const scrub = (rows: Row[], field: string): Row[] =>
    rows.map((r) => ({ ...r, [field]: unqualify(String(r[field]), schema) }))

  return {
    enums: enums.rows,
    columns: [...scrub(columns.rows, 'data_type'), ...relFlags.rows],
    constraints: scrub(constraints.rows, 'definition'),
    indexes: scrub(indexes.rows, 'definition'),
  }
}

/**
 * Part 2's INVALID-index sweep on its own. Needed because the sweep must be exercised
 * under a role that could not run the rest of the file, and because a test about the
 * sweep should fail on the sweep rather than on an unrelated statement.
 */
function part2Blocks(): { sweep: string; finalCheck: string } {
  const blocks = readPart(PART_2).match(/DO \$\$\nDECLARE[\s\S]*?\nEND \$\$;/g)
  if (blocks?.length !== 2) {
    throw new Error(`expected 2 DO blocks in ${PART_2}, found ${blocks?.length ?? 0}`)
  }
  return { sweep: blocks[0]!, finalCheck: blocks[1]! }
}

/**
 * Applies the named files statement by statement, the way `psql < file` would.
 *
 * The part list is a parameter because the sweep tests must apply PART 2 ALONE: part 1
 * takes a ShareRowExclusive lock on `job_opportunities` for each of its foreign keys
 * (an `ALTER TABLE … ADD CONSTRAINT` acquires the lock before the `duplicate_object`
 * guard can swallow anything), that conflicts with a concurrent index build on the same
 * table, and the file's own `lock_timeout` then correctly fails the apply. That is
 * right behaviour and has nothing to do with the sweep.
 */
async function applyParts(
  client: PoolClient,
  parts: readonly string[],
  read: (part: string) => string = readPart,
): Promise<void> {
  for (const part of parts) {
    for (const statement of splitSqlStatements(read(part))) {
      try {
        await client.query(statement)
      } catch (error) {
        throw new Error(
          `${part}: statement failed\n--- statement ---\n${statement}\n--- error ---\n${
            (error as Error).message
          }`,
        )
      }
    }
  }
}

/**
 * The full forward path for the store as `deploy.yml` applies it. The name predates
 * PART_5 (Task 2.5 T1); it is kept so the history of the tests that call it reads on.
 */
const applyBothParts = (client: PoolClient): Promise<void> =>
  applyParts(client, [
    PART_1,
    PART_2,
    PART_5_MIGRATION,
    PART_6_MIGRATION,
    PART_7_MIGRATION,
    PART_8_MIGRATION,
    PART_9_MIGRATION,
    PART_10_MIGRATION,
    PART_11_MIGRATION,
    PART_12_MIGRATION,
    PART_13_MIGRATION,
    PART_14_MIGRATION,
    PART_15_MIGRATION,
    PART_16_MIGRATION,
    PART_17_MIGRATION,
    PART_18_MIGRATION,
    PART_19_MIGRATION,
    PART_20_MIGRATION,
    PART_21_MIGRATION,
  ])
const applyIndexesOnly = (client: PoolClient): Promise<void> => applyParts(client, [PART_2])

/**
 * Builds "production before this store" inside `schema`: the objects the forward DDL
 * depends on and does not create. Shapes are copied out of `public` rather than spelled
 * out here, so the stub cannot drift from the real catalogue and quietly weaken the
 * comparison; only the NAMES are stated, and those are historical.
 */
async function buildPreStoreStub(client: PoolClient, schema: string): Promise<void> {
  await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
  await client.query(`CREATE SCHEMA ${schema}`)
  await client.query(`SET search_path TO ${schema}`)

  for (const typeName of PRE_STORE_ENUMS) {
    const labels = await client.query(
      `SELECT e.enumlabel FROM pg_enum e
         JOIN pg_type t ON t.oid = e.enumtypid
         JOIN pg_namespace n ON n.oid = t.typnamespace
        WHERE n.nspname = 'public' AND t.typname = $1
        ORDER BY e.enumsortorder`,
      [typeName],
    )
    if (!labels.rowCount) {
      throw new Error(
        `[forward-ddl spec] public.${typeName} not found — the reference schema is ` +
          'unmigrated, so there is nothing to compare the forward DDL against.',
      )
    }
    const values = labels.rows.map((r: { enumlabel: string }) => `'${r.enumlabel}'`).join(', ')
    await client.query(`CREATE TYPE ${typeName} AS ENUM (${values})`)
  }

  // FK targets. Only `id` is referenced, so only `id` is stubbed; neither table is part
  // of the comparison.
  await client.query(`CREATE TABLE users (id uuid PRIMARY KEY)`)
  await client.query(`CREATE TABLE teams (id uuid PRIMARY KEY)`)
  // PART_15's `fk_job_queue_assignments_resume` target.
  await client.query(`CREATE TABLE senior_resumes (id uuid PRIMARY KEY)`)
  // Empty source tables so PART_9's backfill UPDATE resolves (matches no rows => no-op).
  await client.query(`CREATE TABLE job_run_records (run_id uuid, source_record_id uuid)`)

  const baseColumns = await client.query(
    `SELECT a.attname,
            format_type(a.atttypid, a.atttypmod) AS data_type,
            a.attnotnull,
            replace(coalesce(pg_get_expr(d.adbin, d.adrelid), ''), 'public.', '') AS default_expr
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_attribute a ON a.attrelid = c.oid
       LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
      WHERE n.nspname = 'public' AND c.relname = 'job_sources'
        AND a.attnum > 0 AND NOT a.attisdropped
        AND a.attname = ANY($1::text[])
      ORDER BY a.attnum`,
    [PRE_STORE_JOB_SOURCES_COLUMNS],
  )
  if (baseColumns.rowCount !== PRE_STORE_JOB_SOURCES_COLUMNS.length) {
    throw new Error(
      `[forward-ddl spec] public.job_sources has ${baseColumns.rowCount} of the ` +
        `${PRE_STORE_JOB_SOURCES_COLUMNS.length} pre-store columns — the historical list ` +
        'in this spec no longer matches the reference schema.',
    )
  }
  const columnDdl = baseColumns.rows
    .map((r: { attname: string; data_type: string; attnotnull: boolean; default_expr: string }) => {
      const parts = [`"${r.attname}"`, r.data_type.replace(/^public\./, '')]
      if (r.default_expr) parts.push(`DEFAULT ${r.default_expr}`)
      if (r.attnotnull) parts.push('NOT NULL')
      return `  ${parts.join(' ')}`
    })
    .join(',\n')
  await client.query(`CREATE TABLE job_sources (\n${columnDdl}\n)`)

  const baseConstraints = await client.query(
    `SELECT con.conname, pg_get_constraintdef(con.oid) AS definition
       FROM pg_constraint con
       JOIN pg_class c ON c.oid = con.conrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = 'job_sources'
        AND con.conname = ANY($1::text[])
      ORDER BY con.conname`,
    [PRE_STORE_JOB_SOURCES_CONSTRAINTS],
  )
  for (const row of baseConstraints.rows as Array<{ conname: string; definition: string }>) {
    await client.query(`ALTER TABLE job_sources ADD CONSTRAINT "${row.conname}" ${row.definition}`)
  }
}

let pool: Pool
let client: PoolClient
let reference: Catalog
let afterFirstApply: Catalog

describe.skipIf(!hasDatabaseUrl())('job_opportunities store forward DDL', () => {
  beforeAll(async () => {
    // The reference side is `db:push`'s output. If it is not there, this spec has
    // nothing to compare against — fail loudly rather than compare two empty sets.
    await assertRealDbSchema([
      { table: 'job_opportunities', column: 'employer_verified' },
      { table: 'job_queue_generation_entries', column: 'order_key' },
      { table: 'job_sources', column: 'manifest_id' },
    ])

    pool = new Pool({ connectionString: process.env['DATABASE_URL'] })
    client = await pool.connect()
    reference = await readCatalog(client, 'public')

    await buildPreStoreStub(client, SCHEMA)

    // SR-M-1: `ck_job_sources_config_bounded` is the ONE new CHECK that reads a column
    // this file does not add. With an empty table all 11 CHECKs validate against nothing,
    // which is how a validation failure on real rows stayed invisible to CI. These rows
    // make the validating ALTER actually scan data: a minimal object, a nested one, and
    // one close to the 8192-byte bound.
    await client.query(
      `INSERT INTO job_sources (type, config, enabled) VALUES
         ('DOU_RSS', '{}'::jsonb, true),
         ('REMOTEOK_API', '{"category":"devops","nested":{"a":[1,2,3]}}'::jsonb, false),
         ('REMOTIVE_API', jsonb_build_object('pad', repeat('x', 7000)), true)`,
    )

    await applyBothParts(client)
    afterFirstApply = await readCatalog(client, SCHEMA)

    // For the SR-M-4 test. NOINHERIT and no grants: it needs to be a role the session's
    // own role is not a member of, nothing more.
    await client.query(`DROP ROLE IF EXISTS ${UNPRIVILEGED_ROLE}`)
    await client.query(`CREATE ROLE ${UNPRIVILEGED_ROLE} NOSUPERUSER NOINHERIT NOLOGIN`)
  }, 180_000)

  afterAll(async () => {
    await client?.query(`DROP SCHEMA IF EXISTS ${MIGRATION_SCHEMA} CASCADE`).catch(() => undefined)
    await client?.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`).catch(() => undefined)
    await client
      ?.query(`DROP SCHEMA IF EXISTS ${CONFIG_GUARD_SCHEMA} CASCADE`)
      .catch(() => undefined)
    await client?.query(`DROP ROLE IF EXISTS ${UNPRIVILEGED_ROLE}`).catch(() => undefined)
    client?.release()
    await pool?.end()
  })

  it('derives its expectation from the Drizzle schema and the pushed catalog', () => {
    // The tripwires are on the DERIVED set now, not on the file under test: if the
    // Drizzle schema gains a table and the SQL does not, the count below fails and the
    // comparison that follows fails too.
    expect(STORE_TABLES).toHaveLength(EXPECTED.tables)
    expect(STORE_ENUMS).toHaveLength(EXPECTED.enums)

    const referenceJobSourcesColumns = reference.columns.filter(
      (r) => r['table_name'] === 'job_sources',
    )
    expect(referenceJobSourcesColumns).toHaveLength(EXPECTED.jobSourcesColumns)

    assertStandaloneIndexTripwire(reference)
  })

  it('creates NOTHING beyond the Drizzle set — the other direction (CR-L-5)', async () => {
    // Round 1 closed "an object missing from the SQL". This closes the converse: a table
    // or enum type the SQL creates that the Drizzle schema does not declare. Such an
    // object is invisible to every comparison above, because they are all restricted to
    // the expected set — and on production it would be a table nothing reads, or an enum
    // whose values no code knows, drifting from the schema from the day it lands.
    const tables = await client.query(
      `SELECT c.relname AS name FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relkind = 'r' ORDER BY c.relname`,
      [SCHEMA],
    )
    // The stubs are what `buildPreStoreStub` creates to stand in for production.
    expect(tables.rows.map((r: { name: string }) => r.name)).toEqual(
      [
        ...STORE_TABLES,
        'job_sources',
        'teams',
        'users',
        'senior_resumes',
        'job_run_records',
        ...PART_16_OTHER_TABLES,
      ].sort(),
    )

    const types = await client.query(
      `SELECT t.typname AS name FROM pg_type t
         JOIN pg_namespace n ON n.oid = t.typnamespace
        WHERE n.nspname = $1 AND t.typtype = 'e' ORDER BY t.typname`,
      [SCHEMA],
    )
    expect(types.rows.map((r: { name: string }) => r.name)).toEqual(
      [...STORE_ENUMS, ...PRE_STORE_ENUMS].sort(),
    )
  })

  it('keeps the three copies of the index-name list in agreement (SR-M-6)', () => {
    // Part 2 names its 44 indexes THREE times: once per `CREATE INDEX CONCURRENTLY`, once
    // in the sweep's `ARRAY[…]`, and once in section 18's. Nothing but this test keeps
    // them equal. An index added to the creates and forgotten in the two arrays is
    // created, is compared against the reference, and passes everything — while being
    // invisible to the sweep (an interrupted build of it is never repaired) and to
    // section 18 (which therefore reports success). That is precisely the state section
    // 18 exists to prevent, reached through a copy-paste omission.
    //
    // The arrays cannot be factored into one place: every statement in that file has to
    // be independently applicable, so there is no temp table and no session state to
    // share a list through. Three copies is the design; this is the check that makes it
    // safe.
    const created = [
      ...readPart(PART_2).matchAll(
        /^CREATE (?:UNIQUE )?INDEX CONCURRENTLY IF NOT EXISTS "([a-z_0-9]+)"/gm,
      ),
    ].map((m) => m[1]!)
    const { sweep, finalCheck } = part2Blocks()
    const quoted = (block: string): string[] =>
      [...block.matchAll(/^\s+'([a-z_0-9]+)',?$/gm)].map((m) => m[1]!)

    const sweepNames = quoted(sweep)
    const finalNames = quoted(finalCheck)

    // Sizes first, so a regex that silently matched nothing fails here rather than
    // comparing two empty sets.
    expect(created).toHaveLength(EXPECTED.indexes)
    expect(sweepNames).toHaveLength(EXPECTED.indexes)
    expect(finalNames).toHaveLength(EXPECTED.indexes)
    // No duplicates: a name listed twice would make the sizes agree while a different
    // name is missing.
    expect(new Set(created).size).toBe(created.length)
    expect(new Set(sweepNames).size).toBe(sweepNames.length)
    expect(new Set(finalNames).size).toBe(finalNames.length)

    expect(sweepNames.slice().sort()).toEqual(created.slice().sort())
    expect(finalNames.slice().sort()).toEqual(created.slice().sort())
  })

  it('keeps the two copies of the T1 index-name list in agreement (2.5 T1, same as SR-M-6)', () => {
    // PART_5 repeats part 2's device on a smaller scale: the creates and the final
    // check's `VALUES` each name its indexes, so an index added to one and forgotten in
    // the other would be built but never shape-checked (or checked but never built).
    const sql = readPart(PART_5_MIGRATION)
    const created = [...sql.matchAll(/^\s*CREATE UNIQUE INDEX IF NOT EXISTS "([a-z_0-9]+)"/gm)].map(
      (m) => m[1]!,
    )
    const finalNames = [...sql.matchAll(/\('(uq_[a-z_0-9]+)', '[a-z_]+'\)/g)].map((m) => m[1]!)

    // Exact lists, so a regex that matched nothing fails here, not as two equal empties.
    expect(created.slice().sort()).toEqual([...PART_5_INDEXES])
    expect(finalNames.slice().sort()).toEqual([...PART_5_INDEXES])
  })

  it('applies the T1 file only as a whole transaction: no CONCURRENTLY, no inner BEGIN/COMMIT (2.5 T1)', () => {
    // The file is applied with `psql --single-transaction`, which is what makes a refused
    // preflight undo the column add. A `CONCURRENTLY` build would make psql fail inside the
    // transaction block, and an inner COMMIT would end the transaction early and silently
    // turn the apply back into statement-by-statement.
    const sql = readPart(PART_5_MIGRATION)
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n')
    expect(sql).not.toMatch(/\bCONCURRENTLY\b/i)
    expect(sql).not.toMatch(/^\s*(BEGIN|COMMIT|ROLLBACK)\s*;/im)
  })

  it('creates every enum type the Drizzle schema declares for the store, value order included', () => {
    // Order, not membership: `ALTER TYPE … ADD VALUE BEFORE/AFTER` and a fresh
    // `CREATE TYPE` can agree on the set and disagree on `enumsortorder`, and the order
    // is what every `ORDER BY <enum column>` in the application sorts on.
    expect(afterFirstApply.enums).toEqual(reference.enums)
    expect(new Set(afterFirstApply.enums.map((r) => r['name']))).toEqual(new Set(STORE_ENUMS))
  })

  it('creates every column the reference has, with the same type, default and nullability', () => {
    expect(afterFirstApply.columns).toEqual(reference.columns)
  })

  it('creates every constraint the reference has — CHECK expressions, FK actions, validated state', () => {
    // `convalidated` is compared on purpose: `ADD CONSTRAINT … NOT VALID` is a tempting
    // way to make a CHECK cheap to add, and it leaves the constraint unenforced for
    // every row that already exists.
    expect(afterFirstApply.constraints).toEqual(reference.constraints)
  })

  it('creates every index the reference has — partial predicates, NULLS NOT DISTINCT, sort order', () => {
    assertIndexesMatch(afterFirstApply, reference)
  })

  it('positive control (CR-M-2 / CR-M-5): ONE missing job_opportunities index is a difference the REAL checks report', () => {
    // The same two functions the real cases above call — not a re-statement of them — run
    // on the reference SNAPSHOT with one job_opportunities index removed (the mutation that
    // turned the spec red by hand in round 1: "length of 46 but got 45"). If either
    // function stopped comparing, this case goes red even though the real case would pass.
    const dropped = 'idx_job_opportunities_availability'
    expect(reference.indexes.map((r) => r['name'])).toContain(dropped)
    const mutated: Catalog = {
      ...reference,
      indexes: reference.indexes.filter((r) => r['name'] !== dropped),
    }
    expect(mutated.indexes).toHaveLength(reference.indexes.length - 1)

    // CR-L-4: the SPECIFIC report — the comparison names the index that differs (a bare
    // `.toThrow()` would accept any TypeError) — and the count is derived from the same
    // constants the real case uses, not a literal.
    expect(() => assertIndexesMatch(afterFirstApply, mutated)).toThrow(new RegExp(dropped))
    const expected = EXPECTED.indexes + LATER_INDEXES.length
    expect(() => assertStandaloneIndexTripwire(mutated)).toThrow(
      `length of ${expected} but got ${expected - 1}`,
    )
  })

  it('positive control (CR-L-3): a T1 index missing BY NAME is reported even when the count still matches', () => {
    // The tripwire has two halves, a count and a by-name `arrayContaining` over
    // PART_5_INDEXES. The control above trips the count first, so it cannot see the second
    // half. Here a PART_5 index is RENAMED in the snapshot (not dropped): the count stays
    // right, and only the by-name half can report it.
    const renamed = 'uq_job_collection_runs_one_started_per_account'
    expect(PART_5_INDEXES).toContain(renamed)
    const mutated: Catalog = {
      ...reference,
      indexes: reference.indexes.map((r) =>
        r['name'] === renamed ? { ...r, name: 'uq_job_collection_runs_some_other_index' } : r,
      ),
    }
    expect(standaloneIndexNames(mutated)).toHaveLength(EXPECTED.indexes + LATER_INDEXES.length)
    expect(standaloneIndexNames(mutated)).not.toContain(renamed)

    expect(() => assertStandaloneIndexTripwire(mutated)).toThrow(new RegExp(renamed))
  })

  it('compares column ORDER in a way a dropped column cannot shift (CR-L-8)', async () => {
    // Two schemas with the SAME surviving columns, one of which once had a column in the
    // middle and dropped it — the shape of a developer's database after a schema change.
    // Raw `attnum` disagrees there; the rank does not. Without this, reverting
    // POSITION_EXPRESSION to `a.attnum` breaks nothing, because every other test runs
    // against a freshly pushed catalog that has no gaps.
    await client.query('DROP SCHEMA IF EXISTS pos_fresh CASCADE')
    await client.query('DROP SCHEMA IF EXISTS pos_dropped CASCADE')
    try {
      await client.query('CREATE SCHEMA pos_fresh')
      await client.query('CREATE TABLE pos_fresh.t (a int, b int, c int)')
      await client.query('CREATE SCHEMA pos_dropped')
      await client.query('CREATE TABLE pos_dropped.t (a int, obsolete int, b int, c int)')
      await client.query('ALTER TABLE pos_dropped.t DROP COLUMN obsolete')

      const read = async (schema: string, expression: string): Promise<unknown[]> => {
        const rows = await client.query(
          `SELECT ${expression} AS position
             FROM pg_class c
             JOIN pg_namespace n ON n.oid = c.relnamespace
             JOIN pg_attribute a ON a.attrelid = c.oid
            WHERE n.nspname = $1 AND c.relkind = 'r'
              AND a.attnum > 0 AND NOT a.attisdropped
            ORDER BY a.attname`,
          [schema],
        )
        return rows.rows.map((r: { position: unknown }) => r.position)
      }

      // The premise: the two catalogs really do differ on the raw number.
      expect(await read('pos_fresh', 'a.attnum')).toEqual([1, 2, 3])
      expect(await read('pos_dropped', 'a.attnum')).toEqual([1, 3, 4])

      // The property: the expression this spec actually compares with does not.
      expect(await read('pos_dropped', POSITION_EXPRESSION)).toEqual(
        await read('pos_fresh', POSITION_EXPRESSION),
      )
    } finally {
      await client.query('DROP SCHEMA IF EXISTS pos_fresh CASCADE').catch(() => undefined)
      await client.query('DROP SCHEMA IF EXISTS pos_dropped CASCADE').catch(() => undefined)
    }
  })

  it('leaves no INVALID index behind', () => {
    // An interrupted `CREATE INDEX CONCURRENTLY` leaves a named-but-unusable index that
    // `IF NOT EXISTS` would skip forever. Part 2 sweeps those; this is the assertion
    // that the sweep is reached and that a clean apply needs no sweeping.
    expect(afterFirstApply.indexes.filter((r) => r['valid'] !== true)).toEqual([])
  })

  it('validates the job_sources CHECKs against real rows, not an empty table (SR-M-1)', async () => {
    // The rows inserted in `beforeAll` are still there, so the validating `ALTER TABLE
    // … ADD CONSTRAINT` above scanned them rather than nothing.
    const rows = await client.query(
      `SELECT count(*)::int AS n,
              count(*) FILTER (WHERE jsonb_typeof(config) = 'object')::int AS objects
         FROM job_sources`,
    )
    expect(rows.rows[0]).toEqual({ n: 3, objects: 3 })

    const validated = afterFirstApply.constraints.filter(
      (r) => r['table_name'] === 'job_sources' && r['kind'] === 'c',
    )
    // Part 1's 11, plus T8's `ck_job_sources_host_key_format` (PART_6), U2's
    // `ck_job_sources_slowdown_level_range` (PART_7) and SR-M-4's
    // `ck_job_sources_inventory_namespace_nonempty` (PART_8), validated against the same three rows
    // (all with a NULL key, the default level 0, and a non-ATS type so the SR-M-4 CHECK admits them).
    expect(validated).toHaveLength(14)
    expect(validated.map((r) => r['name'])).toContain('ck_job_sources_host_key_format')
    expect(validated.every((r) => r['validated'] === true)).toBe(true)
  })

  it('aborts part 1 on a job_sources row the config CHECK rejects, and the preflight finds it (SR-M-1)', async () => {
    // The reviewer's reproduction, pinned. `ck_job_sources_config_bounded` reads `config`
    // — a column this file does NOT add — so unlike the other ten it can fail on data
    // that already exists. It fails loudly and a rerun recovers, but an operator should
    // find out BEFORE the deploy, which is what the preflight query in part 1's header
    // is for. This test is what keeps that query honest.
    const guard = await pool.connect()
    try {
      await buildPreStoreStub(guard, CONFIG_GUARD_SCHEMA)
      await guard.query(`INSERT INTO job_sources (type, config) VALUES ('DOU_RSS', '[1,2]'::jsonb)`)

      // The preflight query, VERBATIM from part 1's header — not a `count(*)` variant of
      // it (CR-L-6). The point of this test is that the query an operator is told to run
      // finds the row that would abort the deploy, so it has to be that query.
      const preflight = await guard.query(
        `SELECT id, type, jsonb_typeof(config) AS kind, length(config::text) AS chars
           FROM job_sources
          WHERE jsonb_typeof(config) <> 'object' OR length(config::text) > 8192`,
      )
      expect(preflight.rowCount).toBe(1)
      expect(preflight.rows[0]['kind']).toBe('array')

      // The header's SECOND preflight (SR-L-7), also verbatim: on a database that has
      // not had any of the 18 columns hand-added, it must return nothing. Here the stub
      // is exactly that database, so zero rows is the expected answer — what this pins
      // is that the query runs and selects the right 18 names.
      const handAdded = await guard.query(
        `SELECT column_name, data_type FROM information_schema.columns
          WHERE table_schema = current_schema() AND table_name = 'job_sources'
            AND column_name IN ('manifest_id','namespace','manifest_version','policy_version',
                'config_version','account_meter_id','readiness','readiness_reason',
                'admin_state','admin_state_history','last_attempt_at','last_success_at',
                'last_nonempty_at','next_attempt_at','cooldown_until','consecutive_failures',
                'last_error_code','last_error_message')`,
      )
      expect(handAdded.rowCount).toBe(0)

      // Zero rows is cheap to achieve with the WRONG list, so the list itself is checked
      // against the reference: the names the header tells an operator to look for must be
      // exactly the columns this file adds to `job_sources`.
      // The parenthesised list, matched as a unit rather than by a fixed-length slice
      // (CR-L-10): a slice that is one edit too short silently drops names from the
      // comparison, and dropping names is the very thing being checked for.
      const headerList = /AND column_name IN \(([\s\S]*?)\);/.exec(readPart(PART_1))
      expect(
        headerList,
        "part 1's header must carry the hand-added-column preflight",
      ).not.toBeNull()
      const namesInHeader = [...headerList![1]!.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]!)
      const namesAdded = reference.columns
        .filter((r) => r['table_name'] === 'job_sources')
        .map((r) => String(r['column_name']))
        // T8's column arrives through PART_6 and U2's through PART_7, not part 1, so part 1's
        // header does not list them. PART_8 (SR-M-4) adds no column.
        .filter((name) => !PART_6_JOB_SOURCES_COLUMNS.includes(name))
        .filter((name) => !PART_7_JOB_SOURCES_COLUMNS.includes(name))
      expect(namesInHeader.sort()).toEqual(namesAdded.sort())

      // The assertion is on POSTGRES'S OWN message, not on the constraint name (CR-L-6).
      // `applyBothParts` echoes the failing statement into the error it throws, and that
      // statement is the `ADD CONSTRAINT "ck_job_sources_config_bounded" CHECK (…)` text
      // — so a regex on the name alone passes for ANY failure of that statement,
      // including one that has nothing to do with the data. `is violated by some row`
      // appears only in the server's error.
      await expect(applyBothParts(guard)).rejects.toThrow(
        /check constraint "ck_job_sources_config_bounded" of relation "job_sources" is violated by some row/,
      )
    } finally {
      await guard
        .query(`DROP SCHEMA IF EXISTS ${CONFIG_GUARD_SCHEMA} CASCADE`)
        .catch(() => undefined)
      guard.release()
    }
  }, 180_000)

  describe('the INVALID-index sweep (SR-M-2 / SR-M-3 / SR-M-4 / SR-M-5)', () => {
    // Nothing pinned the PROTECTIVE half of the sweep before this block: the suite had
    // no reference to `pg_stat_progress_create_index` at all, and the one
    // invalid-index test ran with nothing in flight — which the OLD, defective sweep
    // passed just as well. Deleting the guard clause left CI green.

    afterAll(async () => {
      // Leave the schema in the state the rest of the file expects.
      await client.query(`SET search_path TO ${SCHEMA}`)
      await applyIndexesOnly(client)
    })

    it('spares an index whose build is still running, and the build completes', async () => {
      await client.query(`DROP INDEX IF EXISTS ${PARKED_INDEX}`)
      const parked = await parkConcurrentBuild(pool, { ...STORE_PARK, indexName: PARKED_INDEX })
      try {
        // The SWEEP alone, not the whole of part 2 — and the reason is a property worth
        // knowing: `CREATE INDEX CONCURRENTLY IF NOT EXISTS` takes ShareUpdateExclusive
        // on the table BEFORE it notices the index already exists, and that lock
        // conflicts with itself. So while any build is in flight on one of these tables,
        // every remaining `CREATE INDEX CONCURRENTLY` in part 2 blocks and the file's own
        // `lock_timeout` fails the apply. Measured, not assumed. It is correct behaviour
        // (fail loud, re-run) and part 2's header now says so; it is simply not what this
        // test is about. The sweep itself takes no table lock.
        const { notices } = await withNotices(client, () => client.query(part2Blocks().sweep))

        expect(notices.join('\n')).toMatch(
          new RegExp(`index ${PARKED_INDEX} is invalid because a build is IN PROGRESS`),
        )
        const after = await readCatalog(client, SCHEMA)
        const row = after.indexes.find((r) => r['name'] === PARKED_INDEX)
        // Still there, still invalid — NOT dropped. Before the fix this was gone, and
        // the building session failed with `relation ... does not exist`.
        expect(row).toBeDefined()
        expect(row?.['valid']).toBe(false)
      } finally {
        await parked.release()
      }

      const settled = await readCatalog(client, SCHEMA)
      expect(settled.indexes.find((r) => r['name'] === PARKED_INDEX)?.['valid']).toBe(true)
    }, 180_000)

    it('sweeps nothing at all when it cannot attribute a build to a role (SR-M-4)', async () => {
      // `pg_stat_progress_create_index` does not hide a foreign session's ROW — it NULLs
      // `relid` / `index_relid` / `phase` for a build started by a role the reader is not
      // a member of. `NULL = oid` is NULL, so a naive `NOT EXISTS` comes back TRUE and
      // the guard evaporates exactly when it is needed. Measured here rather than argued:
      // the same session, after `SET ROLE` to a non-superuser, sees the row but not its
      // columns.
      //
      // This is not hypothetical maintenance work: the deploy connects as a superuser
      // today, and r5 Task 1.3c introduces least-privileged roles.
      await client.query(`DROP INDEX IF EXISTS ${PARKED_INDEX}`)
      const parked = await parkConcurrentBuild(pool, { ...STORE_PARK, indexName: PARKED_INDEX })
      const probe = await pool.connect()
      try {
        await probe.query(`SET search_path TO ${SCHEMA}`)
        const masked = await probe.query(
          `SELECT count(*)::int AS total, count(relid)::int AS attributable
             FROM pg_stat_progress_create_index
            WHERE datid = (SELECT oid FROM pg_database WHERE datname = current_database())`,
        )
        expect(masked.rows[0]).toEqual({ total: 1, attributable: 1 })

        await probe.query(`SET ROLE ${UNPRIVILEGED_ROLE}`)
        const maskedAsRole = await probe.query(
          `SELECT count(*)::int AS total, count(relid)::int AS attributable
             FROM pg_stat_progress_create_index
            WHERE datid = (SELECT oid FROM pg_database WHERE datname = current_database())`,
        )
        // The row is visible; its target is not. This is the whole mechanism.
        expect(maskedAsRole.rows[0]).toEqual({ total: 1, attributable: 0 })

        const { notices } = await withNotices(probe, () => probe.query(part2Blocks().sweep))
        expect(notices.join('\n')).toMatch(/cannot prove no build is in progress/)
        expect(notices.join('\n')).not.toMatch(/dropping INVALID index/)

        await probe.query('RESET ROLE')
        const row = (await readCatalog(client, SCHEMA)).indexes.find(
          (r) => r['name'] === PARKED_INDEX,
        )
        expect(row).toBeDefined()
        expect(row?.['valid']).toBe(false)
      } finally {
        await probe.query('RESET ROLE').catch(() => undefined)
        probe.release()
        await parked.release()
      }
    }, 180_000)

    it('refuses to finish when an index is left invalid with nothing building it (SR-M-5)', async () => {
      // The sweep spares an invalid index while ANY build on its table is in flight,
      // including a build of a different index. `IF NOT EXISTS` then skips re-creating
      // it, so without the closing check part 2 exits 0 having left a named invalid
      // index — and six of the 44 are UNIQUE, so that is an unenforced store invariant.
      await client.query(`DROP INDEX IF EXISTS ${OTHER_INDEX_SAME_TABLE}`)
      await client.query(
        `UPDATE pg_index SET indisvalid = false
          WHERE indexrelid = format('%I.%I', $1::text, $2::text)::regclass`,
        [SCHEMA, PARKED_INDEX],
      )
      const parked = await parkConcurrentBuild(pool, {
        ...STORE_PARK,
        indexName: OTHER_INDEX_SAME_TABLE,
      })
      try {
        // Sweep then final check, for the lock reason explained in the test above.
        const { sweep, finalCheck } = part2Blocks()
        const { notices } = await withNotices(client, () => client.query(sweep))
        // The collateral spare is the premise of this test, not an accident.
        expect(notices.join('\n')).toMatch(
          new RegExp(`index ${PARKED_INDEX} is invalid because a build is IN PROGRESS`),
        )
        const stillInvalid = await readCatalog(client, SCHEMA)
        expect(stillInvalid.indexes.find((r) => r['name'] === PARKED_INDEX)?.['valid']).toBe(false)

        // …and this is what stops the file claiming success in that state.
        await expect(client.query(finalCheck)).rejects.toThrow(
          /index\(es\) of this store are INVALID with no build in progress/,
        )
      } finally {
        await parked.release()
      }

      // And re-running once nothing is in flight really is the repair.
      await applyIndexesOnly(client)
      const repaired = await readCatalog(client, SCHEMA)
      expect(repaired.indexes.filter((r) => r['valid'] !== true)).toEqual([])
    }, 180_000)
  })

  it('applies a second time without error and changes nothing', async () => {
    // What every deploy after the first one does: `deploy.yml` has no applied-migrations
    // registry, so both files run again on every single deploy, forever.
    await applyBothParts(client)
    expect(await readCatalog(client, SCHEMA)).toEqual(afterFirstApply)
  }, 180_000)

  it('rebuilds an INVALID index on the next apply, which is the documented repair', async () => {
    // The one failure mode of concurrent building, and the claim part 2's header makes
    // about it: re-running the file IS the repair, with no manual step.
    const target = 'uq_job_queue_generations_published_team'
    await client.query(
      `UPDATE pg_index SET indisvalid = false
        WHERE indexrelid = format('%I.%I', $1::text, $2::text)::regclass`,
      [SCHEMA, target],
    )
    const broken = await readCatalog(client, SCHEMA)
    expect(broken.indexes.find((r) => r['name'] === target)?.['valid']).toBe(false)

    await applyBothParts(client)

    const repaired = await readCatalog(client, SCHEMA)
    expect(repaired.indexes.find((r) => r['name'] === target)?.['valid']).toBe(true)
    expect(repaired).toEqual(afterFirstApply)
  }, 180_000)

  /**
   * SR-M-4 — THE TWO DDL PATHS ARE PINNED AGAINST EACH OTHER.
   *
   * A schema change like this one ships twice: inside the fresh-create file, for a
   * database built from nothing, and as an ALTER file, for one already deployed. The
   * tests above compare only the FRESH path against the Drizzle reference, so until
   * this block existed a change made to one path and not the other was caught by
   * nothing at all — the defect class this whole file exists to prevent, aimed
   * squarely at the file itself.
   *
   * WHAT THIS PINS, stated narrowly so it is not read as more: the migration file
   * applied to a store that already carries the change is a NO-OP, and the catalog it
   * leaves still equals the Drizzle reference. So if the ALTER file's CHECK predicate,
   * column type or enum value drifts from the schema, re-applying it CHANGES something
   * here and these tests go red.
   *
   * WHAT IT DOES NOT PIN, deliberately: it does not reconstruct a genuinely
   * pre-change database, because that needs the SUPERSEDED revision of PART_1, which
   * lives in git history rather than on disk — and a spec that reads git history to
   * build its fixture is a spec that breaks on a squash. The honest limit is written
   * here instead of being papered over.
   */
  describe('the ALTER path agrees with the fresh path (SR-M-4)', () => {
    let beforeMigration: Catalog
    let withoutRedactionReasonNull: Catalog
    let afterMigration: Catalog
    let rolesCreatedHere: readonly string[] = []

    beforeAll(async () => {
      await buildPreStoreStub(client, MIGRATION_SCHEMA)
      await applyParts(client, [
        PART_1,
        PART_2,
        PART_5_MIGRATION,
        PART_6_MIGRATION,
        PART_7_MIGRATION,
        PART_8_MIGRATION,
        PART_9_MIGRATION,
        // PART_10/11/17 add standalone indexes only, which this comparison does not read;
        // PART_12 adds a column, an FK and a UNIQUE, which it does; PART_13 an enum, three
        // columns and a CHECK; PART_14 a column and a CHECK; PART_15 a column and an FK;
        // PART_16 three columns, four CHECKs and an index; PART_18 rebuilds one CHECK;
        // PART_19 five columns, three CHECKs and an index; PART_20 two columns, a CHECK and an index;
        // PART_21 a column and three rebuilt CHECKs.
        PART_12_MIGRATION,
        PART_13_MIGRATION,
        PART_14_MIGRATION,
        PART_15_MIGRATION,
        PART_16_MIGRATION,
        PART_18_MIGRATION,
        PART_19_MIGRATION,
        PART_20_MIGRATION,
        PART_21_MIGRATION,
      ])
      beforeMigration = await readCatalog(client, MIGRATION_SCHEMA)
      await applyParts(client, [PART_3_MIGRATION])
      // r5 Task 1.4b-iii — the ONE pre-change state this spec can rebuild without git
      // history: the store exactly as deployed before SR-M-5, i.e. without that CHECK.
      // Unlike the rest of this block, that makes the 1.4b-iii file's table half a REAL
      // upgrade here, not only a re-application to a store that already has it.
      await client.query(`ALTER TABLE job_queue_actions DROP CONSTRAINT ${REDACTION_REASON_NULL}`)
      withoutRedactionReasonNull = await readCatalog(client, MIGRATION_SCHEMA)
      // The 1.4b-iii file's own precondition: the roles its function half owns/grants to.
      rolesCreatedHere = await installDeployRoles(pool)
      await applyParts(client, [PART_4_MIGRATION])
      afterMigration = await readCatalog(client, MIGRATION_SCHEMA)
      // `buildPreStoreStub` repoints `search_path`; put it back, because the sibling
      // describes below share this connection and read the fresh schema through it.
      await client.query(`SET search_path TO ${SCHEMA}`)
    }, 180_000)

    afterAll(async () => {
      const leaked = await dropRolesCreatedReportingLeaks(pool, rolesCreatedHere)
      if (leaked.length > 0) {
        throw new Error(`teardown left role(s) behind in the cluster: ${leaked.join(', ')}`)
      }
    })

    it('1.4b-iii: the upgrade file ADDS the redaction-reason CHECK to a store that lacks it', () => {
      const names = (c: Catalog) => c.constraints.map((r) => r['name'])
      // The pre-change state really lacks it (so the comparison below is not two copies of
      // the fresh path), and the upgrade puts back exactly the reference's definition.
      expect(names(withoutRedactionReasonNull)).not.toContain(REDACTION_REASON_NULL)
      const expected = reference.constraints.filter((r) => r['name'] === REDACTION_REASON_NULL)
      expect(expected).toHaveLength(1)
      expect(afterMigration.constraints.filter((r) => r['name'] === REDACTION_REASON_NULL)).toEqual(
        expected,
      )
    })

    it('is idempotent on a store that already carries the change — nothing moves', () => {
      // Sizes first, so a comparison of two empty catalogs cannot pass quietly.
      expect(beforeMigration.constraints.length).toBeGreaterThan(0)
      expect(afterMigration).toEqual(beforeMigration)
    })

    it('leaves the enum and its VALUE ORDER equal to the Drizzle reference', () => {
      expect(afterMigration.enums).toEqual(reference.enums)
    })

    it('leaves every constraint definition equal to the Drizzle reference', () => {
      // Where a drifted CHECK predicate surfaces: `pg_get_constraintdef` is compared
      // in full, so one missing conjunct is a failure rather than a near-match.
      expect(afterMigration.constraints).toEqual(reference.constraints)
    })

    it('leaves every column equal to the reference, ignoring physical position only', () => {
      // Physical position legitimately differs between a fresh database and a migrated
      // one, permanently and in both directions: `CREATE TABLE` places a column where
      // it is declared, `ALTER TABLE ... ADD COLUMN` appends it. That difference is
      // expected rather than drift — the same reasoning this file already applies to
      // `job_sources` in `readCatalog` — so position is the one key dropped here, and
      // the only one. Everything else (type, nullability, default, identity,
      // generated, collation) is still compared.
      const withoutPosition = (rows: Catalog['columns']) =>
        rows.map(({ position: _position, ...rest }) => rest)
      expect(withoutPosition(afterMigration.columns)).toEqual(withoutPosition(reference.columns))
    })
  })

  /**
   * Task 2.5 T1 + T1b — PART_5 over ROWS and over BAD STATES, applied the way the deploy
   * applies it: the WHOLE file inside one transaction, as `psql --single-transaction`
   * does. (`applyParts` alone runs statement by statement in autocommit, which cannot see
   * the all-or-nothing property the file's header promises.)
   *
   * Every case rebuilds a pre-T1 store (parts 1 and 2) in its own schema and seeds it:
   *   - source A, bound to the REQUEST row of one paid account
   *   - source B, bound to the RECORD row of the SAME account
   *   - source C, with no meter
   * and a cycle. The fresh path above runs PART_5 over an EMPTY `job_collection_runs`, so
   * nothing there reaches the backfill, the preflight, the uuid-drop block or the final
   * check's refusals: these cases do, and each fails if the block it targets is removed.
   */
  describe('PART_5 applied atomically over rows and bad states (2.5 T1 + T1b)', () => {
    const ACCOUNT = 'acct-t1b:shared'
    type Seed = { a: string; b: string; c: string; cycle: string; requestRow: string }

    /** BEGIN, the whole file statement by statement, COMMIT — or ROLLBACK and rethrow. */
    async function applyAtomically(read = readPart): Promise<void> {
      await client.query('BEGIN')
      try {
        await applyParts(client, [PART_5_MIGRATION], read)
        await client.query('COMMIT')
      } catch (error) {
        await client.query('ROLLBACK')
        throw error
      }
    }

    async function seedPreT1Store(): Promise<Seed> {
      await buildPreStoreStub(client, T1_SCHEMA)
      await applyParts(client, [PART_1, PART_2])
      const meters = await client.query(
        `INSERT INTO job_account_meters (account_key, unit, window_kind, window_started_at)
         VALUES ($1, 'REQUEST', 'DAY', now()), ($1, 'RECORD', 'DAY', now())
         RETURNING id, unit`,
        [ACCOUNT],
      )
      const row = (unit: string) =>
        (meters.rows as Array<{ id: string; unit: string }>).find((r) => r.unit === unit)!.id
      const sources = await client.query(
        `INSERT INTO job_sources (type, config, enabled, account_meter_id) VALUES
           ('DOU_RSS', '{"t1b":"a"}'::jsonb, true, $1),
           ('DOU_RSS', '{"t1b":"b"}'::jsonb, true, $2),
           ('DOU_RSS', '{"t1b":"c"}'::jsonb, true, NULL)
         RETURNING id, config->>'t1b' AS tag`,
        [row('REQUEST'), row('RECORD')],
      )
      const source = (tag: string) =>
        (sources.rows as Array<{ id: string; tag: string }>).find((r) => r.tag === tag)!.id
      const cycle = await client.query(
        `INSERT INTO job_collection_cycles (trigger, trigger_key) VALUES ('SCHEDULED', 't1b') RETURNING id`,
      )
      return {
        a: source('a'),
        b: source('b'),
        c: source('c'),
        cycle: (cycle.rows[0] as { id: string }).id,
        requestRow: row('REQUEST'),
      }
    }

    /** A pre-T1 run row: no `account_key` column exists yet. */
    async function seedRun(
      seed: Seed,
      source: string,
      attempt: string,
      opts: { started?: boolean; configVersion?: number } = {},
    ): Promise<void> {
      if (opts.started ?? true) {
        await client.query(
          `INSERT INTO job_collection_runs
             (source_id, cycle_id, attempt_id, config_version, adapter_version, trigger, owner_token, lease_expires_at)
           VALUES ($1, $2, $3, $4, 'v1', 'SCHEDULED', 'o', now() + interval '5 min')`,
          [source, seed.cycle, attempt, opts.configVersion ?? 1],
        )
      } else {
        await client.query(
          `INSERT INTO job_collection_runs
             (source_id, cycle_id, attempt_id, config_version, adapter_version, trigger, outcome, owner_token, ended_at)
           VALUES ($1, $2, $3, $4, 'v1', 'SCHEDULED', 'SUCCEEDED', 'o', now())`,
          [source, seed.cycle, attempt, opts.configVersion ?? 1],
        )
      }
    }

    /** What PART_5 leaves behind, read off the catalog — "nothing" is all three empty. */
    async function t1State(): Promise<{
      columnType: string | null
      check: string | null
      indexes: string[]
    }> {
      const column = await client.query(
        `SELECT format_type(a.atttypid, a.atttypmod) AS t FROM pg_attribute a
          WHERE a.attrelid = 'job_collection_runs'::regclass AND a.attname = 'account_key'
            AND NOT a.attisdropped`,
      )
      const check = await client.query(
        `SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint
          WHERE conrelid = 'job_collection_runs'::regclass
            AND conname = 'ck_job_collection_runs_account_key_format'`,
      )
      const indexes = await client.query(
        `SELECT c.relname AS name FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
          WHERE i.indrelid = 'job_collection_runs'::regclass AND c.relname = ANY($1::text[])
          ORDER BY c.relname`,
        [[...PART_5_INDEXES]],
      )
      return {
        columnType: (column.rows[0] as { t: string } | undefined)?.t ?? null,
        check: (check.rows[0] as { d: string } | undefined)?.d ?? null,
        indexes: (indexes.rows as Array<{ name: string }>).map((r) => r.name),
      }
    }

    const keys = async () =>
      (
        await client.query(
          `SELECT attempt_id, account_key FROM job_collection_runs ORDER BY attempt_id`,
        )
      ).rows as Array<{ attempt_id: string; account_key: string }>

    afterEach(async () => {
      // A failed case may leave the client mid-transaction; then put `search_path` back,
      // because the sibling describes read the fresh schema through this connection.
      await client.query('ROLLBACK').catch(() => undefined)
      await client.query(`SET search_path TO ${SCHEMA}`)
      // The CR-M-3 control and LOW-b set their own session lock_timeout; do not leak it.
      await client.query(`RESET lock_timeout`)
    })

    afterAll(async () => {
      await client?.query(`DROP SCHEMA IF EXISTS ${T1_SCHEMA} CASCADE`).catch(() => undefined)
    })

    it('T1b AC3 + the DevOps apply: one transaction writes the meter key for both rows of one account, #source:<id> without a meter, and a re-run changes nothing', async () => {
      const seed = await seedPreT1Store()
      await seedRun(seed, seed.a, 'run-a')
      await seedRun(seed, seed.b, 'run-b', { started: false })
      await seedRun(seed, seed.c, 'run-c')

      await applyAtomically()
      const first = await keys()
      expect(first).toEqual([
        { attempt_id: 'run-a', account_key: ACCOUNT },
        { attempt_id: 'run-b', account_key: ACCOUNT },
        { attempt_id: 'run-c', account_key: `#source:${seed.c}` },
      ])
      // All of it committed: the column, the CHECK and both indexes.
      const state = await t1State()
      expect(state.columnType).toBe('text')
      expect(state.check).toContain('#source:')
      expect(state.indexes).toEqual([...PART_5_INDEXES])

      await applyAtomically()
      expect(await keys()).toEqual(first)
    }, 180_000)

    it('CR-M-1a: contended STARTED rows abort the apply, NAME the key, and leave neither the column nor an index', async () => {
      const seed = await seedPreT1Store()
      // Legal before T1: one source STARTED under two config versions.
      await seedRun(seed, seed.a, 'run-a1', { configVersion: 1 })
      await seedRun(seed, seed.a, 'run-a2', { configVersion: 2 })

      await expect(applyAtomically()).rejects.toThrow(`source ${seed.a}`)
      expect(await t1State()).toEqual({ columnType: null, check: null, indexes: [] })
    }, 180_000)

    it('CR-M-1a: two STARTED runs of one paid account on different meter rows abort the apply too, naming the account', async () => {
      const seed = await seedPreT1Store()
      await seedRun(seed, seed.a, 'run-a')
      await seedRun(seed, seed.b, 'run-b')

      await expect(applyAtomically()).rejects.toThrow(`account ${ACCOUNT}`)
      expect(await t1State()).toEqual({ columnType: null, check: null, indexes: [] })
    }, 180_000)

    it("CR-M-1b: T1's superseded uuid column is dropped and recomputed as the meter's text key", async () => {
      const seed = await seedPreT1Store()
      await seedRun(seed, seed.a, 'run-a')
      await seedRun(seed, seed.c, 'run-c')
      // The state round 1 left on a database: account_key uuid = the meter ROW id, with
      // the per-account index on it.
      await client.query(`ALTER TABLE job_collection_runs ADD COLUMN account_key uuid`)
      await client.query(
        `UPDATE job_collection_runs r SET account_key = COALESCE(s.account_meter_id, s.id)
           FROM job_sources s WHERE s.id = r.source_id`,
      )
      await client.query(
        `CREATE UNIQUE INDEX uq_job_collection_runs_one_started_per_account
           ON job_collection_runs (account_key) WHERE outcome = 'STARTED'`,
      )
      expect((await t1State()).columnType).toBe('uuid')

      await applyAtomically()
      expect(await keys()).toEqual([
        { attempt_id: 'run-a', account_key: ACCOUNT },
        { attempt_id: 'run-c', account_key: `#source:${seed.c}` },
      ])
      const state = await t1State()
      expect(state.columnType).toBe('text')
      expect(state.indexes).toEqual([...PART_5_INDEXES])
    }, 180_000)

    it('CR-M-1c: a key outside the allowed alphabet rolls back EVERYTHING — the column is absent afterwards', async () => {
      const seed = await seedPreT1Store()
      // The meters' own CHECKs would refuse this key; drop them in this scratch schema
      // only, to manufacture the one input the run-key CHECK exists to stop.
      await client.query(
        `ALTER TABLE job_account_meters
           DROP CONSTRAINT ck_job_account_meters_account_key_format,
           DROP CONSTRAINT ck_job_account_meters_account_key_segmented`,
      )
      await client.query(`UPDATE job_account_meters SET account_key = 'Bad#Key' WHERE id = $1`, [
        seed.requestRow,
      ])
      await seedRun(seed, seed.a, 'run-a')

      // The ADD CONSTRAINT itself refuses the backfilled row (23514, Postgres's wording for
      // validating an added CHECK) — not merely the final check noticing a missing CHECK,
      // whose message would also name the constraint.
      await expect(applyAtomically()).rejects.toThrow(
        'check constraint "ck_job_collection_runs_account_key_format" of relation "job_collection_runs" is violated by some row',
      )
      expect(await t1State()).toEqual({ columnType: null, check: null, indexes: [] })
    }, 180_000)

    it('CR-L-1: a same-named CHECK of the WRONG shape fails the final check and the apply', async () => {
      const seed = await seedPreT1Store()
      await seedRun(seed, seed.c, 'run-c')
      // Planted by hand: right name, a definition that happens to mention '#source:', but
      // not the intended one — the round-1 check (substring '#source:') accepted this.
      await client.query(`ALTER TABLE job_collection_runs ADD COLUMN account_key text`)
      await client.query(
        `ALTER TABLE job_collection_runs ADD CONSTRAINT ck_job_collection_runs_account_key_format
           CHECK (account_key IS NULL OR account_key <> '#source:')`,
      )

      const message = await applyAtomically().then(
        () => 'applied',
        (error: Error) => error.message,
      )
      expect(message).toContain('not exactly the intended definition')
      // SR-L-4: the exact-text comparison fails closed, so the message carries the exact
      // manual step that clears it.
      expect(message).toContain(
        'ALTER TABLE job_collection_runs DROP CONSTRAINT ck_job_collection_runs_account_key_format;',
      )
      // Rolled back to the planted state: no index was left behind.
      expect((await t1State()).indexes).toEqual([])
    }, 180_000)

    it('CR-M-3: a re-run on the complete state takes NO lock on the table (it succeeds while a writer holds ROW EXCLUSIVE)', async () => {
      const seed = await seedPreT1Store()
      await seedRun(seed, seed.a, 'run-a')
      await applyAtomically()

      // ROW EXCLUSIVE — what every INSERT/UPDATE takes — conflicts with the SHARE lock of
      // an index build and the ACCESS EXCLUSIVE of an ALTER. A re-run that took either
      // would wait out the file's 10 s lock_timeout and fail.
      const writer = await pool.connect()
      try {
        await writer.query('BEGIN')
        await writer.query(`LOCK TABLE ${T1_SCHEMA}.job_collection_runs IN ROW EXCLUSIVE MODE`)
        const started = Date.now()
        await applyAtomically()
        expect(Date.now() - started).toBeLessThan(5_000)
        expect(await keys()).toEqual([{ attempt_id: 'run-a', account_key: ACCOUNT }])
      } finally {
        await writer.query('ROLLBACK')
        writer.release()
      }
    }, 180_000)

    it("CR-M-3 control: the FIRST apply does need the lock — under the same writer the FILE'S OWN timeout fires and leaves nothing", async () => {
      await seedPreT1Store()
      // CR-M-4: parts 1 and 2 leave a SESSION-level lock_timeout of 10s on this client, so
      // without this reset the control would pass even if PART_5 stopped setting its own.
      // With 0 (= wait forever), only PART_5's transaction-local bound (10s, shortened) can end
      // the wait.
      await client.query(`SET lock_timeout = 0`)
      const writer = await pool.connect()
      let outcome = 'not run'
      let elapsed = 0
      try {
        await writer.query('BEGIN')
        await writer.query(`LOCK TABLE ${T1_SCHEMA}.job_collection_runs IN ROW EXCLUSIVE MODE`)
        const started = Date.now()
        const apply = applyAtomically((part) => shortenLockTimeout(readPart(part), '1s')).then(
          () => 'applied',
          (error: Error) => error.message,
        )
        // A hang means nothing in the file bounded the wait. Detect it here rather than via
        // the test timeout, which would leave the writer's lock (and this client) stuck.
        let timer: NodeJS.Timeout | undefined
        const hung = new Promise<string>((resolve) => {
          timer = setTimeout(() => resolve('HUNG: no lock_timeout bounded the wait'), 25_000)
        })
        outcome = await Promise.race([apply, hung])
        elapsed = Date.now() - started
        clearTimeout(timer)
        if (outcome.startsWith('HUNG')) {
          await writer.query('ROLLBACK') // releases the lock so the pending apply can finish
          await apply
        }
      } finally {
        await writer.query('ROLLBACK').catch(() => undefined)
        writer.release()
      }
      expect(outcome).toContain('lock timeout')
      // The file's own bound ended the wait (the session's was reset to 0 = forever).
      expect(elapsed).toBeGreaterThanOrEqual(900)
      expect(elapsed).toBeLessThan(9_000)
      expect(await t1State()).toEqual({ columnType: null, check: null, indexes: [] })
    }, 180_000)

    it('LOW-b: the apply leaves no lock_timeout behind on the session', async () => {
      await seedPreT1Store()
      // Parts 1 and 2 set a SESSION-level lock_timeout of 10s themselves (pre-existing,
      // not this file's), so pin a value neither file uses; PART_5 sets its own 10s
      // transaction-locally, and after COMMIT the session must be back on this one.
      await client.query(`SET lock_timeout = '7s'`)
      await applyAtomically()
      const after = (await client.query(`SHOW lock_timeout`)).rows[0] as { lock_timeout: string }
      expect(after.lock_timeout).toBe('7s')
    }, 180_000)
  })

  /**
   * Task 2.5 T8 (round 1, CR-M-1): the PART_6 file's own claims, standing — the static form,
   * a wrong-shape object refused by the final check with the manual remedy, a lock-free re-run,
   * and a final check that is load-bearing (deleting it would let a wrong shape through).
   */
  describe('PART_6 (T8 host state) applied atomically over bad states', () => {
    /** BEGIN, the given SQL statement by statement, COMMIT — or ROLLBACK and rethrow. */
    async function applyText(sqlText: string): Promise<void> {
      await client.query('BEGIN')
      try {
        for (const statement of splitSqlStatements(sqlText)) await client.query(statement)
        await client.query('COMMIT')
      } catch (error) {
        await client.query('ROLLBACK')
        throw error
      }
    }
    const applyPart6 = () => applyText(readPart(PART_6_MIGRATION))

    /** Parts 1, 2 and 5 in T8_SCHEMA: the state PART_6 is applied over in production. */
    async function seedPreT8(): Promise<void> {
      await buildPreStoreStub(client, T8_SCHEMA)
      await applyParts(client, [PART_1, PART_2, PART_5_MIGRATION])
      await client.query(
        `INSERT INTO job_sources (type, config) VALUES ('DOU_RSS', '{"t8":1}'::jsonb)`,
      )
    }

    /** What PART_6 leaves behind in T8_SCHEMA: "nothing" is no column, no table. */
    async function t8State(): Promise<{ column: boolean; table: boolean }> {
      const { rows } = await client.query(
        `SELECT EXISTS (SELECT 1 FROM information_schema.columns
                         WHERE table_schema = $1 AND table_name = 'job_sources' AND column_name = 'host_key') AS column,
                to_regclass($1 || '.job_source_hosts') IS NOT NULL AS table`,
        [T8_SCHEMA],
      )
      return rows[0] as { column: boolean; table: boolean }
    }

    afterEach(async () => {
      await client.query('ROLLBACK').catch(() => undefined)
      await client.query(`SET search_path TO ${SCHEMA}`)
      await client.query(`RESET lock_timeout`)
    })

    afterAll(async () => {
      await client?.query(`DROP SCHEMA IF EXISTS ${T8_SCHEMA} CASCADE`).catch(() => undefined)
    })

    it('applies only as a whole transaction: no CONCURRENTLY, no inner BEGIN/COMMIT, no GRANT', () => {
      const sql = readPart(PART_6_MIGRATION)
        .split('\n')
        .filter((line) => !line.trimStart().startsWith('--'))
        .join('\n')
      expect(sql).not.toMatch(/\bCONCURRENTLY\b/i)
      expect(sql).not.toMatch(/^\s*(BEGIN|COMMIT|ROLLBACK)\s*;/im)
      expect(sql).not.toMatch(/\b(GRANT|REVOKE|OWNER TO)\b/i)
      // Two DO blocks: the pre-checked DDL and the final shape check.
      expect(sql.match(/^DO \$\$/gm)).toHaveLength(2)
    })

    it('a same-named CHECK of the WRONG shape fails the final check, names the manual remedy, and leaves no table', async () => {
      await seedPreT8()
      await client.query(`ALTER TABLE job_sources ADD COLUMN host_key text`)
      await client.query(
        `ALTER TABLE job_sources ADD CONSTRAINT ck_job_sources_host_key_format CHECK (host_key IS NULL OR host_key <> '')`,
      )
      const message = await applyPart6().then(
        () => 'applied',
        (error: Error) => error.message,
      )
      expect(message).toContain(
        'CHECK ck_job_sources_host_key_format is missing, not validated or not exactly the intended definition',
      )
      expect(message).toContain('ALTER TABLE <table> DROP CONSTRAINT <name>')
      // Rolled back to the planted state: the table the same apply created is gone.
      expect(await t8State()).toEqual({ column: true, table: false })
    }, 180_000)

    it('a same-named UNIQUE index, or an extra column on job_source_hosts, also fails the final check', async () => {
      await seedPreT8()
      await client.query(`ALTER TABLE job_sources ADD COLUMN host_key text`)
      await client.query(`CREATE UNIQUE INDEX idx_job_sources_host_key ON job_sources (host_key)`)
      await expect(applyPart6()).rejects.toThrow(
        /index idx_job_sources_host_key is missing, invalid, unique/,
      )

      await seedPreT8()
      await client.query(`CREATE TABLE job_source_hosts (host_key text PRIMARY KEY, extra int)`)
      await expect(applyPart6()).rejects.toThrow(/has columns this file does not declare/)
    }, 180_000)

    it('the final check is load-bearing: without it the wrong-shape CHECK would apply cleanly', async () => {
      await seedPreT8()
      await client.query(`ALTER TABLE job_sources ADD COLUMN host_key text`)
      await client.query(
        `ALTER TABLE job_sources ADD CONSTRAINT ck_job_sources_host_key_format CHECK (host_key IS NULL OR host_key <> '')`,
      )
      const full = readPart(PART_6_MIGRATION)
      const finalCheck = full.slice(full.lastIndexOf('DO $$'))
      expect(finalCheck).toContain('NOT in the intended state')
      // The file minus its final DO block: section 1 sees an incomplete state, adds what is
      // missing by name, and nothing else refuses the planted shape.
      await expect(applyText(full.slice(0, full.lastIndexOf('DO $$')))).resolves.toBeUndefined()
      expect(await t8State()).toEqual({ column: true, table: true })
    }, 180_000)

    it('a re-run on the complete state takes NO lock that conflicts with a writer', async () => {
      await seedPreT8()
      await applyPart6()
      const writer = await pool.connect()
      try {
        await writer.query('BEGIN')
        await writer.query(`LOCK TABLE ${T8_SCHEMA}.job_sources IN ROW EXCLUSIVE MODE`)
        const started = Date.now()
        await applyPart6()
        expect(Date.now() - started).toBeLessThan(5_000)
      } finally {
        await writer.query('ROLLBACK')
        writer.release()
      }
      expect(await t8State()).toEqual({ column: true, table: true })
    }, 180_000)

    it("control: the FIRST apply does need the lock — under the same writer the file's own timeout fires and leaves nothing", async () => {
      await seedPreT8()
      await client.query(`SET lock_timeout = 0`)
      const writer = await pool.connect()
      let outcome = 'not run'
      try {
        await writer.query('BEGIN')
        await writer.query(`LOCK TABLE ${T8_SCHEMA}.job_sources IN ROW EXCLUSIVE MODE`)
        const apply = applyText(shortenLockTimeout(readPart(PART_6_MIGRATION), '1s')).then(
          () => 'applied',
          (error: Error) => error.message,
        )
        let timer: NodeJS.Timeout | undefined
        const hung = new Promise<string>((resolve) => {
          timer = setTimeout(() => resolve('HUNG'), 25_000)
        })
        outcome = await Promise.race([apply, hung])
        clearTimeout(timer)
        if (outcome === 'HUNG') {
          await writer.query('ROLLBACK')
          await apply
        }
      } finally {
        await writer.query('ROLLBACK').catch(() => undefined)
        writer.release()
      }
      expect(outcome).toContain('lock timeout')
      expect(await t8State()).toEqual({ column: false, table: false })
    }, 180_000)
  })
})
