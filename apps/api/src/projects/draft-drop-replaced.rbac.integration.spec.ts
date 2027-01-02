import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { requireCompiled } from '../test/__test-helpers__/compiled-api'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  bootManagerDenyApp,
  nsId,
  type HttpResult,
  type ManagerDenyApp,
  type Session,
} from '../test/__test-helpers__/manager-deny-app'

/**
 * QA-M-1 of #1693 over the real app: an ADMIN replaces the drop of a DRAFT project. Viewer → target:
 * the new drop B gets everything a first drop has, the old drop A loses all of it, the ADMIN still
 * reads the project and every approval row stays in the table.
 */

const NS = 'b2a10693-0001'
const SENIOR: Session = { id: nsId(NS, 10), email: `${nsId(NS, 10)}@swap.spec`, role: 'SENIOR' }
const A: Session = { id: nsId(NS, 11), email: `${nsId(NS, 11)}@swap.spec`, role: 'DROP' }
const B: Session = { id: nsId(NS, 12), email: `${nsId(NS, 12)}@swap.spec`, role: 'DROP' }
const USERS = [SENIOR, A, B]
const IDS = USERS.map((u) => u.id)

type NotificationItem = {
  subjectId: string
  type: string
  approvalSuperseded: boolean
  approvalDecided: boolean
}

describe.skipIf(!hasDatabaseUrl())('the drop of a DRAFT project is replaced (QA-M-1)', () => {
  let app: ManagerDenyApp
  const q = (sql: string, params: unknown[] = []) => app.pool.query(sql, params)
  const ok = (res: HttpResult) => {
    expect([200, 201], JSON.stringify(res.body)).toContain(res.status)
    return res
  }
  const expect404 = (res: HttpResult, code: string) =>
    expect([res.status, (res.body as { code?: string }).code]).toEqual([404, code])

  async function cleanup(): Promise<void> {
    const ids = (
      await q(`SELECT id FROM projects WHERE senior_id = ANY($1::uuid[])`, [
        [SENIOR.id, app.admin.id],
      ])
    ).rows.map((r: { id: string }) => r.id)
    await q(
      `DELETE FROM notifications WHERE user_id = ANY($1::uuid[]) OR subject_id = ANY($2::uuid[])`,
      [IDS, ids],
    )
    await q(`DELETE FROM approvals WHERE subject_id = ANY($1::uuid[])`, [ids])
    await q(`DELETE FROM project_audit_log WHERE target_id = ANY($1::uuid[])`, [ids])
    await q(`DELETE FROM project_finance_settings WHERE project_id = ANY($1::uuid[])`, [ids])
    await q(`DELETE FROM projects WHERE id = ANY($1::uuid[])`, [ids])
    await q(`DELETE FROM tos_acceptances WHERE user_id = ANY($1::uuid[])`, [IDS])
    await q(`DELETE FROM employee_contracts WHERE user_id = ANY($1::uuid[])`, [IDS])
    await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [IDS])
  }

  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    await cleanup()
    for (const u of USERS) {
      await q(`INSERT INTO users (id, email, display_name, role) VALUES ($1, $2, $3, $4::role)`, [
        u.id,
        u.email,
        `Swap spec ${u.role}`,
        u.role,
      ])
      await q(
        `INSERT INTO tos_acceptances (user_id, tos_version_id)
         SELECT $1, id FROM tos_versions WHERE is_active ON CONFLICT DO NOTHING`,
        [u.id],
      )
    }
    await app.signContracts(IDS)
  }, 300_000)

  afterAll(async () => {
    if (app) await cleanup()
    await app?.close()
  })

  const create = async (dropId: string | null, seniorId = SENIOR.id): Promise<string> => {
    const res = await app.call(app.admin, 'POST', '/api/projects', {
      name: 'Swap spec',
      companyName: 'Swap Co',
      domain: 'Other',
      startDate: '2026-11-01T00:00:00.000Z',
      seniorId,
      rate: 1000,
      currency: 'USD',
      ...(dropId && { dropId }),
    })
    return (ok(res).body as { id: string }).id
  }
  const setDrop = (id: string, dropId: string | null) =>
    app.call(app.admin, 'PATCH', `/api/projects/${id}`, { dropId })
  const approve = (who: Session, id: string) => app.call(who, 'POST', `/api/projects/${id}/approve`)
  const reject = (who: Session, id: string) =>
    app.call(who, 'POST', `/api/projects/${id}/reject`, { reason: 'Not my client' })
  const read = (who: Session, id: string) => app.call(who, 'GET', `/api/projects/${id}`)
  const listed = async (who: Session, id: string) =>
    (ok(await app.call(who, 'GET', '/api/projects')).body as { id: string }[]).some(
      (p) => p.id === id,
    )
  /** The drop's own list behind `GET /projects/drop/me`. */
  const onDropList = async (who: Session, id: string) =>
    (ok(await app.call(who, 'GET', '/api/projects/drop/me')).body as { id: string }[]).some(
      (p) => p.id === id,
    )
  const status = async (id: string) =>
    (await q(`SELECT status FROM projects WHERE id = $1`, [id])).rows[0]?.status as string
  /** Every approval row of the project, oldest first: who, what he answered, still live or not. */
  const asked = async (id: string) =>
    (
      await q(
        `SELECT approver_user_id AS who, status, superseded_at IS NULL AS live
         FROM approvals WHERE subject_id = $1 ORDER BY created_at, approver_user_id`,
        [id],
      )
    ).rows
      .map((r: { who: string; status: string; live: boolean }) => [r.who, r.status, r.live])
      .sort()
  const notified = async (who: Session, id: string, type: string) =>
    (
      ok(await app.call(who, 'GET', '/api/notifications?limit=100')).body as {
        items: NotificationItem[]
      }
    ).items.filter((n) => n.type === type && n.subjectId === id)
  const confirmRequests = async (who: Session, id: string) =>
    (await notified(who, id, 'PROJECT_CONFIRM_REQUIRED')).map((n) => ({
      superseded: n.approvalSuperseded,
      decided: n.approvalDecided,
    }))

  it('A to B: B opens the draft, sees it in his list and is asked like a first drop', async () => {
    const id = await create(A.id)
    ok(await setDrop(id, B.id))

    expect((ok(await read(B, id)).body as { status: string }).status).toBe('DRAFT')
    expect(await listed(B, id)).toBe(true)
    expect(await confirmRequests(B, id)).toEqual([{ superseded: false, decided: false }])
    expect(await asked(id)).toEqual(
      [
        [SENIOR.id, 'PENDING', true],
        [A.id, 'CANCELLED', false],
        [B.id, 'PENDING', true],
      ].sort(),
    )
  })

  it('A to B: A gets 404 on the detail, approve and reject, and no row in his list', async () => {
    const id = await create(A.id)
    ok(await read(A, id)) // positive control: he was a party
    expect(await listed(A, id)).toBe(true)
    expect(await onDropList(A, id)).toBe(true)
    ok(await setDrop(id, B.id))

    expect404(await read(A, id), 'PROJECT_NOT_FOUND')
    expect(await listed(A, id)).toBe(false)
    expect(await onDropList(A, id)).toBe(false)
    expect((await approve(A, id)).status).toBe(404)
    expect((await reject(A, id)).status).toBe(404)
    expect(await status(id)).toBe('DRAFT')
    // His notification says so instead of offering an action that fails.
    expect(await confirmRequests(A, id)).toEqual([{ superseded: true, decided: false }])
  })

  it('B confirms: with the senior the project is ACTIVE, in either order', async () => {
    for (const order of [
      [SENIOR, B],
      [B, SENIOR],
    ]) {
      const id = await create(A.id)
      ok(await setDrop(id, B.id))
      ok(await approve(order[0]!, id))
      expect(await status(id)).toBe('DRAFT')
      ok(await approve(order[1]!, id))
      expect(await status(id)).toBe('ACTIVE')
    }
  })

  it('B rejects: the project is REJECTED', async () => {
    const id = await create(A.id)
    ok(await setDrop(id, B.id))
    ok(await reject(B, id))
    expect(await status(id)).toBe('REJECTED')
  })

  it('the answers given before the change: the senior keeps his, A keeps his in the history', async () => {
    const id = await create(A.id)
    ok(await approve(A, id))
    ok(await setDrop(id, B.id))
    expect(await status(id)).toBe('DRAFT')
    ok(await approve(SENIOR, id))
    expect(await status(id)).toBe('DRAFT') // A's confirmation does not count for B
    ok(await approve(B, id))
    expect(await status(id)).toBe('ACTIVE')
    expect(await asked(id)).toEqual(
      [
        [SENIOR.id, 'APPROVED', true],
        [A.id, 'APPROVED', false],
        [B.id, 'APPROVED', true],
      ].sort(),
    )
    ok(await read(app.admin, id))
  })

  it('A to B and back to A: A is asked again and can confirm', async () => {
    const id = await create(A.id)
    ok(await setDrop(id, B.id))
    ok(await setDrop(id, A.id))
    expect404(await read(B, id), 'PROJECT_NOT_FOUND')
    expect((await approve(B, id)).status).toBe(404)
    ok(await approve(SENIOR, id))
    ok(await approve(A, id))
    expect(await status(id)).toBe('ACTIVE')
  })

  it('the first drop of a draft without one is asked, and the draft waits for him', async () => {
    const id = await create(null)
    ok(await setDrop(id, B.id))
    ok(await approve(SENIOR, id))
    expect(await status(id)).toBe('DRAFT')
    ok(await approve(B, id))
    expect(await status(id)).toBe('ACTIVE')
  })

  it('the drop cleared after the senior confirmed: nobody is left to ask, ACTIVE', async () => {
    const id = await create(A.id)
    ok(await approve(SENIOR, id))
    ok(await setDrop(id, null))
    expect(await status(id)).toBe('ACTIVE')
    expect404(await approve(A, id), 'APPROVAL_NOT_FOUND_OR_CLOSED')
  })

  it('the drop cleared before the senior answered: the draft waits for the senior alone', async () => {
    const id = await create(A.id)
    ok(await setDrop(id, null))
    expect(await status(id)).toBe('DRAFT')
    ok(await approve(SENIOR, id))
    expect(await status(id)).toBe('ACTIVE')
  })

  it('a REJECTED project stays REJECTED: A loses it, B was never asked', async () => {
    const id = await create(A.id)
    ok(await reject(SENIOR, id))
    ok(await setDrop(id, B.id))
    expect(await status(id)).toBe('REJECTED')
    expect404(await read(A, id), 'PROJECT_NOT_FOUND')
    expect404(await read(B, id), 'PROJECT_NOT_FOUND')
    expect((await approve(B, id)).status).toBe(404)
    // SR-L-1 of #1712: his own list follows the detail.
    expect(await onDropList(B, id)).toBe(false)
    ok(await read(app.admin, id))
  })

  it('the senior and the drop confirm at once: the project is ACTIVE, never left a DRAFT', async () => {
    for (let round = 0; round < 10; round += 1) {
      const id = await create(A.id)
      // Both wait on their own approval row, then go together.
      const holder = await app.pool.connect()
      try {
        await holder.query('BEGIN')
        await holder.query(`SELECT id FROM approvals WHERE subject_id = $1 FOR UPDATE`, [id])
        const both = Promise.all([approve(SENIOR, id), approve(A, id)])
        await waiting(2)
        await holder.query('COMMIT')
        for (const res of await both) ok(res)
      } finally {
        await holder.query('ROLLBACK').catch(() => undefined)
        holder.release()
      }
      expect(await status(id), `round ${round}`).toBe('ACTIVE')
    }
  })

  /** The statements that wait for a lock now, the longest wait first. */
  const waitingSql = async (): Promise<string[]> =>
    (
      await q(
        `SELECT query FROM pg_stat_activity
         WHERE datname = current_database() AND wait_event_type = 'Lock' ORDER BY query_start`,
      )
    ).rows.map((r: { query: string }) => r.query)
  const waiting = (n: number) =>
    expect.poll(async () => (await waitingSql()).length, { timeout: 5_000, interval: 25 }).toBe(n)

  /** Both requests queue behind the `held` rows in the order given, then the holder lets them go. */
  const queued = async (
    id: string,
    first: () => Promise<HttpResult>,
    second: () => Promise<HttpResult>,
    held = `SELECT id FROM projects WHERE id = $1 FOR UPDATE`,
    beforeRelease: () => Promise<void> = async () => undefined,
  ): Promise<[HttpResult, HttpResult]> => {
    const holder = await app.pool.connect()
    try {
      await holder.query('BEGIN')
      await holder.query(held, [id])
      const a = first()
      await waiting(1)
      const b = second()
      await waiting(2)
      await beforeRelease()
      await holder.query('COMMIT')
      return [await a, await b]
    } finally {
      await holder.query('ROLLBACK')
      holder.release()
    }
  }

  it('the ADMIN replaces A just before A confirms: A gets 404, the draft waits for B', async () => {
    const id = await create(A.id)
    ok(await approve(SENIOR, id))
    const [change, answer] = await queued(
      id,
      () => setDrop(id, B.id),
      () => approve(A, id),
    )
    ok(change)
    expect404(answer, 'APPROVAL_NOT_FOUND_OR_CLOSED')
    expect(await status(id)).toBe('DRAFT')
    expect(await asked(id)).toEqual(
      [
        [SENIOR.id, 'APPROVED', true],
        [A.id, 'CANCELLED', false],
        [B.id, 'PENDING', true],
      ].sort(),
    )
  })

  it('A confirms just before the ADMIN replaces him: ACTIVE, and B is not asked', async () => {
    const id = await create(A.id)
    ok(await approve(SENIOR, id))
    const [answer, change] = await queued(
      id,
      () => approve(A, id),
      () => setDrop(id, B.id),
    )
    ok(answer)
    ok(change)
    expect(await status(id)).toBe('ACTIVE')
    expect(await asked(id)).toEqual(
      [
        [SENIOR.id, 'APPROVED', true],
        [A.id, 'APPROVED', true],
      ].sort(),
    )
  })

  /**
   * CR-H-1 of #1712. The ADMIN is the senior and the proposer, and unarchive holds his row
   * `FOR UPDATE` before it asks for the project. A decision that held the project first met him there
   * on the notification's foreign key and lost the notification. Both wait past `deadlock_timeout`
   * first: the wait of unarchive has then had its only deadlock check, so the decision is the victim.
   */
  it.each([
    ['approve', (id: string) => approve(A, id), () => app.admin, 'APPROVAL_CONFIRMED'],
    ['reject', (id: string) => reject(A, id), () => app.admin, 'APPROVAL_REJECTED'],
    ['the drop change', (id: string) => setDrop(id, B.id), () => B, 'PROJECT_CONFIRM_REQUIRED'],
  ] as const)(
    '%s against unarchive, proposer = senior: both succeed and the notification is kept',
    async (_l, decide, recipient, type) => {
      const id = await create(A.id, app.admin.id)
      ok(await app.call(app.admin, 'DELETE', `/api/projects/${id}`))
      let waits: string[] = []
      const [decision, unarchived] = await queued(
        id,
        () => decide(id),
        () => app.call(app.admin, 'POST', `/api/projects/${id}/unarchive`),
        `SELECT id FROM approvals WHERE subject_id = $1 FOR UPDATE`,
        async () => {
          await new Promise((r) => setTimeout(r, 1_200))
          waits = await waitingSql()
        },
      )
      ok(decision)
      ok(unarchived)
      expect(await notified(recipient(), id, type)).toHaveLength(1)
      // No cycle at all, not one that was retried: unarchive waits for the person, not the project.
      expect(waits[1]).toContain('from "users"')
    },
  )

  // SR-H-1 of #1712: the body is the project as A was entitled to see it, whenever the swap lands.
  it.each([
    ['approve', approve],
    ['reject', reject],
  ] as const)(
    'the drop replaced while the response to %s is read: A never reads B',
    async (_l, answer) => {
      const id = await create(A.id)
      const { ProjectReadService } = requireCompiled<{
        ProjectReadService: new () => { loadForResponse(...args: unknown[]): Promise<unknown> }
      }>('projects/project-read.service')
      const reader = app.get(ProjectReadService)
      const original = reader.loadForResponse.bind(reader)
      let change: Promise<HttpResult> | undefined
      const spy = vi.spyOn(reader, 'loadForResponse').mockImplementationOnce(async (...args) => {
        let done = false
        change = setDrop(id, B.id).finally(() => {
          done = true
        })
        await expect
          .poll(async () => done || (await waitingSql()).length === 1, {
            timeout: 5_000,
            interval: 25,
          })
          .toBe(true)
        return original(...args)
      })
      try {
        const body = JSON.stringify(ok(await answer(A, id)).body)
        expect(body).not.toContain(B.id)
        expect(body).toContain(A.id)
      } finally {
        spy.mockRestore()
      }
      ok((await change)!)
    },
  )
})
