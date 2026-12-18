import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  type SeedQueryable,
  TRUNCATE_GUARD_INSTALLERS,
  TRUNCATE_GUARD_TRIGGERS,
  withAppendOnlyTriggersDisabled,
} from './seed-append-only-triggers'

/**
 * Backlog 232. A fake client records every statement; the assertions read that log, so what is
 * pinned is the DDL the seed would send, in order — including the re-enable after a failure.
 * The real-database proof (seed completes twice with the triggers installed, every guard back at
 * ENABLE ALWAYS, the installer's catalog check passes) was run by hand on a scratch database.
 */

type CatalogRow = readonly [relname: string, tgname: string, tgenabled: string]

interface FakeOptions {
  /** What the catalog query answers with. */
  triggers?: readonly CatalogRow[]
  /** What `current_database()` answers; `null` = no row at all. */
  database?: string | null
  /** A statement substring that makes the fake throw (a list: any of them). */
  failOn?: string | string[]
}

function fakeClient({ triggers = [], database = 'crm_qa', failOn }: FakeOptions = {}) {
  const log: string[] = []
  /** The bound parameters of every statement, in order. */
  const params: (unknown[] | undefined)[] = []
  const failures = failOn === undefined ? [] : [failOn].flat()
  const client: SeedQueryable = {
    query(text, values) {
      log.push(text.replace(/\s+/g, ' ').trim())
      params.push(values)
      if (failures.some((f) => text.includes(f))) {
        return Promise.reject(new Error(`boom: ${failures.join(', ')}`))
      }
      if (text.includes('pg_trigger')) {
        return Promise.resolve({
          rows: triggers.map(([relname, tgname, tgenabled]) => ({ relname, tgname, tgenabled })),
        })
      }
      if (text.includes('current_database()')) {
        return Promise.resolve({ rows: database === null ? [] : [{ name: database }] })
      }
      return Promise.resolve({ rows: [] })
    },
  }
  return { client, log, params, ddl: () => log.filter((s) => s.startsWith('ALTER TABLE')) }
}

const [[ACTIONS, ACTIONS_TRG], [ENTRIES, ENTRIES_TRG]] = TRUNCATE_GUARD_TRIGGERS
const ALL_ALWAYS: CatalogRow[] = TRUNCATE_GUARD_TRIGGERS.map(([table, name]) => [table, name, 'A'])
const DISABLE = TRUNCATE_GUARD_TRIGGERS.map(
  ([table, name]) => `ALTER TABLE public.${table} DISABLE TRIGGER ${name}`,
)
const ENABLE_ALWAYS = TRUNCATE_GUARD_TRIGGERS.map(
  ([table, name]) => `ALTER TABLE public.${table} ENABLE ALWAYS TRIGGER ${name}`,
)

/** Every `CREATE … TRIGGER … BEFORE TRUNCATE ON …` in drizzle/manual, SQL line comments ignored. */
function truncateTriggersInManualDdl() {
  const dir = join(__dirname, '../../drizzle/manual')
  return readdirSync(dir)
    .filter((file) => file.endsWith('.sql'))
    .flatMap((file) => {
      const sql = readFileSync(join(dir, file), 'utf8').replace(/--.*$/gm, '')
      return [
        ...sql.matchAll(
          /\bTRIGGER\s+"?(\w+)"?\s+BEFORE\s+[^;]*?\bTRUNCATE\b[^;]*?\sON\s+(?:"?public"?\.)?"?(\w+)"?/gi,
        ),
      ].map(([, trigger, table]) => ({ file, pair: `${table}.${trigger}` }))
    })
}

describe('TRUNCATE_GUARD_TRIGGERS against apps/api/drizzle/manual', () => {
  // Every table here is in the `TRUNCATE users … CASCADE` the seed runs. A future trigger outside
  // that cascade still belongs in the list: disabling one the step never fires is harmless.
  it('lists every BEFORE TRUNCATE trigger the manual DDL creates', () => {
    const inDdl = [...new Set(truncateTriggersInManualDdl().map(({ pair }) => pair))].sort()
    expect(inDdl).toEqual(TRUNCATE_GUARD_TRIGGERS.map(([t, name]) => `${t}.${name}`).sort())
  })

  it('names every file that creates one as the repair', () => {
    const files = [...new Set(truncateTriggersInManualDdl().map(({ file }) => file))].sort()
    expect(files).toEqual([...TRUNCATE_GUARD_INSTALLERS].sort())
  })
})

describe('withAppendOnlyTriggersDisabled', () => {
  const savedHatch = process.env['SEED_CONFIRM_LIVE_DB_NAME']
  afterEach(() => {
    if (savedHatch === undefined) delete process.env['SEED_CONFIRM_LIVE_DB_NAME']
    else process.env['SEED_CONFIRM_LIVE_DB_NAME'] = savedHatch
  })

  it('pins the set: only the BEFORE TRUNCATE triggers, never a row-level guard', () => {
    expect(TRUNCATE_GUARD_TRIGGERS).toEqual([
      ['job_queue_actions', 'trg_job_queue_actions_no_truncate'],
      ['job_queue_generation_entries', 'trg_job_queue_generation_entries_no_truncate'],
      ['job_source_health_events', 'trg_job_source_health_events_no_truncate'],
    ])
  })

  it('(a) disables exactly the named triggers, runs the work, re-enables them ALWAYS', async () => {
    const { client, log, params, ddl } = fakeClient({ triggers: ALL_ALWAYS })

    const result = await withAppendOnlyTriggersDisabled(client, () => {
      log.push('WORK')
      return Promise.resolve(42)
    })

    expect(result).toBe(42)
    // The catalog query asks for exactly the listed trigger names, as one text[] parameter.
    expect(params[0]).toEqual([TRUNCATE_GUARD_TRIGGERS.map(([, name]) => name)])
    expect(ddl()).toEqual([...DISABLE, ...ENABLE_ALWAYS])
    expect(log.indexOf('WORK')).toBeGreaterThan(log.indexOf(DISABLE.at(-1) as string))
    expect(log.indexOf('WORK')).toBeLessThan(log.indexOf(ENABLE_ALWAYS[0] as string))
    expect(log.join('\n')).not.toMatch(/TRIGGER ALL/)
  })

  it('(b) re-enables every trigger when the truncate throws, and rethrows the original error', async () => {
    const { client, ddl } = fakeClient({ triggers: ALL_ALWAYS })
    const truncateError = Object.assign(new Error('truncate failed midway'), { code: '23001' })

    await expect(
      withAppendOnlyTriggersDisabled(client, () => Promise.reject(truncateError)),
    ).rejects.toBe(truncateError)
    expect(ddl()).toEqual([...DISABLE, ...ENABLE_ALWAYS])
  })

  it('re-enables the first trigger when disabling the second one fails, and never runs the work', async () => {
    const { client, ddl } = fakeClient({
      triggers: ALL_ALWAYS,
      failOn: `DISABLE TRIGGER ${ENTRIES_TRG}`,
    })
    let ran = false

    await expect(
      withAppendOnlyTriggersDisabled(client, () => {
        ran = true
        return Promise.resolve()
      }),
    ).rejects.toThrow(/boom/)
    expect(ran).toBe(false)
    expect(ddl()).toEqual([...DISABLE.slice(0, 2), ENABLE_ALWAYS[0]])
  })

  it('attempts every re-enable and fails loudly if one cannot be restored', async () => {
    const { client, ddl } = fakeClient({
      triggers: ALL_ALWAYS,
      failOn: `ENABLE ALWAYS TRIGGER ${ACTIONS_TRG}`,
    })

    await expect(withAppendOnlyTriggersDisabled(client, () => Promise.resolve())).rejects.toThrow(
      /could not re-enable trg_job_queue_actions_no_truncate/,
    )
    expect(ddl()).toEqual([...DISABLE, ...ENABLE_ALWAYS])
  })

  it('names every trigger it could not restore and the repair, when two re-enables fail', async () => {
    const { client } = fakeClient({
      triggers: ALL_ALWAYS,
      failOn: [`ENABLE ALWAYS TRIGGER ${ACTIONS_TRG}`, `ENABLE ALWAYS TRIGGER ${ENTRIES_TRG}`],
    })

    await expect(withAppendOnlyTriggersDisabled(client, () => Promise.resolve())).rejects.toThrow(
      new RegExp(
        `could not re-enable ${ACTIONS_TRG}: boom: .*; ${ENTRIES_TRG}: boom: .* — ` +
          're-apply 2026-10-18_job_queue_append_only_triggers\\.sql and ' +
          '2026-10-31_job_source_health_events\\.sql from apps/api/drizzle/manual now\\.$',
      ),
    )
  })

  it('(c) touches nothing and still runs the work when the triggers are absent', async () => {
    const { client, log, ddl } = fakeClient({ triggers: [] })
    let ran = false

    await withAppendOnlyTriggersDisabled(client, () => {
      ran = true
      return Promise.resolve()
    })

    expect(ran).toBe(true)
    expect(ddl()).toEqual([])
    expect(log.some((s) => s.includes('current_database()'))).toBe(false)
  })

  it('(d) refuses on crm_db even with SEED_CONFIRM_LIVE_DB_NAME=crm_db set — nothing disabled, work not run', async () => {
    process.env['SEED_CONFIRM_LIVE_DB_NAME'] = 'crm_db'
    const { client, ddl } = fakeClient({ triggers: ALL_ALWAYS, database: 'crm_db' })
    let ran = false

    await expect(
      withAppendOnlyTriggersDisabled(client, () => {
        ran = true
        return Promise.resolve()
      }),
    ).rejects.toThrow(
      /REFUSED: will not disable the append-only TRUNCATE triggers in database 'crm_db' — .* never 'crm_db' \(SEED_CONFIRM_LIVE_DB_NAME does not apply here\)\.$/,
    )
    expect(ran).toBe(false)
    expect(ddl()).toEqual([])
  })

  it('refuses when the server names no database at all — nothing disabled', async () => {
    const { client, ddl } = fakeClient({ triggers: ALL_ALWAYS, database: null })

    await expect(withAppendOnlyTriggersDisabled(client, () => Promise.resolve())).rejects.toThrow(
      /REFUSED: .* in database '' —/,
    )
    expect(ddl()).toEqual([])
  })

  it.each(['postgres', 'mydb', ''])(
    'refuses a non-disposable database name (%j)',
    async (database) => {
      const { client, ddl } = fakeClient({ triggers: ALL_ALWAYS, database })

      await expect(withAppendOnlyTriggersDisabled(client, () => Promise.resolve())).rejects.toThrow(
        /REFUSED/,
      )
      expect(ddl()).toEqual([])
    },
  )

  it('restores each trigger in its original mode (O stays O, R stays R)', async () => {
    const { client, ddl } = fakeClient({
      triggers: [
        [ACTIONS, ACTIONS_TRG, 'O'],
        [ENTRIES, ENTRIES_TRG, 'R'],
      ],
    })

    await withAppendOnlyTriggersDisabled(client, () => Promise.resolve())

    expect(ddl()).toEqual([
      DISABLE[0],
      DISABLE[1],
      `ALTER TABLE public.${ACTIONS} ENABLE TRIGGER ${ACTIONS_TRG}`,
      `ALTER TABLE public.${ENTRIES} ENABLE REPLICA TRIGGER ${ENTRIES_TRG}`,
    ])
  })

  it('handles one table installed without the other', async () => {
    const { client, ddl } = fakeClient({ triggers: [[ENTRIES, ENTRIES_TRG, 'A']] })

    await withAppendOnlyTriggersDisabled(client, () => Promise.resolve())

    expect(ddl()).toEqual([DISABLE[1], ENABLE_ALWAYS[1]])
  })

  it('ignores a catalog row whose trigger name matches but sits on another table, or is unknown', async () => {
    const { client, ddl } = fakeClient({
      triggers: [
        ['some_other_table', ACTIONS_TRG, 'A'],
        [ACTIONS, 'trg_job_queue_actions_append_only', 'A'],
      ],
    })

    await withAppendOnlyTriggersDisabled(client, () => Promise.resolve())

    expect(ddl()).toEqual([])
  })
})
