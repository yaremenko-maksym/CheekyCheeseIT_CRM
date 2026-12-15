import { afterEach, describe, expect, it } from 'vitest'

import {
  type SeedQueryable,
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
  database?: string
  /** A statement substring that makes the fake throw. */
  failOn?: string
}

function fakeClient({ triggers = [], database = 'crm_qa', failOn }: FakeOptions = {}) {
  const log: string[] = []
  const client: SeedQueryable = {
    query(text) {
      log.push(text.replace(/\s+/g, ' ').trim())
      if (failOn && text.includes(failOn)) return Promise.reject(new Error(`boom: ${failOn}`))
      if (text.includes('pg_trigger')) {
        return Promise.resolve({
          rows: triggers.map(([relname, tgname, tgenabled]) => ({ relname, tgname, tgenabled })),
        })
      }
      if (text.includes('current_database()')) {
        return Promise.resolve({ rows: [{ name: database }] })
      }
      return Promise.resolve({ rows: [] })
    },
  }
  return { client, log, ddl: () => log.filter((s) => s.startsWith('ALTER TABLE')) }
}

const [[ACTIONS, ACTIONS_TRG], [ENTRIES, ENTRIES_TRG]] = TRUNCATE_GUARD_TRIGGERS
const BOTH_ALWAYS: CatalogRow[] = TRUNCATE_GUARD_TRIGGERS.map(([table, name]) => [table, name, 'A'])
const DISABLE = TRUNCATE_GUARD_TRIGGERS.map(
  ([table, name]) => `ALTER TABLE public.${table} DISABLE TRIGGER ${name}`,
)
const ENABLE_ALWAYS = TRUNCATE_GUARD_TRIGGERS.map(
  ([table, name]) => `ALTER TABLE public.${table} ENABLE ALWAYS TRIGGER ${name}`,
)

describe('withAppendOnlyTriggersDisabled', () => {
  const savedHatch = process.env['SEED_CONFIRM_LIVE_DB_NAME']
  afterEach(() => {
    if (savedHatch === undefined) delete process.env['SEED_CONFIRM_LIVE_DB_NAME']
    else process.env['SEED_CONFIRM_LIVE_DB_NAME'] = savedHatch
  })

  it('pins the set: only the two BEFORE TRUNCATE triggers, never a row-level guard', () => {
    expect(TRUNCATE_GUARD_TRIGGERS).toEqual([
      ['job_queue_actions', 'trg_job_queue_actions_no_truncate'],
      ['job_queue_generation_entries', 'trg_job_queue_generation_entries_no_truncate'],
    ])
  })

  it('(a) disables exactly the named triggers, runs the work, re-enables them ALWAYS', async () => {
    const { client, log, ddl } = fakeClient({ triggers: BOTH_ALWAYS })

    const result = await withAppendOnlyTriggersDisabled(client, () => {
      log.push('WORK')
      return Promise.resolve(42)
    })

    expect(result).toBe(42)
    expect(ddl()).toEqual([...DISABLE, ...ENABLE_ALWAYS])
    expect(log.indexOf('WORK')).toBeGreaterThan(log.indexOf(DISABLE[1] as string))
    expect(log.indexOf('WORK')).toBeLessThan(log.indexOf(ENABLE_ALWAYS[0] as string))
    expect(log.join('\n')).not.toMatch(/TRIGGER ALL/)
  })

  it('(b) re-enables both triggers when the truncate throws, and rethrows the original error', async () => {
    const { client, ddl } = fakeClient({ triggers: BOTH_ALWAYS })
    const truncateError = Object.assign(new Error('truncate failed midway'), { code: '23001' })

    await expect(
      withAppendOnlyTriggersDisabled(client, () => Promise.reject(truncateError)),
    ).rejects.toBe(truncateError)
    expect(ddl()).toEqual([...DISABLE, ...ENABLE_ALWAYS])
  })

  it('re-enables the first trigger when disabling the second one fails, and never runs the work', async () => {
    const { client, ddl } = fakeClient({
      triggers: BOTH_ALWAYS,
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
    expect(ddl()).toEqual([...DISABLE, ENABLE_ALWAYS[0]])
  })

  it('attempts every re-enable and fails loudly if one cannot be restored', async () => {
    const { client, ddl } = fakeClient({
      triggers: BOTH_ALWAYS,
      failOn: `ENABLE ALWAYS TRIGGER ${ACTIONS_TRG}`,
    })

    await expect(withAppendOnlyTriggersDisabled(client, () => Promise.resolve())).rejects.toThrow(
      /could not re-enable trg_job_queue_actions_no_truncate/,
    )
    expect(ddl()).toEqual([...DISABLE, ...ENABLE_ALWAYS])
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
    const { client, ddl } = fakeClient({ triggers: BOTH_ALWAYS, database: 'crm_db' })
    let ran = false

    await expect(
      withAppendOnlyTriggersDisabled(client, () => {
        ran = true
        return Promise.resolve()
      }),
    ).rejects.toThrow(/REFUSED: will not disable the append-only TRUNCATE triggers .* 'crm_db'/)
    expect(ran).toBe(false)
    expect(ddl()).toEqual([])
  })

  it.each(['postgres', 'mydb', ''])(
    'refuses a non-disposable database name (%j)',
    async (database) => {
      const { client, ddl } = fakeClient({ triggers: BOTH_ALWAYS, database })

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
      ...DISABLE,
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
