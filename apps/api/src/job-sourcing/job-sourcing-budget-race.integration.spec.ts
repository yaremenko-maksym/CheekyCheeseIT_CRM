import { drizzle } from 'drizzle-orm/node-postgres'
import { eq, inArray } from 'drizzle-orm'
import { Pool } from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { HrAccessService } from '../common/hr-access.service'
import { DatabaseService } from '../database/database.service'
import {
  jobBridgeDeliveries,
  jobCollectionRuns,
  jobPostings,
  jobSources,
  jobSuggestions,
} from '../database/schema'
import * as schema from '../database/schema'
import { DouRssProvider } from './dou.provider'
import type { NormalizedPosting } from './job-source.provider'
import { JobSourceBudgetExhaustedError } from './source-budget.error'
import { JobSourcingService } from './job-sourcing.service'
import { BRIDGE_FLAG_VALUES, bridgeConfig } from './bridge-flag.test-helper'
import { JobRunLedger } from './ownership/job-run-ledger'
import { SpecCatalog, specRegistry } from '../test/ledger-fixtures'
import { hasDatabaseUrl } from '../test/require-real-db'

/**
 * Backlog #53 — the window-reset boundary race on `chargeBudget`'s
 * compare-and-set.
 *
 * THE BUG THIS REPRODUCES
 * ------------------------
 * `chargeBudget` reads a `source` snapshot, decides "not exhausted" (using
 * `resolveBudget`, which correctly recomputes the window from `now` — a
 * rollover is NOT the bug), then writes the new counter guarded by a
 * compare-and-set on `source.budgetUsed` AS READ. Two callers that read the
 * SAME stale, pre-rollover row both correctly conclude "I have quota" — but
 * only the FIRST write can match that stale predicate. The second used to be
 * refused outright with "budget exhausted", even though the source is nowhere
 * near its limit in the fresh window. This spec reproduces that deterministically:
 * two calls sharing one stale `source` snapshot, no real concurrency/timing
 * needed — `collectSource` #1 changes the ROW, `collectSource` #2 still holds
 * the pre-change snapshot, exactly like two processes racing at the reset
 * instant would.
 *
 * WHAT MUST STAY TRUE (the conservative direction, backlog #48)
 * ---------------------------------------------------------------
 * A genuinely exhausted budget (the row really is at its limit) must still
 * refuse. The fix is a bounded RETRY against the row's fresh state, not a
 * removal of the guard — proven below by giving a source a real limit of 1
 * and confirming the second call throws when there is truly nothing left.
 *
 * DB-SKIP-GUARD:
 *   describe.skipIf(!hasDatabaseUrl()) when DATABASE_URL is unset (reports
 *   SKIPPED). A DATABASE_URL that IS set but unusable throws in beforeAll
 *   (reports FAILED). Neither case can look like "passed" with zero assertions.
 *
 * NO HARDCODED DATES (lessons — a fixed calendar date compared against a
 * live `now()` is exactly the class of test that starts failing on its own
 * at midnight, see BACKLOG-followups.md #57). `windowStartedAt` below is
 * always computed relative to the REAL current time
 * (`Date.now() - 24h`), so "yesterday" is always yesterday, whenever this
 * runs, and `chargeBudget`'s own unmocked `new Date()` is always "today"
 * relative to it — no fake timers needed either.
 *
 * MUTATION VERIFICATION (manual — `pnpm mutation:changed` cannot reach this
 * file; see below)
 * -----------------------------------------------------------------------
 * `chargeBudget`'s only test coverage is through this file and its sibling
 * `job-sourcing.integration.spec.ts` — both `*.integration.spec.ts`, which
 * `vitest.config.mts` structurally excludes from test discovery whenever
 * `isIntegrationRun(process.argv)` is false (see
 * `src/test/integration-run-mode.ts`). Stryker's vitest-runner drives Vitest
 * programmatically with no `integration.spec` substring anywhere in its argv,
 * so `pnpm mutation:changed` reports "Vitest failed to find test files
 * related to mutated files" for every line in `chargeBudget` — an
 * infrastructure gap (`scripts/devops/**`), not something fixable from this
 * file's zone. Verified manually instead, against the REAL `crm_qa` Postgres
 * (stronger than a mocked CAS, since it exercises actual SQL semantics):
 *
 *   Mutation A — `CHARGE_BUDGET_MAX_ATTEMPTS` 3 → 1 (removes the retry,
 *   reproducing the pre-fix single-attempt CAS). Result: the FIRST test
 *   below ("a second caller holding a STALE... still succeeds") failed with
 *   the exact false `JobSourceBudgetExhaustedError` the fix removes.
 *
 *   Mutation B — dropped the `budgetWindowStartedAt` arm from the CAS
 *   predicate (count-only compare-and-set, retry loop left intact). Result:
 *   the SECOND test below ("CONTROL: genuine exhaustion still refuses")
 *   failed — the count-only CAS let a stale caller coincidentally match a
 *   row that had already been fully re-spent in the FRESH window (old-window
 *   "used == limit" and new-window "used == limit" are the same number by
 *   construction), silently overwriting a genuinely exhausted budget. This
 *   is what motivated pinning the window start in the predicate, not just
 *   the count (see `chargeBudget`'s own doc block).
 *
 * Both mutations were applied, run, observed red, and reverted (`git diff`
 * against the committed `job-sourcing.service.ts` is empty after revert —
 * verified before this file was committed).
 */

const ADMIN_UUID_NS = 'd5e6f7a8-1b2c-4d3e-ee00-'
const SOURCE_A_ID = `${ADMIN_UUID_NS}000000000001` // ample remaining quota post-rollover
const SOURCE_B_ID = `${ADMIN_UUID_NS}000000000002` // genuinely at its limit
const SOURCE_C_ID = `${ADMIN_UUID_NS}000000000003` // deleted mid-charge (MED-1, #532 review)

/** A provider whose `collect()` is a canned in-memory list — no RSS parsing, no network. */
class CannedProvider extends DouRssProvider {
  postings: NormalizedPosting[] = []
  private counter = 0

  /** How many times `collect()` actually ran — a stand-in for "paid requests spent". */
  get collectCallCount(): number {
    return this.counter
  }

  override collect(): Promise<NormalizedPosting[]> {
    // Each call returns a FRESH fingerprint so two successive collectSource()
    // calls in one test both count as `created`, not `duplicates` — the
    // budget behaviour is what's under test, not the dedupe path (that is
    // job-sourcing.integration.spec.ts's job).
    this.counter += 1
    return Promise.resolve(
      this.postings.map((p, i) => ({
        ...p,
        externalId: `${p.externalId}-${this.counter}-${i}`,
        url: `${p.url}?run=${this.counter}`,
        fingerprint: `${p.fingerprint}-${this.counter}-${i}`,
      })),
    )
  }

  protected override fetchFeed(): Promise<string> {
    return Promise.resolve('')
  }
}

const SOURCE_IDS = [SOURCE_A_ID, SOURCE_B_ID, SOURCE_C_ID] as const

/**
 * Deletes only what THIS spec's `collectSource` calls could have created —
 * suggestions scoped through OUR postings, postings scoped through OUR
 * sources. `crm_qa` is a SHARED database: a blanket `delete(jobSuggestions)`
 * with no filter would also erase rows a concurrently-running spec (this
 * file's own two tests included, or a different worktree's suite) just
 * created. Scoping the delete is what makes that safe.
 */
async function cleanupCreatedRows(dbSvc: DatabaseService): Promise<void> {
  const ourPostings = await dbSvc.db
    .select({ id: jobPostings.id })
    .from(jobPostings)
    .where(inArray(jobPostings.sourceId, [...SOURCE_IDS]))
  const postingIds = ourPostings.map((p) => p.id)
  if (postingIds.length > 0) {
    await dbSvc.db.delete(jobSuggestions).where(inArray(jobSuggestions.postingId, postingIds))
  }
  // Flag-on leaves bridge rows + runs; delete them children-first (bridge rows RESTRICT the run,
  // runs RESTRICT the source) so the afterAll source delete succeeds.
  await dbSvc.db
    .delete(jobBridgeDeliveries)
    .where(inArray(jobBridgeDeliveries.sourceId, [...SOURCE_IDS]))
  await dbSvc.db
    .delete(jobCollectionRuns)
    .where(inArray(jobCollectionRuns.sourceId, [...SOURCE_IDS]))
  await dbSvc.db.delete(jobPostings).where(inArray(jobPostings.sourceId, [...SOURCE_IDS]))
}

function posting(id: string): NormalizedPosting {
  return {
    sourceType: 'DOU_RSS',
    externalId: id,
    url: `https://jobs.dou.ua/companies/x/vacancies/${id}/`,
    title: 'Backend Engineer',
    companyName: 'Raceco',
    companyNameNormalized: 'raceco',
    location: null,
    descriptionMd: 'desc',
    publishedAt: null,
    fingerprint: `fp-${id}`,
  }
}

describe.skipIf(!hasDatabaseUrl()).each(BRIDGE_FLAG_VALUES)(
  'Job sourcing — budget window-reset boundary race (#53) (bridge flag %s)',
  (flagOn) => {
    let pool: Pool
    let dbSvc: DatabaseService
    let service: JobSourcingService
    let provider: CannedProvider
    /** Always a full calendar day behind whenever this test actually runs. */
    let yesterday: Date

    beforeAll(async () => {
      try {
        const probe = new Pool({ connectionString: process.env['DATABASE_URL'] })
        await probe.query('SELECT 1')
        await probe.end()
      } catch {
        throw new Error('[job-sourcing budget-race] FAILED — no DB reachable at DATABASE_URL')
      }

      pool = new Pool({ connectionString: process.env['DATABASE_URL'] })
      const db = drizzle(pool, { schema })
      dbSvc = Object.create(DatabaseService.prototype) as DatabaseService
      Object.assign(dbSvc, { pool, db })

      provider = new CannedProvider()
      // S6d: the flag-on path routes through collectViaBridge, which needs the run ledger; flag-off
      // never touches it. The registry marks DOU as LEGACY (reporting arg lists REMOTIVE_API only).
      const ledger = flagOn
        ? new JobRunLedger(db, specRegistry(['REMOTIVE_API']), new SpecCatalog())
        : undefined
      service = new JobSourcingService(
        dbSvc,
        new HrAccessService(dbSvc),
        provider,
        bridgeConfig(flagOn),
        ledger,
      )
    }, 30_000)

    beforeEach(async () => {
      provider.postings = [posting('race-1')]
      // Yesterday, in a DAY window — `chargeBudget`'s own `new Date()` (real,
      // unmocked) is always "today" relative to this, so every read of this row
      // sees a window that has already rolled over.
      yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000)

      // Source A: limit 5, "used" 5 in the OLD window — i.e. exhausted under the
      // stale accounting, but the fresh (rolled-over) window has all 5 units
      // available. This is the false-refusal shape.
      await dbSvc.db
        .insert(jobSources)
        .values({
          id: SOURCE_A_ID,
          type: 'DOU_RSS',
          config: { category: 'JavaScript', race: 'a' },
          budgetLimit: 5,
          budgetWindow: 'DAY',
          budgetUsed: 5,
          budgetWindowStartedAt: yesterday,
        })
        .onConflictDoUpdate({
          target: jobSources.id,
          set: {
            budgetLimit: 5,
            budgetWindow: 'DAY',
            budgetUsed: 5,
            budgetWindowStartedAt: yesterday,
          },
        })

      // Source B: limit 1, same stale accounting — after ONE successful spend in
      // the fresh window, there is truly nothing left for a second caller.
      await dbSvc.db
        .insert(jobSources)
        .values({
          id: SOURCE_B_ID,
          type: 'DOU_RSS',
          config: { category: 'JavaScript', race: 'b' },
          budgetLimit: 1,
          budgetWindow: 'DAY',
          budgetUsed: 1,
          budgetWindowStartedAt: yesterday,
        })
        .onConflictDoUpdate({
          target: jobSources.id,
          set: {
            budgetLimit: 1,
            budgetWindow: 'DAY',
            budgetUsed: 1,
            budgetWindowStartedAt: yesterday,
          },
        })

      // Source C: MED-1 fixture — re-seeded here so it exists at the start of
      // its own test even though that test deletes it mid-run.
      await dbSvc.db
        .insert(jobSources)
        .values({
          id: SOURCE_C_ID,
          type: 'DOU_RSS',
          config: { category: 'JavaScript', race: 'c' },
          budgetLimit: 5,
          budgetWindow: 'DAY',
          budgetUsed: 5,
          budgetWindowStartedAt: yesterday,
        })
        .onConflictDoUpdate({
          target: jobSources.id,
          set: {
            budgetLimit: 5,
            budgetWindow: 'DAY',
            budgetUsed: 5,
            budgetWindowStartedAt: yesterday,
          },
        })
    })

    afterEach(async () => {
      await cleanupCreatedRows(dbSvc)
    })

    afterAll(async () => {
      await cleanupCreatedRows(dbSvc)
      await dbSvc.db.delete(jobSources).where(inArray(jobSources.id, [...SOURCE_IDS]))
      await pool.end()
    }, 30_000)

    it('a second caller holding a STALE pre-rollover snapshot still succeeds when the fresh window has room', async () => {
      const staleSnapshot = {
        id: SOURCE_A_ID,
        type: 'DOU_RSS' as const,
        config: { category: 'JavaScript', race: 'a' },
        budgetLimit: 5,
        budgetWindow: 'DAY' as const,
        budgetUsed: 5, // the OLD window's spent counter — both callers read this
        budgetWindowStartedAt: yesterday,
      }

      // Caller 1 — writes the row from budgetUsed=5(stale) to budgetUsed=1(fresh).
      await expect(service.collectSource({ ...staleSnapshot })).resolves.toMatchObject({
        created: 1,
      })

      // Caller 2 — SAME stale snapshot (budgetUsed=5). Under the pre-fix code
      // this throws JobSourceBudgetExhaustedError immediately: its CAS predicate
      // (budgetUsed=5) no longer matches the row (now budgetUsed=1), and the old
      // code treated a lost CAS as "exhausted" unconditionally.
      await expect(service.collectSource({ ...staleSnapshot })).resolves.toMatchObject({
        created: 1,
      })

      const [row] = await dbSvc.db.select().from(jobSources).where(eq(jobSources.id, SOURCE_A_ID))
      // Both callers actually spent — the fresh window started at 0 and now
      // carries 2 units used, not 1 (which a silently-dropped second charge
      // would produce) and not refused (which the bug produced).
      expect(row!.budgetUsed).toBe(2)
    })

    it('CONTROL: genuine exhaustion still refuses — the fix is a retry, not a bypass', async () => {
      const staleSnapshot = {
        id: SOURCE_B_ID,
        type: 'DOU_RSS' as const,
        config: { category: 'JavaScript', race: 'b' },
        budgetLimit: 1,
        budgetWindow: 'DAY' as const,
        budgetUsed: 1,
        budgetWindowStartedAt: yesterday,
      }

      // Caller 1 spends the ONE unit the fresh window has.
      await expect(service.collectSource({ ...staleSnapshot })).resolves.toMatchObject({
        created: 1,
      })

      // Caller 2, same stale snapshot — this time there is genuinely nothing
      // left after caller 1's spend. Must still refuse.
      await expect(service.collectSource({ ...staleSnapshot })).rejects.toThrow(
        JobSourceBudgetExhaustedError,
      )

      const [row] = await dbSvc.db.select().from(jobSources).where(eq(jobSources.id, SOURCE_B_ID))
      expect(row!.budgetUsed).toBe(1)
    })

    /**
     * MED-1, security review round on #532. The `!fresh` branch (source
     * deleted between our read and our re-read) used to `return` — i.e.
     * "nothing to charge or refuse" — which let `collectSource` fall straight
     * through into `provider.collect()` with NO budget accounted for at all.
     * Backlog #48's rule does not carve out an exception for "the row vanished
     * for a reason I don't understand": a limiter facing input it cannot make
     * sense of must refuse, not proceed. Reproduced deterministically — no
     * concurrency needed — by deleting the row between building a stale
     * snapshot and calling `collectSource` with it: the very first
     * compare-and-set then matches nothing (the id itself is gone), forcing
     * the re-read, which is exactly the `!fresh` branch.
     */
    it('MED-1 (#532 review): a source deleted mid-charge REFUSES instead of falling through to the provider', async () => {
      const staleSnapshot = {
        id: SOURCE_C_ID,
        type: 'DOU_RSS' as const,
        config: { category: 'JavaScript', race: 'c' },
        budgetLimit: 5,
        budgetWindow: 'DAY' as const,
        budgetUsed: 5,
        budgetWindowStartedAt: yesterday,
      }

      const callsBefore = provider.collectCallCount

      // Delete the row BEFORE chargeBudget ever runs — the stale snapshot still
      // "remembers" it as it was, exactly like a caller that read it a moment
      // before an ADMIN deleted the source.
      await dbSvc.db.delete(jobSources).where(eq(jobSources.id, SOURCE_C_ID))

      // Both flags REFUSE and never reach the provider — the MED-1 intent. The refusal POINT differs:
      // flag-off `collectLegacy` hits it in `chargeBudget`'s `!fresh` branch (/was deleted/); flag-on
      // `collectViaBridge` claims BEFORE charge, so a gone source is refused at the claim (NOT_FOUND).
      await expect(service.collectSource({ ...staleSnapshot })).rejects.toThrow(
        flagOn ? /not claimed/ : /was deleted/,
      )

      // The assertion that names the actual risk MED-1 is about: not merely
      // "did collectSource reject" but "was the PAID provider call reached at
      // all". A mutant that throws for the wrong reason, or throws AFTER
      // `provider.collect()` has already run, would still satisfy
      // `.rejects.toThrow` above — only this call-count check catches that.
      expect(provider.collectCallCount).toBe(callsBefore)
    })
  },
)
