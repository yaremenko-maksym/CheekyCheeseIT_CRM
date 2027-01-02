import { join } from 'node:path'
import type { FetchProfile } from '../scheduling/next-slot'
import {
  isReporting,
  type Manifest,
  type Readiness,
  readinessAt,
  readinessReason,
} from './manifest'
import { BLOCKER_CODES } from './manifest.types'

/**
 * The forward seed delta (r5 Task 3.7, correction C-16), GENERATED from the manifest.
 *
 * The two seed files of 2026-10-05 are immutable (their checksum is in the deploy ledger), so what
 * the manifest adds is a NEW file: it gives the 2026-10-05 rows their stable identity, inserts the
 * sources that file never held, and starts a new checkpoint scope for a revised config. Every
 * inserted row is DISABLED; activation stays an ADMIN action and nothing seeds at startup.
 *
 * PARAMETERISED, NOT INTERPOLATED. The statements are fixed text; the data is ONE `jsonb` literal
 * (dollar-quoted) that they read through `jsonb_to_recordset`. So there is no per-column quoting
 * to get wrong, and "the rows the SQL produces equal the manifest" is checked by READING THE ROWS,
 * never by parsing this text.
 *
 * IDEMPOTENT, AND A REDEPLOY NEVER UNDOES AN ADMIN:
 *  - the backfill claims only rows whose `manifest_id` IS NULL, so a claimed row is never re-claimed;
 *  - the readiness refresh (step 5) writes ONLY `readiness` / `readiness_reason` (and `updated_at`
 *    on a real change) of a claimed row, so an owner decision reaches the stored value the enable
 *    gate reads; a smoke-earned VERIFIED is lost only to a BLOCKED entry, never to a CANDIDATE one;
 *  - a BLOCKED an admin wrote by hand is kept by the claim and by the refresh (`ADMIN_BLOCKED`);
 *  - the insert is `ON CONFLICT DO NOTHING` (against both `uq_job_sources_type_config` and
 *    `uq_job_sources_manifest_id`), so an existing row, however an admin has since paused, retired
 *    or enabled it, is neither re-added nor reset;
 *  - `enabled`, `admin_state`, the budget columns and the cooldown are written ONLY by the insert,
 *    for a row that did not exist;
 *  - a revision touches a row only while its `config_version` is LOWER than the manifest's.
 *
 *
 * METERS (PR #1372): an account whose quota declares a `seedMeter` (the owner's figure, below the
 * provider's allowance) gets ONE `job_account_meters` row, `ON CONFLICT DO NOTHING`, so a re-deploy
 * never resets its counters or its limit; its window starts on the current UTC calendar day / month
 * at apply time (the provider's billing start is not known). Each claimed row of that account is
 * bound to it only while its `account_meter_id` IS NULL, so a binding an admin changed stands.
 *
 * `KEY_REQUIRED` IS NEVER STORED. Whether a key is set is a fact of the deploy's env, not of the
 * manifest: the live catalog checks it at enable and at claim (`catalogFromSnapshot`). A stored
 * BLOCKED for it would refuse the enable even with the key set (`enableRefusal`).
 */

/**
 * The instant the seeded `readiness` is a statement about. Readiness is a function of a clock
 * (Recruitee's permission ends on a date), so a committed snapshot has to say WHICH instant, and
 * the drift spec regenerates at this same constant rather than at "now": a snapshot that changed
 * with the calendar would fail a build on a day nobody touched anything.
 */
export const SEED_CLOCK = new Date('2026-10-24T00:00:00.000Z')

export const SEED_DELTA_FILE = '2026-10-24_job_sources_manifest_delta.sql'
export const GENERATE_COMMAND = 'pnpm --filter @crm/api job-sources:manifest:generate'

const DOLLAR_TAG = '$manifest$'

/**
 * Backlog 340: a block the manifest did not write. Every reason `readinessReason` builds starts with a
 * blocker code and `: `, and a BLOCKED row must carry a reason (`ck_job_sources_blocked_has_reason`),
 * so any other reason is an admin's own. That admin lifts the block by hand.
 */
const ADMIN_BLOCKED = `(s.readiness = 'BLOCKED' AND s.readiness_reason !~ '^(?:${BLOCKER_CODES.join('|')}): ')`

/**
 * Where the delta lives. It was generated into `drizzle/manual-staged/` and DevOps moved it to
 * `drizzle/manual/` together with the four deploy edits (backlog 337), so the generator now writes
 * to `manual/`. `staged` stays the fallback for a root that has no wired copy yet:
 * `scripts/devops/check-prod-ddl-wiring.py` fails a build holding a manual file the deploy does not
 * copy and apply. The text of the file names no directory, so the move changed no byte of it.
 */
export function seedDeltaLocations(drizzleRoot: string): { manual: string; staged: string } {
  return {
    manual: join(drizzleRoot, 'manual', SEED_DELTA_FILE),
    staged: join(drizzleRoot, 'manual-staged', SEED_DELTA_FILE),
  }
}

/**
 * Task 2.5 T8: the second generated delta. It fills `job_sources.host_key`, which the T8 migration
 * adds NULLABLE because a migration cannot run manifest code. A separate file, not a step of the
 * delta above: that file runs before the column exists in the deploy order, and its text is
 * already reviewed. Like it, this is generated into `drizzle/manual-staged/` and moved by DevOps.
 */
export const HOST_KEY_DELTA_FILE = '2026-10-24_job_sources_host_keys.sql'

export function hostKeyDeltaLocations(drizzleRoot: string): { manual: string; staged: string } {
  return {
    manual: join(drizzleRoot, 'manual', HOST_KEY_DELTA_FILE),
    staged: join(drizzleRoot, 'manual-staged', HOST_KEY_DELTA_FILE),
  }
}

export interface HostKeyRow {
  manifest_id: string
  host_key: string
}

/** What the host-key delta writes: one row per manifest entry (every entry is a reporting source). */
export function hostKeyRowsOf(manifest: Pick<Manifest, 'entries'>): HostKeyRow[] {
  return manifest.entries.map((e) => ({ manifest_id: e.id, host_key: e.hostKey }))
}

const HOST_DOLLAR_TAG = '$hostkeys$'

export function generateHostKeyDelta(manifest: Pick<Manifest, 'entries'>): string {
  const doc = jsonArray(hostKeyRowsOf(manifest))
  if (doc.includes(HOST_DOLLAR_TAG)) {
    throw new Error(
      `the manifest data contains ${HOST_DOLLAR_TAG}, which would end its own literal`,
    )
  }
  return `-- =============================================================================
-- Vacancy sourcing - host keys of the manifest sources (r5 Task 2.5 T8)
-- =============================================================================
--
-- GENERATED from apps/api/src/job-sourcing/providers/manifest.definitions.ts (each type's
-- hostKey(config)). DO NOT EDIT BY HAND: \`${GENERATE_COMMAND}\` rewrites it, and
-- manifest.drift.spec.ts fails when this file differs from what the generator produces.
--
-- APPLY ORDER (load-bearing). AFTER 2026-10-24_job_source_hosts.sql (it adds the column this
-- file writes) and AFTER ${SEED_DELTA_FILE} (it gives the rows the manifest_id this file
-- keys on, and inserts the rows the 2026-10-05 seed never held).
--
-- WHAT IT DOES: sets host_key on every manifest-owned (reporting) source whose host_key is
-- still NULL. It NEVER overwrites a key, and it never touches a row without a manifest_id,
-- so DOU (legacy path, outside the ledger) keeps NULL. Idempotent: a second application
-- matches no row. A changed key for an existing entry is therefore NOT applied by a later
-- run of this file; that needs its own reviewed migration.
--
-- How to apply (the deploy wires this file; see the DevOps note in the PR):
--   psql -v ON_ERROR_STOP=1 --single-transaction < <this file>

DROP TABLE IF EXISTS pg_temp._jsh_keys;

CREATE TEMP TABLE _jsh_keys AS
SELECT x.*
FROM jsonb_to_recordset(${HOST_DOLLAR_TAG}${doc}${HOST_DOLLAR_TAG}::jsonb) AS x(manifest_id text, host_key text);

UPDATE job_sources s
SET host_key   = k.host_key,
    updated_at = clock_timestamp()
FROM _jsh_keys k
WHERE s.manifest_id = k.manifest_id
  AND s.host_key IS NULL;

DROP TABLE _jsh_keys;
`
}

export interface SeedSource {
  manifest_id: string
  type: string
  config: Record<string, unknown>
  namespace: string
  manifest_version: number
  policy_version: number
  config_version: number
  min_interval_hours: number
  budget_limit: number | null
  budget_window: string | null
  readiness: 'CANDIDATE' | 'BLOCKED'
  readiness_reason: string | null
  legacy: boolean
  meter_account_key: string | null
  meter_unit: string | null
  meter_window: string | null
}

export interface SeedTypeBlock {
  type: string
  reason: string
}

/**
 * The `min_interval_hours` a NEW row is inserted with (source fetch strategy U1b). Nothing reads the
 * column after U1b; it is what a revert of U1b would read again, so it is never shorter than the
 * daily cadence that ran before the profile: `max(24, ceil(intervalMinutes / 60))`, and 24 for a
 * profile that is never scheduled. That keeps every value the committed delta already carries.
 */
export function rollbackCadenceHours(profile: FetchProfile | null): number {
  return Math.max(24, Math.ceil((profile?.intervalMinutes ?? 0) / 60))
}

/** The readiness the delta stores: the manifest's, minus the blockers only the runtime can judge. */
export function storedReadinessAt(
  subject: Parameters<typeof readinessAt>[0],
  clock: Date,
): Readiness {
  const r = readinessAt(subject, clock)
  if (r.status === 'LEGACY') return r
  const blockers = r.blockers.filter((b) => b.code !== 'KEY_REQUIRED')
  return { status: blockers.length === 0 ? 'CANDIDATE' : 'BLOCKED', blockers }
}

export interface SeedMeter {
  account_key: string
  unit: string
  window_kind: 'DAY' | 'MONTH'
  limit_amount: number
}

/**
 * What the delta will write, as plain data. Exported so the spec can compare ROWS against it
 * without going through the SQL text.
 */
export function seedRowsOf(manifest: Manifest, clock: Date = SEED_CLOCK) {
  const meterByType = new Map<string, SeedMeter>()
  for (const t of manifest.types) {
    const q = t.quota
    if (q?.seedMeter === undefined) continue
    meterByType.set(t.type, {
      account_key: q.account,
      unit: q.unit,
      window_kind: q.seedMeter.window,
      limit_amount: q.seedMeter.limit,
    })
  }
  const meterOf = (type: string) => meterByType.get(type)
  // One row per account: types sharing an account declare identical terms (`checkQuota`).
  const meters = [...new Map([...meterByType.values()].map((m) => [m.account_key, m])).values()]
  const sources: SeedSource[] = manifest.entries.map((e) => {
    const r = storedReadinessAt(e, clock)
    const meter = meterOf(e.type)
    return {
      manifest_id: e.id,
      type: e.type,
      config: e.config as Record<string, unknown>,
      namespace: e.namespace,
      manifest_version: e.manifestVersion,
      policy_version: e.policyVersion,
      config_version: e.configVersion,
      min_interval_hours: rollbackCadenceHours(e.fetchProfile),
      budget_limit: e.budget?.limit ?? null,
      budget_window: e.budget?.window ?? null,
      // The manifest never says VERIFIED: that is what a smoke against the real provider earns.
      readiness: r.status === 'BLOCKED' ? 'BLOCKED' : 'CANDIDATE',
      readiness_reason: readinessReason(r),
      legacy: e.legacySeed,
      meter_account_key: meter?.account_key ?? null,
      meter_unit: meter?.unit ?? null,
      meter_window: meter?.window_kind ?? null,
    }
  })
  const typeBlocks: SeedTypeBlock[] = manifest.types
    .filter((t) => isReporting(t.disposition))
    .flatMap((t) => {
      const r = storedReadinessAt(t, clock)
      return r.status === 'BLOCKED' ? [{ type: t.type, reason: readinessReason(r)! }] : []
    })
  return { sources, typeBlocks, meters }
}

const line = (value: unknown): string => `  ${JSON.stringify(value)}`

const jsonArray = (items: readonly unknown[]): string =>
  items.length === 0 ? '[]' : `[\n${items.map(line).join(',\n')}\n]`

export function generateSeedDelta(manifest: Manifest, clock: Date = SEED_CLOCK): string {
  const { sources, typeBlocks, meters } = seedRowsOf(manifest, clock)
  const doc = `{"sources":${jsonArray(sources)},"typeBlocks":${jsonArray(typeBlocks)},"meters":${jsonArray(meters)}}`
  if (doc.includes(DOLLAR_TAG)) {
    throw new Error(`the manifest data contains ${DOLLAR_TAG}, which would end its own literal`)
  }
  return `-- =============================================================================
-- Vacancy sourcing - manifest forward delta (r5 Task 3.7, correction C-16)
-- =============================================================================
--
-- GENERATED from apps/api/src/job-sourcing/providers/manifest.definitions.ts and the
-- fixtures' provenance. DO NOT EDIT BY HAND: \`${GENERATE_COMMAND}\` rewrites it, and
-- manifest.drift.spec.ts fails when this file differs from what the generator produces.
--
-- APPLY ORDER (load-bearing). Apply AFTER 2026-10-17_job_opportunities_store.sql: that migration ADDS
-- job_sources.manifest_id, namespace, config_version, readiness and readiness_reason, which this file
-- writes, and it runs AFTER 2026-10-05_vacancy_sources_seed.sql in scripts/devops/deploy-stack-on-vps.sh
-- (the real apply order; deploy.yml only copies the files). Placed straight after the 2026-10-05 seed
-- it dies on: column "manifest_id" does not exist. It also claims the rows that seed inserted, so it
-- must come after the seed too.
-- Both 2026-10-05 files are immutable; this is the forward delta that supersedes the "append
-- rows to this file" note in the seed header.
--
-- EVERY row inserted here is DISABLED (enabled = false). Nothing is collected by this file, and
-- the guarantees that hold are these three, each enforced in code rather than claimed here:
--   1. enabled is written exactly once in this file, as the literal false of the INSERT. No later
--      step in it touches the column, so a redeploy cannot switch a source on.
--   2. Switching one on is ADMIN-only: @Roles('ADMIN') on setEnabled plus assertAdmin in the
--      service body, and JobRunLedger.setEnabled refuses NOT_READY while readiness is BLOCKED.
--   3. The scheduler selects enabled rows only, so a disabled row is never due.
-- (Until 2026-11-19 this paragraph instead claimed that the service registry could not reach these
-- adapters "until plan Task 2.5 registers them". That reason is spent - the adapters ARE registered
-- now - while the three guarantees above are the ones that were doing the work all along.)
--
-- Readiness is a snapshot at ${clock.toISOString()} (a source's permission can end on a date;
-- the manifest derives the live answer). It is never VERIFIED: that is earned by a smoke.
--
-- Idempotent and safe to re-run on every deploy:
--   1. claim      - gives the 2026-10-05 rows their manifest_id (only rows that have none)
--   2. revise     - a LOWER config_version is raised to the manifest's (config, namespace and
--                   versions with it), which starts a new checkpoint scope (a checkpoint
--                   belongs to its config version)
--   3. insert     - rows the seed never held; ON CONFLICT DO NOTHING, so a row an admin has
--                   enabled, paused, retired or re-budgeted is never reset or re-added
--   3b. verify    - RAISES when an entry still has no row (an unmanaged row of the same
--                   (type, config) swallowed the insert), so the skip is never silent
--   4. block      - rows of a not-ready type that no entry claimed
--   5. refresh    - every claimed row's readiness and reason follow the manifest, both ways
--                   (unblock and block); a VERIFIED row is downgraded only by a BLOCKED entry.
--                   A BLOCKED row whose reason does not start with a manifest blocker code was
--                   blocked by an admin by hand; steps 1 and 5 keep it, and an admin lifts it.
--                   Never enabled, admin state, budget, counters or cooldown. The snapshot
--                   clock above still applies; a lapsed deadline is also refused live by the
--                   enable gate, which reads the manifest catalog
--   6. meters     - one job_account_meters row per account the manifest gives an owner figure
--                   (our cap, below the provider's); ON CONFLICT DO NOTHING, so a re-deploy never
--                   touches its used / reserved / uncertain counters or its limit. The window
--                   starts on the current UTC day / calendar month at apply time: the provider's
--                   billing start is not known
--   7. bind       - each claimed row of such an account gets that meter, only while its
--                   account_meter_id IS NULL (a binding an admin changed stands)
-- KEY_REQUIRED is never stored as a blocker: whether a key is set is a fact of the env, checked
-- live at enable and at claim, so a keyed row reads CANDIDATE here and is still refused without it.
--
-- How to apply (the deploy wires this file; see the DevOps note in the PR):
--   psql -v ON_ERROR_STOP=1 --single-transaction < <this file>
-- --single-transaction is REQUIRED, not a nicety: without it each statement commits on its own, and the
-- step 3b RAISE (an unmanaged row blocked an insert) would leave steps 1-3 committed and steps 4-5
-- never run, a half-applied delta behind a loud failure. In one transaction the RAISE rolls everything back.

DROP TABLE IF EXISTS pg_temp._jsm_doc;
DROP TABLE IF EXISTS pg_temp._jsm_sources;
DROP TABLE IF EXISTS pg_temp._jsm_blocks;

CREATE TEMP TABLE _jsm_doc AS
SELECT ${DOLLAR_TAG}${doc}${DOLLAR_TAG}::jsonb AS doc;

CREATE TEMP TABLE _jsm_sources AS
SELECT x.*
FROM _jsm_doc d,
     jsonb_to_recordset(d.doc -> 'sources') AS x(
       manifest_id text, type text, config jsonb, namespace text,
       manifest_version int, policy_version int, config_version int,
       min_interval_hours int, budget_limit int, budget_window text,
       readiness text, readiness_reason text, legacy boolean,
       meter_account_key text, meter_unit text, meter_window text);

CREATE TEMP TABLE _jsm_blocks AS
SELECT x.*
FROM _jsm_doc d,
     jsonb_to_recordset(d.doc -> 'typeBlocks') AS x(type text, reason text);

-- 1. claim: the rows the 2026-10-05 seed inserted get their durable identity.
UPDATE job_sources s
SET manifest_id      = m.manifest_id,
    namespace        = m.namespace,
    manifest_version = m.manifest_version,
    policy_version   = m.policy_version,
    readiness        = CASE
                         WHEN s.readiness = 'VERIFIED' AND m.readiness = 'CANDIDATE' THEN s.readiness
                         WHEN ${ADMIN_BLOCKED} THEN s.readiness
                         ELSE m.readiness::job_source_readiness
                       END,
    readiness_reason = CASE
                         WHEN s.readiness = 'VERIFIED' AND m.readiness = 'CANDIDATE' THEN s.readiness_reason
                         WHEN ${ADMIN_BLOCKED} THEN s.readiness_reason
                         ELSE m.readiness_reason
                       END,
    updated_at       = clock_timestamp()
FROM _jsm_sources m
WHERE m.legacy
  AND s.type = m.type::job_source_type
  AND s.config = m.config
  AND s.manifest_id IS NULL;

-- 2. revise: a config revision raises config_version, so the old checkpoints stop applying.
UPDATE job_sources s
SET config           = m.config,
    namespace        = m.namespace,
    config_version   = m.config_version,
    manifest_version = m.manifest_version,
    policy_version   = m.policy_version,
    updated_at       = clock_timestamp()
FROM _jsm_sources m
WHERE s.manifest_id = m.manifest_id
  AND s.config_version < m.config_version;

-- 3. insert: everything the seed never held, DISABLED.
INSERT INTO job_sources
  (type, config, enabled, trigger_mode, budget_limit, budget_window, min_interval_hours,
   manifest_id, namespace, manifest_version, policy_version, config_version,
   readiness, readiness_reason)
SELECT m.type::job_source_type, m.config, false, 'SCHEDULED'::job_source_trigger_mode,
       m.budget_limit, m.budget_window::job_source_budget_window, m.min_interval_hours,
       m.manifest_id, m.namespace, m.manifest_version, m.policy_version, m.config_version,
       m.readiness::job_source_readiness, m.readiness_reason
FROM _jsm_sources m
ORDER BY m.manifest_id
ON CONFLICT DO NOTHING;

-- 3b. verify: every manifest entry must now be a row. A hand-made row with the same (type, config) and
-- no manifest_id makes step 3 a silent no-op for that entry; say so instead of leaving an entry the
-- manifest describes and the database does not hold.
DO $$
DECLARE
  missing text;
BEGIN
  SELECT string_agg(m.manifest_id, ', ' ORDER BY m.manifest_id)
    INTO missing
    FROM _jsm_sources m
   WHERE NOT EXISTS (SELECT 1 FROM job_sources s WHERE s.manifest_id = m.manifest_id);
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'manifest entries with no job_sources row (an unmanaged row with the same (type, config) already exists; claim or retire it by hand): %', missing;
  END IF;
END
$$;

-- 4. block: a row of a not-ready type that no manifest entry claimed must not read as a candidate.
UPDATE job_sources s
SET readiness        = 'BLOCKED',
    readiness_reason = b.reason,
    updated_at       = clock_timestamp()
FROM _jsm_blocks b
WHERE s.type = b.type::job_source_type
  AND s.manifest_id IS NULL
  AND s.readiness = 'CANDIDATE';

-- 5. refresh: the stored readiness of every claimed row follows the manifest, both ways (an owner
-- decision unblocks, a prohibition blocks). Enable refuses on the STORED value, so without this a
-- row keeps the readiness of the deploy that inserted it. A smoke-earned VERIFIED is never
-- overwritten by a CANDIDATE manifest, only by a BLOCKED one. A block an admin wrote by hand stays.
-- Only readiness, its reason and updated_at are written, and only on a real change, so a re-applied
-- delta stays byte-identical.
UPDATE job_sources s
SET readiness        = m.readiness::job_source_readiness,
    readiness_reason = m.readiness_reason,
    updated_at       = clock_timestamp()
FROM _jsm_sources m
WHERE s.manifest_id = m.manifest_id
  AND NOT (s.readiness = 'VERIFIED' AND m.readiness = 'CANDIDATE')
  AND NOT ${ADMIN_BLOCKED}
  AND (s.readiness IS DISTINCT FROM m.readiness::job_source_readiness
       OR s.readiness_reason IS DISTINCT FROM m.readiness_reason);

-- 6. meters: our A1 default cap for each paid account. A meter that exists keeps every counter.
INSERT INTO job_account_meters
  (account_key, unit, window_kind, limit_amount, window_started_at, resets_at)
SELECT x.account_key, x.unit::job_meter_unit, x.window_kind::job_meter_window, x.limit_amount,
       date_trunc(lower(x.window_kind), now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC',
       (date_trunc(lower(x.window_kind), now() AT TIME ZONE 'UTC')
          + ('1 ' || lower(x.window_kind))::interval) AT TIME ZONE 'UTC'
FROM _jsm_doc d,
     jsonb_to_recordset(d.doc -> 'meters') AS x(
       account_key text, unit text, window_kind text, limit_amount bigint)
ORDER BY x.account_key
ON CONFLICT (account_key, unit, window_kind) DO NOTHING;

-- 7. bind: a claimed row of a metered account gets its meter, once; an existing binding stands.
UPDATE job_sources s
SET account_meter_id = am.id,
    updated_at       = clock_timestamp()
FROM _jsm_sources m
JOIN job_account_meters am
  ON am.account_key = m.meter_account_key
 AND am.unit = m.meter_unit::job_meter_unit
 AND am.window_kind = m.meter_window::job_meter_window
WHERE s.manifest_id = m.manifest_id
  AND s.account_meter_id IS NULL;

DROP TABLE _jsm_blocks;
DROP TABLE _jsm_sources;
DROP TABLE _jsm_doc;
`
}
