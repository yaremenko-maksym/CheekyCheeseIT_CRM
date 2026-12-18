import { LIVE_DB_NAME, looksDisposable } from './seed-db-guard'

/**
 * Backlog 232 — lets `db:seed` TRUNCATE a development database that has the append-only triggers of
 * `apps/api/drizzle/manual` installed (the files in TRUNCATE_GUARD_INSTALLERS).
 *
 * The seed's `TRUNCATE users … CASCADE` reaches `job_queue_actions`, `job_queue_generation_entries`
 * and `job_source_health_events`; each carries a statement-level BEFORE TRUNCATE trigger that refuses
 * with SQLSTATE 23001. The unit spec compares the list below with every BEFORE TRUNCATE trigger in
 * `drizzle/manual`, so a new one cannot be missed. That is the guard doing its job, so this does not
 * weaken it beyond the one step: it lifts the sanctioned shape of the 1.3b integration spec's
 * teardown into the seed — as the table owner, disable the named triggers, run the work, re-enable
 * them in a `finally`.
 *
 * Fences, each one deliberate:
 * - Only the TRUNCATE triggers below, never `DISABLE TRIGGER ALL` (that would also switch off FK
 *   triggers) and never the row-level append-only / immutable guards: a row trigger does not fire on
 *   TRUNCATE, so disarming it would buy the seed nothing.
 * - Only if they exist and are enabled; a trigger already disabled is left exactly as found.
 * - The database name is asked of the SERVER (`current_database()`), not parsed from a URL, and must
 *   look disposable. `crm_db` is refused outright: this reads no environment variable, so the seed's
 *   `SEED_CONFIRM_LIVE_DB_NAME` escape hatch cannot unlock it.
 * - Each trigger is re-enabled in its ORIGINAL mode. The installer sets `ENABLE ALWAYS`; a plain
 *   `ENABLE` would downgrade it to 'O', which `session_replication_role = replica` skips.
 *
 * Not covered: a hard kill of the process between disable and re-enable skips the `finally` and
 * leaves the triggers off; the repair is re-applying TRUNCATE_GUARD_INSTALLERS.
 *
 * Callers run `assertSeedTargetIsDisposable` first (seed.ts); this is the second fence, not the first.
 */

/** `[table, trigger]` — every BEFORE TRUNCATE trigger in the cascade. Literals: they go into DDL. */
export const TRUNCATE_GUARD_TRIGGERS = [
  ['job_queue_actions', 'trg_job_queue_actions_no_truncate'],
  ['job_queue_generation_entries', 'trg_job_queue_generation_entries_no_truncate'],
  ['job_source_health_events', 'trg_job_source_health_events_no_truncate'],
] as const

/** The files in `apps/api/drizzle/manual` that create them; re-applying them is the repair. */
export const TRUNCATE_GUARD_INSTALLERS = [
  '2026-10-18_job_queue_append_only_triggers.sql',
  '2026-10-31_job_source_health_events.sql',
] as const

/** `pg_trigger.tgenabled` → the clause that restores it. 'D' (disabled) is never selected. */
const ENABLE_CLAUSE: Record<string, string> = {
  A: 'ENABLE ALWAYS TRIGGER',
  R: 'ENABLE REPLICA TRIGGER',
  O: 'ENABLE TRIGGER',
}

/** The slice of `pg.Pool` / `pg.Client` this needs; a fake satisfies it in the unit spec. */
export interface SeedQueryable {
  query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>
}

export async function withAppendOnlyTriggersDisabled<T>(
  client: SeedQueryable,
  work: () => Promise<T>,
): Promise<T> {
  const { rows } = await client.query(
    `SELECT c.relname, t.tgname, t.tgenabled
       FROM pg_catalog.pg_trigger t
       JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
       JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND t.tgenabled <> 'D'
        AND t.tgname = ANY($1::text[])`,
    [TRUNCATE_GUARD_TRIGGERS.map(([, trigger]) => trigger)],
  )
  // Map back onto the constant list (table AND trigger) so only our own literals reach the DDL.
  const found = TRUNCATE_GUARD_TRIGGERS.flatMap(([table, name]) => {
    const row = rows.find((r) => r['relname'] === table && r['tgname'] === name)
    const clause = row ? ENABLE_CLAUSE[String(row['tgenabled'])] : undefined
    return clause ? [{ table, name, clause }] : []
  })
  if (found.length === 0) return work()

  const dbRows = (await client.query('SELECT current_database() AS name')).rows
  const dbName = String(dbRows[0]?.['name'] ?? '')
  if (
    // Stryker disable next-line ConditionalExpression: looksDisposable already refuses crm_db; this named check is the second fence, unobservable while the first holds
    dbName === LIVE_DB_NAME ||
    !looksDisposable(dbName)
  ) {
    throw new Error(
      `[seed-append-only-triggers] REFUSED: will not disable the append-only TRUNCATE triggers ` +
        `in database '${dbName}' — only a disposable 'crm_'-prefixed scratch/QA database, never ` +
        `'${LIVE_DB_NAME}' (SEED_CONFIRM_LIVE_DB_NAME does not apply here).`,
    )
  }

  const disabled: typeof found = []
  try {
    for (const t of found) {
      await client.query(`ALTER TABLE public.${t.table} DISABLE TRIGGER ${t.name}`)
      disabled.push(t)
    }
    return await work()
  } finally {
    // Every one is attempted even if an earlier one fails: a table left unguarded is the worst outcome.
    const failed: string[] = []
    for (const t of disabled) {
      try {
        await client.query(`ALTER TABLE public.${t.table} ${t.clause} ${t.name}`)
      } catch (err) {
        failed.push(`${t.name}: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    if (failed.length > 0) {
      // An unguarded audit table outranks the work's own error, so this replaces it.
      throw new Error(
        `[seed-append-only-triggers] could not re-enable ${failed.join('; ')} — ` +
          `re-apply ${TRUNCATE_GUARD_INSTALLERS.join(' and ')} from apps/api/drizzle/manual now.`,
      )
    }
  }
}
