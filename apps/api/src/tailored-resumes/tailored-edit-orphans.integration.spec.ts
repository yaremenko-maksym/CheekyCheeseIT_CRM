/**
 * `renderEdit` and the daily `TailoredSweepCron.deleteOrphans` together, over a real Postgres and one
 * storage double: the edit render deletes nothing when its publish fails, so the sweep must delete
 * the file that is left, and never one that a row names.
 *
 * DB-SKIP-GUARD: with no DATABASE_URL the suite is skipped (reported as skipped, never "passed").
 */
import { randomUUID } from 'node:crypto'
import { Logger } from '@nestjs/common'
import { DEFAULT_RESUME_LAYOUT, EMPTY_RESUME_CONTENT } from '@crm/shared'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import { TailoredHarness } from '../test/tailored-harness'
import { renderEdit } from './tailored-edit'
import { editPdfKey } from './tailored-keys'
import { TAILORED_ORPHAN_GRACE_MS, TailoredSweepCron } from './tailored-sweep.cron'

vi.mock('../resumes/verification/render-gates', async (orig) => ({
  ...(await orig<object>()),
  renderAccepted: async () => ({ pdf: Buffer.from('%PDF-edit'), layout: DEFAULT_RESUME_LAYOUT }),
}))

const h = new TailoredHarness(`trorph${randomUUID().slice(0, 8)}`)
type Tx = (cb: (tx: never) => Promise<unknown>) => Promise<unknown>

describe.skipIf(!hasDatabaseUrl())('an edit render and the orphan sweep — real Postgres', () => {
  const objects = new Map<string, Date>()
  let clock: Date
  let row: string
  let render: string
  let previous: string
  let edited: string
  let undated = false
  let afterListing: () => Promise<void>
  let beforeHead: () => Promise<void>

  const s3 = {
    upload: async (key: string) => void objects.set(key, clock),
    delete: async (key: string) => void objects.delete(key),
    deleteOrThrow: async (key: string) => void objects.delete(key),
    getObject: () => Promise.reject(new Error('no base PDF')),
    listObjects: async () => {
      const listed = [...objects].map(([key, at]) => ({
        key,
        sizeBytes: 1,
        lastModified: undated ? new Date(0) : at,
      }))
      await afterListing()
      return { objects: listed, nextContinuationToken: undefined }
    },
    headLastModified: async (key: string) => {
      await beforeHead()
      return objects.get(key) ?? null
    },
  }
  const later = (ms: number) => (clock = new Date(clock.getTime() + ms))
  const sweep = () =>
    new TailoredSweepCron({ db: h.db } as never, s3 as never, {} as never, {} as never)
  const files = () => [...objects.keys()].sort()
  const named = async () =>
    (await h.sql(`SELECT pdf_status, pdf_s3_key FROM tailored_resumes WHERE id = $1`, [row]))
      .rows[0]
  /** The render, its publish transaction replaced by `publish`, which gets the real one. */
  const run = (publish: (real: Tx) => Tx) => {
    const db = {
      execute: h.db.execute.bind(h.db),
      transaction: publish(h.db.transaction.bind(h.db) as never),
    }
    const logger = new Logger('tailored-edit-orphans')
    return renderEdit({ db, s3, logger, now: () => clock } as never, row, render)
  }

  beforeAll(async () => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    await h.open()
    await h.mkUser('senA', 'SENIOR')
    await h.mkOpp('opp')
  })
  afterAll(async () => {
    vi.restoreAllMocks()
    await h.close()
  })

  beforeEach(async () => {
    clock = new Date()
    undated = false
    afterListing = beforeHead = async () => undefined
    render = randomUUID()
    await h.sql(`DELETE FROM tailored_resumes WHERE job_opportunity_id = $1`, [h.id('opp')])
    const { rows } = await h.sql(
      `INSERT INTO tailored_resumes (job_opportunity_id, senior_user_id, base_version,
         opportunity_revision, content, cover_letter, generated_at, pdf_status, pdf_render_id,
         pdf_render_started_at)
       VALUES ($1, $2, 3, 1, $3::jsonb, 'Dear team', now(), 'RUNNING', $4, $5) RETURNING id`,
      [h.id('opp'), h.id('senA'), JSON.stringify(EMPTY_RESUME_CONTENT), render, clock],
    )
    row = rows[0].id
    previous = editPdfKey(row, randomUUID())
    edited = editPdfKey(row, render)
    await h.sql(`UPDATE tailored_resumes SET pdf_s3_key = $2 WHERE id = $1`, [row, previous])
    objects.clear()
    objects.set(previous, new Date(clock.getTime() - 24 * TAILORED_ORPHAN_GRACE_MS))
  })

  it('the reply of the COMMIT is lost: the file the row names stays, the sweep deletes the previous one', async () => {
    await run((real) => async (cb) => {
      await real(cb)
      throw new Error('Connection terminated unexpectedly')
    })
    expect(await named()).toEqual({ pdf_status: 'READY', pdf_s3_key: edited })
    expect(files()).toEqual([previous, edited].sort())
    later(TAILORED_ORPHAN_GRACE_MS + 1)
    expect(await sweep().deleteOrphans(clock)).toMatchObject({ deleted: 1, complete: true })
    expect(files()).toEqual([edited])
  })

  it('the publish is rolled back: the file left behind is gone after the next sweep past the grace', async () => {
    await run(
      (real) => (cb) =>
        real(async (tx) => {
          await cb(tx)
          throw new Error('rolled back')
        }),
    )
    expect(await named()).toEqual({ pdf_status: 'FAILED', pdf_s3_key: previous })
    later(TAILORED_ORPHAN_GRACE_MS)
    expect(await sweep().deleteOrphans(clock)).toMatchObject({ deleted: 0, young: 1 })
    expect(files()).toEqual([previous, edited].sort())
    later(1)
    expect(await sweep().deleteOrphans(clock)).toMatchObject({ deleted: 1, complete: true })
    expect(files()).toEqual([previous])
  })

  // The row is written while the sweep holds a list that shows the file as one no row names.
  it.each([
    ['between the listing and the lookup of the rows', false],
    ['between the lookup of the rows and the delete', true],
  ])('a render published %s keeps its file', async (_l, atHead) => {
    let publish = (): void => undefined
    const ready = new Promise<void>((done) => (publish = done))
    let uploaded = (): void => undefined
    const waits = new Promise<void>((done) => (uploaded = done))
    const rendering = run((real) => async (cb) => {
      uploaded()
      await ready
      return real(cb)
    })
    await waits
    const publishNow = async () => {
      publish()
      await rendering
    }
    // without a date in the listing only the HEAD knows the age, so the file reaches the last check
    if (atHead) {
      undated = true
      beforeHead = publishNow
    } else afterListing = publishNow
    expect(await sweep().deleteOrphans(clock)).toMatchObject({ deleted: 0, young: 1 })
    expect(await named()).toEqual({ pdf_status: 'READY', pdf_s3_key: edited })
    expect(files()).toEqual([edited])
  })
})
