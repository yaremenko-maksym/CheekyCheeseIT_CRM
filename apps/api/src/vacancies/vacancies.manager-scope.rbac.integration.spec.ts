import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  bootManagerDenyApp,
  nsId,
  type ManagerDenyApp,
  type Session,
} from '../test/__test-helpers__/manager-deny-app'

/**
 * Manager-role plan PR 3b, part 1 over the real app: vacancies (design §5, owner Q-E). A vacancy is
 * tied to no person or project, so a MANAGER works only the vacancies he created (`created_by`).
 * Another manager's vacancy, or the owner's, answers exactly what a missing vacancy answers on every
 * by-id path (PR #1580 round 1, S7-1 / S7-2) and nothing is written. Deleting a candidate's file stays
 * ADMIN / HR; he deletes his own vacancy only while nobody applied to it (S7-7).
 *
 * Fixtures (manager A = `app.manager`, manager B = `app.otherManager`), each vacancy with one
 * application: VAC_A by A, VAC_B by B, VAC_OWNER by the admin.
 */

const NS = 'b3b10003-0003'
const VAC_A = nsId(NS, 10)
const VAC_B = nsId(NS, 11)
const VAC_OWNER = nsId(NS, 12)
const APP_A = nsId(NS, 20)
const APP_B = nsId(NS, 21)
const APP_OWNER = nsId(NS, 22)
const VACANCIES = [VAC_A, VAC_B, VAC_OWNER]
const MISSING_VAC = nsId(NS, 99)
const FOREIGN = [
  [VAC_B, APP_B],
  [VAC_OWNER, APP_OWNER],
] as const
const RESUME_KEY = 'mvacancies-spec/resume.pdf'
const NEW_VACANCY = {
  title: 'Mvacancies created',
  slug: `mvacancies-created-${NS}`,
  descriptionMd: 'Created by manager A in the scope spec.',
  domain: 'OTHER',
  employmentType: 'FULL_TIME',
  salaryMin: 3000,
  salaryMax: 5000,
  salaryCurrency: 'USDT',
  salaryPeriod: 'MONTH',
}

describe.skipIf(!hasDatabaseUrl())('vacancies — MANAGER in scope over HTTP (PR 3b-1)', () => {
  let app: ManagerDenyApp
  let mgrA: Session
  let mgrB: Session

  const q = (sql: string, params: unknown[] = []) => app.pool.query(sql, params)
  const codeOf = (body: unknown) => (body as { code?: string } | undefined)?.code
  const titleOf = async (id: string) =>
    (await q(`SELECT title FROM vacancies WHERE id = $1`, [id])).rows[0]?.title as
      string | undefined
  const appStatusOf = async (id: string) =>
    (await q(`SELECT status FROM vacancy_applications WHERE id = $1`, [id])).rows[0]?.status as
      string | undefined
  /** The scope-spec vacancies a session lists (other specs share the table). */
  const listed = async (who: Session) => {
    const res = await app.call(who, 'GET', '/api/vacancies')
    expect(res.status).toBe(200)
    const mine = new Set([...VACANCIES, NEW_VACANCY.slug])
    return (res.body as { id: string; slug: string }[])
      .filter((v) => mine.has(v.id) || mine.has(v.slug))
      .map((v) => (v.slug === NEW_VACANCY.slug ? 'NEW' : v.id))
      .sort()
  }
  const appUrl = (vacancyId: string, appId: string, tail = '') =>
    `/api/vacancies/${vacancyId}/applications/${appId}${tail}`

  /** S7-1 / S7-2: manager A on a foreign vacancy gets the same status and code as on a missing one. */
  async function expectHiddenLikeMissing(
    method: Parameters<ManagerDenyApp['call']>[1],
    path: (vacancyId: string, appId: string) => string,
    body?: unknown,
  ): Promise<void> {
    const missing = await app.call(mgrA, method, path(MISSING_VAC, APP_A), body)
    expect(missing.status).toBe(404)
    for (const [vacancyId, appId] of FOREIGN) {
      const res = await app.call(mgrA, method, path(vacancyId, appId), body)
      expect([res.status, codeOf(res.body)]).toEqual([missing.status, codeOf(missing.body)])
      expect(JSON.stringify(res.body)).not.toContain('mvacancies-spec')
    }
  }

  async function cleanup(): Promise<void> {
    const ours = `id = ANY($1::uuid[]) OR created_by = ANY($2::uuid[])`
    const params = [VACANCIES, [mgrA.id, mgrB.id]]
    await q(
      `DELETE FROM vacancy_applications WHERE vacancy_id IN (SELECT id FROM vacancies WHERE ${ours})`,
      params,
    )
    await q(`DELETE FROM vacancies WHERE ${ours}`, params)
  }

  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    mgrA = app.manager
    mgrB = app.otherManager
    await cleanup()
    for (const [id, createdBy, appId] of [
      [VAC_A, mgrA.id, APP_A],
      [VAC_B, mgrB.id, APP_B],
      [VAC_OWNER, app.admin.id, APP_OWNER],
    ]) {
      await q(
        `INSERT INTO vacancies (id, slug, title, description_md, domain, seniority, employment_type, location, created_by)
         VALUES ($1, $2, 'Seed title', 'body', 'OTHER', 'SENIOR', 'FULL_TIME', 'Remote', $3)`,
        [id, `mvacancies-${id}`, createdBy],
      )
      await q(
        `INSERT INTO vacancy_applications (id, vacancy_id, full_name, email, resume_s3_key, resume_size_bytes)
         VALUES ($1, $2, 'Mvacancies Candidate', 'candidate@mvacancies.spec', $3, 10)`,
        [appId, id, RESUME_KEY],
      )
    }
  }, 300_000)

  afterAll(async () => {
    if (app) await cleanup()
    await app?.close()
  })

  it('list: each manager sees only the vacancies he created; the admin sees all', async () => {
    expect(await listed(mgrA)).toEqual([VAC_A])
    expect(await listed(mgrB)).toEqual([VAC_B])
    expect(await listed(app.admin)).toEqual([...VACANCIES].sort())
  })

  it('update: his vacancy is edited; another manager’s and the owner’s answer as missing, unchanged', async () => {
    const patch = (who: Session, id: string) =>
      app.call(who, 'PATCH', `/api/vacancies/${id}`, { title: 'Edited title' })

    expect((await patch(mgrA, VAC_A)).status).toBe(200)
    expect(await titleOf(VAC_A)).toBe('Edited title')
    await expectHiddenLikeMissing('PATCH', (id) => `/api/vacancies/${id}`, {
      title: 'Edited title',
    })
    const missing = await patch(mgrA, MISSING_VAC)
    expect([missing.status, codeOf(missing.body)]).toEqual([404, 'VACANCY_NOT_FOUND'])
    expect((await patch(mgrB, VAC_A)).status).toBe(404)
    for (const id of [VAC_B, VAC_OWNER]) expect(await titleOf(id)).toBe('Seed title')
  })

  it('applications list: only on his vacancy', async () => {
    const res = await app.call(mgrA, 'GET', `/api/vacancies/${VAC_A}/applications`)
    expect(res.status).toBe(200)
    expect((res.body as { id: string }[]).map((a) => a.id)).toEqual([APP_A])
    await expectHiddenLikeMissing('GET', (id) => `/api/vacancies/${id}/applications`)
    for (const id of [VAC_B, VAC_OWNER]) {
      const other = await app.call(mgrA, 'GET', `/api/vacancies/${id}/applications`)
      expect(JSON.stringify(other.body)).not.toContain('candidate@mvacancies.spec')
    }
  })

  it('application status: his is updated; foreign and cross-vacancy (IDOR) ones are refused, unchanged', async () => {
    const setStatus = (vacancyId: string, appId: string) =>
      app.call(mgrA, 'PATCH', appUrl(vacancyId, appId), { status: 'REJECTED' })

    expect((await setStatus(VAC_A, APP_A)).status).toBe(200)
    expect(await appStatusOf(APP_A)).toBe('REJECTED')
    await expectHiddenLikeMissing('PATCH', (v, a) => appUrl(v, a), { status: 'REJECTED' })
    // His own vacancy id does not open another vacancy's application.
    const idor = await setStatus(VAC_A, APP_B)
    expect(idor.status).toBe(404)
    expect(codeOf(idor.body)).toBe('APPLICATION_NOT_FOUND')
    for (const id of [APP_B, APP_OWNER]) expect(await appStatusOf(id)).not.toBe('REJECTED')
  })

  it('resume download: his candidate’s URL; foreign answers as missing, cross-vacancy 404', async () => {
    const url = (vacancyId: string, appId: string) =>
      app.call(mgrA, 'GET', appUrl(vacancyId, appId, '/resume-url'))

    const mine = await url(VAC_A, APP_A)
    expect(mine.status).toBe(200)
    expect((mine.body as { url: string }).url).toContain('mvacancies-spec')
    await expectHiddenLikeMissing('GET', (v, a) => appUrl(v, a, '/resume-url'))
    expect((await url(VAC_A, APP_B)).status).toBe(404)
  })

  it('resume preview: his candidate’s URL; foreign and cross-vacancy answer the hiding 404', async () => {
    const preview = (vacancyId: string, appId: string) =>
      app.call(mgrA, 'GET', appUrl(vacancyId, appId, '/resume-preview-url'))

    expect((await preview(VAC_A, APP_A)).status).toBe(200)
    await expectHiddenLikeMissing('GET', (v, a) => appUrl(v, a, '/resume-preview-url'))
    for (const [vacancyId, appId] of [
      [VAC_B, APP_B],
      [VAC_OWNER, APP_OWNER],
      [VAC_A, APP_B],
    ]) {
      const res = await preview(vacancyId!, appId!)
      expect(res.status).toBe(404)
      expect(codeOf(res.body)).toBe('APPLICATION_NOT_FOUND')
      expect(JSON.stringify(res.body)).not.toContain('mvacancies-spec')
    }
  })

  it('application delete (a candidate-file hard-delete) stays ADMIN/HR: 403 even on his vacancy', async () => {
    const res = await app.call(mgrA, 'DELETE', appUrl(VAC_A, APP_A))
    expect(res.status).toBe(403)
    expect(await appStatusOf(APP_A)).toBeDefined()
  })

  it('create: his new vacancy is his alone', async () => {
    const res = await app.call(mgrA, 'POST', '/api/vacancies', NEW_VACANCY)
    expect(res.status).toBe(201)
    const row = (await q(`SELECT created_by FROM vacancies WHERE slug = $1`, [NEW_VACANCY.slug]))
      .rows[0] as { created_by: string }
    expect(row.created_by).toBe(mgrA.id)
    expect(await listed(mgrA)).toEqual(['NEW', VAC_A].sort())
    expect(await listed(mgrB)).toEqual([VAC_B])
  })

  it('remove with applications (S7-7): his own is 403 ADMIN_HR_ONLY for him, 409 for the admin; kept', async () => {
    const mine = await app.call(mgrA, 'DELETE', `/api/vacancies/${VAC_A}`)
    expect([mine.status, codeOf(mine.body)]).toEqual([403, 'ADMIN_HR_ONLY'])
    const admin = await app.call(app.admin, 'DELETE', `/api/vacancies/${VAC_B}`)
    expect([admin.status, codeOf(admin.body)]).toEqual([409, 'VACANCY_HAS_APPLICATIONS'])
    for (const id of [VAC_A, VAC_B]) expect(await titleOf(id)).toBeDefined()
    expect(await appStatusOf(APP_A)).toBeDefined()
  })

  it('remove: another manager’s and the owner’s vacancies answer as missing and are kept; his own empty one is deleted', async () => {
    await expectHiddenLikeMissing('DELETE', (id) => `/api/vacancies/${id}`)
    for (const id of [VAC_B, VAC_OWNER]) expect(await titleOf(id)).toBe('Seed title')
    const created = (await q(`SELECT id FROM vacancies WHERE slug = $1`, [NEW_VACANCY.slug]))
      .rows[0] as { id: string }
    expect((await app.call(mgrB, 'DELETE', `/api/vacancies/${created.id}`)).status).toBe(404)
    expect((await app.call(mgrA, 'DELETE', `/api/vacancies/${created.id}`)).status).toBe(204)
    expect(await titleOf(created.id)).toBeUndefined()
  })

  /**
   * PR #1580 round 2, S18-4: the S7-7 race over the real database. An apply transaction has
   * inserted its application (the FK takes KEY SHARE on the vacancy row) and not committed yet; his
   * delete of the then-empty vacancy waits on the row lock, sees the committed application, and is
   * refused. Without the lock his count reads 0 and the delete cascades the application away.
   */
  it('remove race (S18-4): an application committed while his delete waits makes it 403; both survive', async () => {
    const VAC_RACE = nsId(NS, 13)
    const APP_RACE = nsId(NS, 23)
    await q(
      `INSERT INTO vacancies (id, slug, title, description_md, domain, seniority, employment_type, location, created_by)
       VALUES ($1, $2, 'Race title', 'body', 'OTHER', 'SENIOR', 'FULL_TIME', 'Remote', $3)`,
      [VAC_RACE, `mvacancies-${VAC_RACE}`, mgrA.id],
    )
    const held = await app.pool.connect()
    try {
      await held.query('BEGIN')
      const heldPid = (await held.query(`SELECT pg_backend_pid() AS pid`)).rows[0].pid as number
      await held.query(
        `INSERT INTO vacancy_applications (id, vacancy_id, full_name, email, resume_s3_key, resume_size_bytes)
         VALUES ($1, $2, 'Mvacancies Candidate', 'candidate@mvacancies.spec', $3, 10)`,
        [APP_RACE, VAC_RACE, RESUME_KEY],
      )
      const pending = app.call(mgrA, 'DELETE', `/api/vacancies/${VAC_RACE}`)
      // Existence before absence: his delete must be seen blocked on the row lock before we commit.
      let blocked = false
      for (let i = 0; i < 200 && !blocked; i++) {
        const { rows } = await q(
          `SELECT count(*)::int AS n FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> $1`,
          [heldPid],
        )
        blocked = rows[0].n > 0
        if (!blocked) await new Promise((r) => setTimeout(r, 25))
      }
      expect(blocked, 'his delete never reached the vacancy row lock').toBe(true)
      await held.query('COMMIT')
      const res = await pending
      expect([res.status, codeOf(res.body)]).toEqual([403, 'ADMIN_HR_ONLY'])
      expect(await titleOf(VAC_RACE)).toBe('Race title')
      expect(await appStatusOf(APP_RACE)).toBeDefined()
    } finally {
      await held.query('ROLLBACK').catch(() => undefined)
      held.release()
    }
  })
})
